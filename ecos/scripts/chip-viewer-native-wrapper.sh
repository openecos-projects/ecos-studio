#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$repo_root/ecos/scripts/chip-viewer-eccdb.sh"
cd "$viewer_root"
if [[ "${1:-}" == "--build-only" ]]; then
  shift
  if (($# > 0)); then
    printf '%s\n' 'Unexpected arguments for Chip Viewer build-only mode.' >&2
    exit 64
  fi
  build_viewer_eccdb
  if [[ -n "${ECCDB_RUST_CARGO_CONFIG:-}" ]]; then
    exec cargo build --release --locked --config "$ECCDB_RUST_CARGO_CONFIG" --package chip-viewer-native --bin chip-viewer-native
  fi
  exec cargo build --release --locked --package chip-viewer-native --bin chip-viewer-native
fi
# Interactive launches must never wait for compilation or Cargo's build lock.
if [[ -d "$ECCDB_BUILD_DIR" ]]; then
  export LD_LIBRARY_PATH="$ECCDB_BUILD_DIR${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  export DYLD_LIBRARY_PATH="$ECCDB_BUILD_DIR${DYLD_LIBRARY_PATH:+:$DYLD_LIBRARY_PATH}"
  export PATH="$ECCDB_BUILD_DIR:$PATH"
fi
viewer_target="${CARGO_TARGET_DIR:-target}"
viewer_binary="$viewer_target/release/chip-viewer-native"
if [[ ! -x "$viewer_binary" ]]; then
  echo "Chip Viewer is not built. Run: bash $repo_root/ecos/scripts/chip-viewer-native-wrapper.sh --build-only" >&2
  exit 1
fi
if (($# > 0)); then
  exec "$viewer_binary" "$@"
fi
exec "$viewer_binary"
