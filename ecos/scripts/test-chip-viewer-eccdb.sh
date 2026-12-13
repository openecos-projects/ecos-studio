#!/usr/bin/env bash
set -euo pipefail
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
unset ECCDB_BUILD_DIR ECCDB_SOURCE_DIR ECC_TOOLS_REPOSITORY
mkdir -p "$fixture/studio/ecos/"{scripts,chip-viewer} "$fixture/ecc-tools/src/database/eccdb"
cp "$(dirname "$0")/chip-viewer-eccdb.sh" "$fixture/studio/ecos/scripts/"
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
