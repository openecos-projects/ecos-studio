use bytemuck::{Pod, Zeroable};

use crate::{LayerId, NameId, OwnerId, Rect32, ShapeId};

pub const MASTER_LOCAL_RECT_PIN: u8 = 0;
pub const MASTER_LOCAL_RECT_OBS: u8 = 1;

pub const VIA_LOCAL_RECT_BOTTOM: u8 = 0;
pub const VIA_LOCAL_RECT_CUT: u8 = 1;
pub const VIA_LOCAL_RECT_TOP: u8 = 2;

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

#[cfg(test)]
mod tests {
    use super::*;
    use core::mem::{align_of, offset_of, size_of};

    #[test]
    fn v2_record_sizes_and_offsets_match_cpp() {
        assert_eq!(size_of::<MasterGeomRecord>(), 56);
        assert_eq!(align_of::<MasterGeomRecord>(), 8);
        assert_eq!(offset_of!(MasterGeomRecord, master_id), 0);
        assert_eq!(offset_of!(MasterGeomRecord, name_id), 4);
        assert_eq!(offset_of!(MasterGeomRecord, origin_x), 8);
        assert_eq!(offset_of!(MasterGeomRecord, origin_y), 12);
        assert_eq!(offset_of!(MasterGeomRecord, width), 16);
        assert_eq!(offset_of!(MasterGeomRecord, height), 20);
        assert_eq!(offset_of!(MasterGeomRecord, rect_first), 24);
        assert_eq!(offset_of!(MasterGeomRecord, rect_count), 28);
        assert_eq!(offset_of!(MasterGeomRecord, pin_rect_count), 32);
        assert_eq!(offset_of!(MasterGeomRecord, master_kind), 36);
        assert_eq!(offset_of!(MasterGeomRecord, has_high_layers), 37);
        assert_eq!(offset_of!(MasterGeomRecord, reserved0), 38);
        assert_eq!(offset_of!(MasterGeomRecord, layer_mask_low), 40);
        assert_eq!(offset_of!(MasterGeomRecord, layer_mask_high), 48);

        assert_eq!(size_of::<MasterLocalRectRecord>(), 32);
        assert_eq!(align_of::<MasterLocalRectRecord>(), 4);
        assert_eq!(offset_of!(MasterLocalRectRecord, layer_id), 0);
        assert_eq!(offset_of!(MasterLocalRectRecord, kind), 2);
        assert_eq!(offset_of!(MasterLocalRectRecord, reserved0), 3);
        assert_eq!(offset_of!(MasterLocalRectRecord, pin_name_id), 4);
        assert_eq!(offset_of!(MasterLocalRectRecord, local_rect), 8);
        assert_eq!(offset_of!(MasterLocalRectRecord, path1), 24);
        assert_eq!(offset_of!(MasterLocalRectRecord, path2), 26);
        assert_eq!(offset_of!(MasterLocalRectRecord, path3), 28);
        assert_eq!(offset_of!(MasterLocalRectRecord, reserved1), 30);

        assert_eq!(size_of::<ViaMasterGeomRecord>(), 48);
        assert_eq!(align_of::<ViaMasterGeomRecord>(), 8);
        assert_eq!(offset_of!(ViaMasterGeomRecord, via_master_id), 0);
        assert_eq!(offset_of!(ViaMasterGeomRecord, local_name_id), 4);
        assert_eq!(offset_of!(ViaMasterGeomRecord, rect_first), 8);
        assert_eq!(offset_of!(ViaMasterGeomRecord, rect_count), 12);
        assert_eq!(offset_of!(ViaMasterGeomRecord, local_bbox), 16);
        assert_eq!(offset_of!(ViaMasterGeomRecord, layer_mask_low), 32);
        assert_eq!(offset_of!(ViaMasterGeomRecord, layer_mask_high), 40);

        assert_eq!(size_of::<ViaLocalRectRecord>(), 20);
        assert_eq!(align_of::<ViaLocalRectRecord>(), 4);
        assert_eq!(offset_of!(ViaLocalRectRecord, layer_id), 0);
        assert_eq!(offset_of!(ViaLocalRectRecord, part), 2);
        assert_eq!(offset_of!(ViaLocalRectRecord, reserved0), 3);
        assert_eq!(offset_of!(ViaLocalRectRecord, local_rect), 4);

        assert_eq!(size_of::<InstanceRecord>(), 80);
        assert_eq!(align_of::<InstanceRecord>(), 8);
        assert_eq!(offset_of!(InstanceRecord, shape_id), 0);
        assert_eq!(offset_of!(InstanceRecord, owner_id), 8);
        assert_eq!(offset_of!(InstanceRecord, path0), 16);
        assert_eq!(offset_of!(InstanceRecord, master_id), 20);
        assert_eq!(offset_of!(InstanceRecord, name_id), 24);
        assert_eq!(offset_of!(InstanceRecord, local_name_id), 28);
        assert_eq!(offset_of!(InstanceRecord, x), 32);
        assert_eq!(offset_of!(InstanceRecord, y), 36);
        assert_eq!(offset_of!(InstanceRecord, orient), 40);
        assert_eq!(offset_of!(InstanceRecord, has_halo), 41);
        assert_eq!(offset_of!(InstanceRecord, flags), 42);
        assert_eq!(offset_of!(InstanceRecord, halo_shape_id_off), 44);
        assert_eq!(offset_of!(InstanceRecord, bbox), 48);
        assert_eq!(offset_of!(InstanceRecord, halo_bbox), 64);

        assert_eq!(size_of::<ViaInstanceRecord>(), 48);
        assert_eq!(align_of::<ViaInstanceRecord>(), 8);
        assert_eq!(offset_of!(ViaInstanceRecord, owner_id), 0);
        assert_eq!(offset_of!(ViaInstanceRecord, path0), 8);
        assert_eq!(offset_of!(ViaInstanceRecord, path1), 12);
        assert_eq!(offset_of!(ViaInstanceRecord, path2), 16);
        assert_eq!(offset_of!(ViaInstanceRecord, via_master_id), 20);
        assert_eq!(offset_of!(ViaInstanceRecord, local_name_id), 24);
        assert_eq!(offset_of!(ViaInstanceRecord, x), 28);
        assert_eq!(offset_of!(ViaInstanceRecord, y), 32);
        assert_eq!(offset_of!(ViaInstanceRecord, flags), 36);
        assert_eq!(offset_of!(ViaInstanceRecord, orient), 38);
        assert_eq!(offset_of!(ViaInstanceRecord, mask_bottom), 39);
        assert_eq!(offset_of!(ViaInstanceRecord, mask_cut), 40);
        assert_eq!(offset_of!(ViaInstanceRecord, mask_top), 41);
        assert_eq!(offset_of!(ViaInstanceRecord, reserved0), 42);
        assert_eq!(offset_of!(ViaInstanceRecord, reserved1), 44);

        assert_eq!(size_of::<WireSegmentRecord>(), 40);
        assert_eq!(align_of::<WireSegmentRecord>(), 8);
        assert_eq!(offset_of!(WireSegmentRecord, owner_id), 0);
        assert_eq!(offset_of!(WireSegmentRecord, path0), 8);
        assert_eq!(offset_of!(WireSegmentRecord, path1), 12);
        assert_eq!(offset_of!(WireSegmentRecord, path2), 16);
        assert_eq!(offset_of!(WireSegmentRecord, layer_id), 18);
        assert_eq!(offset_of!(WireSegmentRecord, flags), 20);
        assert_eq!(offset_of!(WireSegmentRecord, is_special), 22);
        assert_eq!(offset_of!(WireSegmentRecord, mask), 23);
        assert_eq!(offset_of!(WireSegmentRecord, rect), 24);
    }
}
