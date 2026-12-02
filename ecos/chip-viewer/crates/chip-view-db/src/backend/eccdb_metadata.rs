use std::path::Path;

use anyhow::{Context, Result};
use chip_model::{ClockTreeSnapshot, DrcViolation, LayerMetadata, Rect32};
use eccdb_format::DesignGlobalPod;
use eccdb_reader::EccdbFile;

use super::{eccdb::rect, eccdb_catalog::layer_metadata, eccdb_packs};

/// Units, die bounds, and layer metadata for an immutable Binary v3 snapshot.
pub struct HeaderSummary {
    pub dbu_per_micron: Option<u32>,
    pub die_bounds: Option<Rect32>,
    pub layers: Vec<LayerMetadata>,
}

/// Read design units, die bounds, and layers without opening geometry.
pub fn read_header_summary(path: impl AsRef<Path>) -> Result<HeaderSummary> {
    let file = open_file(path.as_ref())?;
    let global = file.design_global()?;
    Ok(HeaderSummary {
        dbu_per_micron: dbu_per_micron(global),
        die_bounds: die_bounds(rect(global.die_bbox)),
        layers: layer_metadata(&file, file.symbols()?)?,
    })
}

/// Read the technology layers and their names without opening geometry.
pub fn read_layer_metadata(path: impl AsRef<Path>) -> Result<Vec<LayerMetadata>> {
    let file = open_file(path.as_ref())?;
    layer_metadata(&file, file.symbols()?)
}

/// Read embedded DRC and resolve its net names without opening geometry.
pub fn read_drc_violations(path: impl AsRef<Path>) -> Result<Option<Vec<DrcViolation>>> {
    eccdb_packs::drc(&open_file(path.as_ref())?)
}

/// Read the optional embedded clock tree without opening geometry.
pub fn read_clock_tree(path: impl AsRef<Path>) -> Result<Option<ClockTreeSnapshot>> {
    eccdb_packs::clock_tree(&open_file(path.as_ref())?)
}

pub(super) fn open_file(path: &Path) -> Result<EccdbFile> {
    // The viewer's snapshot contract requires immutable mapped files.
    unsafe { EccdbFile::open(path) }
        .with_context(|| format!("open Binary v3 snapshot {}", path.display()))
}

pub(super) fn dbu_per_micron(global: &DesignGlobalPod) -> Option<u32> {
    u32::try_from(global.dbu_per_micron)
        .ok()
        .filter(|&dbu| dbu != 0)
}

pub(super) fn die_bounds(bbox: Rect32) -> Option<Rect32> {
    (bbox.lx < bbox.hx && bbox.ly < bbox.hy).then_some(bbox)
}
