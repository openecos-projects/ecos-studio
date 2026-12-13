use std::sync::Arc;

use chip_model::{
    DrcSource, OwnerType, Point32, QueryPrefixLimits, Rect32, ShapeGeometry, ShapeKind,
};
use chip_view_db::{ChipViewBackend, ChipViewDb, EccdbBackend};
use eccdb_format::{BinaryCodec, RenderDrawingCategory};

#[path = "../../eccdb-reader/tests/support/viewer_bundle.rs"]
mod bundle;

fn rect(lx: i32, ly: i32, hx: i32, hy: i32) -> Rect32 {
    Rect32 { lx, ly, hx, hy }
}

#[test]
fn mapped_and_compressed_bundles_share_catalog_packs_and_queries() {
    for codec in [BinaryCodec::None, BinaryCodec::Zlib, BinaryCodec::Zstd] {
        let fixture = bundle::bundle(codec);
        let db = ChipViewDb::open_eccdb(fixture.path()).unwrap();
        let auto = ChipViewDb::open_auto(fixture.path()).unwrap();
        assert_eq!(db.design_metadata(), auto.design_metadata());
        assert_eq!(db.design_metadata().design_name.as_deref(), Some("top"));
        assert_eq!(db.design_metadata().dbu_per_micron, Some(1000));
        assert_eq!(
            db.watch_paths(),
            [
                fixture.path().to_path_buf(),
                fixture
                    .path()
                    .with_file_name(chipgeom_reader::DISPLAY_MANIFEST)
            ]
        );
        assert_eq!(db.instance_count(), 1);
        assert_eq!(
            db.layer_summaries()
                .iter()
                .map(|l| l.shape_count)
                .sum::<usize>(),
            4
        );
        assert_eq!(
            db.precomputed_drawing_category_counts().unwrap()
                [RenderDrawingCategory::NetSignal.index()],
            3
        );

        let whole = rect(-100_000, -100_000, 100_000, 100_000);
        assert_eq!(
            db.query_layer_intersect_sample(7, whole, 4096).ids,
            [2, 3, 4]
        );
        assert_eq!(db.initialized_spatial_tree_count(), 0);
        let left = rect(-10, -10, 12, 12);
        let first = db.query_cached_layer_record_indices(7, left);
        assert_eq!(&*first, &[1, 2]);
        assert!(Arc::ptr_eq(
            &first,
            &db.query_cached_layer_record_indices(7, left)
        ));
        assert_eq!(
            db.query_cached_layer_intersect(7, rect(1, 1, 32, 32)),
            [3, 4]
        );
        assert_eq!(db.initialized_spatial_tree_count(), 1);

        let limits = QueryPrefixLimits {
            max_results: 1,
            max_candidates: 3,
        };
        assert_eq!(
            auto.try_query_layer_intersect_prefix(7, whole, limits),
            Some(vec![2])
        );
        assert!(auto
            .try_query_layer_intersect_prefix_with_cancel(7, whole, limits, || false)
            .is_none());
        assert_eq!(auto.initialized_spatial_tree_count(), 0);

        let owner = db.owner_for_shape(db.find_shape(1).unwrap()).unwrap();
        assert_eq!(db.instance_master_name(owner), Some("top"));
        assert_eq!(db.query_owner_name("spacing"), [1]);
        assert_eq!(db.site_metadata()[0].name, "top");
        assert_eq!(db.master_metadata()[0].site, "top");
        assert_eq!(db.via_metadata()[0].bottom_layer, "M1");
        assert_eq!(db.grid_metadata()[0].layer_names, ["M1"]);
        assert_eq!(db.net_metadata()[0].kind, "signal");
        assert_eq!(db.connectivity_for_net("top")[0].pin_name, "M1");
        assert_eq!(db.bus_metadata()[0].net_count, 2);
        assert_eq!(db.group_metadata()[0].instance_names, ["spacing"]);
        assert_eq!(db.query_owner_name("top"), [2, 3, 4]);

        let tiles = db.query_view_tiles(0, 7, left);
        assert_eq!(tiles.len(), 1);
        assert_eq!(
            db.overview_occupancy(tiles[0]).unwrap().1,
            [1, 0, 0, 1 << 63]
        );

        let Some(DrcSource::Violations(violations)) = db.drc_source() else {
            panic!("embedded DRC pack missing");
        };
        assert_eq!(violations[0].drc_type, "spacing");
        assert_eq!(violations[0].nets, ["top"]);
        assert_eq!(violations[0].required_size, Some(20));
        let clock = db.clock_tree().unwrap().unwrap();
        assert_eq!(clock.clock_name(&clock.clocks[0]), Some("clk"));
        assert_eq!(clock.nodes[0].x, 120);
        assert_eq!(clock.roots, [0]);
    }
}

#[test]
fn binary_v3_rejects_invalid_pin_index_when_connectivity_is_read() {
    let fixture = bundle::invalid_connectivity_bundle();
    let db = ChipViewDb::open_eccdb(fixture.path()).expect("header and catalog should open");
    let error = db
        .try_connectivity_metadata()
        .expect_err("invalid CSR must fail when connectivity is read");
    assert!(
        error
            .to_string()
            .contains("CSR pin index 1 is out of range"),
        "{error:#}"
    );
}

#[test]
fn instance_geometry_stays_out_of_base_shapes_and_expands_in_viewport() {
    use std::ops::ControlFlow;

    let fixture = bundle::bundle(BinaryCodec::None);
    let db = ChipViewDb::open_eccdb(fixture.path()).unwrap();
    let mut geometry = Vec::new();
    db.visit_instance_geometry(7, rect(30, 40, 40, 50), |bbox, owner| {
        geometry.push((bbox, owner))
    });
    assert_eq!(
        geometry,
        [
            (rect(31, 42, 33, 44), OwnerType::InstancePinPortShape),
            (rect(33, 44, 38, 49), OwnerType::Obs),
        ]
    );
    let mut visited = Vec::new();
    assert_eq!(
        db.try_visit_visible_instance_geometry(rect(30, 40, 40, 50), |layer, bbox, owner| {
            visited.push((layer, bbox, owner));
            ControlFlow::Break(())
        }),
        ControlFlow::Break(())
    );
    assert_eq!(visited, [(7, geometry[0].0, geometry[0].1)]);
    db.visit_instance_geometry(7, rect(-20, -20, -1, -1), |_, _| {
        panic!("offscreen instance")
    });
    db.visit_instance_geometry(6, rect(30, 40, 40, 50), |_, _| panic!("wrong layer"));
    let endpoints = db.resolve_endpoint_pins(&[("spacing", "M1"), ("spacing", "missing")]);
    assert_eq!(endpoints[0].instance_bbox, Some(rect(30, 40, 40, 50)));
    assert_eq!(endpoints[0].pin_bbox, Some(rect(31, 42, 33, 44)));
    assert_eq!(endpoints[1].pin_bbox, None);
    assert_eq!(
        db.endpoint_pin_rects("spacing", "M1"),
        [(7, rect(31, 42, 33, 44))]
    );
    assert!(db.endpoint_pin_rects("spacing", "missing").is_empty());
    assert_eq!(db.shape_records().len(), 4);

    let backend = EccdbBackend::open(fixture.path()).unwrap();
    let ranges = backend.precomputed_layer_ranges().unwrap();
    assert_eq!(ranges[0].records, 0..1);
    assert_eq!(ranges[1].records, 1..4);
    let mut via = Vec::new();
    backend
        .visit_tech_via(0, Point32 { x: 5, y: 10 }, 0, |layer, bbox| {
            via.push((layer, bbox))
        })
        .unwrap();
    assert_eq!(via, [(7, rect(4, 9, 6, 11))]);
}

#[test]
fn binary_v3_preserves_polygon_vertices() {
    let fixture = bundle::bundle(BinaryCodec::None);
    let db = ChipViewDb::open_eccdb(fixture.path()).unwrap();
    let shape = db.find_shape(3).unwrap();
    assert_eq!(shape.kind, ShapeKind::Polygon as u8);
    assert_eq!(
        db.shape_geometry(shape),
        ShapeGeometry::Polygon {
            bbox: rect(10, 10, 20, 20),
            vertices: [
                Point32 { x: 10, y: 10 },
                Point32 { x: 20, y: 10 },
                Point32 { x: 20, y: 14 },
                Point32 { x: 14, y: 14 },
                Point32 { x: 14, y: 20 },
                Point32 { x: 10, y: 20 },
            ]
            .into(),
        }
    );
}

#[test]
fn binary_v3_projects_only_used_owner_variants() {
    let plain = bundle::bundle(BinaryCodec::None);
    let db = ChipViewDb::open_eccdb(plain.path()).unwrap();
    let stats = db.stats();
    assert_eq!((stats.owner_count, stats.name_count), (2, 2));

    for (variants, expected) in [
        (bundle::owner_variants_bundle(), "spacing"),
        (
            bundle::owner_variants_bundle_with_instance_name(b"\xf0\x90acing"),
            "\u{fffd}acing",
        ),
    ] {
        let db = ChipViewDb::open_eccdb(variants.path()).unwrap();
        let stats = db.stats();
        assert_eq!((stats.owner_count, stats.name_count), (3, 3));
        assert_eq!(
            db.expanded_via_source_id(db.find_shape(4).unwrap()),
            Some(93)
        );
        assert_eq!(db.expanded_via_source_id(db.find_shape(3).unwrap()), None);
        for (shape_id, kind, name) in [
            (1, OwnerType::InstanceHalo, expected),
            (2, OwnerType::NetWireSegment, "top"),
            (3, OwnerType::NetWireSegment, "top"),
            (4, OwnerType::Via, "top"),
        ] {
            let owner = db
                .owner_for_shape(db.find_shape(shape_id).unwrap())
                .unwrap();
            assert_eq!(OwnerType::from_raw(owner.owner_type), Some(kind));
            assert_eq!(db.owner_name(owner), Some(name));
        }
    }
}
