use eccdb_format::BinaryCodec;

use super::*;

#[path = "../../tests/support/bundle.rs"]
mod bundle;

use bundle::corrupt_chunks;

#[test]
fn connectivity_endpoints_are_cached_on_first_connectivity_query() {
    let fixture = bundle::bundle(BinaryCodec::Zlib);
    let backend = EccdbBackend::open(fixture.path()).unwrap();
    assert!(backend.endpoints.get().is_none());
    assert!(backend.nets.get().is_none());
    assert!(backend.buses.get().is_none());
    assert!(backend.groups.get().is_none());
    assert!(backend.drc.get().is_none());

    let Some(DrcSource::Violations(violations)) = backend.drc_source() else {
        panic!("missing DRC pack");
    };
    assert_eq!(violations[0].nets, ["top"]);
    assert!(backend.nets.get().is_none());
    assert_eq!(backend.net_metadata()[0].name, "top");
    assert_eq!(backend.bus_metadata()[0].net_count, 2);
    assert_eq!(backend.group_metadata()[0].instance_names, ["spacing"]);
    assert!(backend.endpoints.get().is_none());

    let endpoints = backend.connectivity_metadata();
    assert_eq!(
        endpoints,
        [ConnectivityMetadata {
            net_name: "top".into(),
            net_kind: "signal".into(),
            endpoint_type: "instance".into(),
            instance_name: "spacing".into(),
            pin_name: "M1".into(),
            master_name: "top".into(),
        }]
    );
    assert!(std::ptr::eq(endpoints, backend.connectivity_metadata()));
}

#[test]
fn open_and_absent_packs_skip_corrupt_netlist_and_instances() {
    let source = bundle::bundle_without_packs(BinaryCodec::Zlib);
    let fixture = corrupt_chunks(
        &source,
        &[Chunk::DesignNetlistCsrPod, Chunk::DesignInstancesPod],
    );
    let backend = EccdbBackend::open(fixture.path()).unwrap();
    assert!(!backend.has_embedded_drc());
    assert!(backend.try_drc_source().unwrap().is_none());
    assert!(backend.nets.get().is_none());
    assert!(backend.endpoints.get().is_none());
    assert!(backend.clock_tree().unwrap().is_none());
    assert!(eccdb_metadata::read_drc_violations(fixture.path())
        .unwrap()
        .is_none());
    assert!(eccdb_metadata::read_clock_tree(fixture.path())
        .unwrap()
        .is_none());
    assert!(backend.connectivity_metadata().is_empty());
    assert!(backend.group_metadata().is_empty());
}

#[test]
fn corrupt_netlist_errors_are_retained_for_metadata_queries() {
    let source = bundle::bundle(BinaryCodec::Zlib);
    let fixture = corrupt_chunks(&source, &[Chunk::DesignNetlistCsrPod]);
    let db = crate::ChipViewDb::open(fixture.path()).unwrap();

    // Infallible callers keep their fallback even when they read first.
    assert!(db.net_metadata().is_empty());
    assert!(db.connectivity_metadata().is_empty());
    let expected = format!(
        "chunk {:#x} CRC mismatch",
        Chunk::DesignNetlistCsrPod as u32
    );
    for error in [
        db.try_net_metadata().unwrap_err(),
        db.try_connectivity_metadata().unwrap_err(),
        db.try_bus_metadata().unwrap_err(),
        db.try_bus_count().unwrap_err(),
    ] {
        assert!(error.to_string().contains(&expected), "{error}");
    }
}

#[test]
fn group_count_uses_floorplan_even_when_instances_are_corrupt() {
    let source = bundle::bundle(BinaryCodec::Zlib);
    let fixture = corrupt_chunks(&source, &[Chunk::DesignInstancesPod]);
    let backend = EccdbBackend::open(fixture.path()).unwrap();
    assert_eq!(backend.group_count(), 1);
    assert!(backend.groups.get().is_none());
    let expected = format!("chunk {:#x} CRC mismatch", Chunk::DesignInstancesPod as u32);
    let error = backend.try_group_metadata().unwrap_err();
    assert!(error.to_string().contains(&expected), "{error}");
}

#[test]
fn bus_count_reads_only_the_typed_netlist() {
    let source = bundle::bundle(BinaryCodec::Zlib);
    let backend = EccdbBackend::open(source.path()).unwrap();
    assert_eq!(backend.bus_count(), 1);
    assert!(backend.buses.get().is_none());
    assert!(backend.nets.get().is_none());
    assert!(backend.endpoints.get().is_none());
    assert_eq!(
        backend.try_bus_metadata().unwrap().len(),
        backend.bus_count()
    );
}

#[test]
fn bus_count_is_independent_of_invalid_bus_metadata() {
    let fixture = bundle::bundle_with_invalid_bus_bits();
    let db = crate::ChipViewDb::open(fixture.path()).unwrap();

    let count = db.try_bus_count().unwrap();
    assert_eq!(count, 1);
    let error = db.try_bus_metadata().unwrap_err();
    assert!(
        error.to_string().contains("POD table record range"),
        "{error}"
    );
    assert_eq!(db.try_bus_count().unwrap(), count);
}

#[test]
fn lightweight_reads_match_full_database_with_corrupt_geometry() {
    let source = bundle::bundle(BinaryCodec::Zlib);
    let db = crate::ChipViewDb::open(source.path()).unwrap();
    let fixture = corrupt_chunks(
        &source,
        &[
            Chunk::RenderLayerShapesPod,
            Chunk::OverviewTilesPod,
            Chunk::DesignInstancesPod,
        ],
    );
    let path = fixture.path();
    assert!(crate::ChipViewDb::open(path).is_err());

    let summary = eccdb_metadata::read_header_summary(path).unwrap();
    assert_eq!(summary.dbu_per_micron, db.design_metadata().dbu_per_micron);
    assert_eq!(summary.die_bounds, db.read_die_bounds());
    assert_eq!(summary.layers, db.layer_metadata());
    assert_eq!(
        eccdb_metadata::read_layer_metadata(path).unwrap(),
        db.layer_metadata()
    );

    let Some(DrcSource::Violations(expected)) = db.drc_source() else {
        panic!("missing DRC pack");
    };
    assert_eq!(
        eccdb_metadata::read_drc_violations(path).unwrap().unwrap(),
        expected
    );

    let tree = eccdb_metadata::read_clock_tree(path).unwrap().unwrap();
    let expected = db.clock_tree().unwrap().unwrap();
    assert_eq!(tree.meta, expected.meta);
    assert_eq!(tree.clocks, expected.clocks);
    assert_eq!(tree.roots, expected.roots);
    assert_eq!(tree.nodes, expected.nodes);
    assert_eq!(tree.edges, expected.edges);
    assert_eq!(tree.timing, expected.timing);
    assert_eq!(tree.strings, expected.strings);
}

#[test]
fn corrupt_drc_is_reported_by_the_fallible_reader() {
    let source = bundle::bundle(BinaryCodec::Zlib);
    let fixture = corrupt_chunks(&source, &[Chunk::PackDrcPod]);
    let backend = EccdbBackend::open(fixture.path()).unwrap();
    assert!(backend.has_embedded_drc());
    assert!(backend.drc_sidecar_path().is_none());
    assert!(backend.drc.get().is_none());
    assert!(backend.drc_source().is_none());
    let expected = format!("chunk {:#x} CRC mismatch", Chunk::PackDrcPod as u32);
    let error = backend.try_drc_source().unwrap_err();
    assert!(error.to_string().contains(&expected), "{error}");
    let err = eccdb_metadata::read_drc_violations(fixture.path()).unwrap_err();
    assert!(matches!(
        err.downcast_ref::<eccdb_reader::EccdbError>(),
        Some(eccdb_reader::EccdbError::ChunkCrcMismatch(kind)) if *kind == Chunk::PackDrcPod as u32
    ));
}
