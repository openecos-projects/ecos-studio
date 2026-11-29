// SPDX-License-Identifier: MulanPSL-2.0

use crate::{PodTable, RectPod};
use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct DrcHeader {
    pub violations: PodTable,
    pub net_indices: PodTable,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct DrcViolationPod {
    pub bbox: RectPod,
    pub type_sym: u32,
    pub layer_sym: u32,
    pub net_first: u32,
    pub net_count: u32,
    pub required_size: i32,
    pub flags: u32,
}

/// ClockTree v1 payload order: metadata, clock records, roots (u32), padding
/// to 8 bytes, nodes, edges, timing records, then the string arena.
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, Pod, Zeroable, Serialize, Deserialize)]
pub struct ClockTreeMetaRecord {
    pub schema_version: u32,
    pub stage: u16,
    pub status: u16,
    pub analysis_source: u16,
    pub flags: u16,
    pub dbu_per_micron: u32,
    pub node_count: u64,
    pub edge_count: u64,
    pub timing_count: u64,
    pub string_size: u64,
    pub temperature_c: f64,
    pub clock_count: u32,
    pub root_count: u32,
    pub rc_corner_offset: u32,
    pub rc_corner_size: u32,
    pub liberty_corner_offset: u32,
    pub liberty_corner_size: u32,
    pub diagnostics_offset: u32,
    pub diagnostics_size: u32,
    pub producer_fingerprint: u64,
}

// Wire records compare floating-point representations, including NaN payloads.
impl PartialEq for ClockTreeMetaRecord {
    fn eq(&self, other: &Self) -> bool {
        bytemuck::bytes_of(self) == bytemuck::bytes_of(other)
    }
}

impl Eq for ClockTreeMetaRecord {}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct ClockRecord {
    pub clock_id: u32,
    pub master_clock_id: u32,
    pub root_node_first: u32,
    pub root_node_count: u32,
    pub node_first: u32,
    pub node_count: u32,
    pub edge_first: u32,
    pub edge_count: u32,
    pub sink_count: u32,
    pub flags: u8,
    pub source_edge: u8,
    pub reserved0: u16,
    pub name_offset: u32,
    pub name_size: u32,
    pub diagnostics_offset: u32,
    pub diagnostics_size: u32,
    pub reserved1: u64,
}

#[repr(C, align(4))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct ClockNodeRecord {
    pub node_id: u32,
    pub clock_id: u32,
    pub kind: u8,
    pub flags: u8,
    pub reserved0: u16,
    pub owner_index: u32,
    pub instance_offset: u32,
    pub instance_size: u32,
    pub pin_offset: u32,
    pub pin_size: u32,
    pub master_offset: u32,
    pub master_size: u32,
    pub x: i32,
    pub y: i32,
    pub reserved1: u32,
    pub reserved2: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct ClockEdgeRecord {
    pub edge_id: u32,
    pub from_node: u32,
    pub to_node: u32,
    pub kind: u8,
    pub polarity: u8,
    pub flags: u16,
    pub net_offset: u32,
    pub net_size: u32,
    pub cell_offset: u32,
    pub cell_size: u32,
    pub object_ref: u64,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, Pod, Zeroable, Serialize, Deserialize)]
pub struct ClockTimingRecord {
    pub node_id: u32,
    pub flags: u16,
    pub source_edge: u8,
    pub local_edge: u8,
    pub predecessor_node: u32,
    pub reserved0: u32,
    pub arrival_ns: f64,
    pub slew_ns: f64,
    pub scenario_offset: u32,
    pub scenario_size: u32,
    pub reserved1: u32,
    pub reserved2: u32,
}

// Wire records compare floating-point representations, including NaN payloads.
impl PartialEq for ClockTimingRecord {
    fn eq(&self, other: &Self) -> bool {
        bytemuck::bytes_of(self) == bytemuck::bytes_of(other)
    }
}

impl Eq for ClockTimingRecord {}
