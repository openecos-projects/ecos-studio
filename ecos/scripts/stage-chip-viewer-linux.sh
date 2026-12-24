#!/usr/bin/env bash
set -euo pipefail

viewer="${1:?ChipViewer executable required}"
eccdb_build="${2:?ECCDB build directory required}"
destination="${3:?Binary staging directory required}"
core="$eccdb_build/libeccdb_core.so.1"
library_dir="$destination/eccdb"

if ! command -v patchelf >/dev/null; then
  printf 'patchelf is required to stage the ChipViewer runtime.\n' >&2
  exit 1
fi

# Copy under the loader's SONAME so packaging does not depend on symlink handling.
mkdir -p "$library_dir"
install -m 755 "$viewer" "$destination/chip-viewer-native"
install -m 755 "$core" "$library_dir/libeccdb_core.so.1"
for soname in libxxhash.so.0 libzstd.so.1; do
  if ! patchelf --print-needed "$core" | grep -Fxq "$soname"; then
    printf 'ECCDB release library must link %s. Check its build dependencies.\n' "$soname" >&2
    exit 1
  fi
  dependency="$(ldd "$core" | awk -v soname="$soname" '$1 == soname && $3 ~ /^\// { print $3 }')"
  if [[ ! -f "$dependency" ]]; then
    printf 'Cannot resolve ChipViewer runtime library %s.\n' "$soname" >&2
    exit 1
  fi
  install -m 755 "$dependency" "$library_dir/$soname"
done

# Studio can pass an external ECC runtime's library directory to the Viewer.
# Keep the matched ECCDB libraries ahead of that directory on Linux.
patchelf --force-rpath --set-rpath '$ORIGIN' "$library_dir/libeccdb_core.so.1"
patchelf --force-rpath --set-rpath '$ORIGIN/eccdb' "$destination/chip-viewer-native"
env -u LD_LIBRARY_PATH -u LD_PRELOAD "$destination/chip-viewer-native" --help >/dev/null

# Loading any of these stand-ins instead of the bundled libraries must fail.
(
  shadow="$(mktemp -d)"
  trap 'rm -rf "$shadow"' EXIT
  touch "$shadow"/{libeccdb_core.so.1,libxxhash.so.0,libzstd.so.1}
  env -u LD_PRELOAD LD_LIBRARY_PATH="$shadow" "$destination/chip-viewer-native" --help >/dev/null
)
