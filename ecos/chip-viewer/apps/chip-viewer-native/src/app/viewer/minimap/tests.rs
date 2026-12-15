use super::*;
use crate::app::viewer::render_tests::stacked_rect_viewer;
use egui::{Event, Key, Modifiers, PointerButton};

const WORLD: Rect32 = Rect32 {
    lx: -2_000_000,
    ly: -500_000,
    hx: 2_000_000,
    hy: 1_500_000,
};

#[test]
fn minimap_aspect_transform_marker_and_popup_stack() {
    let canvas = Rect::from_min_size(pos2(100.0, 10.0), vec2(800.0, 600.0));
    let popup = canvas.with_min_x(600.0).with_min_y(360.0);
    let map = Layout::new(canvas, Some(popup), WORLD, false).unwrap();
    assert!(canvas.contains_rect(map.outer) && !map.outer.intersects(popup));
    assert_eq!(map.body.size(), vec2(208.0, 104.0));
    let click = map.body.min + map.body.size() * 0.25;
    let (zoom, pan) = map.camera(
        Rect::from_center_size(click, Vec2::ZERO),
        WORLD,
        canvas,
        12.0,
    );
    assert_eq!(zoom, 12.0);
    assert_eq!(
        screen_to_world_point(canvas.center(), WORLD, canvas, zoom, pan),
        Point32 {
            x: -1_000_000,
            y: 1_000_000
        }
    );
    let (zoom, pan) = map.camera(
        Rect::from_center_size(click, map.body.size() * 0.25),
        WORLD,
        canvas,
        12.0,
    );
    assert!((zoom - 3.84).abs() < 1e-5);
    assert!(
        world_to_screen_point(
            Point32 {
                x: -1_000_000,
                y: 1_000_000
            },
            WORLD,
            canvas,
            zoom,
            pan
        )
        .distance(canvas.center())
            < 0.001
    );
    assert_eq!(map.marker(WORLD), (map.body, false));
    let (marker, deep) = map.marker(Rect32 {
        hx: WORLD.lx + 1,
        hy: WORLD.ly + 1,
        ..WORLD
    });
    assert!(deep && map.body.contains_rect(marker));
    assert_eq!(marker.size(), Vec2::splat(8.0));
    let tall = Layout::new(
        canvas,
        None,
        Rect32 {
            hx: -1_000_000,
            ..WORLD
        },
        false,
    )
    .unwrap();
    assert_eq!(tall.body.size(), vec2(84.0, 168.0));
}

fn key(key: Key) -> Event {
    Event::Key {
        key,
        physical_key: None,
        pressed: true,
        repeat: false,
        modifiers: Modifiers::NONE,
    }
}

fn press(pos: Pos2, pressed: bool) -> Event {
    Event::PointerButton {
        pos,
        button: PointerButton::Primary,
        pressed,
        modifiers: Modifiers::NONE,
    }
}

fn draw(ctx: &egui::Context, viewer: &mut LoadedViewer, events: Vec<Event>) -> Rect {
    let mut canvas = Rect::NOTHING;
    let _ = ctx.run(
        egui::RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(900.0, 640.0))),
            events,
            ..Default::default()
        },
        |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                canvas = layout_canvas_rect(ui.available_rect_before_wrap());
                viewer.canvas(ui);
            });
        },
    );
    canvas
}

#[test]
fn minimap_captures_click_drag_wheel_and_escape_even_outside() {
    let (dir, mut viewer) = stacked_rect_viewer();
    let ctx = egui::Context::default();
    ctx.style_mut(|s| s.animation_time = 0.0);
    viewer.zoom = 3.0;
    viewer.selected = Some(1);
    let canvas = draw(&ctx, &mut viewer, vec![]);
    let world = viewer.stats.bbox.unwrap();
    let map = viewer.minimap_rect(canvas, None, world).unwrap();
    let start = map.body.center() - vec2(32.0, 32.0);
    let end = start + vec2(48.0, 48.0);
    draw(
        &ctx,
        &mut viewer,
        vec![
            Event::PointerMoved(start),
            Event::MouseWheel {
                unit: egui::MouseWheelUnit::Point,
                delta: vec2(0.0, 120.0),
                modifiers: Modifiers::NONE,
            },
        ],
    );
    assert_eq!(viewer.zoom, 3.0);
    assert!(viewer.cursor_readout.is_empty());
    draw(&ctx, &mut viewer, vec![press(start, true)]);
    assert_eq!(viewer.minimap.drag, Some(start));
    draw(
        &ctx,
        &mut viewer,
        vec![Event::PointerMoved(canvas.center())],
    );
    assert!(viewer.pan_drag.mode().is_none());
    assert!(viewer.cursor_readout.is_empty());
    draw(&ctx, &mut viewer, vec![key(Key::Escape)]);
    draw(&ctx, &mut viewer, vec![press(canvas.center(), false)]);
    assert_eq!(
        (viewer.zoom, viewer.pan, viewer.selected),
        (3.0, Vec2::ZERO, Some(1))
    );
    draw(
        &ctx,
        &mut viewer,
        vec![Event::PointerMoved(start), press(start, true)],
    );
    draw(&ctx, &mut viewer, vec![press(start, false)]);
    let clicked = map.camera(Rect::from_two_pos(start, start), world, canvas, 3.0);
    assert_ne!(clicked.1, Vec2::ZERO);
    assert_eq!((viewer.zoom, viewer.pan), clicked);
    assert_eq!(viewer.selected, Some(1));
    draw(&ctx, &mut viewer, vec![press(start, true)]);
    draw(&ctx, &mut viewer, vec![Event::PointerMoved(end)]);
    assert_eq!((viewer.zoom, viewer.pan), clicked);
    draw(&ctx, &mut viewer, vec![press(end, false)]);
    assert_eq!(
        (viewer.zoom, viewer.pan),
        map.camera(Rect::from_two_pos(start, end), world, canvas, 3.0)
    );
    draw(&ctx, &mut viewer, vec![key(Key::OpenBracket)]);
    assert!((viewer.pan - clicked.1).length() < 0.001);
    assert_eq!(viewer.zoom, clicked.0);
    let fit = map.outer.right_top() + vec2(-37.0, 10.0);
    draw(
        &ctx,
        &mut viewer,
        vec![Event::PointerMoved(fit), press(fit, true)],
    );
    draw(&ctx, &mut viewer, vec![press(fit, false)]);
    assert!((viewer.zoom - 0.96).abs() < 1e-5);
    assert_eq!(viewer.selected, Some(1));
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn minimap_shortcut_ignores_text_and_hides_in_3d() {
    let (dir, mut viewer) = stacked_rect_viewer();
    let ctx = egui::Context::default();
    let canvas = draw(&ctx, &mut viewer, vec![key(Key::M)]);
    assert!(viewer.minimap.collapsed);
    let world = viewer.stats.bbox.unwrap();
    let map = viewer.minimap_rect(canvas, None, world).unwrap();
    assert_eq!(map.outer.size(), vec2(44.0, HEADER));
    let _ = ctx.run(
        egui::RawInput {
            events: vec![key(Key::M)],
            ..Default::default()
        },
        |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                ui.text_edit_singleline(&mut String::new()).request_focus();
                viewer.minimap_shortcut(ui);
            });
        },
    );
    assert!(viewer.minimap.collapsed);
    viewer.view_mode = ViewMode::ThreeD;
    assert!(viewer.minimap_rect(canvas, None, world).is_none());
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn minimap_double_click_fits_and_header_pill_reopens() {
    let (dir, mut viewer) = stacked_rect_viewer();
    let ctx = egui::Context::default();
    ctx.style_mut(|s| s.animation_time = 0.0);
    viewer.zoom = 12.0;
    let canvas = draw(&ctx, &mut viewer, vec![]);
    let world = viewer.stats.bbox.unwrap();
    let map = viewer.minimap_rect(canvas, None, world).unwrap();
    let click = |v: &mut LoadedViewer, p: Pos2| {
        draw(&ctx, v, vec![Event::PointerMoved(p), press(p, true)]);
        draw(&ctx, v, vec![press(p, false)]);
    };
    click(&mut viewer, map.body.center());
    assert_eq!(viewer.zoom, 12.0);
    click(&mut viewer, map.body.center());
    assert!((viewer.zoom - 0.96).abs() < 1e-5);
    click(&mut viewer, map.outer.right_top() + vec2(-10.0, 10.0));
    assert!(viewer.minimap.collapsed);
    let pill = viewer.minimap_rect(canvas, None, world).unwrap();
    draw(&ctx, &mut viewer, vec![]);
    click(&mut viewer, pill.outer.center());
    assert!(!viewer.minimap.collapsed);
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn minimap_native_tileless_snapshot_preserves_strict_reader_validation() {
    use crate::app::tests::{temp_snapshot_dir, write_empty_geometry_file};
    use chipgeom_format::{GeometryFileKind, GeometryViewTileRecord};
    let (original, viewer) = stacked_rect_viewer();
    let dir = temp_snapshot_dir("tileless");
    for file in fs::read_dir(&original).unwrap() {
        let file = file.unwrap();
        fs::copy(file.path(), dir.join(file.file_name())).unwrap();
    }
    drop(viewer);
    fs::remove_dir_all(original).unwrap();
    let view = dir.join("geometry.view.bin");
    let manifest = dir.join("geometry.manifest");
    write_empty_geometry_file(
        &view,
        GeometryFileKind::View,
        std::mem::size_of::<GeometryViewTileRecord>() as u32,
        &[],
    );
    assert!(ChipViewDb::open(&manifest).is_err());
    let db = ChipViewDb::open_allow_empty_view(&manifest).unwrap();
    assert_eq!((db.view_tile_count(), db.stats().shape_count), (0, 2));
    drop(db);
    fs::write(view, b"broken header").unwrap();
    assert!(ChipViewDb::open_allow_empty_view(&manifest).is_err());
    fs::remove_dir_all(dir).unwrap();
}
