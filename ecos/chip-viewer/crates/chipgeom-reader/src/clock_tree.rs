use std::{mem::size_of, path::Path};

use anyhow::{bail, Context, Result};
use bytemuck::Pod;
use chipgeom_format::{
    ClockEdgeKind, ClockEdgeRecord, ClockEdgeTransition, ClockNodeKind, ClockNodeRecord,
    ClockRecord, ClockTimingRecord, ClockTreeAnalysisSource, ClockTreeMetaRecord, ClockTreeStage,
    ClockTreeStatus, GeometryFileHeader, GeometryFileKind, InstanceRecord, OwnerRef,
    CLOCK_TIMING_ARRIVAL_VALID, CLOCK_TIMING_PREDECESSOR_VALID, CLOCK_TIMING_SLEW_VALID,
    CLOCK_TREE_SCHEMA_VERSION, GEOMETRY_SCHEMA_VERSION, GEOMETRY_SCHEMA_VERSION_V2,
};

use crate::{table::TableBytes, GeometryManifest, GeometrySnapshot, Table};

/// A clock node binds to a flat owner or, in v2, an instance after the flat owner table.
#[derive(Clone, Copy, Debug)]
pub enum ClockTreeOwner<'a> {
    Owner(&'a OwnerRef),
    Instance(&'a InstanceRecord),
}

impl GeometrySnapshot {
    /// Resolve a clock-tree virtual owner index. `u32::MAX` denotes an unbound node.
    pub fn clock_tree_owner(&self, owner_index: u32) -> Option<ClockTreeOwner<'_>> {
        if owner_index == u32::MAX {
            return None;
        }
        let index = owner_index as usize;
        let owners = self.owners();
        if let Some(owner) = owners.get(index) {
            return Some(ClockTreeOwner::Owner(owner));
        }
        self.instances()
            .get(index - owners.len())
            .map(ClockTreeOwner::Instance)
    }
}

#[derive(Clone, Debug, Default)]
pub struct ClockTreeSnapshot {
    pub meta: ClockTreeMetaRecord,
    pub clocks: Vec<ClockRecord>,
    pub nodes: Vec<ClockNodeRecord>,
    pub edges: Vec<ClockEdgeRecord>,
    pub timing: Vec<ClockTimingRecord>,
    pub roots: Vec<u32>,
    pub strings: Vec<u8>,
}

impl ClockTreeSnapshot {
    pub fn stage(&self) -> Option<ClockTreeStage> {
        ClockTreeStage::from_raw(self.meta.stage)
    }

    pub fn status(&self) -> Option<ClockTreeStatus> {
        ClockTreeStatus::from_raw(self.meta.status)
    }

    pub fn analysis_source(&self) -> Option<ClockTreeAnalysisSource> {
        ClockTreeAnalysisSource::from_raw(self.meta.analysis_source)
    }

    pub fn string(&self, offset: u32, size: u32) -> Option<&str> {
        let begin = offset as usize;
        let end = begin.checked_add(size as usize)?;
        std::str::from_utf8(self.strings.get(begin..end)?).ok()
    }

    pub fn clock_name(&self, clock: &ClockRecord) -> Option<&str> {
        self.string(clock.name_offset, clock.name_size)
    }

    pub fn node_instance(&self, node: &ClockNodeRecord) -> Option<&str> {
        self.string(node.instance_offset, node.instance_size)
    }

    pub fn node_pin(&self, node: &ClockNodeRecord) -> Option<&str> {
        self.string(node.pin_offset, node.pin_size)
    }

    pub fn node_master(&self, node: &ClockNodeRecord) -> Option<&str> {
        self.string(node.master_offset, node.master_size)
    }
}

pub(crate) enum ClockTreeRead {
    Absent,
    Available(Box<ClockTreeSnapshot>),
    Invalid(String),
}

pub(crate) fn load(manifest: &GeometryManifest) -> ClockTreeRead {
    match read_snapshot(manifest) {
        Ok(None) => ClockTreeRead::Absent,
        Ok(Some(snapshot)) => ClockTreeRead::Available(Box::new(snapshot)),
        Err(error) => ClockTreeRead::Invalid(format!("{error:#}")),
    }
}

struct ClockTreeFiles<'a> {
    meta: &'a Path,
    nodes: &'a Path,
    edges: &'a Path,
    timing: &'a Path,
    strings: &'a Path,
    owner_limit: u64,
}

fn validate_manifest_and_epoch(manifest: &GeometryManifest) -> Result<Option<ClockTreeFiles<'_>>> {
    if let Some(error) = &manifest.clock_tree_error {
        bail!("{error}");
    }
    let (Some(meta), Some(nodes), Some(edges), Some(timing), Some(strings)) = (
        manifest.clock_tree_meta.as_deref(),
        manifest.clock_tree_nodes.as_deref(),
        manifest.clock_tree_edges.as_deref(),
        manifest.clock_tree_timing.as_deref(),
        manifest.clock_tree_strings.as_deref(),
    ) else {
        if manifest.clock_tree_schema_version.is_none()
            && manifest.clock_tree_side_files().next().is_none()
        {
            return Ok(None);
        }
        bail!("clock-tree manifest extension is incomplete");
    };
    if manifest.clock_tree_schema_version != Some(CLOCK_TREE_SCHEMA_VERSION) {
        bail!("unsupported clock-tree manifest schema version");
    }
    let version = manifest.schema_version;
    let owner_limit = match version {
        GEOMETRY_SCHEMA_VERSION => manifest.owner_count,
        GEOMETRY_SCHEMA_VERSION_V2 => manifest
            .owner_count
            .checked_add(manifest.instance_count.context("missing instance_count")?)
            .context("clock-tree virtual owner count overflow")?,
        _ => bail!("unsupported geometry schema version {version}"),
    };
    for path in [nodes, edges, timing, strings] {
        if path.parent() != meta.parent() {
            bail!("clock-tree files do not belong to one epoch");
        }
    }
    Ok(Some(ClockTreeFiles {
        meta,
        nodes,
        edges,
        timing,
        strings,
        owner_limit,
    }))
}

pub(super) fn read_summary(manifest: &GeometryManifest) -> Result<Option<ClockTreeMetaRecord>> {
    let Some(files) = validate_manifest_and_epoch(manifest)? else {
        return Ok(None);
    };
    let version = manifest.schema_version;
    let (header, bytes) = TableBytes::open(files.meta, GeometryFileKind::ClockTreeMeta, version)?;
    let meta = parse_meta_payload(&header, bytes.payload())?.meta;
    use GeometryFileKind::{ClockTreeEdges, ClockTreeNodes, ClockTreeStrings, ClockTreeTiming};
    for (path, kind, size, count) in [
        (
            files.nodes,
            ClockTreeNodes,
            size_of::<ClockNodeRecord>(),
            meta.node_count,
        ),
        (
            files.edges,
            ClockTreeEdges,
            size_of::<ClockEdgeRecord>(),
            meta.edge_count,
        ),
        (
            files.timing,
            ClockTreeTiming,
            size_of::<ClockTimingRecord>(),
            meta.timing_count,
        ),
        (
            files.strings,
            ClockTreeStrings,
            size_of::<u8>(),
            meta.string_size,
        ),
    ] {
        TableBytes::inspect_header(path, kind, version, size, count)?;
    }
    Ok(Some(meta))
}

fn read_snapshot(manifest: &GeometryManifest) -> Result<Option<ClockTreeSnapshot>> {
    let Some(files) = validate_manifest_and_epoch(manifest)? else {
        return Ok(None);
    };
    let version = manifest.schema_version;
    let ((header, bytes), nodes, edges, timing, strings) = parallel_reads!(
        meta = TableBytes::open(files.meta, GeometryFileKind::ClockTreeMeta, version),
        nodes =
            Table::<ClockNodeRecord>::open(files.nodes, GeometryFileKind::ClockTreeNodes, version),
        edges =
            Table::<ClockEdgeRecord>::open(files.edges, GeometryFileKind::ClockTreeEdges, version),
        timing = Table::<ClockTimingRecord>::open(
            files.timing,
            GeometryFileKind::ClockTreeTiming,
            version
        ),
        strings = Table::<u8>::open(files.strings, GeometryFileKind::ClockTreeStrings, version),
    )
    .context("invalid clock-tree header or payload")?;
    let MetaPayload {
        meta,
        clocks,
        roots,
    } = parse_meta_payload(&header, bytes.payload())?;
    if nodes.header.record_count != meta.node_count
        || edges.header.record_count != meta.edge_count
        || timing.header.record_count != meta.timing_count
        || strings.header.record_count != meta.string_size
    {
        bail!("invalid clock-tree table counts");
    }

    let snapshot = ClockTreeSnapshot {
        meta,
        clocks: cast_records(clocks)?,
        nodes: nodes.records().to_vec(),
        edges: edges.records().to_vec(),
        timing: timing.records().to_vec(),
        roots: cast_records(roots)?,
        strings: strings.records().to_vec(),
    };
    validate(&snapshot, files.owner_limit)?;
    Ok(Some(snapshot))
}

// The mixed metadata table stores clocks and roots after the fixed record.
// Keep both ranges borrowed so summary reads never materialize those vectors.
struct MetaPayload<'a> {
    meta: ClockTreeMetaRecord,
    clocks: &'a [u8],
    roots: &'a [u8],
}

fn parse_meta_payload<'a>(
    meta_header: &GeometryFileHeader,
    meta_payload: &'a [u8],
) -> Result<MetaPayload<'a>> {
    if meta_header.record_size != size_of::<ClockTreeMetaRecord>() as u32
        || meta_header.record_count != 1
    {
        bail!("invalid clock-tree metadata record shape");
    }
    let meta = read_record::<ClockTreeMetaRecord>(meta_payload, 0, "clock-tree metadata")?;
    if meta.schema_version != CLOCK_TREE_SCHEMA_VERSION {
        bail!(
            "unsupported clock-tree schema version {}",
            meta.schema_version
        );
    }
    ClockTreeStage::from_raw(meta.stage).context("invalid clock-tree stage")?;
    ClockTreeStatus::from_raw(meta.status).context("invalid clock-tree status")?;
    ClockTreeAnalysisSource::from_raw(meta.analysis_source)
        .context("invalid clock-tree analysis source")?;

    let clock_bytes = record_bytes::<ClockRecord>(meta.clock_count as usize)?;
    let root_bytes = (meta.root_count as usize)
        .checked_mul(size_of::<u32>())
        .context("clock-tree root byte count overflow")?;
    let expected_meta_payload = size_of::<ClockTreeMetaRecord>()
        .checked_add(clock_bytes)
        .and_then(|value| value.checked_add(root_bytes))
        .context("clock-tree metadata size overflow")?;
    if meta_payload.len() != expected_meta_payload {
        bail!("clock-tree metadata payload length does not match its counts");
    }
    let (clocks, roots) = meta_payload[size_of::<ClockTreeMetaRecord>()..].split_at(clock_bytes);
    Ok(MetaPayload {
        meta,
        clocks,
        roots,
    })
}

fn record_bytes<T>(count: usize) -> Result<usize> {
    count
        .checked_mul(size_of::<T>())
        .context("clock-tree record byte count overflow")
}

fn read_record<T: Pod>(bytes: &[u8], offset: usize, label: &str) -> Result<T> {
    let end = offset
        .checked_add(size_of::<T>())
        .context("clock-tree record offset overflow")?;
    let value = bytes
        .get(offset..end)
        .with_context(|| format!("truncated {label}"))?;
    Ok(bytemuck::pod_read_unaligned::<T>(value))
}

fn cast_records<T: Pod>(bytes: &[u8]) -> Result<Vec<T>> {
    if !bytes.len().is_multiple_of(size_of::<T>()) {
        bail!("clock-tree record payload is not a whole number of records");
    }
    Ok(bytes
        .chunks_exact(size_of::<T>())
        .map(bytemuck::pod_read_unaligned::<T>)
        .collect())
}

fn string_ref<'a>(
    snapshot: &'a ClockTreeSnapshot,
    offset: u32,
    size: u32,
    label: &str,
) -> Result<&'a str> {
    if size == 0 {
        if offset != 0 {
            bail!("{label} has a non-zero offset for an empty string");
        }
        return Ok("");
    }
    let value = snapshot
        .string(offset, size)
        .with_context(|| format!("{label} string reference is out of bounds or not UTF-8"))?;
    Ok(value)
}

fn validate(snapshot: &ClockTreeSnapshot, owner_limit: u64) -> Result<()> {
    let meta = &snapshot.meta;
    string_ref(
        snapshot,
        meta.rc_corner_offset,
        meta.rc_corner_size,
        "RC corner",
    )?;
    string_ref(
        snapshot,
        meta.liberty_corner_offset,
        meta.liberty_corner_size,
        "Liberty corner",
    )?;
    string_ref(
        snapshot,
        meta.diagnostics_offset,
        meta.diagnostics_size,
        "diagnostics",
    )?;
    for root in &snapshot.roots {
        if *root as usize >= snapshot.nodes.len() {
            bail!("clock-tree root references an unknown node");
        }
    }
    for (index, clock) in snapshot.clocks.iter().enumerate() {
        if clock.clock_id as usize != index
            || clock.master_clock_id != u32::MAX
                && clock.master_clock_id as usize >= snapshot.clocks.len()
            || range_invalid(
                clock.root_node_first,
                clock.root_node_count,
                snapshot.roots.len(),
            )
            || range_invalid(clock.node_first, clock.node_count, snapshot.nodes.len())
            || range_invalid(clock.edge_first, clock.edge_count, snapshot.edges.len())
        {
            bail!("clock-tree clock record has invalid identity or bounds");
        }
        string_ref(snapshot, clock.name_offset, clock.name_size, "clock name")?;
        string_ref(
            snapshot,
            clock.diagnostics_offset,
            clock.diagnostics_size,
            "clock diagnostics",
        )?;
    }
    for (index, node) in snapshot.nodes.iter().enumerate() {
        if node.node_id as usize != index || node.clock_id as usize >= snapshot.clocks.len() {
            bail!("clock-tree node record has invalid identity or clock");
        }
        ClockNodeKind::from_raw(node.kind).context("invalid clock-tree node kind")?;
        if node.owner_index != u32::MAX && node.owner_index as u64 >= owner_limit {
            bail!("clock-tree node owner index is out of bounds");
        }
        string_ref(
            snapshot,
            node.instance_offset,
            node.instance_size,
            "instance",
        )?;
        string_ref(snapshot, node.pin_offset, node.pin_size, "pin")?;
        string_ref(snapshot, node.master_offset, node.master_size, "master")?;
    }
    for (index, edge) in snapshot.edges.iter().enumerate() {
        if edge.edge_id as usize != index
            || edge.from_node as usize >= snapshot.nodes.len()
            || edge.to_node as usize >= snapshot.nodes.len()
            || edge.from_node == edge.to_node
        {
            bail!("clock-tree edge record has invalid identity or node reference");
        }
        ClockEdgeKind::from_raw(edge.kind).context("invalid clock-tree edge kind")?;
        ClockEdgeTransition::from_raw(edge.polarity).context("invalid clock-tree edge polarity")?;
        string_ref(snapshot, edge.net_offset, edge.net_size, "net")?;
        string_ref(snapshot, edge.cell_offset, edge.cell_size, "cell")?;
    }
    for timing in &snapshot.timing {
        if timing.node_id as usize >= snapshot.nodes.len()
            || timing.predecessor_node != u32::MAX
                && timing.predecessor_node as usize >= snapshot.nodes.len()
        {
            bail!("clock-tree timing record has an invalid node reference");
        }
        ClockEdgeTransition::from_raw(timing.source_edge)
            .context("invalid clock-tree source transition")?;
        ClockEdgeTransition::from_raw(timing.local_edge)
            .context("invalid clock-tree local transition")?;
        if timing.flags
            & !(CLOCK_TIMING_ARRIVAL_VALID
                | CLOCK_TIMING_SLEW_VALID
                | CLOCK_TIMING_PREDECESSOR_VALID)
            != 0
        {
            bail!("clock-tree timing record has unknown flags");
        }
        if timing.flags & CLOCK_TIMING_ARRIVAL_VALID != 0
            && (!timing.arrival_ns.is_finite() || timing.arrival_ns < 0.0)
        {
            bail!("clock-tree timing arrival is invalid");
        }
        if timing.flags & CLOCK_TIMING_SLEW_VALID != 0
            && (!timing.slew_ns.is_finite() || timing.slew_ns < 0.0)
        {
            bail!("clock-tree timing slew is invalid");
        }
        string_ref(
            snapshot,
            timing.scenario_offset,
            timing.scenario_size,
            "timing scenario",
        )?;
    }
    Ok(())
}

fn range_invalid(first: u32, count: u32, len: usize) -> bool {
    (first as usize)
        .checked_add(count as usize)
        .is_none_or(|end| end > len)
}
