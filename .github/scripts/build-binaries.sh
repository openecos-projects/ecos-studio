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
  if ! output="$(env -u LD_LIBRARY_PATH -u LD_PRELOAD timeout 10 \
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

validate_packaged_binaries() {
  local binary_dir="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources/binaries"
  local missing=0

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

if [[ "${1:-}" == "--sizer-only" ]]; then
  prepare_sizer_runtime
  stage_sizer_runtime
  exit 0
fi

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
stage_sizer_runtime
bash ecos/scripts/stage-ecos-agent.sh
validate_packaged_binaries
