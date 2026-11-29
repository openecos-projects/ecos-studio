// SPDX-License-Identifier: MulanPSL-2.0

use bytemuck::{Pod, Zeroable};
use serde::{Deserialize, Serialize};

/// A table's stride can grow in a minor version. Read each known prefix
/// using stride, or cast the whole slice when stride equals sizeof(record).
#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct BinaryV3FileHeader {
    pub magic: [u8; 8],
    pub format_major: u16,
    pub format_minor: u16,
    pub domain_kind: u16,
    pub flags: u16,
    pub self_hash_lo: u64,
    pub self_hash_hi: u64,
    pub dep_tech_hash: u64,
    pub dep_lib_hash: u64,
    pub toc_offset: u64,
    pub chunk_count: u32,
    pub header_crc32: u32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct BinaryV3ChunkEntry {
    pub chunk_type: u32,
    pub schema_major: u16,
    pub schema_minor: u16,
    pub codec: u8,
    pub flags: u8,
    pub record_stride: u16,
    pub crc32: u32,
    pub file_offset: u64,
    pub stored_bytes: u64,
    pub raw_bytes: u64,
}

#[repr(C, align(4))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct RectPod {
    pub xl: i32,
    pub yl: i32,
    pub xh: i32,
    pub yh: i32,
}

#[repr(C, align(4))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct PointPod {
    pub x: i32,
    pub y: i32,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct ByteRange {
    pub offset: u64,
    pub size: u64,
}

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Pod, Zeroable, Serialize, Deserialize)]
pub struct PodTable {
    pub offset: u64,
    pub count: u32,
    pub stride: u32,
}

impl BinaryV3FileHeader {
    pub const fn entity64(self) -> bool {
        self.flags & crate::ENTITY64 != 0
    }

    pub const fn viewer_mmap(self) -> bool {
        self.flags & crate::VIEWER_MMAP != 0
    }
}

impl BinaryV3ChunkEntry {
    pub const fn optional(self) -> bool {
        self.flags & crate::OPTIONAL != 0
    }
}
