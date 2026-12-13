#!/usr/bin/env bash
set -euo pipefail

SCRIPT_FILE="$(dirname "${BASH_SOURCE[0]}")"
REPO_ROOT="$(cd "$SCRIPT_FILE/../.." && pwd)"

for native_path_variable in CARGO_TARGET_DIR ECCDB_SOURCE_DIR ECCDB_BUILD_DIR; do
  native_path="${!native_path_variable:-}"
  if [[ -n "$native_path" && "$native_path" != /* ]]; then
    export "$native_path_variable=$PWD/$native_path"
  fi
done

build_chip_viewer() {
  local eccdb_source
  if [[ -n "${ECCDB_SOURCE_DIR:-}" ]]; then
    eccdb_source="$ECCDB_SOURCE_DIR"
  elif [[ -f "$REPO_ROOT/../ecc-tools/src/database/eccdb/CMakeLists.txt" ]]; then
    eccdb_source="$REPO_ROOT/../ecc-tools/src/database/eccdb"
  else
    eccdb_source="$REPO_ROOT/ecc/chipcompiler/thirdparty/ecc-tools/src/database/eccdb"
  fi
  local eccdb_build="${ECCDB_BUILD_DIR:-$REPO_ROOT/ecc/build/chip-viewer-eccdb}"
  if [[ ! -f "$eccdb_source/CMakeLists.txt" ]]; then
    printf 'ECCDB source not found at %s. Set ECCDB_SOURCE_DIR to the eccdb CMake source directory.\n' "$eccdb_source" >&2
    return 1
  fi
  eccdb_source="$(cd "$eccdb_source" && pwd -P)"
  printf 'ChipViewer ECCDB source %s\nChipViewer ECCDB build %s\n' "$eccdb_source" "$eccdb_build" >&2
  cmake -S "$eccdb_source" -B "$eccdb_build" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release \
    -DBoost_NO_BOOST_CMAKE=ON \
    -DECCDB_BUILD_TESTS=OFF \
    -DECCDB_STANDALONE_LEF_DEF=ON \
    -DECCDB_INSTALL_SDK=OFF
  cmake --build "$eccdb_build" --target eccdb_core_shared --parallel "${BUILD_JOBS:-8}"
  export ECCDB_SOURCE_DIR="$eccdb_source"
  export ECCDB_BUILD_DIR="$eccdb_build"

  cd "$REPO_ROOT/ecos/chip-viewer"

  local cargo_config_args=()
  if [[ -n "${ECCDB_RUST_CARGO_CONFIG:-}" ]]; then
    cargo_config_args+=(--config "$ECCDB_RUST_CARGO_CONFIG")
  fi
  cargo build --release "${cargo_config_args[@]}" -p chip-viewer-native
}

build_agent_provider() {
  bash "$REPO_ROOT/.github/scripts/build-agent.sh"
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
}

validate_packaged_binaries() {
  local binary_dir="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources/binaries"
  local agent_dir="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources/agent"
  local missing=0

  local required_files=(
    "$binary_dir/chip-viewer-native"
    "$binary_dir/eccdb/libeccdb_core.so.1"
    "$binary_dir/eccdb/libxxhash.so.0"
    "$binary_dir/eccdb/libzstd.so.1"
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

  if [[ ! -x "$agent_dir/ecos-agent" ]]; then
    printf 'required packaged agent provider is missing or not executable: %s\n' "$agent_dir/ecos-agent" >&2
    missing=1
  fi

  if [[ ! -f "$agent_dir/agent-provider.json" ]]; then
    printf 'required packaged agent manifest is missing: %s\n' "$agent_dir/agent-provider.json" >&2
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
build_agent_provider
prepare_sizer_runtime

# ECC is deliberately NOT staged: packages stay slim and acquire the pinned
# ECC bundle from the registry on first run (the CLI installer's slim path).
cd "$REPO_ROOT"
if [[ -d ecos/gui/apps/desktop-electron/resources/binaries/sizer ]]; then
  find ecos/gui/apps/desktop-electron/resources/binaries/sizer -type d -exec chmod u+w {} +
fi
rm -rf ecos/gui/apps/desktop-electron/resources
mkdir -p ecos/gui/apps/desktop-electron/resources/{agent,binaries}
bash ecos/scripts/stage-chip-viewer-linux.sh \
  "${CARGO_TARGET_DIR:-$REPO_ROOT/ecos/chip-viewer/target}/release/chip-viewer-native" \
  "$ECCDB_BUILD_DIR" ecos/gui/apps/desktop-electron/resources/binaries
stage_sizer_runtime
cp ecos/agent/dist/ecos-agent ecos/gui/apps/desktop-electron/resources/agent
cp ecos/agent/agent-provider.packaged.json ecos/gui/apps/desktop-electron/resources/agent/agent-provider.json
validate_packaged_binaries
