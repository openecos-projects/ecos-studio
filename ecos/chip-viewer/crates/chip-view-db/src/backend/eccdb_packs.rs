use anyhow::Result;
use chip_model::{ClockTreeSnapshot, DrcViolation, GeometryViewTileRecord, Rect32};
use eccdb_format::BinaryV3ChunkType as Chunk;
use eccdb_reader::EccdbFile;

use super::{
    eccdb::{optional, rect},
    eccdb_catalog::name,
};

#[derive(Default)]
pub(super) struct Overview {
    pub tiles: Vec<GeometryViewTileRecord>,
    coverage: Vec<(Rect32, [u64; 4])>,
    pub base_tile_size: Option<i64>,
}

impl Overview {
    pub(super) fn occupancy(&self, tile: &GeometryViewTileRecord) -> Option<(Rect32, [u64; 4])> {
        self.coverage
            .get(tile.reserved1.checked_sub(1)? as usize)
            .copied()
    }
}

pub(super) fn overview(file: &EccdbFile) -> Result<Overview> {
    let Some(source) = optional(file, Chunk::OverviewTilesPod, EccdbFile::overview)? else {
        return Ok(Overview::default());
    };
    let first_lod = source
        .records
        .iter()
        .filter(|tile| tile.kind <= 1)
        .map(|tile| tile.lod)
        .min()
        .unwrap_or(0);
    let mut result = Overview {
        base_tile_size: Some(
            source.base_tile_size.saturating_mul(
                1i64.checked_shl(u32::from(first_lod.min(62)))
                    .unwrap_or(i64::MAX),
            ),
        ),
        ..Overview::default()
    };
    for row in source
        .records
        .iter()
        .filter(|tile| matches!(tile.kind, 1 | 2))
    {
        let Some(lod_level) = row.lod.checked_sub(first_lod).filter(|&lod| lod <= 3) else {
            continue;
        };
        let layer_id = if matches!(row.layer, 0xffff_ffff | u64::MAX) {
            0
        } else {
            u16::try_from(row.layer)?
        };
        let bbox = rect(if row.kind == 2 {
            row.bounds
        } else {
            row.occupied
        });
        let extent = rect(row.bounds);
        let mask = if row.kind == 2 { [0; 4] } else { row.occupancy };
        result.coverage.push((extent, mask));
        result.tiles.push(GeometryViewTileRecord {
            lod_level,
            layer_id,
            tile_x: row.x.try_into()?,
            tile_y: row.y.try_into()?,
            shape_count: row.shape_count,
            reserved1: result.coverage.len().try_into()?,
            bbox,
            ..Default::default()
        });
    }
    Ok(result)
}

pub(super) fn drc(file: &EccdbFile) -> Result<Option<Vec<DrcViolation>>> {
    let Some(pack) = optional(file, Chunk::PackDrcPod, EccdbFile::drc)? else {
        return Ok(None);
    };
    let netlist = if pack.violations.iter().any(|row| row.net_count != 0) {
        optional(file, Chunk::DesignNetlistCsrPod, EccdbFile::netlist)?
    } else {
        None
    };
    let mut violations = Vec::with_capacity(pack.violations.len());
    for (id, violation) in pack.violations.iter().enumerate() {
        let (kind, layer) = pack.violation_names(violation)?;
        let nets = pack
            .violation_nets(violation)?
            .iter()
            .filter_map(|&index| usize::try_from(index).ok())
            .filter_map(|index| netlist.and_then(|view| view.nets.get(index)))
            .map(|net| name(pack.symbols, net.name_sym))
            .collect();
        violations.push(DrcViolation {
            id,
            drc_type: kind.unwrap_or_default().to_string(),
            layer: layer.unwrap_or_default().to_ascii_lowercase(),
            bbox: rect(violation.bbox),
            required_size: (violation.required_size >= 0).then_some(violation.required_size.into()),
            nets,
            insts: Vec::new(),
        });
    }
    Ok(Some(violations))
}

pub(super) fn clock_tree(file: &EccdbFile) -> Result<Option<ClockTreeSnapshot>> {
    let Some(pack) = optional(file, Chunk::PackClockTreePod, EccdbFile::clock_tree)? else {
        return Ok(None);
    };
    // The clock pack carries the established ECOS clock-tree POD schema.
    // bytemuck checks the wire layouts at compile time.
    Ok(Some(ClockTreeSnapshot {
        meta: bytemuck::cast(*pack.meta),
        clocks: pack.clocks.iter().copied().map(bytemuck::cast).collect(),
        roots: pack.roots.iter().copied().collect(),
        nodes: pack.nodes.iter().copied().map(bytemuck::cast).collect(),
        edges: pack.edges.iter().copied().map(bytemuck::cast).collect(),
        timing: pack.timing.iter().copied().map(bytemuck::cast).collect(),
        strings: pack.strings.to_vec(),
    }))
}
