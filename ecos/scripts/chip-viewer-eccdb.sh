#!/usr/bin/env bash
# Sourced by the development wrapper, tests and release packaging.
viewer_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../chip-viewer" && pwd -P)"
revision="$(tr -d '\r' < "$viewer_root/ecc-tools.rev")"
if [[ ! "$revision" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Invalid ecc-tools commit in $viewer_root/ecc-tools.rev" >&2
  exit 1
fi

for variable in CARGO_TARGET_DIR ECCDB_NATIVE_ROOT ECCDB_SOURCE_DIR ECCDB_BUILD_DIR ECC_TOOLS_REPOSITORY; do
  value="${!variable:-}"
  if [[ -n "$value" && "$value" != /* && "$value" != *:* ]]; then
    export "$variable=$PWD/$value"
  fi
done
native_root="${ECCDB_NATIVE_ROOT:-$viewer_root/target/native}/$revision"
export ECCDB_BUILD_DIR="${ECCDB_BUILD_DIR:-$native_root/build}"

use_viewer_eccdb_runtime() {
  if [[ -d "$ECCDB_BUILD_DIR" ]]; then
    export LD_LIBRARY_PATH="$ECCDB_BUILD_DIR${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
    export DYLD_LIBRARY_PATH="$ECCDB_BUILD_DIR${DYLD_LIBRARY_PATH:+:$DYLD_LIBRARY_PATH}"
    export PATH="$ECCDB_BUILD_DIR:$PATH"
  fi
}

checkout_viewer_eccdb() {
  local checkout="$native_root/source" repository="${ECC_TOOLS_REPOSITORY:-}"
  if [[ ! -d "$checkout/.git" ]]; then
    if [[ -z "$repository" ]]; then
      local sibling="$viewer_root/../../../ecc-tools"
      local submodule="$viewer_root/../../ecc/chipcompiler/thirdparty/ecc-tools"
      if git -C "$submodule" cat-file -e "$revision^{commit}" 2>/dev/null; then
        repository="$submodule"
      elif git -C "$sibling" cat-file -e "$revision^{commit}" 2>/dev/null; then
        repository="$sibling"
      else
        repository=https://github.com/openecos-projects/ecc-tools.git
      fi
    fi
    mkdir -p "$native_root"
    (
      set -e
      local scratch
      scratch="$(mktemp -d "$native_root/checkout.XXXXXXXX")"
      trap 'rm -rf "$scratch"' EXIT
      git init -q "$scratch"
      git -C "$scratch" fetch --no-tags --depth=1 "$repository" "$revision"
      git -C "$scratch" config core.autocrlf false
      git -C "$scratch" config core.longpaths true
      git -C "$scratch" checkout -q --detach "$revision"
      mv "$scratch" "$checkout"
    )
  fi
  if [[ "$(git -C "$checkout" rev-parse HEAD)" != "$revision" ||
        -n "$(git -C "$checkout" status --porcelain)" ]]; then
    echo "Unexpected or modified ECCDB checkout at $checkout. Set ECCDB_SOURCE_DIR for development." >&2
    return 1
  fi
  export ECCDB_SOURCE_DIR="$checkout/src/database/eccdb"
}

build_viewer_eccdb() {
  if [[ -z "${ECCDB_SOURCE_DIR:-}" ]]; then
    checkout_viewer_eccdb
  fi
  if [[ ! -f "$ECCDB_SOURCE_DIR/CMakeLists.txt" ]]; then
    printf 'ECCDB source not found at %s. Set ECCDB_SOURCE_DIR to the eccdb CMake source directory.\n' "$ECCDB_SOURCE_DIR" >&2
    return 1
  fi
  printf 'ChipViewer ECCDB source %s\nChipViewer ECCDB build %s\n' "$ECCDB_SOURCE_DIR" "$ECCDB_BUILD_DIR" >&2
  cmake -S "$ECCDB_SOURCE_DIR" -B "$ECCDB_BUILD_DIR" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DBoost_NO_BOOST_CMAKE=ON -DECCDB_BUILD_TESTS=OFF \
    -DECCDB_STANDALONE_LEF_DEF=ON -DECCDB_INSTALL_SDK=OFF
  cmake --build "$ECCDB_BUILD_DIR" --target eccdb_core_shared --parallel "${BUILD_JOBS:-8}"
}
