use super::*;

#[allow(dead_code)]
#[path = "../../../../../crates/chip-view-db/tests/support/bundle.rs"]
mod fixture;

fn viewer(snapshot: &Path, paths: analysis_loader::AnalysisPaths) -> LoadedViewer {
    LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        ChipViewDb::open_eccdb(snapshot).unwrap(),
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

#[test]
fn corrupt_embedded_drc_reaches_the_overlay_load_error() {
    let snapshot = fixture::analysis_bundle(Some(2), 120);
    let kind = eccdb_format::BinaryV3ChunkType::PackDrcPod;
    let corrupt = fixture::corrupt_chunks(&snapshot, &[kind]);
    let mut viewer = viewer(corrupt.path(), Default::default());
    complete_analysis(&mut viewer);

    let overlay = viewer.drc_overlay.as_ref().unwrap();
    let error = overlay.load_error.as_deref().unwrap();
    let expected = format!("chunk {:#x} CRC mismatch", kind as u32);
    assert!(error.contains(&expected), "{error}");
    assert!(overlay.violations.is_empty());
}

#[test]
fn binary_v3_hidden_metal_layer_filters_rendering_and_picking() {
    let snapshot = fixture::analysis_bundle(Some(2), 120);
    let stats = fixture::TestFile::new(b"Type,MET1,total\nspacing,1,1\n");
    let mut viewer = viewer(
        snapshot.path(),
        analysis_loader::AnalysisPaths {
            drc_stats: Some(stats.path().to_path_buf()),
            ..Default::default()
        },
    );
    complete_analysis(&mut viewer);
    let overlay = viewer.drc_overlay.as_ref().unwrap();
    let violation = &overlay.violations[0];
    assert_eq!(violation.layer, "met1");
    assert_eq!(
        overlay.type_states[0].layer_counts,
        BTreeMap::from([("met1".into(), 1)])
    );
    let world = viewer.grid_bounds.unwrap();
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(500.0, 500.0));
    let position =
        drc_violation_screen_rect(violation, world, canvas, viewer.zoom, viewer.pan).center();
    let layer_index = viewer
        .layers
        .iter()
        .position(|layer| layer.name == "MET1")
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
fn replace_db_reloads_embedded_drc_and_rebinds_clock_tree() {
    let old = fixture::analysis_bundle(Some(2), 120);
    let new = fixture::analysis_bundle(Some(1), 360);
    let mut viewer = viewer(old.path(), Default::default());
    complete_analysis(&mut viewer);
    assert_eq!(
        viewer.drc_overlay.as_ref().unwrap().violations[0].drc_type,
        "spacing"
    );
    let clock_db = viewer.clock_tree.as_ref().unwrap().snapshot_db();
    assert_eq!(clock_db.clock_tree().unwrap().unwrap().nodes[0].x, 120);
    viewer.selected_drc = Some(0);

    viewer.replace_db(ChipViewDb::open_eccdb(new.path()).unwrap().into());
    assert!(viewer.drc_overlay.is_none());
    assert!(viewer.selected_drc.is_none());
    complete_analysis(&mut viewer);
    assert_eq!(
        viewer.drc_overlay.as_ref().unwrap().violations[0].drc_type,
        "top"
    );
    let clock_db = viewer.clock_tree.as_ref().unwrap().snapshot_db();
    assert_eq!(clock_db.clock_tree().unwrap().unwrap().nodes[0].x, 360);
    assert!(std::ptr::eq(clock_db, viewer.db.as_ref()));
}

#[test]
fn explicit_drc_data_overrides_binary_v3_even_with_an_empty_pack() {
    let sidecar = fixture::TestFile::new(
        br#"{"drc":{"distribution":{"sidecar":{"layers":{"MET2":{"list":[{"llx":1,"lly":2,"urx":3,"ury":4}]}}}}}}"#,
    );
    for drc_type in [Some(2), None] {
        let snapshot = fixture::analysis_bundle(drc_type, 120);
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
            drc_type.map(|_| "spacing"),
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
