use chip_view_backend::{BackendSession, EntityDetail, QueryRect};
use std::path::PathBuf;

struct Fixture {
    directory: PathBuf,
    session: BackendSession,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        let directory = std::env::temp_dir().join(format!(
            "cv-wire-edit-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&directory).unwrap();
        let source = std::fs::read_to_string(fixtures.join("bus_search.def"))
            .unwrap()
            .replace("PINS 2 ;", "COMPONENTS 1 ;\n - U_PIN CELL + PLACED ( 500 3700 ) N ;\nEND COMPONENTS\nPINS 2 ;")
            .replace("NETS 6 ;", "NETS 7 ;\n - ELBOW ( U_PIN A ) + USE SIGNAL + ROUTED M1 ( 700 4000 ) ( 1800 4000 ) ( 1800 4500 ) ;")
            .replace("- other + USE SIGNAL + ROUTED", "- other + USE SIGNAL + FIXED")
            .replace(
                "- u/LOCAL[0] + USE SIGNAL + ROUTED",
                "- u/LOCAL[0] + USE SIGNAL + COVER",
            )
            .replace(
                "END DESIGN",
                "SPECIALNETS 2 ;\n - VDD + USE POWER + ROUTED M1 20 + SHAPE STRIPE ( 7000 7000 ) ( 7500 7000 ) MASK 123 V12 W DO 2 BY 3 STEP 200 300 ;\n - VSS_EDGE + USE GROUND + ROUTED M1 20 ( 7000 8000 ) VNEG N DO 2 BY 1 STEP 200 0 ;\nEND SPECIALNETS\nEND DESIGN",
            );
        let source = if name == "obstructions" {
            source.replace("NETS 7 ;", "BLOCKAGES 1 ;\n - LAYER M1 RECT ( 4000 6450 ) ( 5000 6550 ) ;\nEND BLOCKAGES\nNETS 7 ;")
        } else {
            source
        };
        let def = directory.join("source.def");
        std::fs::write(&def, source).unwrap();
        let lef = directory.join("source.lef");
        let library = std::fs::read_to_string(fixtures.join("placed_pin.lef"))
            .unwrap()
            .replace(
                "MACRO CELL",
                "VIA VNEG DEFAULT\n LAYER M1 ;\n RECT -1.0 -1.0 -0.8 -0.8 ;\n LAYER V1 ;\n RECT -0.98 -0.98 -0.82 -0.82 ;\n LAYER M2 ;\n RECT -1.0 -1.0 -0.8 -0.8 ;\nEND VNEG\nMACRO CELL",
            );
        let library = if name == "obstructions" {
            library.replace(
                "END CELL",
                "OBS\n LAYER M1 ;\n RECT 0.8 0.8 1.0 0.9 ;\nEND\nEND CELL",
            )
        } else {
            library
        };
        std::fs::write(&lef, library).unwrap();
        let session = BackendSession::open_lef_def(
            &[lef.to_string_lossy().into_owned()],
            &def.to_string_lossy(),
        )
        .unwrap();
        Self { directory, session }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

fn source(session: &BackendSession, net: &str, kind: u8) -> u64 {
    session
        .clock_net_shapes(net, 64)
        .unwrap()
        .into_iter()
        .find(|id| session.entity_detail(*id).kind == kind)
        .unwrap()
}

fn bounds(detail: &EntityDetail) -> [i32; 4] {
    [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y]
}

fn rect_bounds(rect: &QueryRect) -> [i32; 4] {
    [rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y]
}

fn metadata(detail: &EntityDetail) -> serde_json::Value {
    serde_json::json!({
        "source": [detail.entity_id, detail.owner, detail.net, detail.wire, detail.layer],
        "kind": detail.kind,
        "flags": detail.flags,
        "source_path": detail.source_path,
        "route": {
            "status": detail.route.status,
            "shield": detail.route.shield_net,
            "has_width": detail.route.has_width,
            "width": detail.route.width,
            "has_mask": detail.route.has_mask,
            "mask": detail.route.mask,
            "taper": detail.route.taper,
            "taper_rule": detail.route.taper_rule,
            "shape": detail.route.shape,
            "has_style": detail.route.has_style,
            "style": detail.route.style,
        },
        "vias": detail.vias.iter().map(|via| serde_json::json!({
            "name": via.name,
            "design": via.from_design,
            "layers": via.layers,
            "orientation": via.placement_orientation,
            "masks": via.placement_masks,
            "rows": via.array_rows,
            "columns": via.array_columns,
            "step": via.array_step,
        })).collect::<Vec<_>>()
    })
}

#[test]
fn segment_preview_is_read_only_and_discard_restores_the_source_and_index() {
    let fixture = Fixture::new("discard");
    let session = &fixture.session;
    let id = source(session, "FALLBACK", 1);
    let before = session.entity_detail(id);
    let initial = bounds(&before);
    assert_eq!(initial, [3950, 5950, 6050, 6050]);
    let revision = session.revision();
    let epoch = session.geometry_epoch();
    let preview = session
        .preview_route_translation(revision, id, -3000, 500)
        .unwrap();
    assert_eq!(rect_bounds(&preview), [950, 6450, 3050, 6550]);
    assert_eq!(session.revision(), revision);
    assert_eq!(session.geometry_epoch(), epoch);
    assert_eq!(bounds(&session.entity_detail(id)), initial);

    let layers: Vec<_> = session
        .layer_catalog()
        .unwrap()
        .iter()
        .map(|l| l.id)
        .collect();
    let old_area = QueryRect {
        ll_x: 3900,
        ll_y: 5900,
        ur_x: 6100,
        ur_y: 6100,
    };
    assert!(session
        .query_refs(&old_area, &layers)
        .records
        .iter()
        .any(|s| s.id == id));
    let changed = session
        .apply_route_translation(revision, id, -3000, 500)
        .unwrap();
    assert!(changed > revision);
    assert!(session.geometry_epoch() > epoch);
    let after = session.entity_detail(id);
    assert_eq!(bounds(&after), [950, 6450, 3050, 6550]);
    assert_eq!(metadata(&after), metadata(&before));
    assert!(!session
        .query_refs(&old_area, &layers)
        .records
        .iter()
        .any(|s| s.id == id));
    assert!(session
        .query_refs(&preview, &layers)
        .records
        .iter()
        .any(|s| s.id == id));
    assert!(session
        .preview_route_translation(revision, id, 1, 0)
        .is_err());
    assert!(session.apply_route_translation(revision, id, 1, 0).is_err());
    assert_eq!(session.revision(), changed);

    session.discard_placements(changed).unwrap();
    assert_eq!(bounds(&session.entity_detail(id)), initial);
    assert_eq!(metadata(&session.entity_detail(id)), metadata(&before));
    assert!(session
        .query_refs(&old_area, &layers)
        .records
        .iter()
        .any(|s| s.id == id));
}

#[test]
fn regular_and_pdn_segments_and_vias_keep_metadata_and_survive_save_reopen() {
    let fixture = Fixture::new("save");
    let session = &fixture.session;
    let mut expected = Vec::new();
    for (name, kind) in [("BUS[0]", 1), ("BUS[0]", 2), ("VDD", 1), ("VDD", 2)] {
        let id = source(session, name, kind);
        let before = session.entity_detail(id);
        let preview = session
            .preview_route_translation(session.revision(), id, 20, 0)
            .unwrap();
        session
            .apply_route_translation(session.revision(), id, 20, 0)
            .unwrap();
        let after = session.entity_detail(id);
        assert_eq!(metadata(&after), metadata(&before));
        assert_eq!(bounds(&after), rect_bounds(&preview));
        expected.push((id, bounds(&after), metadata(&after)));
    }
    let destination = fixture.directory.join("saved");
    session
        .save_placement_snapshot(session.revision(), &destination.to_string_lossy())
        .unwrap();
    let domain = |name: &str| destination.join(name).to_string_lossy().into_owned();
    let reopened = BackendSession::open_binary(
        &domain("tech.edb"),
        &domain("library.edb"),
        &domain("design.edb"),
    )
    .unwrap();
    for (id, saved_bounds, saved_metadata) in expected {
        assert_eq!(bounds(&reopened.entity_detail(id)), saved_bounds);
        assert_eq!(metadata(&reopened.entity_detail(id)), saved_metadata);
        session
            .apply_route_translation(session.revision(), id, -10, 0)
            .unwrap();
        session.discard_placements(session.revision()).unwrap();
        assert_eq!(bounds(&session.entity_detail(id)), saved_bounds);
    }
}

#[test]
fn protected_invalid_and_overflow_edits_leave_source_and_revision_unchanged() {
    let fixture = Fixture::new("reject");
    let session = &fixture.session;
    let movable = source(session, "BUS[0]", 1);
    let revision = session.revision();
    let epoch = session.geometry_epoch();
    let before = bounds(&session.entity_detail(movable));
    for id in [
        source(session, "other", 1),
        source(session, "u/LOCAL[0]", 1),
        u64::MAX,
    ] {
        assert!(session
            .preview_route_translation(revision, id, 10, 20)
            .is_err());
        assert!(session
            .apply_route_translation(revision, id, 10, 20)
            .is_err());
    }
    // The endpoint remains int32, but the route's half-width would overflow.
    for (dx, dy) in [(i32::MAX, 0), (0, i32::MAX - 1000)] {
        assert!(session
            .preview_route_translation(revision, movable, dx, dy)
            .is_err());
        assert!(session
            .apply_route_translation(revision, movable, dx, dy)
            .is_err());
    }
    assert_eq!(
        session
            .apply_route_translation(revision, movable, 0, 0)
            .unwrap(),
        revision
    );
    assert_eq!(session.revision(), revision);
    assert_eq!(session.geometry_epoch(), epoch);
    assert_eq!(bounds(&session.entity_detail(movable)), before);
}

#[test]
fn via_array_origins_must_fit_even_when_the_offset_geometry_bounds_fit() {
    let fixture = Fixture::new("array-overflow");
    let session = &fixture.session;
    let id = source(session, "VSS_EDGE", 2);
    let before = session.entity_detail(id);
    assert_eq!(bounds(&before), [6000, 7000, 6400, 7200]);
    assert_eq!(before.vias[0].array_columns, 2);
    let revision = session.revision();
    let epoch = session.geometry_epoch();
    // The first origin is MAX - 100 and the last is MAX + 100, although
    // all physical rectangles remain strictly below MAX after translation.
    let dx = i32::MAX - 7100;
    assert!(session
        .preview_route_translation(revision, id, dx, 0)
        .is_err());
    assert!(session
        .apply_route_translation(revision, id, dx, 0)
        .is_err());
    assert_eq!(session.revision(), revision);
    assert_eq!(session.geometry_epoch(), epoch);
    assert_eq!(bounds(&session.entity_detail(id)), bounds(&before));
}

#[test]
fn contact_guard_preserves_pins_routes_and_vias_without_publishing_rejections() {
    let fixture = Fixture::new("contacts");
    let session = &fixture.session;
    let revision = session.revision();
    let epoch = session.geometry_epoch();
    for (net, kind, dx, dy, reason) in [
        ("BUS[1]", 1, 100, 100, "disconnect"), // touching a corner is insufficient
        ("BUS[1]", 1, 300, 0, "disconnect"),   // block pin only
        ("BUS[0]", 1, 0, 500, "disconnect"),   // block pin and via
        ("BUS[0]", 2, -1000, 0, "disconnect"), // upper metal
        ("VDD", 1, 0, 500, "disconnect"),
        ("VDD", 2, 900, 500, "disconnect"), // via array
        ("FALLBACK", 1, 0, -1000, "short"),
    ] {
        let id = source(session, net, kind);
        let before = bounds(&session.entity_detail(id));
        let err = session
            .preview_route_translation(revision, id, dx, dy)
            .err()
            .expect("unsafe preview");
        assert!(err.to_string().contains(reason), "{net}: {err}");
        let err = session
            .apply_route_translation(revision, id, dx, dy)
            .unwrap_err();
        assert!(err.to_string().contains(reason), "{net}: {err}");
        assert_eq!(session.revision(), revision);
        assert_eq!(session.geometry_epoch(), epoch);
        assert_eq!(bounds(&session.entity_detail(id)), before);
    }
    assert_eq!(session.discard_placements(revision).unwrap(), revision);
}

#[test]
fn elbow_keeps_both_instance_pin_and_adjacent_segment() {
    let fixture = Fixture::new("elbow");
    let session = &fixture.session;
    let revision = session.revision();
    let shapes = session.clock_net_shapes("ELBOW", 8).unwrap();
    let horizontal = shapes
        .into_iter()
        .find(|id| {
            let shape = session.entity_detail(*id);
            let b = bounds(&shape);
            shape.kind == 1 && b[2] - b[0] > b[3] - b[1]
        })
        .unwrap();
    for dx in [300, -300] {
        // Moving right loses the cell pin; moving left loses the vertical leg.
        let err = session
            .apply_route_translation(revision, horizontal, dx, 0)
            .unwrap_err();
        assert!(err.to_string().contains("disconnect"), "{err}");
        assert_eq!(session.revision(), revision);
    }
    session
        .apply_route_translation(revision, horizontal, 20, 0)
        .unwrap();
}

#[test]
fn routing_blockages_and_placed_obstructions_reject_moves_before_mutation() {
    let fixture = Fixture::new("obstructions");
    let session = &fixture.session;
    let id = source(session, "FALLBACK", 1);
    let revision = session.revision();
    for (x, y, message) in [(0, 500, "blockage"), (-3500, -1400, "obstruction")] {
        let error = session
            .apply_route_translation(revision, id, x, y)
            .unwrap_err();
        assert!(error.to_string().contains(message), "{error}");
        assert!(!session.has_route_changes());
        assert_eq!(session.revision(), revision);
    }
}

#[test]
fn workspace_staging_serializes_with_viewport_reads() {
    let fixture = Fixture::new("stage-read");
    let session = &fixture.session;
    let id = source(session, "FALLBACK", 1);
    let revision = session
        .apply_route_translation(session.revision(), id, 20, 0)
        .unwrap();
    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            barrier.wait();
            for i in 0..32 {
                session
                    .preview_route_translation(revision, id, 1, 0)
                    .unwrap();
                let path = fixture.directory.join(format!("routes-{i}.edb"));
                session
                    .stage_route_snapshot(revision, path.to_str().unwrap())
                    .unwrap();
            }
        });
        barrier.wait();
        let viewport = QueryRect {
            ll_x: 0,
            ll_y: 0,
            ur_x: 10000,
            ur_y: 10000,
        };
        for _ in 0..1000 {
            let _ = session.query_render(&viewport, &[]);
            assert!(!session.is_special_route(id).unwrap());
            assert_eq!(bounds(&session.entity_detail(id)), [3970, 5950, 6070, 6050]);
        }
    });
    assert!(session.has_route_changes());
    assert_eq!(session.revision(), revision);
}
