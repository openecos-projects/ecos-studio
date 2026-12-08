use super::*;

fn wait_for(mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(3);
    while !condition() {
        assert!(Instant::now() < deadline, "comparison worker timed out");
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn baseline_errors_preserve_the_active_snapshot_and_viewport_cache_reuses_results() {
    let ctx = egui::Context::default();
    let (directory, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    let primary = Arc::clone(&viewer.db);
    let manifest = primary.snapshot().manifest().path.clone();
    let diff = &mut viewer.layout_diff;
    assert!(diff.set_manifest(Some(manifest), &ctx).is_ok());
    wait_for(|| diff.poll_load(&primary) == Some(Ok(())));
    assert!(diff.active());

    let viewport = viewer.stats.bbox.unwrap();
    wait_for(|| {
        diff.update_cache(&primary, &viewer.layers, viewport, 1, &ctx)
            .is_some()
    });
    let result = diff
        .update_cache(&primary, &viewer.layers, viewport, 1, &ctx)
        .unwrap();
    assert_eq!(
        (
            result.totals.added,
            result.totals.removed,
            result.totals.unchanged
        ),
        (0, 0, 2)
    );
    assert!(diff.worker.is_none());
    assert!(diff
        .update_cache(&primary, &viewer.layers, viewport, 2, &ctx)
        .is_none());
    assert!(diff.debounce.is_some());
    wait_for(|| {
        diff.update_cache(&primary, &viewer.layers, viewport, 2, &ctx)
            .is_some()
    });

    assert!(diff
        .set_manifest(Some(directory.join("missing.manifest")), &ctx)
        .is_ok());
    wait_for(|| {
        diff.poll_load(&primary);
        !diff.is_loading()
    });
    assert!(diff
        .error
        .as_ref()
        .is_some_and(|error| error.contains("missing.manifest")));
    assert!(diff.active());
    assert!(Arc::ptr_eq(&primary, &viewer.db));
    assert!(diff.set_manifest(None, &ctx).is_ok());
    assert!(!diff.active());
    assert!(diff.cache.is_none());
    drop((primary, viewer));
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn sidebar_filters_invalidate_counts_and_jumps_but_camera_motion_keeps_jumps() {
    let ctx = egui::Context::default();
    let (directory, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    let db = &viewer.db;
    let diff = &mut viewer.layout_diff;
    assert!(diff
        .set_manifest(Some(db.snapshot().manifest().path.clone()), &ctx)
        .is_ok());
    wait_for(|| diff.poll_load(db) == Some(Ok(())));
    let viewport = viewer.stats.bbox.unwrap();
    let moved = Rect32 {
        lx: 8,
        hx: 108,
        ..viewport
    };
    let filter = diff.sync_filters(&viewer.layers, db, 1);
    diff.cache = Some((
        QueryKey {
            viewport,
            filter: filter.clone(),
        },
        DiffResult {
            totals: geometry::Counts {
                added: 1,
                removed: 1,
                unchanged: 0,
            },
            shapes: [(Change::Added, viewport), (Change::Removed, moved)]
                .map(|(change, bbox)| geometry::DiffShape {
                    change,
                    bbox,
                    geometry: ShapeGeometry::Rect(bbox),
                })
                .to_vec(),
            ..Default::default()
        },
    ));
    assert_eq!(diff.sidebar_result(&filter).unwrap().totals.added, 1);
    assert_eq!(diff.advance_jump(true, &filter), Some(viewport));

    viewer.pan = egui::vec2(8.0, 0.0);
    viewer.zoom = 2.0;
    assert!(diff
        .update_cache(db, &viewer.layers, moved, 1, &ctx)
        .is_some());
    let camera_filter = diff.sync_filters(&viewer.layers, db, 1);
    assert_eq!(diff.advance_jump(false, &camera_filter), Some(moved));

    viewer.layers[0].visible = false;
    let hidden = diff.sync_filters(&viewer.layers, db, 1);
    assert!(diff.sidebar_result(&hidden).is_none());
    assert!(diff.jumps.is_empty());
    assert_eq!(diff.advance_jump(false, &hidden), None);
    // The same invalidation applies to both change toggles, solo, and epochs.
    for field in ["added", "removed", "solo", "snapshot", "baseline"] {
        let before = diff.sync_filters(&viewer.layers, db, 1);
        diff.jumps.push(viewport);
        let mut epoch = 1;
        match field {
            "added" => diff.hide_added = true,
            "removed" => diff.hide_removed = true,
            "solo" => diff.solo = Some(LayerKey::Index(2)),
            "snapshot" => epoch += 1,
            "baseline" => diff.baseline_epoch += 1,
            _ => unreachable!(),
        }
        let after = diff.sync_filters(&viewer.layers, db, epoch);
        assert!(before != after);
        assert!(diff.jumps.is_empty());
    }
    wait_for(|| {
        diff.update_cache(db, &viewer.layers, moved, 2, &ctx)
            .is_some()
    });
    drop(viewer);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn canvas_dims_base_before_painting_active_heatmap() {
    let ctx = egui::Context::default();
    let (directory, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    assert!(viewer
        .layout_diff
        .set_manifest(Some(viewer.db.snapshot().manifest().path.clone()), &ctx)
        .is_ok());
    wait_for(|| viewer.poll_diff(&ctx) == Some(Ok(())));
    viewer.layout_diff.dim_unchanged = true;
    let values = directory.join("values.csv");
    let layout = directory.join("layout.csv");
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
    viewer.analysis_tab = AnalysisTab::Map;
    let output = ctx.run(Default::default(), |ctx| {
        egui::CentralPanel::default().show(ctx, |ui| viewer.canvas(ui));
    });
    let dim_color = ecos_canvas().gamma_multiply(0.65);
    let dim_index = output
        .shapes
        .iter()
        .position(|shape| matches!(&shape.shape, egui::Shape::Rect(rect) if rect.fill == dim_color))
        .expect("diff dim fill");
    let heatmap_index = output
        .shapes
        .iter()
        .position(|shape| matches!(shape.shape, egui::Shape::Mesh(_)))
        .expect("active heatmap mesh");
    assert!(dim_index < heatmap_index);
    drop(viewer);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn cache_covers_small_pans_and_keeps_overlay_until_latest_result() {
    let ctx = egui::Context::default();
    let (dir, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    let db = &viewer.db;
    let diff = &mut viewer.layout_diff;
    diff.set_manifest(Some(db.snapshot().manifest().path.clone()), &ctx)
        .unwrap();
    wait_for(|| diff.poll_load(db) == Some(Ok(())));
    let original = viewer.stats.bbox.unwrap();
    let pan = |dx| Rect32 {
        lx: original.lx + dx,
        hx: original.hx + dx,
        ..original
    };
    wait_for(|| {
        diff.update_cache(db, &viewer.layers, original, 1, &ctx)
            .is_some()
    });
    let cached = diff.cache.as_ref().unwrap().0.clone();
    assert!(diff
        .update_cache(db, &viewer.layers, pan(1), 1, &ctx)
        .is_some());
    assert!(diff.worker.is_none() && diff.debounce.is_none());
    let (send, recv) = mpsc::channel();
    diff.worker = Some(recv);
    assert_eq!(
        diff.update_cache(db, &viewer.layers, pan(400), 1, &ctx)
            .unwrap()
            .totals
            .unchanged,
        2
    );
    send.send((
        QueryKey {
            viewport: padded(pan(400)),
            filter: cached.filter.clone(),
        },
        DiffResult::default(),
    ))
    .ok()
    .unwrap();
    assert_eq!(
        diff.update_cache(db, &viewer.layers, pan(800), 1, &ctx)
            .unwrap()
            .totals
            .unchanged,
        2
    );
    wait_for(|| {
        diff.update_cache(db, &viewer.layers, pan(800), 1, &ctx);
        diff.cache.as_ref().unwrap().0.viewport == padded(pan(800))
    });
    assert_eq!(diff.cache.as_ref().unwrap().1.totals.unchanged, 0);
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}
