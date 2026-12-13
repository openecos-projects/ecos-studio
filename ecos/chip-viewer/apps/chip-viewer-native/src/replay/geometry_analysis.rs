//! Native display assets are listed in the recording's geometry inventory.
use super::data::Recording;
use anyhow::{Context, Result};
use chip_view_backend::map_grid::DisplayAsset;
use chipgeom_format::replay_analysis::{Analysis, Item, View};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn display_assets(record: &Recording) -> Result<crate::geometry_maps::FrozenReportAssets> {
    let path = record
        .final_geometry_path()?
        .context("Missing analysis geometry")?;
    let mut reports = crate::geometry_maps::frozen_report_assets(&path)?;
    if let Some(drc) = legacy_drc(&path, &record.manifest.step)? {
        if !reports.assets.iter().any(|(path, _)| path == &drc) {
            match DisplayAsset::open(&drc) {
                Ok(asset) => reports.assets.push((drc, asset)),
                Err(error) => reports.errors.push(format!("{}: {error:#}", drc.display())),
            }
        }
    }
    Ok(reports)
}

pub fn append(record: &Recording, data: &mut Analysis) -> Result<()> {
    let reports = display_assets(record)?;
    data.unavailable.extend(reports.errors);
    let assets = reports.assets;
    let power_names = assets
        .iter()
        .find(|(_, a)| a.metadata["kind"] == "power_instances")
        .map(|(_, a)| a.clone());
    for (asset_path, asset) in assets {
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
        if let Err(error) = append_asset(&asset_path, &asset, power_names.as_ref(), data) {
            data.unavailable
                .push(format!("{}: {error:#}", asset_path.display()));
        }
    }
    Ok(())
}

fn append_asset(
    asset_path: &Path,
    asset: &DisplayAsset,
    power_names: Option<&DisplayAsset>,
    data: &mut Analysis,
) -> Result<()> {
    let m = &asset.metadata;
    let kind = m["kind"].as_str().unwrap_or("");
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
        return Ok(());
    }
    if matches!(kind, "drc" | "antenna") {
        let source = asset_path
            .to_str()
            .context("Replay finding path is not UTF-8")?;
        let antenna = kind == "antenna";
        for row in chip_view_backend::read_replay_findings(source, antenna)? {
            let details: Value = serde_json::from_str(&row.details_json)?;
            view.items.push(Item {
                label: row.finding.kind,
                value: if antenna {
                    details["ratio"].as_f64()
                } else {
                    None
                },
                bboxes: vec![row.finding.bounds.map(i64::from)],
                nets: row.finding.nets,
                instances: row.finding.instances,
                details,
                ..Default::default()
            });
        }
        data.views.push(view);
        return Ok(());
    }
    if kind == "lvs" {
        let source = asset_path
            .to_str()
            .context("Replay LVS path is not UTF-8")?;
        for row in chip_view_backend::read_replay_lvs(source)? {
            view.items.push(Item {
                label: row.label,
                bboxes: row.bboxes.into_iter().map(|bbox| bbox.bounds).collect(),
                nets: row.nets,
                instances: row.instances,
                details: serde_json::from_str(&row.details_json)?,
                ..Default::default()
            });
        }
        data.views.push(view);
        return Ok(());
    }
    if kind == "timing" {
        return append_timing(asset_path, m, data);
    }
    if kind == "power" {
        let cells = chip_view_backend::map_grid::read_replay_power_cells(asset.as_bytes())?;
        let names = match power_names
            .map(|asset| chip_view_backend::read_replay_power_names(asset.as_bytes(), cells.len()))
            .transpose()
        {
            Ok(names) => names,
            Err(error) => {
                data.unavailable
                    .push(format!("{} instance labels: {error}", view.label));
                None
            }
        };
        view.items = cells
            .into_iter()
            .enumerate()
            .map(|(index, cell)| Item {
                label: names
                    .as_ref()
                    .map_or_else(|| format!("Cell {index}"), |names| names[index].clone()),
                value: Some(cell.value),
                bboxes: vec![cell.bounds.map(i64::from)],
                ..Default::default()
            })
            .collect();
    } else {
        view.items = chip_view_backend::read_replay_display_records(asset.as_bytes(), kind)?
            .iter()
            .map(|row| serde_json::from_str(row))
            .collect::<serde_json::Result<_>>()?;
    }
    data.views.push(view);
    Ok(())
}

fn append_timing(source: &Path, metadata: &Value, data: &mut Analysis) -> Result<()> {
    let mut setup = Vec::new();
    let mut hold = Vec::new();
    for row in
        chip_view_backend::timing_report::read_replay_timing(source.as_os_str().as_encoded_bytes())?
    {
        let item = Item {
            label: format!("{} → {}", row.start_point, row.end_point),
            value: row.slack_ns.present.then_some(row.slack_ns.value),
            details: serde_json::from_str(&row.details_json)?,
            ..Default::default()
        };
        if row.hold {
            hold.push(item);
        } else {
            setup.push(item);
        }
    }
    for (analysis_type, items) in [("setup", setup), ("hold", hold)] {
        if !items.is_empty() {
            data.views.push(View {
                label: format!(
                    "{} · {analysis_type}",
                    metadata["corner"].as_str().unwrap_or("unknown")
                ),
                kind: "timing".into(),
                basis: "final".into(),
                unit: "ns".into(),
                items,
                summary: json!({"corner": metadata["corner"], "analysis_type": analysis_type}),
            });
        }
    }
    Ok(())
}

fn drc_archive(record: &Recording, has_explicit_items: bool) -> Result<Option<PathBuf>> {
    if has_explicit_items || !super::analysis_data::belongs_to_step(&record.manifest.step, "drc") {
        return Ok(None);
    }
    let Some(path) = record.final_geometry_path()? else {
        return Ok(None);
    };
    Ok(super::data::is_v3_bundle(&path)?.then_some(path))
}

const EMBEDDED_DRC_LABEL: &str = "DRC violations";

pub(super) fn append_embedded_drc(record: &Recording, data: &mut Analysis) -> Result<()> {
    let explicit = data.views.iter().filter(|view| view.kind == "drc");
    let Some(path) = drc_archive(record, explicit.clone().any(|view| !view.items.is_empty()))?
    else {
        return Ok(());
    };
    let source = chip_view_backend::read_replay_drc(drc_source_path(&path)?)?;
    if !source.present {
        return Ok(());
    }
    let violations = source.violations;
    if violations.is_empty() && explicit.count() > 0 {
        return Ok(());
    }
    data.views.retain(|view| view.kind != "drc");
    data.views.push(View {
        label: EMBEDDED_DRC_LABEL.into(),
        kind: "drc".into(),
        basis: "final".into(),
        unit: String::new(),
        items: violations.iter().map(|violation| {
            Item {
                label: violation.kind.clone(),
                bboxes: vec![violation.bounds.map(i64::from)],
                nets: violation.nets.clone(),
                details: json!({"layer": violation.layer, "required_size": (violation.required_size >= 0).then_some(i64::from(violation.required_size))}),
                ..Default::default()
            }
        }).collect(),
        summary: json!({"reported_violations":violations.len()}),
    });
    Ok(())
}

fn drc_source_path(path: &Path) -> Result<&str> {
    path.to_str()
        .context("Replay DRC snapshot path is not UTF-8")
}

fn legacy_drc(path: &Path, step: &str) -> Result<Option<std::path::PathBuf>> {
    if !super::analysis_data::belongs_to_step(step, "drc") || super::data::is_native_snapshot(path)?
    {
        return Ok(None);
    }
    Ok(chipgeom_reader::read_manifest(path)?
        .drc
        .filter(|path| path.extension().is_some_and(|ext| ext == "gdisplay")))
}

// Timeline planning reads only small catalogs. Record decoding waits until this
// step is selected, so opening Replay does not materialize every analysis twice.
pub(super) fn catalog(
    record: &Recording,
    analysis: &Analysis,
) -> Result<Vec<super::analysis_data::ViewClip>> {
    use super::analysis_data::ViewClip;
    let step = &record.manifest.step;
    let mut corners = std::collections::BTreeMap::new();
    let routing_layers = std::cell::OnceCell::new();
    let mut views: Vec<ViewClip> = Vec::new();
    let count_layers = || {
        *routing_layers
            .get_or_init(|| super::layer_focus::routing_layers(record).map_or(0, |v| v.len()))
    };
    let mut include = |kind: &str, label: &str, items: usize, proven: bool| {
        if !super::analysis_data::belongs_to_step(step, kind) {
            return;
        }
        if kind == "timing" {
            let index = *corners.entry(label.to_owned()).or_insert(views.len());
            if let Some(view) = views.get_mut(index) {
                view.items += items;
                return;
            }
        }
        let routing_layers = if kind == "drc" { count_layers() } else { 0 };
        views.push(ViewClip::new(kind, label, items, proven, routing_layers));
    };
    for view in &analysis.views {
        let label = if view.kind == "timing" {
            chip_view_backend::timing_report::replay_corner_name(view)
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
    if analysis.geometry_display {
        for (_, asset) in display_assets(record).unwrap_or_default().assets {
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
    }
    let explicit = views.iter().filter(|view| view.kind == "drc");
    let count = drc_archive(record, explicit.clone().any(|view| view.items > 0))
        .ok()
        .flatten()
        .as_deref()
        .and_then(|path| chip_view_backend::replay_drc_count(drc_source_path(path).ok()?).ok())
        .flatten();
    if let Some(count) = count.filter(|&count| count > 0 || explicit.count() == 0) {
        views.retain(|view| view.kind != "drc");
        views.push(ViewClip::new(
            "drc",
            EMBEDDED_DRC_LABEL,
            count as usize,
            false,
            count_layers(),
        ));
    }
    views.sort_by_key(|view| view.kind != "ir");
    Ok(views)
}
