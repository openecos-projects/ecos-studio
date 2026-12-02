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
        .set_category_visible(DrawingCategory::InstanceStdCell, false);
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
        viewer.sidebar_info_panel = Some(SidebarInfoPanel::Selection);
        let ctx = egui::Context::default();
        let _ = ctx.run(key_input(key, modifiers), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                viewer.sidebar_interaction_section(ui, 150.0);
            });
        });
        assert_eq!(viewer.query_input_mode, QueryInputMode::Search);
        assert!(viewer.sidebar_info_panel.is_none());
        assert!(!viewer.focus_query_input);
        viewer.search_text.clear();
        let _ = ctx.run(
            egui::RawInput {
                events: vec![egui::Event::Text("clk".to_owned())],
                ..Default::default()
            },
            |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| {
                    viewer.sidebar_interaction_section(ui, 150.0);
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
                viewer.sidebar_physical_layers_section(ui, 180.0);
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
