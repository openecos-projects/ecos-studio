//! Expand compact Replay object IDs against shared name tables.
use crate::replay::data::{read, Recording};
use anyhow::{ensure, Context, Result};
use chipgeom_format::replay_analysis::Analysis;

/// Stage-local reports can appear in geometry snapshots from later steps.
pub(super) fn belongs_to_step(step: &str, kind: &str) -> bool {
    match kind {
        "antenna" => super::step_kind(step) == "antennacheck",
        "rcx" | "drc" => super::step_kind(step) == kind,
        _ => true,
    }
}

pub fn load(record: &Recording) -> Result<Analysis> {
    let Some(path) = &record.manifest.analysis else {
        return Ok(Analysis::default());
    };
    let path = record.asset(path)?;
    let mut data: Analysis = read(&path)?;
    data.views
        .retain(|view| belongs_to_step(&record.manifest.step, &view.kind));
    expand_references(&mut data)?;
    if data.geometry_display {
        super::geometry_analysis::append(record, &mut data)?;
    }
    Ok(data)
}

pub fn expand_references(data: &mut Analysis) -> Result<()> {
    ensure!(
        matches!(
            data.schema.as_str(),
            "ecos.replay.analysis.v1" | "ecos.replay.analysis.v2"
        ),
        "Unsupported analysis schema"
    );
    for view in &mut data.views {
        for item in &mut view.items {
            ensure!(
                item.net_ref.is_none() || item.instance_ref.is_none(),
                "Ambiguous analysis reference"
            );
            if let Some(index) = item.net_ref {
                let name = data
                    .nets
                    .get(index)
                    .context("Invalid analysis net reference")?;
                item.label = name.clone();
                item.nets = vec![name.clone()];
            }
            if let Some(index) = item.instance_ref {
                let name = data
                    .instances
                    .get(index)
                    .context("Invalid analysis instance reference")?;
                item.label = name.clone();
                item.instances = vec![name.clone()];
            }
        }
    }
    Ok(())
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

pub(super) fn catalog(
    record: &Recording,
    geometry: Option<&super::data::CatalogGeometry>,
) -> Result<Vec<ViewClip>> {
    let Some(path) = &record.manifest.analysis else {
        return Ok(Vec::new());
    };
    let mut index: Analysis = read(&record.asset(path)?)?;
    if index.geometry_display {
        return super::geometry_analysis::catalog(
            record,
            &index.views,
            geometry.context("Missing analysis geometry")?,
        );
    }
    index
        .views
        .retain(|v| belongs_to_step(&record.manifest.step, &v.kind));
    super::timing::group_corners(&mut index);
    index.views.sort_by_key(|view| view.kind != "ir");
    let layers = if index.views.iter().any(|v| v.kind == "drc") {
        geometry.map_or(0, super::data::CatalogGeometry::routing_layer_count)
    } else {
        0
    };
    Ok(index
        .views
        .iter()
        .map(|v| {
            ViewClip::new(
                &v.kind,
                &v.label,
                v.items.len(),
                v.summary["status"] == "proven",
                layers,
            )
        })
        .collect())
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
        assert!(belongs_to_step("11_antenna_check_ecc", "antenna"));
        for step in ["floorplan", "routing", "filler", "drc", "sta", "harden"] {
            assert!(!belongs_to_step(step, "antenna"));
        }
    }

    #[test]
    fn drc_and_rcx_reports_normalize_numbered_and_tool_suffixed_steps() {
        assert!(belongs_to_step("10_drc_ecc", "drc"));
        assert!(belongs_to_step("DRC", "drc"));
        assert!(!belongs_to_step("13_rcx_ecc", "drc"));
        assert!(belongs_to_step("13_rcx_ecc", "rcx"));
        assert!(belongs_to_step("RCX", "rcx"));
        assert!(!belongs_to_step("10_drc_ecc", "rcx"));
        assert!(!belongs_to_step("08_filler_ecc", "rcx"));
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
        expand_references(&mut data).unwrap();
        assert_eq!(data.views[0].items[0].nets, ["clk"]);
        assert_eq!(data.views[0].items[1].instances, ["u"]);
        data.views[0].items[0].net_ref = Some(1);
        assert!(expand_references(&mut data).is_err());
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
