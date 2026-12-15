//! Recorded clock stage comparison shared by the telemetry drawer and both canvases.
use super::{
    clock::ClockOverlay,
    data::{Catalog, Recording},
    ReplayApp,
};
use chip_view_backend::clock_topology::{clock_route_depths, summarize_clock_stage};
use chipgeom_format::ClockTreeStage;
use chipgeom_reader::ClockTreeSnapshot;
use egui::{Color32, Painter, Pos2};
use std::{collections::BTreeSet, sync::mpsc, time::Duration};

#[path = "clock_evolution_card.rs"]
mod card;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum ClockStageKind {
    PreCts,
    PostCts,
    PostRoute,
}

impl ClockStageKind {
    fn from_snapshot(tree: &ClockTreeSnapshot) -> Option<Self> {
        match tree.stage()? {
            ClockTreeStage::PostFloorplan => Some(Self::PreCts),
            ClockTreeStage::Cts => Some(Self::PostCts),
            ClockTreeStage::Filler => Some(Self::PostRoute),
            ClockTreeStage::Unknown => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::PreCts => "Pre-CTS",
            Self::PostCts => "Post-CTS",
            Self::PostRoute => "Post-Route",
        }
    }

    fn card_color(self) -> Color32 {
        match self {
            Self::PreCts => super::console_style::violet(),
            Self::PostCts | Self::PostRoute => self.color(),
        }
    }

    fn color(self) -> Color32 {
        match self {
            Self::PreCts => Color32::from_rgb(172, 138, 224),
            Self::PostCts => super::console_style::cyan(),
            Self::PostRoute => super::console_style::emerald(),
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum ClockCompareView {
    #[default]
    Auto,
    PreCts,
    PostCts,
    PostRoute,
}

impl From<ClockStageKind> for ClockCompareView {
    fn from(kind: ClockStageKind) -> Self {
        match kind {
            ClockStageKind::PreCts => Self::PreCts,
            ClockStageKind::PostCts => Self::PostCts,
            ClockStageKind::PostRoute => Self::PostRoute,
        }
    }
}

pub(super) struct ClockStageSummary {
    pub kind: ClockStageKind,
    pub step_index: usize,
    pub label: &'static str,
    pub sinks: usize,
    pub buffers: usize,
    pub max_level: u32,
    pub min_arrival_ns: Option<f64>,
    pub max_arrival_ns: Option<f64>,
    pub skew_ns: Option<f64>,
    pub max_slew_ns: Option<f64>,
    pub sink_arrivals_ns: Vec<f64>,
    flyline_overlay: Option<ClockOverlay>,
    attempt: String,
    publication: Option<chip_view_backend::replay_frames::ReplayPublication>,
}

impl ClockStageSummary {
    fn from_snapshot(tree: &ClockTreeSnapshot, step_index: usize, attempt: String) -> Option<Self> {
        let kind = ClockStageKind::from_snapshot(tree)?;
        let stats = summarize_clock_stage(tree);
        let has_arrival = !stats.arrivals.is_empty();
        Some(Self {
            kind,
            step_index,
            label: kind.label(),
            sinks: stats.sinks,
            buffers: stats.buffers,
            max_level: clock_route_depths(tree)
                .into_iter()
                .map(|depth| depth.level)
                .max()
                .unwrap_or(0),
            min_arrival_ns: has_arrival.then_some(stats.min_arrival_ns),
            max_arrival_ns: has_arrival.then_some(stats.max_arrival_ns),
            skew_ns: has_arrival.then_some(stats.skew_ns),
            max_slew_ns: stats.has_slew.then_some(stats.max_slew_ns),
            sink_arrivals_ns: stats.arrivals,
            flyline_overlay: (kind != ClockStageKind::PostRoute)
                .then(|| ClockOverlay::from_flylines(tree)),
            attempt,
            publication: None,
        })
    }
}

const BIN_COUNT: usize = 24;

struct Histogram {
    min_ns: f64,
    max_ns: f64,
    series: Vec<(ClockStageKind, [usize; BIN_COUNT])>,
}

impl Histogram {
    fn new(stages: &[ClockStageSummary]) -> Option<Self> {
        let min_ns = stages
            .iter()
            .filter_map(|s| s.min_arrival_ns)
            .reduce(f64::min)?;
        let max_ns = stages
            .iter()
            .filter_map(|s| s.max_arrival_ns)
            .reduce(f64::max)?;
        let span = max_ns - min_ns;
        let series = stages
            .iter()
            .filter(|s| !s.sink_arrivals_ns.is_empty())
            .map(|stage| {
                let mut bins = [0; BIN_COUNT];
                for &arrival in &stage.sink_arrivals_ns {
                    let index = if span > 0.0 {
                        (((arrival - min_ns) / span * BIN_COUNT as f64) as usize).min(BIN_COUNT - 1)
                    } else {
                        BIN_COUNT / 2
                    };
                    bins[index] += 1;
                }
                (stage.kind, bins)
            })
            .collect();
        Some(Self {
            min_ns,
            max_ns,
            series,
        })
    }
}

#[derive(Default)]
struct Comparison {
    stages: Vec<ClockStageSummary>,
    histograms: Vec<Option<Histogram>>,
}

impl Comparison {
    fn new(stages: Vec<ClockStageSummary>) -> Self {
        let histograms = (1..=stages.len())
            .map(|count| Histogram::new(&stages[..count]))
            .collect();
        Self { stages, histograms }
    }

    fn reached(&self, step: usize) -> &[ClockStageSummary] {
        &self.stages[..self
            .stages
            .partition_point(|stage| stage.step_index <= step)]
    }
}

#[derive(Default)]
pub(super) struct ClockEvolution {
    comparison: Comparison,
    receiver: Option<mpsc::Receiver<Comparison>>,
}

impl ClockEvolution {
    pub(super) fn load_async(catalog: &Catalog) -> Self {
        let workspace = catalog.workspace.clone();
        let inputs: Vec<_> = catalog
            .steps
            .iter()
            .enumerate()
            .filter_map(|(index, step)| {
                if matches!(
                    super::step_kind(&step.name).as_str(),
                    "postfloorplan" | "cts" | "filler"
                ) {
                    step.manifest.clone().map(|path| (index, path))
                } else {
                    None
                }
            })
            .collect();
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || {
            let mut stages = Vec::new();
            let mut kinds = BTreeSet::new();
            for (index, path) in inputs {
                let Ok(record) = Recording::open(&workspace, &path) else {
                    continue;
                };
                let Ok(Some(tree)) = record.clock_tree() else {
                    continue;
                };
                if record.check_current().is_err() {
                    continue;
                }
                if let Some(mut summary) =
                    ClockStageSummary::from_snapshot(&tree, index, record.manifest.attempt_id)
                        .filter(|summary| kinds.insert(summary.kind))
                {
                    summary.publication = Some(record.publication);
                    stages.push(summary);
                }
            }
            let _ = sender.send(Comparison::new(stages));
        });
        Self {
            receiver: Some(receiver),
            ..Self::default()
        }
    }

    pub(super) fn poll(&mut self, ctx: &egui::Context) {
        let Some(receiver) = &self.receiver else {
            return;
        };
        match receiver.try_recv() {
            Ok(comparison) => {
                self.comparison = comparison;
                self.receiver = None;
                ctx.request_repaint();
            }
            Err(mpsc::TryRecvError::Empty) => ctx.request_repaint_after(Duration::from_millis(50)),
            Err(mpsc::TryRecvError::Disconnected) => self.receiver = None,
        }
    }
}

impl ReplayApp {
    fn clock_stages(&self) -> &[ClockStageSummary] {
        let reached = self.clock_evolution.comparison.reached(self.step);
        let valid = reached
            .iter()
            .take_while(|stage| {
                self.plans.get(stage.step_index).is_some_and(|plan| {
                    plan.attempt_id.as_deref() == Some(stage.attempt.as_str())
                        && plan.publication == stage.publication
                })
            })
            .count();
        &reached[..valid]
    }

    pub(super) fn paint_clock_evolution(
        &self,
        painter: &Painter,
        project: impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
    ) {
        let Some(progress) = self.clock_progress() else {
            return;
        };
        let stages = self.clock_stages();
        let overlay = |kind| {
            stages
                .iter()
                .find(|s| s.kind == kind)
                .and_then(|s| s.flyline_overlay.as_ref())
        };
        match self.clock_compare_view {
            ClockCompareView::PreCts => {
                if let Some(pre) = overlay(ClockStageKind::PreCts) {
                    pre.paint_tinted(
                        painter,
                        project,
                        1.0,
                        Some(ClockStageKind::PreCts.color()),
                        1.0,
                    );
                }
            }
            ClockCompareView::PostCts => {
                if let Some(post) = overlay(ClockStageKind::PostCts) {
                    post.paint(painter, project, 1.0);
                }
            }
            ClockCompareView::PostRoute => self.clock_overlay.paint(painter, project, 1.0),
            ClockCompareView::Auto if self.maps.selected.is_none() => {
                match super::step_kind(&self.catalog.steps[self.step].name).as_str() {
                    "cts" => {
                        let mut reveal = progress;
                        if let Some(pre) = overlay(ClockStageKind::PreCts) {
                            let fade = 0.55 * (1.0 - ((progress - 0.16) / 0.20).clamp(0.0, 1.0));
                            if fade > 0.0 {
                                pre.paint_tinted(
                                    painter,
                                    &project,
                                    1.0,
                                    Some(Color32::from_rgb(176, 132, 235)),
                                    fade as f32,
                                );
                            }
                            reveal = ((progress - 0.16) / 0.84).clamp(0.0, 1.0);
                        }
                        self.clock_overlay.paint(painter, project, reveal);
                    }
                    "filler" => {
                        if let Some(post) = overlay(ClockStageKind::PostCts) {
                            post.paint_tinted(
                                painter,
                                &project,
                                1.0,
                                Some(Color32::from_rgb(153, 172, 244)),
                                0.20,
                            );
                        }
                        self.clock_overlay.paint(painter, project, progress);
                    }
                    _ => self.clock_overlay.paint(painter, project, progress),
                }
            }
            ClockCompareView::Auto => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chipgeom_format::{
        ClockEdgeKind, ClockEdgeRecord, ClockNodeKind, ClockNodeRecord, ClockTimingRecord,
        CLOCK_TIMING_ARRIVAL_VALID, CLOCK_TIMING_SLEW_VALID,
    };

    fn snapshot(stage: ClockTreeStage) -> ClockTreeSnapshot {
        let node = |id, kind| ClockNodeRecord {
            node_id: id,
            kind: kind as u8,
            ..Default::default()
        };
        let edge = |from_node, to_node, kind| ClockEdgeRecord {
            from_node,
            to_node,
            kind: kind as u8,
            ..Default::default()
        };
        let timing = |node_id, flags, arrival_ns, slew_ns| ClockTimingRecord {
            node_id,
            flags,
            arrival_ns,
            slew_ns,
            ..Default::default()
        };
        ClockTreeSnapshot {
            meta: chipgeom_format::ClockTreeMetaRecord {
                stage: stage as u16,
                ..Default::default()
            },
            nodes: vec![
                node(0, ClockNodeKind::RootPort),
                node(1, ClockNodeKind::BufferInput),
                node(2, ClockNodeKind::BufferOutput),
                node(3, ClockNodeKind::Sink),
                node(4, ClockNodeKind::Sink),
            ],
            edges: vec![
                edge(0, 1, ClockEdgeKind::Net),
                edge(1, 2, ClockEdgeKind::Cell),
                edge(2, 3, ClockEdgeKind::Net),
                edge(2, 4, ClockEdgeKind::Net),
            ],
            timing: vec![
                timing(0, CLOCK_TIMING_ARRIVAL_VALID, -5.0, 0.0),
                timing(
                    3,
                    CLOCK_TIMING_ARRIVAL_VALID | CLOCK_TIMING_SLEW_VALID,
                    0.25,
                    0.125,
                ),
                timing(
                    4,
                    CLOCK_TIMING_ARRIVAL_VALID | CLOCK_TIMING_SLEW_VALID,
                    0.75,
                    0.25,
                ),
                timing(4, CLOCK_TIMING_ARRIVAL_VALID, 0.5, 999.0),
                timing(
                    4,
                    CLOCK_TIMING_ARRIVAL_VALID | CLOCK_TIMING_SLEW_VALID,
                    f64::NAN,
                    f64::INFINITY,
                ),
                timing(3, 0, 100.0, 100.0),
            ],
            roots: vec![0],
            ..Default::default()
        }
    }

    #[test]
    fn topology_and_histogram_use_recorded_nodes_edges_and_valid_timing() {
        let tree = snapshot(ClockTreeStage::Cts);
        let stage = ClockStageSummary::from_snapshot(&tree, 7, "a".into()).unwrap();
        assert_eq!((stage.sinks, stage.buffers, stage.max_level), (2, 1, 2));
        assert_eq!(
            (
                stage.min_arrival_ns,
                stage.max_arrival_ns,
                stage.skew_ns,
                stage.max_slew_ns
            ),
            (Some(0.25), Some(0.75), Some(0.5), Some(0.25)),
        );
        assert_eq!(stage.sink_arrivals_ns, [0.25, 0.75, 0.5]);
        let histogram = Histogram::new(&[stage]).unwrap();
        let mut bins = [0; BIN_COUNT];
        bins[0] = 1;
        bins[12] = 1;
        bins[23] = 1;
        assert_eq!(histogram.series, [(ClockStageKind::PostCts, bins)]);
    }

    #[test]
    fn topology_only_stage_exposes_no_arrivals_skew_or_histogram() {
        let mut tree = snapshot(ClockTreeStage::PostFloorplan);
        tree.timing
            .retain(|record| record.node_id == 0 || record.flags == 0);
        let stage = ClockStageSummary::from_snapshot(&tree, 3, "a".into()).unwrap();
        assert_eq!((stage.sinks, stage.buffers, stage.max_level), (2, 1, 2));
        assert_eq!(
            (
                stage.min_arrival_ns,
                stage.max_arrival_ns,
                stage.skew_ns,
                stage.max_slew_ns
            ),
            (None, None, None, None),
        );
        assert!(Histogram::new(&[stage]).is_none());
    }

    #[test]
    fn cts_hides_future_stage_from_the_comparison_and_histogram() {
        let stages = [
            (3, ClockTreeStage::PostFloorplan),
            (7, ClockTreeStage::Cts),
            (11, ClockTreeStage::Filler),
        ]
        .into_iter()
        .map(|(index, stage)| {
            let mut tree = snapshot(stage);
            if stage == ClockTreeStage::Filler {
                tree.timing[1].arrival_ns = 1.5;
            }
            ClockStageSummary::from_snapshot(&tree, index, "a".into()).unwrap()
        })
        .collect();
        let comparison = Comparison::new(stages);
        let reached = |step| {
            comparison
                .reached(step)
                .iter()
                .map(|s| s.kind)
                .collect::<Vec<_>>()
        };
        use ClockStageKind::*;
        assert_eq!(reached(7), [PreCts, PostCts]);
        assert_eq!(reached(11), [PreCts, PostCts, PostRoute]);
        assert_eq!(comparison.histograms[1].as_ref().unwrap().max_ns, 0.75);
        assert_eq!(comparison.histograms[2].as_ref().unwrap().max_ns, 1.5);
    }
}

#[cfg(all(test, target_os = "linux"))]
#[path = "clock_evolution_visual_test.rs"]
mod visual_test;
