#!/usr/bin/env bash
set -euo pipefail
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
unset ECCDB_BUILD_DIR ECCDB_SOURCE_DIR ECC_TOOLS_REPOSITORY ECCDB_NATIVE_ROOT
mkdir -p "$fixture/studio/ecos/"{scripts,chip-viewer} "$fixture/ecc-tools/src/database/eccdb"
cp "$(dirname "$0")"/chip-viewer-{eccdb,native-wrapper}.sh "$fixture/studio/ecos/scripts/"
cd "$fixture/ecc-tools"
git init -q
git config user.email test@example.invalid
git config user.name Test
echo pinned >src/database/eccdb/CMakeLists.txt
git add src
git commit -qm pinned
git rev-parse HEAD >../studio/ecos/chip-viewer/ecc-tools.rev
echo newer >src/database/eccdb/CMakeLists.txt
git commit -qam newer
cd ../studio
source ecos/scripts/chip-viewer-eccdb.sh
checkout_viewer_eccdb
[[ "$(cat "$ECCDB_SOURCE_DIR/CMakeLists.txt")" == pinned ]]
[[ "$ECCDB_BUILD_DIR" == "$native_root/build" ]]
checkout_viewer_eccdb
echo local >"$ECCDB_SOURCE_DIR/CMakeLists.txt"
if checkout_viewer_eccdb 2>/dev/null; then
  echo 'Modified pinned source accepted' >&2
  exit 1
fi
[[ "$(cat "$ECCDB_SOURCE_DIR/CMakeLists.txt")" == local ]]

# A packaged build must not pick up the modified source restored under Cargo target.
(
  unset ECCDB_SOURCE_DIR ECCDB_BUILD_DIR
  export ECCDB_NATIVE_ROOT="$fixture/isolated native"
  source ecos/scripts/chip-viewer-eccdb.sh
  checkout_viewer_eccdb
  [[ "$ECCDB_SOURCE_DIR" == "$ECCDB_NATIVE_ROOT/$revision/source/src/database/eccdb" ]]
  [[ "$(cat "$ECCDB_SOURCE_DIR/CMakeLists.txt")" == pinned ]]
  echo edited >"$ECCDB_SOURCE_DIR/CMakeLists.txt"
  if checkout_viewer_eccdb 2>/dev/null; then
    echo 'Modified isolated source accepted' >&2
    exit 1
  fi
)
[[ "$(cat "$ECCDB_SOURCE_DIR/CMakeLists.txt")" == local ]]

# Run with the same Bash as the test, including the macOS system Bash 3.2.
mkdir "$fixture/bin"
printf '%s\n' '#!/bin/sh' 'exit 0' >"$fixture/bin/cmake"
printf '%s\n' '#!/bin/sh' 'printf "%s\n" "$@"' >"$fixture/bin/cargo"
chmod +x "$fixture/bin/"*
export PATH="$fixture/bin:$PATH"
unset ECCDB_RUST_CARGO_CONFIG
check_build_args() {
  "$BASH" ecos/scripts/chip-viewer-native-wrapper.sh --build-only >"$fixture/actual"
  printf '%s\n' build --release --locked "$@" --package chip-viewer-native --bin chip-viewer-native >"$fixture/expected"
  diff -u "$fixture/expected" "$fixture/actual"
}
check_build_args
export ECCDB_RUST_CARGO_CONFIG="$fixture/path with spaces/config.toml"
check_build_args --config "$ECCDB_RUST_CARGO_CONFIG"

# Both builds and interactive launches resolve relative paths before changing directories.
export CARGO_TARGET_DIR='relative target'
export ECCDB_SOURCE_DIR=eccdb-source ECCDB_BUILD_DIR=eccdb-build
mkdir -p "$CARGO_TARGET_DIR/release" "$ECCDB_SOURCE_DIR"
touch "$ECCDB_SOURCE_DIR/CMakeLists.txt"
viewer="$CARGO_TARGET_DIR/release/chip-viewer-native"
printf '%s\n' '#!/bin/sh' 'printf "%s\n" "$@"' >"$viewer"
chmod +x "$viewer"
printf '%s\n' '#!/bin/sh' 'printf "%s\n" "$CARGO_TARGET_DIR"' >"$fixture/bin/cargo"
wrapper=ecos/scripts/chip-viewer-native-wrapper.sh
[[ "$("$BASH" "$wrapper" --build-only)" == "$PWD/$CARGO_TARGET_DIR" ]]
[[ "$("$BASH" "$wrapper" --mode replay)" == $'--mode\nreplay' ]]
