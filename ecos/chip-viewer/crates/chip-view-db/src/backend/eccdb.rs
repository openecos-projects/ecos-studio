use std::io::Read;
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Instant;

use anyhow::{Context, Result};
use chip_model::*;
use eccdb_format::{
    BinaryV3ChunkType as Chunk, PodTable, PointPod, RectPod, RenderLayerHeader, RenderShapePod,
};
use eccdb_reader::{EccdbFile, PodTableView};

use super::{
    eccdb_catalog::{self, Catalog},
    eccdb_instancing::InstanceIndex,
    eccdb_metadata,
    eccdb_owners::{project_owners, OwnerVariant, Owners},
    eccdb_packs::{self, Overview},
    ChipViewBackend, LayerRange,
};

const FIRST_SHAPE_ID: u64 = 1;

type LazyMetadata<T> = OnceLock<Result<T, String>>;

pub struct EccdbBackend {
    file: EccdbFile,
    paths: Vec<PathBuf>,
    display_paths: Vec<PathBuf>,
    design: DesignMetadata,
    catalog: Catalog,
    endpoints: LazyMetadata<Vec<ConnectivityMetadata>>,
    nets: LazyMetadata<Vec<NetMetadata>>,
    buses: LazyMetadata<Vec<BusMetadata>>,
    groups: LazyMetadata<Vec<GroupMetadata>>,
    ranges: Vec<LayerRange>,
    counts: [u64; 32],
    render: RenderLayerHeader,
    die_bbox: Rect32,
    instance_count: usize,
    shapes: OnceLock<Vec<ShapeRecord>>,
    owners: OnceLock<Owners>,
    overview: Overview,
    drc: LazyMetadata<Option<Vec<DrcViolation>>>,
    clock_tree: OnceLock<Result<Option<ClockTreeSnapshot>>>,
    instance_index: OnceLock<InstanceIndex>,
    endpoint_index: OnceLock<super::eccdb_instancing::EndpointIndex>,
}

pub(super) fn optional<'a, T>(
    file: &'a EccdbFile,
    kind: Chunk,
    read: impl FnOnce(&'a EccdbFile) -> eccdb_reader::Result<T>,
) -> Result<Option<T>> {
    file.entry(kind)
        .map(|_| read(file))
        .transpose()
        .map_err(Into::into)
}

pub(super) fn rect(value: RectPod) -> Rect32 {
    Rect32 {
        lx: value.xl,
        ly: value.yl,
        hx: value.xh,
        hy: value.yh,
    }
}

impl EccdbBackend {
    /// Open an immutable Binary v3 snapshot. Producers should publish updates
    /// by replacing the file atomically, as for legacy mapped snapshots.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        let file = eccdb_metadata::open_file(path)?;
        let global = *file.design_global()?;
        let symbols = file.symbols()?;
        let design = DesignMetadata {
            schema_version: 3,
            design_name: symbols.get(global.design_name_sym)?.map(str::to_owned),
            design_version: symbols.get(global.version_sym)?.map(str::to_owned),
            dbu_per_micron: eccdb_metadata::dbu_per_micron(&global),
            manufacture_grid: Some(global.mfg_grid).filter(|&grid| grid > 0),
            ..Default::default()
        };
        let view = file.render()?;
        let bytes = file.chunk_bytes(Chunk::RenderLayerShapesPod)?;
        let render =
            *bytemuck::from_bytes::<RenderLayerHeader>(&bytes[..size_of::<RenderLayerHeader>()]);
        let mut ranges = Vec::with_capacity(view.layers().len());
        let mut next = 0;
        for layer in view.layers() {
            let end = next + layer.shapes.len();
            ranges.push(LayerRange {
                layer_id: layer
                    .directory
                    .layer_id
                    .try_into()
                    .context("Binary v3 layer ID exceeds viewer layer ID width")?,
                records: next..end,
                bbox: rect(layer.directory.layer_bbox),
            });
            next = end;
        }
        let catalog = Catalog::read(&file, symbols)?;
        let overview = eccdb_packs::overview(&file)?;
        let display = chipgeom_reader::read_display_manifest(path)?;
        let display_paths = display.map_or_else(Vec::new, |manifest| manifest.paths);
        let paths = [
            path.to_path_buf(),
            path.with_file_name(chipgeom_reader::DISPLAY_MANIFEST),
        ]
        .into_iter()
        .chain(display_paths.iter().cloned())
        .collect();
        Ok(Self {
            file,
            paths,
            display_paths,
            design,
            catalog,
            endpoints: OnceLock::new(),
            nets: OnceLock::new(),
            buses: OnceLock::new(),
            groups: OnceLock::new(),
            ranges,
            counts: global.category_counts.map(u64::from),
            render,
            die_bbox: rect(global.die_bbox),
            instance_count: global.instance_count.try_into()?,
            shapes: OnceLock::new(),
            owners: OnceLock::new(),
            overview,
            drc: OnceLock::new(),
            clock_tree: OnceLock::new(),
            instance_index: OnceLock::new(),
            endpoint_index: OnceLock::new(),
        })
    }

    // Retain decode failures for fallible callers and log them once, including
    // when the first caller can only return an empty slice.
    fn lazy_metadata<'a, T>(
        &self,
        cache: &'a LazyMetadata<T>,
        table: &str,
        read: impl FnOnce() -> Result<T>,
    ) -> Result<&'a T> {
        cache
            .get_or_init(|| {
                read().map_err(|err| {
                    let message = format!(
                        "Failed to read Binary v3 {table} from {}: {err:#}",
                        self.source_path().display()
                    );
                    eprintln!("{message}");
                    message
                })
            })
            .as_ref()
            .map_err(|err| anyhow::anyhow!("{err}"))
    }

    /// Expand a placed technology via using its dense technology table index.
    pub fn visit_tech_via(
        &self,
        via_index: u32,
        origin: Point32,
        orientation: u8,
        mut visit: impl FnMut(u16, Rect32),
    ) -> Result<()> {
        super::eccdb_instancing::visit_tech_via(
            &self.file,
            via_index,
            origin,
            orientation,
            &mut visit,
        )
    }

    fn table<T: bytemuck::Pod>(&self, table: PodTable) -> PodTableView<'_, T> {
        // The directory and these tables were validated together at open.
        let std::borrow::Cow::Borrowed(bytes) = self
            .file
            .chunk_bytes(Chunk::RenderLayerShapesPod)
            .expect("validated render chunk")
        else {
            unreachable!("reader retains mapped and decompressed chunks")
        };
        PodTableView::new(bytes, table).expect("validated render table")
    }

    fn projected_owners(&self) -> &Owners {
        self.owners.get_or_init(|| {
            project_owners(
                &self.file,
                self.table(self.render.owners),
                self.table(self.render.shapes),
            )
        })
    }

    fn project_shape(&self, layer: u16, index: usize, row: &RenderShapePod) -> ShapeRecord {
        let owner_index = if row.owner_index >= self.render.owners.count {
            u32::MAX
        } else {
            let variant = OwnerVariant::for_shape(row);
            match variant {
                OwnerVariant::Base => row.owner_index,
                _ => self.projected_owners().index(row.owner_index, variant),
            }
        };
        ShapeRecord {
            // Via boxes can share a source shape ID. Assign one stable
            // viewer ID to each render record so each box remains addressable.
            id: FIRST_SHAPE_ID + index as u64,
            layer_id: layer,
            kind: match row.kind() {
                1 => ShapeKind::Line,
                2 => ShapeKind::Point,
                3 => ShapeKind::Polygon,
                _ => ShapeKind::Rect,
            } as u8,
            state: ShapeState::Alive as u8,
            flags: row.flags() as u16,
            owner_index,
            payload_offset: row.payload_or_aux,
            style_class: u32::from(row.category_index()) | (u32::from(row.context_only()) << 5),
            bbox: rect(row.bbox),
            ..Default::default()
        }
    }
}

impl ChipViewBackend for EccdbBackend {
    fn design_metadata(&self) -> &DesignMetadata {
        &self.design
    }
    fn source_path(&self) -> &Path {
        &self.paths[0]
    }
    fn display_paths(&self) -> &[PathBuf] {
        &self.display_paths
    }
    fn die_bounds(&self) -> Option<Rect32> {
        eccdb_metadata::die_bounds(self.die_bbox)
    }
    fn watch_paths(&self) -> &[PathBuf] {
        &self.paths
    }
    fn precomputed_layer_ranges(&self) -> Option<&[LayerRange]> {
        Some(&self.ranges)
    }
    fn dense_shape_id_base(&self) -> Option<ShapeId> {
        Some(FIRST_SHAPE_ID)
    }
    fn precomputed_instance_count(&self) -> Option<usize> {
        Some(self.instance_count)
    }
    fn precomputed_viewport_stats(&self) -> Option<SnapshotStats> {
        Some(SnapshotStats {
            shape_count: self.render.shapes.count as usize,
            bbox: self
                .ranges
                .iter()
                .map(|layer| layer.bbox)
                .reduce(crate::union_rect),
            die_bbox: Some(self.die_bbox),
            ..Default::default()
        })
    }
    fn precomputed_drawing_category_counts(&self) -> Option<[u64; 32]> {
        Some(self.counts)
    }
    fn shape_record_at(&self, index: usize) -> Option<ShapeRecord> {
        if let Some(shapes) = self.shapes.get() {
            return shapes.get(index).copied();
        }
        let row = self
            .table::<RenderShapePod>(self.render.shapes)
            .get(index)?;
        let layer = self.ranges.get(
            self.ranges
                .partition_point(|layer| layer.records.end <= index),
        )?;
        Some(self.project_shape(layer.layer_id, index, row))
    }
    fn shapes(&self) -> &[ShapeRecord] {
        self.shapes.get_or_init(|| {
            let table = self.table::<RenderShapePod>(self.render.shapes);
            self.ranges
                .iter()
                .flat_map(|layer| {
                    layer.records.clone().map(move |index| {
                        self.project_shape(
                            layer.layer_id,
                            index,
                            table.get(index).expect("validated range"),
                        )
                    })
                })
                .collect()
        })
    }
    fn owners(&self) -> &[OwnerRef] {
        &self.projected_owners().records
    }
    fn owner_names(&self) -> OwnerNames<'_> {
        let owners = self.projected_owners();
        OwnerNames::new(&owners.names, &owners.strings)
    }
    fn try_validate_owner_names(&self, owner_types: Option<&[OwnerType]>) -> Result<()> {
        use OwnerType::*;

        let includes = |candidates: &[OwnerType]| {
            owner_types.is_none_or(|types| candidates.iter().any(|kind| types.contains(kind)))
        };
        // Via variants can inherit names from any of these source tables.
        if includes(&[NetWireSegment, SpecialWireSegment, IoPinPortShape, Via]) {
            optional(&self.file, Chunk::DesignNetlistCsrPod, EccdbFile::netlist)?;
        }
        if includes(&[NetWireSegment, SpecialWireSegment, Via]) {
            optional(&self.file, Chunk::DesignCompactRouting, EccdbFile::routing)?;
        }
        if includes(&[InstanceBBox, InstanceHalo, Via]) {
            optional(&self.file, Chunk::DesignInstancesPod, EccdbFile::instances)?;
        }
        if includes(&[Region, Blockage, Fill, Die, Core, TrackGrid, Row, Via]) {
            optional(&self.file, Chunk::DesignFloorplanPod, EccdbFile::floorplan)?;
        }
        Ok(())
    }
    fn shape_geometry(&self) -> ShapeGeometryView<'_> {
        ShapeGeometryView::Provider(self)
    }
    fn instance_master_name(&self, owner: &OwnerRef) -> Option<&str> {
        if !matches!(
            OwnerType::from_raw(owner.owner_type),
            Some(OwnerType::InstanceBBox | OwnerType::InstanceHalo)
        ) {
            return None;
        }
        let instance = self
            .file
            .instances()
            .ok()?
            .records
            .get(owner.path0 as usize)?;
        if instance.id != owner.owner_id {
            return None;
        }
        Some(&self.catalog.masters.get(instance.master_idx as usize)?.name)
    }
    fn expanded_via_source_id(&self, shape: &ShapeRecord) -> Option<u64> {
        let index = usize::try_from(shape.id.checked_sub(FIRST_SHAPE_ID)?).ok()?;
        let row = self
            .table::<RenderShapePod>(self.render.shapes)
            .get(index)?;
        (row.kind() == 4).then_some(row.shape_id)
    }

    fn endpoint_pin_rects(&self, instance: &str, pin: &str) -> Option<Vec<(u16, Rect32)>> {
        self.endpoint_index
            .get_or_init(|| super::eccdb_instancing::EndpointIndex::build(&self.file))
            .pin_rects(&self.file, instance, pin)
    }

    fn endpoint_pins(&self, requests: &[(&str, &str)]) -> Option<Vec<EndpointPinGeometry>> {
        Some(
            self.endpoint_index
                .get_or_init(|| super::eccdb_instancing::EndpointIndex::build(&self.file))
                .resolve(&self.file, requests),
        )
    }

    fn view_tile_records(&self) -> &[GeometryViewTileRecord] {
        &self.overview.tiles
    }
    fn overview_base_tile_size(&self) -> Option<i64> {
        self.overview.base_tile_size
    }

    fn overview_occupancy(&self, tile: &GeometryViewTileRecord) -> Option<(Rect32, [u64; 4])> {
        self.overview.occupancy(tile)
    }
    fn layer_metadata(&self) -> &[LayerMetadata] {
        &self.catalog.layers
    }
    fn site_metadata(&self) -> &[SiteMetadata] {
        &self.catalog.sites
    }
    fn master_metadata(&self) -> &[MasterMetadata] {
        &self.catalog.masters
    }
    fn via_metadata(&self) -> &[ViaMetadata] {
        &self.catalog.vias
    }
    fn grid_metadata(&self) -> &[GridMetadata] {
        &self.catalog.grids
    }
    fn connectivity_metadata(&self) -> &[ConnectivityMetadata] {
        self.try_connectivity_metadata().unwrap_or_default()
    }
    fn try_connectivity_metadata(&self) -> Result<&[ConnectivityMetadata]> {
        self.lazy_metadata(&self.endpoints, "connectivity endpoints", || {
            eccdb_catalog::endpoints(&self.file, &self.catalog.masters)
        })
        .map(Vec::as_slice)
    }
    fn net_metadata(&self) -> &[NetMetadata] {
        self.try_net_metadata().unwrap_or_default()
    }
    fn try_net_metadata(&self) -> Result<&[NetMetadata]> {
        self.lazy_metadata(&self.nets, "nets", || eccdb_catalog::nets(&self.file))
            .map(Vec::as_slice)
    }
    fn bus_metadata(&self) -> &[BusMetadata] {
        self.try_bus_metadata().unwrap_or_default()
    }
    fn try_bus_metadata(&self) -> Result<&[BusMetadata]> {
        self.lazy_metadata(&self.buses, "buses", || eccdb_catalog::buses(&self.file))
            .map(Vec::as_slice)
    }
    fn bus_count(&self) -> usize {
        self.try_bus_count().unwrap_or_default()
    }
    fn try_bus_count(&self) -> Result<usize> {
        optional(&self.file, Chunk::DesignNetlistCsrPod, EccdbFile::netlist)
            .map(|netlist| netlist.map_or(0, |view| view.buses.len()))
    }
    fn group_metadata(&self) -> &[GroupMetadata] {
        self.try_group_metadata().unwrap_or_default()
    }
    fn try_group_metadata(&self) -> Result<&[GroupMetadata]> {
        self.lazy_metadata(&self.groups, "groups", || eccdb_catalog::groups(&self.file))
            .map(Vec::as_slice)
    }
    fn group_count(&self) -> usize {
        self.catalog.group_count
    }
    fn has_embedded_drc(&self) -> bool {
        self.file.entry(Chunk::PackDrcPod).is_some()
    }
    fn drc_sidecar_path(&self) -> Option<&Path> {
        None
    }
    fn drc_source(&self) -> Option<DrcSource<'_>> {
        self.try_drc_source().unwrap_or_default()
    }
    fn try_drc_source(&self) -> Result<Option<DrcSource<'_>>> {
        self.lazy_metadata(&self.drc, "DRC", || eccdb_packs::drc(&self.file))
            .map(|drc| drc.as_deref().map(DrcSource::Violations))
    }
    fn has_clock_tree(&self) -> bool {
        self.file.entry(Chunk::PackClockTreePod).is_some()
    }
    fn clock_tree(&self) -> Result<Option<&ClockTreeSnapshot>> {
        self.clock_tree
            .get_or_init(|| eccdb_packs::clock_tree(&self.file))
            .as_ref()
            .map(Option::as_ref)
            .map_err(|err| anyhow::anyhow!("{err}"))
    }
    fn visit_instance_geometry(&self, bbox: Rect32, visit: &mut dyn FnMut(u16, Rect32, OwnerType)) {
        let _ = self.try_visit_instance_geometry(bbox, &mut |layer, bounds, owner| {
            visit(layer, bounds, owner);
            ControlFlow::Continue(())
        });
    }
    fn try_visit_instance_geometry(
        &self,
        bbox: Rect32,
        visit: &mut dyn FnMut(u16, Rect32, OwnerType) -> ControlFlow<()>,
    ) -> ControlFlow<()> {
        self.instance_index
            .get_or_init(|| InstanceIndex::build(&self.file))
            .visit(&self.file, bbox, visit)
    }
    fn mapped_bytes(&self) -> GeometryMappedBytes {
        let shapes = self
            .file
            .entry(Chunk::RenderLayerShapesPod)
            .map_or(0, |entry| entry.stored_bytes as usize);
        let view = self
            .file
            .entry(Chunk::OverviewTilesPod)
            .map_or(0, |entry| entry.stored_bytes as usize);
        GeometryMappedBytes {
            meta: self
                .file
                .mapped_bytes()
                .len()
                .saturating_sub(shapes)
                .saturating_sub(view),
            shapes,
            view,
            ..Default::default()
        }
    }
}

impl ShapeGeometryProvider for EccdbBackend {
    fn geometry(&self, shape: &ShapeRecord) -> ShapeGeometry {
        if shape.kind == ShapeKind::Point as u8 {
            return ShapeGeometry::Point(PointPayload {
                point: Point32 {
                    x: shape.bbox.lx.midpoint(shape.bbox.hx),
                    y: shape.bbox.ly.midpoint(shape.bbox.hy),
                },
                flags: shape.flags.into(),
                ..Default::default()
            });
        }
        if shape.kind == ShapeKind::Line as u8 {
            let points = self.table::<PointPod>(self.render.points);
            if let Some((first, last)) = points
                .subrange(
                    shape.payload_offset as u32,
                    (shape.payload_offset >> 32) as u32,
                )
                .ok()
                .and_then(|points| Some((points.get(0)?, points.get(1)?)))
            {
                return ShapeGeometry::Line(LinePayload {
                    begin: Point32 {
                        x: first.x,
                        y: first.y,
                    },
                    end: Point32 {
                        x: last.x,
                        y: last.y,
                    },
                    width: if first.x == last.x {
                        shape.bbox.hx.saturating_sub(shape.bbox.lx)
                    } else {
                        shape.bbox.hy.saturating_sub(shape.bbox.ly)
                    },
                    flags: shape.flags.into(),
                });
            }
        }
        if shape.kind == ShapeKind::Polygon as u8 {
            let points = self.table::<PointPod>(self.render.points);
            if let Some(vertices) = points
                .subrange(
                    shape.payload_offset as u32,
                    (shape.payload_offset >> 32) as u32,
                )
                .ok()
                .filter(|vertices| vertices.len() >= 3)
            {
                return ShapeGeometry::Polygon {
                    bbox: shape.bbox,
                    vertices: vertices
                        .iter()
                        .map(|point| Point32 {
                            x: point.x,
                            y: point.y,
                        })
                        .collect(),
                };
            }
        }
        ShapeGeometry::Rect(shape.bbox)
    }
}

impl crate::ChipViewDb {
    pub fn open_eccdb(path: impl AsRef<Path>) -> Result<Self> {
        Self::open_eccdb_with_timings(path).map(|(db, _)| db)
    }

    /// Measure production startup. Layer trees remain cold.
    pub fn open_eccdb_with_timings(path: impl AsRef<Path>) -> Result<(Self, OpenTimings)> {
        let start = Instant::now();
        let backend = EccdbBackend::open(path)?;
        Ok(Self::build(
            Box::new(backend),
            false,
            start,
            start.elapsed(),
        ))
    }

    pub fn open_auto(path: impl AsRef<Path>) -> Result<Self> {
        Self::open(path)
    }

    pub fn open_auto_with_timings(path: impl AsRef<Path>) -> Result<(Self, OpenTimings)> {
        Self::open_internal(path, false)
    }

    pub fn is_eccdb_path(path: &Path) -> bool {
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("edb"))
    }

    pub(crate) fn is_eccdb(path: &Path) -> Result<bool> {
        if Self::is_eccdb_path(path) {
            return Ok(true);
        }
        let mut magic = [0; eccdb_format::MAGIC.len()];
        let mut file =
            std::fs::File::open(path).with_context(|| format!("open {}", path.display()))?;
        match file.read_exact(&mut magic) {
            Ok(()) => Ok(magic == eccdb_format::MAGIC),
            Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
            Err(err) => Err(err.into()),
        }
    }
}

#[cfg(test)]
#[path = "eccdb_tests.rs"]
mod tests;
