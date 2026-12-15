# Native viewer regression tests

Run these commands from `ecos/chip-viewer` with the pinned ECCDB build configured
as described in [AGENTS.md](../../../AGENTS.md).

```bash
cargo fmt --all -- --check
cargo test --workspace --locked
cargo tree --workspace --locked --all-features -e all
cargo build --release --locked -p chipgeom-probe
```

The viewer and probe both use the CXX backend. Run comparisons from an independent
checkout of the baseline. Check the workspace dependency graph as well as the
application behavior. An empty legacy trace alone cannot establish which source
was used. Use a separate output directory for each run and keep results outside Git.

## Native source identity and route editing

From the chip-viewer directory, set ECCDB_LIBRARY_DIR to the directory containing
the matching libeccdb_core.so. Use fresh output directories for each run.

```bash
tests=apps/chip-viewer-native/tests
common=(--binary target/release/chip-viewer-native --eccdb-library-dir "$ECCDB_LIBRARY_DIR")
artifacts=$(mktemp -d)
xvfb-run -a -s '-screen 0 1920x1080x24' python3 "$tests/native_owner_pick_e2e.py" \
  "${common[@]}" --output "$artifacts/owners"
xvfb-run -a -s '-screen 0 1920x1080x24' python3 "$tests/native_wire_edit_e2e.py" \
  "${common[@]}" --lef crates/chip-view-backend/tests/fixtures/placed_pin.lef \
  --def-file "$tests/fixtures/wire_move.def" --output "$artifacts/wires"
```

The first replay checks Blockage, Slot, mixed Fill and repeated Via origins.
The second edits routes, rejects a fixed route and reopens the saved snapshot.
Both capture frames, check that Escape dismisses Selection and require an empty
legacy DB trace. Inspect the PNGs alongside result.json.

## Drag editing with real X11 input

Use the same `tests`, `common` and `artifacts` variables as above. Install Pillow
with animated WebP support, Xvfb, xwininfo and libXtst. Use a scale factor of
1 for the 1200×900 window. The wire scenario clicks the Physical Layers and
Drawing Data **All** buttons at their positions at this size.

```bash
for renderer in gpu egui-only; do
  for scenario in macros staged wires; do
    xvfb-run -a -s '-screen 0 1920x1080x24' python3 "$tests/native_drag_edit_e2e.py" \
      "${common[@]}" --scenario "$scenario" --renderer "$renderer" \
      --output "$artifacts/drag-$renderer-$scenario" || exit 1
  done
done
```

The script holds the left mouse button for 15 motion events. It reads the
preview, revision, geometry epoch and dirty flag before release, then checks
the resulting change. It uses the regular Save button, closes the window,
opens the saved ECCDB in a new process and picks each target. Inspect
`edit/gestures.jsonl`, the WebP motion captures, PNGs and `reopen/target-*.png`.
Capture delays and WebP encoding are included in elapsed time.

- **macros** covers collision rejection, Escape, Undo/Redo, Shift and Ctrl
  selection, group clamping and marquee selection followed by a group drag.
- **staged** covers Escape, dropping outside the core and a successful drop
  from the staging area into the design.
- **wires** covers a fixed route, outside-canvas release, Escape, a drag with
  Selection open, Discard and separate moves of regular and special segments
  and VIAs. A move translates one selected source. Attached wires are not rerouted.
