// SPDX-License-Identifier: MulanPSL-2.0

use crate::{PodTable, RectPod};
use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};

/// Directory is sorted by layer ID. record_offset is relative to the shapes table start.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RenderLayerHeader {
    pub layers: PodTable,
    pub shapes: PodTable,
    pub points: PodTable,
    pub owners: PodTable,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RenderLayerDirectoryEntry {
    pub layer_id: u32,
    pub shape_count: u32,
    pub record_offset: u64,
    pub layer_bbox: RectPod,
    pub category_counts: [u32; 32],
}

/// object_index addresses the corresponding instance, net, wire, terminal or floorplan table when available.
/// Owner type values 0..14 follow GeometryOwnerDomain in EccDB v3.0.
/// Type 15 denotes a floorplan row.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RenderOwnerPod {
    pub entity_id: u64,
    pub object_index: u32,
    pub r#type: u8,
    pub reserved: [u8; 3],
}

/// Meta fields from the least significant bit are kind (3), owner domain (5),
/// category (5), context-only (1), then flags (18). Owners index the owners table.
/// Layer 0 represents structural shapes. Tag 2 in the high nibble of shape_id
/// marks projection-only shapes. Expanded via boxes share the source shape ID.
/// Kinds: rectangle 0, line 1, point 2, polygon 3, expanded via box 4. Line and
/// polygon aux encodes the first point in the low 32 bits and count in the high 32.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RenderShapePod {
    pub shape_id: u64,
    pub bbox: RectPod,
    pub owner_index: u32,
    pub packed_meta: u32,
    pub payload_or_aux: u64,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct OverviewHeader {
    pub records: PodTable,
    pub base_tile_size: i64,
    pub reserved: u64,
}

/// Kinds: tile totals 0, per-layer tile 1, large shape 2. Layer stores the Tech entity value.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct OverviewTilePod {
    pub x: i64,
    pub y: i64,
    pub layer: u64,
    pub shape_id: u64,
    pub bounds: RectPod,
    pub occupied: RectPod,
    pub covered_area: u64,
    pub occupancy: [u64; 4],
    pub shape_count: u32,
    pub lod: u8,
    pub kind: u8,
    pub shape_kind: u8,
    pub reserved: u8,
}

impl RenderShapePod {
    pub const fn kind(self) -> u8 {
        (self.packed_meta & 7) as u8
    }

    pub const fn owner_type(self) -> u8 {
        ((self.packed_meta >> 3) & 31) as u8
    }

    pub const fn category_index(self) -> u8 {
        ((self.packed_meta >> 8) & 31) as u8
    }

    pub const fn drawing_category(self) -> Option<crate::RenderDrawingCategory> {
        crate::RenderDrawingCategory::from_raw(self.category_index())
    }

    pub const fn context_only(self) -> bool {
        self.packed_meta & (1 << 13) != 0
    }

    pub const fn flags(self) -> u32 {
        self.packed_meta >> 14
    }
}

impl OverviewTilePod {
    /// Tests one cell of the row-major 16×16 occupancy grid.
    pub fn occupied_subtile(&self, x: usize, y: usize) -> bool {
        if x >= 16 || y >= 16 {
            return false;
        }
        let bit = y * 16 + x;
        self.occupancy[bit / 64] & (1 << (bit % 64)) != 0
    }
}
