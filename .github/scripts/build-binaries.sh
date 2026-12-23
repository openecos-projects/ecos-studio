#!/usr/bin/env bash
set -euo pipefail

SCRIPT_FILE="$(dirname "${BASH_SOURCE[0]}")"
REPO_ROOT="$(cd "$SCRIPT_FILE/../.." && pwd)"

build_chip_viewer() {
  cd "$REPO_ROOT/ecos/chip-viewer"

  cargo build --release \
    -p chip-viewer-native
}

is_portable_sizer_runtime() {
  local root="$1"
  [[ -n "$root" &&
    -x "$root/bin/Sizer" &&
    -x "$root/libexec/Sizer" &&
    -x "$root/lib/ld-linux-x86-64.so.2" &&
    -f "$root/src/sizer_os.tcl" ]]
}

validate_sizer_startup() {
  local output
  # Current Sizer requires an option pair before --help. The published
  # portable release uses the empty-input startup probe.
  if ! output="$(env -u LD_LIBRARY_PATH -u LD_PRELOAD timeout 10 \
    "$1/bin/Sizer" -env /dev/null --help 2>&1)" &&
    ! output="$(env -u LD_LIBRARY_PATH -u LD_PRELOAD timeout 10 \
      "$1/bin/Sizer" -env /dev/null -f /dev/null 2>&1)"; then
    printf 'Sizer runtime startup failed at %s:\n%s\n' "$1" "$output" >&2
    return 1
  fi
}

prepare_sizer_runtime() {
  local source_root="${CHIPCOMPILER_ECC_SIZER_ROOT:-}"
  local download_dir="$REPO_ROOT/ecc/dist/ecc-sizer-download"
  local stage_dir="$REPO_ROOT/ecc/dist/ecos-sizer-runtime"

  if ! is_portable_sizer_runtime "$source_root"; then
    if ! command -v gh >/dev/null 2>&1; then
      printf 'Sizer runtime not found; set CHIPCOMPILER_ECC_SIZER_ROOT or install gh for artifact download.\n' >&2
      return 1
    fi

    local run_id
    run_id="$(
      gh api 'repos/openecos-projects/ecc-sizer/actions/workflows/ci.yml/runs?branch=main&status=success&per_page=20' \
        --jq '[.workflow_runs[] | select(.conclusion == "success") | .id][0] // empty'
    )"
    if [[ -z "$run_id" ]]; then
      printf 'No successful ecc-sizer CI artifact found on main.\n' >&2
      return 1
    fi

    rm -rf "$download_dir"
    mkdir -p "$download_dir"
    printf 'Downloading ecc-sizer-linux-x64 from CI run %s\n' "$run_id"
    gh run download "$run_id" \
      --repo openecos-projects/ecc-sizer \
      --name ecc-sizer-linux-x64 \
      --dir "$download_dir"

    local archive
    archive="$(find "$download_dir" -name 'ecc-sizer-linux-x64.tar.gz' -print -quit)"
    if [[ -z "$archive" ]]; then
      printf 'Downloaded ecc-sizer artifact does not contain ecc-sizer-linux-x64.tar.gz.\n' >&2
      return 1
    fi
    tar -xzf "$archive" -C "$download_dir"
    source_root="$(find "$download_dir" -type f -path '*/src/sizer_os.tcl' -printf '%h\n' | sed 's#/src$##' | head -n 1)"
  fi

  if ! is_portable_sizer_runtime "$source_root"; then
    printf 'Invalid portable Sizer runtime at %s.\n' "${source_root:-<empty>}" >&2
    return 1
  fi
  validate_sizer_startup "$source_root"

  if [[ -d "$stage_dir" ]]; then
    find "$stage_dir" -type d -exec chmod u+w {} +
  fi
  rm -rf "$stage_dir"
  mkdir -p "$stage_dir"
  cp -a "$source_root/." "$stage_dir/"
  find "$stage_dir" -type d -exec chmod u+w {} +
  SIZER_RUNTIME_ROOT="$stage_dir"
}

stage_sizer_runtime() {
  local target="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources/binaries/sizer"
  if [[ -d "$target" ]]; then
    find "$target" -type d -exec chmod u+w {} +
  fi
  rm -rf "$target"
  mkdir -p "$(dirname "$target")"
  cp -a "$SIZER_RUNTIME_ROOT" "$target"
  validate_sizer_startup "$target"
  # Record the identity of the exact staged payload outside its file tree.
  local archive_sha
  archive_sha="$(tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -C "$target" -cf - . | gzip -n | sha256sum | cut -d' ' -f1)"
  node --disable-warning=ExperimentalWarning --input-type=module - "$target" "$archive_sha" "$REPO_ROOT" <<'JS'
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const [, , root, archive_sha256, repo] = process.argv
const { runtimeTreeDigest } = await import(pathToFileURL(
  repo + '/ecos/gui/apps/desktop-electron/electron/services/ecosup/treeDigest.ts'
))
writeFileSync(root + '.json', JSON.stringify({
  platform: 'linux-x86_64', archive_sha256, tree_sha256: runtimeTreeDigest(root)
}))
JS
}

validate_ecosup_binary() {
  if [[ ! -f "$1" || ! -x "$1" ]] || ! "$1" --version; then
    printf 'Missing, non-executable or unusable ecosup: %s\n' "$1" >&2
    return 1
  fi
}

prepare_ecosup_binary() {
  local installer="${ECOS_INSTALLER_ROOT:-$REPO_ROOT/../ecos-installer}"
  local repo="${ECOSUP_RELEASE_REPO:-openecos-projects/ecos-installer}"
  local asset=ecosup-linux-x86_64
  local expected="" actual run_id branch
  ECOSUP_TMP="$(mktemp -d)"
  trap 'rm -rf "$ECOSUP_TMP"' EXIT
  ECOSUP_SOURCE="$ECOSUP_TMP/$asset"

  if [[ -n "${ECOSUP_BIN:-}" ]]; then
    validate_ecosup_binary "$ECOSUP_BIN"
    cp -- "$ECOSUP_BIN" "$ECOSUP_SOURCE"
  elif [[ -n "${ECOSUP_DOWNLOAD_URL:-}" || -n "${ECOSUP_SHA256:-}" ]]; then
    expected="${ECOSUP_SHA256:-}"
    if [[ ! "${ECOSUP_DOWNLOAD_URL:-}" == https://* || ! "$expected" =~ ^[a-fA-F0-9]{64}$ ]]; then
      echo 'Require HTTPS ECOSUP_DOWNLOAD_URL and 64-hex ECOSUP_SHA256' >&2
      return 1
    fi
    curl --proto '=https' --proto-redir '=https' -fsSL -o "$ECOSUP_SOURCE" "$ECOSUP_DOWNLOAD_URL"
  elif [[ -f "$installer/ecosup/Cargo.toml" ]] && command -v cargo >/dev/null; then
    if [[ -z "${ECOSUP_TRUST_ROOT_JSON:-}" ]]; then
      if [[ -n "${CI:-}" ]]; then
        echo 'ECOSUP_TRUST_ROOT_JSON is required to build ecosup from source in CI' >&2
        return 1
      fi
      echo 'Warning: ECOSUP_TRUST_ROOT_JSON is unset. Using development bootstrap-root.json for local use only.' >&2
    fi
    cargo build --manifest-path "$installer/ecosup/Cargo.toml" --release --locked \
      --bin ecosup --target-dir "$ECOSUP_TMP/target"
    cp "$ECOSUP_TMP/target/release/ecosup" "$ECOSUP_SOURCE"
  elif command -v gh >/dev/null; then
    local tag
    for tag in ecosup-bootstrap ''; do
      if gh release download ${tag:+"$tag"} --repo "$repo" --pattern "$asset" --pattern "$asset.sha256" --dir "$ECOSUP_TMP" &&
        [[ -f "$ECOSUP_SOURCE" && -f "$ECOSUP_SOURCE.sha256" ]]; then
        break
      fi
      # Never combine partial downloads from different sources.
      rm -f "$ECOSUP_SOURCE" "$ECOSUP_SOURCE.sha256"
    done
    if [[ ! -f "$ECOSUP_SOURCE" ]]; then
      # Only the publisher on the default branch can supply a release binary.
      branch="$(gh api "repos/$repo" --jq '.default_branch')"
      run_id="$(gh api "repos/$repo/actions/workflows/publish-ecosup.yml/runs?branch=$branch&status=success&per_page=20" |
        jq -r --arg branch "$branch" '
          first(.workflow_runs[] | select(
            .conclusion == "success" and .head_branch == $branch and
            (.event == "push" or .event == "workflow_dispatch")
          ) | .id) // empty')"
      if [[ -z "$run_id" ]]; then
        echo "No trusted ecosup artifact in $repo" >&2
        return 1
      fi
      gh run download "$run_id" --repo "$repo" --name "$asset" --dir "$ECOSUP_TMP"
    fi
    expected="$(awk 'NR == 1 {print $1}' "$ECOSUP_SOURCE.sha256")"
    [[ "$expected" =~ ^[a-fA-F0-9]{64}$ ]] || { echo 'Invalid ecosup checksum' >&2; return 1; }
  else
    echo 'Cannot resolve ecosup. Set ECOSUP_BIN or configure a verified download.' >&2
    return 1
  fi

  if [[ -n "$expected" ]]; then
    actual="$(sha256sum "$ECOSUP_SOURCE")"
    [[ "${actual%% *}" == "${expected,,}" ]] || { echo 'ecosup SHA-256 mismatch' >&2; return 1; }
  fi
  chmod 755 "$ECOSUP_SOURCE"
  validate_ecosup_binary "$ECOSUP_SOURCE"
}

stage_ecosup_binary() {
  local target="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources/binaries/ecosup"
  install -Dm755 "$ECOSUP_SOURCE" "$target"
  validate_ecosup_binary "$target"
}

validate_packaged_binaries() {
  local binary_dir="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources/binaries"
  local missing=0
  validate_ecosup_binary "$binary_dir/ecosup"

  local required_files=(
    "$binary_dir/chip-viewer-native"
    "$binary_dir/sizer/bin/Sizer"
    "$binary_dir/sizer/libexec/Sizer"
    "$binary_dir/sizer/lib/ld-linux-x86-64.so.2"
  )

  for required_file in "${required_files[@]}"; do
    if [[ ! -x "$required_file" ]]; then
      printf 'required packaged binary is missing or not executable: %s\n' "$required_file" >&2
      missing=1
    fi
  done

  if [[ ! -f "$binary_dir/sizer/src/sizer_os.tcl" ]]; then
    printf 'required Sizer runtime script is missing: %s\n' "$binary_dir/sizer/src/sizer_os.tcl" >&2
    missing=1
  fi

  if [[ "$missing" -ne 0 ]]; then
    return 1
  fi
}

if [[ "${1:-}" == "--ecosup-only" ]]; then
  prepare_ecosup_binary
  stage_ecosup_binary
  exit 0
fi

if [[ "${1:-}" == "--sizer-only" ]]; then
  prepare_sizer_runtime
  stage_sizer_runtime
  exit 0
fi

prepare_ecosup_binary
build_chip_viewer
prepare_sizer_runtime

# ECC is deliberately NOT staged: packages stay slim and acquire the pinned
# ECC bundle from the registry on first run (the CLI installer's slim path).
cd "$REPO_ROOT"
if [[ -d ecos/gui/apps/desktop-electron/resources/binaries/sizer ]]; then
  find ecos/gui/apps/desktop-electron/resources/binaries/sizer -type d -exec chmod u+w {} +
fi
rm -rf ecos/gui/apps/desktop-electron/resources
mkdir -p ecos/gui/apps/desktop-electron/resources/binaries
cp ecos/chip-viewer/target/release/chip-viewer-native ecos/gui/apps/desktop-electron/resources/binaries
stage_ecosup_binary
stage_sizer_runtime
bash ecos/scripts/stage-ecos-agent.sh
validate_packaged_binaries
