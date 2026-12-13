#!/usr/bin/env bash
set -euo pipefail

for native_path_variable in CARGO_TARGET_DIR ECCDB_SOURCE_DIR ECCDB_BUILD_DIR; do
  native_path="${!native_path_variable:-}"
  if [[ -n "$native_path" && "$native_path" != /* ]]; then
    export "$native_path_variable=$PWD/$native_path"
  fi
done

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root/ecos/chip-viewer"
eccdb_build="${ECCDB_BUILD_DIR:-$repo_root/ecc/build/chip-viewer-eccdb}"
if [[ -d "$eccdb_build" ]]; then
  export LD_LIBRARY_PATH="$eccdb_build${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
if [[ "${1:-}" == "--build-only" ]]; then
  shift
  if (($# > 0)); then
    printf '%s\n' 'Unexpected arguments for Chip Viewer build-only mode.' >&2
    exit 64
  fi
  if [[ -n "${ECCDB_SOURCE_DIR:-}" ]]; then
    eccdb_source="$ECCDB_SOURCE_DIR"
  elif [[ -f "$repo_root/../ecc-tools/src/database/eccdb/CMakeLists.txt" ]]; then
    eccdb_source="$repo_root/../ecc-tools/src/database/eccdb"
  else
    eccdb_source="$repo_root/ecc/chipcompiler/thirdparty/ecc-tools/src/database/eccdb"
  fi
  if [[ ! -f "$eccdb_source/CMakeLists.txt" ]]; then
    printf 'ECCDB source not found at %s. Set ECCDB_SOURCE_DIR to the eccdb CMake source directory.\n' "$eccdb_source" >&2
    exit 1
  fi
  eccdb_source="$(cd "$eccdb_source" && pwd -P)"
  printf 'ChipViewer ECCDB source %s\nChipViewer ECCDB build %s\n' "$eccdb_source" "$eccdb_build" >&2
  export ECCDB_SOURCE_DIR="$eccdb_source"
  export ECCDB_BUILD_DIR="$eccdb_build"
  cmake -S "$ECCDB_SOURCE_DIR" -B "$ECCDB_BUILD_DIR" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DBoost_NO_BOOST_CMAKE=ON -DECCDB_BUILD_TESTS=OFF \
    -DECCDB_STANDALONE_LEF_DEF=ON -DECCDB_INSTALL_SDK=OFF
  cmake --build "$ECCDB_BUILD_DIR" --target eccdb_core_shared --parallel "${BUILD_JOBS:-8}"
  cargo_config_args=()
  if [[ -n "${ECCDB_RUST_CARGO_CONFIG:-}" ]]; then
    cargo_config_args+=(--config "$ECCDB_RUST_CARGO_CONFIG")
  fi
  exec cargo build --release "${cargo_config_args[@]}" --package chip-viewer-native --bin chip-viewer-native
fi
# Interactive launches must never wait for compilation or Cargo's build lock.
viewer_target="${CARGO_TARGET_DIR:-target}"
viewer_binary="$viewer_target/release/chip-viewer-native"
if [[ ! -x "$viewer_binary" ]]; then
  echo "Chip Viewer is not built. Run: bash $repo_root/ecos/scripts/chip-viewer-native-wrapper.sh --build-only" >&2
  exit 1
fi
exec "$viewer_binary" "$@"
