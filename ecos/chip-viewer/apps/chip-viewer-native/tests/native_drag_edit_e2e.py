#!/usr/bin/env python3
"""Drag macros and routing in the real native editor and reopen each saved layout."""

import argparse
import json
import os
from pathlib import Path
import signal
import time

from native_wire_edit_e2e import Viewer

FIX = Path(__file__).resolve().parent / "fixtures"
ROUTE_LEF = FIX.parents[3] / "crates/chip-view-backend/tests/fixtures/placed_pin.lef"


def translated(bounds, delta):
    return [value + delta[axis % 2] for axis, value in enumerate(bounds)]


def center(bounds):
    return [(bounds[0] + bounds[2]) // 2, (bounds[1] + bounds[3]) // 2]


class Editor(Viewer):
    def chord(self, symbol, shift=False):
        self.key(0xffe3, 1)
        if shift:
            self.key(0xffe1, 1)
        self.tap(ord(symbol))
        if shift:
            self.key(0xffe1, 0)
        self.key(0xffe3, 0)
        time.sleep(0.25)

    def pick(self, point, kind, bounds=None, *, keep_panel=False):
        self.click_design_point(point)
        selected = self.wait("canvas", lambda e: e["kind"] == kind and
                             (bounds is None or e["bounds"] == bounds) and
                             e["bounds"][0] <= point[0] <= e["bounds"][2] and
                             e["bounds"][1] <= point[1] <= e["bounds"][3], f"pick {point}")
        if selected["selection_panel_open"] and not keep_panel:
            time.sleep(0.3)
            self.click_rect(self.latest("popup_close")["close"])
            self.wait("canvas", lambda e: not e["selection_panel_open"], "close selection")
            time.sleep(0.35)  # Let the closing popup stop intercepting pointer input.
        return selected

    def drag(self, name, point, pixels, *, cancel=False, reject=False, marquee=False,
             clamp=None, macros=None, outside=False):
        before = self.latest("canvas")
        box, world = before["canvas"], before["world"]
        scale = before["zoom"] * min((box[2] - box[0]) / (world["hx"] - world["lx"]),
                                     (box[3] - box[1]) / (world["hy"] - world["ly"]))
        delta = [round(pixels[0] / scale), round(-pixels[1] / scale)]
        if clamp is not None:
            delta[0] = clamp
        start = self.design_pixel(point)
        self.pointer(*start)
        self.screenshot(name + "-before")
        path = [start]
        frames = [self.capture.capture(self.window)]

        def left(down):
            assert self.xtst.XTestFakeButtonEvent(self.display, 1, int(down), 0)
            self.x11.XSync(self.display, 0)
            time.sleep(0.1)

        left(True)
        try:
            # Include the first few pixels below egui's drag threshold.
            for n in range(1, 16):
                pos = tuple(start[k] + round(pixels[k] * n / 15) for k in range(2))
                self.pointer(*pos)
                path.append(pos)
                frames.append(self.capture.capture(self.window))
                if n == 7:
                    self.screenshot(name + "-mid")
            self.screenshot(name + "-held")
            held = self.latest("canvas")
            for key in ("revision", "geometry_epoch", "dirty", "pan"):
                assert held[key] == before[key], (name, key, before, held)
            if macros:
                expected = {key: translated(rect, delta) for key, rect in macros.items()}
                assert dict(held["macro_preview"]) == expected, (name, expected, held)
                assert bool(held["macro_error"]) == reject, held
            if not marquee and before["kind"] in (1, 2) and not reject and not outside:
                assert held["bounds"] == before["bounds"]
                assert held["preview"], held
                assert [held["preview"][k] for k in ("lx", "ly", "hx", "hy")] == translated(before["bounds"], delta)
            if cancel:
                self.tap(0xff1b)
                self.screenshot(name + "-escape")
        finally:
            left(False)
        self.screenshot(name + "-released")
        after = self.latest("canvas")
        frames.append(self.capture.capture(self.window))
        frames[0].save(self.output / f"{name}.webp", save_all=True, append_images=frames[1:],
                       lossless=True, duration=[650] + [95] * 14 + [850, 1300], loop=0)
        assert not after["preview"] and not after["macro_preview"] and after["pan"] == before["pan"]
        commits = int(not (cancel or reject or marquee or outside))
        for key in ("revision", "geometry_epoch"):
            assert after[key] == before[key] + commits, (name, key, before, after)
        if commits:
            assert after["dirty"], after
            if before["bounds"] and after["source"] == before["source"]:
                assert after["bounds"] == translated(before["bounds"], delta), (name, delta, after)
        else:
            assert before["dirty"] == after["dirty"], after
        result = dict(name=name, path=path, delta_dbu=delta, before=before, held=held, after=after)
        with (self.output / "gestures.jsonl").open("a") as stream:
            stream.write(json.dumps(result) + "\n")
        print(name, after["revision"], after["bounds"], after["status"], flush=True)
        return delta

    def discard(self):
        self.click_rect(self.latest("session_controls")["discard"])
        self.wait("canvas", lambda e: not e["dirty"] and e["status"] == "Discarded layout changes",
                  "discard")
        self.screenshot("discarded")

    def save(self):
        self.click_rect(self.latest("session_controls")["save"])
        self.wait("canvas", lambda e: not e["dirty"] and e["status"] == "Saved ECCDB snapshot", "save")
        self.screenshot("saved")


def macros(v):
    a, b = [3000, 4000, 5000, 5000], [11000, 8000, 13000, 9000]
    v.pick(center(a), 5, a)
    v.drag("cancel", center(a), (55, -23), cancel=True, macros={"U0": a})
    v.pick(center(a), 5, a)
    v.drag("collision", center(a), (170, -85), reject=True, macros={"U0": a})
    v.pick(center(a), 5, a)
    delta = v.drag("single", center(a), (45, -30), macros={"U0": a})
    moved = translated(a, delta)
    v.pick(center(moved), 5, moved)
    v.chord("z")
    v.pick(center(a), 5, a)
    v.screenshot("undone")
    v.chord("z", shift=True)
    v.pick(center(moved), 5, moved)
    v.screenshot("redone")
    v.key(0xffe1, 1)
    v.click_design_point(center(b))
    v.key(0xffe1, 0)
    v.screenshot("shift-added")
    both = {"U0": moved, "U1": b}
    assert v.latest("canvas")["macro_selection"] == list(both)
    for index, expected in enumerate([["U0"], list(both)]):
        v.key(0xffe3, 1)
        v.click_design_point(center(b))
        v.key(0xffe3, 0)
        v.wait("canvas", lambda e: e["macro_selection"] == expected, "Ctrl toggle U1")
        v.screenshot(f"toggle-{index}")
    shift = v.drag("group", center(moved), (205, 35), clamp=7000, macros=both)
    group = [translated(rect, shift) for rect in (moved, b)]
    for rect in group:
        v.pick(center(rect), 5, rect)
    v.chord("z")
    v.pick(center(moved), 5, moved)
    v.pick(center(b), 5, b)
    v.tap(0xff1b)
    v.drag("marquee", (1700, 10800), (273, 155), marquee=True)
    assert set(v.latest("canvas")["macro_selection"]) == set(both)
    delta = v.drag("marquee-group", center(moved), (44, 38), macros=both)
    return [(5, translated(rect, delta)) for rect in (moved, b)]


def staged(v):
    slot = [-2000, 0, 0, 1000]
    assert v.latest("canvas")["world"]["lx"] <= slot[0]
    staged = {"U_STAGE": slot}
    v.drag("slot-cancel", center(slot), (145, -112), cancel=True, macros=staged)
    v.drag("slot-outside", center(slot), (0, -45), reject=True, macros=staged)
    delta = v.drag("stage-to-core", center(slot), (180, -132), macros=staged)
    placed = translated(slot, delta)
    v.pick(center(placed), 5, placed)
    return [(5, placed)]


def wires(v):
    fixed = v.pick((2000, 3000), 1, keep_panel=True)
    v.drag("fixed", (2000, 3000), (42, -30), reject=True)
    assert "fixed" in v.latest("canvas")["status"].lower()
    v.pick((2000, 3000), 1, fixed["bounds"])
    v.pick((2000, 1000), 1)
    v.drag("outside-canvas", (2000, 1000), (-155, -30), outside=True)
    v.drag("cancel", (2000, 1000), (45, 0), cancel=True)
    original = v.pick((2000, 1000), 1, keep_panel=True)
    v.drag("temporary", (2000, 1000), (22, 0))
    v.discard()
    v.pick((2000, 1000), 1, original["bounds"])
    moved = []
    for name, point, kind, pixels in [
        ("signal-segment", (2000, 1000), 1, (45, -30)),
        ("signal-via", (4000, 1000), 2, (15, -67)),
        ("special-segment", (7000, 1000), 1, (-16, -53)),
        ("special-via", (8000, 1000), 2, (21, -82)),
    ]:
        if kind == 2:
            # Hide M1 to select V1/M2 while the via still overlaps the segment.
            v.click(v.latest("canvas")["canvas"][2] + 23, 169)
            time.sleep(0.4)
        before = v.pick(point, kind)
        v.drag(name + "-disconnect", point, pixels, reject=True)
        assert "disconnect" in v.latest("canvas")["status"].lower()
        v.pick(point, kind, before["bounds"])
        delta = v.drag(name, point, (22 if name.startswith("signal") else 15, 0))
        bounds = translated(before["bounds"], delta)
        assert v.latest("canvas")["source"] == before["source"]
        v.pick(center(bounds), kind, bounds)
        moved.append((kind, bounds))
        if kind == 2:
            v.click(v.latest("canvas")["canvas"][2] + 23, 169)
            time.sleep(0.4)
    return moved


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("binary", "eccdb-library-dir", "output"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--scenario", choices=("macros", "wires", "staged"), required=True)
    parser.add_argument("--renderer", choices=("gpu", "egui-only"), default="gpu")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    macro = args.scenario != "wires"
    design = FIX / ("drag_macros.def" if macro else "wire_move.def")
    if args.scenario == "staged":
        text = design.read_text().replace("COMPONENTS 2 ;", "COMPONENTS 3 ;")
        design = args.output / "staged.def"
        design.write_text(text.replace("END COMPONENTS", "  - U_STAGE CELL + UNPLACED ;\nEND COMPONENTS"))
    source = ["--native-canvas-def", str(design),
              "--native-canvas-lef", str(FIX / "drag_macros.lef" if macro else ROUTE_LEF)]
    editor = None
    try:
        editor = Editor(args, "edit", source, True, renderer=args.renderer, all_visible=False)
        editor.screenshot("initial")
        if not macro:
            # Use the two "All" controls in the real 1200x900 edit window.
            editor.click(777, 119)
            editor.click(777, 465)
            editor.screenshot("layers-enabled")
        targets = {"macros": macros, "wires": wires, "staged": staged}[args.scenario](editor)
        editor.save()
        edit = editor.close()
        editor = Editor(args, "reopen", ["--eccdb", str(args.output / "moved.eccdb")],
                        False, renderer=args.renderer)
        for index, (kind, bounds) in enumerate(targets):
            # A macro's center is within pick tolerance of the A port VIA.
            point = (bounds[2] - 180, bounds[1] + 180) if kind == 5 else center(bounds)
            if kind == 2:
                editor.click(editor.latest("canvas")["canvas"][2] + 23, 169)
                time.sleep(0.4)
            editor.pick(point, kind, bounds)
            editor.screenshot(f"target-{index}")
            if kind == 2:
                editor.click(editor.latest("canvas")["canvas"][2] + 23, 169)
                time.sleep(0.4)
        result = dict(targets=targets, edit=edit, reopen=editor.close())
        (args.output / "result.json").write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result))
    finally:
        if editor and editor.process.poll() is None:
            editor.screenshot("failure")
            os.killpg(editor.process.pid, signal.SIGTERM)
            editor.process.wait(timeout=10)
            editor.capture.close()
            editor.log.close()


if __name__ == "__main__":
    main()
