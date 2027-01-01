use chip_view_backend::{BackendSession, CanvasSelectionOperation, QueryRect};
use std::collections::BTreeSet;

#[test]
fn native_diagnostics_preserve_declared_def_version_across_three_domains() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let directory = std::env::temp_dir().join(format!("cv-def-version-{}", std::process::id()));
    std::fs::create_dir(&directory).unwrap();
    let source = directory.join("design.def");
    std::fs::write(&source, "VERSION 5.7 ;\nDESIGN versioned ;\nUNITS DISTANCE MICRONS 1000 ;\nDIEAREA ( 0 0 ) ( 3000 3000 ) ;\nEND DESIGN\n").unwrap();
    let native = BackendSession::open_lef_def(
        &[fixture.join("placed_pin.lef").to_str().unwrap().into()],
        source.to_str().unwrap(),
    )
    .unwrap();
    assert_eq!(native.design_diagnostics().unwrap().def_version, "5.7");
    let domains = directory.join("domains");
    native
        .save_placement_snapshot(native.revision(), domains.to_str().unwrap())
        .unwrap();
    let domain = |name: &str| domains.join(name).to_str().unwrap().to_owned();
    let reopened = BackendSession::open_binary(
        &domain("tech.edb"),
        &domain("library.edb"),
        &domain("design.edb"),
    )
    .unwrap();
    assert_eq!(reopened.design_diagnostics().unwrap().def_version, "5.7");
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn def_slots_and_fills_survive_three_domain_save() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let directory = std::env::temp_dir().join(format!("cv-def-floorplan-{}", std::process::id()));
    std::fs::create_dir(&directory).unwrap();
    let def = directory.join("floorplan.def");
    std::fs::write(
        &def,
        "VERSION 5.8 ;\nDIVIDERCHAR \"/\" ;\nBUSBITCHARS \"[]\" ;\nDESIGN floorplan ;\n\
         UNITS DISTANCE MICRONS 1000 ;\nDIEAREA ( 0 0 ) ( 1000000 1000000 ) ;\n\
         TRACKS X 250 DO 2 STEP 100 ;\nGCELLGRID Y 200 DO 3 STEP 300 ;\n\
         SLOTS 1 ;\n- LAYER M1 RECT ( 100 100 ) ( 200 200 )\n\
         POLYGON ( 400 400 ) ( 500 400 ) ( 500 500 ) ( 400 500 ) ;\nEND SLOTS\n\
         FILLS 3 ;\n- LAYER M1 + MASK 2 + OPC RECT ( 600 600 ) ( 650 650 )\n\
         POLYGON ( 700 700 ) ( 800 700 ) ( 800 800 ) ( 700 800 ) ;\n\
         - LAYER M2 POLYGON ( 510 510 ) ( 550 510 ) ( 550 550 ) ( 510 550 ) ;\n\
         - VIA V12 + MASK 123 + OPC ( 1000 1200 ) ;\nEND FILLS\nEND DESIGN\n",
    )
    .unwrap();
    let native = BackendSession::open_lef_def(
        &[fixture.join("placed_pin.lef").to_str().unwrap().into()],
        def.to_str().unwrap(),
    )
    .unwrap();
    let domains = directory.join("domains");
    native
        .save_placement_snapshot(native.revision(), domains.to_str().unwrap())
        .unwrap();
    let domain = |name: &str| domains.join(name).to_str().unwrap().to_owned();
    let captured_keys: Vec<_> = native
        .replay_scene_objects()
        .unwrap()
        .keys()
        .cloned()
        .collect();
    for session in [
        native,
        BackendSession::open_binary(
            &domain("tech.edb"),
            &domain("library.edb"),
            &domain("design.edb"),
        )
        .unwrap(),
    ] {
        let layers = session.layer_catalog().unwrap();
        let metal = layers.iter().find(|layer| layer.name == "M1").unwrap().id;
        let cut = layers.iter().find(|layer| layer.name == "V1").unwrap().id;
        let full = QueryRect {
            ll_x: 0,
            ll_y: 0,
            ur_x: 3000,
            ur_y: 3000,
        };
        let batch = session.query_render_filtered(&full, &[], (1 << 14) | (1 << 15));
        assert_eq!(
            batch
                .primitives
                .iter()
                .filter(|p| p.drawing_category == 15)
                .count(),
            2
        );
        assert_eq!(
            batch
                .primitives
                .iter()
                .filter(|p| p.drawing_category == 14)
                .count(),
            6
        );
        for level in [0, 12] {
            let slots = session.query_overview_filtered(&full, level, 1 << 15);
            let fills = session.query_overview_filtered(&full, level, 1 << 14);
            // A request above the cached overview level returns that actual grid.
            assert!(slots.level <= level);
            assert_eq!(fills.level, slots.level);
            assert!(slots.tiles.iter().all(|tile| tile.level == slots.level));
            assert!(fills.tiles.iter().all(|tile| tile.level == fills.level));
            assert_eq!(
                slots.tiles.iter().map(|tile| tile.shape_count).sum::<u32>(),
                2
            );
            assert_eq!(
                fills.tiles.iter().map(|tile| tile.shape_count).sum::<u32>(),
                6
            );
            assert!(fills
                .tiles
                .iter()
                .flat_map(|tile| &tile.layers)
                .any(|layer| layer.layer == cut));
        }
        let slot = session.hit_test_filtered(450, 450, 0, &[metal], 1 << 15);
        let detail = session.entity_detail(slot);
        assert_eq!(detail.owner_type, "slot");
        assert!(session
            .probe_owner_shapes("slot", Some(detail.owner))
            .unwrap()
            .contains(&slot));
        assert_eq!(
            session.hit_test_filtered(450, 450, 0, &[cut], 1 << 15),
            u64::MAX
        );
        let via = session.hit_test_filtered(1000, 1200, 0, &[cut], 1 << 14);
        let detail = session.entity_detail(via);
        assert_eq!(detail.owner_type, "fill");
        assert_eq!(detail.vias[0].placement_masks, [1, 2, 3]);
        let via_geometry = session.render_entities(&[via]).unwrap();
        assert_eq!(via_geometry.primitives.len(), 1);
        assert_eq!(via_geometry.primitives[0].layer, cut);
        let replay = session.replay_scene_objects().unwrap();
        // Reopening the same design must produce the same captured keys.
        // Replay deltas refer to these keys across native checkpoint restores.
        assert!(replay.keys().eq(captured_keys.iter()));
        assert_eq!(
            replay
                .values()
                .filter(|object| object.kind == "track_grid" && object.layer == "0")
                .count(),
            2
        );
        assert_eq!(
            replay
                .values()
                .filter(|object| object.kind == "gcell_grid")
                .count(),
            3
        );
        assert_eq!(
            replay
                .values()
                .filter(|object| object.kind == "slot")
                .count(),
            2
        );
        assert_eq!(
            replay
                .values()
                .filter(|object| object.kind == "fill")
                .count(),
            6
        );
        assert!(replay.values().any(|object| object.kind == "fill"
            && object.layer == "V1"
            && object.bbox[0] <= 1000
            && object.bbox[2] >= 1000));
        assert!(replay.values().any(|object| object.kind == "slot"
            && object
                .attributes
                .get("polygon")
                .is_some_and(|polygon| polygon[0] == serde_json::json!([400, 400]))));
    }
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn canvas_selection_is_owned_by_the_native_session_and_preserves_ordered_operations() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("bus_search.def").to_str().unwrap(),
    )
    .unwrap();
    let summary = session.summary();
    let viewport = QueryRect {
        ll_x: summary.ll_x,
        ll_y: summary.ll_y,
        ur_x: summary.ur_x,
        ur_y: summary.ur_y,
    };
    let rendered = session.query_render_filtered(&viewport, &[0, 1, 2, 3, 4, 5], u32::MAX);
    let ids = rendered
        .primitives
        .iter()
        .map(|primitive| primitive.entity_id)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect::<Vec<_>>();
    assert!(ids.len() >= 3);

    let primary =
        session.apply_canvas_selection(&[ids[0]], CanvasSelectionOperation::Primary, 4, false);
    assert_eq!(primary.primary_id, ids[0]);
    assert!(primary.area_ids.is_empty());

    let added = session.apply_canvas_selection(
        &[ids[1], ids[2], ids[1]],
        CanvasSelectionOperation::AddArea,
        4,
        false,
    );
    assert_eq!(added.primary_id, u64::MAX);
    assert_eq!(added.area_ids, vec![ids[0], ids[1], ids[2]]);

    let toggled =
        session.apply_canvas_selection(&[ids[1]], CanvasSelectionOperation::ToggleArea, 4, false);
    assert_eq!(toggled.area_ids, vec![ids[0], ids[2]]);

    let replaced =
        session.apply_canvas_selection(&[ids[2]], CanvasSelectionOperation::ReplaceArea, 4, false);
    assert_eq!(replaced.area_ids, vec![ids[2]]);

    let limited = session.apply_canvas_selection(
        &[ids[0], ids[1], ids[2]],
        CanvasSelectionOperation::ReplaceArea,
        2,
        false,
    );
    assert_eq!(limited.area_ids, vec![ids[0], ids[1]]);
    assert!(limited.truncated);

    let truncated_query =
        session.apply_canvas_selection(&[ids[2]], CanvasSelectionOperation::ReplaceArea, 4, true);
    assert_eq!(truncated_query.area_ids, vec![ids[2]]);
    assert!(truncated_query.truncated);

    let ordered = session.apply_canvas_selection(
        &[ids[2], ids[0]],
        CanvasSelectionOperation::ReplaceArea,
        4,
        false,
    );
    assert_eq!(ordered.area_ids, vec![ids[2], ids[0]]);
    assert!(!ordered.truncated);

    let cleared = session.clear_canvas_selection();
    assert_eq!(cleared.primary_id, u64::MAX);
    assert!(cleared.area_ids.is_empty());
}

#[test]
fn exact_3d_reserves_the_first_slot_for_a_highlighted_net() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("bus_search.def").to_string_lossy(),
    )
    .unwrap();
    let design = session.summary();
    let viewport = QueryRect {
        ll_x: design.ll_x,
        ll_y: design.ll_y,
        ur_x: design.ur_x,
        ur_y: design.ur_y,
    };
    let (ids, _) = session
        .search_nets(10, &|name| name == "other", &|| true)
        .unwrap();
    let target = session.entity_detail(ids[0]);
    let rendered = session
        .query_scene_3d(
            &viewport,
            &[0, target.layer],
            u32::MAX,
            &[],
            Some(target.net),
            1,
        )
        .unwrap();
    assert_eq!(rendered.primitives.len(), 1);
    assert_eq!(rendered.primitives[0].net, target.net);
}

#[test]
fn exact_viewport_rejects_cancelled_and_over_budget_geometry() {
    use chip_view_backend::ViewportCancellation;

    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("bus_search.def").to_str().unwrap(),
    )
    .unwrap();
    let summary = session.summary();
    let viewport = QueryRect {
        ll_x: summary.ll_x,
        ll_y: summary.ll_y,
        ur_x: summary.ur_x,
        ur_y: summary.ur_y,
    };
    let layers = [0, 1, 3, 5];
    let expected = session.query_render_filtered(&viewport, &layers, u32::MAX);
    assert!(expected.primitives.len() > 1);
    let cancelled = ViewportCancellation::default();
    cancelled.cancel();
    let query = |limit, cancellation| {
        session
            .query_exact_viewport(&viewport, &layers, u32::MAX, limit, cancellation)
            .unwrap()
    };
    assert!(query(1000, &cancelled).is_none());
    assert!(session
        .sample_viewport(&viewport, &layers, u32::MAX, &cancelled)
        .unwrap()
        .primitives
        .is_empty());
    let current = ViewportCancellation::default();
    assert!(query(1, &current).is_none());
    let rendered = query(1000, &current).unwrap();
    assert_eq!(rendered.geometry_epoch, expected.geometry_epoch);
    let primitives = |batch: &chip_view_backend::RenderBatch| {
        batch
            .primitives
            .iter()
            .map(|p| (p.entity_id, p.layer, p.kind, p.first_vertex, p.vertex_count))
            .collect::<Vec<_>>()
    };
    assert_eq!(primitives(&rendered), primitives(&expected));
    assert!(rendered
        .vertices
        .iter()
        .map(|p| (p.x, p.y))
        .eq(expected.vertices.iter().map(|p| (p.x, p.y))));
    let layer = session
        .layer_catalog()
        .unwrap()
        .iter()
        .find(|layer| layer.name == "M1")
        .unwrap()
        .id;
    let preview = session
        .sample_viewport(&viewport, &[0, layer], u32::MAX, &current)
        .unwrap();
    assert_eq!(preview.geometry_epoch, rendered.geometry_epoch);
    assert!(!preview.primitives.is_empty());
    for primitive in &preview.primitives {
        assert!([0, layer].contains(&primitive.layer));
        assert!(rendered
            .primitives
            .iter()
            .any(|p| p.entity_id == primitive.entity_id && p.layer == primitive.layer));
    }
}

#[test]
fn exact_viewport_stream_preserves_layers_vias_and_whole_viewport_budgets() {
    use chip_view_backend::{RenderBatch, ViewportCancellation};

    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("bus_search.def").to_str().unwrap(),
    )
    .unwrap();
    let viewport = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 10_000,
        ur_y: 10_000,
    };
    let catalog = session.layer_catalog().unwrap();
    let layer_id = |name| catalog.iter().find(|layer| layer.name == name).unwrap().id;
    let layers = [layer_id("M2"), layer_id("V1"), layer_id("M1")];
    let signature = |batch: &RenderBatch| {
        batch
            .primitives
            .iter()
            .map(|p| {
                let points = &batch.vertices
                    [p.first_vertex as usize..(p.first_vertex + p.vertex_count) as usize];
                (
                    p.entity_id,
                    p.layer,
                    p.kind,
                    points.iter().map(|p| (p.x, p.y)).collect::<Vec<_>>(),
                )
            })
            .collect::<Vec<_>>()
    };
    let reference: Vec<_> = layers
        .iter()
        .map(|layer| session.query_render_filtered(&viewport, &[*layer], u32::MAX))
        .collect();
    assert!(reference.iter().all(|batch| !batch.primitives.is_empty()));
    let mut batches = Vec::new();
    let stream =
        |max_candidates, max_vertices, token, collect: &mut dyn FnMut(RenderBatch) -> bool| {
            session
                .stream_exact_viewport(
                    &viewport,
                    &[layers[0], layers[1], layers[0], layers[2]],
                    u32::MAX,
                    max_candidates,
                    max_vertices,
                    token,
                    collect,
                )
                .unwrap()
        };
    let uncancelled = ViewportCancellation::default();
    assert_eq!(
        stream(1000, 1000, &uncancelled, &mut |batch| {
            batches.push(batch);
            true
        }),
        Some(reference[0].geometry_epoch)
    );
    assert_eq!(
        batches.iter().map(signature).collect::<Vec<_>>(),
        reference.iter().map(signature).collect::<Vec<_>>()
    );
    for (batch, layer) in batches.iter().zip(layers) {
        assert!(batch.primitives.iter().all(|p| p.layer == layer));
    }
    let via_ids = |batch: &RenderBatch| {
        batch
            .primitives
            .iter()
            .filter(|p| p.drawing_category == 7)
            .map(|p| p.entity_id)
            .collect::<BTreeSet<_>>()
    };
    assert_eq!(via_ids(&batches[0]).len(), 1);
    assert_eq!(via_ids(&batches[0]), via_ids(&batches[1]));
    assert_eq!(via_ids(&batches[0]), via_ids(&batches[2]));

    let cancel_after_first = ViewportCancellation::default();
    let mut published = 0;
    assert_eq!(
        stream(1000, 1000, &cancel_after_first, &mut |_| {
            published += 1;
            cancel_after_first.cancel();
            true
        }),
        None
    );
    assert_eq!(published, 1);
    for (max_candidates, max_vertices) in [(2, 1000), (1000, reference[0].vertices.len())] {
        let mut layers_published = Vec::new();
        assert_eq!(
            stream(max_candidates, max_vertices, &uncancelled, &mut |batch| {
                layers_published.push(batch.primitives[0].layer);
                true
            }),
            None
        );
        assert_eq!(layers_published, [layers[0]]);
    }
}

#[test]
fn exact_viewport_reuses_windows_and_queries_only_exposed_strips() {
    use chip_view_backend::{RenderBatch, ViewportCancellation};

    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let lef = fixtures.join("placed_pin.lef").to_str().unwrap().to_owned();
    let def = fixtures.join("bus_search.def");
    let session = BackendSession::open_lef_def(&[lef], def.to_str().unwrap()).unwrap();
    let catalog = session.layer_catalog().unwrap();
    let layers: Vec<_> = catalog.iter().map(|layer| layer.id).collect();
    let signature = |batch: &RenderBatch| {
        batch
            .primitives
            .iter()
            .map(|p| (p.layer, p.kind, p.entity_id, p.first_vertex, p.vertex_count))
            .collect::<Vec<_>>()
    };
    let run = |bounds: &QueryRect| {
        let expected = session.query_render_filtered(bounds, &layers, u32::MAX);
        let cancel = ViewportCancellation::default();
        let actual = session
            .query_exact_viewport(bounds, &layers, u32::MAX, 1024, &cancel)
            .unwrap()
            .unwrap();
        assert_eq!(signature(&expected), signature(&actual));
        assert!(expected
            .vertices
            .iter()
            .map(|p| (p.x, p.y))
            .eq(actual.vertices.iter().map(|p| (p.x, p.y))));
        session.probe_spatial_stats()
    };
    let first = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 2490,
        ur_y: 2100,
    };
    let initial = run(&first);
    assert_eq!(initial.viewport_full_queries, 1);
    assert!(initial.viewport_cache_current);
    assert_eq!(initial.viewport_retained_windows, 1);
    assert!(initial.viewport_retained_candidates > 0);
    assert!(initial.viewport_retained_candidate_bytes >= initial.viewport_retained_candidates);
    let repeated = run(&first);
    assert_eq!(repeated.viewport_full_queries, 1);
    assert_eq!(repeated.viewport_reuses, 1);
    assert_eq!(
        initial.viewport_retained_candidate_bytes,
        repeated.viewport_retained_candidate_bytes
    );
    let inner = QueryRect {
        ll_x: 500,
        ll_y: 950,
        ur_x: 2450,
        ur_y: 2050,
    };
    let contained = run(&inner);
    assert_eq!(contained.viewport_reuses, 2);
    assert_eq!(contained.viewport_strip_queries, 0);
    let shifted = QueryRect {
        ll_x: 2350,
        ll_y: 900,
        ur_x: 4800,
        ur_y: 4700,
    };
    let moved = run(&shifted);
    assert_eq!(moved.viewport_full_queries, 1);
    assert_eq!(moved.viewport_reuses, 3);
    assert_eq!(moved.viewport_strip_queries, 2);
    let detached = QueryRect {
        ll_x: 4900,
        ll_y: 4900,
        ur_x: 6000,
        ur_y: 6000,
    };
    let cold = run(&detached);
    assert_eq!(cold.viewport_full_queries, 2);

    let token = ViewportCancellation::default();
    assert!(session
        .query_exact_viewport(&shifted, &layers, u32::MAX, 1, &token)
        .unwrap()
        .is_none());
    assert_eq!(run(&detached).viewport_full_queries, 3);
}

#[test]
fn exact_viewport_stream_chunks_one_layer_in_draw_order() {
    use chip_view_backend::{RenderBatch, ViewportCancellation};
    use std::fmt::Write;

    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let def_path =
        std::env::temp_dir().join(format!("cv-viewport-chunks-{}.def", std::process::id()));
    let base_def = std::fs::read_to_string(fixtures.join("bus_search.def")).unwrap();
    let routes = 1234;
    let mut nets = String::new();
    for i in 0..routes {
        let y = 500 + i * 3;
        writeln!(
            nets,
            "  - route{i} + USE SIGNAL + ROUTED M1 ( 500 {y} ) ( 2000 {y} ) ;"
        )
        .unwrap();
    }
    let def = base_def
        .replace("NETS 6 ;", &format!("NETS {} ;", 6 + routes))
        .replace("END NETS", &format!("{nets}END NETS"));
    std::fs::write(&def_path, def).unwrap();
    let open_result = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        def_path.to_str().unwrap(),
    );
    std::fs::remove_file(def_path).unwrap();
    let session = open_result.unwrap();
    let viewport = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 10_000,
        ur_y: 10_000,
    };
    let layer = session
        .layer_catalog()
        .unwrap()
        .iter()
        .find(|layer| layer.name == "M1")
        .unwrap()
        .id;
    let signature = |batch: &RenderBatch| {
        batch
            .primitives
            .iter()
            .map(|p| {
                let start = p.first_vertex as usize;
                let end = start + p.vertex_count as usize;
                (
                    p.entity_id,
                    p.layer,
                    p.drawing_category,
                    p.kind,
                    p.width,
                    p.flags,
                    batch.vertices[start..end]
                        .iter()
                        .map(|p| (p.x, p.y))
                        .collect::<Vec<_>>(),
                )
            })
            .collect::<Vec<_>>()
    };
    let expected = session.query_render_filtered(&viewport, &[layer], u32::MAX);
    assert!(expected.primitives.len() > routes);
    let cancellation = ViewportCancellation::default();
    let mut chunks = Vec::new();
    let complete = session
        .stream_exact_viewport(
            &viewport,
            &[layer],
            u32::MAX,
            10_000,
            10_000,
            &cancellation,
            &mut |batch| {
                chunks.push(batch);
                true
            },
        )
        .unwrap();
    assert_eq!(complete, Some(expected.geometry_epoch));
    assert!(
        chunks.len() > 1,
        "large layer must publish before its final primitive"
    );
    assert!(chunks
        .iter()
        .all(|chunk| chunk.geometry_epoch == expected.geometry_epoch
            && chunk.primitives[0].first_vertex == 0));
    assert_eq!(
        chunks.iter().flat_map(signature).collect::<Vec<_>>(),
        signature(&expected)
    );

    let mut published = 0;
    assert_eq!(
        session
            .stream_exact_viewport(
                &viewport,
                &[layer],
                u32::MAX,
                10_000,
                10_000,
                &cancellation,
                &mut |batch| {
                    published = batch.primitives.len();
                    false
                }
            )
            .unwrap(),
        None
    );
    assert!(published > 0 && published < expected.primitives.len());
}

#[test]
fn viewport_preview_samples_visible_placed_instances_once() {
    use chip_view_backend::ViewportCancellation;

    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("placed_pin.def").to_str().unwrap(),
    )
    .unwrap();
    let viewport = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 15000,
        ur_y: 3000,
    };
    let instances = session.query_render_filtered(&viewport, &[0], u32::MAX);
    let instances: Vec<_> = instances
        .primitives
        .iter()
        .filter(|p| p.entity_id >> 60 == 2)
        .collect();
    assert_eq!(instances.len(), 5);
    let category = instances[0].drawing_category;
    let cancellation = ViewportCancellation::default();
    let sample = |layers: &[u64], mask| {
        session
            .sample_viewport(&viewport, layers, mask, &cancellation)
            .unwrap()
    };
    let preview = sample(&[0], 1 << category);
    assert_eq!(preview.primitives.len(), instances.len());
    for instance in instances {
        assert_eq!(
            preview
                .primitives
                .iter()
                .filter(|p| p.entity_id == instance.entity_id
                    && p.layer == 0
                    && p.vertex_count == 4
                    && p.drawing_category == category)
                .count(),
            1
        );
    }
    assert!(sample(&[0], 0b111 & !(1 << category)).primitives.is_empty());
    assert!(sample(&[1], 1 << category).primitives.is_empty());
    let halos = sample(&[0], 1 << 3);
    assert_eq!(halos.primitives.len(), 1);
    let halo = &halos.primitives[0];
    assert_eq!(
        (halo.entity_id >> 60, halo.layer, halo.drawing_category),
        (3, 0, 3)
    );
    assert!(sample(&[1], 1 << 3).primitives.is_empty());
}

#[test]
fn placement_batch_updates_projection_and_restores_the_saved_revision() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("placed_pin.def").to_str().unwrap(),
    )
    .unwrap();
    let before = session.placement_instance("U_N").unwrap().unwrap();
    let original_revision = session.revision();
    let origin = |name: &str| {
        let instance = session.placement_instance(name).unwrap().unwrap();
        (
            instance.bounds.ll_x,
            instance.bounds.ll_y,
            instance.orientation,
        )
    };
    let original_origin = origin("U_N");
    let change = |name: &str, x: i32, y: i32| chip_view_backend::PlacementChange {
        name: name.to_owned(),
        orientation: "R0".to_owned(),
        status: before.status,
        bounds: QueryRect {
            ll_x: x,
            ll_y: y,
            ur_x: x + 2000,
            ur_y: y + 1000,
        },
        status_only: false,
    };
    let inside = |x: i32, y: i32| {
        session
            .placement_instances_in(&QueryRect {
                ll_x: x,
                ll_y: y,
                ur_x: x + 1,
                ur_y: y + 1,
            })
            .unwrap()
            .iter()
            .any(|instance| instance.id == before.id)
    };

    let touching = [change("U_N", 2000, 1000)];
    let colliding = [change("U_N", 2100, 1000)];
    session
        .validate_placements(original_revision, &touching)
        .unwrap();
    let preview_error = session
        .validate_placements(original_revision, &colliding)
        .unwrap_err();
    let commit_error = session
        .apply_placements(original_revision, &colliding)
        .unwrap_err();
    assert_eq!(preview_error.to_string(), "U_N overlaps U_S");
    assert_eq!(preview_error.to_string(), commit_error.to_string());
    assert_eq!(session.revision(), original_revision);
    assert_eq!(origin("U_N"), original_origin);
    assert_eq!(
        session
            .step_placement_history(original_revision, false)
            .unwrap(),
        original_revision
    );

    assert!(inside(1100, 1100));
    assert!(!inside(1100, 3100));
    assert!(session
        .apply_placements(
            original_revision,
            &[change("U_N", 1000, 3000), change("U_E", 4000, 1000)],
        )
        .is_err());
    assert_eq!(session.revision(), original_revision);
    assert_eq!(origin("U_N"), original_origin);

    let moved = session
        .apply_placements(original_revision, &[change("U_N", 1000, 3000)])
        .unwrap();
    assert!(moved > original_revision);
    assert!(!inside(1100, 1100));
    assert!(inside(1100, 3100));
    assert!(session
        .apply_placements(original_revision, &[change("U_N", 1000, 3500)])
        .is_err());
    let stale = session
        .validate_placements(original_revision, &touching)
        .unwrap_err();
    assert_eq!(stale.to_string(), "layout changed since the edit began");
    assert_eq!(session.revision(), moved);
    assert!(session.mark_placements_saved(original_revision).is_err());
    let history = session.placement_history_stats();
    assert_eq!(history.revision, moved);
    assert_eq!(
        (history.undo_transactions, history.redo_transactions),
        (1, 0)
    );
    assert_eq!(history.saved_instance_origins, 1);

    let undone = session.step_placement_history(moved, false).unwrap();
    let history = session.placement_history_stats();
    assert_eq!(
        (history.undo_transactions, history.redo_transactions),
        (0, 1)
    );
    assert_eq!(origin("U_N"), original_origin);
    let redone = session.step_placement_history(undone, true).unwrap();
    assert_eq!(origin("U_N"), (1000, 3000, "R0".to_owned()));
    let directory = std::env::temp_dir().join(format!(
        "chip-viewer-placement-save-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    std::fs::create_dir(&directory).unwrap();
    let archive = directory.join("placement");
    assert!(session
        .save_placement_snapshot(redone, directory.to_str().unwrap())
        .is_err());
    let after_failed_save = session.step_placement_history(redone, false).unwrap();
    assert_eq!(origin("U_N"), original_origin);
    let redone = session
        .step_placement_history(after_failed_save, true)
        .unwrap();
    session
        .save_placement_snapshot(redone, archive.to_str().unwrap())
        .unwrap();
    let history = session.placement_history_stats();
    assert_eq!(
        (
            history.undo_transactions,
            history.redo_transactions,
            history.saved_instance_origins
        ),
        (0, 0, 0)
    );
    let restored = BackendSession::open_binary(
        archive.join("tech.edb").to_str().unwrap(),
        archive.join("library.edb").to_str().unwrap(),
        archive.join("design.edb").to_str().unwrap(),
    )
    .unwrap();
    let placed = restored.placement_instance("U_N").unwrap().unwrap();
    assert_eq!((placed.bounds.ll_x, placed.bounds.ll_y), (1000, 3000));
    assert_eq!(
        (placed.orientation, placed.status),
        ("R0".into(), before.status)
    );
    assert!(!restored
        .timing_endpoint("U_N", "A")
        .unwrap()
        .shapes
        .is_empty());
    std::fs::remove_dir_all(directory).unwrap();
    let moved_again = session
        .apply_placements(redone, &[change("U_N", 1000, 3500)])
        .unwrap();
    let discarded = session.discard_placements(moved_again).unwrap();
    assert_eq!(origin("U_N"), (1000, 3000, "R0".to_owned()));
    assert_eq!(
        session.step_placement_history(discarded, false).unwrap(),
        discarded
    );
}

#[test]
fn placement_refreshes_warm_pin_obstruction_halo_and_guide_queries() {
    use chip_view_backend::PlacementChange;

    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let temp = std::env::temp_dir().join(format!(
        "chip-viewer-placement-projection-{}-{:?}",
        std::process::id(),
        std::thread::current().id(),
    ));
    std::fs::create_dir(&temp).unwrap();
    let lef = temp.join("macro.lef");
    let def = temp.join("macro.def");
    std::fs::write(
        &lef,
        std::fs::read_to_string(fixture.join("placed_pin.lef"))
            .unwrap()
            .replace("MACRO CELL\n  CLASS CORE ;", "MACRO CELL\n  CLASS BLOCK ;")
            .replace(
                "END CELL",
                "OBS\n LAYER M1 ;\n RECT 0.4 0.1 0.5 0.3 ;\nEND\nEND CELL",
            ),
    )
    .unwrap();
    std::fs::write(
        &def,
        std::fs::read_to_string(fixture.join("placed_pin.def"))
            .unwrap()
            .replace(
                "END DESIGN",
                "NETS 1 ;\n - signal ( U_N A ) ( U_S A ) ;\nEND NETS\nEND DESIGN",
            ),
    )
    .unwrap();
    let session =
        BackendSession::open_lef_def(&[lef.to_str().unwrap().into()], def.to_str().unwrap())
            .unwrap();
    let layers: Vec<_> = session
        .layer_catalog()
        .unwrap()
        .into_iter()
        .map(|layer| layer.id)
        .collect();
    let cut = layers[1];
    let instance = session.placement_instance("U_N").unwrap().unwrap();
    let old = instance.bounds;
    let new = QueryRect {
        ll_x: 1000,
        ll_y: 3400,
        ur_x: 3000,
        ur_y: 4400,
    };
    let report_bounds = |bounds: &QueryRect| [bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y];
    let captures = |bounds: &QueryRect| {
        let detail = session
            .query_instance_details(bounds, &layers, (1 << 8) | (1 << 12), 100)
            .unwrap();
        for primitive in &detail.primitives {
            if primitive.drawing_category == 8 {
                let pin = session.entity_detail(primitive.entity_id);
                assert!(pin.found);
                assert_ne!(pin.net, u64::MAX);
                assert_eq!(primitive.net, pin.net);
            } else {
                assert_eq!(primitive.net, u64::MAX);
            }
        }
        let geometry = session.query_render_filtered(bounds, &[0], (1 << 0) | (1 << 3));
        let halo = geometry
            .primitives
            .iter()
            .find(|item| item.drawing_category == 3)
            .map(|item| {
                let detail = session.entity_detail(item.entity_id);
                (
                    item.entity_id,
                    [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y],
                )
            });
        let endpoint = session.timing_endpoint("U_N", "A").unwrap();
        let port = endpoint
            .shapes
            .iter()
            .find(|shape| shape.layer == layers[0])
            .unwrap();
        let guide = session
            .unrouted_net_guides()
            .unwrap()
            .into_iter()
            .find(|guide| guide.net_name == "signal")
            .unwrap();
        let mut categories = detail
            .primitives
            .iter()
            .map(|item| item.drawing_category)
            .collect::<Vec<_>>();
        categories.sort_unstable();
        (
            detail.geometry_epoch,
            categories,
            halo,
            report_bounds(&port.bounds),
            (guide.hub.x, guide.hub.y),
        )
    };
    let exact = |bounds: &QueryRect| {
        session
            .query_exact_viewport(
                bounds,
                &[0],
                u32::MAX,
                100,
                &chip_view_backend::ViewportCancellation::default(),
            )
            .unwrap()
            .unwrap()
    };
    let original = exact(&old);
    exact(&old);
    let cached = session.probe_spatial_stats();
    assert_eq!(cached.viewport_full_queries, 1);
    assert_eq!(cached.viewport_reuses, 1);
    let before = captures(&old);
    let warm = captures(&old);
    assert_eq!(before, warm);
    assert_eq!(before.1, [8, 8, 8, 8, 8, 12]);
    let (halo_id, halo_before) = before.2.unwrap();
    let halo_overview = session.query_overview_filtered(&old, 12, 1 << 3);
    assert_eq!(halo_overview.tiles[0].occupied_ll_y, halo_before[1]);
    let halo_x = halo_before[0].midpoint(old.ll_x);
    let halo_y = old.ll_y.midpoint(old.ur_y);
    let halo_edge = QueryRect {
        ll_x: halo_x - 1,
        ll_y: halo_y - 1,
        ur_x: halo_x + 1,
        ur_y: halo_y + 1,
    };
    assert!(halo_edge.ur_x < old.ll_x);
    assert_eq!(
        session.hit_test_filtered(halo_x, halo_y, 0, &[0], 1 << 3),
        halo_id
    );
    assert_eq!(
        session.hit_test_filtered(halo_x, halo_y, 0, &[cut], 1 << 3),
        u64::MAX
    );
    assert_eq!(
        session
            .nearest_shape_filtered(halo_x, halo_y, 0, &[0], 1 << 3)
            .unwrap()
            .entity_id,
        halo_id
    );
    assert_eq!(
        session.marquee(&halo_edge, &[0], 1 << 3, 8).unwrap(),
        (vec![halo_id], false)
    );
    let halo_batch = session.query_render_filtered(&halo_edge, &[0], 1 << 3);
    assert_eq!(halo_batch.primitives.len(), 1);
    assert_eq!(halo_batch.primitives[0].entity_id, halo_id);
    let pin = session.hit_test_filtered(2250, 1700, 0, &[cut], 1 << 8);
    assert_eq!(session.entity_detail(pin).owner_name, "U_N/A");
    let obs = session
        .query_instance_details(&old, &layers, 1 << 12, 100)
        .unwrap()
        .primitives
        .remove(0);
    let obs_id = obs.entity_id;
    assert_ne!(obs_id, halo_id);
    let obs_detail = session.entity_detail(obs_id);
    assert_eq!(obs_detail.owner_type, "obs");
    assert_eq!(obs_detail.owner_name, "U_N");
    assert_eq!(obs_detail.owner, obs.owner);
    let x = obs_detail.ll_x.midpoint(obs_detail.ur_x);
    let y = obs_detail.ll_y.midpoint(obs_detail.ur_y);
    assert_eq!(
        session.hit_test_filtered(x, y, 0, &[obs.layer], 1 << 12),
        obs_id
    );
    assert_eq!(
        session.hit_test_visible(x, y, 0, &[obs.layer], 1 << 12, false),
        u64::MAX
    );
    assert!(!session.visible_entity_detail(obs_id, &[cut], 1 << 12).found);
    let rendered = session.render_entities(&[obs_id]).unwrap();
    assert_eq!(rendered.primitives.len(), 1);
    assert_eq!(rendered.primitives[0].entity_id, obs_id);
    assert_eq!(
        session.probe_owner_shapes("obs", Some(obs.owner)).unwrap(),
        [obs_id]
    );

    let edited = session
        .apply_placements(
            session.revision(),
            &[PlacementChange {
                name: instance.name,
                orientation: instance.orientation,
                status: instance.status,
                bounds: QueryRect { ..new },
                status_only: false,
            }],
        )
        .unwrap();
    let stale = session.probe_spatial_stats();
    assert!(!stale.viewport_cache_current);
    assert!(stale.revision > cached.revision);
    let vacated = exact(&old);
    let edited_stats = session.probe_spatial_stats();
    assert_eq!(edited_stats.viewport_full_queries, 2);
    assert_eq!(edited_stats.viewport_reuses, 1);
    assert!(edited_stats.viewport_cache_current);
    assert!(vacated.geometry_epoch > original.geometry_epoch);
    let macro_id = original
        .primitives
        .iter()
        .find(|p| p.drawing_category == 0)
        .unwrap()
        .entity_id;
    assert!(vacated.primitives.iter().all(|p| p.entity_id != macro_id));
    assert!(exact(&new)
        .primitives
        .iter()
        .any(|p| p.entity_id == macro_id));
    let after = captures(&new);
    let moved_overview = session.query_overview_filtered(&new, 12, 1 << 3);
    assert!(moved_overview.geometry_epoch > halo_overview.geometry_epoch);
    assert_eq!(moved_overview.tiles[0].occupied_ll_y, halo_before[1] + 2400);
    assert!(session
        .query_overview_filtered(&old, 12, 1 << 3)
        .tiles
        .is_empty());
    let translate = |[lx, ly, hx, hy]: [i32; 4]| [lx, ly + 2400, hx, hy + 2400];
    assert!(after.0 > before.0);
    assert_eq!(after.1, before.1);
    assert_eq!(after.2, Some((halo_id, translate(halo_before))));
    assert_eq!(
        session.hit_test_filtered(halo_x, halo_y, 0, &[0], 1 << 3),
        u64::MAX
    );
    assert_eq!(
        session.hit_test_filtered(halo_x, halo_y + 2400, 0, &[0], 1 << 3),
        halo_id
    );
    assert_eq!(after.3, translate(before.3));
    assert_eq!(after.4, (before.4 .0, before.4 .1 + 1200));
    let moved_obs = session.entity_detail(obs_id);
    assert_eq!(moved_obs.ll_y, obs_detail.ll_y + 2400);
    assert_eq!(
        session.hit_test_filtered(x, y + 2400, 0, &[obs.layer], 1 << 12),
        obs_id
    );
    assert_eq!(
        session.hit_test_filtered(2250, 1700, 0, &[cut], 1 << 8),
        u64::MAX
    );
    assert_eq!(
        session.hit_test_filtered(2250, 4100, 0, &[cut], 1 << 8),
        pin
    );
    assert!(session
        .query_instance_details(&old, &layers, (1 << 8) | (1 << 12), 100)
        .unwrap()
        .primitives
        .is_empty());
    let restored = session.step_placement_history(edited, false).unwrap();
    let after_undo = captures(&old);
    assert_eq!(
        (&after_undo.1, after_undo.2, after_undo.3, after_undo.4),
        (&before.1, before.2, before.3, before.4)
    );
    let _ = session.step_placement_history(restored, true).unwrap();
    let after_redo = captures(&new);
    assert_eq!(
        (&after_redo.1, after_redo.2, after_redo.3, after_redo.4),
        (&after.1, after.2, after.3, after.4)
    );
    std::fs::remove_dir_all(temp).unwrap();
}

#[test]
fn resolves_frozen_replay_net_geometry_once_per_canonical_net() {
    let Some(path) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_REPLAY_V3") else {
        return;
    };
    let session = BackendSession::open_replay_snapshot(path.to_str().unwrap()).unwrap();
    let names = ["M\\ID", "MID", "missing", "MID"].map(str::to_owned);
    let rows = session.resolve_replay_nets(&names).unwrap();
    assert_eq!(rows.len(), names.len());
    assert_ne!(rows[0].id, u64::MAX);
    assert_eq!(rows[0].id, rows[1].id);
    assert_eq!(rows[0].id, rows[3].id);
    assert_eq!(rows[2].id, u64::MAX);
    assert!(rows[1..].iter().all(|row| row.shapes.is_empty()));
    assert_eq!(rows[0].shapes.len(), 1);
    let b = &rows[0].shapes[0].bounds;
    assert_eq!([b.ll_x, b.ll_y, b.ur_x, b.ur_y], [1900, 450, 2100, 550]);
}

#[test]
fn native_v3_save_reopens_without_archived_viewer_projections() {
    let Some(path) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_REPLAY_V3") else {
        eprintln!("set ECCDB_CHIPVIEWER_TEST_REPLAY_V3 to an ILVS v3 snapshot");
        return;
    };
    let authority = chip_view_backend::DesignAuthority::Snapshot(path.into());
    let session = authority.open().unwrap();
    let before = session.placement_instance("U0").unwrap().unwrap();
    assert!(matches!(before.status, 1 | 2));
    let status = if before.status == 1 { 2 } else { 1 };
    let edited_revision = session
        .apply_placements(
            session.revision(),
            &[chip_view_backend::PlacementChange {
                name: before.name,
                orientation: before.orientation,
                bounds: before.bounds,
                status,
                status_only: true,
            }],
        )
        .unwrap();
    let summary = session.summary();
    let viewport = QueryRect {
        ll_x: summary.ll_x,
        ll_y: summary.ll_y,
        ur_x: summary.ur_x,
        ur_y: summary.ur_y,
    };
    let directory = std::env::temp_dir().join(format!(
        "chip-viewer-native-v3-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    std::fs::create_dir(&directory).unwrap();
    let saved = directory.join("edited.edb");
    session
        .save_placement_snapshot(edited_revision, saved.to_str().unwrap())
        .unwrap();
    let bytes = std::fs::read(&saved).unwrap();
    let u32_at = |offset| u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap());
    let toc_offset = u64::from_le_bytes(bytes[48..56].try_into().unwrap()) as usize;
    let types: BTreeSet<_> = (0..u32_at(56) as usize)
        .map(|index| u32_at(toc_offset + index * 40))
        .collect();
    assert!(types.contains(&0x000b));
    assert!(types.is_disjoint(&BTreeSet::from([0x000c, 0x000d])));
    let reopened = chip_view_backend::DesignAuthority::Snapshot(saved)
        .open()
        .unwrap();
    assert_eq!(
        reopened.placement_instance("U0").unwrap().unwrap().status,
        status
    );
    assert_eq!(
        reopened.summary().projection_count,
        summary.projection_count
    );
    assert_eq!(
        reopened.query_overview(&viewport, 0).tiles.len(),
        session.query_overview(&viewport, 0).tiles.len()
    );
    assert_eq!(
        reopened
            .search_nets(10, &|name| name == "MID", &|| true)
            .unwrap()
            .0,
        session
            .search_nets(10, &|name| name == "MID", &|| true)
            .unwrap()
            .0,
    );
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn reads_replay_layout_metadata_from_a_v3_bundle() {
    let Some(path) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_REPLAY_V3") else {
        return;
    };
    let metadata = chip_view_backend::read_replay_layout_metadata(path.to_str().unwrap()).unwrap();
    assert_eq!(metadata.dbu_per_micron, 1000);
    assert!(metadata.has_die);
    assert_eq!(
        [
            metadata.die.ll_x,
            metadata.die.ll_y,
            metadata.die.ur_x,
            metadata.die.ur_y
        ],
        [0, 0, 4000, 1000]
    );
    assert_eq!(metadata.layers.len(), 1);
    let layer = &metadata.layers[0];
    assert_eq!(
        (layer.name.as_str(), layer.layer_type.as_str(), layer.order),
        ("M1", "routing", 0)
    );
}

#[test]
fn timing_endpoint_batch_matches_single_and_missing_endpoint_queries() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("design_diagnostics.def").to_str().unwrap(),
    )
    .unwrap();
    let requests = [
        ("U0", "A"),
        ("", "IN"),
        ("U1", "A"),
        ("missing", "A"),
        ("U0", "A"),
    ];
    let ffi_requests = requests
        .iter()
        .map(|(instance, pin)| chip_view_backend::TimingEndpointRequest {
            instance: (*instance).to_owned(),
            pin: (*pin).to_owned(),
        })
        .collect::<Vec<_>>();
    let batch = session.timing_endpoints(&ffi_requests).unwrap();
    assert_eq!(batch.len(), requests.len());
    for ((instance, pin), result) in requests.iter().zip(&batch) {
        let single = session.timing_endpoint(instance, pin).unwrap();
        assert_eq!(result.net, single.net);
        assert_eq!(result.has_instance_bounds, single.has_instance_bounds);
        assert_eq!(
            (
                result.instance_bounds.ll_x,
                result.instance_bounds.ll_y,
                result.instance_bounds.ur_x,
                result.instance_bounds.ur_y,
            ),
            (
                single.instance_bounds.ll_x,
                single.instance_bounds.ll_y,
                single.instance_bounds.ur_x,
                single.instance_bounds.ur_y,
            )
        );
        assert_eq!(result.shapes.len(), single.shapes.len());
        for (batched, single) in result.shapes.iter().zip(&single.shapes) {
            assert_eq!(batched.layer, single.layer);
            assert_eq!(batched.via_id, single.via_id);
            assert_eq!(batched.entity_id, single.entity_id);
            assert_eq!(
                (
                    batched.bounds.ll_x,
                    batched.bounds.ll_y,
                    batched.bounds.ur_x,
                    batched.bounds.ur_y,
                ),
                (
                    single.bounds.ll_x,
                    single.bounds.ll_y,
                    single.bounds.ur_x,
                    single.bounds.ur_y,
                )
            );
        }
    }
    assert!(!batch[0].shapes.is_empty());
    assert!(!batch[1].shapes.is_empty());
    assert!(batch[2].has_instance_bounds);
    assert!(batch[2].has_instance_bounds);
    assert!(batch[3].shapes.is_empty());
    assert!(!batch[3].has_instance_bounds);
    assert_eq!(batch[0].net, batch[4].net);
    assert_eq!(batch[0].shapes.len(), batch[4].shapes.len());
    assert_eq!(batch[0].shapes[0].entity_id, batch[4].shapes[0].entity_id);

    let unplaced_def =
        std::env::temp_dir().join(format!("cv-timing-unplaced-{}.def", std::process::id()));
    std::fs::write(
        &unplaced_def,
        std::fs::read_to_string(fixtures.join("design_diagnostics.def"))
            .unwrap()
            .replace("U1 CELL + PLACED ( 4000 1000 ) N", "U1 CELL + UNPLACED"),
    )
    .unwrap();
    let unplaced_session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        unplaced_def.to_str().unwrap(),
    )
    .unwrap();
    std::fs::remove_file(unplaced_def).unwrap();
    let unplaced_request = [chip_view_backend::TimingEndpointRequest {
        instance: "U1".to_owned(),
        pin: "A".to_owned(),
    }];
    let unplaced_batch = unplaced_session
        .timing_endpoints(&unplaced_request)
        .unwrap();
    assert_eq!(unplaced_batch.len(), 1);
    assert!(!unplaced_batch[0].has_instance_bounds);
    assert!(unplaced_batch[0].shapes.is_empty());
    let unplaced_single = unplaced_session.timing_endpoint("U1", "A").unwrap();
    assert!(!unplaced_single.has_instance_bounds);
    assert!(unplaced_single.shapes.is_empty());
}

#[test]
fn opens_native_eccdb_session_and_queries_bounded_geometry() {
    let Some(technology) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_TECH") else {
        eprintln!("skipped native session test, ECCDB fixture paths are not configured");
        return;
    };
    let library = std::env::var_os("ECCDB_CHIPVIEWER_TEST_LIBRARY")
        .expect("ECCDB_CHIPVIEWER_TEST_LIBRARY must accompany the technology fixture");
    let design = std::env::var_os("ECCDB_CHIPVIEWER_TEST_DESIGN")
        .expect("ECCDB_CHIPVIEWER_TEST_DESIGN must accompany the technology fixture");

    let session = BackendSession::open_binary(
        technology.to_string_lossy().as_ref(),
        library.to_string_lossy().as_ref(),
        design.to_string_lossy().as_ref(),
    )
    .expect("native ECCDB session should open the fixture");
    let summary = session.summary();
    assert!(summary.has_bounds);

    let batch = session.query_refs(
        &QueryRect {
            ll_x: summary.ll_x,
            ll_y: summary.ll_y,
            ur_x: summary.ur_x,
            ur_y: summary.ur_y,
        },
        &[],
    );
    assert_eq!(batch.geometry_epoch, summary.geometry_epoch);
    assert!(!batch.records.is_empty());

    let render = session.query_render(
        &QueryRect {
            ll_x: summary.ll_x,
            ll_y: summary.ll_y,
            ur_x: summary.ur_x,
            ur_y: summary.ur_y,
        },
        &[],
    );
    assert_eq!(render.geometry_epoch, summary.geometry_epoch);
    assert!(!render.primitives.is_empty());
    assert_eq!(render.primitives[0].vertex_count, 4);
    assert_eq!(
        batch.records[0].drawing_category, 13,
        "DIEAREA maps to Boundaries"
    );
    let ref_by_id = batch
        .records
        .iter()
        .map(|shape| (shape.id, shape))
        .collect::<std::collections::HashMap<_, _>>();
    for primitive in &render.primitives {
        let shape = ref_by_id
            .get(&primitive.entity_id)
            .expect("render primitive must retain its source geometry reference");
        assert_eq!(primitive.layer, shape.layer);
        assert_eq!(primitive.owner_domain, shape.owner_domain);
        assert_eq!(primitive.owner, shape.owner);
        assert_eq!(primitive.net, shape.net);
        assert_eq!(primitive.wire, shape.wire);
        assert_eq!(primitive.source_path, shape.source_path);
        assert_eq!(primitive.drawing_category, shape.drawing_category);
    }

    let overview = session.query_overview(
        &QueryRect {
            ll_x: summary.ll_x,
            ll_y: summary.ll_y,
            ur_x: summary.ur_x,
            ur_y: summary.ur_y,
        },
        0,
    );
    assert_eq!(overview.geometry_epoch, summary.geometry_epoch);
    assert!(!overview.tiles.is_empty());
    let whole_coordinate_space = session.query_overview(
        &QueryRect {
            ll_x: i32::MIN,
            ll_y: i32::MIN,
            ur_x: i32::MAX,
            ur_y: i32::MAX,
        },
        0,
    );
    assert!((1..=4096).contains(&whole_coordinate_space.tiles.len()));
    assert!(whole_coordinate_space
        .tiles
        .iter()
        .all(|tile| tile.shape_count > 0));
    let viewport = QueryRect {
        ll_x: summary.ll_x,
        ll_y: summary.ll_y,
        ur_x: summary.ur_x,
        ur_y: summary.ur_y,
    };
    let boundaries = session.query_overview_filtered(&viewport, 0, 1 << 13);
    assert!(!boundaries.tiles.is_empty());
    assert!(boundaries.tiles.iter().all(|tile| tile.layers.len() == 1));
    assert!(session
        .query_overview_filtered(&viewport, 0, 0)
        .tiles
        .is_empty());

    let hit = session.hit_test(50, 50, 0, &[]);
    assert!(batch.records.iter().any(|shape| shape.id == hit));

    let nearest = session
        .nearest_shape_filtered(0, 0, i32::MAX / 2, &[], u32::MAX)
        .expect("hover at a geometry point resolves the nearest entity");
    assert!(batch
        .records
        .iter()
        .any(|shape| shape.id == nearest.entity_id));
    assert!(nearest.distance_squared <= (i32::MAX as u64 / 2).pow(2));
    assert!(session
        .nearest_shape_filtered(i32::MAX, i32::MAX, 1, &[], u32::MAX)
        .is_none());
}

#[test]
fn native_coarse_overview_reports_occupied_cells_for_filtered_layers() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let lef = fixtures.join("placed_pin.lef");
    let def = fixtures.join("placed_pin.def");
    let session = BackendSession::open_lef_def(
        &[lef.to_string_lossy().into_owned()],
        &def.to_string_lossy(),
    )
    .unwrap();
    let summary = session.summary();
    assert!(summary.projection_count > 0);
    let overview = session.query_overview_filtered(
        &QueryRect {
            ll_x: summary.ll_x,
            ll_y: summary.ll_y,
            ur_x: summary.ur_x,
            ur_y: summary.ur_y,
        },
        0,
        1 << 13,
    );

    assert!(!overview.tiles.is_empty());
    assert!(overview
        .tiles
        .iter()
        .flat_map(|tile| &tile.layers)
        .any(|layer| layer.occupancy.iter().any(|word| *word != 0)));
}

#[test]
fn native_fine_overview_filters_categories_and_includes_spanning_shapes() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("overview_categories.def").to_str().unwrap(),
    )
    .unwrap();
    let viewport = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 8191,
        ur_y: 4095,
    };
    let all = session.query_overview(&viewport, 0);
    let signal = session.query_overview_filtered(&viewport, 0, 1 << 4);
    let boundary = session.query_overview_filtered(&viewport, 0, 1 << 13);

    assert_eq!(signal.level, 0);
    assert_eq!(all.tiles.len(), 2);
    assert_eq!(signal.tiles.len(), 2);
    assert_eq!(boundary.tiles.len(), 2);
    for ((all, signal), boundary) in all.tiles.iter().zip(&signal.tiles).zip(&boundary.tiles) {
        assert_eq!(signal.shape_count, 1);
        assert_ne!(signal.layers[0].layer, 0);
        assert_eq!(boundary.layers.len(), 1);
        assert_eq!(boundary.layers[0].layer, 0);
        assert_eq!(all.shape_count, signal.shape_count + boundary.shape_count);
        assert!(all.occupied_ur_x <= viewport.ur_x);
        assert!(all.occupied_ur_y <= viewport.ur_y);
    }
    assert!(session
        .query_overview_filtered(&viewport, 0, 1 << 5)
        .tiles
        .is_empty());
}

#[test]
fn native_overview_merges_counts_and_occupancy_for_overlapping_routes() {
    use std::fmt::Write;
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let lef = fixtures.join("placed_pin.lef").to_str().unwrap().to_owned();
    let directory = std::env::temp_dir().join(format!(
        "chip-viewer-overview-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    ));
    std::fs::create_dir(&directory).unwrap();
    let open = |count| {
        let def = directory.join(format!("{count}.def"));
        let mut input = format!(
            "VERSION 5.8 ;\nDIVIDERCHAR \"/\" ;\nBUSBITCHARS \"[]\" ;\nDESIGN compare ;\n\
            UNITS DISTANCE MICRONS 1000 ;\nDIEAREA ( 0 0 ) ( 1000000 1000000 ) ;\nNETS {count} ;\n"
        );
        for net in 0..count {
            writeln!(
                input,
                "- N{net} + USE SIGNAL + ROUTED M1 ( 500 2000 ) ( 15000 2000 ) V12 ;"
            )
            .unwrap();
        }
        input.push_str("END NETS\nEND DESIGN\n");
        std::fs::write(&def, input).unwrap();
        BackendSession::open_lef_def(std::slice::from_ref(&lef), def.to_str().unwrap()).unwrap()
    };
    const SCALE: u32 = 8192;
    let single = open(1);
    let many = open(SCALE);
    std::fs::remove_dir_all(directory).unwrap();
    let rect = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 1000000,
        ur_y: 1000000,
    };
    assert!(many.exceeds_viewport_projection_budget(&rect, &[], 1 << 4, u64::from(SCALE - 1)));
    assert!(!many.exceeds_viewport_projection_budget(&rect, &[], 1 << 4, u64::from(SCALE)));
    assert!(!many.exceeds_viewport_projection_budget(&rect, &[0], 1 << 4, 0));
    assert!(!many.exceeds_viewport_projection_budget(&rect, &[], 1 << 13, 1));
    let outside = QueryRect {
        ll_x: 900_000,
        ll_y: 900_000,
        ur_x: 950_000,
        ur_y: 950_000,
    };
    assert!(!many.exceeds_viewport_projection_budget(&outside, &[], 1 << 4, 0));
    for category in [4, 7] {
        let reference = single.query_overview_filtered(&rect, 12, 1 << category);
        let batch = many.query_overview_filtered(&rect, 12, 1 << category);
        assert!(!reference.tiles.is_empty());
        assert_eq!(reference.tiles.len(), batch.tiles.len());
        assert_eq!(
            many.category_counts()[category],
            single.category_counts()[category] * u64::from(SCALE)
        );
        for (expected, actual) in reference.tiles.iter().zip(&batch.tiles) {
            assert_eq!(actual.shape_count, expected.shape_count * SCALE);
            assert_eq!(actual.occupancy, expected.occupancy);
            assert_eq!(actual.layers.len(), expected.layers.len());
            for (expected, actual) in expected.layers.iter().zip(&actual.layers) {
                assert_eq!(actual.layer, expected.layer);
                assert_eq!(actual.shape_count, expected.shape_count * SCALE);
                assert_eq!(actual.occupancy, expected.occupancy);
                assert_eq!(
                    [actual.ll_x, actual.ll_y, actual.ur_x, actual.ur_y],
                    [expected.ll_x, expected.ll_y, expected.ur_x, expected.ur_y]
                );
            }
        }
    }
}

#[test]
fn render_labels_resolve_names_from_current_native_geometry() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("unrouted_guides.def").to_str().unwrap(),
    )
    .unwrap();
    let viewport = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 8000,
        ur_y: 3000,
    };
    let mut batch = session.query_render(&viewport, &[]);
    let indices = (0..batch.primitives.len() as u32).collect::<Vec<_>>();
    let labels = session.render_labels(&batch, &indices);
    for (kind, name) in [(0, "IN"), (2, "routed"), (4, "U0")] {
        assert!(labels
            .iter()
            .any(|label| label.kind == kind && label.text == name));
    }
    let (pin_ids, _) = session
        .search_pins(8, &|instance, pin| instance == "U0" && pin == "A", &|| true)
        .unwrap();
    let port_batch = session.render_pin_highlights(&pin_ids);
    let port_indices = (0..port_batch.primitives.len() as u32).collect::<Vec<_>>();
    assert!(session
        .render_labels(&port_batch, &port_indices)
        .iter()
        .any(|label| label.kind == 1 && label.text == "A"));
    assert!(session.render_labels(&batch, &[u32::MAX]).is_empty());
    batch.geometry_epoch = batch.geometry_epoch.wrapping_add(1);
    assert!(session.render_labels(&batch, &indices).is_empty());
}

#[test]
fn instance_drawing_categories_cover_legacy_names_and_lef_physical_classes() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let directory =
        std::env::temp_dir().join(format!("chip-view-instance-classes-{}", std::process::id()));
    std::fs::create_dir(&directory).unwrap();
    let lef = directory.join("classes.lef");
    let def = directory.join("classes.def");
    let mut library = std::fs::read_to_string(fixtures.join("placed_pin.lef")).unwrap();
    let mut masters = String::new();
    for (name, class) in [
        ("BIG", "BLOCK"),
        ("A15", "CORE WELLTAP"),
        ("B23", "ENDCAP PRE"),
        ("C27", "CORE SPACER"),
    ] {
        masters.push_str(&format!(
            "MACRO {name}\n CLASS {class} ;\n SIZE 1 BY 1 ;\nEND {name}\n"
        ));
    }
    let end = library.find("END LIBRARY").unwrap();
    library.insert_str(end, &masters);
    std::fs::write(&lef, library).unwrap();
    std::fs::write(
        &def,
        r#"VERSION 5.8 ;
DIVIDERCHAR "/" ;
BUSBITCHARS "[]" ;
DESIGN classes ;
UNITS DISTANCE MICRONS 1000 ;
DIEAREA ( 0 0 ) ( 18000 10000 ) ;
COMPONENTS 9 ;
 - U0 BIG + PLACED ( 1000 1000 ) N ;
 - U1 CELL + PLACED ( 2500 1000 ) N ;
 - U2 A15 + PLACED ( 5000 1000 ) N ;
 - U3 B23 + PLACED ( 6500 1000 ) N ;
 - U4 C27 + PLACED ( 8000 1000 ) N ;
 - PhY_EDGE_0 CELL + PLACED ( 9500 1000 ) N ;
 - TAP01_0 CELL + PLACED ( 12000 1000 ) N ;
 - FILL_BLOCK BIG + PLACED ( 14500 1000 ) N ;
 - U_DECAP CELL + PLACED ( 16000 1000 ) N ;
END COMPONENTS
END DESIGN
"#,
    )
    .unwrap();
    let session =
        BackendSession::open_lef_def(&[lef.to_str().unwrap().into()], def.to_str().unwrap())
            .unwrap();
    std::fs::remove_dir_all(directory).unwrap();
    let viewport = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 18000,
        ur_y: 10000,
    };
    assert_eq!(&session.category_counts()[..3], &[1, 1, 7]);
    for (category, expected) in [
        (0, vec!["U0"]),
        (1, vec!["U1"]),
        (
            2,
            vec![
                "FILL_BLOCK",
                "PhY_EDGE_0",
                "TAP01_0",
                "U2",
                "U3",
                "U4",
                "U_DECAP",
            ],
        ),
    ] {
        let batch = session.query_render_filtered(&viewport, &[], 1 << category);
        let mut names = batch
            .primitives
            .iter()
            .map(|primitive| {
                assert_eq!(primitive.drawing_category, category);
                session.entity_detail(primitive.entity_id).owner_name
            })
            .collect::<Vec<_>>();
        names.sort();
        assert_eq!(names, expected);
    }
}

#[test]
fn lef_def_instance_categories_follow_master_and_filler_metadata() {
    let Some(def) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_DEF") else {
        eprintln!("skipped LEF/DEF category test, fixture paths are not configured");
        return;
    };
    let lefs = std::env::var_os("ECCDB_CHIPVIEWER_TEST_LEFS")
        .map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
        .or_else(|| std::env::var_os("ECCDB_CHIPVIEWER_TEST_LEF").map(|path| vec![path.into()]))
        .expect("ECCDB_CHIPVIEWER_TEST_LEF or ECCDB_CHIPVIEWER_TEST_LEFS must be configured")
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    let session = BackendSession::open_lef_def(&lefs, &def.to_string_lossy())
        .expect("native LEF/DEF session should open the category fixture");
    let summary = session.summary();
    let batch = session.query_render(
        &QueryRect {
            ll_x: summary.ll_x,
            ll_y: summary.ll_y,
            ur_x: summary.ur_x,
            ur_y: summary.ur_y,
        },
        &[],
    );
    let category_counts = session.category_counts();
    assert!(
        category_counts[7] > 0,
        "native summary counts via projections"
    );
    assert!(
        category_counts[9] > 0,
        "native summary counts placement rows"
    );
    assert!(category_counts[16] > 0, "native summary counts PDN power");
    assert!(category_counts[17] > 0, "native summary counts PDN ground");
    let vias_only = session.query_render_filtered(
        &QueryRect {
            ll_x: summary.ll_x,
            ll_y: summary.ll_y,
            ur_x: summary.ur_x,
            ur_y: summary.ur_y,
        },
        &[],
        1 << 7,
    );
    assert!(!vias_only.primitives.is_empty());
    assert!(vias_only
        .primitives
        .iter()
        .all(|primitive| primitive.drawing_category == 7));
    assert!(vias_only.vertices.len() < batch.vertices.len());
    let instance_categories = batch
        .primitives
        .iter()
        .filter(|shape| shape.owner_domain == 7)
        .map(|shape| shape.drawing_category)
        .collect::<BTreeSet<_>>();
    let drawing_categories = batch
        .primitives
        .iter()
        .map(|primitive| primitive.drawing_category)
        .collect::<BTreeSet<_>>();

    assert!(
        !instance_categories.is_empty(),
        "placed instances are projected"
    );
    assert!(instance_categories
        .iter()
        .all(|category| (0..=2).contains(category)));
    assert!(
        drawing_categories.contains(&9),
        "placement rows map to Placement"
    );
    assert!(
        batch
            .primitives
            .iter()
            .any(|primitive| { primitive.drawing_category == 9 && primitive.owner_domain == 15 }),
        "placement rows are projected into the render batch"
    );
    assert!(
        drawing_categories.contains(&7),
        "via-expanded geometry maps to Vias"
    );
    let via_primitive = batch
        .primitives
        .iter()
        .find(|primitive| primitive.drawing_category == 7)
        .expect("render batch contains via geometry");
    let via_detail = session.entity_detail(via_primitive.entity_id);
    assert!(via_detail.found);
    assert_eq!(via_detail.entity_id, via_primitive.entity_id);
    assert_eq!(via_detail.drawing_category, 7);
    assert_ne!(via_detail.owner, u64::MAX);
    assert!(via_detail.ll_x <= via_detail.ur_x && via_detail.ll_y <= via_detail.ur_y);
    assert!(!session.entity_detail(u64::MAX).found);

    let row_primitive = batch
        .primitives
        .iter()
        .find(|primitive| primitive.owner_domain == 15)
        .expect("render batch contains row projection");
    let row_detail = session.entity_detail(row_primitive.entity_id);
    assert!(row_detail.found);
    assert_eq!(row_detail.drawing_category, 9);
    assert_eq!(row_detail.owner_name, "CORE_ROW_22");
    let row_bounds = QueryRect {
        ll_x: row_detail.ll_x,
        ll_y: row_detail.ll_y,
        ur_x: row_detail.ur_x,
        ur_y: row_detail.ur_y,
    };
    let row_preview = session
        .sample_viewport(
            &row_bounds,
            &[0],
            1 << 9,
            &chip_view_backend::ViewportCancellation::default(),
        )
        .unwrap();
    assert!(row_preview
        .primitives
        .iter()
        .any(|primitive| primitive.entity_id == row_primitive.entity_id));
    for level in [0, 12] {
        let rows = session.query_overview_filtered(&row_bounds, level, 1 << 9);
        assert!(!rows.tiles.is_empty());
        assert!(rows
            .tiles
            .iter()
            .flat_map(|tile| &tile.layers)
            .all(|layer| layer.layer == 0));
    }
    let picked_row = session.hit_test_filtered(
        row_bounds.ll_x.midpoint(row_bounds.ur_x),
        row_bounds.ll_y.midpoint(row_bounds.ur_y),
        0,
        &[0],
        (1 << 9) | (1 << 13),
    );
    assert_eq!(session.entity_detail(picked_row).owner_type, "row");
    let instance = batch
        .primitives
        .iter()
        .find(|primitive| primitive.owner_domain == 7)
        .expect("render batch contains at least one placed instance");
    let vertices = &batch.vertices
        [instance.first_vertex as usize..(instance.first_vertex + instance.vertex_count) as usize];
    let bounds = QueryRect {
        ll_x: vertices.iter().map(|point| point.x).min().unwrap(),
        ll_y: vertices.iter().map(|point| point.y).min().unwrap(),
        ur_x: vertices.iter().map(|point| point.x).max().unwrap(),
        ur_y: vertices.iter().map(|point| point.y).max().unwrap(),
    };
    let refs = session.query_refs(&bounds, &[0]);
    assert!(refs.records.iter().any(|shape| {
        shape.id == instance.entity_id && shape.drawing_category == instance.drawing_category
    }));
    let instance_detail = session.entity_detail(instance.entity_id);
    assert!(instance_detail.found);
    assert_eq!(instance_detail.owner_domain, 7);
    assert_eq!(instance_detail.drawing_category, instance.drawing_category);
    assert_eq!(instance_detail.owner_name, "bitI01");
    let center = (
        (i64::from(bounds.ll_x) + i64::from(bounds.ur_x)) / 2,
        (i64::from(bounds.ll_y) + i64::from(bounds.ur_y)) / 2,
    );
    assert_eq!(
        session.hit_test(center.0 as i32, center.1 as i32, 0, &[]),
        instance.entity_id,
        "instance bbox hit takes priority over enclosing DIEAREA"
    );
    assert_eq!(
        session.hit_test_filtered(center.0 as i32, center.1 as i32, 0, &[], 0b111,),
        instance.entity_id,
        "hidden PDN categories do not intercept visible instance hits"
    );
}

#[test]
fn native_net_search_matches_routed_segment_references() {
    let Some(def) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_DEF") else {
        eprintln!("skipped native net search test, LEF/DEF fixture paths are not configured");
        return;
    };
    let lefs = std::env::var_os("ECCDB_CHIPVIEWER_TEST_LEFS")
        .map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
        .or_else(|| std::env::var_os("ECCDB_CHIPVIEWER_TEST_LEF").map(|path| vec![path.into()]))
        .expect("ECCDB_CHIPVIEWER_TEST_LEF or ECCDB_CHIPVIEWER_TEST_LEFS must be configured")
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    let session = BackendSession::open_lef_def(&lefs, &def.to_string_lossy())
        .expect("native LEF/DEF session should open the routed fixture");
    let segment_refs = session
        .query_refs(
            &QueryRect {
                ll_x: 1900,
                ll_y: 450,
                ur_x: 2100,
                ur_y: 550,
            },
            &[],
        )
        .records
        .into_iter()
        .filter(|shape| shape.kind == 1)
        .map(|shape| shape.id)
        .collect::<BTreeSet<_>>();
    assert_eq!(segment_refs.len(), 1);
    let (matched, truncated) = session
        .search_nets(1000, &|name| name == "MID", &|| true)
        .unwrap();
    assert_eq!(matched, segment_refs.into_iter().collect::<Vec<_>>());
    assert!(!truncated);
    assert_eq!(
        session.search_nets(1000, &|_| false, &|| true).unwrap(),
        (Vec::new(), false)
    );
    assert_eq!(
        session
            .search_nets(0, &|name| name == "MID", &|| true)
            .unwrap(),
        (Vec::new(), true)
    );
    let current = std::cell::Cell::new(true);
    assert_eq!(
        session
            .search_nets(
                1000,
                &|name| {
                    if name != "MID" {
                        return false;
                    }
                    current.set(false);
                    true
                },
                &|| current.get()
            )
            .unwrap(),
        (Vec::new(), false)
    );
}

#[test]
fn native_pin_search_includes_io_geometry_and_connected_segments() {
    let Some(def) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_DEF") else {
        eprintln!("skipped native pin catalog test, LEF/DEF fixture paths are not configured");
        return;
    };
    let lefs = std::env::var_os("ECCDB_CHIPVIEWER_TEST_LEFS")
        .map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
        .expect("ECCDB_CHIPVIEWER_TEST_LEFS must accompany the DEF fixture")
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    let session = BackendSession::open_lef_def(&lefs, &def.to_string_lossy())
        .expect("native LEF/DEF session should open the pin catalog fixture");
    let summary = session.summary();
    let (ids, truncated) = session
        .search_pins(
            1000,
            &|instance, pin| instance.is_empty() && pin == "IN",
            &|| true,
        )
        .unwrap();
    assert!(!truncated);
    let (segments, _) = session
        .search_nets(1000, &|name| name == "IN", &|| true)
        .unwrap();
    let net = session.entity_detail(segments[0]).net;
    let refs = session
        .query_refs(
            &QueryRect {
                ll_x: summary.ll_x,
                ll_y: summary.ll_y,
                ur_x: summary.ur_x,
                ur_y: summary.ur_y,
            },
            &[],
        )
        .records;
    let expected = refs
        .iter()
        .filter(|shape| shape.net == net && matches!(shape.owner_domain, 1 | 2 | 5))
        .map(|shape| shape.id)
        .collect::<BTreeSet<_>>();
    assert_eq!(ids.into_iter().collect::<BTreeSet<_>>(), expected);
}

#[test]
fn native_render_projects_placed_instance_master_pin_geometry() {
    let Some(def) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_DEF") else {
        eprintln!("skipped LEF/DEF pin projection test, fixture paths are not configured");
        return;
    };
    let lefs = std::env::var_os("ECCDB_CHIPVIEWER_TEST_LEFS")
        .map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
        .or_else(|| std::env::var_os("ECCDB_CHIPVIEWER_TEST_LEF").map(|path| vec![path.into()]))
        .expect("ECCDB_CHIPVIEWER_TEST_LEF or ECCDB_CHIPVIEWER_TEST_LEFS must be configured")
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    let session = BackendSession::open_lef_def(&lefs, &def.to_string_lossy())
        .expect("native LEF/DEF session should open the pin fixture");
    let rect = QueryRect {
        ll_x: 900,
        ll_y: 300,
        ur_x: 2200,
        ur_y: 700,
    };

    let is_instance_pin = |category, owner| category == 8 && owner == 7;
    assert!(!session
        .query_refs(&rect, &[])
        .records
        .iter()
        .any(|shape| { is_instance_pin(shape.drawing_category, shape.owner_domain) }));
    assert!(!session
        .query_render(&rect, &[])
        .primitives
        .iter()
        .any(|shape| { is_instance_pin(shape.drawing_category, shape.owner_domain) }));
    let (ids, truncated) = session
        .search_pins(
            1000,
            &|instance, pin| instance == "U0" && pin == "A",
            &|| true,
        )
        .unwrap();
    assert!(!truncated);
    assert_eq!(ids.len(), 2);
    let overlay = session.render_pin_highlights(&ids);
    assert_eq!(overlay.primitives.len(), 1);
    let pin = &overlay.primitives[0];
    assert!(is_instance_pin(pin.drawing_category, pin.owner_domain));
    let detail = session.entity_detail(pin.entity_id);
    assert!(detail.found);
    assert_eq!(detail.owner_name, "U0/A");
    assert_eq!(detail.layer, pin.layer);
    assert_eq!(
        (detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y),
        (1000, 400, 1100, 600)
    );
    let (segments, _) = session
        .search_nets(1000, &|name| name == "IN", &|| true)
        .unwrap();
    assert_eq!(detail.net, session.entity_detail(segments[0]).net);
    assert_eq!(
        overlay
            .vertices
            .iter()
            .map(|point| (point.x, point.y))
            .collect::<Vec<_>>(),
        [(1000, 400), (1100, 400), (1100, 600), (1000, 600)]
    );
    let picked = session.hit_test_filtered(1050, 580, 0, &[pin.layer], 1 << 8);
    assert_eq!(session.entity_detail(picked).owner_name, "U0/A");
    assert_eq!(session.render_pin_highlights(&[picked]).primitives.len(), 1);
    let highlighted = session
        .render_highlights(&rect, &[pin.layer], 1 << 8, &[picked], None, 1)
        .unwrap();
    assert_eq!(highlighted.primitives.len(), 1);
    assert_eq!(highlighted.primitives[0].entity_id, picked);
    assert!(session
        .render_highlights(&rect, &[u64::MAX - 1], 1 << 8, &[picked], None, 1)
        .unwrap()
        .primitives
        .is_empty());
    assert_ne!(
        session.hit_test_filtered(1050, 580, 0, &[], !(1 << 8)),
        picked
    );
    assert_ne!(
        session.hit_test_filtered(1050, 580, 0, &[u64::MAX - 1], 1 << 8),
        picked
    );
    let route = ids.iter().copied().find(|id| *id != pin.entity_id).unwrap();
    let route_detail = session.entity_detail(route);
    assert!(route_detail.found);
    assert_eq!(route_detail.net, detail.net);
}

#[test]
fn clock_tree_layout_queries_return_native_net_and_endpoint_geometry() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("unrouted_guides.def").to_string_lossy(),
    )
    .unwrap();
    let net_ids = session
        .search_nets(1000, &|name| name == "routed", &|| true)
        .unwrap()
        .0;
    assert!(
        !net_ids.is_empty(),
        "clock-tree edge net resolves to route geometry"
    );
    let pin_ids = session
        .search_instance_pins(
            1000,
            Some("U0"),
            &|name| name == "U0",
            &|instance, pin| instance == "U0" && pin == "A",
            &|| true,
        )
        .unwrap()
        .0;
    assert!(pin_ids
        .iter()
        .any(|id| session.entity_detail(*id).owner_name == "U0/A"));
    let route_ids: BTreeSet<_> = net_ids.into_iter().collect();
    let pin_ids: BTreeSet<_> = pin_ids.into_iter().collect();
    let refs = session
        .query_refs(
            &QueryRect {
                ll_x: 0,
                ll_y: 0,
                ur_x: 8000,
                ur_y: 3000,
            },
            &[],
        )
        .records;
    let returned: BTreeSet<_> = refs.iter().map(|shape| shape.id).collect();
    assert!(route_ids.iter().all(|id| returned.contains(id)));
    let highlights = session.render_pin_highlights(&pin_ids.iter().copied().collect::<Vec<_>>());
    assert!(!highlights.primitives.is_empty());
    let route_bounds: Vec<_> = refs
        .iter()
        .filter(|shape| route_ids.contains(&shape.id))
        .map(|shape| (shape.ll_x, shape.ll_y, shape.ur_x, shape.ur_y))
        .collect();
    assert_eq!(route_bounds, [(450, 1950, 6050, 2050)]);
    let pin_bounds: Vec<_> = pin_ids
        .iter()
        .map(|id| session.entity_detail(*id))
        .filter(|detail| detail.found)
        .map(|detail| (detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y))
        .collect();
    assert_eq!(pin_bounds, [(2100, 1200, 3310, 1760)]);
}

#[test]
fn native_grid_catalog_exports_parameterized_tracks_and_gcells() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("unrouted_guides.def").to_string_lossy(),
    )
    .unwrap();
    let summary = session.summary();
    assert!(summary.dbu_per_micron > 0);
    assert!(summary.master_count > 0);
    assert!(summary.instance_count > 0);
    assert!(summary.net_count > 0);
    assert_eq!(summary.via_count, 1, "V12 is a Technology Via definition");
    assert_eq!(summary.design_via_count, 0);
    assert_eq!(summary.track_grid_count, 2);
    assert_eq!(summary.gcell_grid_count, 2);
    let catalog = session.grid_catalog().unwrap();
    let track = catalog
        .iter()
        .find(|grid| grid.is_track && grid.is_x)
        .unwrap();
    assert_ne!(track.id, u64::MAX);
    assert!(track.has_mask && track.same_mask);
    assert_eq!(track.mask, 1);
    assert_eq!(track.layer_ids.len(), track.layer_names.len());
    assert!(catalog.iter().filter(|grid| !grid.is_track).all(|grid| {
        grid.id != u64::MAX && !grid.has_mask && !grid.same_mask && grid.layer_ids.is_empty()
    }));
    let gcell_y = catalog
        .iter()
        .find(|grid| !grid.is_track && !grid.is_x)
        .unwrap();
    let viewport = QueryRect {
        ll_x: -50,
        ll_y: 900,
        ur_x: 903,
        ur_y: 2050,
    };
    let lines = session
        .query_grid_lines(&viewport, &[track.id, gcell_y.id])
        .unwrap();
    assert_eq!(
        lines
            .iter()
            .map(|line| (line.grid_id, line.x1, line.y1, line.x2, line.y2))
            .collect::<Vec<_>>(),
        [
            (track.id, 200, 900, 200, 2050),
            (track.id, 700, 900, 700, 2050),
            (gcell_y.id, 0, 1000, 903, 1000),
            (gcell_y.id, 0, 2000, 903, 2000),
        ]
    );
    assert!(session.query_grid_lines(&viewport, &[]).unwrap().is_empty());
    let mut grids = catalog
        .into_iter()
        .map(|grid| {
            (
                grid.is_track,
                grid.is_x,
                grid.start,
                grid.step,
                grid.count,
                grid.layer_names,
            )
        })
        .collect::<Vec<_>>();
    grids.sort();
    assert_eq!(
        grids,
        [
            (false, false, 0, 1000, 4, vec![]),
            (false, true, 0, 1000, 9, vec![]),
            (true, false, 150, 500, 6, vec!["M1".to_owned()]),
            (
                true,
                true,
                200,
                500,
                14,
                vec!["M1".to_owned(), "M2".to_owned()]
            ),
        ]
    );
}

#[test]
fn design_diagnostics_counts_logical_connections_and_groups() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("design_diagnostics.def").to_string_lossy(),
    )
    .unwrap();

    let diagnostics = session.design_diagnostics().unwrap();
    assert_eq!(diagnostics.design_name, "design_diagnostics");
    assert_eq!(diagnostics.manufacturing_grid_dbu, 1);
    assert_eq!(diagnostics.connectivity_endpoint_count, 5);
    assert_eq!(diagnostics.group_count, 1);
    assert_eq!(
        diagnostics.design_name,
        session.design_diagnostics().unwrap().design_name
    );
}

#[test]
fn marquee_reports_visible_exact_handles_and_truncation() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("unrouted_guides.def").to_string_lossy(),
    )
    .unwrap();
    let (routes, _) = session
        .search_nets(8, &|name| name == "routed", &|| true)
        .unwrap();
    let route = session.entity_detail(routes[0]);
    let box_ = QueryRect {
        ll_x: 900,
        ll_y: 1980,
        ur_x: 1100,
        ur_y: 2020,
    };
    let (hits, truncated) = session
        .marquee(&box_, &[route.layer], 1 << route.drawing_category, 8)
        .unwrap();
    assert_eq!(hits, routes);
    assert!(!truncated);
    assert_eq!(
        session.marquee(&box_, &[route.layer], 0, 8).unwrap(),
        (vec![], false)
    );
    assert_eq!(
        session
            .marquee(&box_, &[route.layer], 1 << route.drawing_category, 0)
            .unwrap(),
        (vec![], true)
    );
    assert_eq!(
        session
            .marquee(&box_, &[u64::MAX - 1], u32::MAX, 8)
            .unwrap(),
        (vec![], false)
    );
    let box_ = QueryRect {
        ll_x: 2100,
        ll_y: 1200,
        ur_x: 2200,
        ur_y: 1300,
    };
    let (hits, truncated) = session.marquee(&box_, &[0], 1 << 1, 8).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(session.entity_detail(hits[0]).owner_name, "U0");
    assert!(!truncated);
}

#[test]
fn selection_connectivity_queries_only_the_selected_owner() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("design_diagnostics.def").to_string_lossy(),
    )
    .unwrap();
    let (instances, _) = session
        .search_instances(8, &|name| name == "U0" || name == "U1", &|| true)
        .unwrap();
    let connected = *instances
        .iter()
        .find(|id| session.entity_detail(**id).owner_name == "U0")
        .unwrap();
    let disconnected = *instances
        .iter()
        .find(|id| session.entity_detail(**id).owner_name == "U1")
        .unwrap();
    let (pins, _) = session
        .search_instance_pins(
            8,
            Some("U0"),
            &|name| name == "U0",
            &|instance, pin| instance == "U0" && pin == "A",
            &|| true,
        )
        .unwrap();
    let instance_pin = *pins
        .iter()
        .find(|id| session.entity_detail(**id).owner_name == "U0/A")
        .unwrap();
    let io_pin = session.hit_test_filtered(500, 1000, 0, &[], 1 << 8);
    for (id, pin) in [(connected, "A"), (instance_pin, "A"), (io_pin, "IN")] {
        let connections = session.selection_connectivity(id, 1).unwrap();
        assert_eq!(connections.total, 2);
        assert_eq!(connections.endpoints.len(), 1);
        assert_eq!(connections.endpoints[0].pin_name, pin);
        assert_eq!(connections.endpoints[0].net_name, "signal");
        let connections = session.selection_connectivity(id, 6).unwrap();
        assert_eq!(connections.endpoints[1].net_name, "supply");
    }
    for id in [disconnected, u64::MAX] {
        let connections = session.selection_connectivity(id, 6).unwrap();
        assert_eq!(connections.total, 0);
        assert!(connections.endpoints.is_empty());
    }

    let routed = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("unrouted_guides.def").to_string_lossy(),
    )
    .unwrap();
    let (routes, _) = routed
        .search_nets(8, &|name| name == "routed", &|| true)
        .unwrap();
    let connections = routed.selection_connectivity(routes[0], 1).unwrap();
    assert_eq!(connections.total, 2);
    assert_eq!(connections.endpoints.len(), 1);
    assert_eq!(connections.endpoints[0].net_name, "routed");
    assert_eq!(connections.endpoints[0].instance_name, "");
    assert_eq!(
        connections.endpoints[0].net_id,
        routed.entity_detail(routes[0]).net
    );
}

#[test]
fn unrouted_guides_skip_unplaced_instances_and_use_io_via_bounds() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let path = std::env::temp_dir().join(format!(
        "chip-viewer-guide-endpoints-{}.def",
        std::process::id()
    ));
    let source = std::fs::read_to_string(fixture.join("unrouted_guides.def")).unwrap();
    std::fs::write(
        &path,
        source
            .replace(
                "COMPONENTS 1",
                "VIAS 1 ;\n - LOCAL + RECT M1 ( -20 -60 ) ( 20 60 ) ;\nEND VIAS\nCOMPONENTS 2",
            )
            .replace("END COMPONENTS", " - U1 CELL + UNPLACED ;\nEND COMPONENTS")
            .replace("( U0 A ) ( PIN OUT )", "( U0 A ) ( U1 A ) ( PIN OUT )")
            .replace(
                "+ LAYER M1 ( -50 -50 ) ( 50 50 ) + FIXED ( 500 1000 ) N",
                "+ VIA LOCAL MASK 231 ( 0 0 ) + FIXED ( 500 1000 ) W",
            ),
    )
    .unwrap();
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &path.to_string_lossy(),
    )
    .unwrap();
    std::fs::remove_file(path).unwrap();
    let guides = session.unrouted_net_guides().unwrap();
    assert_eq!(guides.len(), 1);
    let guide = &guides[0];
    assert_eq!(guide.net_name, "fly");
    assert_eq!(
        guide
            .pin_centers
            .iter()
            .map(|p| (p.x, p.y))
            .collect::<Vec<_>>(),
        [(500, 1000), (2705, 1480), (6000, 1000)]
    );
    assert_eq!(guide.bounds.ll_x, 440);
    assert_eq!(guide.bounds.ll_y, 950);

    let layer = session
        .layer_catalog()
        .unwrap()
        .into_iter()
        .find(|layer| layer.name == "M1")
        .unwrap();
    let id = session.hit_test_filtered(500, 1000, 0, &[layer.id], 1 << 7);
    let detail = session.entity_detail(id);
    assert_eq!(detail.owner_name, "IN");
    assert_eq!(detail.owner_type, "io_pin_port_shape");
    assert_eq!(detail.owner_local_name, "IN");
    assert_eq!(detail.owner_port, detail.owner);
    assert_ne!(detail.owner_terminal, u64::MAX);
    let (found, truncated) = session
        .search_pins(
            8,
            &|instance, pin| instance.is_empty() && pin == "IN",
            &|| true,
        )
        .unwrap();
    assert_eq!(found, [id]);
    assert!(!truncated);
    assert_eq!(session.clock_endpoint_shapes("", "IN").unwrap(), [id]);
    let pins = session.clock_endpoint_shapes("U0", "A").unwrap();
    assert_eq!(pins.len(), 1);
    let pin = session.entity_detail(pins[0]);
    assert_eq!(pin.owner_name, "U0/A");
    assert_eq!(pin.owner_local_name, "A");
    assert_eq!(pin.owner_type, "instance_pin_port_shape");
    assert_ne!(pin.owner_terminal, u64::MAX);
    assert_eq!(pin.owner_port, u64::MAX);
    let linked = session.clock_net_shapes("fly", 8).unwrap();
    let out = session.clock_endpoint_shapes("", "OUT").unwrap();
    assert_eq!(
        linked.into_iter().collect::<BTreeSet<_>>(),
        BTreeSet::from([id, pins[0], out[0]])
    );
    assert_eq!(session.clock_net_shapes("fly", 1).unwrap().len(), 1);
    assert!(session.clock_net_shapes("fly", 0).unwrap().is_empty());
    assert!(session.clock_net_shapes("missing", 8).unwrap().is_empty());
    assert!(session.clock_endpoint_shapes("U1", "A").unwrap().is_empty());
    assert!(session
        .clock_endpoint_shapes("", "missing")
        .unwrap()
        .is_empty());
    let [via] = detail.vias.as_slice() else {
        panic!("expected one IO Pin Via");
    };
    assert_eq!(via.name, "LOCAL");
    assert!(via.from_design);
    assert_eq!(via.layers, ["M1"]);
    assert_eq!(via.placement_orientation, "R90");
    assert_eq!(via.placement_masks, [2, 3, 1]);
}

#[test]
fn native_unrouted_guides_use_connected_placed_ports() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("unrouted_guides.def").to_string_lossy(),
    )
    .unwrap();
    let guides = session.unrouted_net_guides().unwrap();
    assert_eq!(guides.len(), 1);
    let guide = &guides[0];
    assert_eq!(guide.net_name, "fly");
    assert_eq!(guide.net_kind, "clock");
    assert_eq!(
        guide
            .pin_centers
            .iter()
            .map(|p| (p.x, p.y))
            .collect::<Vec<_>>(),
        [(500, 1000), (2705, 1480), (6000, 1000)]
    );
    assert_eq!((guide.hub.x, guide.hub.y), (3068, 1160));
    assert_eq!(
        (
            guide.bounds.ll_x,
            guide.bounds.ll_y,
            guide.bounds.ur_x,
            guide.bounds.ur_y
        ),
        (450, 950, 6050, 1760)
    );
}

#[test]
fn native_instance_search_returns_placed_instance_and_halo_handles() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("placed_pin.def").to_string_lossy(),
    )
    .unwrap();
    let matches = |name: &str| name == "U_N" || name == "U_UNPLACED";
    let (ids, truncated) = session.search_instances(1000, &matches, &|| true).unwrap();
    assert!(!truncated);
    assert_eq!(ids.len(), 2);
    assert_eq!(
        ids.iter()
            .map(|id| {
                let detail = session.entity_detail(*id);
                assert!(detail.found);
                assert_eq!(detail.owner_name, "U_N");
                [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y]
            })
            .collect::<Vec<_>>(),
        [[1000, 1000, 3000, 2000], [900, 800, 3300, 2400]]
    );
    assert_eq!(
        session.search_instances(1, &matches, &|| true).unwrap(),
        (vec![ids[0]], true)
    );
    assert_eq!(
        session.search_instances(1000, &matches, &|| false).unwrap(),
        (vec![], false)
    );
}

#[test]
fn native_all_search_combines_shape_owners_and_honors_bounds() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("unrouted_guides.def").to_string_lossy(),
    )
    .unwrap();

    let matches = |name: &str| matches!(name, "U0" | "IN" | "routed");
    let (ids, truncated) = session.search_all(10, &matches, &|| true).unwrap();
    assert!(!truncated);
    let mut categories = ids
        .iter()
        .map(|id| {
            let detail = session.entity_detail(*id);
            assert!(detail.found);
            detail.drawing_category
        })
        .collect::<Vec<_>>();
    categories.sort_unstable();
    assert_eq!(categories, [1, 4, 8]);
    let routed = ids
        .iter()
        .copied()
        .find(|id| session.entity_detail(*id).drawing_category == 4)
        .unwrap();
    let layer = session.entity_detail(routed).layer;
    assert!(
        session
            .visible_entity_detail(routed, &[layer], 1 << 4)
            .found
    );
    assert!(!session.visible_entity_detail(routed, &[], u32::MAX).found);
    assert!(
        !session
            .visible_entity_detail(routed, &[layer], 1 << 8)
            .found
    );
    assert!(
        !session
            .visible_entity_detail(u64::MAX, &[layer], u32::MAX)
            .found
    );

    let (limited, truncated) = session.search_all(2, &matches, &|| true).unwrap();
    assert_eq!(limited.len(), 2);
    assert!(limited.iter().all(|id| ids.contains(id)));
    assert!(truncated);
    assert_eq!(
        session.search_all(10, &matches, &|| false).unwrap(),
        (vec![], false)
    );

    let layers = session.layer_catalog().unwrap();
    let m1 = layers.iter().find(|layer| layer.name == "M1").unwrap();
    assert_eq!(m1.drawing_category_mask, (1 << 4) | (1 << 8));
    assert!(layers
        .iter()
        .filter(|layer| layer.name != "M1")
        .all(|layer| layer.drawing_category_mask == 0));
}

#[test]
fn native_group_search_returns_members_halos_and_region_once() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("group_search.def").to_string_lossy(),
    )
    .unwrap();
    let (ids, truncated) = session
        .search_groups(1000, &|name| name == "pair" || name == "overlap", &|| true)
        .unwrap();
    assert!(!truncated);
    assert_eq!(ids.len(), 4);
    let mut bounds = ids
        .iter()
        .map(|id| {
            let detail = session.entity_detail(*id);
            assert!(detail.found);
            [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y]
        })
        .collect::<Vec<_>>();
    bounds.sort_unstable();
    assert_eq!(
        bounds,
        [
            [1500, 500, 7500, 3000],
            [1900, 800, 4300, 2400],
            [2000, 1000, 4000, 2000],
            [5000, 1000, 7000, 2000],
        ]
    );
    let (limited, truncated) = session.search_groups(2, &|_| true, &|| true).unwrap();
    assert!(truncated);
    assert_eq!(limited.len(), 2);
    assert!(limited.windows(2).all(|pair| pair[0] < pair[1]));
    assert!(limited.iter().all(|id| ids.contains(id)));
    for (limit, matches, current) in [(0, true, true), (1000, false, true), (1000, true, false)] {
        let result = session
            .search_groups(limit, &|_| matches, &|| current)
            .unwrap();
        assert!(result.0.is_empty());
        assert_eq!(result.1, limit == 0 && matches && current);
    }
    assert_eq!(
        session
            .search_groups(1000, &|name| name == "missing", &|| true)
            .unwrap(),
        (vec![], false)
    );
}

#[test]
fn routed_via_array_details_preserve_mask_orientation_and_source_identity() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let path =
        std::env::temp_dir().join(format!("chip-viewer-via-array-{}.def", std::process::id()));
    let source = std::fs::read_to_string(fixture.join("bus_search.def")).unwrap();
    std::fs::write(
        &path,
        source.replace("END DESIGN", "SPECIALNETS 1 ;\n - BUS[0] + USE POWER + ROUTED M1 20 + SHAPE STRIPE ( 7000 7000 ) ( 7500 7000 ) MASK 123 V12 W DO 2 BY 3 STEP 200 300 ;\nEND SPECIALNETS\nEND DESIGN"),
    ).unwrap();
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &path.to_string_lossy(),
    )
    .unwrap();
    std::fs::remove_file(path).unwrap();
    let layers = session.layer_catalog().unwrap();
    let ids: Vec<_> = layers.iter().map(|layer| layer.id).collect();
    let area = QueryRect {
        ll_x: 7400,
        ll_y: 6900,
        ur_x: 8000,
        ur_y: 7800,
    };
    let batch = session.query_render_filtered(&area, &ids, 1 << 7);
    let mut counts = std::collections::BTreeMap::new();
    let mut sources = BTreeSet::new();
    for part in &batch.primitives {
        *counts.entry(part.layer).or_insert(0) += 1;
        sources.insert(part.entity_id);
    }
    assert_eq!(counts.len(), 3);
    assert!(counts.values().all(|&count| count == 6), "{counts:?}");
    assert_eq!(sources.len(), 1);
    let id = *sources.first().unwrap();
    let detail = session.entity_detail(id);
    assert_eq!(detail.route.status, "ROUTED");
    assert!(detail.route.has_width);
    assert_eq!(detail.route.width, 20);
    assert_eq!(detail.route.shape, "STRIPE");
    let handles = session.clock_net_shapes("BUS[0]", 32).unwrap();
    assert!(
        handles.contains(&id),
        "include the special-net Via under the shared name"
    );
    let regular = session.timing_net_geometry("BUS[0]", 32).unwrap();
    assert!(!regular.shapes.is_empty());
    assert!(regular
        .shapes
        .iter()
        .all(|shape| handles.contains(&shape.entity_id)));
    assert_eq!(
        handles.len(),
        handles.iter().copied().collect::<BTreeSet<_>>().len()
    );
    let [via] = detail.vias.as_slice() else {
        panic!("expected one via placement");
    };
    assert_eq!(via.name, "V12");
    assert_eq!(via.placement_orientation, "R90");
    assert_eq!(via.placement_masks, [1, 2, 3]);
    assert_eq!((via.array_rows, via.array_columns), (3, 2));
    assert_eq!(via.array_step, [200, 300]);
    for layer in ids {
        assert_eq!(
            session.hit_test_filtered(7500, 7000, 0, &[layer], 1 << 7),
            id
        );
    }
}

#[test]
fn native_pin_components_keep_their_own_via_definition() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("placed_pin.def").to_string_lossy(),
    )
    .unwrap();
    let layers = session.layer_catalog().unwrap();
    let ids: Vec<_> = layers.iter().map(|layer| layer.id).collect();
    let batch = session
        .query_instance_details(
            &QueryRect {
                ll_x: 1000,
                ll_y: 1000,
                ur_x: 3000,
                ur_y: 2000,
            },
            &ids,
            1 << 8,
            200,
        )
        .unwrap();
    let cut_layer = layers.iter().find(|layer| layer.name == "V1").unwrap().id;
    let mut snap_request = chip_view_backend::RulerSnapRequest {
        anchor: chip_view_backend::RenderVertex { x: 2200, y: 1700 },
        pointer: chip_view_backend::RenderVertex { x: 2232, y: 1700 },
        radius: 5,
        include_design: true,
    };
    let snap = session
        .snap_ruler(&snap_request, &[cut_layer], 1 << 8, Some(&batch), &[])
        .unwrap();
    assert!(snap.found);
    assert_eq!((snap.point.x, snap.point.y), (2230, 1700));

    let hidden = session
        .snap_ruler(&snap_request, &[cut_layer], 1 << 8, None, &[])
        .unwrap();
    assert!(!hidden.found);

    snap_request.include_design = false;
    let report = QueryRect {
        ll_x: 2234,
        ll_y: 1680,
        ur_x: 2250,
        ur_y: 1720,
    };
    let snapped_to_report = session
        .snap_ruler(&snap_request, &[cut_layer], 1 << 8, Some(&batch), &[report])
        .unwrap();
    assert!(snapped_to_report.found);
    assert_eq!(
        (snapped_to_report.point.x, snapped_to_report.point.y),
        (2234, 1700)
    );

    let mut via_parts = 0;
    let mut plain_parts = 0;
    for part in batch.primitives {
        let detail = session.entity_detail(part.entity_id);
        assert!(detail.found);
        assert_eq!(detail.owner_name, "U_N/A");
        let points = &batch.vertices[part.first_vertex as usize..][..part.vertex_count as usize];
        let [min_x, max_x, min_y, max_y] = points.iter().fold(
            [i32::MAX, i32::MIN, i32::MAX, i32::MIN],
            |[lx, hx, ly, hy], p| [lx.min(p.x), hx.max(p.x), ly.min(p.y), hy.max(p.y)],
        );
        if (min_x + max_x, min_y + max_y) == (4500, 3400) {
            assert_eq!(detail.vias.len(), 1);
            assert_eq!(detail.vias[0].name, "V12");
            via_parts += 1;
            assert_eq!(detail.vias[0].placement_orientation, "R0");
        } else {
            assert!(detail.vias.is_empty());
            plain_parts += 1;
        }
    }
    assert_eq!((via_parts, plain_parts), (3, 2));
    let picked = session.hit_test_filtered(2250, 1700, 0, &[cut_layer], 1 << 8);
    let detail = session.entity_detail(picked);
    assert!(detail.found);
    assert_eq!(detail.owner_name, "U_N/A");
    assert_eq!(detail.vias.len(), 1);
    assert_eq!(detail.vias[0].name, "V12");
}

#[test]
fn native_pin_highlights_transform_ports_and_vias_in_all_def_orientations() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("placed_pin.def").to_string_lossy(),
    )
    .expect("open the placed-pin LEF/DEF fixture");
    let layers = session.layer_catalog().unwrap();
    assert_eq!(layers.len(), 3);
    assert_eq!(
        layers
            .iter()
            .map(|layer| (layer.name.as_str(), layer.layer_type.as_str(), layer.order))
            .collect::<Vec<_>>(),
        [("M1", "routing", 0), ("V1", "cut", 1), ("M2", "routing", 2)]
    );
    assert_eq!(layers[0].direction, "horizontal");
    assert_eq!(layers[2].direction, "vertical");
    assert_eq!(
        (layers[0].width, layers[0].pitch_x, layers[0].pitch_y),
        (100, 200, 200)
    );
    assert!(layers.iter().all(|layer| layer.min_spacing == 100));
    assert!(layers.iter().all(|layer| layer.shape_count == 0));
    let (all, truncated) = session
        .search_pins(8, &|_, pin| pin == "A", &|| true)
        .unwrap();
    assert_eq!(all.len(), 8, "the unplaced instance is excluded");
    assert!(!truncated);
    let (limited, truncated) = session.search_pins(2, &|_, _| true, &|| true).unwrap();
    assert_eq!(limited.len(), 2);
    assert!(truncated);
    let checks = std::cell::Cell::new(0);
    let (cancelled, _) = session
        .search_pins(8, &|_, _| true, &|| {
            checks.set(checks.get() + 1);
            checks.get() < 3
        })
        .unwrap();
    assert!(cancelled.is_empty());
    assert_eq!(checks.get(), 3);

    let expected = [
        (
            "U_N",
            [1100, 1200, 1300, 1500],
            [2250, 1700],
            [1600, 1200, 1900, 1400],
        ),
        (
            "U_S",
            [5700, 1500, 5900, 1800],
            [4750, 1300],
            [5100, 1600, 5400, 1800],
        ),
        (
            "U_E",
            [7200, 2700, 7500, 2900],
            [7700, 1750],
            [7200, 2100, 7400, 2400],
        ),
        (
            "U_W",
            [10500, 1100, 10800, 1300],
            [10300, 2250],
            [10600, 1600, 10800, 1900],
        ),
        (
            "U_FN",
            [14700, 1200, 14900, 1500],
            [13750, 1700],
            [14100, 1200, 14400, 1400],
        ),
        (
            "U_FS",
            [16100, 1500, 16300, 1800],
            [17250, 1300],
            [16600, 1600, 16900, 1800],
        ),
        (
            "U_FE",
            [19500, 2700, 19800, 2900],
            [19300, 1750],
            [19600, 2100, 19800, 2400],
        ),
        (
            "U_FW",
            [22200, 1100, 22500, 1300],
            [22700, 2250],
            [22200, 1600, 22400, 1900],
        ),
    ];
    let mut ids = BTreeSet::new();
    for (name, rect, [via_x, via_y], polygon) in expected {
        let (matches, truncated) = session
            .search_pins(2, &|instance, pin| instance == name && pin == "A", &|| true)
            .unwrap();
        assert!(!truncated);
        let [id] = matches.as_slice() else {
            panic!("expected one logical pin handle for {name}/A");
        };
        assert!(ids.insert(*id), "instance highlights need distinct handles");
        assert!(all.contains(id), "handle stays stable across searches");
        let batch = session.render_pin_highlights(&[*id]);
        let mut shapes = Vec::new();
        let mut via_layers = BTreeSet::new();
        for shape in &batch.primitives {
            assert_eq!(shape.entity_id, *id);
            let points = &batch.vertices
                [shape.first_vertex as usize..(shape.first_vertex + shape.vertex_count) as usize];
            let bounds = points.iter().fold(
                [i32::MAX, i32::MAX, i32::MIN, i32::MIN],
                |[lx, ly, ux, uy], p| [lx.min(p.x), ly.min(p.y), ux.max(p.x), uy.max(p.y)],
            );
            if (bounds[0] + bounds[2], bounds[1] + bounds[3]) == (2 * via_x, 2 * via_y) {
                via_layers.insert(shape.layer);
            }
            shapes.push((shape.kind, bounds));
        }
        shapes.sort_unstable();
        let mut expected_shapes = vec![(2, rect), (3, polygon)];
        for half_width in [20, 40, 60] {
            expected_shapes.push((
                2,
                [
                    via_x - half_width,
                    via_y - half_width,
                    via_x + half_width,
                    via_y + half_width,
                ],
            ));
        }
        expected_shapes.sort_unstable();
        assert_eq!(shapes, expected_shapes, "{name}/A");
        assert_eq!(via_layers.len(), 3, "{name}/A");

        let detail = session.entity_detail(*id);
        assert!(detail.found);
        assert_eq!(detail.owner_name, format!("{name}/A"));
        let union = shapes.iter().fold(
            [i32::MAX, i32::MAX, i32::MIN, i32::MIN],
            |[lx, ly, ux, uy], (_, [x0, y0, x1, y1])| {
                [lx.min(*x0), ly.min(*y0), ux.max(*x1), uy.max(*y1)]
            },
        );
        assert_eq!([detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y], union);
        assert_eq!(detail.layer, u64::MAX, "multi-layer aggregate");
    }
}
#[test]
fn csv_map_preserves_unlocated_values_and_layout_only_cells() {
    use chip_view_backend::map_grid::read_csv_map;

    let values = b"\xef\xbb\xbf\"+1.25\",nan,3\r\n\r\n-2,,inf\r\n";
    let layout = b"pixel_col,uy,ly,pixel_row,lx,ux,extra\r\n\
        0,10,0,0,-10,0,\"a,b\"\r\n\
        0,20,10,0,-10,0,\"last\"\" one\"\r\n\
        4,10,0,6,0,10,extra\r\n";
    let grid = read_csv_map(values, layout, br#"{"schema":"ecos.power.geometry.v1"}"#).unwrap();
    assert_eq!((grid.rows, grid.columns), (2, 3));
    assert_eq!((grid.minimum, grid.maximum), (-2.0, 3.0));
    assert!(grid.power);
    assert_eq!(grid.matched_instances, 1);
    assert_eq!(grid.values[2], 3.0);
    assert!(grid.values[1].is_nan() && grid.values[5].is_nan());
    assert_eq!(grid.layout.len(), 2);
    assert_eq!(grid.layout[0].bounds, [-10, 10, 0, 20]);
    assert_eq!((grid.layout[1].row, grid.layout[1].column), (6, 4));
    let ragged = read_csv_map(b"1,2\n3\n", layout, b"")
        .err()
        .expect("ragged CSV must fail");
    assert!(ragged.to_string().contains("expected 2"));
}

#[test]
fn csv_map_accepts_decimal_exponents_and_rejects_partial_numbers() {
    use chip_view_backend::map_grid::read_csv_map;

    let layout = b"pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,1,1\n";
    let grid = read_csv_map(b" +1.25e-2 ,-1e-5555,1e9999\n", layout, b"").unwrap();
    assert_eq!(grid.values[0], 0.0125);
    assert_eq!(grid.values[1], 0.0);
    assert!(grid.values[2].is_nan());
    for invalid in ["0xAp4", "1e", "12z", "+-1", "--2", "1.0.1", "1\0"] {
        let values = format!("1,{invalid}\n");
        let error = read_csv_map(values.as_bytes(), layout, b"")
            .err()
            .expect("invalid number must fail");
        assert!(error.contains("row 1, column 2"), "{invalid:?}: {error}");
    }
}

#[test]
fn map_spatial_query_preserves_overlap_order_and_ir_boundaries() {
    use chip_view_backend::map_grid::{build_map_spatial_index, CsvMapCell};

    let cells = [
        CsvMapCell {
            row: 1,
            column: 0,
            bounds: [10, 0, 20, 10],
        },
        CsvMapCell {
            row: 0,
            column: 0,
            bounds: [0, 0, 10, 10],
        },
        CsvMapCell {
            row: 3,
            column: 4,
            bounds: [100, 100, 110, 110],
        },
    ];
    let grid = build_map_spatial_index(&cells, 2, 1, false);
    let ir = build_map_spatial_index(&cells, 2, 1, true);
    let on_edge = grid.pick(10, 5);
    assert!(on_edge.found && (on_edge.row, on_edge.column) == (0, 0));
    let on_edge = ir.pick(10, 5);
    assert!(on_edge.found && (on_edge.row, on_edge.column) == (1, 0));
    assert!(!ir.pick(20, 5).found);
    assert!(!grid.pick(30, 5).found);
    let layout_only = grid.pick(105, 105);
    assert!(layout_only.found && (layout_only.row, layout_only.column) == (3, 4));
}
#[cfg(unix)]
#[test]
fn csv_map_catalog_preserves_paths_and_isolates_invalid_categories() {
    use chip_view_backend::map_grid::discover_csv_maps;
    use std::os::unix::{ffi::OsStrExt, fs::symlink};

    let fixture = std::env::temp_dir().join(format!("cv-map-catalog-{}", std::process::id()));
    std::fs::create_dir(&fixture).unwrap();
    let root = fixture.join("maps");
    std::fs::create_dir(&root).unwrap();
    for name in ["z_map", "A_MAP", "power_map", "empty_map"] {
        std::fs::create_dir(root.join(name)).unwrap();
    }
    for name in ["Zulu.csv", "alpha.CSV", "LAYOUT.CSV", "layout.csv"] {
        std::fs::write(root.join("A_MAP").join(name), "").unwrap();
    }
    let invalid_utf8 = std::ffi::OsStr::from_bytes(b"raw-\xff.csv");
    std::fs::write(root.join("z_map").join(invalid_utf8), "").unwrap();
    std::fs::write(fixture.join("external.csv"), "").unwrap();
    symlink(
        fixture.join("external.csv"),
        root.join("power_map/total_power_w.csv"),
    )
    .unwrap();
    symlink(root.join("A_MAP"), root.join("alias_map")).unwrap();

    let result = discover_csv_maps(&root).unwrap();
    assert_eq!(result.warnings.len(), 1);
    assert!(result.warnings[0].contains("escapes"));
    assert_eq!(result.categories.len(), 2);
    let first = &result.categories[0];
    assert_eq!(first.name, b"A_MAP");
    assert!(first.has_layout);
    assert_eq!(
        first
            .files
            .iter()
            .map(|file| file.name.as_slice())
            .collect::<Vec<_>>(),
        [b"alpha.CSV".as_slice(), b"Zulu.csv".as_slice()]
    );
    let second = &result.categories[1];
    assert_eq!(second.name, b"z_map");
    assert!(!second.has_layout);
    assert_eq!(second.files.len(), 1);
    assert_eq!(second.files[0].name, invalid_utf8.as_bytes());
    std::fs::remove_dir_all(fixture).unwrap();
}
#[test]
fn display_map_catalog_resolves_keys_before_building_viewer_and_replay_groups() {
    use chip_view_backend::map_grid::{
        group_display_maps, merge_display_catalog, DisplayCatalogAsset,
    };
    let asset =
        |key: &str, kind: &str, group: &str, label: &str, layer: &str, dbu| DisplayCatalogAsset {
            key: key.into(),
            kind: kind.into(),
            group: group.into(),
            label: label.into(),
            layer: layer.into(),
            has_units: true,
            dbu_per_micron: dbu,
        };
    let mut sources = vec![
        asset("density", "map", "OLD", "old", "", 1000),
        asset("drc", "drc", "drc", "Checks", "", 1000),
        asset("density", "map", "PLACEMENT", "preferred", "", 1000),
        asset("rcx", "rcx", "rcx", "Parasitics", "", 1000),
        asset("ground", "ir", "VSS", "Ground", "M1", 1000),
    ];
    assert_eq!(
        merge_display_catalog(&sources, Some(1000)).unwrap(),
        vec![2, 1, 4, 3]
    );
    let viewer = group_display_maps(&sources[1..], false, true);
    assert_eq!(
        viewer.iter().map(|g| g.label.as_str()).collect::<Vec<_>>(),
        ["PLACEMENT", "Parasitic extraction", "VSS"]
    );
    assert_eq!(viewer[2].items[0].label, "Ground · M1 [mV]");
    let replay = group_display_maps(&sources[1..], true, false);
    assert_eq!(replay.len(), 1);
    assert_eq!(replay[0].items[0].label, "preferred");
    sources[0].dbu_per_micron = 2000;
    assert!(merge_display_catalog(&sources, Some(1000)).is_err());
}
