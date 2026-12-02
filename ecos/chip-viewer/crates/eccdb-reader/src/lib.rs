// SPDX-License-Identifier: MulanPSL-2.0
//! Read-only EccDB Binary v3 snapshots and layout queries.
#![deny(unsafe_op_in_unsafe_fn)]

#[cfg(not(target_endian = "little"))]
compile_error!("EccDB Binary v3 mapped POD views require a little-endian target");

mod codec;
mod container;
mod design;
mod error;
mod overview;
mod packs;
mod render;
mod symbols;
mod table;
mod transform;

pub use container::EccdbFile;
pub use design::*;
pub use eccdb_format as format;
pub use error::{EccdbError, Result};
pub use overview::OverviewView;
pub use packs::{ClockTreePack, DrcPack};
pub use render::{RenderLayer, RenderView};
pub use symbols::SymbolTableView;
pub use table::PodTableView;
pub use transform::{
    transform_point, transform_rect, InstanceGeometry, MasterGeometryKind, Orientation,
    PlacedGeometry, PlacedMasterPin,
};
