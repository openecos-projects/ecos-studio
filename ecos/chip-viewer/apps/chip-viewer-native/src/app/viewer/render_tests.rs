use super::*;
use crate::app::tests::{close_test_loaded_viewer, layer_state};

const WORLD: Rect32 = Rect32 {
    lx: 0,
    ly: 0,
    hx: 100,
    hy: 100,
};

pub(super) fn stacked_rect_viewer() -> (PathBuf, LoadedViewer) {
    use crate::app::tests::{temp_snapshot_dir, write_empty_geometry_file, write_empty_snapshot};
    use chipgeom_format::{
        GeometryFileKind, GeometryMetaRecord, GeometrySidMapRecord, GeometryViewTileRecord,
    };

    let dir = temp_snapshot_dir("stacked-rect-viewer");
    write_empty_snapshot(&dir, false);
    let manifest = dir.join("geometry.manifest");
    let text = fs::read_to_string(&manifest)
        .unwrap()
        .replace("shape_count=0", "shape_count=2");
    fs::write(&manifest, format!("{text}dbu_per_micron=2000\n")).unwrap();
    let shapes = [1, 2].map(|id| ShapeRecord {
        id,
        layer_id: id as LayerId,
        kind: ShapeKind::Rect as u8,
        state: ShapeState::Alive as u8,
        bbox: WORLD,
        ..ShapeRecord::default()
    });
    let sidmap = [1, 2].map(|shape_id| GeometrySidMapRecord {
        shape_id,
        ..Default::default()
    });
    let meta = GeometryMetaRecord {
        shape_count: 2,
        next_shape_id: 3,
        ..Default::default()
    };
    let tiles = [1, 2].map(|layer_id| GeometryViewTileRecord {
        layer_id,
        shape_count: 1,
        bbox: WORLD,
        ..Default::default()
    });
    for (name, kind, size, bytes) in [
        (
            "shapes",
            GeometryFileKind::Shapes,
            std::mem::size_of::<ShapeRecord>(),
            bytemuck::cast_slice(&shapes),
        ),
        (
            "sidmap",
            GeometryFileKind::SidMap,
            std::mem::size_of::<GeometrySidMapRecord>(),
            bytemuck::cast_slice(&sidmap),
        ),
        (
            "meta",
            GeometryFileKind::Meta,
            std::mem::size_of::<GeometryMetaRecord>(),
            bytemuck::bytes_of(&meta),
        ),
        (
            "view",
            GeometryFileKind::View,
            std::mem::size_of::<GeometryViewTileRecord>(),
            bytemuck::cast_slice(&tiles),
        ),
    ] {
        write_empty_geometry_file(
            &dir.join(format!("geometry.{name}.bin")),
            kind,
            size as u32,
            bytes,
        );
    }
    let db = ChipViewDb::open(manifest).unwrap();
    let mut viewer = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        db,
        false,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    viewer.layers = vec![layer_state(1, true), layer_state(2, true)];
    viewer.layer_stack.bands = vec![
        chip_display::LayerStackBand {
            layer_id: 1,
            z0: 0.0,
            z1: 40.0,
        },
        chip_display::LayerStackBand {
            layer_id: 2,
            z0: 60.0,
            z1: 100.0,
        },
    ];
    (dir, viewer)
}

#[test]
fn pick_shape_at_3d_uses_the_clipped_box_on_all_axes() {
    use crate::camera3d::Vec3;
    let (dir, mut viewer) = stacked_rect_viewer();
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(200.0, 200.0));
    viewer.camera_ctrl_3d.target.target = Vec3::new(50.0, 50.0, 30.0);
    viewer.camera_ctrl_3d.target.distance = 250.0;
    viewer.camera_ctrl_3d.target.z_scale = 2.0;
    viewer.camera_ctrl_3d.set_top();
    viewer.camera_ctrl_3d.snap_to_target();

    assert_eq!(
        viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[1, 2]),
        Some(2)
    );
    viewer.slice_3d.z.set_max(0.7);
    assert_eq!(
        viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[1, 2]),
        Some(2)
    );
    viewer.slice_3d.z.set_max(0.5);
    assert_eq!(
        viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[1, 2]),
        Some(1)
    );
    assert_eq!(
        viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[2]),
        None
    );
    viewer.slice_3d.z.set_max(0.9);
    viewer.slice_3d.z.set_min(0.5);
    assert_eq!(
        viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[1]),
        None
    );
    assert_eq!(
        viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[1, 2]),
        Some(2)
    );
    for axis in [0, 1] {
        let range = if axis == 0 {
            &mut viewer.slice_3d.x
        } else {
            &mut viewer.slice_3d.y
        };
        range.set_max(0.4);
        assert_eq!(
            viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[1, 2]),
            None
        );
        let range = if axis == 0 {
            &mut viewer.slice_3d.x
        } else {
            &mut viewer.slice_3d.y
        };
        range.set_max(1.0);
        range.set_min(0.6);
        assert_eq!(
            viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[1, 2]),
            None
        );
        let range = if axis == 0 {
            &mut viewer.slice_3d.x
        } else {
            &mut viewer.slice_3d.y
        };
        range.set_min(0.4);
        range.set_max(0.6);
        assert_eq!(
            viewer.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[1, 2]),
            Some(2)
        );
        if axis == 0 {
            viewer.slice_3d.x = Default::default();
        } else {
            viewer.slice_3d.y = Default::default();
        }
    }
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn world_heatmap_renders_with_a_macro_drag_and_a_different_analysis_tab() {
    let (dir, mut viewer) = stacked_rect_viewer();
    let staging_path = dir.join("macro-staging.json");
    fs::write(&staging_path, r#"{"schema":1,"macros":[]}"#).unwrap();
    viewer.macro_staging = MacroStagingState::load(&staging_path, &viewer.db);
    assert!(viewer.macro_staging.is_some());
    let values = dir.join("values.csv");
    let layout = dir.join("layout.csv");
    fs::write(&values, "0,1\n").unwrap();
    fs::write(
        &layout,
        "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,50,100\n0,1,50,0,100,100\n",
    )
    .unwrap();
    viewer.active_heatmap = Some(ActiveHeatmap::new(
        "Density".into(),
        HeatmapData::load(&values, &layout).unwrap(),
    ));
    viewer.analysis_tab = AnalysisTab::Drc;
    viewer.edit_enabled = true;
    viewer.macro_interaction = Some(MacroCanvasInteraction::GroupDrag(MacroGroupDrag::new(
        vec![],
    )));
    let ctx = egui::Context::default();
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(200.0, 200.0));
    let draw = |viewer: &LoadedViewer| {
        ctx.run(egui::RawInput::default(), |ctx| {
            let painter = ctx
                .layer_painter(egui::LayerId::background())
                .with_clip_rect(canvas);
            viewer.paint_heatmap_overlay(&painter, canvas, WORLD);
        })
        .shapes
        .iter()
        .any(|shape| matches!(shape.shape, egui::Shape::Mesh(_)))
    };
    assert!(draw(&viewer));
    viewer.edit_enabled = false;
    assert!(!draw(&viewer));
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn exact_gpu_worker_builds_hidden_masked_layers() {
    let (dir, mut viewer) = stacked_rect_viewer();
    viewer.layers[1].visible = false;
    let visibility = gpu_layers::GpuLayerVisibility::new(&viewer.layers);
    let key = visibility.buffer_key(0, 0, 0, 0);
    viewer
        .gpu_tile_worker
        .set_view_state(0, visibility.overflow_hash);
    viewer.gpu_tile_worker.set_active_tiles([key].into());
    viewer
        .gpu_tile_worker
        .request(
            key,
            WORLD,
            &viewer.layers,
            &LayerRenderIndex::new(&viewer.layers),
        )
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    let data = loop {
        if let Some((ready_key, data)) = viewer.gpu_tile_worker.poll().pop() {
            assert_eq!(ready_key, key);
            break data;
        }
        assert!(Instant::now() < deadline, "exact tile did not arrive");
        thread::sleep(Duration::from_millis(1));
    };

    assert_eq!(
        data.instances
            .iter()
            .map(|instance| instance.pattern_bits >> 24)
            .collect::<Vec<_>>(),
        [0, 1]
    );
    let mut uniform = crate::canvas_gpu::CanvasUniform {
        layer_visibility_mask: visibility.mask,
        visibility_mask: u32::MAX,
        show_context: 1,
        ..bytemuck::Zeroable::zeroed()
    };
    assert_eq!(data.visible_count(&uniform), 1);
    viewer.layers[1].visible = true;
    let visibility = gpu_layers::GpuLayerVisibility::new(&viewer.layers);
    assert_eq!(visibility.buffer_key(0, 0, 0, 0), key);
    uniform.layer_visibility_mask = visibility.mask;
    assert_eq!(data.visible_count(&uniform), 2);
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn coordinates_default_to_microns_with_a_manifest_scale_and_dbu_without_it() {
    let (bare_dir, bare_viewer) = close_test_loaded_viewer("coordinate-default-no-scale");
    let (scaled_dir, scaled_viewer) = stacked_rect_viewer();
    assert_eq!(bare_viewer.coordinate_unit, CoordinateUnit::Dbu);
    assert_eq!(scaled_viewer.coordinate_unit, CoordinateUnit::Micron);
    assert_eq!(scaled_viewer.coordinate_unit.label(), "µm");
    assert_eq!(
        effective_coordinate_unit(CoordinateUnit::Micron, Some(0)),
        CoordinateUnit::Dbu
    );
    drop((bare_viewer, scaled_viewer));
    fs::remove_dir_all(bare_dir).unwrap();
    fs::remove_dir_all(scaled_dir).unwrap();
}

#[test]
fn canvas_debug_hud_controls_raw_draw_and_nearest_text() {
    let (dir, mut viewer) = stacked_rect_viewer();
    let ctx = egui::Context::default();
    let screen = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(500.0, 400.0));
    assert!(!viewer.show_debug_hud);
    for enabled in [false, true] {
        viewer.show_debug_hud = enabled;
        let output = ctx.run(
            egui::RawInput {
                screen_rect: Some(screen),
                events: vec![egui::Event::PointerMoved(screen.center())],
                ..Default::default()
            },
            |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| viewer.canvas(ui));
            },
        );
        let contains = |text| {
            output.shapes.iter().any(|shape| {
                matches!(
                    &shape.shape,
                    egui::Shape::Text(shape) if shape.galley.text().contains(text)
                )
            })
        };
        assert!(viewer.cursor_readout.contains("cursor:"));
        assert_eq!(contains("drawn:"), enabled);
        assert_eq!(viewer.cursor_readout.contains("nearest: shape"), enabled);
    }
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn direction_cube_click_selects_bot_without_canvas_picking() {
    let (dir, mut viewer) = stacked_rect_viewer();
    viewer.gpu_canvas = Some(crate::canvas_gpu::GpuCanvasState {
        enabled: true,
        failed: false,
        target_format: wgpu::TextureFormat::Bgra8Unorm,
    });
    viewer.switch_to_3d_mode();
    viewer.view3d_fitted = true;
    viewer.camera_ctrl_3d.target.pitch = -1.0;
    viewer.camera_ctrl_3d.snap_to_target();
    viewer.selected = Some(2);

    let ctx = egui::Context::default();
    let screen = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(500.0, 400.0));
    let mut click_pos = None;
    for press in [None, Some(true), Some(false)] {
        let events = if let Some(pressed) = press {
            let pos = click_pos.unwrap();
            vec![
                egui::Event::PointerMoved(pos),
                egui::Event::PointerButton {
                    pos,
                    pressed,
                    button: egui::PointerButton::Primary,
                    modifiers: egui::Modifiers::NONE,
                },
            ]
        } else {
            Vec::new()
        };
        let output = ctx.run(
            egui::RawInput {
                screen_rect: Some(screen),
                events,
                ..Default::default()
            },
            |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| viewer.canvas(ui));
            },
        );
        if click_pos.is_none() {
            click_pos = output.shapes.iter().find_map(|shape| match &shape.shape {
                egui::Shape::Text(text) if text.galley.text() == "BOT" => {
                    Some(text.pos + text.galley.rect.center().to_vec2())
                }
                _ => None,
            });
        }
    }

    assert_eq!(viewer.selected, Some(2));
    assert_eq!(
        viewer.camera_ctrl_3d.target.pitch,
        -crate::camera3d::OrbitCamera::MAX_PITCH
    );
    let camera = viewer.camera_ctrl_3d.target;
    assert!(camera.eye().z < camera.target.z - camera.distance * 0.99);
    viewer.camera_ctrl_3d.orbit(10.0, -5.0, 1.0);
    assert!(viewer.camera_ctrl_3d.target.pitch < 0.0);
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn gpu_overview_reuses_masked_layers_and_refreshes_palette_changes() {
    let (dir, mut viewer) = stacked_rect_viewer();
    let ctx = egui::Context::default();
    let paint_overview = |viewer: &mut LoadedViewer, expected_count| {
        let visibility = gpu_layers::GpuLayerVisibility::new(&viewer.layers);
        let _ = ctx.run(egui::RawInput::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                assert_eq!(
                    viewer.paint_gpu_2d_overview(ui, ui.max_rect(), WORLD, 0, &visibility),
                    expected_count
                );
            });
        });
        Arc::clone(viewer.gpu_tile_instances.values().next().unwrap())
    };
    let before = paint_overview(&mut viewer, 2);
    viewer.layers[1].visible = false;
    let after_toggle = paint_overview(&mut viewer, 1);
    assert!(Arc::ptr_eq(&before, &after_toggle));
    assert_eq!(after_toggle.instances[1].pattern_bits >> 24, 1);

    // Theme changes advance the geometry epoch in the physical layer panel.
    viewer.layers[0].style.rgba = [255, 0, 0, 255];
    viewer.layers[0].style.fill_alpha = 40;
    viewer.geometry_epoch += 1;
    let after_theme = paint_overview(&mut viewer, 1);
    assert_eq!(viewer.gpu_tile_instances.len(), 1);
    assert!(!Arc::ptr_eq(&before, &after_theme));
    assert_ne!(
        before.instances[0].fill_rgba,
        after_theme.instances[0].fill_rgba
    );

    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}
