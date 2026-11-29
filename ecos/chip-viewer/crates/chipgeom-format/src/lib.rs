use bytemuck::{Pod, Zeroable};

pub const GEOMETRY_SCHEMA_VERSION: u32 = 1;
const _: () = assert!(cfg!(target_endian = "little"));
pub const GEOMETRY_FILE_MAGIC: u64 = 0x4543_4745_4f4d_3031;
pub const GEOMETRY_FILE_HEADER_SIZE: usize = core::mem::size_of::<GeometryFileHeader>();

pub mod display;
pub mod replay;
pub mod replay_analysis;
pub mod replay_binary;
mod replay_object;
// The legacy wire layout shares these POD types with the viewer. Re-export
// them so legacy readers and fixture writers continue to use the schema API.
pub use chip_model::{
    ClockEdgeKind, ClockEdgeRecord, ClockEdgeTransition, ClockNodeKind, ClockNodeRecord,
    ClockRecord, ClockTimingRecord, ClockTreeAnalysisSource, ClockTreeMetaRecord, ClockTreeStage,
    ClockTreeStatus, GeometryEditCommand, GeometryEditOp, GeometryEditResult, GeometryEditStatus,
    GeometryNameRecord, GeometryViewTileRecord, LayerId, LinePayload, NameId, OwnerId, OwnerRef,
    OwnerType, Point32, PointPayload, Rect32, RectPayload, ShapeId, ShapeKind, ShapeRecord,
    ShapeState, ShapeVersion, CLOCK_NODE_OWNER_VALID, CLOCK_NODE_POSITION_VALID, CLOCK_NODE_ROOT,
    CLOCK_NODE_SINK, CLOCK_NODE_TIMING_VALID, CLOCK_TIMING_ARRIVAL_VALID,
    CLOCK_TIMING_PREDECESSOR_VALID, CLOCK_TIMING_SLEW_VALID,
};
pub const CLOCK_TREE_SCHEMA_VERSION: u32 = 1;

#[repr(u16)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GeometryFileKind {
    Unknown = 0,
    Meta = 1,
    Shapes = 2,
    Payload = 3,
    Owners = 4,
    Names = 5,
    NameIndex = 6,
    OwnerIndex = 7,
    Tiles = 8,
    View = 9,
    SidMap = 10,
    Delta = 11,
    ClockTreeMeta = 12,
    ClockTreeNodes = 13,
    ClockTreeEdges = 14,
    ClockTreeTiming = 15,
    ClockTreeStrings = 16,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct GeometryFileHeader {
    pub magic: u64,
    pub schema_version: u32,
    pub header_size: u32,
    pub file_kind: u16,
    pub flags: u16,
    pub record_size: u32,
    pub record_count: u64,
    pub payload_size: u64,
    pub reserved0: u64,
    pub reserved1: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct GeometryMetaRecord {
    pub shape_count: u64,
    pub owner_count: u64,
    pub payload_size: u64,
    pub name_record_count: u64,
    pub name_payload_size: u64,
    pub next_shape_id: ShapeId,
    pub reserved0: u64,
    pub reserved1: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct GeometrySidMapRecord {
    pub shape_id: ShapeId,
    pub owner: OwnerRef,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct GeometryDeltaRecord {
    pub sequence_id: u64,
    pub command_id: u64,
    pub op: u8,
    pub reserved0: u8,
    pub reserved1: u16,
    pub reserved2: u32,
    pub shape_id: ShapeId,
    pub old_version: ShapeVersion,
    pub new_version: ShapeVersion,
    pub old_bbox: Rect32,
    pub new_bbox: Rect32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn c_layout_sizes_match_cpp_snapshot_schema() {
        assert_eq!(core::mem::size_of::<GeometryFileHeader>(), 56);
        assert_eq!(core::mem::size_of::<ShapeRecord>(), 56);
        assert_eq!(core::mem::size_of::<OwnerRef>(), 40);
        // C++ OwnerRef::mask occupies the final int32_t, zero in older snapshots.
        assert_eq!(core::mem::offset_of!(OwnerRef, reserved_padding1), 36);
        assert_eq!(core::mem::size_of::<GeometryNameRecord>(), 32);
        assert_eq!(core::mem::size_of::<GeometryMetaRecord>(), 64);
        assert_eq!(core::mem::size_of::<GeometrySidMapRecord>(), 48);
        assert_eq!(GeometryFileKind::Delta as u16, 11);
        assert_eq!(core::mem::size_of::<GeometryDeltaRecord>(), 72);
        assert_eq!(GeometryFileKind::View as u16, 9);
        assert_eq!(GeometryFileKind::ClockTreeMeta as u16, 12);
        assert_eq!(GeometryFileKind::ClockTreeStrings as u16, 16);
        assert_eq!(core::mem::size_of::<GeometryViewTileRecord>(), 36);
    }

    #[test]
    fn edit_op_deserializes_resize_rect() {
        assert_eq!(
            serde_json::from_str::<GeometryEditOp>("\"resize_rect\"").unwrap(),
            GeometryEditOp::ResizeRect
        );
    }

    #[test]
    fn edit_result_deserializes_optional_message() {
        let result = serde_json::from_str::<GeometryEditResult>(
            r#"{
              "command_id": 42,
              "shape_id": 99,
              "new_version": 0,
              "status": "rejected",
              "committed_bbox": { "lx": 0, "ly": 0, "hx": 0, "hy": 0 },
              "message": "apply-edit failed"
            }"#,
        )
        .unwrap();

        assert_eq!(result.message.as_deref(), Some("apply-edit failed"));
    }
}
