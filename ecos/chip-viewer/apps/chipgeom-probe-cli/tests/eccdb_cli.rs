use std::process::Command;

#[path = "../../../crates/chip-view-db/tests/support/bundle.rs"]
mod bundle;

#[test]
fn probe_runs_binary_v3_query_and_benchmark_modes() {
    let fixture = bundle::bundle(eccdb_format::BinaryCodec::Zlib);
    for input in ["--eccdb", "--manifest"] {
        let output = Command::new(env!("CARGO_BIN_EXE_chipgeom-probe"))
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
