//! Geometry-owned maps: catalog reads metadata; selection reads just one dataset.
use crate::{
    map_data::{GeometryMapKind, HeatmapData, MapCategory, MapItem},
    map_source::MapSource,
};
use anyhow::{ensure, Context, Result};
use chip_view_db::ChipViewDb;
use chipgeom_reader::{display::DisplayAsset, read_manifest};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

pub fn assets(manifest: &Path) -> Result<Vec<(PathBuf, DisplayAsset)>> {
    let (units, paths) = if chip_view_db::ChipViewDb::is_eccdb_path(manifest) {
        let Some(sidecar) = chipgeom_reader::read_display_manifest(manifest)? else {
            return Ok(Vec::new());
        };
        (sidecar.dbu_per_micron, sidecar.paths)
    } else {
        let snapshot = read_manifest(manifest)?;
        (snapshot.dbu_per_micron, snapshot.display)
    };
    let mut identities = std::collections::BTreeSet::new();
    paths
        .into_iter()
        .map(|path| {
            let data = DisplayAsset::open(path)?;
            ensure!(
                identities.insert(
                    data.metadata["key"]
                        .as_str()
                        .context("Missing geometry dataset key")?
                        .to_owned()
                ),
                "Duplicate geometry dataset identity"
            );
            if let Some(asset_units) = data.metadata["dbu_per_micron"].as_u64() {
                ensure!(
                    units.is_some_and(|dbu| u64::from(dbu) == asset_units),
                    "Display/geometry unit mismatch"
                );
            }
            Ok((path.clone(), data))
        })
        .collect()
}

#[cfg(test)]
pub fn discover(manifest: &Path) -> Result<Vec<MapCategory>> {
    Ok(categories(&assets(manifest)?, None))
}

pub(crate) fn categories(
    assets: &[(PathBuf, DisplayAsset)],
    snapshot: Option<&Path>,
) -> Vec<MapCategory> {
    let mut groups = BTreeMap::<String, MapCategory>::new();
    for (path, asset) in assets {
        let meta = &asset.metadata;
        let kind = meta["kind"].as_str().unwrap_or("");
        let source = match kind {
            "ir" | "map" | "power" => MapSource::Geometry(path.clone()),
            "em" | "rcx" => {
                let Some(snapshot) = snapshot else { continue };
                MapSource::GeometryRecords {
                    path: path.clone(),
                    snapshot: snapshot.to_path_buf(),
                }
            }
            _ => continue,
        };
        let group = if kind == "em" {
            "Electromigration".to_owned()
        } else if kind == "rcx" {
            "Parasitic extraction".to_owned()
        } else {
            meta["category"]
                .as_str()
                .or_else(|| meta["network"].as_str())
                .unwrap_or(kind)
                .to_owned()
        };
        let label = meta["label"].as_str().unwrap_or(kind);
        let item_label = if kind == "ir" {
            let layer = meta["layer"].as_str().unwrap_or("");
            format!(
                "{label} · {} [mV]",
                if layer.is_empty() {
                    "All layers"
                } else {
                    layer
                }
            )
        } else {
            label.to_owned()
        };
        groups
            .entry(group.clone())
            .or_insert_with(|| MapCategory {
                id: format!("geometry_{group}"),
                label: group,
                layout_path: None,
                items: Vec::new(),
            })
            .items
            .push(MapItem {
                label: item_label,
                source,
            });
    }
    groups.into_values().collect()
}

pub fn load(path: &Path) -> Result<HeatmapData> {
    let asset = DisplayAsset::open(path)?;
    let meta = &asset.metadata;
    let rows = usize::try_from(meta["rows"].as_u64().context("Missing map rows")?)?;
    let cols = usize::try_from(meta["columns"].as_u64().context("Missing map columns")?)?;
    ensure!(
        (rows > 0 || asset.count == 0)
            && cols > 0
            && rows.checked_mul(cols).is_some_and(|n| n <= 16_777_216),
        "Map dimensions exceed limit"
    );
    let ir = meta["kind"] == "ir";
    let scale = if ir {
        ensure!(meta["unit"] == "V", "Invalid IR units");
        1000.0
    } else {
        1.0
    };
    let cells = rows * cols;
    // Small sparse grids (including IR layers) are normal. Large grids must
    // have enough records to justify their dense value storage.
    ensure!(
        asset.count == 0 || cells <= asset.count.saturating_mul(8).max(65_536),
        "Map grid is too sparse"
    );
    let mut values = if asset.count == 0 {
        Vec::new()
    } else {
        vec![None; cells]
    };
    let mut layout = BTreeMap::new();
    let mut minimum = f64::INFINITY;
    let mut maximum = f64::NEG_INFINITY;
    for i in 0..asset.count {
        let cell = asset.cell(i)?;
        let row = cell.row as usize;
        let col = cell.column as usize;
        ensure!(row < rows && col < cols, "Map cell outside grid");
        let value = cell.value * scale;
        ensure!(
            value.is_finite() && (!ir || value >= 0.0),
            "Invalid map value"
        );
        ensure!(
            values[row * cols + col].replace(value).is_none(),
            "Duplicate map cell"
        );
        layout.insert((row, col), cell.bounds);
        minimum = minimum.min(value);
        maximum = maximum.max(value);
    }
    if ir {
        let shared = meta["maximum"].as_f64().context("Missing IR scale")? * scale;
        ensure!(
            shared.is_finite() && shared >= maximum.max(0.0),
            "Invalid IR scale"
        );
        Ok(HeatmapData::geometry(
            (rows, cols),
            values,
            layout,
            GeometryMapKind::Ir,
            (0.0, shared),
        ))
    } else {
        Ok(HeatmapData::geometry(
            (rows, cols),
            values,
            layout,
            if meta["kind"] == "power" {
                GeometryMapKind::Power
            } else {
                GeometryMapKind::Grid
            },
            (minimum, maximum),
        ))
    }
}

pub(crate) fn load_records(
    path: &Path,
    snapshot: &Path,
    live_db: Option<&ChipViewDb>,
) -> Result<HeatmapData> {
    use chipgeom_format::{replay_analysis::Item, OwnerType, Rect32};

    let asset = DisplayAsset::open(path)?;
    let opened;
    let rcx = if asset.metadata["kind"] == "rcx" {
        let db = match live_db {
            Some(db) => db,
            None => {
                opened = ChipViewDb::open(snapshot)?;
                &opened
            }
        };
        let aliases = crate::replay::rcx::spef_aliases(
            db.try_net_metadata()?.iter().map(|net| net.name.as_str()),
        );
        Some((db, aliases))
    } else {
        None
    };
    let mut values = Vec::new();
    let mut layout = BTreeMap::new();
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    let mut add = |rect: Rect32, value: f64| -> Result<()> {
        ensure!(values.len() < 16_777_216, "Map dimensions exceed limit");
        layout.insert((values.len(), 0), rect);
        values.push(Some(value));
        min = min.min(value);
        max = max.max(value);
        Ok(())
    };
    for i in 0..asset.count {
        let item: Item = asset.record(i)?;
        let Some(value) = item.value.filter(|value| value.is_finite()) else {
            continue;
        };
        if let Some((db, aliases)) = &rcx {
            let name = item.nets.first().unwrap_or(&item.label);
            let name = crate::replay::rcx::native_net_name(db, aliases, name);
            let ids = db.query_owner_name_for_owner_types(
                name,
                &[OwnerType::NetWireSegment, OwnerType::Via],
            );
            for shape in db.shape_records_by_id(&ids) {
                add(shape.bbox, value)?;
            }
        } else {
            let rects = item
                .bboxes
                .into_iter()
                .chain(item.segments.into_iter().map(|[a, b]| {
                    [
                        a[0].min(b[0]),
                        a[1].min(b[1]),
                        a[0].max(b[0]),
                        a[1].max(b[1]),
                    ]
                }));
            for [lx, ly, hx, hy] in rects {
                let (lx, ly, hx, hy) = (
                    i32::try_from(lx)?,
                    i32::try_from(ly)?,
                    i32::try_from(hx)?,
                    i32::try_from(hy)?,
                );
                ensure!(lx <= hx && ly <= hy, "Invalid map record bounds");
                add(
                    Rect32 {
                        lx,
                        ly,
                        hx: hx.max(lx.saturating_add(1)),
                        hy: hy.max(ly.saturating_add(1)),
                    },
                    value,
                )?;
            }
        }
    }
    Ok(HeatmapData::geometry(
        (values.len(), 1),
        values,
        layout,
        GeometryMapKind::Grid,
        (min, max),
    ))
}

#[cfg(test)]
#[path = "geometry_maps_tests.rs"]
mod tests;
