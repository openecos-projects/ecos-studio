//! Native display assets are already bound by Recording's geometry fingerprint set.
use super::data::Recording;
use anyhow::{Context, Result};
use chipgeom_format::replay_analysis::{Analysis, Item, View};
use chipgeom_reader::display::DisplayAsset;
use serde_json::{json, Value};
use std::path::Path;

pub fn append(record: &Recording, data: &mut Analysis) -> Result<()> {
    let path = record
        .final_geometry_path()?
        .context("Missing analysis geometry")?;
    let mut assets = crate::geometry_maps::assets(&path)?;
    if let Some(path) = legacy_drc(&path, &record.manifest.step)? {
        let asset = DisplayAsset::open(&path)?;
        assets.push((path, asset));
    }
    let power_names = assets
        .iter()
        .find(|(_, a)| a.metadata["kind"] == "power_instances")
        .map(|(_, a)| a.clone());
    for (_, asset) in assets {
        let m = &asset.metadata;
        let kind = m["kind"].as_str().unwrap_or("");
        if !super::analysis_data::belongs_to_step(&record.manifest.step, kind) {
            continue;
        }
        if !matches!(
            kind,
            "ir" | "em" | "power" | "drc" | "antenna" | "lvs" | "timing" | "rcx"
        ) {
            continue;
        }
        if kind == "ir" && m["layer"].as_str().is_some_and(|s| !s.is_empty()) {
            continue;
        }
        let mut view = View {
            label: m["label"].as_str().unwrap_or(kind).into(),
            kind: kind.into(),
            basis: "final".into(),
            unit: m["unit"].as_str().unwrap_or("").into(),
            items: Vec::new(),
            summary: m.clone(),
        };
        if kind == "ir" {
            view.summary["geometry_network"] = m["network"].clone();
            data.views.push(view);
            continue;
        }
        if kind == "power" {
            for i in 0..asset.count {
                let c = asset.cell(i)?;
                let b = c.bounds;
                view.items.push(Item {
                    label: power_names
                        .as_ref()
                        .map(|a| a.record::<String>(i))
                        .transpose()?
                        .unwrap_or_else(|| format!("Cell {i}")),
                    value: Some(c.value),
                    bboxes: vec![[b.lx.into(), b.ly.into(), b.hx.into(), b.hy.into()]],
                    ..Default::default()
                });
            }
        } else {
            for i in 0..asset.count {
                let row: Value = asset.record(i)?;
                let item = match kind {
                    "em" | "rcx" => serde_json::from_value(row)?,
                    "timing" => Item {
                        label: format!(
                            "{} → {}",
                            row["start_point"].as_str().unwrap_or("?"),
                            row["end_point"].as_str().unwrap_or("?")
                        ),
                        value: row["slack_ns"].as_f64(),
                        details: row,
                        ..Default::default()
                    },
                    "drc" => Item {
                        label: row["type"].as_str().unwrap_or("DRC").into(),
                        bboxes: vec![[
                            integer(&row, "llx")?,
                            integer(&row, "lly")?,
                            integer(&row, "urx")?,
                            integer(&row, "ury")?,
                        ]],
                        nets: strings(&row["net"]),
                        instances: strings(&row["inst"]),
                        details: row,
                        ..Default::default()
                    },
                    "antenna" => {
                        let b = &row["location"];
                        Item {
                            label: row["type"].as_str().unwrap_or("Antenna").into(),
                            value: row["ratio"].as_f64(),
                            nets: strings(&row["net"]),
                            instances: strings(&row["instance"]),
                            bboxes: vec![[
                                integer(b, "lx")?,
                                integer(b, "ly")?,
                                integer(b, "hx")?,
                                integer(b, "hy")?,
                            ]],
                            details: row,
                            ..Default::default()
                        }
                    }
                    "lvs" => {
                        let boxes = row["shapes"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|s| serde_json::from_value(s["rect"].clone()))
                            .collect::<std::result::Result<Vec<_>, _>>()?;
                        Item {
                            label: row["type"].as_str().unwrap_or("LVS").into(),
                            nets: strings(&row["net"]),
                            instances: strings(&row["instance"]),
                            bboxes: boxes,
                            details: row,
                            ..Default::default()
                        }
                    }
                    _ => unreachable!(),
                };
                view.items.push(item);
            }
        }
        if kind == "timing" {
            for analysis_type in ["setup", "hold"] {
                let items = view
                    .items
                    .iter_mut()
                    .filter(|i| i.details["analysis_type"] == analysis_type)
                    .map(std::mem::take)
                    .collect::<Vec<_>>();
                if !items.is_empty() {
                    data.views.push(View {
                        label: format!(
                            "{} · {analysis_type}",
                            m["corner"].as_str().unwrap_or("unknown")
                        ),
                        kind: "timing".into(),
                        basis: "final".into(),
                        unit: "ns".into(),
                        items,
                        summary: json!({"corner":m["corner"],"analysis_type":analysis_type}),
                    });
                }
            }
        } else {
            data.views.push(view);
        }
    }
    Ok(())
}

pub(super) fn append_embedded_drc(record: &Recording, data: &mut Analysis) -> Result<()> {
    use chip_model::DrcSource;
    use chip_view_db::ChipViewDb;

    if !super::analysis_data::belongs_to_step(&record.manifest.step, "drc")
        || data
            .views
            .iter()
            .any(|view| view.kind == "drc" && !view.items.is_empty())
    {
        return Ok(());
    }
    let Some(path) = record
        .final_geometry_path()?
        .filter(|path| ChipViewDb::is_eccdb_path(path))
    else {
        return Ok(());
    };
    let db = ChipViewDb::open(path)?;
    let Some(DrcSource::Violations(violations)) = db.drc_source() else {
        return Ok(());
    };
    if violations.is_empty() && data.views.iter().any(|view| view.kind == "drc") {
        return Ok(());
    }
    data.views.retain(|view| view.kind != "drc");
    data.views.push(View {
        label: "DRC violations".into(),
        kind: "drc".into(),
        basis: "final".into(),
        unit: String::new(),
        items: violations.iter().map(|violation| {
            let b = violation.bbox;
            Item {
                label: violation.drc_type.clone(),
                bboxes: vec![[b.lx.into(), b.ly.into(), b.hx.into(), b.hy.into()]],
                nets: violation.nets.clone(),
                instances: violation.insts.clone(),
                details: json!({"layer": violation.layer, "required_size": violation.required_size}),
                ..Default::default()
            }
        }).collect(),
        summary: json!({"reported_violations":violations.len()}),
    });
    Ok(())
}

fn legacy_drc(path: &Path, step: &str) -> Result<Option<std::path::PathBuf>> {
    if chip_view_db::ChipViewDb::is_eccdb_path(path)
        || !super::analysis_data::belongs_to_step(step, "drc")
    {
        return Ok(None);
    }
    Ok(chipgeom_reader::read_manifest(path)?
        .drc
        .filter(|path| path.extension().is_some_and(|ext| ext == "gdisplay")))
}

fn integer(value: &Value, key: &str) -> Result<i64> {
    value[key]
        .as_i64()
        .with_context(|| format!("Missing geometry analysis {key}"))
}

fn strings(value: &Value) -> Vec<String> {
    if let Some(text) = value.as_str() {
        return if text.is_empty() {
            Vec::new()
        } else {
            vec![text.to_owned()]
        };
    }
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

// Timeline planning reads only small catalogs. Record decoding waits until this
// step is selected, so opening Replay does not materialize every analysis twice.
pub(super) fn catalog(
    record: &Recording,
    inline: &[View],
) -> Result<Vec<super::analysis_data::ViewClip>> {
    use super::analysis_data::ViewClip;
    let path = record
        .final_geometry_path()?
        .context("Missing analysis geometry")?;
    let step = &record.manifest.step;
    let mut corners = std::collections::BTreeSet::new();
    let layers = std::cell::OnceCell::new();
    let mut views = Vec::new();
    let mut include = |kind: &str, label: &str, items: usize, proven: bool| {
        if !super::analysis_data::belongs_to_step(step, kind)
            || (kind == "timing" && !corners.insert(label.to_owned()))
        {
            return;
        }
        let routing_layers = if kind == "drc" {
            *layers
                .get_or_init(|| super::layer_focus::routing_layers(record).map_or(0, |v| v.len()))
        } else {
            0
        };
        views.push(ViewClip::new(kind, label, items, proven, routing_layers));
    };
    for view in inline {
        let label = if view.kind == "timing" {
            super::timing::corner_name(view)
        } else {
            &view.label
        };
        include(
            &view.kind,
            label,
            view.items.len(),
            view.summary["status"] == "proven",
        );
    }
    let mut assets = crate::geometry_maps::assets(&path)?;
    if let Some(drc) = legacy_drc(&path, step)? {
        let asset = DisplayAsset::open(&drc)?;
        assets.push((drc, asset));
    }
    for (_, asset) in assets {
        let meta = &asset.metadata;
        let kind = meta["kind"].as_str().unwrap_or("");
        let label = meta["label"].as_str().unwrap_or(kind);
        match kind {
            "ir" if meta["layer"].as_str().is_none_or(str::is_empty) => {
                include(kind, label, asset.count, false)
            }
            "timing" if asset.count > 0 => {
                include(
                    kind,
                    meta["corner"].as_str().unwrap_or("unknown"),
                    asset.count,
                    false,
                );
            }
            "em" | "antenna" | "lvs" | "rcx" | "power" | "drc" => {
                include(kind, label, asset.count, false)
            }
            _ => {}
        }
    }
    views.sort_by_key(|view| view.kind != "ir");
    Ok(views)
}
