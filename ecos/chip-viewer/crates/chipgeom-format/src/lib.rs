use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};

pub const GEOMETRY_SCHEMA_VERSION: u32 = 1;
pub const GEOMETRY_SCHEMA_VERSION_V2: u32 = 2;
pub const GEOMETRY_FILE_FLAG_ZLIB: u16 = 1 << 0;
const _: () = assert!(cfg!(target_endian = "little"));
pub const GEOMETRY_FILE_MAGIC: u64 = 0x4543_4745_4f4d_3031;
pub const GEOMETRY_FILE_HEADER_SIZE: usize = core::mem::size_of::<GeometryFileHeader>();

mod clock_tree;
mod route_flags;
pub use route_flags::{is_manual_edit, RouteStatus, SpecialShapeKind};
pub mod display;
pub mod replay;
pub mod replay_analysis;
pub mod replay_binary;
mod replay_object;
pub mod transform;
pub use clock_tree::*;
pub use transform::{
    normalize_rect, orient_name, transform_instance_point, transform_instance_rect,
    transform_via_rect,
};

pub type ShapeId = u64;
pub type ShapeVersion = u32;
pub type OwnerId = u64;
pub type LayerId = u16;
pub type NameId = u32;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Pod, Zeroable)]
pub struct Point32 {
    pub x: i32,
    pub y: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Pod, Zeroable)]
pub struct Rect32 {
    pub lx: i32,
    pub ly: i32,
    pub hx: i32,
    pub hy: i32,
}

impl Rect32 {
    pub fn intersects(self, other: Rect32) -> bool {
        !(self.hx < other.lx || other.hx < self.lx || self.hy < other.ly || other.hy < self.ly)
    }

    pub fn include(&mut self, other: Rect32) {
        if *self == Rect32::default() {
            *self = other;
            return;
        }
        self.lx = self.lx.min(other.lx);
        self.ly = self.ly.min(other.ly);
        self.hx = self.hx.max(other.hx);
        self.hy = self.hy.max(other.hy);
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeKind {
    Point = 1,
    Line = 2,
    Rect = 3,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeState {
    Alive = 1,
    Deleted = 2,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum OwnerType {
    None = 0,
    Die = 1,
    Core = 2,
    Row = 3,
    InstanceBBox = 4,
    InstanceHalo = 5,
    NetWireSegment = 6,
    SpecialWireSegment = 7,
    Via = 8,
    PinPortShape = 9,
    Blockage = 10,
    Fill = 11,
    Region = 12,
    Slot = 13,
    TrackGrid = 14,
    GCellGrid = 15,
    Obs = 16,
    InstancePinPortShape = 17,
    IoPinPortShape = 18,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GeometryEditOp {
    MoveShape,
    ResizeRect,
    ReplaceLine,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GeometryEditStatus {
    Accepted,
    AdjustedAccepted,
    Rejected,
    Conflict,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeometryEditCommand {
    pub command_id: u64,
    pub shape_id: ShapeId,
    pub expected_version: ShapeVersion,
    pub op: GeometryEditOp,
    pub requested_bbox: Rect32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeometryEditResult {
    pub command_id: u64,
    pub shape_id: ShapeId,
    pub new_version: ShapeVersion,
    pub status: GeometryEditStatus,
    pub committed_bbox: Rect32,
    /// Source geometry version used by this command. This can remain unchanged
    /// while an edit is only staged locally.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_version: Option<ShapeVersion>,
    /// Monotonic revision of uncommitted local staging commands in one session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub staging_revision: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// A session-scoped snapshot exported by ECC after an accepted edit. The
    /// formal output manifest is only returned after Save.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geometry_manifest_path: Option<String>,
}

impl OwnerType {
    pub fn from_raw(value: u8) -> Option<Self> {
        Some(match value {
            0 => OwnerType::None,
            1 => OwnerType::Die,
            2 => OwnerType::Core,
            3 => OwnerType::Row,
            4 => OwnerType::InstanceBBox,
            5 => OwnerType::InstanceHalo,
            6 => OwnerType::NetWireSegment,
            7 => OwnerType::SpecialWireSegment,
            8 => OwnerType::Via,
            9 => OwnerType::PinPortShape,
            10 => OwnerType::Blockage,
            11 => OwnerType::Fill,
            12 => OwnerType::Region,
            13 => OwnerType::Slot,
            14 => OwnerType::TrackGrid,
            15 => OwnerType::GCellGrid,
            16 => OwnerType::Obs,
            17 => OwnerType::InstancePinPortShape,
            18 => OwnerType::IoPinPortShape,
            _ => return None,
        })
    }
}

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
    MasterGeomTable = 17,
    MasterGeomRects = 18,
    ViaGeomTable = 19,
    ViaGeomRects = 20,
    Instances = 21,
    ViaInstances = 22,
    Wires = 23,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Pod, Zeroable)]
pub struct MasterGeomRecord {
    pub master_id: u32,
    pub name_id: NameId,
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: i32,
    pub height: i32,
    pub rect_first: u32,
    pub rect_count: u32,
    pub pin_rect_count: u32,
    pub master_kind: u8,
    pub has_high_layers: u8,
    pub reserved0: u16,
    pub layer_mask_low: u64,
    pub layer_mask_high: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Pod, Zeroable)]
pub struct MasterLocalRectRecord {
    pub layer_id: LayerId,
    pub kind: u8,
    pub reserved0: u8,
    pub pin_name_id: NameId,
    pub local_rect: Rect32,
    pub path1: u16,
    pub path2: u16,
    pub path3: u16,
    pub reserved1: u16,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Pod, Zeroable)]
pub struct ViaMasterGeomRecord {
    pub via_master_id: u32,
    pub local_name_id: NameId,
    pub rect_first: u32,
    pub rect_count: u32,
    pub local_bbox: Rect32,
    pub layer_mask_low: u64,
    pub layer_mask_high: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Pod, Zeroable)]
pub struct ViaLocalRectRecord {
    pub layer_id: LayerId,
    pub part: u8,
    pub reserved0: u8,
    pub local_rect: Rect32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Pod, Zeroable)]
pub struct InstanceRecord {
    pub shape_id: ShapeId,
    pub owner_id: OwnerId,
    pub path0: u32,
    pub master_id: u32,
    pub name_id: NameId,
    pub local_name_id: NameId,
    pub x: i32,
    pub y: i32,
    pub orient: u8,
    pub has_halo: u8,
    pub flags: u16,
    pub halo_shape_id_off: u32,
    pub bbox: Rect32,
    pub halo_bbox: Rect32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Pod, Zeroable)]
pub struct WireSegmentRecord {
    pub owner_id: OwnerId,
    pub path0: u32,
    pub path1: u32,
    pub path2: u16,
    pub layer_id: LayerId,
    pub flags: u16,
    pub is_special: u8,
    pub mask: u8,
    pub rect: Rect32,
}

impl WireSegmentRecord {
    pub fn owner_type(&self) -> OwnerType {
        if self.is_special == 0 {
            OwnerType::NetWireSegment
        } else {
            OwnerType::SpecialWireSegment
        }
    }

    pub fn owner(&self) -> OwnerRef {
        OwnerRef {
            owner_type: self.owner_type() as u8,
            owner_id: self.owner_id,
            path0: self.path0,
            path1: self.path1,
            path2: self.path2.into(),
            reserved_padding1: self.mask.into(),
            ..Default::default()
        }
    }
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Pod, Zeroable)]
pub struct ViaInstanceRecord {
    pub owner_id: OwnerId,
    pub path0: u32,
    pub path1: u32,
    pub path2: u32,
    pub via_master_id: u32,
    pub local_name_id: NameId,
    pub x: i32,
    pub y: i32,
    pub flags: u16,
    pub orient: u8,
    pub mask_bottom: u8,
    pub mask_cut: u8,
    pub mask_top: u8,
    pub reserved0: u16,
    pub reserved1: u32,
}

impl ViaInstanceRecord {
    /// Transform the shared master bounds without expanding the placement table.
    pub fn world_bbox(&self, master: &ViaMasterGeomRecord) -> Rect32 {
        transform_via_rect(master.local_bbox, self.x, self.y, self.orient)
    }
}

// Keep the mmap ABI locked to GeometrySnapshotSchema.h even in non-test builds.
const _: () = assert_instanced_layout();

const fn assert_instanced_layout() {
    use core::mem::{offset_of, size_of};
    macro_rules! layout {
        ($record:ty, $size:literal, $($field:ident: $offset:literal),+ $(,)?) => {
            assert!(size_of::<$record>() == $size);
            $(assert!(offset_of!($record, $field) == $offset);)+
        };
    }
    assert!(align_of::<WireSegmentRecord>() == 8);
    assert!(align_of::<ViaInstanceRecord>() == 8);
    layout!(WireSegmentRecord, 40,
        owner_id: 0, path0: 8, path1: 12, path2: 16, layer_id: 18, flags: 20,
        is_special: 22, mask: 23, rect: 24,
    );
    layout!(ViaInstanceRecord, 48,
        owner_id: 0, path0: 8, path1: 12, path2: 16, via_master_id: 20, local_name_id: 24,
        x: 28, y: 32, flags: 36, orient: 38, mask_bottom: 39, mask_cut: 40, mask_top: 41,
        reserved0: 42, reserved1: 44,
    );
    layout!(MasterGeomRecord, 56,
        master_id: 0, name_id: 4, origin_x: 8, origin_y: 12, width: 16, height: 20,
        rect_first: 24, rect_count: 28, pin_rect_count: 32, master_kind: 36,
        has_high_layers: 37, reserved0: 38, layer_mask_low: 40, layer_mask_high: 48,
    );
    layout!(MasterLocalRectRecord, 32,
        layer_id: 0, kind: 2, reserved0: 3, pin_name_id: 4, local_rect: 8,
        path1: 24, path2: 26, path3: 28, reserved1: 30,
    );
    layout!(ViaMasterGeomRecord, 48,
        via_master_id: 0, local_name_id: 4, rect_first: 8, rect_count: 12,
        local_bbox: 16, layer_mask_low: 32, layer_mask_high: 40,
    );
    layout!(ViaLocalRectRecord, 20, layer_id: 0, part: 2, reserved0: 3, local_rect: 4);
    layout!(InstanceRecord, 80,
        shape_id: 0, owner_id: 8, path0: 16, master_id: 20, name_id: 24, local_name_id: 28,
        x: 32, y: 36, orient: 40, has_halo: 41, flags: 42, halo_shape_id_off: 44,
        bbox: 48, halo_bbox: 64,
    );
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
pub struct ShapeRecord {
    pub id: ShapeId,
    pub version: ShapeVersion,
    pub layer_id: LayerId,
    pub kind: u8,
    pub state: u8,
    pub flags: u16,
    pub reserved_padding0: u16,
    pub owner_index: u32,
    pub payload_offset: u64,
    pub payload_size: u32,
    pub style_class: u32,
    pub bbox: Rect32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct OwnerRef {
    pub owner_type: u8,
    pub reserved0: u8,
    pub flags: u16,
    pub reserved_padding0: u32,
    pub owner_id: OwnerId,
    pub path0: u32,
    pub path1: u32,
    pub path2: u32,
    pub path3: u32,
    pub name_id: NameId,
    pub reserved_padding1: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Pod, Zeroable)]
pub struct PointPayload {
    pub point: Point32,
    pub symbol_id: u32,
    pub flags: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Pod, Zeroable)]
pub struct LinePayload {
    pub begin: Point32,
    pub end: Point32,
    pub width: i32,
    pub flags: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Pod, Zeroable)]
pub struct RectPayload {
    pub rect: Rect32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct GeometryNameRecord {
    pub owner_type: u8,
    pub reserved0: u8,
    pub flags: u16,
    pub reserved_padding0: u32,
    pub owner_id: OwnerId,
    pub name_offset: u64,
    pub name_size: u32,
    pub reserved1: u32,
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

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct GeometryViewTileRecord {
    pub lod_level: u8,
    pub reserved0: u8,
    pub layer_id: LayerId,
    pub tile_x: i32,
    pub tile_y: i32,
    pub shape_count: u32,
    pub reserved1: u32,
    pub bbox: Rect32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_records_encodings_exclude_cells_and_unknown_values() {
        use display::{is_records_encoding, CELLS, RECORDS, RECORDS_ZLIB};

        assert!(is_records_encoding(RECORDS));
        assert!(is_records_encoding(RECORDS_ZLIB));
        for value in [CELLS, 0, u32::MAX] {
            assert!(!is_records_encoding(value));
        }
    }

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
    fn v2_records_match_cpp_snapshot_schema() {
        assert_instanced_layout();
        use GeometryFileKind::*;
        assert_eq!(
            [
                MasterGeomTable,
                MasterGeomRects,
                ViaGeomTable,
                ViaGeomRects,
                Instances,
                ViaInstances,
                Wires
            ]
            .map(|kind| kind as u16),
            [17, 18, 19, 20, 21, 22, 23]
        );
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
