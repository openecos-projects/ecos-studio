#!/usr/bin/env python3
"""Move selected Wire primitives using real X11 input, save, and reopen."""

import argparse
import ctypes
import ctypes.util
import json
import os
from pathlib import Path
import signal
import subprocess
import time

from x11_capture import WindowCapture


class Viewer:
    def __init__(self, args, name, source, edit, *, renderer="egui-only", all_visible=True):
        self.output = args.output / name
        self.output.mkdir(parents=True, exist_ok=True)
        self.trace = self.output / "wire-edit.jsonl"
        self.trace.write_text("")
        self.legacy_trace = self.output / "legacy-db.jsonl"
        self.legacy_trace.write_text("")
        self.started = time.monotonic()
        env = {**os.environ, "ECOS_NATIVE_WIRE_EDIT_TRACE": str(self.trace),
               "ECOS_NATIVE_CANVAS_TRACE": str(self.output / "frames.jsonl"),
               "ECOS_LEGACY_CHIP_VIEW_DB_TRACE": str(self.legacy_trace),
               "ECOS_PERF_ALL_VISIBLE": "1" if all_visible else "0",
               "LD_LIBRARY_PATH": str(args.eccdb_library_dir) + ":" + os.environ.get("LD_LIBRARY_PATH", "")}
        if renderer == "egui-only":
            env["LIBGL_ALWAYS_SOFTWARE"] = "1"
        command = [str(args.binary), *source, "--render-mode", renderer]
        if edit:
            command += ["--mode", "edit", "--native-save-snapshot", str(args.output / "moved.eccdb")]
        self.log = (self.output / "viewer.log").open("w")
        self.process = subprocess.Popen(command, env=env, stdout=self.log, stderr=self.log,
                                        start_new_session=True)
        self.capture = WindowCapture()
        self.x11, self.display = self.capture.x11, self.capture.display
        self.xtst = ctypes.CDLL(ctypes.util.find_library("Xtst"))
        self.x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
        self.x11.XMoveResizeWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int,
                                               ctypes.c_int, ctypes.c_uint, ctypes.c_uint]
        self.x11.XSetInputFocus.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        self.x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
        self.x11.XDefaultRootWindow.restype = ctypes.c_ulong
        self.x11.XTranslateCoordinates.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong,
                                                   ctypes.c_int, ctypes.c_int,
                                                   ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
                                                   ctypes.POINTER(ctypes.c_ulong)]
        self.x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        self.x11.XKeysymToKeycode.restype = ctypes.c_ubyte
        self.xtst.XTestFakeMotionEvent.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int,
                                                  ctypes.c_int, ctypes.c_ulong]
        self.xtst.XTestFakeButtonEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
        self.xtst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
        deadline = time.monotonic() + 90
        self.window = None
        while not self.window and time.monotonic() < deadline:
            self.check_process()
            tree = subprocess.run(["xwininfo", "-root", "-tree"], check=True,
                                  capture_output=True, text=True).stdout
            for line in tree.splitlines():
                if '"Chip Viewer"' in line:
                    # The X11 window exists before the renderer maps it. Focusing
                    # an unmapped window terminates Xlib with BadMatch.
                    window = line.strip().split()[0]
                    info = subprocess.run(["xwininfo", "-id", window], capture_output=True,
                                          text=True, env={**os.environ, "LC_ALL": "C"})
                    if info.returncode == 0 and "Map State: IsViewable" in info.stdout:
                        self.window = int(window, 16)
                        break
            time.sleep(0.05)
        assert self.window, "viewer window did not open"
        self.x11.XMoveResizeWindow(self.display, self.window, 0, 0, 1200, 900)
        self.x11.XSetInputFocus(self.display, self.window, 1, 0)
        self.x11.XSync(self.display, 0)
        try:
            self.wait("canvas", lambda event: event["canvas"][2] - event["canvas"][0] > 300, "initial canvas")
        except BaseException:
            self.process.terminate()
            self.process.wait(timeout=10)
            self.capture.close()
            self.log.close()
            raise
        self.first_canvas_s = time.monotonic() - self.started
        time.sleep(0.5)

    def check_process(self):
        assert self.process.poll() is None, f"viewer exited: {self.output / 'viewer.log'}"

    def events(self, kind):
        if not self.trace.exists():
            return []
        raw = self.trace.read_text()
        return [event for line in raw[:raw.rfind("\n") + 1].splitlines()
                if (event := json.loads(line))["event"] == kind]

    def latest(self, kind):
        events = self.events(kind)
        return events[-1] if events else None

    def wait(self, kind, predicate, label):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            self.check_process()
            event = self.latest(kind)
            if event and predicate(event):
                return event
            time.sleep(0.04)
        self.screenshot("timeout")
        raise AssertionError(f"timeout waiting for {label}: {self.latest(kind)}")

    def pointer(self, x, y):
        root = self.x11.XDefaultRootWindow(self.display)
        left, top, child = ctypes.c_int(), ctypes.c_int(), ctypes.c_ulong()
        self.x11.XTranslateCoordinates(self.display, self.window, root, 0, 0,
                                      ctypes.byref(left), ctypes.byref(top), ctypes.byref(child))
        self.xtst.XTestFakeMotionEvent(self.display, -1, left.value + round(x), top.value + round(y), 0)
        self.x11.XSync(self.display, 0)
        time.sleep(0.06)

    def click(self, x, y):
        self.pointer(x, y)
        for pressed in [1, 0]:
            self.xtst.XTestFakeButtonEvent(self.display, 1, pressed, 0)
            self.x11.XSync(self.display, 0)
            time.sleep(0.06)

    def click_rect(self, rect):
        self.click((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2)

    def key(self, keysym, pressed):
        code = self.x11.XKeysymToKeycode(self.display, keysym)
        assert code
        self.xtst.XTestFakeKeyEvent(self.display, code, pressed, 0)
        self.x11.XSync(self.display, 0)
        time.sleep(0.025)

    def tap(self, keysym):
        self.key(keysym, 1)
        self.key(keysym, 0)

    def number(self, rect, value):
        self.click_rect(rect)
        self.click_rect(rect)
        self.key(0xffe3, 1)  # Control_L
        self.tap(ord("a"))
        self.key(0xffe3, 0)
        for character in str(value):
            self.tap(ord(character))
        self.tap(0xff0d)  # Return

    def click_design_point(self, point):
        if self.latest("canvas")["selection_panel_open"]:
            self.click_rect(self.latest("popup_close")["close"])
            self.wait("canvas", lambda event: not event["selection_panel_open"], "closed Selection panel")
            time.sleep(0.4)
        self.click(*self.design_pixel(point))

    def design_pixel(self, point):
        frame = self.latest("canvas")
        world, canvas = frame["world"], frame["canvas"]
        scale = min((canvas[2] - canvas[0]) / (world["hx"] - world["lx"]),
                    (canvas[3] - canvas[1]) / (world["hy"] - world["ly"])) * frame["zoom"]
        x = (canvas[0] + canvas[2]) / 2 + frame["pan"][0] + (point[0] - (world["lx"] + world["hx"]) / 2) * scale
        y = (canvas[1] + canvas[3]) / 2 + frame["pan"][1] - (point[1] - (world["ly"] + world["hy"]) / 2) * scale
        return round(x), round(y)

    def select(self, point, kind):
        self.click_design_point(point)
        return self.wait("canvas", lambda event: event["kind"] == kind and event["selection_panel_open"]
                         and event["bounds"][0] <= point[0] <= event["bounds"][2]
                         and event["bounds"][1] <= point[1] <= event["bounds"][3], "selected Wire")

    def screenshot(self, name):
        time.sleep(0.25)
        self.capture.capture(self.window).save(self.output / f"{name}.png")

    def move(self, name, point, kind, delta):
        if kind == 2:
            self.click(self.latest("canvas")["canvas"][2] + 23, 169)
            time.sleep(0.4)
        before = self.select(point, kind)
        self.screenshot(f"{name}-selected")
        controls = self.wait("controls", lambda event: event["source"] == before["source"], "Wire controls")
        for axis in range(2):
            self.number(controls["inputs"][axis], delta[axis])
        self.click_rect(self.latest("controls")["actions"][0])
        preview = self.wait("canvas", lambda event: event["preview"] is not None, "move preview")
        assert (preview["bounds"], preview["revision"], preview["dirty"]) == (
            before["bounds"], before["revision"], before["dirty"]), preview
        assert preview["geometry_epoch"] == before["geometry_epoch"]
        expected = [coordinate + delta[axis % 2] for axis, coordinate in enumerate(before["bounds"])]
        assert [preview["preview"][axis] for axis in ["lx", "ly", "hx", "hy"]] == expected, preview
        self.screenshot(f"{name}-preview")
        self.click_rect(self.latest("controls")["actions"][1])
        after = self.wait("canvas", lambda event: event["bounds"] == expected
                          and event["revision"] > before["revision"] and event["dirty"], "committed move")
        assert after["source"] == before["source"] and after["preview"] is None
        assert after["geometry_epoch"] > before["geometry_epoch"]
        self.screenshot(f"{name}-applied")
        if kind == 2:
            self.click(self.latest("canvas")["canvas"][2] + 23, 169)
            time.sleep(0.4)
        return {"name": name, "before": before, "preview": preview, "after": after,
                "point": [point[axis] + delta[axis] for axis in range(2)], "kind": kind}

    def close(self):
        peak = next(line.split()[1] for line in Path(f"/proc/{self.process.pid}/status").read_text().splitlines()
                    if line.startswith("VmHWM:"))
        class ClientMessage(ctypes.Structure):
            _fields_ = [("type", ctypes.c_int), ("serial", ctypes.c_ulong), ("send_event", ctypes.c_int),
                        ("display", ctypes.c_void_p), ("window", ctypes.c_ulong), ("message_type", ctypes.c_ulong),
                        ("format", ctypes.c_int), ("data", ctypes.c_long * 5)]
        class Event(ctypes.Union):
            _fields_ = [("client", ClientMessage), ("storage", ctypes.c_long * 24)]
        self.x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
        self.x11.XInternAtom.restype = ctypes.c_ulong
        self.x11.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long,
                                       ctypes.POINTER(Event)]
        event = Event()
        event.client.type, event.client.display, event.client.window = 33, self.display, self.window
        event.client.message_type = self.x11.XInternAtom(self.display, b"WM_PROTOCOLS", 0)
        event.client.format = 32
        event.client.data[0] = self.x11.XInternAtom(self.display, b"WM_DELETE_WINDOW", 0)
        self.x11.XSendEvent(self.display, self.window, 0, 0, ctypes.byref(event))
        self.x11.XSync(self.display, 0)
        assert self.process.wait(timeout=15) == 0
        self.capture.close()
        self.log.close()
        assert self.legacy_trace.read_text() == "", "production path constructed a legacy ChipViewDb"
        return {"first_canvas_s": self.first_canvas_s, "elapsed_s": time.monotonic() - self.started,
                "peak_rss_kib": int(peak)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--def-file", type=Path, required=True)
    parser.add_argument("--lef", type=Path, required=True)
    parser.add_argument("--eccdb-library-dir", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    assert not (args.output / "moved.eccdb").exists(), "use a fresh output directory"
    viewer = None
    try:
        viewer = Viewer(args, "edit", ["--native-canvas-def", str(args.def_file),
                                       "--native-canvas-lef", str(args.lef)], True)
        viewer.screenshot("initial")
        moved = [viewer.move("signal-segment", [2000, 1000], 1, [1000, 0]),
                 viewer.move("signal-via", [4000, 1000], 2, [1000, 0]),
                 viewer.move("pdn-segment", [7000, 1000], 1, [500, 0]),
                 viewer.move("pdn-via", [8000, 1000], 2, [500, 0])]
        fixed = viewer.select([2000, 3000], 1)
        controls = viewer.wait("controls", lambda event: event["source"] == fixed["source"], "fixed Wire controls")
        viewer.click_rect(controls["actions"][0])
        rejection = viewer.wait("controls", lambda event: "fixed" in (event.get("error") or "").lower(),
                                "fixed Wire rejection")
        assert viewer.latest("canvas")["bounds"] == fixed["bounds"]
        assert viewer.latest("canvas")["revision"] == fixed["revision"]
        viewer.screenshot("fixed-rejected")
        viewer.click_rect(viewer.latest("session_controls")["save"])
        saved = viewer.wait("canvas", lambda event: not event["dirty"] and event["status"] == "Saved ECCDB snapshot",
                            "native snapshot save")
        viewer.screenshot("saved")
        edit_metrics = viewer.close()
        viewer = Viewer(args, "reopen", ["--eccdb", str(args.output / "moved.eccdb")], False)
        viewer.screenshot("initial")
        for item in moved:
            # The saved VIA now touches its moved M1 segment. Use the normal
            # physical-layer checkbox to pick the VIA through V1/M2 alone.
            if item["kind"] == 2:
                viewer.click(viewer.latest("canvas")["canvas"][2] + 23, 169)
                time.sleep(0.4)
            selected = viewer.select(item["point"], item["kind"])
            assert (selected["source"], selected["bounds"]) == (item["after"]["source"], item["after"]["bounds"])
            viewer.screenshot(item["name"])
            if item["kind"] == 2:
                viewer.click(viewer.latest("canvas")["canvas"][2] + 23, 169)
                time.sleep(0.4)
        viewer.tap(0xff1b)  # XK_Escape
        viewer.wait("canvas", lambda event: event["source"] is None and not event["selection_panel_open"],
                    "Escape cleared selection and closed its panel")
        viewer.screenshot("selection-cleared")
        reopen_metrics = viewer.close()
        viewer = None
        result = {"moves": moved, "fixed_rejection": rejection, "saved": saved,
                  "edit_metrics": edit_metrics, "reopen_metrics": reopen_metrics}
        (args.output / "result.json").write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps({"status": "passed", "output": str(args.output),
                          "edit_metrics": edit_metrics, "reopen_metrics": reopen_metrics}))
    finally:
        if viewer and viewer.process.poll() is None:
            viewer.screenshot("failure")
            os.killpg(viewer.process.pid, signal.SIGTERM)
            viewer.process.wait(timeout=10)
            viewer.capture.close()
            viewer.log.close()


if __name__ == "__main__":
    main()
