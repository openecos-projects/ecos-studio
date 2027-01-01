mod embedded;
mod graph;
mod layout;
mod panel;
pub(crate) mod view_model;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::{mpsc, Arc};

use crate::clock_tree::view_model::{
    ClockEdge, ClockGraphIndex, ClockNode, ClockSubtreeStats, ClockTopology, ClockTreeView,
};
use chip_model::{ClockNodeKind, ClockTreeAnalysisSource, ClockTreeStage, ClockTreeStatus};
use chip_view_backend::clock_topology::{
    analyze_clock_topology, ClockTopologyEdge, ClockTopologyNode, ClockTopologyStats,
};

use layout::TreeRow;

pub(crate) fn build_native_clock_view(
    snapshot: &chipgeom_reader::ClockTreeSnapshot,
) -> anyhow::Result<ClockTreeView> {
    ClockTreeView::build(snapshot)
}

fn native_clock_topology(
    nodes: &[ClockNode],
    edges: &[ClockEdge],
    roots: &[usize],
) -> anyhow::Result<ClockTopology> {
    let inputs = nodes
        .iter()
        .map(|node| ClockTopologyNode {
            sink: node.sink,
            buffer_output: node.kind == ClockNodeKind::BufferOutput,
            has_arrival: node.arrival_ns.is_some(),
            arrival_ns: node.arrival_ns.unwrap_or_default(),
        })
        .collect::<Vec<_>>();
    let links = edges
        .iter()
        .map(|edge| ClockTopologyEdge {
            from: edge.from,
            to: edge.to,
        })
        .collect::<Vec<_>>();
    let data = analyze_clock_topology(&inputs, &links, roots)?;
    let mut topology = ClockTopology {
        children: Vec::with_capacity(nodes.len()),
        parents: Vec::with_capacity(nodes.len()),
        #[cfg(test)]
        depth: Vec::with_capacity(nodes.len()),
        stats: Vec::with_capacity(nodes.len()),
        summary: clock_stats(data.summary),
        cyclic: data.cyclic,
    };
    for row in data.rows {
        topology.children.push(row.children);
        topology.parents.push(row.parents);
        #[cfg(test)]
        topology.depth.push(row.depth);
        topology.stats.push(clock_stats(row.stats));
    }
    Ok(topology)
}

fn clock_stats(stats: ClockTopologyStats) -> ClockSubtreeStats {
    ClockSubtreeStats {
        sink_count: stats.sink_count,
        valid_sink_count: stats.valid_sink_count,
        earliest: (stats.valid_sink_count != 0).then_some((stats.earliest_ns, stats.earliest_node)),
        latest: (stats.valid_sink_count != 0).then_some((stats.latest_ns, stats.latest_node)),
        min_buffers: stats.min_buffers,
        max_buffers: stats.max_buffers,
        issue_count: stats.issue_count,
        exact: stats.exact,
    }
}

pub(crate) enum LayoutTarget {
    Node {
        node: Box<ClockNode>,
        parent_net_names: Vec<String>,
        child_net_names: Vec<String>,
        parent_nodes: Vec<ClockNode>,
        child_nodes: Vec<ClockNode>,
    },
    Net(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ClockTreeSelection {
    pub(crate) clock: usize,
    pub(crate) node: Option<usize>,
}

fn layout_target_for_node(index: &ClockGraphIndex, node_index: usize) -> LayoutTarget {
    let edges = index
        .edges_for_node
        .get(node_index)
        .into_iter()
        .flatten()
        .filter_map(|&edge_index| index.edges.get(edge_index));
    let (parent_net_names, child_net_names) = directed_net_names(edges, node_index);
    let parent_nodes = index
        .parents
        .get(node_index)
        .into_iter()
        .flatten()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|node_index| index.nodes.get(node_index).cloned())
        .collect();
    let child_nodes = index
        .children
        .get(node_index)
        .into_iter()
        .flatten()
        .copied()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|node_index| index.nodes.get(node_index).cloned())
        .collect();
    LayoutTarget::Node {
        node: Box::new(index.nodes[node_index].clone()),
        parent_net_names: parent_net_names.into_iter().map(str::to_string).collect(),
        child_net_names: child_net_names.into_iter().map(str::to_string).collect(),
        parent_nodes,
        child_nodes,
    }
}

fn directed_net_names<'a>(
    edges: impl IntoIterator<Item = &'a ClockEdge>,
    node_index: usize,
) -> (BTreeSet<&'a str>, BTreeSet<&'a str>) {
    let mut parent_net_names = BTreeSet::new();
    let mut child_net_names = BTreeSet::new();
    for edge in edges {
        if edge.net_name.is_empty() {
            continue;
        }
        if edge.to == node_index {
            parent_net_names.insert(edge.net_name.as_str());
        }
        if edge.from == node_index {
            child_net_names.insert(edge.net_name.as_str());
        }
    }
    (parent_net_names, child_net_names)
}

struct ClockData {
    view: ClockTreeView,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct LayoutMatch {
    clock: usize,
    node: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
enum TreeViewMode {
    UnitDelay,
    #[default]
    RealDelay,
}

#[derive(Clone)]
enum ClockSource {
    Native(Arc<chip_view_backend::BackendSession>),
    Companion(Arc<chipgeom_reader::GeometryManifest>),
}

pub(crate) struct ClockTreePanel {
    source: Option<ClockSource>,
    receiver: Option<mpsc::Receiver<Result<ClockData, String>>>,
    data: Option<Arc<ClockData>>,
    error: Option<String>,
    started: bool,
    clock: usize,
    selected: Option<usize>,
    collapsed: HashSet<usize>,
    search: String,
    only_issues: bool,
    rows: Vec<TreeRow>,
    render_rows: Vec<usize>,
    y_bands: Vec<layout::YBand>,
    rows_dirty: bool,
    focus_selected: bool,
    delay_bounds: (f64, f64),
    tree_axis: Option<layout::TreeAxis>,
    view_mode: TreeViewMode,
    zoom: f32,
    pan: egui::Vec2,
    zoom_step: i32,
    center_root_view: bool,
    fit_tree_view: bool,
    open: bool,
    pub(crate) last_layout_selection: Option<u64>,
    pending_layout_matches: Vec<LayoutMatch>,
    pending_layout_choice: usize,
    layout_sync_status: Option<String>,
    location_status: Option<String>,
}

impl ClockTreePanel {
    pub(crate) fn from_session(session: Arc<chip_view_backend::BackendSession>) -> Option<Self> {
        session
            .has_clock_tree()
            .then(|| Self::empty(Some(ClockSource::Native(session))))
    }

    pub(crate) fn from_companion(manifest: Arc<chipgeom_reader::GeometryManifest>) -> Option<Self> {
        (manifest.clock_tree_side_files().next().is_some() || manifest.clock_tree_error.is_some())
            .then(|| Self::empty(Some(ClockSource::Companion(manifest))))
    }

    fn empty(source: Option<ClockSource>) -> Self {
        Self {
            source,
            receiver: None,
            data: None,
            error: None,
            started: false,
            clock: 0,
            selected: None,
            collapsed: HashSet::new(),
            search: String::new(),
            only_issues: false,
            rows: Vec::new(),
            render_rows: Vec::new(),
            y_bands: Vec::new(),
            rows_dirty: true,
            focus_selected: false,
            delay_bounds: (0.0, 1.0),
            tree_axis: None,
            view_mode: TreeViewMode::RealDelay,
            zoom: 1.0,
            pan: egui::Vec2::ZERO,
            zoom_step: 0,
            center_root_view: false,
            fit_tree_view: false,
            open: false,
            last_layout_selection: None,
            pending_layout_matches: Vec::new(),
            pending_layout_choice: 0,
            layout_sync_status: None,
            location_status: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn loaded_node(&mut self, ctx: &egui::Context, pin: &str) -> Option<&ClockNode> {
        self.poll(ctx);
        assert!(self.error.is_none(), "{:?}", self.error);
        self.data
            .as_ref()?
            .view
            .clocks
            .iter()
            .flat_map(|clock| &clock.nodes)
            .find(|node| node.pin_name == pin)
    }

    pub(crate) fn is_open(&self) -> bool {
        self.open
    }

    pub(crate) fn selection_key(&self) -> ClockTreeSelection {
        ClockTreeSelection {
            clock: self.clock,
            node: self.selected,
        }
    }

    pub(crate) fn is_loading(&self) -> bool {
        self.receiver.is_some()
    }

    pub(crate) fn resolve_ipc_target(
        &mut self,
        query: &str,
    ) -> Result<Option<LayoutTarget>, String> {
        let data = self.data.as_ref().ok_or_else(|| {
            self.error
                .clone()
                .unwrap_or_else(|| "Clock-tree data is unavailable".into())
        })?;
        let clocks = &data.view.clocks;
        if clocks.is_empty() {
            return Err("Clock-tree data contains no clocks".into());
        }
        let root = |clock: usize| -> Option<LayoutMatch> {
            let node = *clocks.get(clock)?.roots.first()?;
            Some(LayoutMatch { clock, node })
        };
        let matched = if query.is_empty() || query.eq_ignore_ascii_case("root") {
            (0..clocks.len()).find_map(root)
        } else if let Some(clock) = clocks.iter().position(|index| index.info.name == query) {
            root(clock)
        } else {
            let matches = layout_matches(clocks, &[query.to_owned()]);
            let Some(&matched) = matches.first() else {
                return Ok(Some(LayoutTarget::Net(query.to_owned())));
            };
            Some(matched)
        };
        let target =
            matched.map(|matched| layout_target_for_node(&clocks[matched.clock], matched.node));
        if let Some(matched) = matched {
            self.apply_layout_match(matched);
        }
        Ok(target)
    }

    pub(crate) fn poll(&mut self, ctx: &egui::Context) {
        if !self.started {
            let Some(source) = self.source.clone() else {
                return;
            };
            let (sender, receiver) = mpsc::channel();
            self.receiver = Some(receiver);
            self.started = true;
            let wake = ctx.clone();
            std::thread::spawn(move || {
                let result = (|| -> anyhow::Result<ClockData> {
                    let view = match source {
                        ClockSource::Companion(manifest) => {
                            chip_view_backend::clock_topology::read_companion_clock_tree(&manifest)?
                                .as_ref()
                                .map(build_native_clock_view)
                        }
                        ClockSource::Native(session) => {
                            chip_view_backend::clock_topology::decode_clock_tables(
                                session.clock_tables(),
                            )?
                            .as_ref()
                            .map(build_native_clock_view)
                        }
                    }
                    .transpose()?
                    .ok_or_else(|| anyhow::anyhow!("clock-tree extension is missing"))?;
                    Ok(ClockData { view })
                })()
                .map_err(|error| format!("{error:#}"));
                let _ = sender.send(result);
                wake.request_repaint();
            });
        }
        if let Some(receiver) = &self.receiver {
            match receiver.try_recv() {
                Ok(Ok(data)) => {
                    self.data = Some(Arc::new(data));
                    self.receiver = None;
                    self.reset_clock();
                }
                Ok(Err(error)) => {
                    self.error = Some(error);
                    self.receiver = None;
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.error = Some("clock-tree loader stopped".to_string());
                    self.receiver = None;
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }
    }

    fn reset_clock(&mut self) {
        self.selected = None;
        self.collapsed.clear();
        self.rows_dirty = true;
        self.zoom_step = 0;
        self.center_root_view = false;
        self.fit_tree_view = true;
        self.view_mode = self
            .data
            .as_ref()
            .and_then(|data| data.view.clocks.get(self.clock))
            .map_or(TreeViewMode::UnitDelay, |index| {
                if self
                    .data
                    .as_ref()
                    .is_some_and(|data| data.view.stage != Some(ClockTreeStage::PostFloorplan))
                    && index.timed_node_count > 0
                {
                    TreeViewMode::RealDelay
                } else {
                    TreeViewMode::UnitDelay
                }
            });
    }

    fn select(&mut self, node: usize) {
        let Some(index) = self
            .data
            .as_ref()
            .and_then(|data| data.view.clocks.get(self.clock))
        else {
            return;
        };
        self.selected = Some(node);
        self.focus_selected = true;
        for ancestor in index.path_to(node) {
            self.collapsed.remove(&ancestor);
        }
        self.rows_dirty = true;
    }

    pub(crate) fn select_layout_names(&mut self, names: &[String]) {
        let Some(data) = self.data.clone() else {
            return;
        };
        let matches = layout_matches(&data.view.clocks, names);
        self.pending_layout_matches.clear();
        self.pending_layout_choice = 0;
        match matches.as_slice() {
            [] => {
                self.layout_sync_status =
                    Some("No clock-tree node matches the layout selection.".to_string());
            }
            [matched] => self.apply_layout_match(*matched),
            _ => {
                self.layout_sync_status = Some(format!(
                    "The layout selection maps to {} clock-tree nodes. Choose one to synchronize.",
                    matches.len()
                ));
                self.pending_layout_matches = matches;
            }
        }
    }

    fn apply_layout_match(&mut self, matched: LayoutMatch) {
        let label = self.data.as_ref().and_then(|data| {
            let clock = data.view.clocks.get(matched.clock)?;
            let node = clock.nodes.get(matched.node)?;
            Some(format!("{} · {}", clock.info.name, node.name))
        });
        let Some(label) = label else {
            return;
        };
        if self.clock != matched.clock {
            self.clock = matched.clock;
            self.reset_clock();
        }
        self.select(matched.node);
        self.search.clear();
        self.only_issues = false;
        self.pending_layout_matches.clear();
        self.pending_layout_choice = 0;
        self.layout_sync_status = Some(format!("Selected {label} from the layout selection."));
    }

    pub(crate) fn set_location_status(&mut self, status: Option<String>) {
        self.location_status = status;
    }

    pub(crate) fn sync_layout_selection(&mut self, selection: Option<u64>, names: &[String]) {
        if self.data.is_none() || self.last_layout_selection == selection {
            return;
        }
        self.last_layout_selection = selection;
        if selection.is_some() {
            self.select_layout_names(names);
        }
    }
}

fn layout_candidates_for_clock(
    by_name: &HashMap<String, Vec<usize>>,
    by_instance: &HashMap<String, Vec<usize>>,
    by_net: &HashMap<String, Vec<usize>>,
    names: &[String],
) -> Vec<usize> {
    let mut found = Vec::new();
    for name in names {
        for lookup in [by_name, by_instance, by_net] {
            if let Some(nodes) = lookup.get(name) {
                found.extend(nodes.iter().copied());
            }
        }
    }
    found.sort_unstable();
    found.dedup();
    found
}

fn layout_matches_from_candidates(
    per_clock: impl IntoIterator<Item = (usize, Vec<usize>)>,
) -> Vec<LayoutMatch> {
    let mut matches = Vec::new();
    for (clock, nodes) in per_clock {
        for node in nodes {
            let matched = LayoutMatch { clock, node };
            if !matches.contains(&matched) {
                matches.push(matched);
            }
        }
    }
    matches.sort_unstable_by_key(|matched| (matched.clock, matched.node));
    matches
}

fn layout_matches(
    clocks: &[crate::clock_tree::view_model::ClockGraphIndex],
    names: &[String],
) -> Vec<LayoutMatch> {
    layout_matches_from_candidates(clocks.iter().enumerate().map(|(clock, index)| {
        let nodes =
            layout_candidates_for_clock(&index.by_name, &index.by_instance, &index.by_net, names);
        (clock, nodes)
    }))
}

fn measurement(value: Option<f64>, unit: &str) -> String {
    value.map_or_else(
        || "unavailable".to_string(),
        |value| {
            if unit.is_empty() {
                format!("{value:.4}")
            } else {
                format!("{value:.4} {unit}")
            }
        },
    )
}

fn stage_label(stage: Option<ClockTreeStage>) -> &'static str {
    match stage {
        Some(ClockTreeStage::PostFloorplan) => "postFloorplan",
        Some(ClockTreeStage::Cts) => "CTS",
        Some(ClockTreeStage::Filler) => "filler",
        _ => "unknown",
    }
}

fn status_label(status: Option<ClockTreeStatus>) -> &'static str {
    match status {
        Some(ClockTreeStatus::Unavailable) => "unavailable",
        Some(ClockTreeStatus::NoClocks) => "no clocks",
        Some(ClockTreeStatus::TopologyOnly) => "topology only",
        Some(ClockTreeStatus::PartialTiming) => "partial timing",
        Some(ClockTreeStatus::CompleteTiming) => "complete timing",
        None => "unknown",
    }
}

fn analysis_label(source: Option<ClockTreeAnalysisSource>) -> &'static str {
    match source {
        Some(ClockTreeAnalysisSource::CtsFastSta) => "CTS FastSTA",
        Some(ClockTreeAnalysisSource::IstaTypical) => "iSTA TYPICAL",
        _ => "none",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edge(from: usize, to: usize, net_name: &str) -> ClockEdge {
        ClockEdge {
            from,
            to,
            kind: Default::default(),
            polarity: Default::default(),
            net_name: net_name.to_string(),
            cell_name: String::new(),
            object_ref: 0,
        }
    }

    fn lookup(entries: &[(&str, &[usize])]) -> HashMap<String, Vec<usize>> {
        entries
            .iter()
            .map(|(name, nodes)| ((*name).to_string(), nodes.to_vec()))
            .collect()
    }

    #[test]
    fn layout_candidates_merge_name_instance_and_net_without_duplicates() {
        let by_name = lookup(&[("u1/CK", &[3])]);
        let by_instance = lookup(&[("u1", &[3, 4])]);
        let by_net = lookup(&[("clk", &[0, 3])]);
        let names = vec!["u1/CK".to_string(), "u1".to_string(), "clk".to_string()];

        assert_eq!(
            layout_candidates_for_clock(&by_name, &by_instance, &by_net, &names),
            vec![0, 3, 4]
        );
    }

    #[test]
    fn layout_matches_keep_every_clock_in_stable_order() {
        let matches =
            layout_matches_from_candidates(vec![(1, vec![2, 2]), (0, vec![5]), (1, vec![1])]);

        assert_eq!(
            matches,
            vec![
                LayoutMatch { clock: 0, node: 5 },
                LayoutMatch { clock: 1, node: 1 },
                LayoutMatch { clock: 1, node: 2 },
            ]
        );
    }

    #[test]
    fn layout_candidates_return_empty_without_a_match() {
        let empty = HashMap::new();
        assert!(
            layout_candidates_for_clock(&empty, &empty, &empty, &["missing".to_string()])
                .is_empty()
        );
    }

    #[test]
    fn directed_net_names_split_parent_and_child_edges() {
        let edges = [
            edge(0, 1, "parent_net_a"),
            edge(3, 1, "parent_net_b"),
            edge(1, 2, "child_net"),
            edge(1, 4, ""),
        ];

        let (parents, children) = directed_net_names(edges.iter(), 1);

        assert_eq!(parents, BTreeSet::from(["parent_net_a", "parent_net_b"]));
        assert_eq!(children, BTreeSet::from(["child_net"]));
    }
}
