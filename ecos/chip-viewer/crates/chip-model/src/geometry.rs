use std::collections::BTreeMap;

use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};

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
    Polygon = 4,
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

impl OwnerType {
    pub fn label_from_raw(owner_type: u8) -> &'static str {
        match Self::from_raw(owner_type) {
            Some(OwnerType::Die) => "die",
            Some(OwnerType::Core) => "core",
            Some(OwnerType::Row) => "row",
            Some(OwnerType::InstanceBBox) => "instance_bbox",
            Some(OwnerType::InstanceHalo) => "instance_halo",
            Some(OwnerType::NetWireSegment) => "net_wire_segment",
            Some(OwnerType::SpecialWireSegment) => "special_wire_segment",
            Some(OwnerType::Via) => "via",
            Some(OwnerType::PinPortShape) => "pin_port_shape",
            Some(OwnerType::InstancePinPortShape) => "instance_pin_port_shape",
            Some(OwnerType::IoPinPortShape) => "io_pin_port_shape",
            Some(OwnerType::Blockage) => "blockage",
            Some(OwnerType::Fill) => "fill",
            Some(OwnerType::Region) => "region",
            Some(OwnerType::Slot) => "slot",
            Some(OwnerType::TrackGrid) => "track_grid",
            Some(OwnerType::GCellGrid) => "gcell_grid",
            Some(OwnerType::Obs) => "obs",
            _ => "other",
        }
    }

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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NearestShape {
    pub shape_id: ShapeId,
    pub distance_squared: u64,
}

/// Geometry available for one requested timing endpoint.
///
/// `pin_bbox` is the preferred timing-path anchor. `instance_bbox` is the
/// fallback when a pin-port shape is absent from the geometry snapshot.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EndpointPinGeometry {
    pub instance_bbox: Option<Rect32>,
    pub pin_bbox: Option<Rect32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnroutedNetGuide {
    pub net_name: String,
    pub net_kind: String,
    pub hub: Point32,
    pub pin_centers: Vec<Point32>,
    pub bbox: Rect32,
}

#[derive(Clone, Debug)]
pub struct ShapeDetail {
    pub shape: ShapeRecord,
    pub owner: OwnerRef,
    pub owner_name: Option<String>,
    pub owner_local_name: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct OwnerLocalInfo {
    pub kind: String,
    pub fields: BTreeMap<String, String>,
}

impl OwnerLocalInfo {
    pub fn parse(local_name: &str) -> Option<Self> {
        let mut kind = String::new();
        let mut fields = BTreeMap::new();

        for token in local_name.split_whitespace() {
            let Some((key, value)) = token.split_once(':') else {
                continue;
            };
            if key.is_empty() || value.is_empty() {
                continue;
            }
            if kind.is_empty() {
                kind = key.to_string();
            }
            fields.insert(key.to_string(), value.to_string());
        }

        if fields.is_empty() {
            return None;
        }

        Some(Self { kind, fields })
    }

    pub fn field(&self, key: &str) -> Option<&str> {
        self.fields.get(key).map(String::as_str)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ShapeGeometry {
    Rect(Rect32),
    Line(LinePayload),
    Point(PointPayload),
    Polygon {
        bbox: Rect32,
        vertices: std::sync::Arc<[Point32]>,
    },
}

/// Borrowed name directory and its UTF-8 storage.
#[derive(Clone, Copy, Default)]
pub struct OwnerNames<'a> {
    records: &'a [GeometryNameRecord],
    bytes: &'a [u8],
}

impl<'a> OwnerNames<'a> {
    pub fn new(records: &'a [GeometryNameRecord], bytes: &'a [u8]) -> Self {
        Self { records, bytes }
    }

    pub fn len(self) -> usize {
        self.records.len()
    }

    pub fn is_empty(self) -> bool {
        self.records.is_empty()
    }

    pub fn records(self) -> &'a [GeometryNameRecord] {
        self.records
    }

    pub fn resolve(self, record: &GeometryNameRecord) -> Option<&'a str> {
        let begin = usize::try_from(record.name_offset).ok()?;
        let end = begin.checked_add(record.name_size as usize)?;
        std::str::from_utf8(self.bytes.get(begin..end)?).ok()
    }

    pub fn get(self, id: NameId) -> Option<&'a str> {
        self.resolve(self.records.get(id.checked_sub(1)? as usize)?)
    }

    pub fn iter(self) -> impl Iterator<Item = (u8, OwnerId, &'a str)> + 'a {
        self.records.iter().filter_map(move |record| {
            Some((record.owner_type, record.owner_id, self.resolve(record)?))
        })
    }
}

/// Borrowed owner table for repeated lookups without backend dispatch.
#[derive(Clone, Copy)]
pub struct ShapeOwners<'a>(&'a [OwnerRef]);

impl<'a> ShapeOwners<'a> {
    pub fn new(owners: &'a [OwnerRef]) -> Self {
        Self(owners)
    }

    pub fn for_shape(self, shape: &ShapeRecord) -> Option<&'a OwnerRef> {
        self.0.get(shape.owner_index as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn borrowed_owner_names_keep_one_based_ids_and_skip_invalid_ranges() {
        let records = [
            GeometryNameRecord {
                owner_id: 12,
                name_size: 3,
                ..Default::default()
            },
            GeometryNameRecord {
                owner_id: 13,
                name_offset: 3,
                name_size: 1,
                ..Default::default()
            },
            GeometryNameRecord {
                owner_id: 14,
                name_offset: u64::MAX,
                name_size: 1,
                ..Default::default()
            },
        ];
        let names = OwnerNames::new(&records, b"net\xff");
        assert_eq!(
            [0, 1, 2, 3, 4].map(|id| names.get(id)),
            [None, Some("net"), None, None, None]
        );
        assert_eq!(names.iter().collect::<Vec<_>>(), [(0, 12, "net")]);
    }
}
