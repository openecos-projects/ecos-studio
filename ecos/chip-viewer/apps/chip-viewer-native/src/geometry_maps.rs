//! Geometry-owned maps: catalog reads metadata; selection reads just one dataset.
use crate::{
    map_data::{GeometryMapKind, HeatmapData, MapCategory, MapItem},
    map_source::MapSource,
};
use anyhow::{ensure, Context, Result};
use chip_view_backend::map_grid::{
    group_display_maps, merge_display_catalog, DisplayAsset, DisplayCatalogAsset,
};
use chipgeom_reader::read_geometry_companion;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

#[cfg(test)]
pub fn assets(manifest: &Path) -> Result<Vec<(PathBuf, DisplayAsset)>> {
    assets_with_authority(manifest, None)
}

pub(crate) fn assets_with_authority(
    manifest: &Path,
    authority: Option<&Path>,
) -> Result<Vec<(PathBuf, DisplayAsset)>> {
    let archive = authority == Some(manifest)
        || manifest
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("edb"));
    let (mut units, mut paths) = declared_display(manifest, archive)?;
    let companion = geometry_companion_paths(manifest, archive);
    if !archive {
        let authority = authority.or_else(|| companion.as_ref()?.1.as_deref());
        if let Some(sidecar) = authority
            .map(chipgeom_reader::read_display_manifest)
            .transpose()?
            .flatten()
        {
            if units.is_some() && sidecar.dbu_per_micron.is_some() {
                ensure!(
                    units == sidecar.dbu_per_micron,
                    "ECCDB/display manifest unit mismatch"
                );
            }
            units = units.or(sidecar.dbu_per_micron);
            // The explicit companion supplies the last entry for a shared dataset key.
            let mut authority_paths = sidecar.paths;
            authority_paths.append(&mut paths);
            paths = authority_paths;
        }
    }
    if let Some((companion_path, _)) = companion.filter(|_| archive) {
        if let Ok(companion) = read_geometry_companion(&companion_path) {
            if units.is_some() && companion.dbu_per_micron.is_some() {
                ensure!(
                    units == companion.dbu_per_micron,
                    "ECCDB/geometry companion unit mismatch"
                );
            }
            units = units.or(companion.dbu_per_micron);
            paths.extend(companion.display);
        }
    }
    open_catalog(paths, units)
}

fn declared_display(manifest: &Path, archive: bool) -> Result<(Option<u32>, Vec<PathBuf>)> {
    if archive {
        Ok(chipgeom_reader::read_display_manifest(manifest)?
            .map_or((None, Vec::new()), |sidecar| {
                (sidecar.dbu_per_micron, sidecar.paths)
            }))
    } else {
        let companion = read_geometry_companion(manifest)?;
        Ok((companion.dbu_per_micron, companion.display))
    }
}

/// The recording verifies exactly the archive sidecar or the captured manifest.
pub(crate) fn frozen_assets(manifest: &Path) -> Result<Vec<(PathBuf, DisplayAsset)>> {
    let (units, paths) =
        declared_display(manifest, crate::replay::data::is_native_snapshot(manifest)?)?;
    open_catalog(paths, units)
}

fn open_catalog(paths: Vec<PathBuf>, units: Option<u32>) -> Result<Vec<(PathBuf, DisplayAsset)>> {
    let mut opened = Vec::with_capacity(paths.len());
    let mut metadata = Vec::with_capacity(paths.len());
    for path in paths {
        let asset = DisplayAsset::open(&path)
            .with_context(|| format!("Read display asset {}", path.display()))?;
        metadata.push(catalog_asset(&asset));
        opened.push(Some((path, asset)));
    }
    Ok(merge_display_catalog(&metadata, units)?
        .into_iter()
        .map(|index| opened[index].take().expect("unique catalog index"))
        .collect())
}

#[derive(Default)]
pub(crate) struct FrozenReportAssets {
    pub assets: Vec<(PathBuf, DisplayAsset)>,
    pub errors: Vec<String>,
}

// The caller resolves the recording's verified geometry before opening
// reports. A bad report cannot replace a valid asset under the same key.
pub(crate) fn frozen_report_assets(manifest: &Path) -> Result<FrozenReportAssets> {
    let (units, paths) =
        declared_display(manifest, crate::replay::data::is_native_snapshot(manifest)?)?;
    let mut reports = FrozenReportAssets::default();
    let mut opened = Vec::with_capacity(paths.len());
    let mut metadata = Vec::with_capacity(paths.len());
    for path in paths {
        let result = (|| -> Result<_> {
            let asset = DisplayAsset::open(&path)?;
            let fields = catalog_asset(&asset);
            merge_display_catalog(std::slice::from_ref(&fields), units)?;
            Ok((asset, fields))
        })();
        match result {
            Ok((asset, fields)) => {
                opened.push(Some((path, asset)));
                metadata.push(fields);
            }
            Err(error) => reports
                .errors
                .push(format!("{}: {error:#}", path.display())),
        }
    }
    reports.assets = merge_display_catalog(&metadata, units)?
        .into_iter()
        .map(|index| opened[index].take().expect("unique catalog index"))
        .collect();
    Ok(reports)
}

fn catalog_asset(asset: &DisplayAsset) -> DisplayCatalogAsset {
    let meta = &asset.metadata;
    let kind = meta["kind"].as_str().unwrap_or("");
    let units = meta["dbu_per_micron"].as_u64();
    DisplayCatalogAsset {
        key: meta["key"].as_str().unwrap_or("").to_owned(),
        kind: kind.to_owned(),
        group: meta["category"]
            .as_str()
            .or_else(|| meta["network"].as_str())
            .unwrap_or(kind)
            .to_owned(),
        label: meta["label"].as_str().unwrap_or(kind).to_owned(),
        layer: meta["layer"].as_str().unwrap_or("").to_owned(),
        has_units: units.is_some(),
        dbu_per_micron: units.unwrap_or_default(),
    }
}

fn geometry_companion_paths(source: &Path, is_archive: bool) -> Option<(PathBuf, Option<PathBuf>)> {
    let (output_dir, archive) = if is_archive {
        (source.parent()?.to_path_buf(), None)
    } else {
        let geometry_dir = source.parent()?;
        let output_dir = geometry_dir.parent()?.to_path_buf();
        let candidate = output_dir.join("design.edb");
        (output_dir, candidate.is_file().then_some(candidate))
    };
    let companion = output_dir.join("geometry").join("geometry.manifest");
    let companion = companion.is_file().then_some(companion)?;
    Some((
        companion,
        archive.filter(|path| path.with_file_name("display.manifest").is_file()),
    ))
}

#[cfg(test)]
pub fn discover(manifest: &Path) -> Result<Vec<MapCategory>> {
    Ok(categories(&assets(manifest)?, None))
}

pub(crate) fn categories(
    assets: &[(PathBuf, DisplayAsset)],
    snapshot: Option<&Path>,
) -> Vec<MapCategory> {
    let metadata: Vec<_> = assets
        .iter()
        .map(|(_, asset)| catalog_asset(asset))
        .collect();
    group_display_maps(&metadata, false, snapshot.is_some())
        .into_iter()
        .map(|group| MapCategory {
            id: format!("geometry_{}", group.label),
            label: group.label,
            layout_path: None,
            items: group
                .items
                .into_iter()
                .map(|item| {
                    let (path, _) = &assets[item.asset_index];
                    let source = match (metadata[item.asset_index].kind.as_str(), snapshot) {
                        ("em" | "rcx", Some(snapshot)) => MapSource::GeometryRecords {
                            path: path.clone(),
                            snapshot: snapshot.to_path_buf(),
                        },
                        (kind, _) => MapSource::Geometry(path.clone(), map_kind(kind)),
                    };
                    MapItem {
                        label: item.label,
                        source,
                    }
                })
                .collect(),
        })
        .collect()
}

pub(crate) fn replay_maps(manifest: &Path) -> Result<Vec<MapItem>> {
    let assets = frozen_assets(manifest)?;
    let metadata: Vec<_> = assets
        .iter()
        .map(|(_, asset)| catalog_asset(asset))
        .collect();
    Ok(group_display_maps(&metadata, true, false)
        .into_iter()
        .flat_map(|group| group.items)
        .map(|item| MapItem {
            label: item.label,
            source: MapSource::Geometry(
                assets[item.asset_index].0.clone(),
                map_kind(&metadata[item.asset_index].kind),
            ),
        })
        .collect())
}

fn map_kind(kind: &str) -> GeometryMapKind {
    match kind {
        "ir" => GeometryMapKind::Ir,
        "power" => GeometryMapKind::Power,
        _ => GeometryMapKind::Grid,
    }
}

pub fn load(path: &Path) -> Result<HeatmapData> {
    decode_grid(&DisplayAsset::open(path)?)
}

pub(crate) fn decode_grid(asset: &DisplayAsset) -> Result<HeatmapData> {
    let grid = chip_view_backend::map_grid::read_map_grid(asset.as_bytes())?;
    Ok(heatmap_from_grid(grid))
}

fn heatmap_from_grid(grid: chip_view_backend::map_grid::MapGrid) -> HeatmapData {
    let mut values = if grid.cells.is_empty() {
        Vec::new()
    } else {
        vec![None; grid.rows * grid.columns]
    };
    let mut layout = BTreeMap::new();
    for cell in grid.cells {
        let [lx, ly, hx, hy] = cell.bounds;
        values[cell.index] = Some(cell.value);
        layout.insert(
            (cell.index / grid.columns, cell.index % grid.columns),
            chipgeom_format::Rect32 { lx, ly, hx, hy },
        );
    }
    let kind = if grid.ir {
        GeometryMapKind::Ir
    } else if grid.power {
        GeometryMapKind::Power
    } else {
        GeometryMapKind::Grid
    };
    HeatmapData::geometry(
        (grid.rows, grid.columns),
        values,
        layout,
        kind,
        (grid.minimum, grid.maximum),
    )
    .with_unresolved_power_instances(grid.unresolved_power_instances)
}

pub(crate) fn load_records(
    path: &Path,
    snapshot: &Path,
    native: Option<&chip_view_backend::BackendSession>,
) -> Result<HeatmapData> {
    let asset = DisplayAsset::open(path)?;
    if asset.metadata["kind"] != "rcx" {
        let grid = chip_view_backend::map_grid::read_em_map(asset.as_bytes())?;
        return Ok(heatmap_from_grid(grid));
    }
    let session;
    let native = if let Some(native) = native {
        native
    } else {
        let snapshot = snapshot
            .to_str()
            .context("RCX snapshot path is not UTF-8")?;
        session = chip_view_backend::BackendSession::open_replay_snapshot(snapshot)?;
        &session
    };
    Ok(heatmap_from_grid(native.read_rcx_map(asset.as_bytes())?))
}

#[cfg(test)]
#[path = "geometry_maps_tests.rs"]
mod tests;
#[cfg(test)]
pub(crate) use tests::record_display;
