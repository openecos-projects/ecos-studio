use super::*;
use crate::app::tests::{close_test_loaded_viewer, layer_state};

const WORLD: Rect32 = Rect32 {
    lx: 0,
    ly: 0,
    hx: 100,
    hy: 100,
};

fn key_input(key: egui::Key, modifiers: egui::Modifiers) -> egui::RawInput {
    egui::RawInput {
        modifiers,
        events: vec![egui::Event::Key {
            key,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers,
        }],
        ..Default::default()
    }
}

fn press_canvas_key(viewer: &mut LoadedViewer, key: egui::Key) {
    let ctx = egui::Context::default();
    let _ = ctx.run(key_input(key, egui::Modifiers::NONE), |ctx| {
        egui::CentralPanel::default().show(ctx, |ui| {
            viewer.handle_canvas_keyboard_shortcuts(ui, WORLD, ui.max_rect());
        });
    });
}

#[test]
fn shortcut_windows_toggle_and_go_to_centers_on_enter() {
    let (dir, mut viewer) = close_test_loaded_viewer("coordinate-dialog");
    let ctx = egui::Context::default();
    ctx.style_mut(|style| style.animation_time = 0.0);
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(400.0, 400.0));
    let frame = |viewer: &mut LoadedViewer, input| {
        let _ = ctx.run(input, |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                viewer.handle_canvas_keyboard_shortcuts(ui, WORLD, canvas);
            });
            viewer.show_shortcuts_overlay(ctx);
        });
    };
    let press = |key| key_input(key, egui::Modifiers::NONE);
    frame(&mut viewer, press(egui::Key::Questionmark));
    assert!(viewer.shortcuts_overlay_visible);
    frame(&mut viewer, press(egui::Key::Questionmark));
    assert!(!viewer.shortcuts_overlay_visible);
    frame(&mut viewer, press(egui::Key::Questionmark));
    frame(&mut viewer, press(egui::Key::Escape));
    assert!(!viewer.shortcuts_overlay_visible);

    viewer.coordinate_unit = CoordinateUnit::Dbu;
    frame(&mut viewer, press(egui::Key::G));
    assert!(viewer.go_to_is_open());
    frame(&mut viewer, press(egui::Key::Escape));
    assert!(!viewer.go_to_is_open());
    frame(&mut viewer, press(egui::Key::G));
    frame(&mut viewer, press(egui::Key::Enter));
    assert!(viewer.go_to_is_open());
    frame(
        &mut viewer,
        egui::RawInput {
            events: vec![egui::Event::Paste("12, 84".into())],
            ..Default::default()
        },
    );
    frame(&mut viewer, press(egui::Key::Enter));
    assert!(!viewer.go_to_is_open());
    frame(&mut viewer, Default::default());
    assert_eq!(
        screen_to_world_point(canvas.center(), WORLD, canvas, viewer.zoom, viewer.pan),
        Point32 { x: 12, y: 84 }
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn go_to_copy_and_help_shortcuts_respect_text_entry() {
    let (dir, mut viewer) = close_test_loaded_viewer("viewer-text-shortcuts");
    let ctx = egui::Context::default();
    let mut text = String::new();
    for key in [
        egui::Key::G,
        egui::Key::C,
        egui::Key::Questionmark,
        egui::Key::V,
    ] {
        let output = ctx.run(key_input(key, egui::Modifiers::NONE), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                ui.text_edit_singleline(&mut text).request_focus();
                viewer.handle_canvas_keyboard_shortcuts(ui, WORLD, ui.max_rect());
            });
        });
        assert!(!viewer.go_to_is_open());
        assert!(!viewer.shortcuts_overlay_visible);
        assert!(output.platform_output.commands.is_empty());
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn copy_coordinate_writes_clipboard_and_shows_confirmation() {
    let (dir, mut viewer) = close_test_loaded_viewer("copy-coordinate");
    viewer.coordinate_unit = CoordinateUnit::Dbu;
    let ctx = egui::Context::default();
    let mut input = key_input(egui::Key::C, egui::Modifiers::NONE);
    input
        .events
        .push(egui::Event::PointerMoved(egui::pos2(50.0, 50.0)));
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100.0, 100.0));
    let output = ctx.run(input, |ctx| {
        egui::CentralPanel::default().show(ctx, |ui| {
            viewer.handle_canvas_keyboard_shortcuts(ui, WORLD, canvas);
            viewer.navigation_toolbar(ui);
        });
    });
    assert_eq!(
        output.platform_output.commands,
        [egui::OutputCommand::CopyText("50, 50 DBU".into())]
    );
    assert!(output.shapes.iter().any(|shape| {
        matches!(&shape.shape, egui::Shape::Text(text) if text.galley.job.text == "Copied 50, 50 DBU")
    }));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn v_and_shift_v_step_and_focus_active_drc_violations() {
    let (dir, mut viewer) = close_test_loaded_viewer("step-drc");
    let report = dir.join("drc.json");
    fs::write(
        &report,
        r#"{"drc":{"number":2,"distribution":{"Spacing":{"number":2,"layers":{"MET1":{
            "number":2,"list":[{"llx":10,"lly":20,"urx":30,"ury":40},
                               {"llx":40,"lly":50,"urx":55,"ury":65}]
        }}}}}}"#,
    )
    .unwrap();
    viewer.drc_overlay = DrcOverlay::load(Some(report), None);
    let rows = &viewer.drc_overlay.as_ref().unwrap().violations;
    let targets = [(rows[0].id, rows[0].bbox), (rows[1].id, rows[1].bbox)];
    viewer.analysis_tab = AnalysisTab::Drc;
    for (modifiers, index) in [
        (egui::Modifiers::NONE, 0),
        (egui::Modifiers::NONE, 1),
        (egui::Modifiers::SHIFT, 0),
        (egui::Modifiers::SHIFT, 1),
    ] {
        let ctx = egui::Context::default();
        let _ = ctx.run(key_input(egui::Key::V, modifiers), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                viewer.handle_canvas_keyboard_shortcuts(ui, WORLD, ui.max_rect());
            });
        });
        assert_eq!(viewer.selected_drc, Some(targets[index].0));
        assert_eq!(
            viewer.pending_focus.take(),
            Some(PendingFocus {
                bbox: contextual_map_focus_bbox(targets[index].1),
                select_shape_id: None,
                transition: FocusTransition::Animated,
            })
        );
    }
    fs::remove_dir_all(dir).unwrap();
}

fn enable_gpu_state(viewer: &mut LoadedViewer) {
    viewer.gpu_canvas = Some(crate::canvas_gpu::GpuCanvasState {
        enabled: true,
        failed: false,
        target_format: wgpu::TextureFormat::Bgra8Unorm,
    });
}

#[test]
fn q_stays_in_2d_when_gpu_is_inactive() {
    let (dir, mut viewer) = close_test_loaded_viewer("q-cpu-guard");
    assert!(!viewer.is_gpu_active());
    press_canvas_key(&mut viewer, egui::Key::Q);
    assert_eq!(viewer.view_mode, ViewMode::TwoD);
    assert!(viewer.visibility_2d.is_none());

    enable_gpu_state(&mut viewer);
    viewer.gpu_canvas.as_mut().unwrap().failed = true;
    press_canvas_key(&mut viewer, egui::Key::Q);
    assert_eq!(viewer.view_mode, ViewMode::TwoD);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn switching_modes_restores_2d_layer_and_object_visibility() {
    let (dir, mut viewer) = close_test_loaded_viewer("2d-visibility-round-trip");
    enable_gpu_state(&mut viewer);
    viewer.layers = vec![layer_state(1, false), layer_state(2, true)];
    viewer
        .object_visibility
        .set_category_visible(DrawingCategory::InstanceLogic, false);
    let original_objects = viewer.object_visibility;

    press_canvas_key(&mut viewer, egui::Key::Q);
    assert_eq!(viewer.view_mode, ViewMode::ThreeD);
    assert!(viewer.layers.iter().all(|layer| layer.visible));
    assert!(viewer.object_visibility.is_all_visible());
    viewer.object_visibility.set_all_visible(false);
    viewer.layers.reverse();
    viewer.layers[0].visible = false;

    press_canvas_key(&mut viewer, egui::Key::Q);
    assert_eq!(viewer.view_mode, ViewMode::TwoD);
    assert_eq!(
        viewer
            .layers
            .iter()
            .map(|layer| (layer.layer_id, layer.visible))
            .collect::<Vec<_>>(),
        [(2, true), (1, false)]
    );
    assert_eq!(viewer.object_visibility, original_objects);
    assert!(viewer.visibility_2d.is_none());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn search_shortcuts_focus_the_query_text_edit() {
    let (dir, mut viewer) = close_test_loaded_viewer("focus-query");
    for (key, modifiers) in [
        (egui::Key::F, egui::Modifiers::CTRL),
        (egui::Key::Slash, egui::Modifiers::NONE),
    ] {
        viewer.query_input_mode = QueryInputMode::ShapeId;
        viewer.left_dock_tab = Some(LeftDockTab::Inspect);
        let mut panels = SidePanels {
            left_collapsed: true,
            ..Default::default()
        };
        let ctx = egui::Context::default();
        let _ = ctx.run(key_input(key, modifiers), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                viewer.handle_search_shortcut(ui, &mut panels);
                viewer.left_dock(ui);
            });
        });
        assert_eq!(viewer.query_input_mode, QueryInputMode::Search);
        assert!(!panels.left_collapsed);
        assert_eq!(viewer.left_dock_tab, Some(LeftDockTab::Query));
        assert!(!viewer.focus_query_input);
        viewer.search_text.clear();
        let _ = ctx.run(
            egui::RawInput {
                events: vec![egui::Event::Text("clk".to_owned())],
                ..Default::default()
            },
            |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| {
                    viewer.handle_search_shortcut(ui, &mut panels);
                    viewer.left_dock(ui);
                });
            },
        );
        assert_eq!(viewer.search_text, "clk");
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn hiding_uppercase_layer_excludes_drc_violation_from_count_and_pick() {
    let (dir, mut viewer) = close_test_loaded_viewer("drc-layer-case");
    let report = dir.join("drc.json");
    fs::write(
        &report,
        r#"{"drc":{"number":1,"distribution":{"Spacing":{"number":1,"layers":{"MET1":{
            "number":1,"list":[{"llx":10,"lly":20,"urx":30,"ury":40}]
        }}}}}}"#,
    )
    .unwrap();
    viewer.drc_overlay = DrcOverlay::load(Some(report), None);
    let violation = &viewer.drc_overlay.as_ref().unwrap().violations[0];
    assert_eq!(violation.layer, "met1");
    let id = violation.id;
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100.0, 100.0));
    let pos = drc_violation_screen_rect(violation, WORLD, canvas, viewer.zoom, viewer.pan).center();
    let mut layer = layer_state(1, true);
    layer.name = "MET1".to_owned();
    viewer.layers = vec![layer];

    assert_eq!(viewer.visible_drc_violation_count(None), 1);
    assert_eq!(
        viewer.pick_drc_violation_at(pos, WORLD, canvas, WORLD),
        Some(id)
    );
    viewer.layers[0].visible = false;
    assert_eq!(viewer.visible_drc_violation_count(None), 0);
    assert_eq!(viewer.visible_drc_violation_count(Some(WORLD)), 0);
    assert_eq!(
        viewer.pick_drc_violation_at(pos, WORLD, canvas, WORLD),
        None
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn z_focuses_selected_antenna_violation_in_both_modes() {
    let (dir, mut viewer) = close_test_loaded_viewer("zoom-selected-antenna");
    let report = dir.join("antenna.json");
    fs::write(
        &report,
        r#"{"step":"antennaCheck","antenna_check":{"violation_count":1},"violations":[
            {"type":"GateAntenna","layer":"MET1","net":"clk",
             "location":{"lx":10,"ly":20,"hx":30,"hy":40}}
        ]}"#,
    )
    .unwrap();
    viewer.antenna_overlay = AntennaOverlay::load(Some(report), None);
    let violation = &viewer.antenna_overlay.as_ref().unwrap().violations[0];
    let bbox = violation.bbox;
    viewer.selected_antenna = Some(violation.id);
    press_canvas_key(&mut viewer, egui::Key::Z);
    assert_eq!(
        viewer.pending_focus.take(),
        Some(PendingFocus {
            bbox: contextual_map_focus_bbox(bbox),
            select_shape_id: None,
            transition: FocusTransition::Animated,
        })
    );

    enable_gpu_state(&mut viewer);
    viewer.switch_to_3d_mode();
    press_canvas_key(&mut viewer, egui::Key::Z);
    let target = viewer.camera_ctrl_3d.target.target;
    assert_eq!((target.x, target.y), (20.0, 30.0));
    assert!(viewer.pending_focus.is_none());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn physical_layers_sidebar_shows_theme_and_filters_empty_rows_in_2d() {
    let (dir, mut viewer) = close_test_loaded_viewer("physical-layer-sidebar");
    let mut empty = layer_state(1, true);
    empty.name = "EMPTY_LAYER".to_owned();
    empty.shape_count = 0;
    let mut occupied = layer_state(2, true);
    occupied.name = "OCCUPIED_LAYER".to_owned();
    occupied.shape_count = 1;
    occupied.style.rgba = [51, 102, 153, 0];
    viewer.layers = vec![empty, occupied];

    assert_eq!(viewer.view_mode, ViewMode::TwoD);
    assert!(!viewer.hide_empty_layers);
    for hide_empty in [false, true] {
        viewer.hide_empty_layers = hide_empty;
        let ctx = egui::Context::default();
        let output = ctx.run(egui::RawInput::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                viewer.sidebar_physical_layers_section(ui);
            });
        });
        let has_text = |label| {
            output.shapes.iter().any(|shape| {
                matches!(&shape.shape, egui::Shape::Text(text) if text.galley.job.text == label)
            })
        };
        assert!(has_text(viewer.color_theme.label()));
        assert!(has_text("OCCUPIED_LAYER"));
        assert_eq!(has_text("EMPTY_LAYER"), !hide_empty);
        assert!(output.shapes.iter().any(|shape| {
            matches!(&shape.shape, egui::Shape::Rect(rect)
                if rect.fill == egui::Color32::from_rgb(51, 102, 153) && rect.stroke.width == 1.0)
        }));
        assert!(viewer.layers[0].visible);
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn layer_row_buttons_restore_switch_and_end_solo_on_manual_changes() {
    let (dir, mut viewer) = close_test_loaded_viewer("layer-controls");
    viewer.layers = vec![
        layer_state(1, true),
        layer_state(2, false),
        layer_state(3, true),
    ];
    let ctx = egui::Context::default();
    let draw = |viewer: &mut LoadedViewer, events| {
        ctx.run(
            egui::RawInput {
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(296.0, 800.0),
                )),
                events,
                ..Default::default()
            },
            |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| viewer.right_dock(ui));
            },
        )
    };
    for (label, index, checkbox, expected, solo) in [
        ("Only", 1, false, [false, true, false], true),
        ("Only", 2, false, [false, false, true], true),
        ("Only", 2, false, [true, false, true], false),
        ("Only", 0, false, [true, false, false], true),
        ("Restore", 0, false, [true, false, true], false),
        ("Only", 1, false, [false, true, false], true),
        ("Only", 0, true, [true, true, false], false),
    ] {
        let frame = draw(&mut viewer, vec![]);
        let mut point = frame
            .shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                egui::Shape::Text(text) if text.galley.text() == label => {
                    Some(text.visual_bounding_rect().center())
                }
                _ => None,
            })
            .nth(index)
            .expect("row control must be visible");
        if checkbox {
            point.x = 16.0;
        }
        for pressed in [true, false] {
            draw(
                &mut viewer,
                vec![
                    egui::Event::PointerMoved(point),
                    egui::Event::PointerButton {
                        pos: point,
                        button: egui::PointerButton::Primary,
                        pressed,
                        modifiers: egui::Modifiers::NONE,
                    },
                ],
            );
        }
        assert_eq!(
            viewer.layers.iter().map(|l| l.visible).collect::<Vec<_>>(),
            expected,
            "{label} {index}"
        );
        assert_eq!(viewer.layer_panel.solo.is_some(), solo);
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn visible_shape_count_and_solo_follow_mode_changes() {
    let (dir, mut viewer) = render_tests::stacked_rect_viewer();
    viewer.drawing_category_counts.wait();
    enable_gpu_state(&mut viewer);
    assert_eq!(viewer.visible_shape_count(), Some(2));
    viewer.toggle_layer_solo(1);
    assert_eq!(viewer.visible_shape_count(), Some(1));
    viewer.switch_to_3d_mode();
    assert!(viewer.layer_panel.solo.is_none());
    assert_eq!(viewer.visible_shape_count(), Some(2));
    viewer.toggle_layer_solo(2);
    viewer.switch_to_2d_mode();
    assert!(viewer.layer_panel.solo.is_some());
    assert_eq!(viewer.visible_shape_count(), Some(1));
    viewer.toggle_layer_solo(1);
    assert_eq!(viewer.visible_shape_count(), Some(2));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn workstation_panels_fit_both_desktop_sizes_and_themes() {
    use eframe::App;
    for theme in [UiTheme::Dark, UiTheme::Light] {
        for size in [egui::vec2(1280.0, 860.0), egui::vec2(1920.0, 1080.0)] {
            let (dir, mut viewer) = close_test_loaded_viewer("workstation-size");
            viewer.edit_enabled = true;
            viewer.session_dirty = true;
            viewer.layers = (1..=24).map(|id| layer_state(id, true)).collect();
            enable_gpu_state(&mut viewer);
            let mut app = ChipViewerApp::open(
                dir.join("geometry.manifest"),
                crate::EditDomain::Macro,
                false,
                None,
                None,
                false,
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                None,
                wgpu::TextureFormat::Bgra8Unorm,
                crate::RenderMode::EguiOnly,
                None,
            )
            .with_theme(theme);
            app.state = ViewerState::Loaded(viewer);
            let ctx = egui::Context::default();
            let mut frame = eframe::Frame::_new_kittest();
            for mode in [ViewMode::TwoD, ViewMode::ThreeD] {
                let ViewerState::Loaded(viewer) = &mut app.state else {
                    unreachable!()
                };
                viewer.view_mode = mode;
                let draw = |app: &mut ChipViewerApp, frame: &mut eframe::Frame| {
                    ctx.run(
                        egui::RawInput {
                            screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, size)),
                            ..Default::default()
                        },
                        |ctx| app.update(ctx, frame),
                    )
                };
                draw(&mut app, &mut frame);
                let output = draw(&mut app, &mut frame);
                let panel = |id| {
                    egui::containers::panel::PanelState::load(&ctx, egui::Id::new(id))
                        .unwrap()
                        .rect
                };
                let header = panel("chip_viewer_header");
                let left = panel("chip_viewer_left_dock");
                let right = panel("chip_viewer_right_dock");
                let status = panel("chip_viewer_status");
                assert_eq!(left.width(), 276.0);
                assert_eq!(right.width(), 296.0);
                assert_eq!(status.bottom(), size.y);
                assert!(header.height() <= 36.0);
                let rect = |label: &str| {
                    output
                        .shapes
                        .iter()
                        .find_map(|s| match &s.shape {
                            egui::Shape::Text(t) if t.galley.text() == label => {
                                Some(t.visual_bounding_rect())
                            }
                            _ => None,
                        })
                        .unwrap_or_else(|| panic!("missing {label}"))
                };
                for label in [
                    "Explorer",
                    "Fit",
                    "Bookmarks",
                    "Go to",
                    "Save",
                    "Discard",
                    "Info",
                    "Layers & Objects",
                ] {
                    assert!(
                        header.contains_rect(rect(label)),
                        "{label} outside command bar"
                    );
                }
                assert!(rect("Invert")
                    .y_range()
                    .intersects(rect("Profiles").y_range()));
                if mode == ViewMode::ThreeD {
                    let context = panel("chip_viewer_context_bar");
                    assert!(context.height() <= 38.0);
                    for label in [
                        "Iso", "Front", "Grid", "Preset", "Shading", "Lighting", "Slice",
                    ] {
                        assert!(context.contains_rect(rect(label)));
                    }
                } else {
                    assert_eq!(header.bottom(), left.top());
                }
            }
            fs::remove_dir_all(dir).unwrap();
        }
    }
}
