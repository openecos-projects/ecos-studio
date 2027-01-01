use chipgeom_format::{
    ClockEdgeKind, ClockNodeKind, CLOCK_NODE_OWNER_VALID, CLOCK_NODE_SINK,
    CLOCK_TIMING_ARRIVAL_VALID, CLOCK_TIMING_SLEW_VALID,
};
use chipgeom_reader::ClockTreeSnapshot;

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct ClockTopologyNode {
        sink: bool,
        buffer_output: bool,
        has_arrival: bool,
        arrival_ns: f64,
    }

    struct ClockTopologyEdge {
        from: usize,
        to: usize,
    }

    #[derive(Default)]
    struct ClockTopologyStats {
        sink_count: usize,
        valid_sink_count: usize,
        earliest_ns: f64,
        earliest_node: usize,
        latest_ns: f64,
        latest_node: usize,
        min_buffers: usize,
        max_buffers: usize,
        issue_count: usize,
        exact: bool,
    }

    struct ClockTopologyRow {
        children: Vec<usize>,
        parents: Vec<usize>,
        depth: usize,
        stats: ClockTopologyStats,
    }

    struct ClockTopology {
        rows: Vec<ClockTopologyRow>,
        summary: ClockTopologyStats,
        cyclic: bool,
    }

    struct ClockStageNode {
        id: u32,
        sink: bool,
        buffer_output: bool,
        has_owner: bool,
        owner: u32,
        instance: String,
    }

    struct ClockStageTiming {
        node: u32,
        has_arrival: bool,
        arrival_ns: f64,
        has_slew: bool,
        slew_ns: f64,
    }

    struct ClockStageStats {
        sinks: usize,
        buffers: usize,
        arrivals: Vec<f64>,
        min_arrival_ns: f64,
        max_arrival_ns: f64,
        skew_ns: f64,
        has_slew: bool,
        max_slew_ns: f64,
    }

    struct ClockRouteEdge {
        from: u32,
        to: u32,
        net: bool,
    }

    struct ClockRouteDepth {
        node: u32,
        level: u32,
    }

    unsafe extern "C++" {
        include!("clock_topology.h");

        fn analyze_clock_topology(
            nodes: &[ClockTopologyNode],
            edges: &[ClockTopologyEdge],
            roots: &[usize],
        ) -> Result<ClockTopology>;
        fn summarize_clock_stage(
            nodes: &[ClockStageNode],
            timing: &[ClockStageTiming],
        ) -> ClockStageStats;
        fn clock_route_depths(edges: &[ClockRouteEdge], roots: &[u32]) -> Vec<ClockRouteDepth>;
    }
}

pub use ffi::{
    analyze_clock_topology, ClockRouteDepth, ClockStageStats, ClockTopology, ClockTopologyEdge,
    ClockTopologyNode, ClockTopologyStats,
};

pub fn summarize_clock_stage(tree: &ClockTreeSnapshot) -> ClockStageStats {
    let nodes: Vec<_> = tree
        .nodes
        .iter()
        .map(|node| {
            let buffer_output = node.kind == ClockNodeKind::BufferOutput as u8;
            ffi::ClockStageNode {
                id: node.node_id,
                sink: node.flags & CLOCK_NODE_SINK != 0 || node.kind == ClockNodeKind::Sink as u8,
                buffer_output,
                has_owner: node.flags & CLOCK_NODE_OWNER_VALID != 0,
                owner: node.owner_index,
                instance: if buffer_output {
                    tree.node_instance(node).unwrap_or_default().to_owned()
                } else {
                    String::new()
                },
            }
        })
        .collect();
    let timing: Vec<_> = tree
        .timing
        .iter()
        .map(|record| ffi::ClockStageTiming {
            node: record.node_id,
            has_arrival: record.flags & CLOCK_TIMING_ARRIVAL_VALID != 0,
            arrival_ns: record.arrival_ns,
            has_slew: record.flags & CLOCK_TIMING_SLEW_VALID != 0,
            slew_ns: record.slew_ns,
        })
        .collect();
    ffi::summarize_clock_stage(&nodes, &timing)
}

pub fn clock_route_depths(tree: &ClockTreeSnapshot) -> Vec<ClockRouteDepth> {
    let edges: Vec<_> = tree
        .edges
        .iter()
        .filter_map(|edge| {
            let net = match ClockEdgeKind::from_raw(edge.kind)? {
                ClockEdgeKind::Net => true,
                ClockEdgeKind::Cell => false,
                _ => return None,
            };
            Some(ffi::ClockRouteEdge {
                from: edge.from_node,
                to: edge.to_node,
                net,
            })
        })
        .collect();
    ffi::clock_route_depths(&edges, &tree.roots)
}

pub fn decode_clock_tables(
    tables: crate::ReplayClockTables,
) -> anyhow::Result<Option<chipgeom_reader::ClockTreeSnapshot>> {
    if !tables.present {
        return Ok(None);
    }
    fn rows<T: bytemuck::Pod>(bytes: &[u8]) -> anyhow::Result<Vec<T>> {
        let size = size_of::<T>();
        anyhow::ensure!(
            bytes.len().is_multiple_of(size),
            "invalid native clock record size"
        );
        Ok(bytes
            .chunks_exact(size)
            .map(bytemuck::pod_read_unaligned)
            .collect())
    }
    Ok(Some(chipgeom_reader::ClockTreeSnapshot {
        meta: bytemuck::try_pod_read_unaligned(&tables.meta)
            .map_err(|error| anyhow::anyhow!("invalid native clock metadata: {error}"))?,
        clocks: rows(&tables.clocks)?,
        roots: rows(&tables.roots)?,
        nodes: rows(&tables.nodes)?,
        edges: rows(&tables.edges)?,
        timing: rows(&tables.timing)?,
        strings: tables.strings,
    }))
}

pub fn read_companion_clock_tree(
    manifest: &chipgeom_reader::GeometryManifest,
) -> anyhow::Result<Option<chipgeom_reader::ClockTreeSnapshot>> {
    if let Some(error) = &manifest.clock_tree_error {
        anyhow::bail!("{error}");
    }
    let paths = manifest.clock_tree_side_files().collect::<Vec<_>>();
    if paths.is_empty() {
        return Ok(None);
    }
    anyhow::ensure!(
        manifest.clock_tree_schema_version == Some(chipgeom_format::CLOCK_TREE_SCHEMA_VERSION),
        "unsupported clock-tree manifest schema version"
    );
    let tree = decode_clock_tables(crate::read_legacy_clock_tables(&paths)?)?;
    if let Some(tree) = &tree {
        chipgeom_reader::validate_clock_tree(tree, manifest.owner_count)?;
    }
    Ok(tree)
}
