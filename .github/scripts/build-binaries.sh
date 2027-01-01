#!/usr/bin/env bash
set -euo pipefail

SCRIPT_FILE="$(dirname "${BASH_SOURCE[0]}")"
REPO_ROOT="$(cd "$SCRIPT_FILE/../.." && pwd)"
ECCDB_LIBRARIES=(libeccdb_core.so.1 libxxhash.so.0 libzstd.so.1)

build_chip_viewer() {
  source "$REPO_ROOT/ecos/scripts/chip-viewer-eccdb.sh"
  bash "$REPO_ROOT/ecos/scripts/chip-viewer-native-wrapper.sh" --build-only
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

read_sizer_revision() {
  python3 - "${ECC_REVISION_TOML:-$REPO_ROOT/ecc/.github/revision.toml}" <<'PY'
import re
import sys
import tomllib

path = sys.argv[1]
try:
    with open(path, "rb") as file:
        sizer = tomllib.load(file).get("sizer")
    if not isinstance(sizer, dict):
        raise ValueError("missing or invalid [sizer] table")

    name = r"[A-Za-z0-9_-][A-Za-z0-9_.-]*"
    for key, pattern in (("repo", f"{name}/{name}"), ("artifact", name), ("archive", name)):
        value = sizer.get(key)
        if not isinstance(value, str) or ".." in value or not re.fullmatch(pattern, value):
            raise ValueError(f"invalid [sizer].{key}")
    run_id = sizer.get("run_id")
    if type(run_id) is not int or run_id <= 0:
        raise ValueError("[sizer].run_id must be a positive integer")
    sha256 = sizer.get("sha256")
    if not isinstance(sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", sha256):
        raise ValueError("[sizer].sha256 must be 64 lowercase hex digits")
except (OSError, ValueError) as error:
    sys.exit(f"Cannot read Sizer pin from {path}: {error}. "
             "Initialize the ecc submodule or set CHIPCOMPILER_ECC_SIZER_ROOT.")

print(sizer["repo"], run_id, sizer["artifact"], sizer["archive"], sha256)
PY
}

prepare_sizer_runtime() {
  local source_root="${CHIPCOMPILER_ECC_SIZER_ROOT:-}"
  local download_dir="$REPO_ROOT/ecc/dist/ecc-sizer-download"
  local stage_dir="$REPO_ROOT/ecc/dist/ecos-sizer-runtime"

  if ! is_portable_sizer_runtime "$source_root"; then
    local revision repo run_id artifact archive_name expected_sha256
    revision="$(read_sizer_revision)" || return 1
    read -r repo run_id artifact archive_name expected_sha256 <<<"$revision"

    if ! command -v gh >/dev/null 2>&1; then
      printf 'Sizer runtime not found; set CHIPCOMPILER_ECC_SIZER_ROOT or install gh for artifact download.\n' >&2
      return 1
    fi

    rm -rf "$download_dir"
    mkdir -p "$download_dir"
    printf 'Downloading %s from %s CI run %s\n' "$artifact" "$repo" "$run_id"
    gh run download "$run_id" \
      --repo "$repo" \
      --name "$artifact" \
      --dir "$download_dir/artifact"

    local archive
    archive="$(find "$download_dir/artifact" -type f -name "$archive_name" -print -quit)"
    if [[ -z "$archive" ]]; then
      printf 'Downloaded %s artifact does not contain %s.\n' "$artifact" "$archive_name" >&2
      return 1
    fi
    printf '%s  %s\n' "$expected_sha256" "$archive" | sha256sum -c -
    mkdir "$download_dir/runtime"
    tar -xzf "$archive" -C "$download_dir/runtime"
    source_root="$(find "$download_dir/runtime" -type f -path '*/src/sizer_os.tcl' -printf '%h\n' | sed 's#/src$##' | head -n 1)"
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
  local missing=0 library required_file
  validate_ecosup_binary "$binary_dir/ecosup"

  local required_files=(
    "$binary_dir/chip-viewer-native"
    "$binary_dir/sizer/bin/Sizer"
    "$binary_dir/sizer/libexec/Sizer"
    "$binary_dir/sizer/lib/ld-linux-x86-64.so.2"
  )
  for library in "${ECCDB_LIBRARIES[@]}"; do
    required_files+=("$binary_dir/eccdb/$library")
  done

  for required_file in "${required_files[@]}"; do
    if [[ ! -f "$required_file" || ! -x "$required_file" ]]; then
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

if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  if [[ ! -f "$PREBUILT_CHIP_VIEWER_BIN" || ! -x "$PREBUILT_CHIP_VIEWER_BIN" ]]; then
    printf 'PREBUILT_CHIP_VIEWER_BIN must be an executable file: %s\n' "$PREBUILT_CHIP_VIEWER_BIN" >&2
    exit 1
  fi
  prebuilt_lib_dir="$(dirname -- "$PREBUILT_CHIP_VIEWER_BIN")/eccdb"
  for library in "${ECCDB_LIBRARIES[@]}"; do
    if [[ ! -f "$prebuilt_lib_dir/$library" || ! -s "$prebuilt_lib_dir/$library" ]]; then
      printf 'PREBUILT_CHIP_VIEWER_BIN requires a nonempty library: %s\n' "$prebuilt_lib_dir/$library" >&2
      exit 1
    fi
  done
fi

prepare_ecosup_binary
if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  # The input may be in resources/. Share ecosup's temporary directory and EXIT trap.
  cp -- "$PREBUILT_CHIP_VIEWER_BIN" "$ECOSUP_TMP/chip-viewer-native"
  for library in "${ECCDB_LIBRARIES[@]}"; do
    install -Dm755 -- "$prebuilt_lib_dir/$library" "$ECOSUP_TMP/eccdb/$library"
  done
else
  build_chip_viewer
fi
prepare_sizer_runtime

# ECC is deliberately NOT staged: packages stay slim and acquire the pinned
# ECC bundle from the registry on first run (the CLI installer's slim path).
cd "$REPO_ROOT"
if [[ -d ecos/gui/apps/desktop-electron/resources/binaries/sizer ]]; then
  find ecos/gui/apps/desktop-electron/resources/binaries/sizer -type d -exec chmod u+w {} +
fi
rm -rf ecos/gui/apps/desktop-electron/resources
binary_dir=ecos/gui/apps/desktop-electron/resources/binaries
mkdir -p "$binary_dir"
if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  install -m755 -- "$ECOSUP_TMP/chip-viewer-native" "$binary_dir/"
  cp -a "$ECOSUP_TMP/eccdb" "$binary_dir/"
else
  bash ecos/scripts/stage-chip-viewer-linux.sh \
    "${CARGO_TARGET_DIR:-$REPO_ROOT/ecos/chip-viewer/target}/release/chip-viewer-native" \
    "$ECCDB_BUILD_DIR" "$binary_dir"
fi
stage_ecosup_binary
stage_sizer_runtime
bash ecos/scripts/stage-ecos-agent.sh
validate_packaged_binaries
