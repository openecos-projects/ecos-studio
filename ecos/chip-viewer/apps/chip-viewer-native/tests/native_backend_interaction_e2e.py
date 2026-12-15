#!/usr/bin/env python3
"""Replay X11 zoom, pan and hit-test input against the CXX native view."""

import argparse
import ctypes
import ctypes.util
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

from PIL import ImageChops

from x11_capture import WindowCapture


def measure_far_pan_pixels(capture, drawable, move, button, anchor, pan_end,
                           launched_at, timeout, output):
    # Exclude the cursor readout, rulers and sidebar. XGetImage omits the
    # hardware cursor, so only the rendered design can move this silhouette.
    canvas = (240, 250, 760, 680)
    min_motion = 8
    chroma_threshold = [0] * 24 + [255] * 232

    def design_bounds(image):
        red, green, blue = image.crop(canvas).split()
        highest = ImageChops.lighter(ImageChops.lighter(red, green), blue)
        lowest = ImageChops.darker(ImageChops.darker(red, green), blue)
        bounds = ImageChops.subtract(highest, lowest).point(chroma_threshold).getbbox()
        if bounds is None:
            return None
        x0, y0, x1, y1 = bounds
        if x1 - x0 < 50 or y1 - y0 < 50:
            return None
        return bounds

    def await_design(accept, stable_frames=1):
        deadline = time.monotonic() + timeout
        previous = None
        repeat = 0
        while time.monotonic() < deadline:
            image = capture.capture(drawable)
            sampled_at = time.monotonic()
            bounds = design_bounds(image)
            if bounds is not None and accept(bounds):
                if bounds != previous:
                    first_at = sampled_at
                    repeat = 0
                repeat += 1
                if repeat == stable_frames:
                    return image, bounds, first_at
            else:
                bounds = None
                repeat = 0
            previous = bounds
            time.sleep(0.01)
        raise TimeoutError("timed out waiting for the rendered design to reach the expected position")

    initial, first, first_at = await_design(lambda _: True, stable_frames=6)
    initial.save(output / "initial.png")
    move(*anchor)
    button(1, True)
    started = time.monotonic()
    move(*pan_end, delay=0)

    def translated(bounds):
        return all(bounds[axis] - first[axis] >= min_motion for axis in range(4))

    dragging, dragged, dragging_at = await_design(translated)
    dragging.save(output / "dragging.png")
    button(1, False)
    settled, final, _ = await_design(translated, stable_frames=6)
    settled.save(output / "settled.png")
    return {
        "first_design_pixels_s": first_at - launched_at,
        "pan_to_design_pixels_s": dragging_at - started,
        "design_bounds_px": {"initial": first, "dragging": dragged, "settled": final},
        "capture_region_px": canvas,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--main-manifest", type=Path)
    source.add_argument("--eccdb", type=Path, help="Open an ECCDB archive or design domain through the product entry")
    parser.add_argument("--sta-feature-dir", type=Path,
                        help="Attach a real STA feature directory to the main native canvas")
    parser.add_argument("--legacy-snapshot", type=Path,
                        help="Open a Binary v3 snapshot through the legacy reader for baseline runs")
    parser.add_argument("--technology", type=Path)
    parser.add_argument("--library", type=Path)
    parser.add_argument("--design", type=Path)
    parser.add_argument("--lef", type=Path, action="append", default=[])
    parser.add_argument("--def-file", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--eccdb-library-dir", type=Path, required=True)
    parser.add_argument("--startup-timeout", type=float, default=120)
    parser.add_argument("--zoom-out-count", type=int)
    parser.add_argument("--zoom-in-count", type=int)
    parser.add_argument("--search-instance", action="store_true")
    parser.add_argument("--search-net", action="store_true")
    parser.add_argument("--search-pin", action="store_true")
    parser.add_argument("--search-pattern", default="U0")
    parser.add_argument("--check-coordinate-units", action="store_true")
    parser.add_argument("--check-physical-layer", action="store_true")
    parser.add_argument("--reload-def", type=Path)
    parser.add_argument("--compare-search-pixels", action="store_true",
                        help="Time IN selection and U0 search on the ILVS fixture by visible highlight")
    parser.add_argument("--far-pan-only", action="store_true")
    parser.add_argument("--compare-far-pan-pixels", action="store_true",
                        help="Use one visible-design timing signal for both test10 binaries")
    parser.add_argument("--check-overview-nets", action="store_true")
    parser.add_argument("--check-dense-zoom", action="store_true",
                        help="Exercise the first zoom from the full-chip test10 overview")
    parser.add_argument("--check-deep-zoom", action="store_true",
                        help="Keep zooming test10 while the exact viewport index is cold")
    parser.add_argument("--check-viewport-preview", action="store_true",
                        help="Capture sampled geometry before the final deep-zoom exact batch")
    parser.add_argument("--check-exact-prefix", action="store_true",
                        help="Capture ordered layer geometry before the complete viewport")
    parser.add_argument("--check-exact-pan-cache", action="store_true",
                        help="Pan the completed deep viewport and check spatial query reuse")
    parser.add_argument("--check-unrouted-guides", action="store_true")
    parser.add_argument("--check-native-grids", action="store_true")
    parser.add_argument("--check-native-diagnostics", action="store_true")
    parser.add_argument("--check-native-marquee", action="store_true")
    parser.add_argument("--check-native-3d-picking", action="store_true",
                        help="Check 3D picking on the ILVS ECCDB fixture")
    parser.add_argument("--render-mode", choices=("gpu", "software", "egui-only"),
                        help="Select the renderer through the ordinary Viewer CLI")
    parser.add_argument("--expect-renderer", choices=("wgpu", "glow"),
                        help="Require the actual eframe renderer after any startup fallback")
    parser.add_argument("--expect-safe-mode-restart", action="store_true",
                        help="Force WGPU initialization failure and require the Glow restart")
    parser.add_argument("--close-window", action="store_true",
                        help="Request normal X11 window close after the standard interaction run")
    parser.add_argument("--check-no-legacy-db", action="store_true",
                        help="Require zero Rust ChipViewDb constructions in the new product")
    args = parser.parse_args()
    main_view = bool(args.main_manifest or args.eccdb or args.legacy_snapshot)
    if args.eccdb and (args.legacy_snapshot or args.def_file or args.technology or args.library or args.design):
        parser.error("--eccdb supplies the complete native design source")
    if args.check_native_3d_picking and not args.eccdb:
        parser.error("--check-native-3d-picking requires the ILVS ECCDB fixture through --eccdb")
    if (args.render_mode or args.expect_renderer or args.expect_safe_mode_restart) and (
        not main_view or args.legacy_snapshot
    ):
        parser.error("renderer checks require the ordinary native main view")
    if args.expect_safe_mode_restart and (args.render_mode != "gpu" or args.expect_renderer != "glow"):
        parser.error("--expect-safe-mode-restart requires --render-mode gpu --expect-renderer glow")
    if args.sta_feature_dir and (
        not main_view or args.legacy_snapshot or args.far_pan_only
    ):
        parser.error("--sta-feature-dir requires the native TinyRocket main view")
    if args.legacy_snapshot and args.check_no_legacy_db:
        parser.error("--check-no-legacy-db requires the new product")
    if args.legacy_snapshot and not (args.far_pan_only or args.compare_search_pixels):
        parser.error("--legacy-snapshot requires --far-pan-only or --compare-search-pixels")
    if args.compare_search_pixels and (not (args.legacy_snapshot or args.eccdb) or args.far_pan_only):
        parser.error("--compare-search-pixels requires an ILVS snapshot and its own run")
    if args.check_coordinate_units and not main_view:
        parser.error("--check-coordinate-units requires a main Viewer entry")
    if args.check_physical_layer and not main_view:
        parser.error("--check-physical-layer requires a main Viewer entry")
    if args.reload_def and not (args.main_manifest and args.def_file):
        parser.error("--reload-def requires --main-manifest and --def-file")
    if args.far_pan_only and not main_view:
        parser.error("--far-pan-only requires a main Viewer entry")
    if args.compare_far_pan_pixels and not args.far_pan_only:
        parser.error("--compare-far-pan-pixels requires --far-pan-only")
    if args.check_overview_nets and not args.far_pan_only:
        parser.error("--check-overview-nets requires --far-pan-only")
    if args.check_dense_zoom and (
        not main_view or args.far_pan_only or args.legacy_snapshot
    ):
        parser.error("--check-dense-zoom requires the native main manifest and its own run")
    if args.check_deep_zoom and (
        not main_view or args.far_pan_only or args.legacy_snapshot or args.check_dense_zoom
    ):
        parser.error("--check-deep-zoom requires the native main manifest and its own run")
    if args.check_viewport_preview and not args.check_deep_zoom:
        parser.error("--check-viewport-preview requires --check-deep-zoom")
    if args.check_exact_prefix and not args.check_deep_zoom:
        parser.error("--check-exact-prefix requires --check-deep-zoom")
    if args.check_exact_pan_cache and not args.check_deep_zoom:
        parser.error("--check-exact-pan-cache requires --check-deep-zoom")
    if args.check_native_grids and not main_view:
        parser.error("--check-native-grids requires a main Viewer entry")
    if args.check_native_diagnostics and not main_view:
        parser.error("--check-native-diagnostics requires a main Viewer entry")
    if args.check_native_marquee and not main_view:
        parser.error("--check-native-marquee requires a main Viewer entry")
    zoom_out_count = args.zoom_out_count if args.zoom_out_count is not None else 4
    zoom_in_count = args.zoom_in_count if args.zoom_in_count is not None else (4 if main_view else 8)
    anchor = (220, 300) if main_view else (400, 300)
    pan_end = (anchor[0] + 40, anchor[1] + 25)
    click_point = (600, 600) if args.search_instance or args.search_net or args.search_pin else (
        (anchor[0] + 40, anchor[1] + 100) if main_view else anchor
    )

    args.output.mkdir(parents=True, exist_ok=True)
    if args.reload_def:
        # Keep the original design fixture immutable.
        reload_input = args.output / "reload-input.def"
        reload_input.write_bytes(args.def_file.read_bytes())
        args.def_file = reload_input

    if archive := args.eccdb or args.legacy_snapshot:
        binary_args = ["--eccdb", str(archive)]
        window_title = "Chip Viewer"
    elif args.main_manifest:
        if args.def_file and args.lef:
            binary_args = ["--manifest", str(args.main_manifest), "--native-canvas-def", str(args.def_file)]
            for lef in args.lef:
                binary_args.extend(["--native-canvas-lef", str(lef)])
        elif args.technology and args.library and args.design:
            binary_args = [
                "--manifest", str(args.main_manifest), "--native-canvas-binary",
                str(args.technology), str(args.library), str(args.design),
            ]
        else:
            parser.error("--main-manifest requires LEF/DEF or all three ECCDB domain files")
        window_title = "Chip Viewer"
    elif args.def_file:
        if not args.lef:
            parser.error("--def-file requires at least one --lef")
        window_title = "Chip Viewer"
        binary_args = ["--native-backend-lefdef-view", str(args.def_file), *map(str, args.lef)]
    elif args.technology and args.library and args.design:
        binary_args = ["--native-backend-view"]
        window_title = "Chip Viewer"
        binary_args.extend([str(args.technology), str(args.library), str(args.design)])
    else:
        parser.error("provide --def-file with --lef, or all three ECCDB domain files")

    trace_path = args.output / "frames.jsonl"
    trace_path.unlink(missing_ok=True)
    child_env = {
        **os.environ,
        "ECOS_NATIVE_BACKEND_TRACE": str(trace_path),
        "ECOS_NATIVE_CANVAS_TRACE": str(trace_path),
    }
    legacy_trace = args.output / "legacy-db.jsonl"
    if args.check_no_legacy_db:
        legacy_trace.write_text("")
        child_env["ECOS_LEGACY_CHIP_VIEW_DB_TRACE"] = str(legacy_trace.resolve())
    if args.far_pan_only or args.check_dense_zoom or args.check_deep_zoom:
        child_env["ECOS_PERF_INITIAL_ZOOM"] = "0.25"
    if args.far_pan_only or args.check_dense_zoom or args.check_deep_zoom or args.check_native_grids:
        child_env["ECOS_PERF_ALL_VISIBLE"] = "1"
    if args.eccdb_library_dir:
        previous = child_env.get("LD_LIBRARY_PATH", "")
        child_env["LD_LIBRARY_PATH"] = str(args.eccdb_library_dir) + (f":{previous}" if previous else "")
    if args.sta_feature_dir:
        binary_args.extend(["--sta-feature-dir", str(args.sta_feature_dir)])
    if args.render_mode:
        for name in ("ECOS_FORCE_CPU", "ECOS_RENDER_MODE", "ECOS_RESTARTED_WITH_SAFE_MODE"):
            child_env.pop(name, None)
        binary_args.extend(["--render-mode", args.render_mode])
    if args.expect_safe_mode_restart:
        child_env["WGPU_BACKEND"] = ""
    launched_at = time.monotonic()
    startup_log = args.output / "viewer-stderr.log"
    with startup_log.open("w") as stderr:
        process = subprocess.Popen(
            [str(args.binary), *binary_args],
            env=child_env,
            stderr=stderr,
            start_new_session=True,
        )
    x11 = ctypes.CDLL(ctypes.util.find_library("X11"))
    xtst = ctypes.CDLL(ctypes.util.find_library("Xtst"))
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    x11.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x11.XMoveResizeWindow.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_uint, ctypes.c_uint,
    ]
    x11.XMapRaised.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x11.XQueryPointer.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong,
        ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong),
        ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
        ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
        ctypes.POINTER(ctypes.c_uint),
    ]
    x11.XQueryPointer.restype = ctypes.c_int
    x11.XSetInputFocus.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong,
    ]
    x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
    x11.XDefaultRootWindow.restype = ctypes.c_ulong
    x11.XTranslateCoordinates.argtypes = [
        ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_int,
        ctypes.c_int, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
        ctypes.POINTER(ctypes.c_ulong),
    ]
    x11.XTranslateCoordinates.restype = ctypes.c_int
    xtst.XTestFakeMotionEvent.argtypes = [
        ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_ulong,
    ]
    xtst.XTestFakeButtonEvent.argtypes = [
        ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong,
    ]
    xtst.XTestFakeKeyEvent.argtypes = [
        ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong,
    ]
    x11.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    x11.XKeysymToKeycode.restype = ctypes.c_ubyte
    display = x11.XOpenDisplay(None)
    if not display:
        os.killpg(process.pid, signal.SIGTERM)
        raise RuntimeError("cannot open X11 display")

    window: int | None = None
    window_origin = (0, 0)

    def close_window() -> int:
        # Deliver WM_DELETE_WINDOW even when Xvfb has no window manager.
        class ClientMessage(ctypes.Structure):
            _fields_ = [
                ("type", ctypes.c_int), ("serial", ctypes.c_ulong),
                ("send_event", ctypes.c_int), ("display", ctypes.c_void_p),
                ("window", ctypes.c_ulong), ("message_type", ctypes.c_ulong),
                ("format", ctypes.c_int), ("data", ctypes.c_long * 5),
            ]

        class XEvent(ctypes.Union):
            _fields_ = [("client", ClientMessage), ("storage", ctypes.c_long * 24)]

        x11.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
        x11.XInternAtom.restype = ctypes.c_ulong
        x11.XSendEvent.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.POINTER(XEvent),
        ]
        event = XEvent()
        event.client.type = 33  # ClientMessage
        event.client.display = display
        event.client.window = window
        event.client.message_type = x11.XInternAtom(display, b"WM_PROTOCOLS", 0)
        event.client.format = 32
        event.client.data[0] = x11.XInternAtom(display, b"WM_DELETE_WINDOW", 0)
        assert x11.XSendEvent(display, window, 0, 0, ctypes.byref(event))
        x11.XSync(display, 0)
        code = process.wait(timeout=10)
        assert code == 0, f"Viewer returned {code} after WM_DELETE_WINDOW"
        return code

    def find_window() -> int | None:
        result = subprocess.run(
            ["xwininfo", "-root", "-tree"], check=True, capture_output=True, text=True,
        )
        if os.environ.get("ECOS_NATIVE_CANVAS_E2E_DEBUG"):
            print(f"window title filter={window_title!r}; tree={result.stdout}", flush=True)
        for line in result.stdout.splitlines():
            if window_title in line:
                return int(line.strip().split()[0], 16)
        return None

    def current_window_origin() -> tuple[int, int]:
        assert window is not None
        screen_x, screen_y = ctypes.c_int(), ctypes.c_int()
        child = ctypes.c_ulong()
        root = x11.XDefaultRootWindow(display)
        assert x11.XTranslateCoordinates(
            display,
            window,
            root,
            0,
            0,
            ctypes.byref(screen_x),
            ctypes.byref(screen_y),
            ctypes.byref(child),
        )
        return screen_x.value, screen_y.value

    def frames() -> list[dict]:
        if not trace_path.exists():
            return []
        raw = trace_path.read_text()
        complete = raw[:raw.rfind("\n") + 1]
        return [json.loads(line) for line in complete.splitlines() if line]

    def wait_for_frames(count: int, timeout: float = 8) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if len(frames()) >= count:
                return
            if process.poll() is not None:
                raise AssertionError(f"viewer exited with status {process.returncode}")
            time.sleep(0.05)
        raise TimeoutError(f"received {len(frames())} frame records, expected {count}")

    def wait_until(predicate, description: str, timeout: float = 8,
                   poll_interval: float = 0.05) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            current = frames()
            if current and predicate(current[-1]):
                return current[-1]
            if process.poll() is not None:
                raise AssertionError(f"viewer exited with status {process.returncode}")
            time.sleep(poll_interval)
        raise TimeoutError(f"timed out waiting for {description}")

    def wait_for_stable_zoom() -> dict:
        deadline = time.monotonic() + 8
        stable = 0
        previous = None
        while time.monotonic() < deadline:
            current = frames()
            if current:
                frame = current[-1]
                if previous is not None and abs(frame["zoom"] - previous) < 1e-5:
                    stable += 1
                    if stable >= 3:
                        return frame
                else:
                    stable = 0
                previous = frame["zoom"]
            time.sleep(0.05)
        raise TimeoutError("native backend zoom did not settle")

    def move(x: int, y: int, delay: float = 0.2) -> None:
        origin_x, origin_y = current_window_origin()
        assert xtst.XTestFakeMotionEvent(display, -1, origin_x + x, origin_y + y, 0)
        x11.XSync(display, 0)
        time.sleep(delay)

    def button(number: int, pressed: bool) -> None:
        assert xtst.XTestFakeButtonEvent(display, number, int(pressed), 0)
        x11.XSync(display, 0)
        time.sleep(0.15)

    def key(keysym: int, pressed: bool) -> None:
        keycode = x11.XKeysymToKeycode(display, keysym)
        assert keycode, f"no X11 keycode for keysym {keysym:#x}"
        assert xtst.XTestFakeKeyEvent(display, keycode, int(pressed), 0)
        x11.XSync(display, 0)
        time.sleep(0.04)

    def modifier_mask() -> int:
        coordinates = [ctypes.c_int() for _ in range(4)]
        root, child, mask = ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_uint()
        assert x11.XQueryPointer(
            display, window, ctypes.byref(root), ctypes.byref(child),
            *(ctypes.byref(value) for value in coordinates), ctypes.byref(mask),
        )
        return mask.value

    def type_text(value: str) -> None:
        for character in value:
            keysym = ord(character)
            if character.isupper():
                key(0xFFE1, True)
            key(keysym, True)
            key(keysym, False)
            if character.isupper():
                key(0xFFE1, False)

    try:
        deadline = time.monotonic() + args.startup_timeout
        while time.monotonic() < deadline:
            window = find_window()
            if window is not None:
                width, height = (1280, 860) if (
                    args.search_instance or args.search_net or args.search_pin
                    or args.check_coordinate_units or args.check_physical_layer or args.reload_def
                    or args.compare_search_pixels or args.far_pan_only or args.check_dense_zoom or args.check_deep_zoom
                    or args.check_unrouted_guides
                    or args.check_native_grids or args.check_native_diagnostics or args.check_native_marquee
                    or args.sta_feature_dir or args.check_native_3d_picking
                ) else (800, 600)
                x11.XMoveResizeWindow(display, window, 0, 0, width, height)
                x11.XMapRaised(display, window)
                x11.XSync(display, 0)
                info = subprocess.run(
                    ["xwininfo", "-id", str(window)], capture_output=True, text=True,
                    env={**os.environ, "LC_ALL": "C"},
                )
                if info.returncode or "Map State: IsViewable" not in info.stdout:
                    time.sleep(0.05)
                    continue
                x11.XSetInputFocus(display, window, 2, 0)
                x11.XSync(display, 0)
                screen_x, screen_y = ctypes.c_int(), ctypes.c_int()
                child = ctypes.c_ulong()
                root = x11.XDefaultRootWindow(display)
                assert x11.XTranslateCoordinates(
                    display, window, root, 0, 0, ctypes.byref(screen_x),
                    ctypes.byref(screen_y), ctypes.byref(child),
                )
                window_origin = (screen_x.value, screen_y.value)
                capture = WindowCapture()
                try:
                    if args.compare_far_pan_pixels:
                        break
                    if args.legacy_snapshot:
                        # The baseline predates ECOS_NATIVE_CANVAS_TRACE. Its
                        # rendered pixels are the completion signal.
                        time.sleep(0.25)
                    else:
                        wait_for_frames(2, timeout=args.startup_timeout)
                    break
                except TimeoutError:
                    capture.capture(window).save(args.output / "startup-no-frame.png")
                    capture.close()
                    capture = None
                    raise
            if process.poll() is not None:
                raise RuntimeError(f"native backend view exited with status {process.returncode}")
            time.sleep(0.05)
        else:
            raise TimeoutError("native backend view window did not become ready")

        if args.expect_renderer:
            log = startup_log.read_text()
            renderers = [
                line.removeprefix("ECOS eframe: initialized renderer = ")
                for line in log.splitlines()
                if line.startswith("ECOS eframe: initialized renderer = ")
            ]
            assert renderers and renderers[-1] == args.expect_renderer, renderers
            restarted = "Restarting process in EguiOnly safe mode (Glow)" in log
            assert restarted == args.expect_safe_mode_restart, startup_log
            (args.output / "renderer.json").write_text(json.dumps({
                "requested": args.render_mode, "actual": renderers[-1],
                "safe_mode_restart": restarted,
            }) + "\n")

        if args.compare_search_pixels:
            # Both versions start with Search All. Use only X11 pixels here,
            # since the legacy viewer has no native canvas trace.
            time.sleep(0.8)
            capture.capture(window).save(args.output / "initial.png")

            def timed_highlight(name, area, point=None):
                if point is not None:
                    move(*point)
                    button(1, True)
                before = capture.capture(window)
                before.save(args.output / f"{name}-before.png")
                baseline = before.crop(area)

                # The old Viewer draws a thin teal line, the current one an
                # orange stroke at physical width. Detect change in the common ROI.
                def highlighted(image):
                    delta = ImageChops.difference(baseline, image.crop(area))
                    changed = sum(delta.convert("L").histogram()[10:])
                    return changed >= {"pick": 120, "search": 300, "locate": 3000}[name]

                start = time.monotonic()
                if point is not None:
                    assert xtst.XTestFakeButtonEvent(display, 1, 0, 0)
                else:
                    for symbol, pressed in [(0xffe1, 1), (ord("U"), 1), (ord("U"), 0),
                                            (0xffe1, 0), (ord("0"), 1), (ord("0"), 0)]:
                        code = x11.XKeysymToKeycode(display, symbol)
                        assert xtst.XTestFakeKeyEvent(display, code, pressed, 0)
                x11.XSync(display, 0)
                while time.monotonic() - start < 5:
                    image = capture.capture(window)
                    elapsed = time.monotonic() - start
                    if highlighted(image):
                        image.save(args.output / f"{name}.png")
                        time.sleep(0.4)
                        capture.capture(window).save(args.output / f"{name}-settled.png")
                        return elapsed * 1000
                image.save(args.output / f"{name}-timeout.png")
                raise TimeoutError(f"{name} did not show a visible highlight")

            pick_ms = timed_highlight("pick", (82, 412, 200, 427), (161, 420))
            if not args.legacy_snapshot:
                move(794, 565)
                button(1, True)
                button(1, False)
            move(80, 80)
            button(1, True)
            button(1, False)
            x11.XSetInputFocus(display, window, 2, 0)
            x11.XSync(display, 0)
            for number in (1, 2, 3):
                button(number, False)
            move(1000, 780)
            button(1, True)
            button(1, False)
            # Only U0 matches this query. Send both characters together to
            # avoid an intermediate result for U becoming the timing signal.
            search_ms = timed_highlight("search", (218, 300, 495, 554))
            locate_ms = timed_highlight("locate", (260, 275, 536, 565), (1230, 845))
            if not args.legacy_snapshot:
                result = frames()[-1]
                assert result["search_text"] == "U0" and result["search_result_count"] == 1, result
                assert result["zoom"] > 1, result
            report = {"pick_ms": pick_ms, "search_ms": search_ms, "locate_ms": locate_ms}
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.check_native_3d_picking:
            # ILVS puts the M1 segment above the join between the two cells.
            route_point = (427, 420)

            def click(x, y):
                move(x, y)
                button(1, True)
                button(1, False)

            def snapshot(name):
                frame = capture.capture(window)
                frame.save(args.output / f"3d-{name}.png")
                return frame.getpixel(route_point)

            def enter_top_view():
                click(895, 55)
                click(900, 94)
                time.sleep(0.8)

            def read_selection():
                # The 2D and 3D views share the CXX session selection.
                count = len(frames())
                click(857, 55)
                wait_for_frames(count + 1)
                return frames()[-1]["selected_detail"]

            def cyan(pixel):
                red, green, blue = pixel
                return green > 180 and blue > 180 and red + 40 < min(green, blue)

            enter_top_view()
            visible_pixel = snapshot("visible")
            assert cyan(visible_pixel), visible_pixel
            click(*route_point)
            snapshot("visible-picked")
            selected = read_selection()
            assert selected is not None and selected["layer"] == 1, selected

            enter_top_view()
            click(902, 372)  # Physical Layers > None.
            hidden_pixel = snapshot("hidden")
            assert not cyan(hidden_pixel), hidden_pixel
            click(*route_point)
            snapshot("hidden-clicked")
            hidden_selection = read_selection()
            assert hidden_selection is not None
            assert hidden_selection["entity_id"] != selected["entity_id"]

            enter_top_view()
            click(902, 372)
            click(856, 372)  # Physical Layers > All.
            restored_pixel = snapshot("restored")
            assert cyan(restored_pixel), restored_pixel
            click(*route_point)
            restored_selection = read_selection()
            assert restored_selection == selected, restored_selection

            enter_top_view()
            click(960, 310)  # Right end of the Z-Cut slider.
            cut_pixel = snapshot("cut")
            assert not cyan(cut_pixel), cut_pixel
            # A clipped U0 is still selectable. Its top face must remain
            # visible in the top view, not disappear into the background.
            assert min(cut_pixel) > 160, cut_pixel
            click(*route_point)
            snapshot("cut-clicked")
            cut_selection = read_selection()
            assert cut_selection is not None
            assert cut_selection["entity_id"] == hidden_selection["entity_id"]
            assert cut_selection["owner_name"] == "U0", cut_selection

            report = {
                "pixel": {"visible": visible_pixel, "hidden": hidden_pixel,
                          "restored": restored_pixel, "cut": cut_pixel},
                "selected": selected,
                "hidden_click_selection": hidden_selection,
                "restored_selection": restored_selection,
                "cut_selection": cut_selection,
            }
            if args.close_window:
                report["window_close_exit_status"] = close_window()
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.compare_far_pan_pixels:
            report = measure_far_pan_pixels(
                capture, x11.XDefaultRootWindow(display), move, button, anchor, pan_end,
                launched_at, args.startup_timeout, args.output,
            )
            if not args.legacy_snapshot:
                current = frames()
                assert current and all(not frame["primitive_count"] for frame in current), current[-1:]
                report["overview_tile_count"] = current[-1]["overview_tile_count"]
                report["overview_shape_count"] = current[-1]["overview_shape_count"]
                assert report["overview_tile_count"] > 0, report
            status = Path(f"/proc/{process.pid}/status")
            if status.is_file():
                for line in status.read_text().splitlines():
                    if line.startswith("VmHWM:"):
                        report["viewer_peak_rss_kib"] = int(line.split()[1])
                        break
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.sta_feature_dir:
            # A selected card has a white horizontal border. Its position can
            # change when egui scrolls the selected card into the visible list.
            def selection_border_rows(image):
                scanline = image.crop((100, 181, 101, 860))
                return tuple(y for y, pixel in enumerate(scanline.getdata(), 181) if min(pixel) > 230)

            def await_timing_card(accept, after_frame, output_name):
                deadline = time.monotonic() + args.startup_timeout
                while time.monotonic() < deadline:
                    if process.poll() is not None:
                        raise RuntimeError(f"Viewer exited with status {process.returncode}")
                    current = frames()
                    if len(current) > after_frame:
                        screenshot = capture.capture(window)
                        if accept(screenshot):
                            screenshot.save(args.output / output_name)
                            return screenshot, current[-1]
                    time.sleep(0.05)
                capture.capture(window).save(args.output / "timing-path-timeout.png")
                raise TimeoutError(f"Timed out waiting for {output_name}")

            timing_before, initial = await_timing_card(
                lambda image: selection_border_rows(image)[:2] == (184, 262),
                0, "timing-path-before.png",
            )
            previous_border = selection_border_rows(timing_before)
            timeline = (299, 496, 746, 552)
            initial_timeline = timing_before.crop(timeline)
            after_frame = len(frames())
            started = time.monotonic()
            move(145, 315)
            button(1, True)
            button(1, False)
            def shows_selected_path(image):
                rows = selection_border_rows(image)
                return (
                    bool(rows) and rows != previous_border
                    and ImageChops.difference(initial_timeline, image.crop(timeline)).getbbox() is not None
                )

            _, selected = await_timing_card(shows_selected_path, after_frame, "timing-path-selected.png")
            report = {
                "initial": initial,
                "selected": selected,
                "sta_feature_dir": str(args.sta_feature_dir),
                "click_to_visible_selection_s": time.monotonic() - started,
                "frame_count": len(frames()),
            }
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return
        initial_image = capture.capture(window)
        paint_deadline = time.monotonic() + 5
        while time.monotonic() < paint_deadline:
            non_background = sum(
                1 for pixel in initial_image.get_flattened_data() if pixel != (18, 23, 30)
            )
            if non_background > 1000:
                break
            time.sleep(0.1)
            initial_image = capture.capture(window)
        assert non_background > 1000, "initial frame contains no rendered geometry/UI"
        initial_image.save(args.output / "initial.png")
        if args.legacy_snapshot:
            canvas_bounds = (35, 35, 905, 815)

            def canvas_has_content(image):
                pixels = image.crop(canvas_bounds).get_flattened_data()
                return sum(pixel != (18, 23, 30) for pixel in pixels) > 1000

            def wait_for_stable_canvas(reference=None, timeout=30):
                deadline = time.monotonic() + timeout
                previous = None
                stable = 0
                changed_at = None
                while time.monotonic() < deadline:
                    current = capture.capture(window)
                    if canvas_has_content(current):
                        crop = current.crop(canvas_bounds)
                        changed = reference is not None and bool(
                            ImageChops.difference(reference.crop(canvas_bounds), crop).getbbox()
                        )
                        if changed and changed_at is None:
                            changed_at = time.monotonic()
                        if previous is not None and not ImageChops.difference(
                            previous, crop,
                        ).getbbox():
                            stable += 1
                            if stable >= 3 and (reference is None or changed_at is not None):
                                return current, changed_at
                        else:
                            stable = 0
                        previous = crop
                    time.sleep(0.15)
                raise TimeoutError("legacy viewer canvas did not reach a stable rendered frame")

            initial_image, _ = wait_for_stable_canvas()
            initial_image.save(args.output / "initial.png")
            initial_ready_at = time.monotonic()
            move(*anchor)
            button(1, True)
            move(anchor[0] + 15, anchor[1] + 10)
            pan_started_at = time.monotonic()
            move(*pan_end, delay=0)
            dragging_image, changed_at = wait_for_stable_canvas(
                initial_image, timeout=args.startup_timeout,
            )
            dragging_image.save(args.output / "dragging.png")
            button(1, False)
            settled_image, _ = wait_for_stable_canvas(
                timeout=args.startup_timeout,
            )
            settled_image.save(args.output / "settled.png")
            report = {
                "input": str(args.legacy_snapshot),
                "first_stable_canvas_s": initial_ready_at - launched_at,
                "pan_to_pixel_change_s": changed_at - pan_started_at,
                "initial_canvas_pixels": sum(
                    pixel != (18, 23, 30)
                    for pixel in initial_image.crop(canvas_bounds).get_flattened_data()
                ),
                "pan_changed_pixels": bool(ImageChops.difference(
                    initial_image.crop(canvas_bounds),
                    settled_image.crop(canvas_bounds),
                ).getbbox()),
            }
            assert report["pan_changed_pixels"], "legacy pan did not change the rendered canvas"
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return
        initial = frames()[-1]

        if args.check_native_marquee:
            # Ensure Winit sees a focus transition after the window is mapped.
            x11.XSetInputFocus(display, x11.XDefaultRootWindow(display), 2, 0)
            x11.XSync(display, 0)
            time.sleep(0.15)
            x11.XSetInputFocus(display, window, 2, 0)
            x11.XSync(display, 0)
            time.sleep(0.15)

            def drag_area(start, end, previous_ids, expected_count, expected_mode):
                move(*start)
                button(1, True)
                move(*end)
                preview = wait_until(lambda frame: frame["marquee_bounds"] is not None, "area selection preview")
                assert preview["marquee_selected_ids"] == previous_ids, preview
                capture.capture(window).save(args.output / f"marquee-{expected_mode}-preview.png")
                assert preview["marquee_mode"] == expected_mode, preview
                button(1, False)
                selected = wait_until(
                    lambda frame: frame["marquee_bounds"] is None
                    and len(frame["marquee_selected_ids"]) == expected_count,
                    "commit area selection",
                )
                assert selected["viewport"] == initial["viewport"], selected
                capture.capture(window).save(args.output / f"marquee-{expected_mode}-selected.png")
                return selected["marquee_selected_ids"]

            move(1232, 56)
            button(1, True)
            button(1, False)
            wait_until(lambda frame: frame["marquee_enabled"], "enable area selection")
            left_box = ((280, 340), (388, 388))
            right_box = ((660, 386), (550, 338))
            first = drag_area(*left_box, [], 1, "replace")
            first_image = capture.capture(window)
            assert ImageChops.difference(initial_image.crop((235, 297, 465, 537)),
                                         first_image.crop((235, 297, 465, 537))).getbbox()
            key(0xFFE1, True)
            try:
                assert modifier_mask() & 1, "X11 ShiftMask was not set"
                added = drag_area(*right_box, first, 2, "add")
            finally:
                key(0xFFE1, False)
            assert first[0] in added
            key(0xFFE3, True)
            try:
                assert modifier_mask() & 4, "X11 ControlMask was not set"
                toggled = drag_area(*left_box, added, 1, "toggle")
            finally:
                key(0xFFE3, False)
            assert toggled == [id for id in added if id not in first]
            key(0xFF1B, True)
            key(0xFF1B, False)
            cleared = wait_until(lambda frame: not frame["marquee_selected_ids"], "clear area selection")
            assert cleared["viewport"] == initial["viewport"]
            capture.capture(window).save(args.output / "marquee-cleared.png")
            report = {"viewport": initial["viewport"], "first": first, "added": added, "toggled": toggled}
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.check_native_diagnostics:
            assert initial["sidebar_info_panel"] is None, initial
            move(1254, 21)
            button(1, True)
            button(1, False)
            opened = wait_until(
                lambda frame: frame["sidebar_info_panel"] == "Diagnostics", "Diagnostics panel",
            )
            # The popup overlays the lower-right canvas, away from the toolbar and cursor.
            panel_area = (575, 540, 897, 822)
            canvas_image = initial_image.crop(panel_area)

            def wait_for_panel_pixels(reference, *, changed):
                deadline = time.monotonic() + 5
                while True:
                    image = capture.capture(window)
                    pixels_changed = bool(ImageChops.difference(
                        reference, image.crop(panel_area),
                    ).getbbox())
                    if pixels_changed == changed:
                        return image
                    if time.monotonic() >= deadline:
                        image.save(args.output / "diagnostics-pixel-timeout.png")
                        raise TimeoutError(f"Diagnostics popup pixels changed={pixels_changed}")
                    time.sleep(0.05)

            diagnostic_image = wait_for_panel_pixels(canvas_image, changed=True)
            diagnostic_image.save(args.output / "diagnostics.png")
            move(749, 730)
            for _ in range(3):
                button(5, True)
                button(5, False)
            scrolled_image = wait_for_panel_pixels(diagnostic_image.crop(panel_area), changed=True)
            scrolled_image.save(args.output / "diagnostics-scrolled.png")
            assert frames()[-1]["viewport"] == opened["viewport"], "Diagnostics scroll moved the canvas"
            move(1254, 21)
            button(1, True)
            button(1, False)
            closed = wait_until(
                lambda frame: frame["sidebar_info_panel"] is None, "Diagnostics dismissal",
            )
            closed_image = wait_for_panel_pixels(canvas_image, changed=False)
            closed_image.save(args.output / "diagnostics-closed.png")
            report = {
                "design_bounds": opened["design_bounds"],
                "dbu_per_micron": opened["dbu_per_micron"],
                "panels": [initial["sidebar_info_panel"], opened["sidebar_info_panel"],
                           closed["sidebar_info_panel"]],
            }
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.check_native_grids:
            assert initial["zoom"] <= 1.25, initial
            move(468, 421)
            button(4, True)
            button(4, False)
            wait_until(lambda frame: frame["zoom"] > 1.25, "show grid at exact scale")
            zoomed = wait_for_stable_zoom()
            move(963, 119)
            visible = capture.capture(window)
            visible.save(args.output / "grids-visible.png")
            button(1, True)
            button(1, False)
            hidden_frame = wait_until(
                lambda frame: frame["primitive_count"] < zoomed["primitive_count"],
                "hide physical layers",
            )
            assert hidden_frame["viewport"] == zoomed["viewport"]
            time.sleep(0.4)
            hidden = capture.capture(window)
            hidden.save(args.output / "grids-hidden.png")
            # Invert the same layer set again to restore the initial visibility.
            move(963, 119)
            button(1, True)
            button(1, False)
            wait_until(
                lambda frame: frame["primitive_count"] == zoomed["primitive_count"],
                "restore physical layers",
            )
            time.sleep(0.4)
            restored = capture.capture(window)
            restored.save(args.output / "grids-restored.png")
            # This strip crosses grid lines away from the fixture's instance and wires.
            strip = (220, 256, 600, 276)
            assert ImageChops.difference(visible.crop(strip), hidden.crop(strip)).getbbox()
            assert not ImageChops.difference(visible.crop(strip), restored.crop(strip)).getbbox()
            report = {"zoomed": zoomed, "hidden": hidden_frame, "grid_strip": strip}
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.check_unrouted_guides:
            def guide_pixels(image):
                return sum(
                    1 for red, green, blue in image.crop((30, 35, 820, 815)).get_flattened_data()
                    if red > green + 20 and blue > green + 20
                )

            move(*anchor)
            shown = capture.capture(window)
            shown_pixels = guide_pixels(shown)
            assert shown_pixels > 100, shown_pixels
            shown.save(args.output / "guide-visible.png")
            # The Clock checkbox hides only the fly lines, keeping the routed signal.
            move(867, 714)
            button(1, True)
            button(1, False)
            time.sleep(0.4)
            hidden = capture.capture(window)
            hidden_pixels = guide_pixels(hidden)
            assert hidden_pixels < shown_pixels // 4, (shown_pixels, hidden_pixels)
            hidden.save(args.output / "guide-hidden.png")
            button(1, True)
            button(1, False)
            time.sleep(0.4)
            restored = capture.capture(window)
            restored_pixels = guide_pixels(restored)
            assert restored_pixels == shown_pixels, (shown_pixels, restored_pixels)
            restored.save(args.output / "guide-restored.png")
            report = {"guide_pixels": [shown_pixels, hidden_pixels, restored_pixels]}
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.check_dense_zoom:
            assert initial["overview_tile_count"] > 0, initial
            move(415, 422)
            stages = []
            for name, wheel_button in [("zoomed", 4), ("restored", 5)]:
                first = len(frames())
                direction = 1 if wheel_button == 4 else -1
                target_zoom = initial["zoom"] * 2 if direction > 0 else initial["zoom"] + 0.01
                started_at = time.monotonic()
                for tick in range(2):
                    assert xtst.XTestFakeButtonEvent(display, wheel_button, 1, 0)
                    assert xtst.XTestFakeButtonEvent(display, wheel_button, 0, 0)
                    x11.XSync(display, 0)
                    if tick == 0:
                        time.sleep(0.2)
                wait_until(
                    lambda frame: direction * (frame["zoom"] - target_zoom) > 0,
                    f"{name} dense overview",
                )
                visible_at = time.monotonic()
                settled = wait_for_stable_zoom()
                capture.capture(window).save(args.output / f"{name}.png")
                changes = frames()[first:]
                assert changes and all(frame["primitive_count"] == 0 for frame in changes), changes[-1:]
                assert settled["overview_tile_count"] > 0, settled
                stages.append({
                    "name": name,
                    "input_to_trace_s": visible_at - started_at,
                    "max_query_ms": max((frame["query_ms"] or 0) for frame in changes),
                    "settled": settled,
                })
            assert abs(stages[-1]["settled"]["zoom"] - initial["zoom"]) < 1e-5, stages
            report = {"initial": initial, "stages": stages}
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.check_deep_zoom:
            move(415, 422)
            previous = initial
            stages = []
            for index in range(6):
                started = time.monotonic()
                assert xtst.XTestFakeButtonEvent(display, 4, 1, 0)
                assert xtst.XTestFakeButtonEvent(display, 4, 0, 0)
                x11.XSync(display, 0)
                previous = wait_until(
                    lambda frame: frame["zoom"] > previous["zoom"] * 1.2,
                    f"update camera during zoom step {index + 1}",
                )
                stages.append({"input_to_trace_s": time.monotonic() - started, "frame": previous})
                time.sleep(0.15)
                capture.capture(window).save(args.output / f"deep-{index}.png")

            final_viewport = previous["viewport"]
            preview_frame = None
            if args.check_viewport_preview:
                preview_frame = wait_until(
                    lambda frame: frame["viewport"] == final_viewport
                    and frame.get("preview_primitive_count", 0) > 0
                    and frame["primitive_count"] == 0,
                    "sampled geometry at the final camera position",
                    timeout=args.startup_timeout,
                    poll_interval=0.01,
                )
                capture.capture(window).save(args.output / "deep-preview.png")
            prefix_frame = None
            if args.check_exact_prefix:
                prefix_frame = wait_until(
                    lambda frame: frame["viewport"] == final_viewport
                    and frame.get("exact_prefix_primitive_count", 0) > 0
                    and frame["primitive_count"] == 0,
                    "ordered exact prefix at the final camera position",
                    timeout=args.startup_timeout,
                    poll_interval=0.01,
                )
                capture.capture(window).save(args.output / "deep-prefix.png")
            exact_frame = wait_until(
                lambda frame: frame["viewport"] == final_viewport and frame["primitive_count"] > 0,
                "exact geometry at the final camera position", timeout=args.startup_timeout,
            )
            assert all(item["frame"]["overview_tile_count"] > 0 for item in stages)
            assert all(
                frame["viewport"] == final_viewport
                for frame in frames() if frame["primitive_count"]
            )
            time.sleep(0.25)
            capture.capture(window).save(args.output / "deep-exact.png")
            report = {"stages": stages, "exact": exact_frame}
            if preview_frame:
                assert preview_frame["geometry_epoch"] == exact_frame["geometry_epoch"]
                assert exact_frame["preview_primitive_count"] == 0
                report["preview"] = preview_frame
            if prefix_frame:
                assert prefix_frame["geometry_epoch"] == exact_frame["geometry_epoch"]
                assert prefix_frame["overview_tile_count"] > 0
                assert prefix_frame["preview_primitive_count"] == 0
                assert exact_frame["exact_prefix_primitive_count"] == 0
                prefixes = [
                    frame["exact_prefix_primitive_count"]
                    for frame in frames()
                    if frame["viewport"] == final_viewport
                    and frame.get("exact_prefix_primitive_count", 0) > 0
                ]
                assert prefixes == sorted(prefixes), prefixes
                assert prefixes[-1] <= exact_frame["primitive_count"]
                report["exact_prefix"] = prefix_frame
                report["exact_prefix_sizes"] = list(dict.fromkeys(prefixes))
            if args.check_exact_pan_cache:
                before = exact_frame["viewport_cache"]
                move(420, 422)
                button(1, True)
                move(435, 433)
                move(478, 450)
                button(1, False)
                panned = wait_until(
                    lambda frame: frame["viewport"] != final_viewport
                    and frame["primitive_count"] > 0
                    and frame["zoom"] == exact_frame["zoom"],
                    "exact geometry after an overlapping pan",
                    timeout=args.startup_timeout,
                )
                after = panned["viewport_cache"]
                assert panned["geometry_epoch"] == exact_frame["geometry_epoch"]
                assert after["full_queries"] == before["full_queries"], (before, after)
                assert after["strip_queries"] > before["strip_queries"], (before, after)
                assert after["reuses"] > before["reuses"], (before, after)
                capture.capture(window).save(args.output / "deep-panned.png")
                report["panned"] = panned
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        if args.far_pan_only:
            ready_at = time.monotonic()
            assert initial["overview_tile_count"] > 0, initial
            # The button press and first motion establish the drag. The next
            # motion changes the viewport while the button is still held.
            move(*anchor)
            button(1, True)
            move(anchor[0] + 15, anchor[1] + 10)
            started_at = time.monotonic()
            move(*pan_end, delay=0)
            panned = wait_until(
                lambda frame: frame["center"] != initial["center"]
                and frame["overview_tile_count"] > 0,
                "far-scale pan while dragging",
                timeout=args.startup_timeout,
            )
            changed_at = time.monotonic()
            capture.capture(window).save(args.output / "dragging.png")
            button(1, False)
            settled = wait_until(
                lambda frame: frame["center"] != initial["center"]
                and frame["overview_tile_count"] > 0,
                "settled far-scale overview",
                timeout=args.startup_timeout,
            )
            assert panned["zoom"] == settled["zoom"] == initial["zoom"]
            capture.capture(window).save(args.output / "settled.png")
            overview_nets = None
            if args.check_overview_nets:
                settled_image = capture.capture(window)
                move(848, 645)
                button(1, True)
                button(1, False)
                hidden = wait_until(
                    lambda frame: 0 < (frame["overview_shape_count"] or 0)
                    < settled["overview_shape_count"],
                    "hide nets in far-scale overview",
                )
                hidden_image = capture.capture(window)
                assert ImageChops.difference(settled_image, hidden_image).getbbox()
                hidden_image.save(args.output / "overview-nets-hidden.png")
                button(1, True)
                button(1, False)
                restored = wait_until(
                    lambda frame: frame["overview_shape_count"] == settled["overview_shape_count"],
                    "restore nets in far-scale overview",
                )
                assert restored["viewport"] == hidden["viewport"]
                capture.capture(window).save(args.output / "overview-nets-restored.png")
                overview_nets = {"hidden": hidden, "restored": restored}
            assert all(frame["primitive_count"] == 0 for frame in frames()), (
                "far-scale interaction generated an exact render batch"
            )
            report = {
                "first_overview_s": ready_at - launched_at,
                "pan_to_frame_s": changed_at - started_at,
                "initial": initial,
                "dragging": panned,
                "settled": settled,
                "overview_nets": overview_nets,
            }
            (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
            print(json.dumps(report))
            capture.close()
            return

        coordinate_units = None
        if args.check_coordinate_units:
            assert initial["design_bounds"] == [0, 0, 4000, 1000], initial
            assert initial["dbu_per_micron"] == 1000, initial
            assert initial["coordinate_unit"] == "DBU", initial
            move(1119, 56)
            button(1, True)
            button(1, False)
            micron = wait_until(lambda frame: frame["coordinate_unit"] == "um", "select microns")
            assert micron["viewport"] == initial["viewport"], micron
            capture.capture(window).save(args.output / "micron.png")
            move(1079, 56)
            button(1, True)
            button(1, False)
            dbu = wait_until(lambda frame: frame["coordinate_unit"] == "DBU", "restore DBU")
            assert dbu["viewport"] == initial["viewport"], dbu
            coordinate_units = {"micron": micron, "dbu": dbu}

        physical_layer = None
        if args.check_physical_layer:
            # In the ILVS fixture this point contacts the M1 IN route outside both cells.
            move(161, 420)
            visible = wait_until(
                lambda frame: frame["hover_entity_id"] is not None, "hover the M1 route"
            )
            assert visible["hover_distance_squared"] == 0, visible
            move(849, 153)
            button(1, True)
            button(1, False)
            hidden = wait_until(
                lambda frame: 0 < frame["primitive_count"] < visible["primitive_count"],
                "hide M1",
            )
            assert hidden["viewport"] == visible["viewport"], hidden
            capture.capture(window).save(args.output / "layer-hidden.png")
            move(161, 420)
            wait_until(
                lambda frame: frame["hover_entity_id"] is None, "clear the hidden M1 route hover"
            )
            move(849, 153)
            button(1, True)
            button(1, False)
            restored = wait_until(
                lambda frame: frame["primitive_count"] == visible["primitive_count"], "restore M1"
            )
            assert restored["viewport"] == visible["viewport"], restored
            move(161, 420)
            restored = wait_until(
                lambda frame: frame["hover_entity_id"] == visible["hover_entity_id"],
                "restore the M1 route hover",
            )
            capture.capture(window).save(args.output / "layer-restored.png")
            physical_layer = {"visible": visible, "hidden": hidden, "restored": restored}

        move(*anchor)
        for _ in range(zoom_out_count):
            button(5, True)
            button(5, False)
        overview = wait_until(
            lambda frame: frame["zoom"] < initial["zoom"] and frame["overview_tile_count"] > 0,
            "ECCDB overview/LOD query",
        )
        overview_image = capture.capture(window)
        overview_image.save(args.output / "overview.png")

        for _ in range(zoom_in_count):
            button(4, True)
            button(4, False)
        zoomed = wait_until(
            lambda frame: frame["zoom"] > initial["zoom"] and frame["overview_tile_count"] == 0,
            "native backend exact viewport query",
        )
        zoom_image = capture.capture(window)
        zoom_image.save(args.output / "zoomed.png")
        assert zoomed["zoom"] > initial["zoom"]
        assert zoomed["viewport"] != initial["viewport"]
        zoomed = wait_for_stable_zoom()

        center_before_pan = zoomed["center"]
        move(*anchor)
        button(1, True)
        move(*pan_end)
        button(1, False)
        panned = wait_until(
            lambda frame: frame["center"] != center_before_pan,
            "native backend pan query",
        )
        hovered = None
        if not args.search_instance and not args.search_net and not args.search_pin:
            # On ILVS the zoom anchor ends in empty die space after the drag.
            # Follow the IN segment at y=500 DBU instead of the die interior.
            hover_point = anchor
            if main_view and initial["design_bounds"] == [0, 0, 4000, 1000]:
                lx, ly, hx, hy = panned["viewport"]
                hover_point = click_point = (
                    round(30 + (750 - lx) * 796 / (hx - lx)),
                    round(8 + (hy - 500) * 822 / (hy - ly)),
                )
            move(*hover_point)
            hovered = wait_until(
                lambda frame: frame.get("hover_entity_id") is not None,
                "native CXX hover-nearest query",
            )
            assert hovered["hover_distance_squared"] == 0, hovered
            if physical_layer:
                assert hovered["hover_entity_id"] == physical_layer["visible"]["hover_entity_id"], hovered
        pan_image = capture.capture(window)
        pan_image.save(args.output / "panned.png")
        assert panned["viewport"] != zoomed["viewport"]

        move(*click_point)
        button(1, True)
        button(1, False)
        selected = wait_until(lambda frame: frame["selected"] is not None, "native ECCDB hit-test")
        detail = selected.get("selected_detail")
        assert detail is not None, "native selection panel detail was not resolved"
        assert detail["entity_id"] == selected["selected"]
        assert detail["owner_name"], detail
        if physical_layer and hovered:
            assert detail["owner_name"] == "IN" and detail["entity_id"] == hovered["hover_entity_id"], detail
        if main_view:
            selected = wait_until(
                lambda frame: frame.get("selection_panel_open", False),
                "native Selection panel visibility",
            )
        if main_view:
            time.sleep(0.8)
        selected_image = capture.capture(window)
        highlight_deadline = time.monotonic() + 3
        while time.monotonic() < highlight_deadline:
            orange_pixels = sum(
                1
                for red, green, blue in selected_image.get_flattened_data()
                if red - green > 15 and green - blue > 30
            )
            if orange_pixels > 0:
                break
            time.sleep(0.1)
            selected_image = capture.capture(window)
        selected_image.save(args.output / "selected.png")
        assert orange_pixels > 0, "selected ECCDB entity was not visibly highlighted"
        assert selected["selected"] is not None, selected

        hover_cleared = None
        if not args.search_instance and not args.search_net:
            move(1000, 300)
            hover_cleared = wait_until(
                lambda frame: frame.get("hover_entity_id") is None,
                "native hover status clears outside the canvas",
            )
            capture.capture(window).save(args.output / "hover-cleared.png")

        search_report = None
        if args.search_instance or args.search_net or args.search_pin:
            if selected.get("selection_panel_open", False):
                move(794, 565)
                button(1, True)
                button(1, False)
                selected = wait_until(
                    lambda frame: not frame.get("selection_panel_open", False),
                    "hide prior Selection popup before native search",
                )
                move(80, 80)
                button(1, True)
                button(1, False)
                selected = wait_until(
                    lambda frame: frame.get("selected") is None,
                    "clear prior canvas selection before native search",
                )
            move(910, 846)
            button(1, True)
            button(1, False)
            time.sleep(0.5)
            capture.capture(window).save(args.output / "search-mode-menu.png")
            search_mode = "Instance" if args.search_instance else "Net" if args.search_net else "Pin"
            move(895, 770 if args.search_instance else 736 if args.search_net else 803)
            button(1, True)
            button(1, False)
            mode_frame = wait_until(
                lambda frame: frame.get("search_mode") == search_mode,
                f"native {search_mode.lower()} search mode menu selection",
            )
            capture.capture(window).save(args.output / "search-mode-selected.png")
            x11.XSetInputFocus(display, window, 2, 0)
            x11.XSync(display, 0)
            for number in (1, 2, 3):
                button(number, False)
            move(1000, 780)
            button(1, True)
            button(1, False)
            focus_frame = wait_until(
                lambda frame: frame.get("search_text_has_focus", False)
                or frame.get("search_text_gained_focus", False),
                "native search text field focus",
            )
            type_text(args.search_pattern)
            capture.capture(window).save(args.output / "search-input.png")
            move(1230, 845)
            button(1, True)
            button(1, False)
            search_frame = wait_until(
                lambda frame: frame.get("search_result_count", 0) > 0,
                f"native {search_mode.lower()} search result",
            )
            if args.search_instance:
                assert search_frame["search_result_count"] == 1, search_frame
                assert search_frame["search_bounds"] is not None, search_frame
                assert search_frame["selected"] is None, search_frame
            if args.search_net:
                assert search_frame.get("search_result_ids"), search_frame
                assert search_frame.get("search_result_bounds"), search_frame
                matching_bounds = [
                    bounds
                    for entity_id, bounds in search_frame["search_result_bounds"]
                    if entity_id in search_frame["search_result_ids"]
                ]
                assert matching_bounds, search_frame
                assert any(
                    bounds[0] <= search_frame["viewport"][2]
                    and bounds[2] >= search_frame["viewport"][0]
                    and bounds[1] <= search_frame["viewport"][3]
                    and bounds[3] >= search_frame["viewport"][1]
                    for bounds in matching_bounds
                ), search_frame
            if args.search_pin:
                assert search_frame["search_text"] == args.search_pattern, search_frame
                assert search_frame["selected"] is None, search_frame
                assert len(search_frame["search_result_bounds"]) == search_frame["search_result_count"], search_frame
                if args.search_pattern == "U0/A":
                    assert sorted(bounds for _, bounds in search_frame["search_result_bounds"]) == [
                        [0, 450, 1100, 550],
                        [1000, 400, 1100, 600],
                    ], search_frame
                    assert search_frame["center"] == [550.0, 500.0], search_frame
            time.sleep(0.5)
            search_image = capture.capture(window)
            search_image.save(args.output / "search-result.png")
            search_orange_pixels = sum(
                1
                for red, green, blue in search_image.get_flattened_data()
                if red - green > 15 and green - blue > 30
            )
            if args.search_instance:
                assert search_orange_pixels > 0, "native instance search match was not highlighted"
            if args.search_net:
                assert search_orange_pixels > 0, "native net search match was not highlighted"
            if args.search_pin:
                assert search_orange_pixels > 0, "native pin search match was not highlighted"
            search_report = {
                "frame": search_frame,
                "orange_highlight_pixels": search_orange_pixels,
            }
            check_pin_locate = args.search_pin and args.search_pattern == "U0/A"
            check_net_locate = args.search_net and args.search_pattern == "MID"
            check_instance_locate = args.search_instance and args.search_pattern == "U0"
            if check_instance_locate:
                assert search_frame["search_bounds"] == [1000, 0, 2000, 1000], search_frame
                assert search_frame["center"] == [1500.0, 500.0], search_frame
            if check_net_locate:
                assert matching_bounds == [[1900, 450, 2100, 550]], search_frame
                assert search_frame["center"] == [2000.0, 500.0], search_frame
            if check_pin_locate or check_net_locate or check_instance_locate:
                move(*anchor)
                button(1, True)
                move(*pan_end)
                button(1, False)
                wait_until(
                    lambda frame: frame["center"] != search_frame["center"],
                    "pan away from the search result",
                )
                move(931, 846)
                button(1, True)
                button(1, False)
                located = wait_until(
                    lambda frame: frame["viewport"] == search_frame["viewport"],
                    "Locate restores the search viewport",
                )
                search_report["located"] = located
                capture.capture(window).save(args.output / "search-located.png")
            if check_pin_locate:
                # Click the upper part of the highlighted pin, above the route.
                move(590, 395)
                button(1, True)
                button(1, False)
                pin_selected = wait_until(
                    lambda frame: frame["selection_panel_open"]
                    and (frame["selected_detail"] or {}).get("owner_name") == "U0/A",
                    "instance pin selection detail",
                )
                assert pin_selected["selected_detail"]["bounds"] == [1000, 400, 1100, 600]
                assert pin_selected["selected_detail"]["connectivity_endpoint_count"] == 1, pin_selected
                assert pin_selected["selected_detail"]["connectivity_endpoints"] == [
                    ["IN", "U0", "A", "BUF"],
                ], pin_selected
                capture.capture(window).save(args.output / "pin-selected.png")
                move(749, 735)
                for _ in range(3):
                    button(5, True)
                    button(5, False)
                capture.capture(window).save(args.output / "pin-selection-connectivity.png")
                assert frames()[-1]["viewport"] == pin_selected["viewport"], "Selection scroll moved the canvas"
                search_report["pin_selected"] = pin_selected
                if not args.reload_def:
                    # The scrolled panel ends with the single U0/A connection row.
                    route_area = (292, 392, 600, 450)
                    baseline = capture.capture(window).crop(route_area)
                    move(680, 799)
                    button(1, True)
                    button(1, False)
                    net_highlight = wait_until(
                        lambda frame: frame["highlighted_connected_net"] == pin_selected["selected_detail"]["net"]
                        and frame["connected_net_visible_primitives"] > 0,
                        "highlight the selected pin's net",
                    )
                    assert net_highlight["viewport"] == pin_selected["viewport"]
                    highlighted = capture.capture(window)
                    highlighted.save(args.output / "connected-net-highlight.png")
                    assert sum(
                        red > 200 and green < 160 and blue > 160
                        for red, green, blue in highlighted.crop(route_area).get_flattened_data()
                    ) > 20, "the visible route did not get the connected-net accent"
                    search_report["connected_net_highlight"] = net_highlight
                    move(849, 153)
                    button(1, True)
                    button(1, False)
                    layer_hidden = wait_until(
                        lambda frame: frame["connected_net_visible_primitives"] == 0,
                        "hide highlighted M1 geometry",
                    )
                    assert layer_hidden["highlighted_connected_net"] == net_highlight["highlighted_connected_net"]
                    capture.capture(window).save(args.output / "connected-net-layer-hidden.png")
                    button(1, True)
                    button(1, False)
                    wait_until(lambda frame: frame["connected_net_visible_primitives"] == net_highlight["connected_net_visible_primitives"],
                               "restore highlighted M1 geometry")
                    move(680, 799)
                    button(1, True)
                    button(1, False)
                    wait_until(lambda frame: frame["highlighted_connected_net"] is None, "toggle the net highlight off")
                    assert not ImageChops.difference(baseline, capture.capture(window).crop(route_area)).getbbox()
                    button(1, True)
                    button(1, False)
                    wait_until(lambda frame: frame["highlighted_connected_net"] is not None, "restore the net highlight")
                    move(430, 395)
                    for _ in range(5):
                        button(5, True)
                        button(5, False)
                    highlighted_net = net_highlight["highlighted_connected_net"]
                    search_report["overview_net_highlight"] = wait_until(
                        lambda frame: frame["overview_tile_count"] > 0
                        and frame["highlighted_connected_net"] == highlighted_net
                        and frame["connected_net_visible_primitives"] > 0,
                        "retain the connected Net highlight in overview",
                    )
                    capture.capture(window).save(args.output / "connected-net-overview.png")
                    for _ in range(5):
                        button(4, True)
                        button(4, False)
                    wait_until(
                        lambda frame: frame["overview_tile_count"] == 0
                        and frame["highlighted_connected_net"] == highlighted_net
                        and frame["connected_net_visible_primitives"] > 0,
                        "retain the connected Net highlight at exact scale",
                    )
                    key(0xFF1B, True)
                    key(0xFF1B, False)
                    wait_until(
                        lambda frame: frame["highlighted_connected_net"] is None and frame["selected"] is None,
                        "Escape clears the native selection and net highlight",
                    )

        assert ImageChops.difference(initial_image, zoom_image).getbbox()
        assert ImageChops.difference(initial_image, overview_image).getbbox()
        assert ImageChops.difference(zoom_image, pan_image).getbbox()

        reloaded = None
        reload_failed = None
        if args.reload_def:
            move(1066, 56)
            button(1, True)
            button(1, False)
            manually_reloaded = wait_until(
                lambda frame: frame["reload_status"] == "geometry snapshot reloaded",
                "reload the native canvas session from the toolbar",
            )
            assert manually_reloaded["design_bounds"] == initial["design_bounds"]

            # Replace atomically, as a producer publishing a new design does.
            replacement = args.def_file.with_suffix(".pending")
            replacement.write_bytes(args.reload_def.read_bytes())
            replacement.replace(args.def_file)
            reloaded = wait_until(
                lambda frame: frame["design_bounds"] == [0, 0, 5000, 1000]
                and frame["reload_status"] == "geometry snapshot refreshed",
                "refresh the native canvas session after the DEF changes",
            )
            assert reloaded["zoom"] == manually_reloaded["zoom"], reloaded
            capture.capture(window).save(args.output / "reloaded.png")
            args.def_file.unlink()
            reload_failed = wait_until(
                lambda frame: (frame["reload_status"] or "").startswith("failed to refresh geometry"),
                "report that the updated DEF is missing",
            )
            assert reload_failed["design_bounds"] == reloaded["design_bounds"], reload_failed
            assert reload_failed["viewport"] == reloaded["viewport"], reload_failed
            assert reload_failed["primitive_count"] == reloaded["primitive_count"], reload_failed
            capture.capture(window).save(args.output / "reload-failed.png")

        report = {
            "initial": initial,
            "coordinate_units": coordinate_units,
            "physical_layer": physical_layer,
            "zoomed": zoomed,
            "panned": panned,
            "selected": selected,
            "selected_detail": detail,
            "selection_panel_opened": main_view,
            "orange_highlight_pixels": orange_pixels,
            "hover_entity_id": hovered["hover_entity_id"] if hovered else None,
            "hover_distance_squared": hovered["hover_distance_squared"] if hovered else None,
            "hover_cleared_outside_canvas": (
                hover_cleared.get("hover_entity_id") is None if hover_cleared else None
            ),
            "native_search": search_report,
            "reloaded": reloaded,
            "reload_failed": reload_failed,
            "frame_count": len(frames()),
        }
        if args.close_window:
            report["window_close_exit_status"] = close_window()
        (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report))
        capture.close()
    finally:
        x11.XCloseDisplay(display)
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
        if args.check_no_legacy_db:
            events = [
                json.loads(line)["event"]
                for line in legacy_trace.read_text().splitlines()
                if line.strip()
            ]
            counts = {
                "legacy_chip_view_db_constructions": events.count("chip_view_db_build"),
                "legacy_chip_view_db_opens": events.count("chip_view_db_open"),
                "legacy_chip_view_db_queries": events.count("chip_view_db_query"),
                "legacy_chip_view_db_index_builds": events.count("chip_view_db_index"),
                "legacy_chip_view_db_trace_events": len(events),
            }
            (args.output / "legacy-db-count.json").write_text(json.dumps(counts) + "\n")
            assert not events, f"Production Viewer called into Rust ChipViewDb: {counts}"


if __name__ == "__main__":
    main()
