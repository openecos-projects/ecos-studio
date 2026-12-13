#!/usr/bin/env python3
"""Pick DEF owner geometry through the native X11 viewer and verify source identity."""

import argparse
import json
from pathlib import Path

from native_wire_edit_e2e import Viewer

TESTS = Path(__file__).resolve().parent
FIXTURES = TESTS.parents[2] / "crates/chip-view-backend/tests/fixtures"
BLOCKAGE, FILL, SLOT = 9, 10, 16
RECT, POLYGON = 5, 6


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--eccdb-library-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    viewer = Viewer(args, "fill", ["--native-canvas-def", str(TESTS / "fixtures/owner_pick.def"),
                                   "--native-canvas-lef", str(FIXTURES / "placed_pin.lef")], False)
    try:
        viewer.screenshot("initial")
        selected = {}
        for name, x, y, domain, kind in [
            ("blockage", 3500, 9500, BLOCKAGE, POLYGON),
            ("slot", 7000, 9500, SLOT, POLYGON),
            ("rectangle", 3000, 5000, FILL, RECT),
            ("mixed-polygon", 7000, 5000, FILL, POLYGON),
            ("polygon", 11000, 5000, FILL, POLYGON),
            ("via-first", 14000, 5000, FILL, RECT),
            ("via-second", 16000, 5000, FILL, RECT),
        ]:
            viewer.click_design_point((x, y))
            viewer.wait("canvas", lambda event: event["selection_panel_open"], name)
            viewer.screenshot(name)
            frames = (viewer.output / "frames.jsonl").read_text()
            row = json.loads(frames[:frames.rfind("\n")].splitlines()[-1])["selected_detail"]
            assert (row["owner_domain"], row["kind"]) == (domain, kind), row
            lx, ly, hx, hy = row["bounds"]
            assert lx <= x <= hx and ly <= y <= hy, row
            selected[name] = row

        owners = {name: row["owner"] for name, row in selected.items()}
        assert owners["rectangle"] == owners["mixed-polygon"]
        assert owners["via-first"] == owners["via-second"]
        assert len({owners["rectangle"], owners["polygon"], owners["via-first"]}) == 3
        viewer.tap(0xff1b)  # XK_Escape
        viewer.wait("canvas", lambda event: not event["selection_panel_open"], "selection dismissed")
        viewer.screenshot("after-escape")
        result = {"selected": selected, **viewer.close()}
        (args.output / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    finally:
        if viewer.process.poll() is None:
            viewer.process.terminate()
            viewer.process.wait()


if __name__ == "__main__":
    main()
