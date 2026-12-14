use super::*;
use chipgeom_format::display::*;
use serde_json::json;

#[test]
fn rcx_map_resolves_aliases_and_reuses_geometry_with_per_record_values() {
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let session = chip_view_backend::BackendSession::open_lef_def(
        &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixtures.join("bus_search.def").to_str().unwrap(),
    )
    .unwrap();
    let metadata = br#"{"kind":"rcx","key":"rcx:slow","label":"slow"}"#;
    let rows = [
        json!({"label":"FALLBACK","value":2.5}),
        json!({"label":"ignored","nets":["FALLBA\\CK"],"value":7.0}),
        json!({"label":"absent","value":99.0}),
        json!({"label":"BUS[0]","value":null}),
    ];
    let bytes = record_display(metadata, &rows);
    let grid = session.read_rcx_map(&bytes).unwrap();
    assert_eq!(
        (grid.rows, grid.columns, grid.minimum, grid.maximum),
        (2, 1, 2.5, 7.0)
    );
    assert_eq!(grid.cells[0].bounds, grid.cells[1].bounds);
    assert_eq!(grid.cells[0].value, 2.5);
    assert_eq!(grid.cells[1].value, 7.0);
    let analysis = serde_json::from_value(json!({
        "schema": "ecos.replay.analysis.v1",
        "views": [
            {"label":"slow","kind":"rcx","basis":"final","items":[{"label":"FALLBACK"}]},
            {"label":"fast","kind":"rcx","basis":"final","items":[{"label":"FALLBA\\CK"},{"label":"absent"}]}
        ]
    })).unwrap();
    let geometry =
        chip_view_backend::rcx_geometry::RcxGeometry::load_native(&session, &analysis).unwrap();
    assert_eq!(
        geometry.bounds(0, 0),
        Some(grid.cells[0].bounds.map(i64::from))
    );
    assert_eq!(geometry.bounds(1, 0), geometry.bounds(0, 0));
    assert!(std::sync::Arc::ptr_eq(
        &geometry.views[1][0],
        &geometry.views[0][0]
    ));
    assert_eq!(geometry.missing(1), 1);
    assert!(geometry.bounds(1, 1).is_none());
}

#[test]
fn em_records_preserve_solver_values_and_bounds() {
    let metadata = br#"{"kind":"em","key":"em:VDD","label":"VDD EM"}"#;
    let rows = [
        json!({"value":2.5,"bboxes":[[-4,0,-2,3]],"segments":[[[9,8],[3,8]]]}),
        json!({"value":null,"bboxes":[[0,0,2,2]]}),
        json!({"value":7.0,"segments":[[[4,2],[4,9]]]}),
    ];
    let bytes = record_display(metadata, &rows);
    let grid = chip_view_backend::map_grid::read_em_map(&bytes).unwrap();
    assert_eq!(
        (grid.rows, grid.columns, grid.minimum, grid.maximum),
        (3, 1, 2.5, 7.0)
    );
    assert_eq!(
        grid.cells
            .iter()
            .map(|cell| (cell.index, cell.bounds, cell.value))
            .collect::<Vec<_>>(),
        [
            (0, [-4, 0, -2, 3], 2.5),
            (1, [3, 8, 9, 9], 2.5),
            (2, [4, 2, 5, 9], 7.0)
        ]
    );
}

pub(crate) fn record_display(metadata: &[u8], rows: &[serde_json::Value]) -> Vec<u8> {
    let rows: Vec<_> = rows
        .iter()
        .map(|row| rmp_serde::to_vec_named(row).unwrap())
        .collect();
    let mut bytes = MAGIC.to_vec();
    for value in [VERSION, RECORDS, metadata.len() as u32, 0] {
        bytes.extend(value.to_le_bytes());
    }
    bytes.extend((rows.len() as u64).to_le_bytes());
    let index = HEADER_SIZE + metadata.len() + rows.iter().map(Vec::len).sum::<usize>();
    bytes.extend((index as u64).to_le_bytes());
    bytes.extend(metadata);
    for row in &rows {
        bytes.extend(row);
    }
    let mut offset = 0u64;
    bytes.extend(offset.to_le_bytes());
    for row in &rows {
        offset += row.len() as u64;
        bytes.extend(offset.to_le_bytes());
    }
    bytes
}

#[test]
fn display_catalog_reads_metadata_without_decoding_records() {
    let fixture = crate::replay::data::tests::Fixture::new();
    let path = fixture.0.join("em.gdisplay");
    let broken_path = fixture.0.join("broken.gdisplay");
    let metadata = br#"{"kind":"em","key":"em:VDD","label":"VDD EM"}"#;
    let mut bytes = record_display(metadata, &[json!({"value": 2.5})]);
    bytes[HEADER_SIZE + metadata.len()] = 0xc1; // Reserved MessagePack marker.
    std::fs::write(&path, &bytes).unwrap();

    let asset = DisplayAsset::open(&path).unwrap();
    assert_eq!(asset.count, 1);
    assert_eq!(asset.metadata["label"], "VDD EM");
    assert!(chip_view_backend::read_replay_display_records(asset.as_bytes(), "em").is_err());

    *bytes.last_mut().unwrap() = 1;
    std::fs::write(&broken_path, &bytes).unwrap();
    assert!(DisplayAsset::open(&broken_path).is_err());
}

#[test]
fn binary_ir_preserves_scale_sparse_cells_and_rejects_duplicates() {
    let directory = std::env::temp_dir().join(format!("ecos-ir-binary-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("ir.gdisplay");
    let write = |duplicate: bool| {
        let meta = serde_json::to_vec(&json!({"kind":"ir","key":"ir:test","label":"VDD", "rows":2,"columns":2,"unit":"V","maximum":0.004})).unwrap();
        let mut bytes = MAGIC.to_vec();
        for value in [VERSION, CELLS, meta.len() as u32, CELL_SIZE as u32] {
            bytes.extend(value.to_le_bytes());
        }
        bytes.extend(2u64.to_le_bytes());
        bytes.extend(0u64.to_le_bytes());
        bytes.extend(meta);
        for (row, col, bounds, value) in [
            (0u32, 0u32, [-10i32, 0, 0, 10], 0.001f64),
            (if duplicate { 0 } else { 1 }, 0, [-10, -10, 0, 0], 0.003),
        ] {
            bytes.extend(row.to_le_bytes());
            bytes.extend(col.to_le_bytes());
            for coordinate in bounds {
                bytes.extend(coordinate.to_le_bytes());
            }
            bytes.extend(value.to_le_bytes());
        }
        std::fs::write(&path, bytes).unwrap();
    };
    write(false);
    let map = load(&path).unwrap();
    assert_eq!(
        (
            map.value(0, 0),
            map.value(1, 0),
            map.value(0, 1),
            map.min(),
            map.max()
        ),
        (Some(1.0), Some(3.0), None, 0.0, 4.0)
    );
    assert_eq!(map.bbox(1, 0).unwrap().ly, -10);
    write(true);
    assert!(load(&path).unwrap_err().to_string().contains("Duplicate"));
    std::fs::remove_dir_all(directory).unwrap();
}

#[test]
fn display_power_retains_unresolved_instance_count() {
    let path = std::env::temp_dir().join(format!(
        "ecos-power-display-{}.gdisplay",
        std::process::id()
    ));
    for (unresolved, expected) in [(Some(3), 3), (None, 0)] {
        let mut metadata = json!({
            "kind": "power", "key": "power:total", "label": "Total power",
            "rows": 1, "columns": 1, "unit": "W"
        });
        if let Some(count) = unresolved {
            metadata["unresolved_instances"] = json!(count);
        }
        let metadata = serde_json::to_vec(&metadata).unwrap();
        let mut bytes = MAGIC.to_vec();
        for value in [VERSION, CELLS, metadata.len() as u32, CELL_SIZE as u32] {
            bytes.extend(value.to_le_bytes());
        }
        bytes.extend(1u64.to_le_bytes());
        bytes.extend(0u64.to_le_bytes());
        bytes.extend(metadata);
        for value in [0i32, 0, 1, 2, 4, 5] {
            bytes.extend(value.to_le_bytes());
        }
        bytes.extend(0.02f64.to_le_bytes());
        std::fs::write(&path, bytes).unwrap();
        let data = load(&path).unwrap();
        assert_eq!(data.matched_instances(), 1);
        assert_eq!(data.unresolved_power_instances(), expected);
        assert_eq!(data.value(0, 0), Some(0.02));
    }
    std::fs::remove_file(path).unwrap();
}

#[test]
#[ignore = "requires ECOS_DISPLAY_MANIFEST from a real native GCD solve"]
fn real_geometry_ir_matches_retained_solver_json() {
    let manifest = PathBuf::from(std::env::var("ECOS_DISPLAY_MANIFEST").unwrap());
    let source = PathBuf::from(std::env::var("ECOS_DISPLAY_SOLVER_JSON").unwrap());
    let legacy: serde_json::Value =
        serde_json::from_slice(&std::fs::read(source).unwrap()).unwrap();
    let db = chip_view_backend::resolve_design_authority(&manifest)
        .unwrap()
        .unwrap()
        .authority
        .open()
        .unwrap();
    let mut connected = false;
    db.stream_connectivity(&mut |batch| {
        connected |= !batch.is_empty();
        !connected
    })
    .unwrap();
    assert!(connected);
    let categories = discover(&manifest).unwrap();
    assert_eq!(categories.len(), 2);
    let mut networks = 0;
    for (path, asset) in assets(&manifest).unwrap() {
        if asset.metadata["kind"] != "ir" || asset.metadata["layer"] != "" {
            continue;
        }
        let view = legacy["views"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["summary"]["net"] == asset.metadata["network"])
            .unwrap();
        let expected = view["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["value"].as_f64().unwrap())
            .fold(0.0, f64::max)
            * 1000.0;
        let map = load(&path).unwrap();
        assert_eq!(map.max(), expected);
        assert_eq!(
            map.cells()
                .filter_map(|((r, c), _)| map.value(r, c))
                .fold(0.0, f64::max),
            expected
        );
        println!(
            "{} nodes={} max={expected:.12} mV",
            asset.metadata["network"], asset.metadata["nodes"]
        );
        networks += 1;
    }
    assert_eq!(networks, 2);
}

#[test]
#[ignore = "requires ECOS_RCX_MANIFEST and ECOS_RCX_EXPECTED from a real extraction"]
fn real_geometry_rcx_matches_structured_spef_values() {
    let manifest = PathBuf::from(std::env::var("ECOS_RCX_MANIFEST").unwrap());
    let expected: Vec<serde_json::Value> = serde_json::from_slice(
        &std::fs::read(std::env::var("ECOS_RCX_EXPECTED").unwrap()).unwrap(),
    )
    .unwrap();
    let mut corners = 0;
    let mut nets = 0;
    for (_, asset) in assets(&manifest).unwrap() {
        if asset.metadata["kind"] != "rcx" {
            continue;
        }
        let view = expected
            .iter()
            .find(|v| v["label"] == asset.metadata["label"])
            .unwrap();
        assert_eq!(asset.count, view["items"].as_array().unwrap().len());
        let records =
            chip_view_backend::read_replay_display_records(asset.as_bytes(), "rcx").unwrap();
        for (i, row) in records.iter().enumerate() {
            let item: chipgeom_format::replay_analysis::Item = serde_json::from_str(row).unwrap();
            assert_eq!(item.label, view["items"][i]["label"].as_str().unwrap());
            let expected = view["items"][i]["value"].as_f64();
            assert_eq!(item.value.is_some(), expected.is_some());
            if let (Some(native), Some(spef)) = (item.value, expected) {
                // SPEF rounds fF to six decimals. Allow half a last digit plus one
                // floating-point rounding allowance for the parsed decimal.
                let tolerance = 0.5e-6 + f64::EPSILON * spef.abs();
                assert!(
                    (native - spef).abs() <= tolerance,
                    "{} / {}: native {native} fF, SPEF {spef} fF",
                    view["label"],
                    item.label
                );
            }
            assert_eq!(item.nets, vec![item.label.clone()]);
            nets += 1;
        }
        corners += 1;
    }
    assert_eq!(corners, expected.len());
    assert!(corners > 0 && nets > 0);
    println!("RCX verified {corners} corners, {nets} net capacitances and identities");
}

pub(crate) fn write_empty_map(path: &Path, metadata: serde_json::Value) {
    let meta = serde_json::to_vec(&metadata).unwrap();
    let mut bytes = MAGIC.to_vec();
    for value in [VERSION, CELLS, meta.len() as u32, CELL_SIZE as u32] {
        bytes.extend(value.to_le_bytes());
    }
    bytes.extend(0u64.to_le_bytes());
    bytes.extend(0u64.to_le_bytes());
    bytes.extend(meta);
    std::fs::write(path, bytes).unwrap();
}

#[test]
fn empty_large_grid_does_not_allocate_dense_storage() {
    let fixture = crate::replay::data::tests::Fixture::new();
    let path = fixture.0.join("empty.gdisplay");
    write_empty_map(
        &path,
        json!({"kind":"map","key":"empty","label":"Empty","rows":4096,"columns":4096}),
    );
    let grid = load(&path).unwrap();
    assert!(grid.estimated_heap_bytes() < 1024);
    assert_eq!(
        (grid.rows(), grid.columns(), grid.value(4095, 4095)),
        (4096, 4096, None)
    );
}

#[test]
fn geometry_catalog_rejects_absent_and_non_string_dataset_keys() {
    let fixture = crate::replay::data::tests::Fixture::new();
    let manifest = fixture.0.join("geometry.manifest");
    std::fs::write(&manifest, "schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\nmeta=side\nshapes=side\nowners=side\npayload=side\nnames=side\nname_index=side\nsidmap=side\nview=side\ndisplay.test=test.gdisplay\n").unwrap();
    for metadata in [json!({}), json!({"key": 42})] {
        write_empty_map(&fixture.0.join("test.gdisplay"), metadata);
        let error = discover(&manifest).unwrap_err();
        assert!(error.to_string().ends_with("test.gdisplay"), "{error:#}");
        assert_eq!(
            error.root_cause().to_string(),
            "Missing geometry dataset key"
        );
    }
}

#[test]
fn geometry_companion_overrides_archive_display_by_dataset_key() {
    let unique = format!(
        "chipviewer-geometry-companion-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let output = std::env::temp_dir().join(unique);
    let geometry = output.join("geometry");
    std::fs::create_dir_all(&geometry).unwrap();
    let design = output.join("design.edb");
    std::fs::write(&design, b"authority fixture").unwrap();
    std::fs::write(
        output.join("display.manifest"),
        "dbu_per_micron=1000\ndisplay.0000=archive.gdisplay\n",
    )
    .unwrap();
    std::fs::write(
        geometry.join("geometry.manifest"),
        "dbu_per_micron=1000\ndisplay.0000=workspace.gdisplay\n",
    )
    .unwrap();
    let metadata = |maximum| {
        json!({
            "kind": "map",
            "key": "density",
            "label": "Density",
            "rows": 1,
            "columns": 1,
            "dbu_per_micron": 1000,
            "unit": "ratio",
            "maximum": maximum
        })
    };
    write_empty_map(&output.join("archive.gdisplay"), metadata(0.25));
    write_empty_map(&geometry.join("workspace.gdisplay"), metadata(0.75));

    let frozen = frozen_assets(&design).unwrap();
    assert_eq!(frozen.len(), 1);
    assert_eq!(frozen[0].0, output.join("archive.gdisplay"));
    assert_eq!(frozen[0].1.metadata["maximum"], 0.25);
    let frozen_manifest = frozen_assets(&geometry.join("geometry.manifest")).unwrap();
    assert_eq!(frozen_manifest.len(), 1);
    assert_eq!(frozen_manifest[0].0, geometry.join("workspace.gdisplay"));
    let assets = assets(&design).unwrap();
    assert_eq!(assets.len(), 1);
    assert_eq!(assets[0].0, geometry.join("workspace.gdisplay"));
    assert_eq!(assets[0].1.metadata["maximum"], 0.75);

    let named_design = output.join("layout.edb");
    std::fs::rename(&design, &named_design).unwrap();
    std::fs::write(
        output.join("display.manifest"),
        "dbu_per_micron=1000\ndisplay.0000=archive.gdisplay\ndisplay.0001=extra.gdisplay\n",
    )
    .unwrap();
    let mut extra = metadata(0.5);
    extra["key"] = json!("extra");
    write_empty_map(&output.join("extra.gdisplay"), extra);
    let combined =
        assets_with_authority(&geometry.join("geometry.manifest"), Some(&named_design)).unwrap();
    assert_eq!(combined.len(), 2);
    assert_eq!(combined[0].0, geometry.join("workspace.gdisplay"));
    assert_eq!(combined[1].0, output.join("extra.gdisplay"));

    std::fs::remove_dir_all(output).unwrap();
}
