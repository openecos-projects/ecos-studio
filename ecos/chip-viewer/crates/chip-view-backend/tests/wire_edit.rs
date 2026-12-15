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
            .replace("- other + USE SIGNAL + ROUTED", "- other + USE SIGNAL + FIXED")
            .replace(
                "- u/LOCAL[0] + USE SIGNAL + ROUTED",
                "- u/LOCAL[0] + USE SIGNAL + COVER",
            )
            .replace(
                "END DESIGN",
                "SPECIALNETS 2 ;\n - VDD + USE POWER + ROUTED M1 20 + SHAPE STRIPE ( 7000 7000 ) ( 7500 7000 ) MASK 123 V12 W DO 2 BY 3 STEP 200 300 ;\n - VSS_EDGE + USE GROUND + ROUTED M1 20 ( 7000 8000 ) VNEG N DO 2 BY 1 STEP 200 0 ;\nEND SPECIALNETS\nEND DESIGN",
            );
        let def = directory.join("source.def");
        std::fs::write(&def, source).unwrap();
        let lef = directory.join("source.lef");
        let library = std::fs::read_to_string(fixtures.join("placed_pin.lef"))
            .unwrap()
            .replace(
                "MACRO CELL",
                "VIA VNEG DEFAULT\n LAYER M1 ;\n RECT -1.0 -1.0 -0.8 -0.8 ;\n LAYER V1 ;\n RECT -0.98 -0.98 -0.82 -0.82 ;\n LAYER M2 ;\n RECT -1.0 -1.0 -0.8 -0.8 ;\nEND VNEG\nMACRO CELL",
            );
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
    let id = source(session, "BUS[0]", 1);
    let before = session.entity_detail(id);
    let initial = bounds(&before);
    assert_eq!(initial, [450, 950, 2550, 1050]);
    let revision = session.revision();
    let epoch = session.geometry_epoch();
    let preview = session
        .preview_route_translation(revision, id, 5000, 1000)
        .unwrap();
    assert_eq!(rect_bounds(&preview), [5450, 1950, 7550, 2050]);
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
        ll_x: 400,
        ll_y: 900,
        ur_x: 2600,
        ur_y: 1100,
    };
    assert!(session
        .query_refs(&old_area, &layers)
        .records
        .iter()
        .any(|s| s.id == id));
    let changed = session
        .apply_route_translation(revision, id, 5000, 1000)
        .unwrap();
    assert!(changed > revision);
    assert!(session.geometry_epoch() > epoch);
    let after = session.entity_detail(id);
    assert_eq!(bounds(&after), [5450, 1950, 7550, 2050]);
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
            .preview_route_translation(session.revision(), id, 1000, -500)
            .unwrap();
        session
            .apply_route_translation(session.revision(), id, 1000, -500)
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
            .apply_route_translation(session.revision(), id, 200, 300)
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
