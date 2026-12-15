//! Expand compact Replay object IDs against shared name tables.
use crate::replay::data::Recording;
use anyhow::Result;
use chip_view_backend::{expand_replay_analysis_references, read_replay_analysis};
use chipgeom_format::replay_analysis::Analysis;

/// Stage-local reports can appear in geometry snapshots from later steps.
pub(super) use chip_view_backend::replay_report_belongs_to_step as belongs_to_step;

pub fn load(record: &Recording) -> Result<Analysis> {
    let mut data = Analysis::default();
    if let Some(path) = &record.manifest.analysis {
        data = read_replay_analysis(&record.asset(path)?).map_err(anyhow::Error::from_boxed)?;
        data.views
            .retain(|view| belongs_to_step(&record.manifest.step, &view.kind));
        expand_replay_analysis_references(&mut data)?;
        if data.geometry_display {
            if let Err(error) = super::geometry_analysis::append(record, &mut data) {
                data.unavailable
                    .push(format!("Replay display reports: {error:#}"));
            }
        }
    }
    if let Err(error) = super::geometry_analysis::append_embedded_drc(record, &mut data) {
        data.unavailable
            .push(format!("Replay embedded DRC: {error:#}"));
    }
    Ok(data)
}

pub(super) fn view_seconds(kind: &str, routing_layers: usize) -> f64 {
    match kind {
        "drc" => super::drc_review::duration(routing_layers),
        "timing" => super::timing::CORNER_SECONDS,
        "power" | "ir" => 4.0,
        "rcx" => super::rcx::CORNER_SECONDS,
        _ => super::plan::MAP_SECONDS,
    }
}

#[derive(Clone)]
pub(super) struct ViewClip {
    pub kind: String,
    pub label: String,
    pub items: usize,
    pub proven: bool,
    pub seconds: f64,
}

impl ViewClip {
    pub fn new(kind: &str, label: &str, items: usize, proven: bool, layers: usize) -> Self {
        Self {
            kind: kind.into(),
            label: label.into(),
            items,
            proven,
            seconds: view_seconds(kind, layers),
        }
    }
}

pub(super) fn catalog(record: &Recording) -> Result<Vec<ViewClip>> {
    let index: Analysis = record
        .manifest
        .analysis
        .as_ref()
        .map(|path| read_replay_analysis(&record.asset(path)?).map_err(anyhow::Error::from_boxed))
        .transpose()?
        .unwrap_or_default();
    super::geometry_analysis::catalog(record, &index)
}

#[cfg(test)]
pub fn duration(record: &Recording) -> Result<f64> {
    Ok(catalog(record, record.catalog_geometry()?.as_ref())?
        .iter()
        .map(|view| view.seconds)
        .sum())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn antenna_report_belongs_to_antenna_check_only() {
        assert!(belongs_to_step("antenna_check", "antenna"));
        assert!(belongs_to_step("Antenna Check", "antenna"));
        for step in ["floorplan", "routing", "filler", "drc", "sta", "harden"] {
            assert!(!belongs_to_step(step, "antenna"));
        }
    }

    #[test]
    fn broken_frozen_reports_keep_inline_views_and_timeline() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let mut record = fixture.open();
        record.manifest.analysis = Some("index.json".into());
        record.manifest.final_geometry = Some("missing.manifest".into());
        record.manifest.step = "rcx".into();
        fixture.write(
            "attempts/a/index.json",
            serde_json::json!({
                "schema": "ecos.replay.analysis.v2",
                "geometry_display": true,
                "views": [{"kind":"rcx", "basis":"final", "label":"Inline corner", "items":[]}]
            }),
        );
        let analysis = load(&record).unwrap();
        assert_eq!(analysis.views[0].label, "Inline corner");
        assert!(analysis.unavailable[0].contains("Replay display reports"));
        assert_eq!(catalog(&record).unwrap()[0].label, "Inline corner");
    }

    #[test]
    fn frozen_antenna_display_keeps_ratio_and_objects_only_in_its_own_step() {
        use chipgeom_format::display::{HEADER_SIZE, MAGIC, RECORDS, VERSION};
        let fixture = crate::replay::data::tests::Fixture::new();
        let mut recording = fixture.open();
        recording.manifest.analysis = Some("index.json".into());
        recording.manifest.final_geometry = Some("geometry.manifest".into());
        recording.manifest.step = "antenna_check".into();
        fixture.write(
            "attempts/a/index.json",
            serde_json::json!({
                "schema": "ecos.replay.analysis.v2", "geometry_display": true, "views": [],
            }),
        );
        let folder = fixture.0.join("attempts/a");
        std::fs::write(
            folder.join("geometry.manifest"),
            "schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\nmeta=m\nshapes=s\nowners=o\npayload=p\nnames=n\nname_index=i\nsidmap=a\nview=v\ndisplay.antenna=antenna.gdisplay\n",
        ).unwrap();
        let metadata = br#"{"key":"antenna","kind":"antenna","label":"Antenna"}"#;
        let row = rmp_serde::to_vec_named(&serde_json::json!({
            "type":"Gate", "layer":"M1", "net":"N0", "instance":"U0", "ratio":1.25,
            "location":{"lx":1,"ly":2,"hx":7,"hy":8},
        }))
        .unwrap();
        let mut bytes = MAGIC.to_vec();
        for field in [VERSION, RECORDS, metadata.len() as u32, 0] {
            bytes.extend(field.to_le_bytes());
        }
        bytes.extend(1_u64.to_le_bytes());
        bytes.extend(((HEADER_SIZE + metadata.len() + row.len()) as u64).to_le_bytes());
        bytes.extend(metadata);
        bytes.extend(&row);
        bytes.extend(0_u64.to_le_bytes());
        bytes.extend((row.len() as u64).to_le_bytes());
        std::fs::write(folder.join("antenna.gdisplay"), bytes).unwrap();

        let analysis = load(&recording).unwrap();
        assert_eq!(analysis.views.len(), 1);
        let item = &analysis.views[0].items[0];
        assert_eq!(item.label, "Gate");
        assert_eq!(item.value, Some(1.25));
        assert_eq!(item.bboxes, [[1, 2, 7, 8]]);
        assert_eq!(item.nets, ["N0"]);
        assert_eq!(item.instances, ["U0"]);
        assert_eq!(item.details["layer"], "M1");
        recording.manifest.step = "routing".into();
        assert!(load(&recording).unwrap().views.is_empty());
    }

    #[test]
    fn frozen_power_and_rcx_keep_results_bound_to_their_source() {
        use chipgeom_format::display::{CELLS, CELL_SIZE, HEADER_SIZE, MAGIC, RECORDS, VERSION};
        use serde_json::json;

        fn header(encoding: u32, metadata: &[u8], count: u64, stride: u32, index: u64) -> Vec<u8> {
            let mut bytes = MAGIC.to_vec();
            for field in [VERSION, encoding, metadata.len() as u32, stride] {
                bytes.extend(field.to_le_bytes());
            }
            bytes.extend(count.to_le_bytes());
            bytes.extend(index.to_le_bytes());
            bytes.extend(metadata);
            bytes
        }

        let fixture = crate::replay::data::tests::Fixture::new();
        let mut record = fixture.open();
        record.manifest.analysis = Some("index.json".into());
        record.manifest.final_geometry = Some("geometry.manifest".into());
        record.manifest.step = "rcx".into();
        fixture.write(
            "attempts/a/index.json",
            json!({"schema": "ecos.replay.analysis.v2", "geometry_display": true, "views": []}),
        );
        let root = fixture.0.join("attempts/a");
        std::fs::write(
            root.join("geometry.manifest"),
            "schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\nmeta=m\nshapes=s\nowners=o\npayload=p\nnames=n\nname_index=i\nsidmap=a\nview=v\ndisplay.names=names.gdisplay\ndisplay.power=power.gdisplay\ndisplay.rcx=rcx.gdisplay\n",
        ).unwrap();

        let power_meta = br#"{"key":"power","kind":"power","label":"Total","unit":"W"}"#;
        let mut power = header(CELLS, power_meta, 2, CELL_SIZE as u32, 0);
        for (row, x, value) in [(7i32, 20i32, 1.5f64), (2, -10, 3.0)] {
            for field in [row, 0, x, 1, x + 2, 3] {
                power.extend(field.to_le_bytes());
            }
            power.extend(value.to_le_bytes());
        }
        std::fs::write(root.join("power.gdisplay"), power).unwrap();
        let write_rows = |name, metadata: &[u8], rows: &[serde_json::Value]| {
            let mut data = Vec::new();
            let mut offsets = vec![0u64];
            for row in rows {
                data.extend(rmp_serde::to_vec_named(row).unwrap());
                offsets.push(data.len() as u64);
            }
            let offset = (HEADER_SIZE + metadata.len() + data.len()) as u64;
            let mut bytes = header(RECORDS, metadata, rows.len() as u64, 0, offset);
            bytes.extend(data);
            for index in offsets {
                bytes.extend(index.to_le_bytes());
            }
            std::fs::write(root.join(name), bytes).unwrap();
        };
        write_rows(
            "names.gdisplay",
            br#"{"key":"names","kind":"power_instances","label":"Cells"}"#,
            &[json!("U7"), json!("U2")],
        );
        write_rows(
            "rcx.gdisplay",
            br#"{"key":"rcx","kind":"rcx","label":"Typical","unit":"pF"}"#,
            &[json!({"label":"clk","nets":["clk"],"value":0.25,"details":{"corner":"typ"}})],
        );

        let data = load(&record).unwrap();
        let power = data.views.iter().find(|view| view.kind == "power").unwrap();
        assert_eq!(power.unit, "W");
        assert_eq!(power.items[0].label, "U7");
        assert_eq!(power.items[1].label, "U2");
        assert_eq!(power.items[1].value, Some(3.0));
        assert_eq!(power.items[1].bboxes, [[-10, 1, -8, 3]]);
        let rcx = data.views.iter().find(|view| view.kind == "rcx").unwrap();
        assert_eq!(rcx.items[0].nets, ["clk"]);
        assert_eq!(rcx.items[0].details["corner"], "typ");

        // A record with a valid asset header but invalid power name must not
        // discard the decoded locations, or the unrelated RCX overlay.
        write_rows(
            "names.gdisplay",
            br#"{"key":"names","kind":"power_instances","label":"Cells"}"#,
            &[json!("U7"), json!(7)],
        );
        let data = load(&record).unwrap();
        let power = data.views.iter().find(|view| view.kind == "power").unwrap();
        assert_eq!(power.items[1].label, "Cell 1");
        assert_eq!(power.items[1].value, Some(3.0));
        assert!(data.views.iter().any(|view| view.kind == "rcx"));
        assert!(data
            .unavailable
            .iter()
            .any(|error| error.contains("instance labels")));

        std::fs::write(root.join("names.gdisplay"), b"bad frozen display header").unwrap();
        let data = load(&record).unwrap();
        assert!(data
            .unavailable
            .iter()
            .any(|error| error.contains("names.gdisplay")));
        let power = data.views.iter().find(|view| view.kind == "power").unwrap();
        assert_eq!(power.items[1].label, "Cell 1");
        assert_eq!(power.items[1].value, Some(3.0));
        assert!(data.views.iter().any(|view| view.kind == "rcx"));
        record.manifest.step = "routing".into();
        assert!(load(&record)
            .unwrap()
            .views
            .iter()
            .all(|view| view.kind != "rcx"));
    }

    #[test]
    fn geometry_duration_counts_inline_views_and_groups_timing_corners() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let mut record = fixture.open();
        record.manifest.analysis = Some("index.json".into());
        record.manifest.final_geometry = Some("geometry.manifest".into());
        record.manifest.step = "sta".into();
        std::fs::write(fixture.0.join("attempts/a/geometry.manifest"),
            "schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\nmeta=m\nshapes=s\nowners=o\npayload=p\nnames=n\nname_index=i\nsidmap=a\nview=v\ndrc=drc.gdisplay\n").unwrap();
        fixture.write(
            "attempts/a/index.json",
            serde_json::json!({"schema":"ecos.replay.analysis.v2","geometry_display":true,"views":[
                {"label":"fast · setup","kind":"timing","basis":"final","items":[]},
                {"label":"fast · hold","kind":"timing","basis":"final","items":[]},
                {"label":"slow · setup","kind":"timing","basis":"final","items":[]}
            ]}),
        );
        let planned = duration(&record).unwrap();
        assert_eq!(planned, 2.0 * super::super::timing::CORNER_SECONDS);
        assert_eq!(
            planned,
            super::super::analysis::ReplayAnalysis::open(&record).duration()
        );
    }
    #[test]
    fn compact_references_preserve_names_and_reject_invalid_ids() {
        let mut data: Analysis = serde_json::from_value(serde_json::json!({
            "schema":"ecos.replay.analysis.v2","nets":["clk"],"instances":["u"],
            "views":[{"label":"v","kind":"rcx","basis":"final","items":[{"net_ref":0,"value":1.0},{"instance_ref":0,"value":2.0}]}]
        })).unwrap();
        expand_replay_analysis_references(&mut data).unwrap();
        assert_eq!(data.views[0].items[0].nets, ["clk"]);
        assert_eq!(data.views[0].items[1].instances, ["u"]);
        data.views[0].items[0].net_ref = Some(1);
        assert!(expand_replay_analysis_references(&mut data).is_err());
        data.views[0].items[0].net_ref = Some(usize::MAX);
        assert!(expand_replay_analysis_references(&mut data).is_err());
        data.views[0].items[0].net_ref = Some(0);
        data.views[0].items[0].instance_ref = Some(0);
        assert!(expand_replay_analysis_references(&mut data).is_err());
    }

    #[test]
    fn same_rcx_report_only_adds_views_and_time_to_its_own_step() {
        let fixture = crate::replay::data::tests::Fixture::new();
        fixture.write(
            "attempts/a/index.json",
            serde_json::json!({
                "schema":"ecos.replay.analysis.v2", "views":[
                    {"kind":"rcx", "label":"TYPICAL SPEF extraction", "basis":"final", "items":[]}
                ]
            }),
        );
        let mut record = fixture.open();
        record.manifest.analysis = Some("index.json".into());
        record.manifest.step = "RCX".into();
        assert_eq!(load(&record).unwrap().views.len(), 1);
        assert_eq!(
            duration(&record).unwrap(),
            super::super::rcx::CORNER_SECONDS
        );
        record.manifest.step = "filler".into();
        assert!(load(&record).unwrap().views.is_empty());
        assert_eq!(duration(&record).unwrap(), 0.0);
    }
}
