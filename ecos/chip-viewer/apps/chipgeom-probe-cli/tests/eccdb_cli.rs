use std::process::Command;

#[cfg(feature = "legacy-comparison")]
#[path = "../../../crates/eccdb-reader/tests/support/viewer_bundle.rs"]
mod bundle;

#[cfg(feature = "legacy-comparison")]
#[test]
fn probe_runs_binary_v3_query_and_benchmark_modes() {
    let fixture = bundle::bundle(eccdb_format::BinaryCodec::Zlib);
    for input in ["--eccdb", "--manifest"] {
        let output = Command::new(env!("CARGO_BIN_EXE_chipgeom-probe"))
            .arg("--legacy-comparison")
            .arg(input)
            .arg(fixture.path())
            .args([
                "--json",
                "--bench-open",
                "--bench-viewport",
                "--bench-point",
                "--layer",
                "7",
                "--bbox",
                "-1",
                "1",
                "25",
                "25",
                "--point",
                "15",
                "15",
                "--owner-type",
                "net_wire_segment",
                "--owner-id",
                "90",
                "--instance-name",
                "spacing",
                "--iterations",
                "2",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(report["schema_version"], 3);
        assert_eq!(report["instance_count"], 1);
        assert_eq!(report["shape_count"], 4);
        assert_eq!(
            report["owner_query"]["shape_ids"],
            serde_json::json!([2, 3, 4])
        );
        assert_eq!(report["bench_viewport"]["hits"], 1);
        assert_eq!(report["bench_point"]["hits"], 1);
        assert_eq!(report["cold_sample"]["hits"], 1);
        assert_eq!(report["cold_sample"]["trees_built"], 0);
        assert_eq!(report["clock_tree"]["nodes"], 1);
    }
}

#[test]
fn native_probe_queries_same_authority_from_domains_and_manifest() {
    use chip_view_backend::BackendSession;
    use chipgeom_format::{
        GeometryDeltaRecord, GeometryFileHeader, GeometryFileKind, GEOMETRY_FILE_HEADER_SIZE,
        GEOMETRY_FILE_MAGIC, GEOMETRY_SCHEMA_VERSION,
    };
    use std::{fs, path::Path, time::SystemTime};

    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let native = BackendSession::open_lef_def(
        &[fixture.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixture.join("bus_search.def").to_str().unwrap(),
    )
    .unwrap();
    let dir = std::env::temp_dir().join(format!(
        "native-probe-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    native
        .save_placement_snapshot(native.revision(), dir.to_str().unwrap())
        .unwrap();
    let geometry = dir.join("geometry");
    fs::create_dir(&geometry).unwrap();
    let manifest = geometry.join("geometry.manifest");
    fs::write(
        &manifest,
        "dbu_per_micron=1000\ndesign_version=5.6\ndirty_lod_tile_count=7\ndelta=geometry.delta.bin\n",
    )
    .unwrap();
    let deltas = [
        GeometryDeltaRecord {
            sequence_id: 7,
            command_id: 10,
            shape_id: 21,
            old_version: 2,
            new_version: 3,
            ..Default::default()
        },
        GeometryDeltaRecord {
            sequence_id: 4,
            ..Default::default()
        },
    ];
    let header = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: GeometryFileKind::Delta as u16,
        record_size: std::mem::size_of::<GeometryDeltaRecord>() as u32,
        record_count: deltas.len() as u64,
        payload_size: std::mem::size_of_val(&deltas) as u64,
        ..Default::default()
    };
    let mut bytes = bytemuck::bytes_of(&header).to_vec();
    bytes.extend_from_slice(bytemuck::cast_slice(&deltas));
    fs::write(geometry.join("geometry.delta.bin"), bytes).unwrap();

    for (flag, path) in [("--eccdb", &dir), ("--manifest", &manifest)] {
        let output = Command::new(env!("CARGO_BIN_EXE_chipgeom-probe"))
            .arg(flag)
            .arg(path)
            .args([
                "--json",
                "--bench-open",
                "--bench-viewport",
                "--bench-point",
                "--nearest",
                "--layer",
                "1",
                "--bbox",
                "0",
                "0",
                "3000",
                "2500",
                "--point",
                "1000",
                "1000",
                "--name",
                "BUS[0]",
                "--net-name",
                "BUS[0]",
                "--pin-name",
                "INPUT[0]",
                "--owner-type",
                "net_wire_segment",
                "--iterations",
                "2",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(report["backend"], "cxx");
        assert_eq!(report["net_count"], 6);
        assert_eq!(report["design"]["dbu_per_micron"], 1000);
        assert_eq!(report["site_count"], 1);
        assert_eq!(report["sites"][0]["name"], "CORE_SITE");
        assert_eq!(report["sites"][0]["class"], "CORE");
        assert_eq!(report["sites"][0]["symmetry"], "Y");
        assert_eq!(report["master_count"], 1);
        assert_eq!(report["masters"][0]["name"], "CELL");
        assert_eq!(report["masters"][0]["site"], "CORE_SITE");
        assert_eq!(report["masters"][0]["symmetry"], "X Y R90");
        assert_eq!(report["masters"][0]["term_count"], 1);
        assert_eq!(report["via_count"], 1);
        assert_eq!(report["vias"][0]["name"], "V12");
        assert_eq!(report["vias"][0]["type"], "fixed");
        assert_eq!(
            report["vias"][0]["layers"],
            serde_json::json!(["M1", "V1", "M2"])
        );
        assert_eq!(report["vias"][0]["is_default"], true);
        assert_eq!(report["bench_point"]["hits"], 1);
        assert_eq!(report["cold_sample"]["approximate"], true);
        assert_eq!(report["cold_sample"]["limit_reached"], false);
        let sample_candidates = report["cold_sample"]["candidates"].as_u64().unwrap();
        let sample_hits = report["cold_sample"]["hits"].as_u64().unwrap();
        assert!(sample_hits <= sample_candidates && sample_candidates <= 4096);
        assert!(report["bench_viewport"]["hits"].as_u64().unwrap() > 0);
        assert!(report["layer_query"]["candidates"].as_u64().unwrap() > 0);
        assert_eq!(
            report["bench_viewport"]["candidates"],
            report["layer_query"]["candidates"]
        );
        assert!(report["net_query"]["hits"].as_u64().unwrap() > 0);
        assert!(report["pin_query"]["hits"].as_u64().unwrap() > 0);
        assert_eq!(report["bench_queries"].as_array().unwrap().len(), 3);
        assert_eq!(report["schema_version"], 23);
        assert_eq!(report["design"]["version"], "5.8");
        assert_eq!(report["archive_schema"]["container_version"], 2);
        assert_eq!(
            report["archive_schema"]["domains"],
            serde_json::json!({"technology": 13, "library": 7, "design": 23})
        );
        if flag == "--manifest" {
            assert_eq!(report["snapshot_write"]["dirty_lod_tile_count"], 7);
            assert_eq!(report["design"]["version"], "5.8");
            assert_eq!(report["delta"]["count"], 2);
            assert_eq!(
                report["delta"]["latest"],
                serde_json::json!({"sequence_id": 7, "command_id": 10,
                    "shape_id": 21, "old_version": 2, "new_version": 3})
            );
        } else {
            assert_eq!(report["delta"]["count"], 0);
            assert!(report["delta"]["latest"].is_null());
        }
        assert_eq!(report["native_placement_history"]["undo_transactions"], 0);
        assert_eq!(report["net_query"]["endpoints"][0]["pin"], "INPUT[0]");
        assert_eq!(report["pin_query"]["endpoints"][0]["net"], "BUS[0]");
        let shape = report["net_query"]["shape_ids"][0].as_u64().unwrap();
        assert!(report["owner_query"]["hits"].as_u64().unwrap() > 0);
        assert_eq!(
            report["owner_query"]["owner_type_query"],
            "net_wire_segment"
        );
        let owner_id = native.entity_detail(shape).net;
        let owner_output = Command::new(env!("CARGO_BIN_EXE_chipgeom-probe"))
            .arg(flag)
            .arg(path)
            .args(["--json", "--owner-type", "net_wire_segment", "--owner-id"])
            .arg(owner_id.to_string())
            .output()
            .unwrap();
        assert!(
            owner_output.status.success(),
            "{}",
            String::from_utf8_lossy(&owner_output.stderr)
        );
        let owner_report: serde_json::Value = serde_json::from_slice(&owner_output.stdout).unwrap();
        assert!(owner_report["owner_query"]["shape_ids"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!(shape)));

        let output = Command::new(env!("CARGO_BIN_EXE_chipgeom-probe"))
            .arg(flag)
            .arg(path)
            .args([
                "--json",
                "--shape-id",
                &shape.to_string(),
                "--point",
                "9999",
                "9999",
                "--layer",
                "1",
                "--nearest",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let report: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(report["shape_query"]["geometry"][0]["kind"], "line");
        assert_eq!(report["shape_query"]["missing"], false);
        assert_eq!(report["shape_query"]["route"]["status"], "ROUTED");
        assert_eq!(report["shape_query"]["route"]["taper"], true);
        assert_eq!(report["shape_query"]["owner"]["type"], "net_wire_segment");
        assert_eq!(report["shape_query"]["owner"]["name"], "BUS[0]");
        assert!(report["shape_query"]["route"]["width"].is_null());
        assert!(report["shape_query"]["route"]["style"].is_null());
        assert_eq!(report["point_query"]["hits"], 0);
        assert!(
            report["point_query"]["nearest"]["distance_squared"]
                .as_u64()
                .unwrap()
                > 0
        );
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn native_probe_reports_connections_without_drawable_geometry() {
    use chip_view_backend::BackendSession;
    use serde_json::json;
    use std::{fs, path::Path};

    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let root = std::env::temp_dir().join(format!("native-probe-unplaced-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let def = root.join("connections.def");
    let source = fs::read_to_string(fixture.join("design_diagnostics.def"))
        .unwrap()
        .replace("U1 CELL + PLACED ( 4000 1000 ) N", "U1 CELL + UNPLACED")
        .replace("signal", "supply")
        .replace(
            "( U0 A ) ( PIN IN )",
            "( U0 A ) ( U1 A ) ( PIN IN ) ( PIN HIDDEN )",
        )
        .replace("( U0 A ) ( PIN OUT )", "( U0 A ) ( U1 A ) ( PIN OUT )");
    fs::write(&def, source).unwrap();
    let session = BackendSession::open_lef_def(
        &[fixture.join("placed_pin.lef").to_str().unwrap().to_owned()],
        def.to_str().unwrap(),
    )
    .unwrap();
    let domains = root.join("domains");
    session
        .save_placement_snapshot(session.revision(), domains.to_str().unwrap())
        .unwrap();

    let query = |pin, full| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_chipgeom-probe"));
        command.arg("--eccdb").arg(&domains).args([
            "--json",
            "--net-name",
            "supply",
            "--instance-name",
            "U1",
            "--pin-name",
            pin,
            "--iterations",
            "1",
        ]);
        if full {
            command.arg("--connectivity");
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap()
    };
    let unplaced = query("U1/A", false);
    assert_eq!(unplaced["instance_query"]["hits"], 0);
    assert_eq!(unplaced["pin_query"]["hits"], 0);
    let instance_endpoints = json!([
        {"net":"supply","kind":"signal","special_net":false,"type":"instance","instance":"U1","pin":"A","master":"CELL"},
        {"net":"supply","kind":"power","special_net":true,"type":"instance","instance":"U1","pin":"A","master":"CELL"}
    ]);
    assert_eq!(unplaced["instance_query"]["endpoints"], instance_endpoints);
    assert_eq!(unplaced["pin_query"]["endpoints"], instance_endpoints);
    assert_eq!(
        unplaced["net_query"]["endpoints"].as_array().unwrap().len(),
        8
    );

    let io = query("HIDDEN", true);
    assert_eq!(io["pin_query"]["hits"], 0);
    assert_eq!(
        io["pin_query"]["endpoints"],
        json!([{"net":"supply","kind":"power","special_net":true,"type":"io","instance":"","pin":"HIDDEN","master":""}])
    );
    assert!(unplaced.get("connectivity").is_none());
    let full = io["connectivity"].as_array().unwrap();
    assert_eq!(
        full.len() as u64,
        io["connectivity_count"].as_u64().unwrap()
    );
    assert!(
        full.contains(&json!({"net":"supply","kind":"power","special_net":true,
        "endpoint_type":"io","instance":"","pin":"HIDDEN","master":""}))
    );
    assert!(
        full.contains(&json!({"net":"supply","kind":"signal","special_net":false,
        "endpoint_type":"instance","instance":"U1","pin":"A","master":"CELL"}))
    );
    fs::remove_dir_all(root).unwrap();
}
