use std::collections::BTreeMap;

use crate::{Rect32, ShapeId, ShapeVersion};

#[derive(Clone, Debug, Default)]
pub struct SnapshotStats {
    pub shape_count: usize,
    pub owner_count: usize,
    pub name_count: usize,
    pub site_count: usize,
    pub master_count: usize,
    pub via_count: usize,
    pub grid_count: usize,
    pub connectivity_count: usize,
    pub net_count: usize,
    pub bus_count: usize,
    pub group_count: usize,
    pub bbox: Option<Rect32>,
    pub die_bbox: Option<Rect32>,
    pub owner_type_counts: BTreeMap<u8, usize>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ChipViewIndexMemoryStats {
    pub layer_index_bytes: usize,
    pub shape_index_bytes: usize,
    pub view_index_bytes: usize,
    pub name_index_bytes: usize,
    pub net_index_bytes: usize,
    pub connectivity_index_bytes: usize,
    pub total_bytes: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ChipViewMemoryStats {
    pub mapped_bytes: GeometryMappedBytes,
    pub index_bytes: ChipViewIndexMemoryStats,
    pub mapped_plus_index_bytes: usize,
}

/// Per-phase wall-clock timings collected while opening a `ChipViewDb`.
/// All fields are elapsed microseconds measured with [`std::time::Instant`]; index
/// phases are built in parallel, so their individual durations overlap.
/// `open` builds only the geometry-query indexes; name, net, connectivity and
/// view indexes are lazy and therefore report zero until requested. The
/// diagnostic `open_with_timings` eagerly builds them for comparable reports.
/// `net_guides` is always zero because guides are lazy on first access.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OpenTimings {
    pub snapshot_open: u128,
    pub connectivity_index: u128,
    pub net_index: u128,
    pub view_index: u128,
    pub layer_index: u128,
    pub shape_index: u128,
    pub name_index: u128,
    pub net_guides: u128,
    pub total: u128,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DeltaStats {
    pub record_count: usize,
    pub latest_sequence_id: Option<u64>,
    pub latest_command_id: Option<u64>,
    pub latest_shape_id: Option<ShapeId>,
    pub latest_old_version: Option<ShapeVersion>,
    pub latest_new_version: Option<ShapeVersion>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GeometryMappedBytes {
    pub meta: usize,
    pub shapes: usize,
    pub owners: usize,
    pub payload: usize,
    pub names: usize,
    pub name_index: usize,
    pub sidmap: usize,
    pub delta: usize,
    pub view: usize,
}

impl GeometryMappedBytes {
    pub fn total(self) -> usize {
        self.meta
            + self.shapes
            + self.owners
            + self.payload
            + self.names
            + self.name_index
            + self.sidmap
            + self.delta
            + self.view
    }
}
