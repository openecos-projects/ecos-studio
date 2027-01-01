#!/usr/bin/env python3
"""Compare native releases with the three-frame TinyRocket routing/LVS recording."""

import argparse
import ctypes as c
import ctypes.util
import json
import os
from pathlib import Path
import re
import subprocess
import time

from PIL import ImageChops
from x11_capture import WindowCapture


def wait_for_window(child):
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise RuntimeError(f"Viewer exited with status {child.returncode}")
        tree = subprocess.check_output(["xwininfo", "-root", "-tree"], text=True)
        match = re.search(r'(0x[0-9a-f]+) "Chip Viewer[^"]*Replay"', tree)
        if match:
            info = subprocess.run(
                ["xwininfo", "-id", match[1]], capture_output=True, text=True,
                env={**os.environ, "LC_ALL": "C"},
            )
            if "Map State: IsViewable" in info.stdout:
                return int(match[1], 16)
        time.sleep(0.01)
    raise TimeoutError("Replay did not map its X11 window")


def replay(child, capture, output, started):
    window = wait_for_window(child)
    x, display = capture.x11, capture.display
    xtst = c.CDLL(ctypes.util.find_library("Xtst"))
    x.XMoveResizeWindow.argtypes = [c.c_void_p, c.c_ulong, c.c_int, c.c_int, c.c_uint, c.c_uint]
    x.XSetInputFocus.argtypes = [c.c_void_p, c.c_ulong, c.c_int, c.c_ulong]
    x.XSync.argtypes = [c.c_void_p, c.c_int]
    x.XKeysymToKeycode.argtypes = [c.c_void_p, c.c_ulong]
    xtst.XTestFakeKeyEvent.argtypes = [c.c_void_p, c.c_uint, c.c_int, c.c_ulong]
    xtst.XTestFakeMotionEvent.argtypes = [c.c_void_p, c.c_int, c.c_int, c.c_int, c.c_ulong]
    xtst.XTestFakeButtonEvent.argtypes = [c.c_void_p, c.c_uint, c.c_int, c.c_ulong]
    x.XMoveResizeWindow(display, window, 0, 0, 1280, 860)
    x.XSetInputFocus(display, window, 1, 0)
    x.XSync(display, 0)
    metrics = {}
    layout = (95, 238, 423, 536)
    title = (20, 105, 205, 123)

    def shot(name, delay=0.3):
        time.sleep(delay)
        image = capture.capture(window)
        image.save(output / f"{name}.png")
        return image

    def key(symbol):
        code = x.XKeysymToKeycode(display, symbol)
        for pressed in (1, 0):
            assert xtst.XTestFakeKeyEvent(display, code, pressed, 0)
            x.XSync(display, 0)

    def click(px, py):
        assert xtst.XTestFakeMotionEvent(display, -1, px, py, 0)
        x.XSync(display, 0)
        time.sleep(0.2)
        for pressed in (1, 0):
            assert xtst.XTestFakeButtonEvent(display, 1, pressed, 0)
            x.XSync(display, 0)
            if pressed:
                time.sleep(0.08)

    def settle(name, start, previous=None, expected_title=None):
        # Both binaries render the same phase label. The old binary has no
        # frame trace and can hold the loading preview still for over 350 ms.
        stable = None
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            if child.poll() is not None:
                raise RuntimeError(f"Viewer exited with status {child.returncode}")
            image = capture.capture(window)
            sample = image.crop(layout).resize((82, 74)).tobytes()
            colors = len(set(zip(sample[::3], sample[1::3], sample[2::3])))
            changed = previous is None or sum(abs(a - b) >= 12 for a, b in zip(sample, previous)) >= 270
            ready = expected_title is None or image.crop(title).tobytes() == expected_title
            if ready and changed and colors >= 300:
                if stable != sample:
                    stable = sample
                    first = time.monotonic()
                elif time.monotonic() - first >= 0.55:
                    metrics[f"{name}_ms"] = (first - start) * 1000
                    image.save(output / f"{name}.png")
                    return image, sample
            else:
                stable = None
            time.sleep(0.07)
        raise TimeoutError(f"No stable design pixels for {name}")

    def changed_layout(name, previous):
        # The overlay and the fitted camera can land on different frames.
        # Do not send the next click while the previous view is still active.
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            image = capture.capture(window)
            diff = ImageChops.difference(previous.crop(layout), image.crop(layout))
            if sum(diff.convert("L").histogram()[12:]) > 10000:
                return shot(name)
            time.sleep(0.05)
        image.save(output / f"{name}-timeout.png")
        raise TimeoutError(f"Layout did not change after {name}")

    initial, first = settle("initial", started)
    begin = time.monotonic()
    key(0xff57)  # End
    shot("end-immediate", 0)
    _, last = settle("end", begin, first)
    click(1085, 103)  # Views
    shot("report-views")
    click(1090, 210)  # LVS RoutingOpen
    selected = shot("report-selected")
    click(1080, 330)
    focused = changed_layout("report-locate", selected)
    click(1079, 455)  # Show full layout
    restored = changed_layout("report-full-layout", focused)
    for other in (selected, restored):
        assert ImageChops.difference(focused, other).crop(layout).getbbox(), "LVS focus did not change"
    begin = time.monotonic()
    key(0xff50)  # Home
    shot("home-immediate", 0)
    home, _ = settle("home", begin, last, initial.crop(title).tobytes())
    settled = shot("home-stable", 1.0)
    assert not ImageChops.difference(home, settled).crop(layout).getbbox(), "Still loading after Home"
    status = Path(f"/proc/{child.pid}/status")
    if status.is_file():
        for line in status.read_text().splitlines():
            if line.startswith("VmHWM:"):
                metrics["viewer_peak_rss_kib"] = int(line.split()[1])
    return metrics


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, type=Path)
    parser.add_argument("--catalog", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--legacy", action="store_true", help="Baseline has no native frame trace")
    args = parser.parse_args()
    root = args.output.resolve()
    root.mkdir(parents=True, exist_ok=True)
    trace, legacy = root / "frames.jsonl", root / "legacy-db.jsonl"
    trace.write_text("")
    legacy.write_text("")
    env = {**os.environ, "ECOS_REPLAY_FRAME_TRACE": str(trace),
           "ECOS_LEGACY_CHIP_VIEW_DB_TRACE": str(legacy)}
    with (root / "viewer.log").open("w") as log:
        capture = WindowCapture()
        started = time.monotonic()
        child = subprocess.Popen([args.binary, "--replay", args.catalog], env=env,
                                 stdout=log, stderr=log)
        try:
            report = replay(child, capture, root, started)
        finally:
            capture.close()
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=10)
    if not args.legacy:
        frames = [json.loads(row) for row in trace.read_text().splitlines()]
        assert [row["frame"] for row in frames] == [0, 2, 0], frames
        assert frames[1]["results"] and not frames[-1]["results"]
        assert not legacy.read_text()
    (root / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
