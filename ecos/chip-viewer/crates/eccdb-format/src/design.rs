// SPDX-License-Identifier: MulanPSL-2.0

use crate::{ByteRange, PodTable, RectPod};
use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};

/// One record at chunk offset zero. Counts refer to the render projection.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct DesignGlobalPod {
    pub design_name_sym: u32,
    pub version_sym: u32,
    pub dbu_per_micron: i32,
    pub mfg_grid: i32,
    pub die_bbox: RectPod,
    pub core_bbox: RectPod,
    pub category_counts: [u32; 32],
    pub instance_count: u64,
    pub net_count: u64,
    pub wire_count: u64,
    pub shape_count: u64,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct InstancePod {
    pub id: u64,
    pub name_sym: u32,
    pub master_idx: u32,
    pub x: i32,
    pub y: i32,
    pub halo: RectPod,
    pub orient: u8,
    pub status: u8,
    pub flags: u16,
    pub reserved: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct InstanceTableHeader {
    pub records: PodTable,
    pub archive: ByteRange,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct NetPod {
    pub id: u64,
    pub name_sym: u32,
    pub flags: u16,
    pub r#use: u8,
    pub special: u8,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct BlockTermPod {
    pub id: u64,
    pub name_sym: u32,
    pub net_index: u32,
    pub direction: u8,
    pub r#use: u8,
    pub flags: u16,
    pub reserved: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct BlockPinPod {
    pub id: u64,
    pub term_index: u32,
    pub orient: u8,
    pub status: u8,
    pub flags: u16,
    pub bbox: RectPod,
    pub x: i32,
    pub y: i32,
}

/// A missing instance index denotes a block terminal. Terminal index is global.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct NetPinPod {
    pub id: u64,
    pub instance_index: u32,
    pub terminal_index: u32,
    pub net_index: u32,
    pub special_net_index: u32,
    pub flags: u32,
    pub reserved: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct BusPod {
    pub name_sym: u32,
    pub left: i32,
    pub right: i32,
    pub bit_first: u32,
    pub bit_count: u32,
    pub module_index: u32,
}

/// CSR offsets count is nets + 1. Indices address the pins table. Bus bits store module-local net indices.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct NetlistCsrHeader {
    pub nets: PodTable,
    pub block_terms: PodTable,
    pub block_pins: PodTable,
    pub pins: PodTable,
    pub net_pin_offsets: PodTable,
    pub net_pin_indices: PodTable,
    pub buses: PodTable,
    pub bus_bits: PodTable,
    pub archive: ByteRange,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct FloorplanObjectPod {
    pub id: u64,
    pub name_sym: u32,
    pub kind: u16,
    pub flags: u16,
    pub bbox: RectPod,
    pub x: i32,
    pub y: i32,
    pub count_x: u32,
    pub count_y: u32,
    pub step_x: i32,
    pub step_y: i32,
    pub first: u32,
    pub count: u32,
    pub polygon_first: u32,
    pub polygon_count: u32,
    pub layer_id: u32,
    pub aux: u32,
}

/// Floorplan kinds: 1 row, 2 track, 3 gcell, 4 region, 5 group, 6 blockage, 7 fill, 8 slot, 9 polygon fill, 10 via fill, 11 property definition, 12 pin properties.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct FloorplanHeader {
    pub objects: PodTable,
    pub rectangles: PodTable,
    pub polygons: PodTable,
    pub points: PodTable,
    pub refs: PodTable,
    pub archive: ByteRange,
}

/// Order entries use top two bits as kind (segment, via, patch, point) and
/// a wire-local 30-bit index. The cold range is relative to the archive
/// range within CompactRoutingHeader.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct WirePod {
    pub id: u64,
    pub net_index: u32,
    pub shield_sym: u32,
    pub status: u32,
    pub order_first: u32,
    pub order_count: u32,
    pub segment_first: u32,
    pub segment_count: u32,
    pub via_first: u32,
    pub via_count: u32,
    pub patch_first: u32,
    pub patch_count: u32,
    pub point_first: u32,
    pub point_count: u32,
    pub next_source_path: u32,
    pub last_source_path: u32,
    pub restore_index: u32,
    pub cold: ByteRange,
}

#[repr(C, align(4))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RouteSegmentPod {
    pub layer: u32,
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
    pub flags: u16,
    pub cold_index: u16,
}

#[repr(C, align(4))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RouteViaPod {
    pub layer: u32,
    pub exit_layer: u32,
    pub x: i32,
    pub y: i32,
    pub via_def_packed: u32,
    pub orient: u8,
    pub flags: u8,
    pub cold_index: u16,
}

#[repr(C, align(4))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RoutePatchPod {
    pub layer: u32,
    pub bbox: RectPod,
    pub flags: u16,
    pub cold_index: u16,
}

#[repr(C, align(4))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RoutePointPod {
    pub x: i32,
    pub y: i32,
    pub flags: u32,
    pub extension: i32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct CompactRoutingHeader {
    pub wires: PodTable,
    pub order: PodTable,
    pub segments: PodTable,
    pub vias: PodTable,
    pub patches: PodTable,
    pub points: PodTable,
    pub archive: ByteRange,
}

/// Geometry points are owner-local for block pins and absolute otherwise.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct GeometryPod {
    pub id: u64,
    pub owner_id: u64,
    pub bbox: RectPod,
    pub layer_id: u32,
    pub flags: u32,
    pub first_point: u32,
    pub point_count: u32,
    pub kind: u8,
    pub owner_type: u8,
    pub reserved: u16,
    pub source_path: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct GeometryHeader {
    pub records: PodTable,
    pub points: PodTable,
    pub archive: ByteRange,
}
