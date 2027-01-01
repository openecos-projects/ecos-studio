use chip_view_backend::{load_findings, read_replay_findings, FindingRow};
use std::{fs, path::PathBuf};

struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("cv-findings-{}-{name}", std::process::id()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn write(&self, name: &str, data: impl AsRef<[u8]>) -> String {
        let path = self.0.join(name);
        fs::write(&path, data).unwrap();
        path.to_str().unwrap().to_owned()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn drc_keeps_reported_counts_separate_from_indexed_findings() {
    let files = Scratch::new("drc");
    let data = files.write(
        "drc.json",
        r#"{"drc":{"distribution":{"Spacing":{"number":8,"layers":{"M1":{"number":7,"list":[
            {"llx":25,"lly":14,"urx":4,"ury":8,"net":["N1",99],"inst":["U1"],"required_size":3.6},
            {"llx":4294967296,"lly":0,"urx":12,"ury":2}
        ]}}}}}}"#,
    );
    let stats = files.write("drc.csv", "Type,M1,M2,Total\nSpacing,2,3,100\nArea,0,6,6\n");
    let report = load_findings(false, &data, "", &stats, Vec::new()).unwrap();
    assert!(report.error.is_empty());
    assert_eq!(report.rows.len(), 1);
    let row = &report.rows[0];
    assert_eq!(row.bounds, [4, 8, 25, 14]);
    assert_eq!(row.layer, "m1");
    assert_eq!(row.nets, ["N1"]);
    assert_eq!(row.instances, ["U1"]);
    assert!(row.has_required_size);
    assert_eq!(row.required_size, 4);
    assert_eq!(report.counts[0].kind, "Area");
    let spacing = &report.counts[1];
    assert_eq!(spacing.total, 8);
    assert_eq!(
        spacing
            .layers
            .iter()
            .map(|row| (&*row.layer, row.count))
            .collect::<Vec<_>>(),
        [("m1", 7), ("m2", 3)],
    );
    assert_eq!(report.index.intersecting(&[25, 14, 28, 15]), [0]);
    assert!(report.index.intersecting(&[26, 15, 28, 16]).is_empty());
    assert_eq!(report.index.visible_count(&["Spacing".into()], &[]), 1);
    assert_eq!(
        report
            .index
            .visible_count(&["Spacing".into()], &["m1".into()]),
        0
    );
    assert_eq!(report.index.visible_count(&["Area".into()], &[]), 0);
}

#[test]
fn antenna_preserves_ecc_fields_and_missing_optional_values() {
    let files = Scratch::new("antenna");
    let data = files.write(
        "antenna.json",
        r#"{"violations":[
            {"type":"Gate","layer":"M2","location":{"lx":-4,"ly":2,"hx":20,"hy":3},"net":"N","instance":"U0"},
            {"type":"Gate","layer":"M2","llx":30,"lly":0,"urx":40,"ury":4,"net":["A","B"],"inst":["U1"]}
        ]}"#,
    );
    let report = load_findings(true, &data, "", "", Vec::new()).unwrap();
    assert!(report.error.is_empty());
    assert_eq!(report.rows.len(), 2);
    assert_eq!(report.rows[0].nets, ["N"]);
    assert_eq!(report.rows[0].instances, ["U0"]);
    assert!(!report.rows[0].has_required_size);
    assert_eq!(report.rows[1].nets, ["A", "B"]);
    assert_eq!(report.counts[0].total, 2);
    assert_eq!(report.index.intersecting(&[28, 2, 35, 3]), [1]);
}

#[test]
fn malformed_external_sources_preserve_embedded_geometry_and_errors() {
    let files = Scratch::new("fallback");
    let data = files.write("drc.json", r#"{"drc":{"distribution":[]}}"#);
    let missing = files.0.join("missing.csv");
    let embedded = FindingRow {
        kind: "Density".into(),
        layer: "m4".into(),
        bounds: [1, 2, 3, 4],
        has_required_size: false,
        required_size: 0,
        nets: Vec::new(),
        instances: Vec::new(),
    };
    let report =
        load_findings(false, &data, "", missing.to_str().unwrap(), vec![embedded]).unwrap();
    assert!(report.error.contains("DRC data"));
    assert!(report.error.contains("DRC statistics"));
    assert_eq!(report.counts[0].total, 1);
    assert_eq!(report.index.intersecting(&[2, 3, 2, 3]), [0]);
}

#[test]
fn indexed_display_records_use_the_same_provider() {
    let files = Scratch::new("display");
    let metadata = br#"{"key":"drc","kind":"drc","label":"DRC"}"#;
    // One MessagePack map with type/layer and four integer coordinates.
    let record = b"\x86\xa4type\xa4Area\xa5layer\xa2M1\xa3llx\x01\xa3lly\x02\xa3urx\x03\xa3ury\x04";
    let mut bytes = b"ECOSDSP1".to_vec();
    for field in [1_u32, 2, metadata.len() as u32, 0] {
        bytes.extend_from_slice(&field.to_le_bytes());
    }
    bytes.extend_from_slice(&1_u64.to_le_bytes());
    bytes.extend_from_slice(&(40 + metadata.len() as u64 + record.len() as u64).to_le_bytes());
    bytes.extend_from_slice(metadata);
    bytes.extend_from_slice(record);
    bytes.extend_from_slice(&0_u64.to_le_bytes());
    bytes.extend_from_slice(&(record.len() as u64).to_le_bytes());
    let data = files.write("drc.gdisplay", &bytes);
    let report = load_findings(false, &data, "", "", Vec::new()).unwrap();
    assert!(report.error.is_empty(), "{}", report.error);
    assert_eq!(report.rows[0].kind, "Area");
    assert_eq!(report.rows[0].bounds, [1, 2, 3, 4]);
    assert_eq!(report.index.intersecting(&[1, 2, 3, 4]), [0]);
    let replay = read_replay_findings(&data, false).unwrap();
    assert_eq!(replay[0].finding.bounds, report.rows[0].bounds);
    assert!(replay[0].details_json.contains("\"type\":\"Area\""));
    assert!(!load_findings(true, &data, "", "", Vec::new())
        .unwrap()
        .error
        .is_empty());
}
