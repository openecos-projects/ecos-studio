use super::*;

#[allow(dead_code)]
#[path = "../../../../../crates/eccdb-reader/tests/support/viewer_bundle.rs"]
mod fixture;

const SPACING_ARCHIVE: &[u8] = include_bytes!("../../../tests/fixtures/analysis/spacing.edb");
const TOP_ARCHIVE: &[u8] = include_bytes!("../../../tests/fixtures/analysis/top.edb");
const EMPTY_DRC_ARCHIVE: &[u8] = include_bytes!("../../../tests/fixtures/analysis/empty.edb");

#[test]
fn native_v3_resolves_and_watches_adjacent_display_with_nonstandard_suffix() {
    let directory = super::super::tests::temp_snapshot_dir("v3-display-report-publish");
    let path = directory.join("layout.v3");
    fs::write(&path, SPACING_ARCHIVE).unwrap();
    let source = manifest_source::resolve_saved(&path, None).unwrap();
    let manifest = path.with_file_name(chipgeom_reader::DISPLAY_MANIFEST);
    let before = snapshot_file_signature(source.paths());
    assert_eq!(before.files.get(&manifest), Some(&None));
    fs::write(&manifest, "dbu_per_micron=1000\n").unwrap();
    let after = snapshot_file_signature(source.paths());
    assert!(snapshot_file_signature_changed(&before, &after));
    assert!(
        crate::geometry_maps::assets_with_authority(&path, Some(&path))
            .unwrap()
            .is_empty()
    );
    fs::remove_dir_all(directory).unwrap();
}

fn viewer(snapshot: &Path, paths: analysis_loader::AnalysisPaths) -> LoadedViewer {
    let source = manifest_source::resolve_saved(snapshot, None).unwrap();
    let prepared = PreparedViewer::from_native(source, None).unwrap();
    viewer_from_prepared(prepared, paths)
}

fn complete_analysis(viewer: &mut LoadedViewer) {
    let deadline = Instant::now() + Duration::from_secs(5);
    let ctx = egui::Context::default();
    while viewer.analysis_loader.is_some() {
        viewer.poll_analysis(&ctx);
        assert!(Instant::now() < deadline, "analysis loader timed out");
        thread::yield_now();
    }
    assert!(viewer.analysis_load_error.is_none());
}

fn clock_input_x(viewer: &mut LoadedViewer) -> i32 {
    let panel = viewer.clock_tree.as_mut().expect("embedded clock tree");
    let ctx = egui::Context::default();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(node) = panel.loaded_node(&ctx, "CLK") {
            assert!(node.position_valid);
            return node.x_dbu;
        }
        assert!(Instant::now() < deadline, "clock input node did not load");
        thread::yield_now();
    }
}

fn native_report_viewer(paths: analysis_loader::AnalysisPaths) -> LoadedViewer {
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let prepared = PreparedViewer::from_native(
        NativeCanvasSource::LefDef {
            def: fixtures.join("placed_pin.def"),
            lefs: vec![fixtures.join("placed_pin.lef")],
        },
        None,
    )
    .unwrap();
    viewer_from_prepared(prepared, paths)
}

fn viewer_from_prepared(
    prepared: PreparedViewer,
    paths: analysis_loader::AnalysisPaths,
) -> LoadedViewer {
    LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        false,
        false,
        None,
        None,
        None,
        paths,
        wgpu::TextureFormat::Bgra8UnormSrgb,
        crate::RenderMode::EguiOnly,
    )
}

fn move_native_report_instance(viewer: &LoadedViewer) {
    let session = viewer.native_canvas.as_ref().unwrap().session();
    let instance = session.placement_instance("U_N").unwrap().unwrap();
    session
        .apply_placements(
            session.revision(),
            &[chip_view_backend::PlacementChange {
                name: instance.name,
                orientation: instance.orientation,
                status: instance.status,
                bounds: chip_view_backend::QueryRect {
                    ll_x: 1000,
                    ll_y: 3000,
                    ur_x: 3000,
                    ur_y: 4000,
                },
                status_only: false,
            }],
        )
        .unwrap();
}

#[test]
fn native_analysis_rejects_locations_loaded_before_a_layout_edit() {
    let drc = fixture::TestFile::new(
        br#"{"drc":{"distribution":{"Spacing":{"number":1,"layers":{"M1":{"number":1,"list":[{"llx":10,"lly":20,"urx":30,"ury":40}]}}}}}}"#,
    );
    let mut viewer = native_report_viewer(analysis_loader::AnalysisPaths {
        drc_data: Some(drc.path().to_path_buf()),
        ..Default::default()
    });
    assert!(viewer.analysis_loader.is_some());
    move_native_report_instance(&viewer);

    let ctx = egui::Context::default();
    let deadline = Instant::now() + Duration::from_secs(5);
    while viewer.analysis_loader.is_some() {
        viewer.poll_analysis(&ctx);
        assert!(Instant::now() < deadline, "analysis loader timed out");
        thread::yield_now();
    }
    let world = viewer.native_canvas.as_ref().unwrap().bounds();
    assert_eq!(viewer.visible_drc_violations(world).count(), 0);
    assert!(viewer.analysis_load_error.is_some());
    assert!(viewer.selected_drc.is_none());
}

#[test]
fn native_layout_edit_invalidates_loaded_report_locations_and_selections() {
    let drc = fixture::TestFile::new(
        br#"{"drc":{"distribution":{"Spacing":{"number":1,"layers":{"M1":{"number":1,"list":[{"llx":10,"lly":20,"urx":30,"ury":40}]}}}}}}"#,
    );
    let antenna = fixture::TestFile::new(
        br#"{"violations":[{"type":"Gate","layer":"M1","llx":10,"lly":20,"urx":30,"ury":40,"net":"old"}]}"#,
    );
    let lvs = fixture::TestFile::new(
        br#"{"violations":[{"type":"RoutingOpen","net":"old","shapes":[{"rect":[10,20,30,40]}]}]}"#,
    );
    let mut viewer = native_report_viewer(analysis_loader::AnalysisPaths {
        drc_data: Some(drc.path().to_path_buf()),
        antenna_data: Some(antenna.path().to_path_buf()),
        lvs_data: Some(lvs.path().to_path_buf()),
        ..Default::default()
    });
    complete_analysis(&mut viewer);
    assert_eq!(viewer.drc_overlay.as_ref().unwrap().total_count(), 1);
    assert_eq!(viewer.antenna_overlay.as_ref().unwrap().total_count(), 1);
    assert!(viewer.lvs_analysis.as_ref().unwrap().all_bbox().is_some());
    viewer.selected_drc = Some(0);
    viewer.selected_antenna = Some(0);
    viewer.selected_lvs_group = Some(0);

    viewer.refresh_native_placement();
    assert!(viewer.analysis_load_error.is_none());
    assert_eq!(viewer.drc_overlay.as_ref().unwrap().total_count(), 1);

    move_native_report_instance(&viewer);
    viewer.refresh_native_placement();
    let drc_overlay = viewer.drc_overlay.as_ref().unwrap();
    assert_eq!(drc_overlay.total_count(), 1);
    assert!(drc_overlay.violations.is_empty());
    let antenna_overlay = viewer.antenna_overlay.as_ref().unwrap();
    assert_eq!(antenna_overlay.total_count(), 1);
    assert!(antenna_overlay.violations.is_empty());
    let lvs_analysis = viewer.lvs_analysis.as_ref().unwrap();
    let viewport = viewer.native_canvas.as_ref().unwrap().bounds();
    assert!(lvs_analysis.all_bbox().is_none());
    assert!(lvs_analysis.shape_rects(viewport, Some(0)).is_empty());
    assert_eq!(
        (
            viewer.selected_drc,
            viewer.selected_antenna,
            viewer.selected_lvs_group
        ),
        (None, None, None)
    );
    assert!(viewer.analysis_load_error.is_some());
    assert_eq!(viewer.analysis_paths.drc_data.as_deref(), Some(drc.path()));
    assert_eq!(
        viewer.analysis_paths.antenna_data.as_deref(),
        Some(antenna.path())
    );
    assert_eq!(viewer.analysis_paths.lvs_data.as_deref(), Some(lvs.path()));
}

#[test]
fn native_hidden_metal_layer_filters_drc_rendering_and_picking() {
    let drc = fixture::TestFile::new(
        br#"{"drc":{"distribution":{"spacing":{"number":1,"layers":{"m1":{"number":1,"list":[{"llx":1000,"lly":1000,"urx":3000,"ury":3000}]}}}}}}"#,
    );
    let stats = fixture::TestFile::new(b"Type,M1,total\nspacing,1,1\n");
    let mut viewer = native_report_viewer(analysis_loader::AnalysisPaths {
        drc_data: Some(drc.path().to_path_buf()),
        drc_stats: Some(stats.path().to_path_buf()),
        ..Default::default()
    });
    complete_analysis(&mut viewer);
    let overlay = viewer.drc_overlay.as_ref().unwrap();
    let violation = &overlay.violations[0];
    assert_eq!(violation.layer, "m1");
    assert_eq!(
        overlay.type_states[0].layer_counts,
        BTreeMap::from([("m1".into(), 1)])
    );
    let world = viewer.grid_bounds.unwrap();
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(500.0, 500.0));
    let position =
        drc_violation_screen_rect(violation, world, canvas, viewer.zoom, viewer.pan).center();
    let layer_index = viewer
        .layers
        .iter()
        .position(|layer| layer.name == "M1")
        .unwrap();
    assert_eq!(viewer.visible_drc_violations(world).count(), 1);
    assert_eq!(
        viewer.pick_drc_violation_at(position, world, canvas, world),
        Some(0)
    );

    viewer.layers[layer_index].visible = false;
    assert_eq!(viewer.visible_drc_violations(world).count(), 0);
    assert_eq!(
        viewer.pick_drc_violation_at(position, world, canvas, world),
        None
    );
}

#[test]
fn native_v3_reload_rebinds_embedded_drc_and_clock_tree() {
    let old = fixture::TestFile::new(SPACING_ARCHIVE);
    let new = fixture::TestFile::new(TOP_ARCHIVE);
    let mut viewer = viewer(old.path(), Default::default());
    complete_analysis(&mut viewer);
    assert_eq!(
        viewer.drc_overlay.as_ref().unwrap().violations[0].drc_type,
        "spacing"
    );
    assert_eq!(clock_input_x(&mut viewer), 120);
    viewer.selected_drc = Some(0);

    viewer
        .reload_snapshot_from(
            new.path(),
            ReloadCompletion::notify("reloaded", "reload failed"),
        )
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while viewer.pending_reload.is_some() {
        viewer.poll_reload();
        assert!(Instant::now() < deadline, "snapshot reload timed out");
        thread::yield_now();
    }
    assert_eq!(viewer.last_edit_result.as_deref(), Some("reloaded"));
    assert_eq!(viewer.source_path, new.path());
    assert!(viewer.drc_overlay.is_none());
    assert!(viewer.selected_drc.is_none());
    complete_analysis(&mut viewer);
    assert_eq!(
        viewer.drc_overlay.as_ref().unwrap().violations[0].drc_type,
        "top"
    );
    assert_eq!(clock_input_x(&mut viewer), 360);
}

#[test]
fn native_snapshot_reload_clears_report_row_selection_before_attaching_new_rows() {
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let prepared = PreparedViewer::from_native(
        NativeCanvasSource::LefDef {
            def: fixtures.join("placed_pin.def"),
            lefs: vec![fixtures.join("placed_pin.lef")],
        },
        None,
    )
    .unwrap();
    let antenna = fixture::TestFile::new(
        br#"{"violations":[{"type":"Gate","layer":"M1","llx":10,"lly":20,"urx":30,"ury":40,"net":"old"}]}"#,
    );
    let lvs = fixture::TestFile::new(
        br#"{"violations":[{"type":"RoutingOpen","net":"old","shapes":[{"rect":[10,20,30,40]}]}]}"#,
    );
    let mut viewer = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        false,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths {
            antenna_data: Some(antenna.path().to_path_buf()),
            lvs_data: Some(lvs.path().to_path_buf()),
            ..Default::default()
        },
        wgpu::TextureFormat::Bgra8UnormSrgb,
        crate::RenderMode::EguiOnly,
    );
    complete_analysis(&mut viewer);
    assert_eq!(
        viewer.antenna_overlay.as_ref().unwrap().violations[0].nets,
        ["old"]
    );
    assert!(viewer.lvs_analysis.as_ref().unwrap().all_bbox().is_some());
    viewer.selected_antenna = Some(0);
    viewer.selected_lvs_group = Some(0);

    fs::write(
        antenna.path(),
        br#"{"violations":[{"type":"Gate","layer":"M1","llx":100,"lly":200,"urx":300,"ury":400,"net":"replacement"}]}"#,
    )
    .unwrap();
    fs::write(
        lvs.path(),
        br#"{"violations":[{"type":"RoutingOpen","net":"replacement","shapes":[{"rect":[100,200,300,400]}]}]}"#,
    )
    .unwrap();
    viewer
        .reload_snapshot(ReloadCompletion::notify("reloaded", "reload failed"))
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while viewer.pending_reload.is_some() {
        viewer.poll_reload();
        assert!(Instant::now() < deadline, "snapshot reload timed out");
        thread::yield_now();
    }
    assert_eq!(viewer.last_edit_result.as_deref(), Some("reloaded"));
    complete_analysis(&mut viewer);
    assert_eq!(
        viewer.antenna_overlay.as_ref().unwrap().violations[0].nets,
        ["replacement"]
    );
    assert_eq!(
        viewer.lvs_analysis.as_ref().unwrap().all_bbox(),
        Some(Rect32 {
            lx: 100,
            ly: 200,
            hx: 300,
            hy: 400
        })
    );
    assert_eq!(
        (viewer.selected_antenna, viewer.selected_lvs_group),
        (None, None)
    );
}

#[test]
fn explicit_drc_data_overrides_binary_v3_even_with_an_empty_pack() {
    let sidecar = fixture::TestFile::new(
        br#"{"drc":{"distribution":{"sidecar":{"layers":{"MET2":{"list":[{"llx":1,"lly":2,"urx":3,"ury":4}]}}}}}}"#,
    );
    for (archive, drc_type) in [
        (SPACING_ARCHIVE, Some("spacing")),
        (EMPTY_DRC_ARCHIVE, None),
    ] {
        let snapshot = fixture::TestFile::new(archive);
        let mut embedded = viewer(snapshot.path(), Default::default());
        complete_analysis(&mut embedded);
        assert_eq!(
            embedded
                .drc_overlay
                .as_ref()
                .unwrap()
                .violations
                .first()
                .map(|v| v.drc_type.as_str()),
            drc_type,
        );

        let mut explicit = viewer(
            snapshot.path(),
            analysis_loader::AnalysisPaths {
                drc_data: Some(sidecar.path().to_path_buf()),
                ..Default::default()
            },
        );
        complete_analysis(&mut explicit);
        let violations = &explicit.drc_overlay.as_ref().unwrap().violations;
        assert_eq!(violations.len(), 1);
        assert_eq!(violations[0].drc_type, "sidecar");
    }
}
