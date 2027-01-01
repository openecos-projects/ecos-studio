// SPDX-License-Identifier: MulanPSL-2.0

use crate::{ByteRange, PodTable, RectPod};
use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};

/// Symbol range offsets are relative to the string arena.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct SymbolRange {
    pub offset: u64,
    pub length: u32,
    pub reserved: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct SymbolTableHeader {
    pub ranges: PodTable,
    pub arena: ByteRange,
    pub design_symbol_count: u32,
    pub reserved: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct TechLayerPod {
    pub id: u32,
    pub name_sym: u32,
    pub order: u32,
    pub r#type: u8,
    pub dir: u8,
    pub flags: u16,
    pub width: i32,
    pub pitch_x: i32,
    pub pitch_y: i32,
    pub offset_x: i32,
    pub offset_y: i32,
    pub min_spacing: i32,
    pub lef58_count: u32,
    pub reserved: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct TechViaPod {
    pub id: u32,
    pub name_sym: u32,
    pub rect_first: u32,
    pub rect_count: u32,
    pub flags: u32,
    pub reserved: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct LayerRectPod {
    pub bbox: RectPod,
    pub layer_id: u32,
    pub flags: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct LayerPolygonPod {
    pub layer_id: u32,
    pub first: u32,
    pub count: u32,
    pub flags: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct TechViasHeader {
    pub vias: PodTable,
    pub rectangles: PodTable,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct SitePod {
    pub id: u64,
    pub name_sym: u32,
    pub width: i32,
    pub height: i32,
    pub site_class: u8,
    pub symmetry: u8,
    pub flags: u16,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct CellMasterPod {
    pub id: u64,
    pub name_sym: u32,
    pub site_index: u32,
    pub bbox: RectPod,
    pub term_first: u32,
    pub term_count: u32,
    pub obs_first: u32,
    pub obs_count: u32,
    pub flags: u32,
    pub polygon_first: u32,
    pub polygon_count: u32,
    pub reserved: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct MasterTermPod {
    pub id: u64,
    pub name_sym: u32,
    pub rect_first: u32,
    pub rect_count: u32,
    pub polygon_first: u32,
    pub polygon_count: u32,
    pub direction: u8,
    pub r#use: u8,
    pub flags: u16,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct LibMastersHeader {
    pub masters: PodTable,
    pub terms: PodTable,
    pub rectangles: PodTable,
    pub polygons: PodTable,
    pub points: PodTable,
    pub archive: ByteRange,
}
