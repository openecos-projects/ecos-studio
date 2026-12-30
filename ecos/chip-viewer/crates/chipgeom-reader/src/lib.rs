use std::collections::HashMap;
use std::fs::File;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

use anyhow::{Context, Result};
use chipgeom_format::{
    ClockTreeMetaRecord, GeometryDeltaRecord, GeometryFileKind, GeometryMetaRecord,
    GeometryNameRecord, GeometrySidMapRecord, GeometryViewTileRecord, NameId, OwnerRef,
    ShapeRecord, GEOMETRY_SCHEMA_VERSION, GEOMETRY_SCHEMA_VERSION_V2,
};
use memmap2::{Mmap, MmapOptions};
use thiserror::Error;

// Join heterogeneous reads in declaration order for deterministic errors.
macro_rules! parallel_reads {
    ($($name:ident = $read:expr),+ $(,)?) => {
        std::thread::scope(|scope| -> anyhow::Result<_> {
            $(let $name = scope.spawn(|| $read);)+
            Ok(($($name.join().expect(concat!(stringify!($name), " worker panicked"))?,)+))
        })
    };
}
mod table;
use table::{OptionalRecords, Table};
mod clock_tree;
pub mod display;
mod instancing;
#[cfg(test)]
mod v2_tests;

use clock_tree::ClockTreeRead;
pub use clock_tree::{ClockTreeOwner, ClockTreeSnapshot};
use display::{LazyDisplayTable, MetadataLoad};
use instancing::Instancing;

#[derive(Debug, Error)]
pub enum GeometryReadError {
    #[error("manifest is missing key {0}")]
    MissingManifestKey(&'static str),
    #[error("unsafe {key} snapshot path: {path}")]
    UnsafePath { key: String, path: String },
    #[error("invalid header in {path}: {reason}")]
    InvalidHeader { path: PathBuf, reason: String },
}

#[derive(Clone, Debug, Default)]
pub struct GeometryManifest {
    pub path: PathBuf,
    pub schema_version: u32,
    pub design_name: Option<String>,
    pub design_version: Option<String>,
    pub dbu_per_micron: Option<u32>,
    pub manufacture_grid: Option<i32>,
    pub shape_count: u64,
    pub owner_count: u64,
    pub instance_count: Option<u64>,
    pub via_instance_count: Option<u64>,
    pub wire_count: Option<u64>,
    pub master_geom_count: Option<u64>,
    pub via_geom_count: Option<u64>,
    pub payload_size: u64,
    pub dirty_lod_tile_count: Option<u64>,
    pub dirty_lod_rebuild_candidate_count: Option<u64>,
    pub written_side_file_count: Option<u64>,
    pub reused_side_file_count: Option<u64>,
    pub meta: PathBuf,
    pub shapes: PathBuf,
    pub owners: PathBuf,
    pub payload: PathBuf,
    pub names: PathBuf,
    pub name_index: PathBuf,
    pub sidmap: PathBuf,
    pub delta: Option<PathBuf>,
    pub view: Option<PathBuf>,
    pub masters_geom: Option<PathBuf>,
    pub masters_rects: Option<PathBuf>,
    pub vias_geom: Option<PathBuf>,
    pub vias_rects: Option<PathBuf>,
    pub instances: Option<PathBuf>,
    pub via_instances: Option<PathBuf>,
    pub wires: Option<PathBuf>,
    pub layers: Option<PathBuf>,
    pub sites: Option<PathBuf>,
    pub masters: Option<PathBuf>,
    pub vias: Option<PathBuf>,
    pub grids: Option<PathBuf>,
    pub connectivity: Option<PathBuf>,
    pub nets: Option<PathBuf>,
    pub buses: Option<PathBuf>,
    pub groups: Option<PathBuf>,
    pub drc: Option<PathBuf>,
    pub display: Vec<PathBuf>,
    pub clock_tree_schema_version: Option<u32>,
    pub clock_tree_meta: Option<PathBuf>,
    pub clock_tree_nodes: Option<PathBuf>,
    pub clock_tree_edges: Option<PathBuf>,
    pub clock_tree_timing: Option<PathBuf>,
    pub clock_tree_strings: Option<PathBuf>,
    pub clock_tree_error: Option<String>,
    /// First rejected (key, path), independent of optional extension diagnostics.
    pub clock_tree_unsafe_path: Option<(String, String)>,
}

impl GeometryManifest {
    /// All side files a consumer may read when opening this snapshot.
    pub fn side_files(&self) -> impl Iterator<Item = &Path> {
        [
            Some(&self.meta),
            Some(&self.shapes),
            Some(&self.owners),
            Some(&self.payload),
            Some(&self.names),
            Some(&self.name_index),
            Some(&self.sidmap),
            self.view.as_ref(),
            self.masters_geom.as_ref(),
            self.masters_rects.as_ref(),
            self.vias_geom.as_ref(),
            self.vias_rects.as_ref(),
            self.instances.as_ref(),
            self.via_instances.as_ref(),
            self.wires.as_ref(),
            self.delta.as_ref(),
            self.layers.as_ref(),
            self.sites.as_ref(),
            self.masters.as_ref(),
            self.vias.as_ref(),
            self.grids.as_ref(),
            self.connectivity.as_ref(),
            self.nets.as_ref(),
            self.buses.as_ref(),
            self.groups.as_ref(),
            self.drc.as_ref(),
        ]
        .into_iter()
        .flatten()
        .map(PathBuf::as_path)
        .chain(self.display.iter().map(PathBuf::as_path))
        .chain(self.clock_tree_side_files())
    }

    /// Files read by the clock-tree extension without accessing physical geometry.
    pub fn clock_tree_side_files(&self) -> impl Iterator<Item = &Path> {
        [
            self.clock_tree_meta.as_ref(),
            self.clock_tree_nodes.as_ref(),
            self.clock_tree_edges.as_ref(),
            self.clock_tree_timing.as_ref(),
            self.clock_tree_strings.as_ref(),
        ]
        .into_iter()
        .flatten()
        .map(PathBuf::as_path)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LayerMetadata {
    pub layer_id: u16,
    pub order: u32,
    pub name: String,
    pub layer_type: String,
    pub direction: String,
    pub width: i32,
    pub pitch_x: i32,
    pub pitch_y: i32,
    pub min_spacing: i32,
    pub min_area: i32,
    pub min_step: i32,
    pub cut_spacing: i32,
    pub enclosure_below: String,
    pub enclosure_above: String,
    pub lef58_rule_count: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SiteMetadata {
    pub name: String,
    pub site_class: String,
    pub symmetry: String,
    pub orient: String,
    pub width: i32,
    pub height: i32,
    pub is_overlap: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MasterMetadata {
    pub name: String,
    pub master_type: String,
    pub site: String,
    pub symmetry: String,
    pub origin_x: i64,
    pub origin_y: i64,
    pub width: u32,
    pub height: u32,
    pub term_count: u32,
    pub obs_count: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ViaMetadata {
    pub name: String,
    pub master_name: String,
    pub via_type: String,
    pub rule_name: String,
    pub bottom_layer: String,
    pub cut_layer: String,
    pub top_layer: String,
    pub cut_width: i32,
    pub cut_height: i32,
    pub cut_spacing_x: i32,
    pub cut_spacing_y: i32,
    pub enclosure_bottom_x: i32,
    pub enclosure_bottom_y: i32,
    pub enclosure_top_x: i32,
    pub enclosure_top_y: i32,
    pub rows: i32,
    pub cols: i32,
    pub is_default: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GridMetadata {
    pub grid_type: String,
    pub index: u32,
    pub direction: String,
    pub start: i64,
    pub step: i64,
    pub count: u32,
    pub width: i32,
    pub layer_names: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
pub struct ConnectivityMetadata {
    pub net_name: String,
    pub net_kind: String,
    pub endpoint_type: String,
    pub instance_name: String,
    pub pin_name: String,
    pub master_name: String,
    #[serde(default)]
    pub pin_direction: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
pub struct NetMetadata {
    pub name: String,
    pub kind: String,
}

impl NetMetadata {
    pub fn is_pdn(&self) -> bool {
        self.kind.eq_ignore_ascii_case("power") || self.kind.eq_ignore_ascii_case("ground")
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
pub struct BusMetadata {
    pub name: String,
    pub bus_type: String,
    pub left: u32,
    pub right: u32,
    pub net_count: u32,
    pub pin_count: u32,
    pub net_names: Vec<String>,
    pub pin_names: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
pub struct GroupMetadata {
    pub name: String,
    pub region_name: String,
    pub instance_count: u32,
    pub instance_names: Vec<String>,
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
    pub masters_geom: usize,
    pub masters_rects: usize,
    pub vias_geom: usize,
    pub vias_rects: usize,
    pub instances: usize,
    pub via_instances: usize,
    pub wires: usize,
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
            + self.masters_geom
            + self.masters_rects
            + self.vias_geom
            + self.vias_rects
            + self.instances
            + self.via_instances
            + self.wires
    }
}

pub struct GeometrySnapshot {
    manifest: GeometryManifest,
    meta: Table<GeometryMetaRecord>,
    shapes: Table<ShapeRecord>,
    owners: Table<OwnerRef>,
    payload: Table<u8>,
    names: Table<u8>,
    name_index: Table<GeometryNameRecord>,
    sidmap: Table<GeometrySidMapRecord>,
    delta: OptionalRecords<GeometryDeltaRecord>,
    view: OptionalRecords<GeometryViewTileRecord>,
    instancing: Instancing,
    layer_metadata: Vec<LayerMetadata>,
    site_metadata: Vec<SiteMetadata>,
    master_metadata: Vec<MasterMetadata>,
    via_metadata: Vec<ViaMetadata>,
    grid_metadata: Vec<GridMetadata>,
    connectivity_metadata: LazyDisplayTable<ConnectivityMetadata>,
    net_metadata: Vec<NetMetadata>,
    bus_metadata: LazyDisplayTable<BusMetadata>,
    group_metadata: LazyDisplayTable<GroupMetadata>,
    clock_tree: OnceLock<ClockTreeRead>,
}

impl GeometrySnapshot {
    pub fn open(manifest_path: impl AsRef<Path>) -> Result<Self> {
        let snapshot = Self::open_allow_empty_view(manifest_path)?;
        if snapshot.schema_version() == GEOMETRY_SCHEMA_VERSION
            && snapshot.view_tile_records().is_empty()
            && !snapshot.shapes().is_empty()
        {
            anyhow::bail!(
                "geometry.view.bin must contain view tile records for non-empty snapshots"
            );
        }
        Ok(snapshot)
    }

    /// Open a checked snapshot for consumers with a shape-based overview fallback.
    /// Only v1 requires a view file with a valid header.
    pub fn open_allow_empty_view(manifest_path: impl AsRef<Path>) -> Result<Self> {
        Self::open_snapshot(manifest_path.as_ref(), MetadataLoad::Eager)
    }

    /// Initial interactive open only. Allows empty views and defers binary
    /// connectivity, bus and group records, but not net classification.
    pub fn open_for_viewer(manifest_path: impl AsRef<Path>) -> Result<Self> {
        Self::open_snapshot(manifest_path.as_ref(), MetadataLoad::Viewer)
    }

    fn open_snapshot(manifest_path: &Path, load: MetadataLoad) -> Result<Self> {
        let manifest = read_manifest(manifest_path)?;
        let version = manifest.schema_version;
        let (meta, shapes, owners, payload, names, name_index, sidmap, delta, view, instancing) = parallel_reads!(
            meta = Table::open(&manifest.meta, GeometryFileKind::Meta, version),
            shapes = Table::open(&manifest.shapes, GeometryFileKind::Shapes, version),
            owners = Table::open(&manifest.owners, GeometryFileKind::Owners, version),
            payload = Table::open(&manifest.payload, GeometryFileKind::Payload, version),
            names = Table::open(&manifest.names, GeometryFileKind::Names, version),
            name_index = Table::open(&manifest.name_index, GeometryFileKind::NameIndex, version),
            sidmap = Table::open(&manifest.sidmap, GeometryFileKind::SidMap, version),
            delta =
                OptionalRecords::open(manifest.delta.as_deref(), GeometryFileKind::Delta, version),
            view = OptionalRecords::open(manifest.view.as_deref(), GeometryFileKind::View, version),
            instancing = Instancing::open(&manifest),
        )?;
        // Sidecar files are independent, so parse them concurrently. Results
        // are checked in the same fixed order the sequential code used, so a
        // failing file produces the same error as before.
        let (
            layer_metadata,
            site_metadata,
            master_metadata,
            via_metadata,
            grid_metadata,
            connectivity_metadata,
            net_metadata,
            bus_metadata,
            group_metadata,
        ) = parallel_reads!(
            layers = read_layer_metadata(manifest.layers.as_deref()),
            sites = read_site_metadata(manifest.sites.as_deref()),
            masters = read_master_metadata(manifest.masters.as_deref()),
            vias = read_via_metadata(manifest.vias.as_deref()),
            grids = read_grid_metadata(manifest.grids.as_deref()),
            connectivity = LazyDisplayTable::open(
                manifest.connectivity.as_deref(),
                "connectivity",
                load,
                read_connectivity_text
            ),
            nets = read_net_metadata(manifest.nets.as_deref()),
            buses = LazyDisplayTable::open(manifest.buses.as_deref(), "bus", load, read_bus_text),
            groups =
                LazyDisplayTable::open(manifest.groups.as_deref(), "group", load, read_group_text),
        )?;

        let snapshot = Self {
            manifest,
            meta,
            shapes,
            owners,
            payload,
            names,
            name_index,
            sidmap,
            delta,
            view,
            instancing,
            layer_metadata,
            site_metadata,
            master_metadata,
            via_metadata,
            grid_metadata,
            connectivity_metadata,
            net_metadata,
            bus_metadata,
            group_metadata,
            clock_tree: OnceLock::new(),
        };
        snapshot.validate_manifest_counts()?;
        Ok(snapshot)
    }

    pub fn manifest(&self) -> &GeometryManifest {
        &self.manifest
    }

    pub fn schema_version(&self) -> u32 {
        self.manifest.schema_version
    }

    pub fn is_v2(&self) -> bool {
        self.schema_version() == GEOMETRY_SCHEMA_VERSION_V2
    }

    pub fn is_instanced(&self) -> bool {
        self.is_v2()
    }

    pub fn shapes(&self) -> &[ShapeRecord] {
        self.shapes.records()
    }

    pub fn meta_records(&self) -> &[GeometryMetaRecord] {
        self.meta.records()
    }

    pub fn owners(&self) -> &[OwnerRef] {
        self.owners.records()
    }

    pub fn payload_bytes(&self) -> &[u8] {
        self.payload.records()
    }

    pub fn name_bytes(&self) -> &[u8] {
        self.names.records()
    }

    pub fn name_records(&self) -> &[GeometryNameRecord] {
        self.name_index.records()
    }

    pub fn sidmap_records(&self) -> &[GeometrySidMapRecord] {
        self.sidmap.records()
    }

    pub fn view_tile_records(&self) -> &[GeometryViewTileRecord] {
        self.view.records()
    }

    /// Persisted overview tiles. V2 synthesizes its overview in the database instead.
    pub fn view_tiles(&self) -> &[GeometryViewTileRecord] {
        self.view_tile_records()
    }

    pub fn delta_records(&self) -> &[GeometryDeltaRecord] {
        self.delta.records()
    }

    pub fn layer_metadata(&self) -> &[LayerMetadata] {
        &self.layer_metadata
    }

    pub fn site_metadata(&self) -> &[SiteMetadata] {
        &self.site_metadata
    }

    pub fn master_metadata(&self) -> &[MasterMetadata] {
        &self.master_metadata
    }

    pub fn via_metadata(&self) -> &[ViaMetadata] {
        &self.via_metadata
    }

    pub fn grid_metadata(&self) -> &[GridMetadata] {
        &self.grid_metadata
    }

    /// Declared endpoint count, without decoding deferred records.
    pub fn connectivity_count(&self) -> usize {
        self.connectivity_metadata.count()
    }

    pub fn net_count(&self) -> usize {
        self.net_metadata.len()
    }

    pub fn bus_count(&self) -> usize {
        self.bus_metadata.count()
    }

    pub fn group_count(&self) -> usize {
        self.group_metadata.count()
    }

    /// An already observed sidecar failure, without forcing or waiting for decoding.
    pub fn deferred_metadata_error(&self) -> Option<&str> {
        self.connectivity_metadata
            .error()
            .or_else(|| self.bus_metadata.error())
            .or_else(|| self.group_metadata.error())
    }

    pub fn connectivity_metadata(&self) -> &[ConnectivityMetadata] {
        self.connectivity_metadata.records()
    }

    pub fn net_metadata(&self) -> &[NetMetadata] {
        &self.net_metadata
    }

    pub fn bus_metadata(&self) -> &[BusMetadata] {
        self.bus_metadata.records()
    }

    pub fn group_metadata(&self) -> &[GroupMetadata] {
        self.group_metadata.records()
    }

    /// Whether the manifest declares the optional clock-tree extension.
    pub fn has_clock_tree_manifest(&self) -> bool {
        self.manifest.clock_tree_meta.is_some()
    }

    /// Load and validate the clock-tree extension on first use.
    ///
    /// A damaged or unsupported extension is reported separately from the
    /// physical snapshot so callers can keep the layout usable.
    pub fn clock_tree(&self) -> Result<Option<&ClockTreeSnapshot>> {
        match self
            .clock_tree
            .get_or_init(|| clock_tree::load(&self.manifest))
        {
            ClockTreeRead::Absent => Ok(None),
            ClockTreeRead::Available(snapshot) => Ok(Some(snapshot)),
            ClockTreeRead::Invalid(message) => anyhow::bail!("{message}"),
        }
    }

    pub fn mapped_bytes(&self) -> GeometryMappedBytes {
        GeometryMappedBytes {
            meta: self.meta.mapped_len(),
            shapes: self.shapes.mapped_len(),
            owners: self.owners.mapped_len(),
            payload: self.payload.mapped_len(),
            names: self.names.mapped_len(),
            name_index: self.name_index.mapped_len(),
            sidmap: self.sidmap.mapped_len(),
            delta: self.delta.mapped_len(),
            view: self.view.mapped_len(),
            ..self.instancing.mapped_bytes()
        }
    }

    /// Aligned heap storage retained instead of compressed mappings.
    pub fn decoded_heap_bytes(&self) -> usize {
        self.meta.decoded_len()
            + self.shapes.decoded_len()
            + self.owners.decoded_len()
            + self.payload.decoded_len()
            + self.names.decoded_len()
            + self.name_index.decoded_len()
            + self.sidmap.decoded_len()
            + self.delta.decoded_len()
            + self.view.decoded_len()
            + self.instancing.decoded_heap_bytes()
    }

    /// Sizes of mapped geometry files, including their headers.
    pub fn file_sizes(&self) -> GeometryMappedBytes {
        self.mapped_bytes()
    }

    pub fn owner_name(&self, record: &GeometryNameRecord) -> Option<&str> {
        let begin = record.name_offset as usize;
        let end = begin.checked_add(record.name_size as usize)?;
        std::str::from_utf8(self.name_bytes().get(begin..end)?).ok()
    }

    /// Resolve a one-based name index, with zero denoting an absent name.
    pub fn name_by_id(&self, name_id: NameId) -> Option<&str> {
        if name_id == 0 {
            return None;
        }
        self.name_records()
            .get(name_id.saturating_sub(1) as usize)
            .and_then(|record| self.owner_name(record))
    }

    fn validate_manifest_counts(&self) -> Result<()> {
        if self.manifest.shape_count != self.shapes().len() as u64 {
            anyhow::bail!("manifest shape_count does not match geometry.shapes.bin");
        }
        if self.manifest.owner_count != self.owners().len() as u64 {
            anyhow::bail!("manifest owner_count does not match geometry.owners.bin");
        }
        if self.manifest.payload_size != self.payload_bytes().len() as u64 {
            anyhow::bail!("manifest payload_size does not match geometry.payload.bin");
        }
        let [meta] = self.meta_records() else {
            anyhow::bail!("geometry.meta.bin must contain exactly one record");
        };
        if meta.shape_count != self.shapes().len() as u64
            || meta.owner_count != self.owners().len() as u64
            || meta.payload_size != self.payload_bytes().len() as u64
            || meta.name_record_count != self.name_records().len() as u64
            || meta.name_payload_size != self.name_bytes().len() as u64
        {
            anyhow::bail!("geometry.meta.bin counts do not match snapshot files");
        }
        if self.is_instanced() {
            self.instancing
                .validate(&self.manifest, meta.next_shape_id)?;
        }
        if self.sidmap_records().len() != self.shapes().len() {
            anyhow::bail!("geometry.sidmap.bin count does not match geometry.shapes.bin");
        }
        Ok(())
    }
}

/// Read and validate the optional clock-tree extension without opening the shape buffers.
pub fn read_clock_tree(manifest: &GeometryManifest) -> Result<Option<ClockTreeSnapshot>> {
    match clock_tree::load(manifest) {
        ClockTreeRead::Absent => Ok(None),
        ClockTreeRead::Available(snapshot) => Ok(Some(*snapshot)),
        ClockTreeRead::Invalid(message) => anyhow::bail!("{message}"),
    }
}

/// Read optional clock-tree metadata without decoding the four sibling tables.
///
/// Returns `None` when the extension is absent. Invalid manifests, metadata or
/// sibling headers produce an error. Use [`read_clock_tree`] to also validate
/// sibling payloads and references between records.
pub fn read_clock_tree_summary(manifest: &GeometryManifest) -> Result<Option<ClockTreeMetaRecord>> {
    clock_tree::read_summary(manifest)
}

/// Read the first live die rectangle using only the shape and owner tables.
pub fn read_die_bounds(manifest: &GeometryManifest) -> Result<Option<chipgeom_format::Rect32>> {
    use chipgeom_format::{OwnerRef, OwnerType, ShapeRecord, ShapeState};

    let shapes = Table::<ShapeRecord>::open(
        &manifest.shapes,
        GeometryFileKind::Shapes,
        manifest.schema_version,
    )?;
    let owners = Table::<OwnerRef>::open(
        &manifest.owners,
        GeometryFileKind::Owners,
        manifest.schema_version,
    )?;
    let owners = owners.records();
    Ok(shapes
        .records()
        .iter()
        .find(|shape| {
            shape.state == ShapeState::Alive as u8
                && owners
                    .get(shape.owner_index as usize)
                    .is_some_and(|owner| owner.owner_type == OwnerType::Die as u8)
        })
        .map(|shape| shape.bbox))
}

fn manifest_values(path: &Path) -> Result<HashMap<String, String>> {
    use std::io::Read;

    const MAX_MANIFEST_BYTES: u64 = 64 * 1024 * 1024;
    let metadata = path.metadata()?;
    anyhow::ensure!(
        metadata.is_file() && metadata.len() <= MAX_MANIFEST_BYTES,
        "Geometry manifest must be a regular file of at most 64 MiB"
    );
    let mut content = String::new();
    std::fs::File::open(path)?
        .take(MAX_MANIFEST_BYTES + 1)
        .read_to_string(&mut content)
        .with_context(|| format!("failed to read {}", path.display()))?;
    anyhow::ensure!(
        content.len() as u64 <= MAX_MANIFEST_BYTES,
        "Geometry manifest exceeds 64 MiB"
    );
    let mut values = HashMap::new();
    for line in content.lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        anyhow::ensure!(
            values
                .insert(key.trim().to_string(), value.trim().to_string())
                .is_none(),
            "duplicate geometry manifest key: {}",
            key.trim()
        );
    }

    Ok(values)
}

fn path_resolver(path: &Path) -> Result<impl Fn(&str, &str) -> Result<PathBuf> + '_> {
    let base = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let canonical_base = base.canonicalize()?;
    Ok(move |key: &str, value: &str| {
        let unsafe_path = || GeometryReadError::UnsafePath {
            key: key.to_owned(),
            path: value.to_owned(),
        };
        let relative = Path::new(value);
        if relative.as_os_str().is_empty()
            || !relative
                .components()
                .all(|component| matches!(component, Component::Normal(_)))
        {
            return Err(unsafe_path().into());
        }
        let candidate = base.join(relative);
        // Check existing ancestors too: a missing file can be below an escaping symlink.
        for ancestor in candidate.ancestors().take_while(|p| *p != base) {
            match ancestor.canonicalize() {
                Ok(resolved) if !resolved.starts_with(&canonical_base) => {
                    return Err(unsafe_path().into())
                }
                Ok(_) => break,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(e.into()),
            }
        }
        Ok(candidate)
    })
}

const CLOCK_PATH_KEYS: [&str; 5] = [
    "clock_tree_meta",
    "clock_tree_nodes",
    "clock_tree_edges",
    "clock_tree_timing",
    "clock_tree_strings",
];

/// Validate declared sidecar paths without requiring a schema or opening any tables.
/// Unlike `read_manifest`, this also rejects unsafe optional clock-tree sidecars.
pub fn validate_manifest_paths_only(path: &Path) -> Result<()> {
    let values = manifest_values(path)?;
    let safe_path = path_resolver(path)?;
    for (key, value) in &values {
        if matches!(
            key.as_str(),
            "meta"
                | "shapes"
                | "owners"
                | "payload"
                | "names"
                | "name_index"
                | "sidmap"
                | "delta"
                | "view"
                | "masters_geom"
                | "masters_rects"
                | "vias_geom"
                | "vias_rects"
                | "instances"
                | "via_instances"
                | "wires"
                | "layers"
                | "sites"
                | "masters"
                | "vias"
                | "grids"
                | "connectivity"
                | "nets"
                | "buses"
                | "groups"
                | "drc"
        ) || key.starts_with("display.")
            || (CLOCK_PATH_KEYS.contains(&key.as_str()) && !value.is_empty())
        {
            safe_path(key, value)?;
        }
    }
    Ok(())
}

/// Read only geometry metadata, without opening shape buffers.
pub fn read_manifest(path: &Path) -> Result<GeometryManifest> {
    let values = manifest_values(path)?;
    let safe_path = path_resolver(path)?;
    let drc = values
        .get("drc")
        .map(|value| safe_path("drc", value))
        .transpose()?;
    let mut display_keys: Vec<_> = values
        .keys()
        .filter(|key| key.starts_with("display."))
        .collect();
    display_keys.sort();
    let display = display_keys
        .into_iter()
        .map(|key| safe_path(key, &values[key]))
        .collect::<Result<Vec<_>>>()?;
    let required = |key: &'static str| -> Result<&str> {
        values
            .get(key)
            .map(String::as_str)
            .ok_or_else(|| GeometryReadError::MissingManifestKey(key).into())
    };
    let schema_version = required("schema_version")?
        .parse::<u32>()
        .context("invalid schema_version")?;
    let view = match schema_version {
        GEOMETRY_SCHEMA_VERSION => Some(safe_path("view", required("view")?)?),
        GEOMETRY_SCHEMA_VERSION_V2 => {
            anyhow::ensure!(
                !values.contains_key("view"),
                "v{schema_version} geometry manifest must not declare view"
            );
            None
        }
        _ => anyhow::bail!("unsupported geometry schema_version: {schema_version}"),
    };
    let instanced = schema_version == GEOMETRY_SCHEMA_VERSION_V2;
    let instanced_path = |key| {
        instanced
            .then(|| safe_path(key, required(key)?))
            .transpose()
    };
    let grids = if instanced {
        Some(required("grids")?)
    } else {
        values.get("grids").map(String::as_str)
    };
    let parse_u64 = |key: &'static str| -> Result<u64> {
        required(key)?
            .parse()
            .with_context(|| format!("invalid {key}"))
    };
    let instanced_count = |key| instanced.then(|| parse_u64(key)).transpose();
    let optional_string = |key: &'static str| -> Option<String> {
        values
            .get(key)
            .map(|value| value.trim())
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned)
    };
    let optional_u32 = |key: &'static str| -> Result<Option<u32>> {
        values
            .get(key)
            .map(|value| value.parse().with_context(|| format!("invalid {key}")))
            .transpose()
    };
    let optional_i32 = |key: &'static str| -> Result<Option<i32>> {
        values
            .get(key)
            .map(|value| value.parse().with_context(|| format!("invalid {key}")))
            .transpose()
    };
    let optional_u64 = |key: &'static str| -> Result<Option<u64>> {
        values
            .get(key)
            .map(|value| value.parse().with_context(|| format!("invalid {key}")))
            .transpose()
    };

    let mut clock_tree_error = None;
    let mut clock_tree_unsafe_path = None;
    let clock_keys = CLOCK_PATH_KEYS;
    let present_clock_keys = clock_keys
        .iter()
        .filter(|key| values.get(**key).is_some_and(|value| !value.is_empty()))
        .count();
    let mut optional_clock_path = |key: &str| -> Option<PathBuf> {
        let value = values.get(key)?;
        if value.is_empty() {
            return None;
        }
        match safe_path(key, value) {
            Ok(path) => Some(path),
            Err(error) => {
                if let Some(GeometryReadError::UnsafePath { key, path }) = error.downcast_ref() {
                    clock_tree_unsafe_path.get_or_insert_with(|| (key.clone(), path.clone()));
                }
                clock_tree_error = Some(error.to_string());
                None
            }
        }
    };
    let clock_tree_meta = optional_clock_path("clock_tree_meta");
    let clock_tree_nodes = optional_clock_path("clock_tree_nodes");
    let clock_tree_edges = optional_clock_path("clock_tree_edges");
    let clock_tree_timing = optional_clock_path("clock_tree_timing");
    let clock_tree_strings = optional_clock_path("clock_tree_strings");
    let clock_tree_schema_version = match values.get("clock_tree_schema_version") {
        Some(value) => match value.parse::<u32>() {
            Ok(version) => Some(version),
            Err(error) => {
                clock_tree_error = Some(format!("invalid clock_tree_schema_version: {error}"));
                None
            }
        },
        None => None,
    };
    if clock_tree_error.is_none()
        && ((present_clock_keys > 0 && present_clock_keys < clock_keys.len())
            || (clock_tree_schema_version.is_some() && present_clock_keys < clock_keys.len()))
    {
        clock_tree_error = Some("clock-tree manifest extension is incomplete".to_string());
    }

    Ok(GeometryManifest {
        path: path.to_path_buf(),
        schema_version,
        design_name: optional_string("design_name"),
        display,
        design_version: optional_string("design_version"),
        dbu_per_micron: optional_u32("dbu_per_micron")?,
        manufacture_grid: optional_i32("manufacture_grid")?,
        shape_count: parse_u64("shape_count")?,
        owner_count: parse_u64("owner_count")?,
        instance_count: instanced_count("instance_count")?,
        via_instance_count: instanced_count("via_instance_count")?,
        master_geom_count: instanced_count("master_geom_count")?,
        via_geom_count: instanced_count("via_geom_count")?,
        wire_count: instanced_count("wire_count")?,
        payload_size: parse_u64("payload_size")?,
        dirty_lod_tile_count: optional_u64("dirty_lod_tile_count")?,
        dirty_lod_rebuild_candidate_count: optional_u64("dirty_lod_rebuild_candidate_count")?,
        written_side_file_count: optional_u64("written_side_file_count")?,
        reused_side_file_count: optional_u64("reused_side_file_count")?,
        meta: safe_path("meta", required("meta")?)?,
        shapes: safe_path("shapes", required("shapes")?)?,
        owners: safe_path("owners", required("owners")?)?,
        payload: safe_path("payload", required("payload")?)?,
        names: safe_path("names", required("names")?)?,
        name_index: safe_path("name_index", required("name_index")?)?,
        sidmap: safe_path("sidmap", required("sidmap")?)?,
        delta: values
            .get("delta")
            .map(|value| safe_path("delta", value))
            .transpose()?,
        view,
        masters_geom: instanced_path("masters_geom")?,
        masters_rects: instanced_path("masters_rects")?,
        vias_geom: instanced_path("vias_geom")?,
        vias_rects: instanced_path("vias_rects")?,
        instances: instanced_path("instances")?,
        via_instances: instanced_path("via_instances")?,
        wires: instanced_path("wires")?,
        layers: values
            .get("layers")
            .map(|value| safe_path("layers", value))
            .transpose()?,
        sites: values
            .get("sites")
            .map(|value| safe_path("sites", value))
            .transpose()?,
        masters: values
            .get("masters")
            .map(|value| safe_path("masters", value))
            .transpose()?,
        vias: values
            .get("vias")
            .map(|value| safe_path("vias", value))
            .transpose()?,
        grids: grids.map(|value| safe_path("grids", value)).transpose()?,
        connectivity: values
            .get("connectivity")
            .map(|value| safe_path("connectivity", value))
            .transpose()?,
        nets: values
            .get("nets")
            .map(|value| safe_path("nets", value))
            .transpose()?,
        buses: values
            .get("buses")
            .map(|value| safe_path("buses", value))
            .transpose()?,
        groups: values
            .get("groups")
            .map(|value| safe_path("groups", value))
            .transpose()?,
        drc,
        clock_tree_schema_version,
        clock_tree_meta,
        clock_tree_nodes,
        clock_tree_edges,
        clock_tree_timing,
        clock_tree_strings,
        clock_tree_error,
        clock_tree_unsafe_path,
    })
}

/// Number of sidecar parse workers. Capped so machines with very high core
/// counts do not spawn more threads than files or line chunks.
fn sidecar_worker_count() -> usize {
    static WORKERS: OnceLock<usize> = OnceLock::new();
    *WORKERS.get_or_init(|| {
        std::thread::available_parallelism()
            .map(|threads| threads.get())
            .unwrap_or(1)
            .min(32)
    })
}

/// Line count below which chunked parsing stays on the calling thread.
const PARSE_LINES_MIN_PARALLEL: usize = 4096;

/// Parses sidecar text lines with `parse_line`, chunking the line range
/// across workers for large files. `parse_line` receives the global line
/// index and returns `Ok(None)` for lines that produce no record. Chunk
/// results are joined in order, so the first error returned is the one for
/// the earliest line, exactly as a sequential scan would produce.
fn parse_sidecar_lines<T: Send>(
    content: &str,
    parse_line: &(dyn Fn(&str, usize) -> Result<Option<T>> + Sync),
) -> Result<Vec<T>> {
    let lines: Vec<&str> = content.lines().collect();
    let workers = sidecar_worker_count();
    if workers <= 1 || lines.len() < PARSE_LINES_MIN_PARALLEL {
        let mut records = Vec::with_capacity(lines.len());
        for (line_index, line) in lines.iter().enumerate() {
            if let Some(record) = parse_line(line, line_index)? {
                records.push(record);
            }
        }
        return Ok(records);
    }
    let chunk_len = lines.len().div_ceil(workers);
    std::thread::scope(|scope| {
        let handles = lines
            .chunks(chunk_len)
            .enumerate()
            .map(|(chunk_index, chunk)| {
                let line_offset = chunk_index * chunk_len;
                scope.spawn(move || -> Result<Vec<T>> {
                    let mut records = Vec::with_capacity(chunk.len());
                    for (offset, line) in chunk.iter().enumerate() {
                        if let Some(record) = parse_line(line, line_offset + offset)? {
                            records.push(record);
                        }
                    }
                    Ok(records)
                })
            })
            .collect::<Vec<_>>();
        let mut records = Vec::with_capacity(lines.len());
        for handle in handles {
            records.extend(handle.join().expect("sidecar parse worker panicked")?);
        }
        Ok(records)
    })
}

/// Read a layer sidecar without loading a geometry snapshot.
pub fn read_layer_metadata(path: Option<&Path>) -> Result<Vec<LayerMetadata>> {
    let Some(path) = path else {
        return Ok(Vec::new());
    };

    let content = std::fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    let mut layers = Vec::new();
    for (line_index, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"layer_id") {
            continue;
        }
        if fields.len() < 8 {
            anyhow::bail!(
                "invalid layer metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }

        let layer_id: u16 = fields[0]
            .parse()
            .with_context(|| format!("invalid layer_id on line {}", line_index + 1))?;
        let order: u32 = fields[1]
            .parse()
            .with_context(|| format!("invalid order on line {}", line_index + 1))?;
        let width: i32 = fields[4]
            .parse()
            .with_context(|| format!("invalid width on line {}", line_index + 1))?;
        let pitch_x: i32 = fields[5]
            .parse()
            .with_context(|| format!("invalid pitch_x on line {}", line_index + 1))?;
        let pitch_y: i32 = fields[6]
            .parse()
            .with_context(|| format!("invalid pitch_y on line {}", line_index + 1))?;
        let min_spacing = optional_layer_i32(fields.get(8), "min_spacing", line_index)?;
        let min_area = optional_layer_i32(fields.get(9), "min_area", line_index)?;
        let min_step = optional_layer_i32(fields.get(10), "min_step", line_index)?;
        let cut_spacing = optional_layer_i32(fields.get(11), "cut_spacing", line_index)?;
        let enclosure_below = optional_layer_string(fields.get(12));
        let enclosure_above = optional_layer_string(fields.get(13));
        let lef58_rule_count = optional_layer_u32(fields.get(14), "lef58_rule_count", line_index)?;
        let name = non_empty_layer_field(fields[7], &format!("L{layer_id}"));
        layers.push(LayerMetadata {
            layer_id,
            order,
            name,
            layer_type: non_empty_layer_field(fields[2], "unknown"),
            direction: non_empty_layer_field(fields[3], "unknown"),
            width,
            pitch_x,
            pitch_y,
            min_spacing,
            min_area,
            min_step,
            cut_spacing,
            enclosure_below,
            enclosure_above,
            lef58_rule_count,
        });
    }
    Ok(layers)
}

fn optional_layer_i32(value: Option<&&str>, field: &str, line_index: usize) -> Result<i32> {
    value
        .map(|value| {
            value
                .parse()
                .with_context(|| format!("invalid {field} on line {}", line_index + 1))
        })
        .unwrap_or(Ok(0))
}

fn optional_layer_u32(value: Option<&&str>, field: &str, line_index: usize) -> Result<u32> {
    value
        .map(|value| {
            value
                .parse()
                .with_context(|| format!("invalid {field} on line {}", line_index + 1))
        })
        .unwrap_or(Ok(0))
}

fn optional_layer_string(value: Option<&&str>) -> String {
    value.map_or_else(String::new, |value| value.trim().to_string())
}

fn non_empty_layer_field(value: &str, fallback: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn read_site_metadata(path: Option<&Path>) -> Result<Vec<SiteMetadata>> {
    let Some(path) = path else {
        return Ok(Vec::new());
    };

    let content = std::fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    let mut sites = Vec::new();
    for (line_index, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"name") {
            continue;
        }
        if fields.len() < 7 {
            anyhow::bail!(
                "invalid site metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }
        sites.push(SiteMetadata {
            name: metadata_string(fields[0]),
            site_class: metadata_string_with_fallback(fields[1], "unknown"),
            symmetry: metadata_string(fields[2]),
            orient: metadata_string(fields[3]),
            width: parse_metadata_i32(fields[4], "width", line_index)?,
            height: parse_metadata_i32(fields[5], "height", line_index)?,
            is_overlap: parse_metadata_bool(fields[6], "is_overlap", line_index)?,
        });
    }
    Ok(sites)
}

fn read_master_metadata(path: Option<&Path>) -> Result<Vec<MasterMetadata>> {
    let Some(path) = path else {
        return Ok(Vec::new());
    };

    let content = std::fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    let mut masters = Vec::new();
    for (line_index, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"name") {
            continue;
        }
        if fields.len() < 10 {
            anyhow::bail!(
                "invalid master metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }
        masters.push(MasterMetadata {
            name: metadata_string(fields[0]),
            master_type: metadata_string_with_fallback(fields[1], "unknown"),
            site: metadata_string(fields[2]),
            symmetry: metadata_string(fields[3]),
            origin_x: parse_metadata_i64(fields[4], "origin_x", line_index)?,
            origin_y: parse_metadata_i64(fields[5], "origin_y", line_index)?,
            width: parse_metadata_u32(fields[6], "width", line_index)?,
            height: parse_metadata_u32(fields[7], "height", line_index)?,
            term_count: parse_metadata_u32(fields[8], "term_count", line_index)?,
            obs_count: parse_metadata_u32(fields[9], "obs_count", line_index)?,
        });
    }
    Ok(masters)
}

fn read_via_metadata(path: Option<&Path>) -> Result<Vec<ViaMetadata>> {
    let Some(path) = path else {
        return Ok(Vec::new());
    };

    let content = std::fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    let mut vias = Vec::new();
    for (line_index, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"name") {
            continue;
        }
        if fields.len() < 18 {
            anyhow::bail!(
                "invalid via metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }
        vias.push(ViaMetadata {
            name: metadata_string(fields[0]),
            master_name: metadata_string(fields[1]),
            via_type: metadata_string_with_fallback(fields[2], "unknown"),
            rule_name: metadata_string(fields[3]),
            bottom_layer: metadata_string(fields[4]),
            cut_layer: metadata_string(fields[5]),
            top_layer: metadata_string(fields[6]),
            cut_width: parse_metadata_i32(fields[7], "cut_width", line_index)?,
            cut_height: parse_metadata_i32(fields[8], "cut_height", line_index)?,
            cut_spacing_x: parse_metadata_i32(fields[9], "cut_spacing_x", line_index)?,
            cut_spacing_y: parse_metadata_i32(fields[10], "cut_spacing_y", line_index)?,
            enclosure_bottom_x: parse_metadata_i32(fields[11], "enclosure_bottom_x", line_index)?,
            enclosure_bottom_y: parse_metadata_i32(fields[12], "enclosure_bottom_y", line_index)?,
            enclosure_top_x: parse_metadata_i32(fields[13], "enclosure_top_x", line_index)?,
            enclosure_top_y: parse_metadata_i32(fields[14], "enclosure_top_y", line_index)?,
            rows: parse_metadata_i32(fields[15], "rows", line_index)?,
            cols: parse_metadata_i32(fields[16], "cols", line_index)?,
            is_default: parse_metadata_bool(fields[17], "default", line_index)?,
        });
    }
    Ok(vias)
}

fn read_grid_metadata(path: Option<&Path>) -> Result<Vec<GridMetadata>> {
    let Some(path) = path else {
        return Ok(Vec::new());
    };

    let content = std::fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    let mut grids = Vec::new();
    for (line_index, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"type") {
            continue;
        }
        if fields.len() < 8 {
            anyhow::bail!(
                "invalid grid metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }
        grids.push(GridMetadata {
            grid_type: metadata_string_with_fallback(fields[0], "unknown"),
            index: parse_metadata_u32(fields[1], "index", line_index)?,
            direction: metadata_string_with_fallback(fields[2], "unknown"),
            start: parse_metadata_i64(fields[3], "start", line_index)?,
            step: parse_metadata_i64(fields[4], "step", line_index)?,
            count: parse_metadata_u32(fields[5], "count", line_index)?,
            width: parse_metadata_i32(fields[6], "width", line_index)?,
            layer_names: metadata_list(fields[7]),
        });
    }
    Ok(grids)
}

/// Maps a sidecar text file into memory and validates its UTF-8 content.
/// Mapping avoids the large intermediate heap buffer that `read_to_string`
/// would allocate and page-fault for multi-megabyte sidecars. The content
/// is validated here, so callers can decode with `str::from_utf8`
/// infallibly while the returned mapping is alive.
fn map_sidecar_text(path: &Path) -> Result<Mmap> {
    let mapped = map_snapshot_file(path)?;
    std::str::from_utf8(&mapped).with_context(|| format!("failed to read {}", path.display()))?;
    Ok(mapped)
}

fn read_connectivity_text(path: &Path) -> Result<Vec<ConnectivityMetadata>> {
    let mapped = map_sidecar_text(path)?;
    let content = std::str::from_utf8(&mapped).expect("sidecar text validated by map_sidecar_text");
    parse_sidecar_lines(content, &|line, line_index| {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            return Ok(None);
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"net") {
            return Ok(None);
        }
        if fields.len() < 6 {
            anyhow::bail!(
                "invalid connectivity metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }
        Ok(Some(ConnectivityMetadata {
            net_name: metadata_string(fields[0]),
            net_kind: metadata_string_with_fallback(fields[1], "other"),
            endpoint_type: metadata_string_with_fallback(fields[2], "unknown"),
            instance_name: metadata_string(fields[3]),
            pin_name: metadata_string(fields[4]),
            master_name: metadata_string(fields[5]),
            pin_direction: fields
                .get(6)
                .map_or_else(String::new, |field| metadata_string(field)),
        }))
    })
}

fn read_net_metadata(path: Option<&Path>) -> Result<Vec<NetMetadata>> {
    let Some(path) = path else {
        return Ok(Vec::new());
    };
    if path.extension().is_some_and(|e| e == "gdisplay") {
        return display::DisplayAsset::open_table(path, "net")?.into_records();
    }

    let mapped = map_sidecar_text(path)?;
    let content = std::str::from_utf8(&mapped).expect("sidecar text validated by map_sidecar_text");
    parse_sidecar_lines(content, &|line, line_index| {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            return Ok(None);
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"name") {
            return Ok(None);
        }
        if fields.len() < 2 {
            anyhow::bail!(
                "invalid net metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }
        Ok(Some(NetMetadata {
            name: metadata_string(fields[0]),
            kind: metadata_string_with_fallback(fields[1], "other"),
        }))
    })
}

fn read_bus_text(path: &Path) -> Result<Vec<BusMetadata>> {
    let content = std::fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    let mut buses = Vec::new();
    for (line_index, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"name") {
            continue;
        }
        if fields.len() < 6 {
            anyhow::bail!(
                "invalid bus metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }
        buses.push(BusMetadata {
            name: metadata_string(fields[0]),
            bus_type: metadata_string_with_fallback(fields[1], "unknown"),
            left: parse_metadata_u32(fields[2], "left", line_index)?,
            right: parse_metadata_u32(fields[3], "right", line_index)?,
            net_count: parse_metadata_u32(fields[4], "net_count", line_index)?,
            pin_count: parse_metadata_u32(fields[5], "pin_count", line_index)?,
            net_names: fields
                .get(6)
                .map_or_else(Vec::new, |value| metadata_list(value)),
            pin_names: fields
                .get(7)
                .map_or_else(Vec::new, |value| metadata_list(value)),
        });
    }
    Ok(buses)
}

fn read_group_text(path: &Path) -> Result<Vec<GroupMetadata>> {
    let content = std::fs::read_to_string(path)
        .with_context(|| format!("failed to read {}", path.display()))?;
    let mut groups = Vec::new();
    for (line_index, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.first() == Some(&"name") {
            continue;
        }
        if fields.len() < 3 {
            anyhow::bail!(
                "invalid group metadata line {} in {}",
                line_index + 1,
                path.display()
            );
        }
        groups.push(GroupMetadata {
            name: metadata_string(fields[0]),
            region_name: metadata_string(fields[1]),
            instance_count: parse_metadata_u32(fields[2], "instance_count", line_index)?,
            instance_names: fields
                .get(3)
                .map_or_else(Vec::new, |value| metadata_list(value)),
        });
    }
    Ok(groups)
}

fn metadata_string(value: &str) -> String {
    value.trim().to_string()
}

fn metadata_list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn metadata_string_with_fallback(value: &str, fallback: &str) -> String {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_metadata_i32(value: &str, field: &str, line_index: usize) -> Result<i32> {
    value
        .parse()
        .with_context(|| format!("invalid {field} on line {}", line_index + 1))
}

fn parse_metadata_i64(value: &str, field: &str, line_index: usize) -> Result<i64> {
    value
        .parse()
        .with_context(|| format!("invalid {field} on line {}", line_index + 1))
}

fn parse_metadata_u32(value: &str, field: &str, line_index: usize) -> Result<u32> {
    value
        .parse()
        .with_context(|| format!("invalid {field} on line {}", line_index + 1))
}

fn parse_metadata_bool(value: &str, field: &str, line_index: usize) -> Result<bool> {
    match value.trim() {
        "1" | "true" | "TRUE" => Ok(true),
        "0" | "false" | "FALSE" => Ok(false),
        _ => anyhow::bail!("invalid {field} on line {}", line_index + 1),
    }
}

fn map_snapshot_file(path: &Path) -> Result<Mmap> {
    let file = File::open(path).with_context(|| format!("failed to open {}", path.display()))?;
    // SAFETY: Published snapshot files are immutable for the mapping lifetime;
    // new epochs replace paths rather than modifying the mapped files in place.
    unsafe { MmapOptions::new().map(&file) }
        .with_context(|| format!("failed to mmap {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chipgeom_format::{
        ClockTreeStage, ClockTreeStatus, GeometryFileHeader, OwnerType,
        CLOCK_TIMING_PREDECESSOR_VALID, GEOMETRY_FILE_HEADER_SIZE, GEOMETRY_FILE_MAGIC,
    };
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn rejects_inconsistent_binary_record_headers_before_access() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("records.bin");
        for (size, count) in [(3, 1), (4, 2), (4, u64::MAX), (u64::MAX, 1)] {
            let header = GeometryFileHeader {
                magic: GEOMETRY_FILE_MAGIC,
                schema_version: GEOMETRY_SCHEMA_VERSION,
                header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
                file_kind: GeometryFileKind::Shapes as u16,
                record_size: 4,
                record_count: count,
                payload_size: size,
                ..Default::default()
            };
            let mut bytes = bytemuck::bytes_of(&header).to_vec();
            bytes.resize(bytes.len() + size.min(4) as usize, 0);
            std::fs::write(&path, bytes).unwrap();
            assert!(
                Table::<u32>::open(&path, GeometryFileKind::Shapes, GEOMETRY_SCHEMA_VERSION)
                    .is_err()
            );
        }
    }
    #[test]
    fn bare_manifest_path_resolves_existing_side_files() {
        let mut manifest = tempfile::NamedTempFile::new_in(".").unwrap();
        for (key, value) in [
            ("schema_version", "1"),
            ("shape_count", "0"),
            ("owner_count", "0"),
            ("payload_size", "0"),
        ] {
            writeln!(manifest, "{key}={value}").unwrap();
        }
        for key in [
            "meta",
            "shapes",
            "owners",
            "payload",
            "names",
            "name_index",
            "sidmap",
            "view",
        ] {
            writeln!(manifest, "{key}=Cargo.toml").unwrap();
        }
        let name = Path::new(manifest.path().file_name().unwrap());
        assert!(read_manifest(name).unwrap().meta.is_file());
    }

    #[test]
    fn unsafe_paths_precede_missing_schema_and_survive_clock_version_errors() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_clock_tree_fixture(dir.path());
        let base = std::fs::read_to_string(&path).unwrap();
        let invalid = base
            .replace("geometry.clock_tree.meta.bin", "../outside")
            .replace(
                "clock_tree_schema_version=1",
                "clock_tree_schema_version=invalid",
            );
        std::fs::write(&path, invalid).unwrap();
        let manifest = read_manifest(&path).unwrap();
        assert_eq!(
            manifest.clock_tree_unsafe_path,
            Some(("clock_tree_meta".into(), "../outside".into()))
        );
        assert!(manifest.clock_tree_error.is_some());
        assert!(manifest.clock_tree_meta.is_none());
        for key in ["shapes", "clock_tree_nodes", "wires", "display.nets"] {
            std::fs::write(&path, format!("{key}=../outside\n")).unwrap();
            let error = validate_manifest_paths_only(&path).unwrap_err();
            assert!(
                matches!(error.downcast_ref(), Some(GeometryReadError::UnsafePath { key: k, path }) if k == key && path == "../outside")
            );
        }
        std::fs::write(&path, "shapes=missing.bin\n").unwrap();
        validate_manifest_paths_only(&path).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn escaped_symlink_is_a_structured_path_error() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let path = dir.path().join("geometry.manifest");
        std::os::unix::fs::symlink(outside.path(), dir.path().join("link")).unwrap();
        std::fs::write(&path, "drc=link/drc.json").unwrap();
        for _ in 0..2 {
            let error = read_manifest(&path).unwrap_err();
            assert!(
                matches!(error.downcast_ref(), Some(GeometryReadError::UnsafePath { key, path }) if key == "drc" && path == "link/drc.json")
            );
            std::fs::write(outside.path().join("drc.json"), "{}").unwrap();
        }
    }

    #[test]
    fn core_manifest_paths_stay_inside_the_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let path = write_clock_tree_fixture(dir.path());
        let base = std::fs::read_to_string(&path).unwrap();
        for key in [
            "meta",
            "shapes",
            "owners",
            "payload",
            "names",
            "name_index",
            "sidmap",
            "delta",
            "view",
            "layers",
            "sites",
            "masters",
            "vias",
            "grids",
        ] {
            let mut lines: Vec<_> = base
                .lines()
                .filter(|line| line.split_once('=').is_none_or(|(k, _)| k != key))
                .collect();
            let entry = format!("{key}=../outside");
            lines.push(&entry);
            std::fs::write(&path, lines.join("\n")).unwrap();
            assert!(read_manifest(&path)
                .unwrap_err()
                .to_string()
                .contains(&format!("unsafe {key}")));
        }
    }
    #[test]
    fn mapped_bytes_total_includes_every_geometry_file() {
        let mapped = GeometryMappedBytes {
            meta: 10,
            shapes: 20,
            owners: 30,
            payload: 40,
            names: 50,
            name_index: 60,
            sidmap: 70,
            delta: 80,
            view: 90,
            ..Default::default()
        };

        assert_eq!(mapped.total(), 450);
    }

    #[test]
    fn reads_cpp_clock_tree_cts_fixture() {
        let snapshot_dir = temp_snapshot_dir("clock-tree-cts-fixture");
        let manifest_path = write_clock_tree_fixture(&snapshot_dir);

        let manifest = read_manifest(&manifest_path).unwrap();
        let ClockTreeRead::Available(snapshot) = clock_tree::load(&manifest) else {
            panic!("fixture should load as an available clock tree");
        };

        assert_eq!(snapshot.meta.stage, ClockTreeStage::Cts as u16);
        assert_eq!(snapshot.meta.status, ClockTreeStatus::CompleteTiming as u16);
        assert_eq!(snapshot.clocks.len(), 1);
        assert_eq!(snapshot.nodes.len(), 47);
        assert_eq!(snapshot.edges.len(), 46);
        assert_eq!(snapshot.timing.len(), 188);
        assert_eq!(snapshot.clock_name(&snapshot.clocks[0]), Some("clk"));
        let mut masters = HashMap::new();
        for node in &snapshot.nodes {
            let master = snapshot.node_master(node).expect("valid master name");
            *masters.entry(master).or_insert(0) += 1;
        }
        // Buffers and clock gates have separate input and output nodes.
        assert_eq!(
            masters,
            HashMap::from([
                ("", 1),
                ("DFFQX0P5_9TSVT", 34),
                ("BUFX8_9TLVT", 8),
                ("CKGTX0P5_9TSVT", 4),
            ])
        );
        assert!(snapshot
            .timing
            .iter()
            .any(|timing| timing.flags & CLOCK_TIMING_PREDECESSOR_VALID != 0));

        std::fs::remove_dir_all(snapshot_dir).unwrap();
    }

    #[test]
    fn truncated_cpp_clock_tree_fixture_is_isolated() {
        let snapshot_dir = temp_snapshot_dir("clock-tree-cts-truncated");
        let manifest_path = write_clock_tree_fixture(&snapshot_dir);
        let timing_path = snapshot_dir.join("geometry.clock_tree.timing.bin");
        let mut timing = std::fs::read(&timing_path).unwrap();
        timing.pop();
        std::fs::write(&timing_path, timing).unwrap();

        let manifest = read_manifest(&manifest_path).unwrap();
        let ClockTreeRead::Invalid(error) = clock_tree::load(&manifest) else {
            panic!("truncated fixture should be reported as an invalid extension");
        };
        assert!(error.contains("payload length is invalid"), "{error}");

        std::fs::remove_dir_all(snapshot_dir).unwrap();
    }

    #[test]
    fn opens_legacy_manifest_without_delta_file_as_empty_delta_log() {
        let snapshot_dir = temp_snapshot_dir("legacy-no-delta");
        write_geometry_file(
            &snapshot_dir.join("geometry.meta.bin"),
            GeometryFileKind::Meta,
            core::mem::size_of::<GeometryMetaRecord>() as u32,
            bytemuck::bytes_of(&GeometryMetaRecord {
                next_shape_id: 1,
                ..GeometryMetaRecord::default()
            }),
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.shapes.bin"),
            GeometryFileKind::Shapes,
            core::mem::size_of::<ShapeRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.owners.bin"),
            GeometryFileKind::Owners,
            core::mem::size_of::<OwnerRef>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.payload.bin"),
            GeometryFileKind::Payload,
            1,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.names.bin"),
            GeometryFileKind::Names,
            1,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.name_index.bin"),
            GeometryFileKind::NameIndex,
            core::mem::size_of::<GeometryNameRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.sidmap.bin"),
            GeometryFileKind::SidMap,
            core::mem::size_of::<GeometrySidMapRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.view.bin"),
            GeometryFileKind::View,
            core::mem::size_of::<GeometryViewTileRecord>() as u32,
            &[],
        );
        std::fs::write(
            snapshot_dir.join("geometry.manifest"),
            "schema_version=1\n\
             shape_count=0\n\
             owner_count=0\n\
             payload_size=0\n\
             meta=geometry.meta.bin\n\
             shapes=geometry.shapes.bin\n\
             owners=geometry.owners.bin\n\
             payload=geometry.payload.bin\n\
             names=geometry.names.bin\n\
             name_index=geometry.name_index.bin\n\
             sidmap=geometry.sidmap.bin\n\
             view=geometry.view.bin\n",
        )
        .unwrap();

        let snapshot = GeometrySnapshot::open(snapshot_dir.join("geometry.manifest")).unwrap();

        assert_eq!(snapshot.schema_version(), GEOMETRY_SCHEMA_VERSION);
        assert!(!snapshot.is_v2());
        assert!(!snapshot.is_instanced());
        assert!(snapshot.master_geometries().is_empty());
        assert!(snapshot.master_rects().is_empty());
        assert!(snapshot.via_geometries().is_empty());
        assert!(snapshot.via_rects().is_empty());
        assert!(snapshot.instances().is_empty());
        assert!(snapshot.via_instances().is_empty());
        assert!(snapshot.delta_records().is_empty());
        assert!(snapshot.site_metadata().is_empty());
        assert!(snapshot.master_metadata().is_empty());
        assert!(snapshot.via_metadata().is_empty());
        assert!(snapshot.grid_metadata().is_empty());
        assert!(snapshot.connectivity_metadata().is_empty());
        assert!(snapshot.net_metadata().is_empty());
        assert!(snapshot.bus_metadata().is_empty());
        assert!(snapshot.group_metadata().is_empty());
        assert_eq!(snapshot.mapped_bytes().delta, 0);

        std::fs::remove_dir_all(snapshot_dir).unwrap();
    }

    #[test]
    fn opens_manifest_with_layer_metadata_file() {
        let snapshot_dir = temp_snapshot_dir("layer-metadata");
        write_geometry_file(
            &snapshot_dir.join("geometry.meta.bin"),
            GeometryFileKind::Meta,
            core::mem::size_of::<GeometryMetaRecord>() as u32,
            bytemuck::bytes_of(&GeometryMetaRecord {
                next_shape_id: 1,
                ..GeometryMetaRecord::default()
            }),
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.shapes.bin"),
            GeometryFileKind::Shapes,
            core::mem::size_of::<ShapeRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.owners.bin"),
            GeometryFileKind::Owners,
            core::mem::size_of::<OwnerRef>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.payload.bin"),
            GeometryFileKind::Payload,
            1,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.names.bin"),
            GeometryFileKind::Names,
            1,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.name_index.bin"),
            GeometryFileKind::NameIndex,
            core::mem::size_of::<GeometryNameRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.sidmap.bin"),
            GeometryFileKind::SidMap,
            core::mem::size_of::<GeometrySidMapRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.view.bin"),
            GeometryFileKind::View,
            core::mem::size_of::<GeometryViewTileRecord>() as u32,
            &[],
        );
        let layers_path = snapshot_dir.join("geometry.layers.txt");
        std::fs::write(
            &layers_path,
            "layer_id\torder\ttype\tdirection\twidth\tpitch_x\tpitch_y\tname\tmin_spacing\tmin_area\tmin_step\tcut_spacing\tenclosure_below\tenclosure_above\tlef58_rule_count\n\
             1\t7\trouting\thorizontal\t100\t200\t300\tM1\t70\t400\t50\t0\t\t\t5\n\
             2\t8\tcut\tunknown\t50\t0\t0\tVIA1\t0\t0\t0\t80\t1,2\t3,4\t2\n",
        )
        .unwrap();
        let sites_path = snapshot_dir.join("geometry.sites.txt");
        std::fs::write(
            &sites_path,
            "name\tclass\tsymmetry\torient\twidth\theight\tis_overlap\n\
             core_site\tCORE\tX\tN\t10\t20\t1\n",
        )
        .unwrap();
        let masters_path = snapshot_dir.join("geometry.masters.txt");
        std::fs::write(
            &masters_path,
            "name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\n\
             INVX1\tCORE\tcore_site\tX,Y\t-1\t2\t30\t40\t3\t2\n",
        )
        .unwrap();
        let vias_path = snapshot_dir.join("geometry.vias.txt");
        std::fs::write(
            &vias_path,
            "name\tmaster\ttype\trule\tbottom\tcut\ttop\tcut_width\tcut_height\tcut_spacing_x\tcut_spacing_y\tenclosure_bottom_x\tenclosure_bottom_y\tenclosure_top_x\tenclosure_top_y\trows\tcols\tdefault\n\
             VIA12\tVIA12_MASTER\tgenerated\tVR12\tM1\tVIA12\tM2\t4\t5\t6\t7\t1\t2\t3\t4\t2\t3\t1\n",
        )
        .unwrap();
        let grids_path = snapshot_dir.join("geometry.grids.txt");
        std::fs::write(
            &grids_path,
            "type\tindex\tdirection\tstart\tstep\tcount\twidth\tlayers\n\
             track\t0\tx\t100\t200\t4\t2\tM1,M2\n\
             gcell\t0\ty\t50\t250\t3\t1\t\n",
        )
        .unwrap();
        let connectivity_path = snapshot_dir.join("geometry.connectivity.txt");
        std::fs::write(
            &connectivity_path,
            "net\tkind\tendpoint_type\tinstance\tpin\tmaster\tpin_direction\n\
             clk\tclock\tinstance\tu0\tA\tINVX1\n\
             clk\tclock\tio\t\tclk_in\t\tinput\n",
        )
        .unwrap();
        let nets_path = snapshot_dir.join("geometry.nets.txt");
        std::fs::write(
            &nets_path,
            "name\tkind\n\
             clk\tclock\n\
             data\tunknown\nVDD\tpower\nanalog_return\tground\n",
        )
        .unwrap();
        let buses_path = snapshot_dir.join("geometry.buses.txt");
        std::fs::write(
            &buses_path,
            "name\ttype\tleft\tright\tnet_count\tpin_count\tnets\tpins\n\
             data\tnet\t7\t0\t2\t1\tdata[0],data[1]\tDATA_IN\n",
        )
        .unwrap();
        let groups_path = snapshot_dir.join("geometry.groups.txt");
        std::fs::write(
            &groups_path,
            "name\tregion\tinstance_count\tinstances\n\
             cluster0\tregion0\t2\tu0,u1\n",
        )
        .unwrap();
        std::fs::write(
            snapshot_dir.join("geometry.manifest"),
            "schema_version=1\n\
             shape_count=0\n\
             owner_count=0\n\
             payload_size=0\n\
             meta=geometry.meta.bin\n\
             shapes=geometry.shapes.bin\n\
             owners=geometry.owners.bin\n\
             payload=geometry.payload.bin\n\
             names=geometry.names.bin\n\
             name_index=geometry.name_index.bin\n\
             sidmap=geometry.sidmap.bin\n\
             view=geometry.view.bin\n\
             layers=geometry.layers.txt\n\
             sites=geometry.sites.txt\n\
             masters=geometry.masters.txt\n\
             vias=geometry.vias.txt\n\
             grids=geometry.grids.txt\n\
             connectivity=geometry.connectivity.txt\n\
             nets=geometry.nets.txt\n\
             buses=geometry.buses.txt\n\
             groups=geometry.groups.txt\n",
        )
        .unwrap();

        let snapshot = GeometrySnapshot::open(snapshot_dir.join("geometry.manifest")).unwrap();

        assert_eq!(snapshot.manifest().layers.as_ref(), Some(&layers_path));
        assert_eq!(snapshot.manifest().sites.as_ref(), Some(&sites_path));
        assert_eq!(snapshot.manifest().masters.as_ref(), Some(&masters_path));
        assert_eq!(snapshot.manifest().vias.as_ref(), Some(&vias_path));
        assert_eq!(snapshot.manifest().grids.as_ref(), Some(&grids_path));
        assert_eq!(
            snapshot.manifest().connectivity.as_ref(),
            Some(&connectivity_path)
        );
        assert_eq!(snapshot.manifest().nets.as_ref(), Some(&nets_path));
        assert_eq!(snapshot.manifest().buses.as_ref(), Some(&buses_path));
        assert_eq!(snapshot.manifest().groups.as_ref(), Some(&groups_path));
        assert_eq!(snapshot.layer_metadata().len(), 2);
        assert_eq!(snapshot.layer_metadata()[0].layer_id, 1);
        assert_eq!(snapshot.layer_metadata()[0].order, 7);
        assert_eq!(snapshot.layer_metadata()[0].name, "M1");
        assert_eq!(snapshot.layer_metadata()[0].layer_type, "routing");
        assert_eq!(snapshot.layer_metadata()[0].direction, "horizontal");
        assert_eq!(snapshot.layer_metadata()[0].width, 100);
        assert_eq!(snapshot.layer_metadata()[0].pitch_x, 200);
        assert_eq!(snapshot.layer_metadata()[0].pitch_y, 300);
        assert_eq!(snapshot.layer_metadata()[0].min_spacing, 70);
        assert_eq!(snapshot.layer_metadata()[0].min_area, 400);
        assert_eq!(snapshot.layer_metadata()[0].min_step, 50);
        assert_eq!(snapshot.layer_metadata()[0].cut_spacing, 0);
        assert_eq!(snapshot.layer_metadata()[0].enclosure_below, "");
        assert_eq!(snapshot.layer_metadata()[0].enclosure_above, "");
        assert_eq!(snapshot.layer_metadata()[0].lef58_rule_count, 5);
        assert_eq!(snapshot.layer_metadata()[1].cut_spacing, 80);
        assert_eq!(snapshot.layer_metadata()[1].enclosure_below, "1,2");
        assert_eq!(snapshot.layer_metadata()[1].enclosure_above, "3,4");
        assert_eq!(snapshot.layer_metadata()[1].lef58_rule_count, 2);
        assert_eq!(
            snapshot.site_metadata(),
            &[SiteMetadata {
                name: "core_site".to_string(),
                site_class: "CORE".to_string(),
                symmetry: "X".to_string(),
                orient: "N".to_string(),
                width: 10,
                height: 20,
                is_overlap: true,
            }]
        );
        assert_eq!(
            snapshot.master_metadata(),
            &[MasterMetadata {
                name: "INVX1".to_string(),
                master_type: "CORE".to_string(),
                site: "core_site".to_string(),
                symmetry: "X,Y".to_string(),
                origin_x: -1,
                origin_y: 2,
                width: 30,
                height: 40,
                term_count: 3,
                obs_count: 2,
            }]
        );
        assert_eq!(
            snapshot.via_metadata(),
            &[ViaMetadata {
                name: "VIA12".to_string(),
                master_name: "VIA12_MASTER".to_string(),
                via_type: "generated".to_string(),
                rule_name: "VR12".to_string(),
                bottom_layer: "M1".to_string(),
                cut_layer: "VIA12".to_string(),
                top_layer: "M2".to_string(),
                cut_width: 4,
                cut_height: 5,
                cut_spacing_x: 6,
                cut_spacing_y: 7,
                enclosure_bottom_x: 1,
                enclosure_bottom_y: 2,
                enclosure_top_x: 3,
                enclosure_top_y: 4,
                rows: 2,
                cols: 3,
                is_default: true,
            }]
        );
        assert_eq!(
            snapshot.grid_metadata(),
            &[
                GridMetadata {
                    grid_type: "track".to_string(),
                    index: 0,
                    direction: "x".to_string(),
                    start: 100,
                    step: 200,
                    count: 4,
                    width: 2,
                    layer_names: vec!["M1".to_string(), "M2".to_string()],
                },
                GridMetadata {
                    grid_type: "gcell".to_string(),
                    index: 0,
                    direction: "y".to_string(),
                    start: 50,
                    step: 250,
                    count: 3,
                    width: 1,
                    layer_names: Vec::new(),
                },
            ]
        );
        assert_eq!(snapshot.connectivity_metadata().len(), 2);
        assert_eq!(snapshot.connectivity_metadata()[0].net_name, "clk");
        assert_eq!(snapshot.connectivity_metadata()[0].net_kind, "clock");
        assert_eq!(
            snapshot.connectivity_metadata()[0].endpoint_type,
            "instance"
        );
        assert_eq!(snapshot.connectivity_metadata()[0].instance_name, "u0");
        assert_eq!(snapshot.connectivity_metadata()[0].pin_name, "A");
        assert_eq!(snapshot.connectivity_metadata()[0].master_name, "INVX1");
        assert_eq!(snapshot.connectivity_metadata()[0].pin_direction, "");
        assert_eq!(snapshot.connectivity_metadata()[1].pin_direction, "input");
        assert_eq!(
            snapshot.net_metadata(),
            &[
                NetMetadata {
                    name: "clk".to_string(),
                    kind: "clock".to_string(),
                },
                NetMetadata {
                    name: "data".to_string(),
                    kind: "unknown".to_string(),
                },
                NetMetadata {
                    name: "VDD".into(),
                    kind: "power".into()
                },
                NetMetadata {
                    name: "analog_return".into(),
                    kind: "ground".into()
                },
            ]
        );
        assert_eq!(
            snapshot
                .net_metadata()
                .iter()
                .filter(|net| net.is_pdn())
                .map(|net| net.name.as_str())
                .collect::<Vec<_>>(),
            ["VDD", "analog_return"]
        );
        assert_eq!(
            snapshot.bus_metadata(),
            &[BusMetadata {
                name: "data".to_string(),
                bus_type: "net".to_string(),
                left: 7,
                right: 0,
                net_count: 2,
                pin_count: 1,
                net_names: vec!["data[0]".to_string(), "data[1]".to_string()],
                pin_names: vec!["DATA_IN".to_string()],
            }]
        );
        assert_eq!(
            snapshot.group_metadata(),
            &[GroupMetadata {
                name: "cluster0".to_string(),
                region_name: "region0".to_string(),
                instance_count: 2,
                instance_names: vec!["u0".to_string(), "u1".to_string()],
            }]
        );

        std::fs::remove_dir_all(snapshot_dir).unwrap();
    }

    #[test]
    fn reads_legacy_layer_metadata_without_rule_columns() {
        let snapshot_dir = temp_snapshot_dir("legacy-layer-metadata");
        let layers_path = snapshot_dir.join("geometry.layers.txt");
        std::fs::write(
            &layers_path,
            "layer_id\torder\ttype\tdirection\twidth\tpitch_x\tpitch_y\tname\n\
             1\t7\trouting\thorizontal\t100\t200\t300\tM1\n",
        )
        .unwrap();

        let layers = read_layer_metadata(Some(&layers_path)).unwrap();

        assert_eq!(layers.len(), 1);
        assert_eq!(layers[0].name, "M1");
        assert_eq!(layers[0].min_spacing, 0);
        assert_eq!(layers[0].min_area, 0);
        assert_eq!(layers[0].min_step, 0);
        assert_eq!(layers[0].cut_spacing, 0);
        assert_eq!(layers[0].enclosure_below, "");
        assert_eq!(layers[0].enclosure_above, "");
        assert_eq!(layers[0].lef58_rule_count, 0);

        std::fs::remove_dir_all(snapshot_dir).unwrap();
    }

    #[test]
    fn opens_manifest_with_design_metadata_fields() {
        let snapshot_dir = temp_snapshot_dir("design-metadata");
        write_geometry_file(
            &snapshot_dir.join("geometry.meta.bin"),
            GeometryFileKind::Meta,
            core::mem::size_of::<GeometryMetaRecord>() as u32,
            bytemuck::bytes_of(&GeometryMetaRecord {
                next_shape_id: 1,
                ..GeometryMetaRecord::default()
            }),
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.shapes.bin"),
            GeometryFileKind::Shapes,
            core::mem::size_of::<ShapeRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.owners.bin"),
            GeometryFileKind::Owners,
            core::mem::size_of::<OwnerRef>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.payload.bin"),
            GeometryFileKind::Payload,
            1,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.names.bin"),
            GeometryFileKind::Names,
            1,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.name_index.bin"),
            GeometryFileKind::NameIndex,
            core::mem::size_of::<GeometryNameRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.sidmap.bin"),
            GeometryFileKind::SidMap,
            core::mem::size_of::<GeometrySidMapRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.view.bin"),
            GeometryFileKind::View,
            core::mem::size_of::<GeometryViewTileRecord>() as u32,
            &[],
        );
        std::fs::write(
            snapshot_dir.join("geometry.manifest"),
            "schema_version=1\n\
             design_name=uart_top\n\
             design_version=5.8\n\
             dbu_per_micron=2000\n\
             manufacture_grid=5\n\
             shape_count=0\n\
             owner_count=0\n\
             payload_size=0\n\
             dirty_lod_tile_count=7\n\
             dirty_lod_rebuild_candidate_count=11\n\
             written_side_file_count=13\n\
             reused_side_file_count=5\n\
             meta=geometry.meta.bin\n\
             shapes=geometry.shapes.bin\n\
             owners=geometry.owners.bin\n\
             payload=geometry.payload.bin\n\
             names=geometry.names.bin\n\
             name_index=geometry.name_index.bin\n\
             sidmap=geometry.sidmap.bin\n\
             view=geometry.view.bin\n",
        )
        .unwrap();

        let snapshot = GeometrySnapshot::open(snapshot_dir.join("geometry.manifest")).unwrap();

        assert_eq!(snapshot.manifest().design_name.as_deref(), Some("uart_top"));
        assert_eq!(snapshot.manifest().design_version.as_deref(), Some("5.8"));
        assert_eq!(snapshot.manifest().dbu_per_micron, Some(2000));
        assert_eq!(snapshot.manifest().manufacture_grid, Some(5));
        assert_eq!(snapshot.manifest().dirty_lod_tile_count, Some(7));
        assert_eq!(
            snapshot.manifest().dirty_lod_rebuild_candidate_count,
            Some(11)
        );
        assert_eq!(snapshot.manifest().written_side_file_count, Some(13));
        assert_eq!(snapshot.manifest().reused_side_file_count, Some(5));

        std::fs::remove_dir_all(snapshot_dir).unwrap();
    }

    fn write_name_snapshot(
        snapshot_dir: &Path,
        owners: &[OwnerRef],
        records: &[GeometryNameRecord],
        names: &[u8],
    ) {
        write_geometry_file(
            &snapshot_dir.join("geometry.meta.bin"),
            GeometryFileKind::Meta,
            core::mem::size_of::<GeometryMetaRecord>() as u32,
            bytemuck::bytes_of(&GeometryMetaRecord {
                next_shape_id: 1,
                owner_count: owners.len() as u64,
                name_record_count: records.len() as u64,
                name_payload_size: names.len() as u64,
                ..GeometryMetaRecord::default()
            }),
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.shapes.bin"),
            GeometryFileKind::Shapes,
            core::mem::size_of::<ShapeRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.owners.bin"),
            GeometryFileKind::Owners,
            core::mem::size_of::<OwnerRef>() as u32,
            bytemuck::cast_slice(owners),
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.payload.bin"),
            GeometryFileKind::Payload,
            1,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.names.bin"),
            GeometryFileKind::Names,
            1,
            names,
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.name_index.bin"),
            GeometryFileKind::NameIndex,
            core::mem::size_of::<GeometryNameRecord>() as u32,
            bytemuck::cast_slice(records),
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.sidmap.bin"),
            GeometryFileKind::SidMap,
            core::mem::size_of::<GeometrySidMapRecord>() as u32,
            &[],
        );
        write_geometry_file(
            &snapshot_dir.join("geometry.view.bin"),
            GeometryFileKind::View,
            core::mem::size_of::<GeometryViewTileRecord>() as u32,
            &[],
        );
        std::fs::write(
            snapshot_dir.join("geometry.manifest"),
            format!(
                "schema_version=1\n\
             shape_count=0\n\
             owner_count={}\n\
             payload_size=0\n\
             meta=geometry.meta.bin\n\
             shapes=geometry.shapes.bin\n\
             owners=geometry.owners.bin\n\
             payload=geometry.payload.bin\n\
             names=geometry.names.bin\n\
             name_index=geometry.name_index.bin\n\
             sidmap=geometry.sidmap.bin\n\
             view=geometry.view.bin\n",
                owners.len()
            ),
        )
        .unwrap();
    }

    #[test]
    fn resolves_deduplicated_owner_slices_and_one_based_local_name_ids() {
        let dir = tempfile::tempdir().unwrap();
        let owners = [7, 8].map(|owner_id| OwnerRef {
            owner_type: OwnerType::Via as u8,
            owner_id,
            name_id: 2,
            ..OwnerRef::default()
        });
        let net = GeometryNameRecord {
            owner_type: OwnerType::Via as u8,
            owner_id: 7,
            name_offset: 0,
            name_size: 3,
            ..GeometryNameRecord::default()
        };
        let local = GeometryNameRecord {
            owner_type: OwnerType::None as u8,
            owner_id: 0,
            name_offset: 3,
            name_size: 9,
            ..GeometryNameRecord::default()
        };
        // Offset 0 is reused after the via name, including by a local record.
        let records = [
            net,
            local,
            GeometryNameRecord { owner_id: 8, ..net },
            GeometryNameRecord {
                name_offset: 0,
                name_size: 3,
                ..local
            },
        ];
        write_name_snapshot(dir.path(), &owners, &records, b"clkvia:VIA12");
        let snapshot = GeometrySnapshot::open(dir.path().join("geometry.manifest")).unwrap();

        assert_eq!(snapshot.owners().len(), 2);
        for owner in snapshot.owners() {
            assert_eq!(owner.name_id, 2);
            assert_eq!(snapshot.name_by_id(owner.name_id), Some("via:VIA12"));
        }
        for (i, expected) in ["clk", "via:VIA12", "clk", "clk"].into_iter().enumerate() {
            assert_eq!(
                snapshot.owner_name(&snapshot.name_records()[i]),
                Some(expected)
            );
            assert_eq!(snapshot.name_by_id(i as NameId + 1), Some(expected));
        }
        assert_eq!(snapshot.name_by_id(0), None);
        assert_eq!(snapshot.name_by_id(5), None);
    }

    #[test]
    fn preserves_cpp_owner_mask_bytes_and_legacy_zero() {
        let dir = tempfile::tempdir().unwrap();
        let mut owners = [7, 8].map(|owner_id| OwnerRef {
            owner_type: OwnerType::Via as u8,
            owner_id,
            ..OwnerRef::default()
        });
        // Write the C++ field by byte position, independently of the Rust field name.
        let mask = -0x1234_5678_i32;
        bytemuck::bytes_of_mut(&mut owners[1])[36..40].copy_from_slice(&mask.to_le_bytes());
        write_name_snapshot(dir.path(), &owners, &[], &[]);
        let snapshot = GeometrySnapshot::open(dir.path().join("geometry.manifest")).unwrap();

        let [legacy, masked] = snapshot.owners() else {
            panic!("expected two owners")
        };
        assert_eq!(legacy.reserved_padding1, 0);
        assert_eq!(masked.reserved_padding1 as i32, mask);
        assert_eq!(&bytemuck::bytes_of(masked)[36..40], &mask.to_le_bytes());
    }

    fn write_clock_tree_fixture(snapshot_dir: &Path) -> PathBuf {
        for (name, bytes) in [
            (
                "geometry.clock_tree.meta.bin",
                &include_bytes!("../testdata/clock_tree_gcd_9t_cts/geometry.clock_tree.meta.bin")[..],
            ),
            (
                "geometry.clock_tree.nodes.bin",
                &include_bytes!("../testdata/clock_tree_gcd_9t_cts/geometry.clock_tree.nodes.bin")
                    [..],
            ),
            (
                "geometry.clock_tree.edges.bin",
                &include_bytes!("../testdata/clock_tree_gcd_9t_cts/geometry.clock_tree.edges.bin")
                    [..],
            ),
            (
                "geometry.clock_tree.timing.bin",
                &include_bytes!("../testdata/clock_tree_gcd_9t_cts/geometry.clock_tree.timing.bin")
                    [..],
            ),
            (
                "geometry.clock_tree.strings.bin",
                &include_bytes!(
                    "../testdata/clock_tree_gcd_9t_cts/geometry.clock_tree.strings.bin"
                )[..],
            ),
        ] {
            std::fs::write(snapshot_dir.join(name), bytes).unwrap();
        }
        let manifest_path = snapshot_dir.join("geometry.manifest");
        std::fs::write(
            &manifest_path,
            "schema_version=1\n\
             shape_count=0\n\
             owner_count=17338\n\
             payload_size=0\n\
             meta=geometry.meta.bin\n\
             shapes=geometry.shapes.bin\n\
             owners=geometry.owners.bin\n\
             payload=geometry.payload.bin\n\
             names=geometry.names.bin\n\
             name_index=geometry.name_index.bin\n\
             sidmap=geometry.sidmap.bin\n\
             view=geometry.view.bin\n\
             clock_tree_schema_version=1\n\
             clock_tree_meta=geometry.clock_tree.meta.bin\n\
             clock_tree_nodes=geometry.clock_tree.nodes.bin\n\
             clock_tree_edges=geometry.clock_tree.edges.bin\n\
             clock_tree_timing=geometry.clock_tree.timing.bin\n\
             clock_tree_strings=geometry.clock_tree.strings.bin\n",
        )
        .unwrap();
        manifest_path
    }

    fn temp_snapshot_dir(test_name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "chipgeom-reader-{test_name}-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn parse_sidecar_lines_parallel_preserves_record_and_error_order() {
        let content = (0..10_000)
            .map(|index| format!("record{index}\n"))
            .collect::<String>();
        let parse = |line: &str, line_index: usize| -> Result<Option<(String, usize)>> {
            Ok(Some((line.to_string(), line_index)))
        };
        let records = parse_sidecar_lines(&content, &parse).unwrap();
        assert_eq!(records.len(), 10_000);
        assert_eq!(records.first(), Some(&("record0".to_string(), 0)));
        assert_eq!(records.last(), Some(&("record9999".to_string(), 9_999)));

        // The earliest failing line wins, even when a later chunk also fails.
        let parse_err = |_: &str, line_index: usize| -> Result<Option<()>> {
            if line_index == 3 || line_index == 9_000 {
                anyhow::bail!("invalid line {line_index}");
            }
            Ok(Some(()))
        };
        let error = parse_sidecar_lines(&content, &parse_err).unwrap_err();
        assert_eq!(format!("{error:#}"), "invalid line 3");
    }

    #[test]
    fn manifest_resolves_drc_sidecar_in_snapshot_epoch() {
        let snapshot_dir = temp_snapshot_dir("drc-sidecar");
        let epoch_dir = snapshot_dir.join("epochs/1");
        std::fs::create_dir_all(&epoch_dir).unwrap();
        let drc_path = epoch_dir.join("geometry.drc.json");
        std::fs::write(&drc_path, r#"{"drc":{"number":0,"distribution":{}}}"#).unwrap();
        let manifest_path = snapshot_dir.join("geometry.manifest");
        std::fs::write(
            &manifest_path,
            "schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\n\
             meta=geometry.meta.bin\nshapes=geometry.shapes.bin\nowners=geometry.owners.bin\n\
             payload=geometry.payload.bin\nnames=geometry.names.bin\n\
             name_index=geometry.name_index.bin\nsidmap=geometry.sidmap.bin\n\
             view=geometry.view.bin\ndrc=epochs/1/geometry.drc.json\n",
        )
        .unwrap();

        assert_eq!(read_manifest(&manifest_path).unwrap().drc, Some(drc_path));

        std::fs::remove_dir_all(snapshot_dir).unwrap();
    }

    #[test]
    fn manifest_rejects_drc_sidecar_outside_geometry_directory() {
        let snapshot_dir = temp_snapshot_dir("drc-path-traversal");
        let manifest_path = snapshot_dir.join("geometry.manifest");
        for unsafe_path in ["../escape.json", "/tmp/escape.json"] {
            std::fs::write(&manifest_path, format!("drc={unsafe_path}\n")).unwrap();
            assert!(read_manifest(&manifest_path).is_err());
        }

        std::fs::remove_dir_all(snapshot_dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn manifest_rejects_drc_sidecar_through_external_symlink() {
        let snapshot_dir = temp_snapshot_dir("drc-symlink");
        let external_dir = temp_snapshot_dir("drc-external");
        std::fs::write(external_dir.join("geometry.drc.json"), "{}").unwrap();
        std::os::unix::fs::symlink(&external_dir, snapshot_dir.join("epoch")).unwrap();
        let manifest_path = snapshot_dir.join("geometry.manifest");
        std::fs::write(&manifest_path, "drc=epoch/geometry.drc.json\n").unwrap();

        assert!(read_manifest(&manifest_path).is_err());

        std::fs::remove_dir_all(snapshot_dir).unwrap();
        std::fs::remove_dir_all(external_dir).unwrap();
    }

    fn write_geometry_file(
        path: &Path,
        file_kind: GeometryFileKind,
        record_size: u32,
        payload: &[u8],
    ) {
        let record_count = if record_size == 0 {
            0
        } else {
            payload.len() as u64 / record_size as u64
        };
        let header = GeometryFileHeader {
            magic: GEOMETRY_FILE_MAGIC,
            schema_version: GEOMETRY_SCHEMA_VERSION,
            header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
            file_kind: file_kind as u16,
            record_size,
            record_count,
            payload_size: payload.len() as u64,
            ..GeometryFileHeader::default()
        };
        let mut file = File::create(path).unwrap();
        file.write_all(bytemuck::bytes_of(&header)).unwrap();
        file.write_all(payload).unwrap();
    }
}
