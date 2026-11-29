// SPDX-License-Identifier: MulanPSL-2.0
//! Wire types for the little-endian EccDB Binary v3 format.
#![deny(unsafe_op_in_unsafe_fn)]

mod container;
mod design;
mod enums;
mod library;
mod packs;
mod render;

pub use container::*;
pub use design::*;
pub use enums::*;
pub use library::*;
pub use packs::*;
pub use render::*;

pub const MAGIC: [u8; 8] = *b"ECCDB\x03\0\0";
pub const ENTITY64: u16 = 1;
pub const VIEWER_MMAP: u16 = 2;
pub const OPTIONAL: u8 = 1;
pub const NO_INDEX: u32 = u32::MAX;
pub type SymbolId = u32;
