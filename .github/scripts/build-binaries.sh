#!/usr/bin/env bash
set -euo pipefail

SCRIPT_FILE="$(dirname "${BASH_SOURCE[0]}")"
REPO_ROOT="$(cd "$SCRIPT_FILE/../.." && pwd)"

build_chip_viewer() {
  cd "$REPO_ROOT/ecos/chip-viewer"

  cargo build --release \
    -p chip-viewer-native
}

is_portable_placeopt_runtime() {
  local root="$1"
  [[ -n "$root" &&
    -x "$root/bin/ecc-placeopt" &&
    -f "$root/share/ecc-placeopt/build-manifest.json" ]]
}

validate_placeopt_startup() {
  local output
  if ! output="$(env -u LD_LIBRARY_PATH -u LD_PRELOAD timeout 10 \
    "$1/bin/ecc-placeopt" --version 2>&1)" &&
    ! output="$(env -u LD_LIBRARY_PATH -u LD_PRELOAD timeout 10 \
      "$1/bin/ecc-placeopt" --help 2>&1)"; then
    printf 'PlaceOpt runtime startup failed at %s:\n%s\n' "$1" "$output" >&2
    return 1
  fi
}

prepare_placeopt_runtime() {
  local source_root="${CHIPCOMPILER_ECC_PLACEOPT_ROOT:-}"
  local download_dir="$REPO_ROOT/ecc/dist/ecc-placeopt-download"
  local stage_dir="$REPO_ROOT/ecc/dist/ecos-placeopt-runtime"

  if ! is_portable_placeopt_runtime "$source_root"; then
    if ! command -v gh >/dev/null 2>&1; then
      printf 'PlaceOpt runtime not found. Set CHIPCOMPILER_ECC_PLACEOPT_ROOT or install gh for artifact download.\n' >&2
      return 1
    fi

    local run_id
    run_id="$(
      gh api 'repos/openecos-projects/ecc-placeopt/actions/workflows/ci.yml/runs?branch=main&status=success&per_page=20' \
        --jq '[.workflow_runs[] | select(.conclusion == "success" and .head_branch == "main" and
          (.event == "push" or .event == "workflow_dispatch")) | .id][0] // empty'
    )"
    if [[ -z "$run_id" ]]; then
      printf 'No successful ecc-placeopt CI artifact found on main.\n' >&2
      return 1
    fi

    rm -rf "$download_dir"
    mkdir -p "$download_dir"
    printf 'Downloading ecc-placeopt from CI run %s\n' "$run_id"
    # Standalone PlaceOpt CI labels its portable build by architecture and flavor.
    gh run download "$run_id" \
      --repo openecos-projects/ecc-placeopt \
      --name ecc-placeopt --name ecc-placeopt-linux-x86_64-cpu \
      --dir "$download_dir"

    local archive expected
    local -a archives manifests
    mapfile -d '' -t archives < <(find "$download_dir" -type f -name 'ecc-placeopt*.tar.gz' -print0)
    if (( ${#archives[@]} != 1 )); then
      printf 'Expected one ecc-placeopt tarball, found %s.\n' "${#archives[@]}" >&2
      return 1
    fi
    archive="${archives[0]}"
    if [[ -f "$archive.sha256" ]]; then
      expected="$(awk 'NR == 1 {print $1}' "$archive.sha256")"
      [[ "$expected" =~ ^[a-fA-F0-9]{64}$ ]] || { echo 'Invalid PlaceOpt checksum' >&2; return 1; }
      printf '%s  %s\n' "$expected" "$archive" | sha256sum --check -
    fi
    python3 - "$archive" "$download_dir/runtime" <<'PYTHON'
import sys
import tarfile

with tarfile.open(sys.argv[1], "r:gz") as archive:
    archive.extractall(sys.argv[2], filter="data")
PYTHON
    mapfile -d '' -t manifests < <(find "$download_dir/runtime" -type f \
      -path '*/share/ecc-placeopt/build-manifest.json' -print0)
    if (( ${#manifests[@]} != 1 )); then
      printf 'Expected one PlaceOpt build manifest, found %s.\n' "${#manifests[@]}" >&2
      return 1
    fi
    source_root="${manifests[0]%/share/ecc-placeopt/build-manifest.json}"
  fi

  if ! is_portable_placeopt_runtime "$source_root"; then
    printf 'Invalid portable PlaceOpt runtime at %s.\n' "${source_root:-<empty>}" >&2
    return 1
  fi
  validate_placeopt_startup "$source_root"

  if [[ ! "$source_root" -ef "$stage_dir" ]]; then
    if [[ -d "$stage_dir" ]]; then
      find "$stage_dir" -type d -exec chmod u+w {} +
    fi
    rm -rf "$stage_dir"
    mkdir -p "$stage_dir"
    cp -a "$source_root/." "$stage_dir/"
    find "$stage_dir" -type d -exec chmod u+w {} +
  fi
  PLACEOPT_RUNTIME_ROOT="$stage_dir"
}

stage_placeopt_runtime() {
  local target="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources/binaries/ecc-placeopt"
  if [[ -d "$target" ]]; then
    find "$target" -type d -exec chmod u+w {} +
  fi
  rm -rf "$target" "$target.json"
  mkdir -p "$(dirname "$target")"
  cp -a "$PLACEOPT_RUNTIME_ROOT" "$target"
  validate_placeopt_startup "$target"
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
    "$binary_dir/ecc-placeopt/bin/ecc-placeopt"
  )

  for required_file in "${required_files[@]}"; do
    if [[ ! -x "$required_file" ]]; then
      printf 'required packaged binary is missing or not executable: %s\n' "$required_file" >&2
      missing=1
    fi
  done

  if [[ ! -f "$binary_dir/ecc-placeopt/share/ecc-placeopt/build-manifest.json" ]]; then
    printf 'required PlaceOpt build manifest is missing: %s\n' "$binary_dir/ecc-placeopt/share/ecc-placeopt/build-manifest.json" >&2
    missing=1
  fi

  if [[ "$missing" -ne 0 ]]; then
    return 1
  fi
}

if (( $# > 1 )) || [[ $# == 1 && "$1" != "--ecosup-only" && "$1" != "--placeopt-only" ]]; then
  echo "Usage: $0 [--ecosup-only|--placeopt-only]" >&2
  exit 2
fi

if [[ "${1:-}" == "--ecosup-only" ]]; then
  prepare_ecosup_binary
  stage_ecosup_binary
  exit 0
fi

if [[ "${1:-}" == "--placeopt-only" ]]; then
  prepare_placeopt_runtime
  stage_placeopt_runtime
  exit 0
fi

if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  if [[ ! -f "$PREBUILT_CHIP_VIEWER_BIN" || ! -x "$PREBUILT_CHIP_VIEWER_BIN" ]]; then
    printf 'PREBUILT_CHIP_VIEWER_BIN must be an executable file: %s\n' "$PREBUILT_CHIP_VIEWER_BIN" >&2
    exit 1
  fi
fi

prepare_ecosup_binary
if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  # The input may be in resources/. Share ecosup's temporary directory and EXIT trap.
  cp -- "$PREBUILT_CHIP_VIEWER_BIN" "$ECOSUP_TMP/chip-viewer-native"
else
  build_chip_viewer
fi
prepare_placeopt_runtime

# ECC is deliberately NOT staged: packages stay slim and acquire the pinned
# ECC bundle from the registry on first run (the CLI installer's slim path).
cd "$REPO_ROOT"
if [[ -d ecos/gui/apps/desktop-electron/resources/binaries/ecc-placeopt ]]; then
  find ecos/gui/apps/desktop-electron/resources/binaries/ecc-placeopt -type d -exec chmod u+w {} +
fi
rm -rf ecos/gui/apps/desktop-electron/resources
mkdir -p ecos/gui/apps/desktop-electron/resources/binaries
if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  install -Dm755 -- "$ECOSUP_TMP/chip-viewer-native" ecos/gui/apps/desktop-electron/resources/binaries/chip-viewer-native
else
  cp ecos/chip-viewer/target/release/chip-viewer-native ecos/gui/apps/desktop-electron/resources/binaries
fi
stage_ecosup_binary
stage_placeopt_runtime
bash ecos/scripts/stage-ecos-agent.sh
validate_packaged_binaries
