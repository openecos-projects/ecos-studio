use chip_view_backend::{BackendSession, QueryRect, ViewportCancellation};
use std::{collections::BTreeSet, path::PathBuf};

const REGIONS: u32 = 1 << 15;
const OBSTRUCTIONS: u32 = 1 << 12;
const FILLS: u32 = 1 << 14;
const OWNERS: u32 = REGIONS | OBSTRUCTIONS | FILLS;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn open() -> BackendSession {
    BackendSession::open_lef_def(
        &[fixtures().join("placed_pin.lef").to_str().unwrap().into()],
        fixtures().join("owner_geometry.def").to_str().unwrap(),
    )
    .unwrap()
}

fn full() -> QueryRect {
    QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 10000,
        ur_y: 10000,
    }
}

fn owner_records(session: &BackendSession) -> Vec<(u64, u8, u64, [i32; 4])> {
    session
        .query_refs(&full(), &[])
        .records
        .into_iter()
        .filter(|shape| matches!(shape.owner_domain, 8..=10))
        .map(|shape| {
            (
                shape.id,
                shape.owner_domain,
                shape.layer,
                [shape.ll_x, shape.ll_y, shape.ur_x, shape.ur_y],
            )
        })
        .collect()
}

#[test]
fn owner_values_keep_exact_geometry_visibility_and_details() {
    let session = open();
    let layers = session.layer_catalog().unwrap();
    let m1 = layers.iter().find(|layer| layer.name == "M1").unwrap().id;
    let m2 = layers.iter().find(|layer| layer.name == "M2").unwrap().id;
    let batch = session.query_render_filtered(&full(), &[0, m1, m2], OWNERS);
    assert_eq!(batch.primitives.len(), 7);
    let records = owner_records(&session);
    assert_eq!(records.len(), 7);
    // These primitives have owner identity and a session projection; they no
    // longer rely on a persistent geometry-registry row being allocated.
    assert!(records.iter().all(|record| record.0 >> 60 == 7));
    assert_eq!(
        records
            .iter()
            .map(|record| record.0)
            .collect::<BTreeSet<_>>()
            .len(),
        7
    );

    let region = session.hit_test_filtered(200, 200, 0, &[0], REGIONS);
    let region_detail = session.entity_detail(region);
    assert!(region_detail.found);
    assert_eq!(
        (&*region_detail.owner_type, &*region_detail.owner_name),
        ("region", "area")
    );
    assert_eq!(
        [
            region_detail.ll_x,
            region_detail.ll_y,
            region_detail.ur_x,
            region_detail.ur_y
        ],
        [100, 100, 400, 400]
    );
    assert_eq!(
        session.hit_test_filtered(500, 200, 0, &[0], REGIONS),
        u64::MAX
    );
    assert_eq!(
        session.hit_test_filtered(200, 200, 0, &[m1], REGIONS),
        u64::MAX
    );
    assert!(!session.visible_entity_detail(region, &[0], FILLS).found);

    let placement = session.hit_test_filtered(200, 700, 0, &[0], OBSTRUCTIONS);
    let detail = session.entity_detail(placement);
    assert!(detail.found && detail.has_owner_flags);
    assert_eq!(
        (
            &*detail.owner_type,
            &*detail.owner_local_name,
            &*detail.owner_name
        ),
        ("blockage", "placement", "U0")
    );
    assert_ne!(detail.owner_flags & (1 << 1), 0);

    let polygon = session.hit_test_filtered(2050, 1300, 0, &[m1], OBSTRUCTIONS);
    let detail = session.entity_detail(polygon);
    assert!(detail.found);
    assert_eq!(
        (detail.kind, detail.layer, &*detail.owner_local_name),
        (6, m1, "routing")
    );
    assert_eq!(
        session.hit_test_filtered(2300, 1300, 0, &[m1], OBSTRUCTIONS),
        u64::MAX
    );
    assert!(session
        .marquee(
            &QueryRect {
                ll_x: 2250,
                ll_y: 1250,
                ur_x: 2350,
                ur_y: 1350
            },
            &[m1],
            OBSTRUCTIONS,
            10
        )
        .unwrap()
        .0
        .is_empty());
    let geometry = session.render_entities(&[polygon]).unwrap();
    assert_eq!(
        geometry
            .vertices
            .iter()
            .map(|point| [point.x, point.y])
            .collect::<Vec<_>>(),
        [
            [2000, 1000],
            [2400, 1000],
            [2400, 1100],
            [2100, 1100],
            [2100, 1400],
            [2000, 1400]
        ]
    );

    let fill = session.hit_test_filtered(3100, 1100, 0, &[m2], FILLS);
    let detail = session.entity_detail(fill);
    assert!(detail.found);
    assert_eq!(
        (&*detail.owner_type, detail.layer, detail.owner_flags),
        ("fill", m2, 3)
    );
    assert_eq!(
        session
            .probe_owner_shapes("fill", Some(detail.owner))
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        session.hit_test_filtered(3100, 1100, 0, &[m1], FILLS),
        u64::MAX
    );

    let exact = session
        .query_exact_viewport(
            &full(),
            &[0, m1, m2],
            OWNERS,
            100,
            &ViewportCancellation::default(),
        )
        .unwrap()
        .unwrap();
    assert_eq!(exact.primitives.len(), 7);
    let sample = session
        .sample_viewport(
            &full(),
            &[0, m1, m2],
            OWNERS,
            &ViewportCancellation::default(),
        )
        .unwrap();
    assert_eq!(sample.primitives.len(), 7);
    assert_eq!(session.probe_layer_sample(&full(), m2, 10).ids.len(), 2);
}

#[test]
fn region_search_and_replay_survive_native_snapshot_reopen() {
    let session = open();
    let (region_ids, truncated) = session
        .search_all(10, &|name| name == "area", &|| true)
        .unwrap();
    assert!(!truncated);
    assert_eq!(region_ids.len(), 2);
    let (group_ids, truncated) = session
        .search_groups(10, &|name| name == "area_group", &|| true)
        .unwrap();
    assert!(!truncated);
    assert_eq!(group_ids.len(), 3);
    assert!(region_ids.iter().all(|id| group_ids.contains(id)));
    assert_eq!(
        session
            .search_all(1, &|name| name == "area", &|| true)
            .unwrap()
            .1,
        true
    );
    assert_eq!(
        session.search_groups(10, &|_| true, &|| false).unwrap(),
        (vec![], false)
    );
    let replay = session.replay_scene_objects().unwrap();
    for (kind, count) in [("region", 2), ("blockage", 3), ("fill", 2)] {
        assert_eq!(
            replay.values().filter(|object| object.kind == kind).count(),
            count
        );
    }
    assert!(replay
        .values()
        .any(|object| object.kind == "blockage" && object.attributes.contains_key("polygon")));
    let directory = std::env::temp_dir().join(format!("cv-owner-values-{}", std::process::id()));
    std::fs::create_dir(&directory).unwrap();
    let domains = directory.join("domains");
    session
        .save_placement_snapshot(session.revision(), domains.to_str().unwrap())
        .unwrap();
    let path = |name: &str| domains.join(name).to_str().unwrap().to_owned();
    let reopened =
        BackendSession::open_binary(&path("tech.edb"), &path("library.edb"), &path("design.edb"))
            .unwrap();
    assert_eq!(owner_records(&reopened), owner_records(&session));
    assert_eq!(
        reopened
            .search_all(10, &|name| name == "area", &|| true)
            .unwrap()
            .0,
        region_ids
    );
    assert!(reopened
        .replay_scene_objects()
        .unwrap()
        .keys()
        .eq(replay.keys()));
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn hover_tracks_the_outline_and_does_not_mask_visible_routes() {
    let session = BackendSession::open_lef_def(
        &[fixtures().join("placed_pin.lef").to_str().unwrap().into()],
        fixtures().join("unrouted_guides.def").to_str().unwrap(),
    )
    .unwrap();
    let m1 = session
        .layer_catalog()
        .unwrap()
        .into_iter()
        .find(|l| l.name == "M1")
        .unwrap()
        .id;
    let nearest = |x, y, radius, layers: &[u64]| {
        session.nearest_shape_filtered(x, y, radius, layers, u32::MAX)
    };
    let route = nearest(1200, 2000, 10, &[0, m1]).unwrap();
    assert_eq!(route.distance_squared, 0);
    assert_eq!(session.entity_detail(route.entity_id).owner_name, "routed");
    assert!(nearest(1200, 2000, 10, &[0]).is_none());
    assert!(nearest(300, 10, 9, &[0]).is_none());
    assert_eq!(nearest(300, 10, 10, &[0]).unwrap().distance_squared, 100);
    assert_eq!(nearest(-3, -4, 5, &[0]).unwrap().distance_squared, 25);
}

#[test]
fn hover_respects_concave_die_edges() {
    let path = std::env::temp_dir().join(format!("cv-die-hover-{}.def", std::process::id()));
    std::fs::write(
        &path,
        "VERSION 5.8 ;
DESIGN die ;
UNITS DISTANCE MICRONS 1000 ;
DIEAREA ( 0 0 ) ( 6000 0 ) ( 6000 3000 ) ( 3000 3000 ) ( 3000 6000 ) ( 0 6000 ) ;
END DESIGN
",
    )
    .unwrap();
    let session = BackendSession::open_lef_def(
        &[fixtures().join("placed_pin.lef").to_str().unwrap().into()],
        path.to_str().unwrap(),
    )
    .unwrap();
    std::fs::remove_file(path).unwrap();
    let nearest = |x, y| session.nearest_shape_filtered(x, y, 20, &[0], 1 << 13);
    assert_eq!(nearest(3010, 4500).unwrap().distance_squared, 100);
    assert_eq!(nearest(10, 4500).unwrap().distance_squared, 100);
    assert!(nearest(5999, 4500).is_none());
    assert!(nearest(1000, 1000).is_none());
}

#[test]
fn logical_boundaries_and_inline_instance_regions_keep_visibility_and_pick_priority() {
    let session = BackendSession::open_lef_def(
        &[fixtures().join("placed_pin.lef").to_str().unwrap().into()],
        fixtures().join("inline_regions.def").to_str().unwrap(),
    )
    .unwrap();
    let viewport = QueryRect {
        ll_x: 0,
        ll_y: 0,
        ur_x: 20000,
        ur_y: 20000,
    };
    let boundaries = session.query_render_filtered(&viewport, &[0], 1 << 13);
    assert_eq!(boundaries.primitives.len(), 1);
    let die = boundaries.primitives[0].entity_id;
    let detail = session.entity_detail(die);
    assert_eq!(
        (
            detail.kind,
            detail.layer,
            &*detail.owner_type,
            &*detail.owner_name
        ),
        (9, 0, "die", "inline_regions")
    );
    assert_eq!(
        [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y],
        [0, 0, 20000, 20000]
    );
    assert_eq!(
        session.hit_test_filtered(10000, 10000, 0, &[0], 1 << 13),
        die
    );

    let instances = session.query_render_filtered(&viewport, &[0], 1 << 1);
    assert_eq!(instances.primitives.len(), 3);
    let regions: Vec<_> = instances
        .primitives
        .iter()
        .filter(|shape| shape.entity_id >> 60 == 7)
        .collect();
    assert_eq!(regions.len(), 2);
    let inline = session.hit_test_filtered(5100, 5100, 0, &[0], u32::MAX);
    assert_eq!(&*session.entity_detail(inline).owner_name, "U0");
    assert_eq!(inline, regions[0].entity_id);
    let footprint = session.hit_test_filtered(16000, 15500, 0, &[0], u32::MAX);
    assert_eq!(footprint >> 60, 2);
    assert_eq!(
        session.hit_test_filtered(16000, 15500, 0, &[0], 1 << 13),
        die
    );
    assert!(session
        .sample_viewport(
            &viewport,
            &[0],
            (1 << 1) | (1 << 13),
            &ViewportCancellation::default()
        )
        .unwrap()
        .primitives
        .iter()
        .any(|shape| shape.entity_id == inline));
}

#[test]
#[ignore = "requires tests/cpp/owner_fixture_writer built against the current ECCDB library"]
fn net_owned_guides_tracks_and_block_pins_use_native_session_paths() {
    let writer = std::env::var("CHIP_VIEWER_OWNER_FIXTURE_WRITER").unwrap();
    let path = std::env::temp_dir().join(format!("cv-net-owners-{}.eccdb", std::process::id()));
    assert!(std::process::Command::new(writer)
        .arg(&path)
        .status()
        .unwrap()
        .success());
    let session = BackendSession::open_replay_snapshot(path.to_str().unwrap()).unwrap();
    let catalog = session.layer_catalog().unwrap();
    let layer = |name| catalog.iter().find(|layer| layer.name == name).unwrap().id;
    let m1 = layer("M1");
    let m2 = layer("M2");
    let cut = layer("V1");
    let layers = [m1, cut, m2];
    let signal_mask = 1 << 4;
    let clock_mask = 1 << 5;
    let via_mask = 1 << 7;
    let pin_mask = 1 << 8;
    let track_mask = 1 << 10;
    let power_mask = 1 << 16;
    let visible = signal_mask | clock_mask | via_mask | pin_mask | track_mask | power_mask;
    for (mask, count) in [
        (signal_mask, 2),
        (clock_mask, 1),
        (power_mask, 1),
        (track_mask, 3),
        (pin_mask, 2),
        (via_mask, 3),
    ] {
        assert_eq!(
            session
                .query_render_filtered(&full(), &layers, mask)
                .primitives
                .len(),
            count
        );
    }
    let refs = session.query_refs(&full(), &layers);
    assert_eq!(refs.records.len(), 10);
    assert!(refs.records.iter().all(|shape| shape.id >> 60 == 7));
    let guide = session.hit_test_filtered(50, 50, 0, &[m1], signal_mask);
    let detail = session.entity_detail(guide);
    let net = detail.net;
    assert_eq!(
        (
            detail.kind,
            &*detail.owner_type,
            &*detail.owner_name,
            detail.flags
        ),
        (10, "route_guide", "signal", 5)
    );
    assert_eq!(
        session.hit_test_filtered(50, 50, 0, &[m1], clock_mask),
        u64::MAX
    );
    let clock_only = session
        .query_scene_3d(&full(), &layers, clock_mask, &[], None, 1)
        .unwrap();
    assert_eq!(clock_only.primitives.len(), 1);
    assert_eq!(clock_only.primitives[0].drawing_category, 5);
    let (net_shapes, truncated) = session
        .search_nets(20, &|name| name == "signal", &|| true)
        .unwrap();
    assert!(!truncated);
    assert_eq!(net_shapes.len(), 5);

    let pin = session.hit_test_filtered(990, 1005, 0, &[m1], pin_mask);
    let pin_detail = session.entity_detail(pin);
    assert_eq!(
        (&*pin_detail.owner_type, &*pin_detail.owner_name),
        ("io_pin_port_shape", "IN")
    );
    assert_eq!(
        (pin_detail.net, pin_detail.owner_port),
        (net, pin_detail.owner)
    );
    let pin_sources = session.clock_endpoint_shapes("", "IN").unwrap();
    assert_eq!(pin_sources.len(), 3);
    assert_eq!(
        session
            .search_all(20, &|name| name == "IN", &|| true)
            .unwrap()
            .0,
        pin_sources
    );
    assert!(!session
        .selection_connectivity(pin, 20)
        .unwrap()
        .endpoints
        .is_empty());
    let endpoint = session.timing_endpoint("", "IN").unwrap();
    assert_eq!(endpoint.net, "signal");
    assert_eq!(endpoint.shapes.len(), 5);
    let via = session.hit_test_filtered(1000, 1050, 0, &[m2], via_mask);
    let via_detail = session.entity_detail(via);
    assert_eq!(via_detail.kind, 8);
    assert_eq!(via_detail.owner, pin_detail.owner);
    assert_eq!(via_detail.vias.len(), 1);
    assert_eq!(&*via_detail.vias[0].name, "fixed");
    assert_eq!(&*via_detail.vias[0].placement_orientation, "R90");
    assert_eq!(via_detail.vias[0].placement_masks, [3, 2, 1]);
    assert!(session.visible_entity_detail(via, &[m2], via_mask).found);
    assert!(!session.visible_entity_detail(via, &[0], via_mask).found);
    let only_upper = session
        .render_highlights(&full(), &[m2], via_mask, &[via], None, 20)
        .unwrap();
    assert_eq!(only_upper.primitives.len(), 1);
    assert_eq!(only_upper.primitives[0].layer, m2);
    let net_highlight = session
        .render_highlights(&full(), &layers, visible, &[], Some(net), 30)
        .unwrap();
    assert_eq!(net_highlight.primitives.len(), 10);
    let scene = session
        .query_scene_3d(&full(), &layers, visible, &[via], Some(net), 30)
        .unwrap();
    assert_eq!(scene.primitives.len(), 12);
    assert_eq!(
        session
            .sample_viewport(
                &full(),
                &layers,
                track_mask,
                &ViewportCancellation::default()
            )
            .unwrap()
            .primitives
            .len(),
        3
    );
    assert_eq!(
        session
            .query_exact_viewport(
                &full(),
                &layers,
                visible,
                100,
                &ViewportCancellation::default()
            )
            .unwrap()
            .unwrap()
            .primitives
            .len(),
        12
    );
    let replay = session.replay_scene_objects().unwrap();
    assert!(replay.values().any(|object| object.kind == "pin"));
    std::fs::remove_file(path).unwrap();
}

#[test]
#[ignore = "requires tests/cpp/owner_fixture_writer built against the current ECCDB library"]
fn special_net_records_keep_owner_identity_across_native_session_consumers() {
    let writer = std::env::var("CHIP_VIEWER_OWNER_FIXTURE_WRITER").unwrap();
    let path = std::env::temp_dir().join(format!("cv-special-owners-{}.eccdb", std::process::id()));
    assert!(std::process::Command::new(writer)
        .args([path.to_str().unwrap(), "special-nets"])
        .status()
        .unwrap()
        .success());
    let session = BackendSession::open_replay_snapshot(path.to_str().unwrap()).unwrap();
    let catalog = session.layer_catalog().unwrap();
    let layer = |name| catalog.iter().find(|layer| layer.name == name).unwrap().id;
    let m1 = layer("M1");
    let m2 = layer("M2");
    let cut = layer("V1");
    let layers = [m1, cut, m2];
    let power_mask = 1 << 16;
    let ground_mask = 1 << 17;
    let via_mask = 1 << 7;
    let refs = session.query_refs(&full(), &layers);
    let sources: Vec<_> = refs
        .records
        .iter()
        .filter(|shape| shape.owner_domain == 2)
        .collect();
    assert_eq!(sources.len(), 4);
    assert!(sources
        .iter()
        .all(|shape| shape.id >> 60 == 7 && shape.net == shape.owner));
    assert_eq!(
        sources
            .iter()
            .map(|shape| shape.id)
            .collect::<BTreeSet<_>>()
            .len(),
        4
    );

    let rectangle = session.hit_test_filtered(425, 425, 0, &[m1], power_mask);
    let detail = session.entity_detail(rectangle);
    let power = detail.net;
    assert_eq!(
        (&*detail.owner_type, &*detail.owner_name),
        ("special_wire_segment", "VDD")
    );
    assert_eq!(
        (
            &*detail.route.status,
            &*detail.route.shield_net,
            &*detail.route.shape
        ),
        ("SHIELD", "VSS", "STRIPE")
    );
    assert!(detail.route.has_mask);
    assert_eq!(detail.route.mask, 2);
    let ground_rectangle = session.hit_test_filtered(925, 425, 0, &[m1], ground_mask);
    let ground = session.entity_detail(ground_rectangle);
    assert_ne!(rectangle, ground_rectangle);
    assert_ne!(power, ground.net);
    assert_eq!(&*ground.owner_name, "VSS");
    let polygon = session.hit_test_filtered(505, 445, 0, &[m2], power_mask);
    assert_ne!(polygon, u64::MAX);
    assert_eq!(
        session.hit_test_filtered(545, 445, 0, &[m2], power_mask),
        u64::MAX
    );
    let via = session.hit_test_filtered(800, 700, 0, &[cut], via_mask);
    let via_detail = session.entity_detail(via);
    assert_eq!((via_detail.kind, via_detail.net), (7, power));
    assert_eq!(&*via_detail.owner_type, "via");
    assert_eq!(&*via_detail.route.status, "SHIELD");
    assert_eq!(via_detail.vias[0].placement_masks, [3, 2, 1]);
    assert_eq!(&*via_detail.vias[0].placement_orientation, "R90");
    assert_eq!(session.hit_test_filtered(600, 500, 0, &[m2], via_mask), via);
    assert_eq!(
        session.hit_test_filtered(700, 600, 0, &[m2], via_mask),
        u64::MAX
    );
    assert!(session.visible_entity_detail(via, &[m2], via_mask).found);
    assert!(!session.visible_entity_detail(via, &[0], via_mask).found);

    assert_eq!(
        session
            .probe_owner_shapes("special_wire_segment", Some(power))
            .unwrap(),
        vec![rectangle, polygon]
    );
    assert_eq!(
        session.probe_owner_shapes("via", Some(power)).unwrap(),
        vec![via]
    );
    let (net_ids, truncated) = session
        .search_nets(20, &|name| name == "VDD", &|| true)
        .unwrap();
    assert!(!truncated);
    assert_eq!(net_ids.len(), 3);
    assert!(net_ids.contains(&rectangle) && net_ids.contains(&polygon) && !net_ids.contains(&via));
    let (all_ids, truncated) = session
        .search_all(20, &|name| name == "VDD", &|| true)
        .unwrap();
    assert!(!truncated);
    assert_eq!(all_ids.len(), 4);
    assert!(all_ids.contains(&via));
    assert_eq!(
        session
            .search_pins(20, &|_, name| name == "POWER_IN", &|| true)
            .unwrap()
            .0,
        net_ids
    );
    assert!(!session
        .selection_connectivity(rectangle, 20)
        .unwrap()
        .endpoints
        .is_empty());
    let bus_path = path.with_extension("buses.json");
    std::fs::write(
        &bus_path,
        r#"[{"name":"POWER","left":0,"right":0,"net_names":["VDD"],"pin_names":[]}]"#,
    )
    .unwrap();
    session
        .load_bus_metadata(session.revision(), bus_path.to_str().unwrap())
        .unwrap();
    assert_eq!(
        session
            .search_buses(20, &|name| name == "POWER", &|| true)
            .unwrap()
            .0,
        all_ids
    );
    assert!(
        session
            .search_buses(1, &|name| name == "POWER", &|| true)
            .unwrap()
            .1
    );
    assert_eq!(
        session
            .clock_net_shapes("VDD", 20)
            .unwrap()
            .into_iter()
            .collect::<BTreeSet<_>>(),
        [rectangle, polygon, via].into_iter().collect()
    );
    let timing = session.timing_net_geometry("VDD", 20).unwrap();
    assert!(!timing.truncated);
    assert_eq!(timing.shapes.len(), 8);
    assert_eq!(
        timing
            .shapes
            .iter()
            .filter(|shape| shape.entity_id == via && shape.via_id == via)
            .count(),
        6
    );

    let highlights = session
        .render_highlights(
            &full(),
            &layers,
            power_mask | via_mask,
            &[],
            Some(power),
            30,
        )
        .unwrap();
    assert_eq!(highlights.primitives.len(), 9);
    let upper = session
        .render_highlights(&full(), &[m2], via_mask, &[via], None, 20)
        .unwrap();
    assert_eq!(upper.primitives.len(), 2);
    assert!(upper
        .primitives
        .iter()
        .all(|shape| shape.entity_id == via && shape.layer == m2));
    let scene = session
        .query_scene_3d(
            &full(),
            &layers,
            power_mask | via_mask,
            &[via],
            Some(power),
            30,
        )
        .unwrap();
    assert_eq!(
        scene
            .primitives
            .iter()
            .filter(|shape| shape.entity_id == via)
            .count(),
        6
    );
    assert_eq!(
        session
            .query_exact_viewport(
                &full(),
                &layers,
                power_mask | ground_mask | via_mask,
                100,
                &ViewportCancellation::default()
            )
            .unwrap()
            .unwrap()
            .primitives
            .len(),
        13
    );
    assert_eq!(
        session
            .sample_viewport(
                &full(),
                &layers,
                power_mask,
                &ViewportCancellation::default()
            )
            .unwrap()
            .primitives
            .len(),
        3
    );
    let counts = session.category_counts();
    assert_eq!((counts[16], counts[17], counts[7]), (3, 1, 9));
    assert!(!session
        .query_overview_filtered(&full(), 12, power_mask)
        .tiles
        .is_empty());
    let fine = session.query_overview_filtered(
        &QueryRect {
            ll_x: 595,
            ll_y: 495,
            ur_x: 605,
            ur_y: 505,
        },
        0,
        via_mask,
    );
    assert_eq!(fine.level, 0);
    assert_eq!(
        fine.tiles.iter().map(|tile| tile.shape_count).sum::<u32>(),
        3
    );
    assert!(fine
        .tiles
        .iter()
        .flat_map(|tile| &tile.layers)
        .all(|layer| layers.contains(&layer.layer)));
    assert!(session
        .query_overview_filtered(
            &QueryRect {
                ll_x: 695,
                ll_y: 595,
                ur_x: 705,
                ur_y: 605
            },
            0,
            via_mask
        )
        .tiles
        .is_empty());
    assert!(session
        .probe_layer_sample(&full(), cut, 20)
        .ids
        .contains(&via));
    let reopened = BackendSession::open_replay_snapshot(path.to_str().unwrap()).unwrap();
    assert_eq!(
        reopened
            .search_all(20, &|name| name == "VDD", &|| true)
            .unwrap()
            .0,
        all_ids
    );
    assert!(!reopened.replay_scene_objects().unwrap().is_empty());
    std::fs::remove_file(bus_path).unwrap();
    std::fs::remove_file(path).unwrap();
}
