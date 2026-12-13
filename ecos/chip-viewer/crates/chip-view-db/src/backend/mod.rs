use std::ops::ControlFlow;
use std::path::{Path, PathBuf};

use anyhow::Result;
use chip_model::{
    BusMetadata, ClockTreeSnapshot, ConnectivityMetadata, DeltaStats, DesignMetadata, DrcSource,
    GeometryMappedBytes, GeometryViewTileRecord, GridMetadata, GroupMetadata, LayerMetadata,
    MasterMetadata, NetMetadata, OwnerNames, OwnerRef, OwnerType, ShapeGeometryView, ShapeRecord,
    SiteMetadata, ViaMetadata,
};

mod eccdb;
mod eccdb_catalog;
mod eccdb_instancing;
pub mod eccdb_metadata;
mod eccdb_owners;
mod eccdb_packs;
mod legacy_ecgeom;

pub use eccdb::EccdbBackend;

/// A contiguous range of live records in a backend's shape table.
#[derive(Clone, Debug)]
pub struct LayerRange {
    pub layer_id: u16,
    pub records: std::ops::Range<usize>,
    pub bbox: chip_model::Rect32,
}

#[cfg(test)]
mod tests;
pub(super) use legacy_ecgeom::LegacyEcgeomBackend;

/// Immutable geometry source for a chip view.
///
/// Record and owner slices must remain stable for the lifetime of the
/// backend. Shape indices are offsets in `shapes()`, and owner indices
/// address `owners()`. The database retains shape indices between viewport
/// queries and uses the borrowed slices directly to filter and merge hits.
/// Implementations should serve slices from existing storage and must not
/// allocate or decode the full design on each access.
pub trait ChipViewBackend: Send + Sync {
    fn design_metadata(&self) -> &DesignMetadata;
    fn source_path(&self) -> &Path;

    fn die_bounds(&self) -> Option<chip_model::Rect32> {
        let owners = chip_model::ShapeOwners::new(self.owners());
        self.shapes()
            .iter()
            .find(|shape| {
                shape.state == chip_model::ShapeState::Alive as u8
                    && owners
                        .for_shape(shape)
                        .is_some_and(|owner| owner.owner_type == chip_model::OwnerType::Die as u8)
            })
            .map(|shape| shape.bbox)
    }

    fn display_paths(&self) -> &[PathBuf] {
        &[]
    }

    /// Files whose changes should trigger the viewer's reload check.
    fn watch_paths(&self) -> &[PathBuf];

    fn shapes(&self) -> &[ShapeRecord];
    /// Returns precomputed live-record ranges and their enclosing bounds.
    fn precomputed_layer_ranges(&self) -> Option<&[LayerRange]> {
        None
    }

    /// Base shape ID when the backend guarantees sequential record IDs.
    fn dense_shape_id_base(&self) -> Option<chip_model::ShapeId> {
        None
    }

    /// Read one record for bounded queries without materializing the slice.
    fn shape_record_at(&self, index: usize) -> Option<ShapeRecord> {
        self.shapes().get(index).copied()
    }

    fn precomputed_viewport_stats(&self) -> Option<chip_model::SnapshotStats> {
        None
    }

    fn precomputed_instance_count(&self) -> Option<usize> {
        None
    }

    /// Counts in Binary v3 drawing category order.
    fn precomputed_drawing_category_counts(&self) -> Option<[u64; 32]> {
        None
    }

    fn owners(&self) -> &[OwnerRef];

    /// Borrow geometry decoding data for one shape or a whole render batch.
    fn shape_geometry(&self) -> ShapeGeometryView<'_> {
        ShapeGeometryView::BoundingBoxes
    }

    /// Names and aliases in source order. Owner name IDs are one-based offsets.
    fn owner_names(&self) -> OwnerNames<'_> {
        OwnerNames::default()
    }

    /// Checks the source tables used to resolve names for the selected owner types.
    fn try_validate_owner_names(&self, _owner_types: Option<&[OwnerType]>) -> Result<()> {
        Ok(())
    }

    /// Resolve the master of an instance owner from structured or local data.
    fn instance_master_name(&self, _owner: &OwnerRef) -> Option<&str> {
        None
    }

    /// Resolve endpoints from typed connectivity and placement, if available.
    fn expanded_via_source_id(&self, _shape: &ShapeRecord) -> Option<u64> {
        None
    }

    /// Port rectangles for backends that store instance pins outside the shape table.
    fn endpoint_pin_rects(
        &self,
        _instance: &str,
        _pin: &str,
    ) -> Option<Vec<(u16, chip_model::Rect32)>> {
        None
    }

    fn endpoint_pins(
        &self,
        _requests: &[(&str, &str)],
    ) -> Option<Vec<chip_model::EndpointPinGeometry>> {
        None
    }

    fn view_tile_records(&self) -> &[GeometryViewTileRecord] {
        &[]
    }

    fn overview_base_tile_size(&self) -> Option<i64> {
        None
    }

    /// Full tile extent and 16×16 occupancy, when present in the source.
    fn overview_occupancy(
        &self,
        _tile: &GeometryViewTileRecord,
    ) -> Option<(chip_model::Rect32, [u64; 4])> {
        None
    }

    /// Visit viewport-local library geometry excluded from the base shape table.
    fn visit_instance_geometry(
        &self,
        _bbox: chip_model::Rect32,
        _visit: &mut dyn FnMut(u16, chip_model::Rect32, chip_model::OwnerType),
    ) {
    }

    /// Visits viewport-local library geometry, stopping callbacks on `Break`.
    fn try_visit_instance_geometry(
        &self,
        bbox: chip_model::Rect32,
        visit: &mut dyn FnMut(u16, chip_model::Rect32, chip_model::OwnerType) -> ControlFlow<()>,
    ) -> ControlFlow<()> {
        let mut flow = ControlFlow::Continue(());
        self.visit_instance_geometry(bbox, &mut |layer, bounds, owner| {
            if flow.is_continue() {
                flow = visit(layer, bounds, owner);
            }
        });
        flow
    }

    fn layer_metadata(&self) -> &[LayerMetadata] {
        &[]
    }

    fn site_metadata(&self) -> &[SiteMetadata] {
        &[]
    }

    fn master_metadata(&self) -> &[MasterMetadata] {
        &[]
    }

    fn via_metadata(&self) -> &[ViaMetadata] {
        &[]
    }

    fn grid_metadata(&self) -> &[GridMetadata] {
        &[]
    }

    fn connectivity_metadata(&self) -> &[ConnectivityMetadata] {
        &[]
    }

    fn try_connectivity_metadata(&self) -> Result<&[ConnectivityMetadata]> {
        Ok(self.connectivity_metadata())
    }

    fn net_metadata(&self) -> &[NetMetadata] {
        &[]
    }

    fn try_net_metadata(&self) -> Result<&[NetMetadata]> {
        Ok(self.net_metadata())
    }

    fn bus_metadata(&self) -> &[BusMetadata] {
        &[]
    }

    fn try_bus_metadata(&self) -> Result<&[BusMetadata]> {
        Ok(self.bus_metadata())
    }

    fn bus_count(&self) -> usize {
        self.bus_metadata().len()
    }

    fn try_bus_count(&self) -> Result<usize> {
        Ok(self.bus_count())
    }

    fn group_metadata(&self) -> &[GroupMetadata] {
        &[]
    }

    fn try_group_metadata(&self) -> Result<&[GroupMetadata]> {
        Ok(self.group_metadata())
    }

    fn group_count(&self) -> usize {
        self.group_metadata().len()
    }

    fn drc_source(&self) -> Option<DrcSource<'_>> {
        None
    }

    fn try_drc_source(&self) -> Result<Option<DrcSource<'_>>> {
        Ok(self.drc_source())
    }

    /// Reports embedded DRC presence without loading its records.
    fn has_embedded_drc(&self) -> bool {
        matches!(self.drc_source(), Some(DrcSource::Violations(_)))
    }

    /// Returns the configured sidecar path without loading its records.
    fn drc_sidecar_path(&self) -> Option<&Path> {
        match self.drc_source() {
            Some(DrcSource::Sidecar(path)) => Some(path),
            _ => None,
        }
    }

    /// Reports whether the source declares clock-tree data without loading it.
    fn has_clock_tree(&self) -> bool {
        false
    }

    /// Return the clock tree, loading it lazily when necessary.
    fn clock_tree(&self) -> Result<Option<&ClockTreeSnapshot>> {
        Ok(None)
    }

    fn mapped_bytes(&self) -> GeometryMappedBytes {
        GeometryMappedBytes::default()
    }

    fn delta_stats(&self) -> DeltaStats {
        DeltaStats::default()
    }
}

impl crate::ChipViewDb {
    pub fn design_metadata(&self) -> &DesignMetadata {
        self.backend.design_metadata()
    }

    pub fn precomputed_drawing_category_counts(&self) -> Option<[u64; 32]> {
        self.backend.precomputed_drawing_category_counts()
    }

    pub fn overview_base_tile_size(&self) -> Option<i64> {
        self.backend.overview_base_tile_size()
    }

    pub fn overview_occupancy(
        &self,
        tile: &GeometryViewTileRecord,
    ) -> Option<(chip_model::Rect32, [u64; 4])> {
        self.backend.overview_occupancy(tile)
    }

    pub fn visit_instance_geometry(
        &self,
        layer: u16,
        bbox: chip_model::Rect32,
        mut visit: impl FnMut(chip_model::Rect32, chip_model::OwnerType),
    ) {
        self.visit_visible_instance_geometry(bbox, |id, bbox, owner| {
            if id == layer {
                visit(bbox, owner);
            }
        });
    }

    pub fn visit_visible_instance_geometry(
        &self,
        bbox: chip_model::Rect32,
        mut visit: impl FnMut(u16, chip_model::Rect32, chip_model::OwnerType),
    ) {
        self.backend.visit_instance_geometry(bbox, &mut visit);
    }

    /// Visits viewport-local instance geometry until the visitor returns `Break`.
    pub fn try_visit_visible_instance_geometry(
        &self,
        bbox: chip_model::Rect32,
        mut visit: impl FnMut(u16, chip_model::Rect32, chip_model::OwnerType) -> ControlFlow<()>,
    ) -> ControlFlow<()> {
        self.backend.try_visit_instance_geometry(bbox, &mut visit)
    }

    pub fn source_path(&self) -> &Path {
        self.backend.source_path()
    }

    pub fn watch_paths(&self) -> &[PathBuf] {
        self.backend.watch_paths()
    }

    /// Source shape shared by the layer rectangles of one expanded via.
    pub fn expanded_via_source_id(&self, shape: &ShapeRecord) -> Option<u64> {
        self.backend.expanded_via_source_id(shape)
    }

    pub fn read_die_bounds(&self) -> Option<chip_model::Rect32> {
        self.backend.die_bounds()
    }

    pub fn display_paths(&self) -> &[PathBuf] {
        self.backend.display_paths()
    }

    pub fn layer_metadata(&self) -> &[LayerMetadata] {
        self.backend.layer_metadata()
    }

    pub fn owner_names(&self) -> OwnerNames<'_> {
        self.backend.owner_names()
    }

    /// Checks owner-name lookup data for corruption. `None` selects all owner types.
    pub fn try_validate_owner_names(&self, owner_types: Option<&[OwnerType]>) -> Result<()> {
        self.backend.try_validate_owner_names(owner_types)
    }

    pub fn drc_source(&self) -> Option<DrcSource<'_>> {
        self.backend.drc_source()
    }

    pub fn try_drc_source(&self) -> Result<Option<DrcSource<'_>>> {
        self.backend.try_drc_source()
    }

    /// Reports embedded DRC presence without loading its records.
    pub fn has_embedded_drc(&self) -> bool {
        self.backend.has_embedded_drc()
    }

    /// Returns the configured sidecar path without loading its records.
    pub fn drc_sidecar_path(&self) -> Option<&Path> {
        self.backend.drc_sidecar_path()
    }

    pub fn instance_master_name(&self, owner: &OwnerRef) -> Option<&str> {
        self.backend.instance_master_name(owner)
    }

    /// Borrow all geometry records in backend order, including deleted records.
    pub fn shape_records(&self) -> &[ShapeRecord] {
        crate::trace_legacy_db("chip_view_db_query");
        self.backend.shapes()
    }

    /// Resolve indices obtained from this database without copying records.
    pub fn shape_records_at<'a>(
        &'a self,
        indices: &'a [usize],
    ) -> impl Iterator<Item = &'a ShapeRecord> + 'a {
        let shapes = self.shape_records();
        indices.iter().filter_map(|&index| shapes.get(index))
    }

    /// Borrow the geometry decoder once for a batch of records.
    pub fn shape_geometry_view(&self) -> ShapeGeometryView<'_> {
        crate::trace_legacy_db("chip_view_db_query");
        self.backend.shape_geometry()
    }

    /// Borrow the owner table once for a batch of shape lookups.
    pub fn shape_owners(&self) -> chip_model::ShapeOwners<'_> {
        crate::trace_legacy_db("chip_view_db_query");
        chip_model::ShapeOwners::new(self.backend.owners())
    }

    /// Borrow the shape table once for a batch of ID lookups.
    pub fn shape_records_by_id<'a>(
        &'a self,
        ids: &'a [chip_model::ShapeId],
    ) -> impl Iterator<Item = &'a ShapeRecord> + 'a {
        let shapes = self.shape_records();
        ids.iter()
            .filter_map(|&id| self.shape_index.find(shapes, id))
    }
}
