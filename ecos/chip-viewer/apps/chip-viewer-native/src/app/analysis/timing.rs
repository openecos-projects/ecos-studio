use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use chip_view_db::{ChipViewDb, ResolvedPrimitive};
use chipgeom_format::{OwnerType, Rect32, ShapeId};
use eframe::egui;

use crate::timing::{TimingAnalysis, TimingAnalysisType, TimingPath, TimingStage};
use crate::timing_route::Shape as TimingRouteShape;

use super::{
    contextual_map_focus_bbox, ecos_border, ecos_text_primary, ecos_text_secondary, ecos_warning,
    info_panel_label, paint_shape_overlay, section_heading, world_to_screen_point, FocusTransition,
    LoadedViewer, PendingFocus,
};

#[path = "timing_detail.rs"]
mod timing_detail;
#[path = "timing_labels.rs"]
mod timing_labels;

const MAX_ROUTED_TIMING_SHAPES: usize = 20_000;
const MAX_ROUTED_TIMING_SHAPES_PER_NET: usize = 4_096;
const TIMING_ANCHOR_TOLERANCE_DBU: i32 = 2;
const MAX_START_END_PREVIEW_CHARS: usize = 64;
const TIMELINE_GRAPH_HEIGHT: f32 = 132.0;
const TIMELINE_Y_AXIS_WIDTH: f32 = 58.0;
const TIMELINE_STAGE_SPACING: f32 = 22.0;
const TIMELINE_HORIZONTAL_PADDING: f32 = 28.0;
const TIMELINE_VERTICAL_PADDING: f32 = 12.0;
const TIMELINE_AXIS_LABEL_HEIGHT: f32 = 24.0;
const SIMPLIFIED_TIMING_COLOR: egui::Color32 = egui::Color32::from_rgb(64, 205, 255);
const START_PIN_COLOR: egui::Color32 = egui::Color32::from_rgb(74, 222, 128);
const END_PIN_COLOR: egui::Color32 = egui::Color32::from_rgb(255, 92, 203);
const STAGE_PIN_COLOR: egui::Color32 = egui::Color32::from_rgb(255, 209, 102);
const SELECTED_PIN_COLOR: egui::Color32 = egui::Color32::WHITE;
const SELECTED_PIN_RING_COLOR: egui::Color32 = egui::Color32::from_rgb(255, 224, 102);
const MAX_DELAY_COLOR: egui::Color32 = egui::Color32::from_rgb(255, 224, 102);
const NEGATIVE_DELAY_COLOR: egui::Color32 = egui::Color32::from_rgb(255, 92, 203);
const HIGHLIGHTED_ROUTE_COLOR: egui::Color32 = egui::Color32::from_rgb(183, 148, 255);
const HIGHLIGHTED_CONNECTION_COLOR: egui::Color32 = egui::Color32::from_rgb(255, 176, 72);
const LAUNCH_CLOCK_COLOR: egui::Color32 = egui::Color32::from_rgb(56, 189, 248);
const CAPTURE_CLOCK_COLOR: egui::Color32 = egui::Color32::from_rgb(244, 114, 182);
const TIMING_NET_OWNER_TYPES: [OwnerType; 3] = [
    OwnerType::NetWireSegment,
    OwnerType::SpecialWireSegment,
    OwnerType::Via,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TimingViewFilter {
    All,
    Setup,
    Hold,
}

impl TimingViewFilter {
    fn label(self) -> &'static str {
        match self {
            Self::All => "All",
            Self::Setup => "Setup",
            Self::Hold => "Hold",
        }
    }

    fn analysis_type(self) -> Option<TimingAnalysisType> {
        match self {
            Self::All => None,
            Self::Setup => Some(TimingAnalysisType::Setup),
            Self::Hold => Some(TimingAnalysisType::Hold),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TimingOverlayMode {
    Routed,
    Simplified,
    Both,
}

impl TimingOverlayMode {
    fn label(self) -> &'static str {
        match self {
            Self::Routed => "Routed",
            Self::Simplified => "Simplified",
            Self::Both => "Both",
        }
    }
}

#[derive(Clone, Debug, Default)]
struct TimingStageGeometry {
    anchor_bbox: Option<Rect32>,
    pin_shapes: Vec<TimingRouteShape>,
    wire_shape_ids: Vec<ShapeId>,
    wire_bbox: Option<Rect32>,
}

impl TimingStageGeometry {
    fn new(anchor_bbox: Option<Rect32>, pins: Vec<ResolvedPrimitive>) -> Self {
        let pin_shapes = pins
            .into_iter()
            .map(|mut pin| {
                pin.bbox = expanded_timing_anchor(pin.bbox);
                TimingRouteShape::from(pin)
            })
            .collect();
        Self {
            anchor_bbox,
            pin_shapes,
            ..Self::default()
        }
    }
}

#[derive(Clone, Debug, Default)]
struct TimingClockEndpointGeometry {
    anchor_bbox: Option<Rect32>,
    pin_label: Option<String>,
    source_bbox: Option<Rect32>,
    source_pin_label: Option<String>,
    virtual_clock: bool,
}

#[derive(Clone, Debug, Default)]
struct TimingClockPathGeometry {
    stages: Vec<TimingStageGeometry>,
    wire_shape_ids: Vec<ShapeId>,
    bbox: Option<Rect32>,
    missing_net_count: usize,
    untrimmed_net_count: usize,
}

#[derive(Clone, Debug, Default)]
struct TimingPathGeometry {
    stages: Vec<TimingStageGeometry>,
    wire_shape_ids: Vec<ShapeId>,
    launch_clock: TimingClockEndpointGeometry,
    capture_clock: TimingClockEndpointGeometry,
    launch_clock_path: TimingClockPathGeometry,
    capture_clock_path: TimingClockPathGeometry,
    bbox: Option<Rect32>,
    missing_anchor_count: usize,
    missing_net_count: usize,
    untrimmed_net_count: usize,
    net_count: usize,
    truncated_routed_shapes: bool,
}

fn timing_route_parts<'a>(
    db: &'a ChipViewDb,
    ids: &'a [ShapeId],
) -> impl Iterator<Item = ResolvedPrimitive> + 'a {
    ids.iter().flat_map(|&id| db.shape_parts(id))
}

pub(super) struct TimingPanelState {
    analysis: TimingAnalysis,
    corner: String,
    query: String,
    group: Option<String>,
    filter: TimingViewFilter,
    violations_only: bool,
    selected_path: Option<usize>,
    selected_stage: Option<usize>,
    overlay_mode: TimingOverlayMode,
    geometry: Option<TimingPathGeometry>,
    cached_groups_corner: Option<String>,
    cached_corner_groups: Vec<String>,
    sampled_tns: f64,
    cached_visible_key: Option<(String, String, Option<String>, TimingViewFilter, bool)>,
    cached_visible_paths: Vec<usize>,
}

#[derive(Clone, Copy)]
pub(super) enum TimingSource {
    Discover,
    Directory,
}

impl TimingPanelState {
    pub(super) fn load(feature_dir: &Path, db: &ChipViewDb) -> Self {
        Self::load_with_source(feature_dir, db, TimingSource::Discover)
    }

    fn load_with_source(feature_dir: &Path, db: &ChipViewDb, source: TimingSource) -> Self {
        let analysis = match source {
            TimingSource::Discover => load_discovered_timing(feature_dir, db),
            TimingSource::Directory => TimingAnalysis::load(feature_dir),
        };
        if !analysis.paths.is_empty() {
            db.prewarm_timing_endpoints();
        }
        let corner = analysis
            .paths
            .first()
            .map(|path| path.corner.clone())
            .or_else(|| analysis.corners.first().map(|corner| corner.name.clone()))
            .unwrap_or_default();
        let mut state = Self {
            analysis,
            corner,
            query: String::new(),
            group: None,
            filter: TimingViewFilter::All,
            violations_only: false,
            selected_path: None,
            selected_stage: None,
            overlay_mode: TimingOverlayMode::Both,
            geometry: None,
            cached_groups_corner: None,
            cached_corner_groups: Vec::new(),
            sampled_tns: 0.0,
            cached_visible_key: None,
            cached_visible_paths: Vec::new(),
        };
        state.ensure_selection(db);
        state
    }

    pub(super) fn analysis(&self) -> &TimingAnalysis {
        &self.analysis
    }

    pub(super) fn has_paths(&self) -> bool {
        !self.analysis.paths.is_empty()
    }

    pub(super) fn selected_bbox(&self) -> Option<Rect32> {
        self.geometry.as_ref().and_then(|geometry| geometry.bbox)
    }

    pub(super) fn sidebar(&mut self, ui: &mut egui::Ui, db: &ChipViewDb) -> Option<Rect32> {
        ui.spacing_mut().item_spacing = egui::vec2(3.0, 3.0);
        ui.spacing_mut().button_padding.x = 3.0;
        section_heading(ui, "STA TIMING PATHS");

        if self.analysis.corners.is_empty() {
            ui.add_space(6.0);
            ui.label(
                egui::RichText::new("No STA timing paths")
                    .size(13.0)
                    .color(ecos_text_secondary()),
            );
            if let Some(error) = &self.analysis.load_error {
                ui.colored_label(ecos_warning(), error);
            }
            for error in self.analysis.load_errors.iter().take(4) {
                ui.label(
                    egui::RichText::new(error)
                        .small()
                        .color(ecos_text_secondary()),
                );
            }
            info_panel_label(ui, self.analysis.feature_dir.display().to_string());
            return None;
        }

        let mut next_corner = self.corner.clone();
        ui.horizontal(|ui| {
            ui.label(
                egui::RichText::new("Corner")
                    .small()
                    .color(ecos_text_secondary()),
            );
            egui::ComboBox::from_id_salt("chip_viewer_timing_corner")
                .selected_text(if next_corner.is_empty() {
                    "Select corner"
                } else {
                    next_corner.as_str()
                })
                .width(ui.available_width())
                .truncate()
                .show_ui(ui, |ui| {
                    for corner in &self.analysis.corners {
                        let status = if corner.violation_count > 0 {
                            format!("{} viol", corner.violation_count)
                        } else {
                            "clean".to_string()
                        };
                        ui.selectable_value(
                            &mut next_corner,
                            corner.name.clone(),
                            format!(
                                "{}  ·  {} paths ({status})  ·  {:+.4} ns",
                                corner.name, corner.path_count, corner.worst_slack_ns
                            ),
                        );
                    }
                });
        });

        let mut next_filter = self.filter;
        let mut next_violations_only = self.violations_only;
        ui.horizontal_wrapped(|ui| {
            for filter in [
                TimingViewFilter::All,
                TimingViewFilter::Setup,
                TimingViewFilter::Hold,
            ] {
                if ui
                    .selectable_label(next_filter == filter, filter.label())
                    .clicked()
                {
                    next_filter = filter;
                }
            }
            ui.checkbox(&mut next_violations_only, "Violations only");
        });
        let mut changed = super::filter_input(ui, &mut self.query, "Filter start, end, or group");
        if next_corner != self.corner {
            self.group = None;
        }
        if self.cached_groups_corner.as_deref() != Some(next_corner.as_str()) {
            self.cached_corner_groups = self
                .analysis
                .paths
                .iter()
                .filter(|p| p.corner == next_corner)
                .map(|p| p.path_group.clone())
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
            // The export may be limited. Count each endpoint once per check type.
            let mut worst = std::collections::BTreeMap::new();
            for path in self
                .analysis
                .paths
                .iter()
                .filter(|p| p.corner == next_corner && p.is_violation())
            {
                let slack = worst
                    .entry((path.analysis_type.label(), &path.end_point))
                    .or_insert(0.0_f64);
                *slack = slack.min(path.slack_ns);
            }
            self.sampled_tns = worst.values().sum();
            self.cached_groups_corner = Some(next_corner.clone());
        }
        if self.cached_corner_groups.len() > 1 {
            egui::ComboBox::from_id_salt("path-group")
                .width(ui.available_width())
                .truncate()
                .selected_text(self.group.as_deref().unwrap_or("All path groups"))
                .show_ui(ui, |ui| {
                    changed |= ui
                        .selectable_value(&mut self.group, None, "All path groups")
                        .changed();
                    for group in &self.cached_corner_groups {
                        changed |= ui
                            .selectable_value(&mut self.group, Some(group.clone()), group)
                            .changed();
                    }
                });
        }
        if let Some(summary) = self.analysis.corners.iter().find(|c| c.name == next_corner) {
            ui.horizontal_wrapped(|ui| {
                for (label, ns) in [("WNS", summary.worst_slack_ns), ("TNS*", self.sampled_tns)] {
                    let color = if ns < 0.0 {
                        super::theme_fonts::palette([255, 133, 146], [163, 31, 55])
                    } else {
                        super::success_color(ui)
                    };
                    timing_badge(ui, &format!("{label} {ns:+.4} ns"), color);
                }
            }).response.on_hover_text(format!(
                "{} setup · {} hold · {} violations\n*TNS uses the worst negative slack per endpoint and check type in the exported paths only.",
                summary.setup_count, summary.hold_count, summary.violation_count));
        }
        let selection_changed = changed
            || next_corner != self.corner
            || next_filter != self.filter
            || next_violations_only != self.violations_only;
        if selection_changed {
            self.corner = next_corner;
            self.filter = next_filter;
            self.violations_only = next_violations_only;
            self.cached_visible_key = None;
            self.ensure_selection(db);
        }

        let mut requested_path = None;
        let cache_key = (
            self.corner.clone(),
            self.query.clone(),
            self.group.clone(),
            self.filter,
            self.violations_only,
        );
        if self.cached_visible_key.as_ref() != Some(&cache_key) {
            self.cached_visible_paths = self.visible_path_indices();
            self.cached_visible_key = Some(cache_key);
        }
        if let Some(error) = &self.analysis.load_error {
            ui.add(egui::Label::new(egui::RichText::new(error).color(ecos_warning())).truncate())
                .on_hover_text(error);
        }
        ui.horizontal(|ui| {
            ui.small(format!("{} paths", self.cached_visible_paths.len()));
            let visible_paths = &self.cached_visible_paths;
            if let Some(step) = super::viewer::Step::buttons(ui, !visible_paths.is_empty()) {
                let cursor = visible_paths
                    .iter()
                    .position(|i| Some(*i) == self.selected_path);
                requested_path = step
                    .index(cursor, visible_paths.len())
                    .map(|i| visible_paths[i]);
            }
        });
        let mut split = self
            .selected_path
            .map(|_| super::split_panes(ui, "timing_split", 0.45, [90.0, 230.0]));
        let list = split.as_mut().map_or(ui, |(list, _)| list);
        if self.cached_visible_paths.is_empty() {
            let ui = list;
            ui.add_space(8.0);
            ui.label(
                egui::RichText::new("No timing paths for this corner/filter")
                    .size(13.0)
                    .color(ecos_text_secondary()),
            );
        } else {
            let ui = list;
            let row_height = 76.0;
            let count = self.cached_visible_paths.len();
            egui::ScrollArea::vertical()
                .id_salt("chip_viewer_timing_path_scroll")
                .auto_shrink([false, false])
                .show_rows(ui, row_height, count, |ui, range| {
                    for &path_index in &self.cached_visible_paths[range] {
                        if timing_path_card(
                            ui,
                            &self.analysis.paths[path_index],
                            self.selected_path == Some(path_index),
                        ) {
                            requested_path = Some(path_index);
                        }
                        ui.add_space(6.0);
                    }
                });
        }

        let focus = if let Some(path_index) = requested_path {
            self.select_path(path_index, db)
        } else if selection_changed {
            self.selected_bbox()
        } else {
            None
        };
        split
            .and_then(|(_, mut detail)| self.timeline(&mut detail))
            .or(focus)
    }

    pub(super) fn paint(
        &self,
        db: &ChipViewDb,
        painter: &egui::Painter,
        world: Rect32,
        viewport: Rect32,
        canvas: egui::Rect,
        zoom: f32,
        pan: egui::Vec2,
    ) -> usize {
        let Some(path_index) = self.selected_path else {
            return 0;
        };
        let Some(path) = self.analysis.paths.get(path_index) else {
            return 0;
        };
        let Some(geometry) = &self.geometry else {
            return 0;
        };
        let color = timing_path_color(path.analysis_type);
        let mut drawn = 0usize;

        if matches!(
            self.overlay_mode,
            TimingOverlayMode::Routed | TimingOverlayMode::Both
        ) {
            for shape in timing_route_parts(db, &geometry.wire_shape_ids) {
                if !shape.bbox.intersects(viewport) {
                    continue;
                }
                let shape_geometry = shape.geometry;
                let outer = egui::Stroke::new(
                    2.2_f32,
                    egui::Color32::from_rgba_unmultiplied(8, 12, 18, 210),
                );
                let inner = egui::Stroke::new(1.25_f32, color);
                if paint_shape_overlay(painter, shape_geometry, world, canvas, zoom, pan, outer) {
                    drawn += 1;
                }
                paint_shape_overlay(painter, shape_geometry, world, canvas, zoom, pan, inner);
            }
            for (clock_path, clock_color) in [
                (&geometry.launch_clock_path, LAUNCH_CLOCK_COLOR),
                (&geometry.capture_clock_path, CAPTURE_CLOCK_COLOR),
            ] {
                for shape in timing_route_parts(db, &clock_path.wire_shape_ids) {
                    if !shape.bbox.intersects(viewport) {
                        continue;
                    }
                    let shape_geometry = shape.geometry;
                    let outer = egui::Stroke::new(
                        2.6_f32,
                        egui::Color32::from_rgba_unmultiplied(8, 12, 18, 220),
                    );
                    let inner = egui::Stroke::new(1.5_f32, clock_color);
                    if paint_shape_overlay(painter, shape_geometry, world, canvas, zoom, pan, outer)
                    {
                        drawn += 1;
                    }
                    paint_shape_overlay(painter, shape_geometry, world, canvas, zoom, pan, inner);
                }
            }
        }

        if matches!(
            self.overlay_mode,
            TimingOverlayMode::Simplified | TimingOverlayMode::Both
        ) {
            let centers = geometry
                .stages
                .iter()
                .filter_map(|stage| stage.anchor_bbox)
                .map(|bbox| {
                    world_to_screen_point(
                        chipgeom_format::Point32 {
                            x: bbox.lx.saturating_add(bbox.hx) / 2,
                            y: bbox.ly.saturating_add(bbox.hy) / 2,
                        },
                        world,
                        canvas,
                        zoom,
                        pan,
                    )
                })
                .collect::<Vec<_>>();
            for pair in centers.windows(2) {
                painter.line_segment(
                    [pair[0], pair[1]],
                    egui::Stroke::new(2.4_f32, egui::Color32::from_black_alpha(190)),
                );
                painter.line_segment(
                    [pair[0], pair[1]],
                    egui::Stroke::new(1.4_f32, SIMPLIFIED_TIMING_COLOR),
                );
                drawn += 1;
            }
        }

        if let Some(stage_index) = self.selected_stage.filter(|index| *index > 0) {
            let previous_index = stage_index - 1;
            let previous_anchor = geometry
                .stages
                .get(previous_index)
                .and_then(|stage| stage.anchor_bbox);
            let current_anchor = geometry
                .stages
                .get(stage_index)
                .and_then(|stage| stage.anchor_bbox);

            if let Some(route_geometry) =
                timing_selected_route_stage_index(&path.stages, stage_index)
                    .and_then(|route_index| geometry.stages.get(route_index))
            {
                for shape in timing_route_parts(db, &route_geometry.wire_shape_ids) {
                    if !shape.bbox.intersects(viewport) {
                        continue;
                    }
                    let shape_geometry = shape.geometry;
                    paint_shape_overlay(
                        painter,
                        shape_geometry,
                        world,
                        canvas,
                        zoom,
                        pan,
                        egui::Stroke::new(5.0_f32, egui::Color32::from_black_alpha(230)),
                    );
                    if paint_shape_overlay(
                        painter,
                        shape_geometry,
                        world,
                        canvas,
                        zoom,
                        pan,
                        egui::Stroke::new(2.6_f32, HIGHLIGHTED_ROUTE_COLOR),
                    ) {
                        drawn += 1;
                    }
                }
            }

            if let (Some(previous_anchor), Some(current_anchor)) = (previous_anchor, current_anchor)
            {
                let start = world_to_screen_point(
                    chipgeom_format::Point32 {
                        x: previous_anchor.lx.saturating_add(previous_anchor.hx) / 2,
                        y: previous_anchor.ly.saturating_add(previous_anchor.hy) / 2,
                    },
                    world,
                    canvas,
                    zoom,
                    pan,
                );
                let end = world_to_screen_point(
                    chipgeom_format::Point32 {
                        x: current_anchor.lx.saturating_add(current_anchor.hx) / 2,
                        y: current_anchor.ly.saturating_add(current_anchor.hy) / 2,
                    },
                    world,
                    canvas,
                    zoom,
                    pan,
                );
                painter.line_segment(
                    [start, end],
                    egui::Stroke::new(5.0_f32, egui::Color32::from_black_alpha(230)),
                );
                painter.line_segment(
                    [start, end],
                    egui::Stroke::new(2.8_f32, HIGHLIGHTED_CONNECTION_COLOR),
                );
                drawn += 1;
            }
        }

        let mut labels = Vec::with_capacity(6);
        let stage_count = path.stages.len();
        for (stage_index, stage_geometry) in geometry.stages.iter().enumerate() {
            let Some(bbox) = stage_geometry.anchor_bbox else {
                continue;
            };
            let center = world_to_screen_point(
                chipgeom_format::Point32 {
                    x: bbox.lx.saturating_add(bbox.hx) / 2,
                    y: bbox.ly.saturating_add(bbox.hy) / 2,
                },
                world,
                canvas,
                zoom,
                pan,
            );
            if !canvas.expand(12.0).contains(center) {
                continue;
            }
            let selected = self.selected_stage == Some(stage_index);
            let marker_color = if selected {
                SELECTED_PIN_COLOR
            } else if stage_index == 0 {
                START_PIN_COLOR
            } else if stage_index + 1 == stage_count {
                END_PIN_COLOR
            } else {
                STAGE_PIN_COLOR
            };
            let radius = if selected { 6.4 } else { 4.2 };
            painter.circle_filled(center, radius + 2.0, egui::Color32::from_black_alpha(230));
            painter.circle_filled(center, radius, marker_color);
            if selected {
                painter.circle_stroke(
                    center,
                    radius + 3.2,
                    egui::Stroke::new(2.2_f32, SELECTED_PIN_RING_COLOR),
                );
            }
            if stage_index == 0 {
                labels.push((center, "Start".to_owned(), START_PIN_COLOR));
            }
            if stage_index + 1 == stage_count {
                labels.push((center, "End".to_owned(), END_PIN_COLOR));
            }
            drawn += 1;
        }
        for (endpoint, color, is_launch, label) in [
            (&geometry.launch_clock, LAUNCH_CLOCK_COLOR, true, "LCK"),
            (&geometry.capture_clock, CAPTURE_CLOCK_COLOR, false, "CCK"),
        ] {
            for (bbox, suffix) in [
                (endpoint.source_bbox, " src"),
                (endpoint.anchor_bbox, " sink"),
            ] {
                let Some(bbox) = bbox else {
                    continue;
                };
                let center = world_to_screen_point(
                    chipgeom_format::Point32 {
                        x: bbox.lx.saturating_add(bbox.hx) / 2,
                        y: bbox.ly.saturating_add(bbox.hy) / 2,
                    },
                    world,
                    canvas,
                    zoom,
                    pan,
                );
                if !canvas.expand(18.0).contains(center) {
                    continue;
                }
                paint_timing_clock_endpoint_marker(painter, center, color, is_launch);
                labels.push((center, format!("{label}{suffix}"), color));
                drawn += 1;
            }
        }
        timing_labels::endpoints(painter, canvas, &labels);
        drawn
    }

    fn ensure_selection(&mut self, db: &ChipViewDb) {
        let visible = self.visible_path_indices();
        if self
            .selected_path
            .is_some_and(|index| visible.contains(&index))
        {
            return;
        }
        self.selected_path = None;
        self.selected_stage = None;
        self.geometry = None;
        if let Some(path_index) = visible.first().copied() {
            self.select_path(path_index, db);
        }
    }

    pub(super) fn focus_from_studio(
        &mut self,
        id: Option<&str>,
        name: Option<&str>,
        db: &ChipViewDb,
    ) -> Option<Option<Rect32>> {
        let paths = &self.analysis.paths;
        let index = id
            .and_then(|id| {
                paths
                    .iter()
                    .position(|path| path.path_id == id)
                    .or_else(|| {
                        paths.iter().position(|path| {
                            id.strip_prefix(&path.corner)
                                .and_then(|s| s.strip_prefix(':'))
                                == Some(path.path_id.as_str())
                        })
                    })
            })
            .or_else(|| {
                id?.parse::<usize>()
                    .ok()
                    .filter(|&index| index < paths.len())
            })
            .or_else(|| {
                let name = name?;
                paths
                    .iter()
                    .position(|path| path.path_id == name || path.display_id() == name)
                    .or_else(|| {
                        paths.iter().position(|path| {
                            path.start_point.contains(name) || path.end_point.contains(name)
                        })
                    })
            })?;
        self.query.clear();
        self.group = None;
        self.corner = paths[index].corner.clone();
        self.filter = TimingViewFilter::All;
        self.violations_only = false;
        self.overlay_mode = TimingOverlayMode::Both;
        Some(self.select_path(index, db))
    }

    pub(super) fn select_ipc_path(&mut self, query: &str, db: &ChipViewDb) -> Option<Rect32> {
        let matches =
            |path: &crate::timing::TimingPath| path.path_id == query || path.display_id() == query;
        let index = if query.is_empty() {
            self.selected_path
                .or_else(|| (!self.analysis.paths.is_empty()).then_some(0))
        } else {
            self.analysis
                .paths
                .iter()
                .position(matches)
                .or_else(|| query.trim_start_matches('#').parse::<usize>().ok())
        }?;
        self.corner = self.analysis.paths.get(index)?.corner.clone();
        self.filter = TimingViewFilter::All;
        self.violations_only = false;
        self.select_path(index, db)
    }

    fn select_path(&mut self, path_index: usize, db: &ChipViewDb) -> Option<Rect32> {
        let path = self.analysis.paths.get(path_index)?;
        self.selected_path = Some(path_index);
        self.selected_stage = None;
        self.geometry = Some(resolve_timing_path_geometry(db, path));
        self.selected_bbox()
    }

    #[cfg(test)]
    pub(super) fn resolve_path_summary_for_test(
        &self,
        path_index: usize,
        db: &ChipViewDb,
    ) -> Option<(
        Option<Rect32>,
        Vec<Option<Rect32>>,
        Vec<usize>,
        usize,
        usize,
        usize,
        usize,
    )> {
        let path = self.analysis.paths.get(path_index)?;
        let geom = resolve_timing_path_geometry(db, path);
        let stage_bboxes = geom.stages.iter().map(|s| s.anchor_bbox).collect();
        let stage_pin_counts = geom.stages.iter().map(|s| s.pin_shapes.len()).collect();
        Some((
            geom.bbox,
            stage_bboxes,
            stage_pin_counts,
            geom.missing_anchor_count,
            geom.missing_net_count,
            geom.untrimmed_net_count,
            geom.net_count,
        ))
    }

    fn visible_path_indices(&self) -> Vec<usize> {
        let mut paths = self
            .analysis
            .paths_for(&self.corner, self.filter.analysis_type());
        let query = self.query.trim().to_lowercase();
        paths.retain(|&i| {
            let p = &self.analysis.paths[i];
            self.group.as_ref().is_none_or(|g| g == &p.path_group)
                && (query.is_empty()
                    || [&p.start_point, &p.end_point, &p.path_group]
                        .into_iter()
                        .any(|s| s.to_lowercase().contains(&query)))
        });
        if self.violations_only {
            paths.retain(|&index| self.analysis.paths[index].is_violation());
        }
        paths
    }
}

fn load_discovered_timing(feature_dir: &Path, db: &ChipViewDb) -> TimingAnalysis {
    match crate::geometry_maps::assets(&db.snapshot().manifest().path) {
        Ok(assets) => {
            let files: Vec<_> = assets
                .into_iter()
                .filter(|(_, asset)| asset.metadata["kind"] == "timing")
                .map(|(path, _)| path)
                .collect();
            if files.is_empty() {
                TimingAnalysis::load(feature_dir)
            } else {
                TimingAnalysis::load_files(feature_dir, files)
            }
        }
        Err(error) => {
            let mut fallback = TimingAnalysis::load(feature_dir);
            if fallback.paths.is_empty() {
                fallback.load_errors.push(error.to_string());
                fallback.load_error = Some(error.to_string());
            }
            fallback
        }
    }
}

fn timing_may_take_focus(tab: super::AnalysisTab, user_selected: bool) -> bool {
    !user_selected || tab == super::AnalysisTab::Timing
}

impl LoadedViewer {
    pub(super) fn refresh_timing(&mut self) {
        self.timing = None;
        self.timing_loading = None;
        if let Some((directory, source)) = self.explicit_timing_feature.clone() {
            self.start_timing_load(directory, source);
        }
    }

    pub(super) fn configure_timing_feature_dir(&mut self, feature_dir: Option<PathBuf>) {
        self.explicit_timing_feature =
            feature_dir.map(|directory| (directory, TimingSource::Discover));
        self.refresh_timing();
    }

    pub(super) fn start_timing_load(&mut self, feature_dir: PathBuf, source: TimingSource) {
        let (sender, receiver) = std::sync::mpsc::channel();
        let db = std::sync::Arc::clone(&self.db);
        std::thread::spawn(move || {
            let timing = match source {
                TimingSource::Discover => TimingPanelState::load(&feature_dir, &db),
                TimingSource::Directory => {
                    TimingPanelState::load_with_source(&feature_dir, &db, source)
                }
            };
            let _ = sender.send(timing);
        });
        self.timing_loading = Some(receiver);
    }

    pub(super) fn poll_timing(&mut self, ctx: &egui::Context) {
        if let Some(receiver) = &self.timing_loading {
            match receiver.try_recv() {
                Ok(timing) => {
                    self.timing_loading = None;
                    if timing.has_paths()
                        && timing_may_take_focus(self.analysis_tab, self.analysis_tab_user_selected)
                    {
                        self.analysis_tab = super::AnalysisTab::Timing;
                        if let Some(bbox) =
                            timing.selected_bbox().filter(|_| !self.switching_analysis)
                        {
                            self.pending_focus = Some(PendingFocus {
                                bbox: contextual_map_focus_bbox(bbox),
                                select_shape_id: None,
                                transition: FocusTransition::Immediate,
                            });
                        }
                    }
                    self.timing = Some(timing);
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => {
                    ctx.request_repaint_after(std::time::Duration::from_millis(30))
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => self.timing_loading = None,
            }
            self.update_step_dock();
        }
    }

    pub(super) fn timing_sidebar(&mut self, ui: &mut egui::Ui) {
        let Some(timing) = &mut self.timing else {
            ui.spinner();
            ui.label("Loading timing paths…");
            return;
        };
        if let Some(bbox) = timing.sidebar(ui, &self.db) {
            self.pending_focus = Some(PendingFocus {
                bbox: contextual_map_focus_bbox(bbox),
                select_shape_id: None,
                transition: FocusTransition::Animated,
            });
        }
    }
}

fn resolve_timing_path_geometry(db: &ChipViewDb, path: &TimingPath) -> TimingPathGeometry {
    let requests = path
        .stages
        .iter()
        .map(|stage| (stage.instance.as_str(), stage.local_pin_name()))
        .collect::<Vec<_>>();
    let endpoints = db.resolve_endpoint_pins(&requests);
    let mut geometry = TimingPathGeometry {
        stages: vec![TimingStageGeometry::default(); path.stages.len()],
        ..TimingPathGeometry::default()
    };
    let mut net_names = BTreeSet::<String>::new();
    let mut net_shapes = std::collections::BTreeMap::<String, Vec<ShapeId>>::new();
    let mut stage_net_names = Vec::with_capacity(path.stages.len());

    for (stage_index, stage) in path.stages.iter().enumerate() {
        let endpoint = endpoints.get(stage_index).copied().unwrap_or_default();
        let mut anchor_bbox = endpoint.pin_bbox.or(endpoint.instance_bbox);
        let net_name = timing_stage_net_name(db, stage);
        if let Some(net_name) = &net_name {
            net_names.insert(net_name.clone());
            let shape_ids = net_shapes.entry(net_name.clone()).or_insert_with(|| {
                db.query_owner_name_for_owner_types(net_name, &TIMING_NET_OWNER_TYPES)
                    .into_iter()
                    .take(MAX_ROUTED_TIMING_SHAPES_PER_NET)
                    .collect()
            });
            if anchor_bbox.is_none() {
                anchor_bbox = timing_route_parts(db, shape_ids)
                    .next()
                    .map(|shape| shape.bbox);
            }
        }
        if net_name.is_none() && timing_stage_has_routed_incoming_connection(stage) {
            geometry.missing_net_count += 1;
        }
        if let Some(bbox) = anchor_bbox {
            expand_bbox(&mut geometry.bbox, bbox);
        } else {
            geometry.missing_anchor_count += 1;
        }
        geometry.stages[stage_index] = TimingStageGeometry::new(
            anchor_bbox,
            db.query_endpoint_pin_primitives(&stage.instance, stage.local_pin_name()),
        );
        stage_net_names.push(net_name);
    }

    let mut routed_shapes = BTreeSet::<ShapeId>::new();
    for (stage_index, stage) in path.stages.iter().enumerate() {
        if stage_index == 0 || !timing_stage_has_routed_incoming_connection(stage) {
            continue;
        }
        let Some(net_name) = stage_net_names[stage_index].as_deref() else {
            continue;
        };
        let Some(candidates) = net_shapes.get(net_name) else {
            continue;
        };
        let trimmed = trim_net_route_shapes(
            db,
            candidates,
            &geometry.stages[stage_index - 1],
            &geometry.stages[stage_index],
        );
        let stage_shape_ids = match trimmed {
            Some(shape_ids) => shape_ids,
            None => {
                geometry.untrimmed_net_count += 1;
                candidates.clone()
            }
        };

        let mut stage_wire_shape_ids = Vec::new();
        let mut stage_wire_bbox = None;
        for shape_id in stage_shape_ids {
            if routed_shapes.len() >= MAX_ROUTED_TIMING_SHAPES {
                geometry.truncated_routed_shapes = true;
                break;
            }
            if routed_shapes.insert(shape_id) {
                geometry.wire_shape_ids.push(shape_id);
            }
            stage_wire_shape_ids.push(shape_id);
            for shape in db.shape_parts(shape_id) {
                expand_bbox(&mut geometry.bbox, shape.bbox);
                expand_bbox(&mut stage_wire_bbox, shape.bbox);
            }
        }
        geometry.stages[stage_index].wire_shape_ids = stage_wire_shape_ids;
        geometry.stages[stage_index].wire_bbox = stage_wire_bbox;
    }

    let (launch_clock, launch_clock_path) = resolve_timing_clock_geometry(
        db,
        &path.start_point,
        &path.launch_clock,
        geometry.stages.first().and_then(|stage| stage.anchor_bbox),
        path.launch_clock_path.as_deref(),
        path.launch_clock_source_pin.as_deref(),
        path.launch_clock_endpoint_pin.as_deref(),
        path.launch_clock_virtual,
    );
    let (capture_clock, capture_clock_path) = resolve_timing_clock_geometry(
        db,
        &path.end_point,
        &path.capture_clock,
        geometry.stages.last().and_then(|stage| stage.anchor_bbox),
        path.capture_clock_path.as_deref(),
        path.capture_clock_source_pin.as_deref(),
        path.capture_clock_endpoint_pin.as_deref(),
        path.capture_clock_virtual,
    );
    geometry.launch_clock_path = launch_clock_path;
    geometry.capture_clock_path = capture_clock_path;
    geometry.launch_clock = launch_clock;
    geometry.capture_clock = capture_clock;
    for endpoint in [&geometry.launch_clock, &geometry.capture_clock] {
        for bbox in [endpoint.source_bbox, endpoint.anchor_bbox]
            .into_iter()
            .flatten()
        {
            expand_bbox(&mut geometry.bbox, bbox);
        }
    }
    for clock_path in [&geometry.launch_clock_path, &geometry.capture_clock_path] {
        if let Some(bbox) = clock_path.bbox {
            expand_bbox(&mut geometry.bbox, bbox);
        }
    }
    geometry.net_count = net_names.len();
    geometry
}

fn resolve_timing_clock_geometry(
    db: &ChipViewDb,
    path_point: &str,
    clock_name: &str,
    fallback_bbox: Option<Rect32>,
    exported_path: Option<&[TimingStage]>,
    source_pin: Option<&str>,
    endpoint_pin: Option<&str>,
    virtual_clock: bool,
) -> (TimingClockEndpointGeometry, TimingClockPathGeometry) {
    match exported_path {
        Some([]) if virtual_clock => return virtual_timing_clock_geometry(clock_name),
        Some([]) => {
            return (
                TimingClockEndpointGeometry::default(),
                TimingClockPathGeometry::default(),
            );
        }
        None if virtual_clock => return virtual_timing_clock_geometry(clock_name),
        _ => {}
    }
    if let Some(clock_path) = exported_path {
        let geometry = resolve_timing_clock_path_geometry(db, clock_path);
        let source_pin = source_pin
            .map(str::to_owned)
            .or_else(|| clock_path.first().map(|stage| stage.pin.clone()));
        let endpoint_pin = endpoint_pin
            .map(str::to_owned)
            .or_else(|| clock_path.last().map(|stage| stage.pin.clone()));
        let source_bbox = source_pin
            .as_deref()
            .and_then(|pin| resolve_timing_pin_bbox(db, pin))
            .or_else(|| geometry.stages.first().and_then(|stage| stage.anchor_bbox));
        let anchor_bbox = endpoint_pin
            .as_deref()
            .and_then(|pin| resolve_timing_pin_bbox(db, pin))
            .or_else(|| geometry.stages.last().and_then(|stage| stage.anchor_bbox))
            .or(fallback_bbox);
        let endpoint = TimingClockEndpointGeometry {
            anchor_bbox,
            pin_label: endpoint_pin.or_else(|| {
                (virtual_clock && !clock_name.trim().is_empty()).then(|| clock_name.to_string())
            }),
            source_bbox,
            source_pin_label: source_pin,
            virtual_clock,
        };
        return (endpoint, geometry);
    }

    let endpoint = resolve_legacy_timing_clock_endpoint(db, path_point, clock_name, fallback_bbox);
    (endpoint, TimingClockPathGeometry::default())
}

fn virtual_timing_clock_geometry(
    clock_name: &str,
) -> (TimingClockEndpointGeometry, TimingClockPathGeometry) {
    let endpoint = TimingClockEndpointGeometry {
        pin_label: (!clock_name.trim().is_empty()).then(|| clock_name.to_string()),
        virtual_clock: true,
        ..TimingClockEndpointGeometry::default()
    };
    (endpoint, TimingClockPathGeometry::default())
}

fn resolve_timing_clock_path_geometry(
    db: &ChipViewDb,
    stages: &[TimingStage],
) -> TimingClockPathGeometry {
    let requests = stages
        .iter()
        .map(|stage| (stage.instance.as_str(), stage.local_pin_name()))
        .collect::<Vec<_>>();
    let endpoints = db.resolve_endpoint_pins(&requests);
    let mut geometry = TimingClockPathGeometry {
        stages: vec![TimingStageGeometry::default(); stages.len()],
        ..TimingClockPathGeometry::default()
    };
    let mut net_shapes = std::collections::BTreeMap::<String, Vec<ShapeId>>::new();
    let mut stage_net_names = Vec::with_capacity(stages.len());
    for (stage_index, stage) in stages.iter().enumerate() {
        let endpoint = endpoints.get(stage_index).copied().unwrap_or_default();
        let mut anchor_bbox = endpoint.pin_bbox.or(endpoint.instance_bbox);
        let net_name = timing_stage_net_name(db, stage);
        if let Some(net_name) = &net_name {
            let shape_ids = net_shapes.entry(net_name.clone()).or_insert_with(|| {
                db.query_owner_name_for_owner_types(net_name, &TIMING_NET_OWNER_TYPES)
                    .into_iter()
                    .take(MAX_ROUTED_TIMING_SHAPES_PER_NET)
                    .collect()
            });
            if anchor_bbox.is_none() {
                anchor_bbox = timing_route_parts(db, shape_ids)
                    .next()
                    .map(|shape| shape.bbox);
            }
        } else if stage_index > 0 {
            geometry.missing_net_count += 1;
        }
        if let Some(bbox) = anchor_bbox {
            expand_bbox(&mut geometry.bbox, bbox);
        }
        geometry.stages[stage_index] = TimingStageGeometry::new(
            anchor_bbox,
            db.query_endpoint_pin_primitives(&stage.instance, stage.local_pin_name()),
        );
        stage_net_names.push(net_name);
    }

    let mut routed_shapes = BTreeSet::<ShapeId>::new();
    for stage_index in 1..stages.len() {
        let Some(previous_net) = stage_net_names[stage_index - 1].as_deref() else {
            continue;
        };
        let Some(current_net) = stage_net_names[stage_index].as_deref() else {
            continue;
        };
        if previous_net != current_net {
            continue;
        }
        let Some(candidates) = net_shapes.get(current_net) else {
            continue;
        };
        let trimmed = trim_net_route_shapes(
            db,
            candidates,
            &geometry.stages[stage_index - 1],
            &geometry.stages[stage_index],
        );
        let stage_shape_ids = match trimmed {
            Some(shape_ids) => shape_ids,
            None => {
                geometry.untrimmed_net_count += 1;
                candidates.clone()
            }
        };
        let mut stage_wire_shape_ids = Vec::new();
        let mut stage_wire_bbox = None;
        for shape_id in stage_shape_ids {
            if routed_shapes.len() >= MAX_ROUTED_TIMING_SHAPES {
                break;
            }
            if routed_shapes.insert(shape_id) {
                geometry.wire_shape_ids.push(shape_id);
            }
            stage_wire_shape_ids.push(shape_id);
            for shape in db.shape_parts(shape_id) {
                expand_bbox(&mut geometry.bbox, shape.bbox);
                expand_bbox(&mut stage_wire_bbox, shape.bbox);
            }
        }
        geometry.stages[stage_index].wire_shape_ids = stage_wire_shape_ids;
        geometry.stages[stage_index].wire_bbox = stage_wire_bbox;
    }
    geometry
}

fn resolve_timing_pin_bbox(db: &ChipViewDb, pin_name: &str) -> Option<Rect32> {
    let (instance_name, local_pin) = pin_name
        .rsplit_once(':')
        .map_or(("", pin_name), |(instance, pin)| (instance, pin));
    db.resolve_endpoint_pins(&[(instance_name, local_pin)])
        .first()
        .and_then(|endpoint| endpoint.pin_bbox.or(endpoint.instance_bbox))
}

fn resolve_legacy_timing_clock_endpoint(
    db: &ChipViewDb,
    path_point: &str,
    clock_name: &str,
    fallback_bbox: Option<Rect32>,
) -> TimingClockEndpointGeometry {
    if clock_name.trim().is_empty() {
        return TimingClockEndpointGeometry::default();
    }
    let Some((instance_name, data_pin_name)) = path_point.rsplit_once(':') else {
        return TimingClockEndpointGeometry::default();
    };
    if instance_name.trim().is_empty() {
        return TimingClockEndpointGeometry::default();
    }

    let best_clock_pin = db
        .connectivity_for_instance(instance_name)
        .into_iter()
        .filter_map(|endpoint| {
            let score = timing_clock_pin_score(
                &endpoint.pin_name,
                &endpoint.net_name,
                clock_name,
                data_pin_name,
            );
            (score > 0).then_some((score, endpoint.pin_name.clone()))
        })
        .max_by(|left, right| left.0.cmp(&right.0).then_with(|| right.1.cmp(&left.1)));

    let Some((_, pin_name)) = best_clock_pin else {
        return TimingClockEndpointGeometry {
            anchor_bbox: fallback_bbox,
            pin_label: Some(path_point.to_string()),
            ..TimingClockEndpointGeometry::default()
        };
    };
    let anchor_bbox = db
        .resolve_endpoint_pins(&[(instance_name, pin_name.as_str())])
        .first()
        .and_then(|endpoint| endpoint.pin_bbox.or(endpoint.instance_bbox))
        .or(fallback_bbox);
    TimingClockEndpointGeometry {
        anchor_bbox,
        pin_label: Some(format!("{instance_name}/{pin_name}")),
        ..TimingClockEndpointGeometry::default()
    }
}

fn timing_clock_pin_score(
    pin_name: &str,
    net_name: &str,
    clock_name: &str,
    data_pin_name: &str,
) -> i32 {
    let local_pin = pin_name.rsplit_once('/').map_or(pin_name, |(_, pin)| pin);
    if local_pin.eq_ignore_ascii_case(data_pin_name) {
        return 0;
    }
    let pin_upper = local_pin.to_ascii_uppercase();
    let net_lower = net_name.to_ascii_lowercase();
    let clock_lower = clock_name.to_ascii_lowercase();
    let mut score = 0;
    if matches!(
        pin_upper.as_str(),
        "CK" | "CKB" | "CLK" | "CLKB" | "CLKN" | "CLKP" | "CP" | "GCLK" | "GCK"
    ) {
        score += 100;
    } else if pin_upper.contains("CLK") || pin_upper.ends_with("CK") {
        score += 80;
    }
    if net_lower.contains("clk") || net_lower.contains("clock") {
        score += 60;
    }
    if !clock_lower.is_empty()
        && (net_lower.contains(&clock_lower)
            || clock_lower
                .split(['_', '/', ':'])
                .filter(|token| token.len() >= 3)
                .any(|token| net_lower.contains(token)))
    {
        score += 40;
    }
    score
}

fn trim_net_route_shapes(
    db: &ChipViewDb,
    shape_ids: &[ShapeId],
    source: &TimingStageGeometry,
    sink: &TimingStageGeometry,
) -> Option<Vec<ShapeId>> {
    let nodes = timing_route_parts(db, shape_ids)
        .map(TimingRouteShape::from)
        .collect::<Vec<_>>();
    if nodes.len() < 2 {
        return None;
    }
    let starts = timing_route_seed_indices(&nodes, source);
    let sinks = timing_route_seed_indices(&nodes, sink);
    if starts.is_empty() || sinks.is_empty() {
        return None;
    }
    shortest_timing_route_shape_ids(&nodes, &starts, &sinks)
}

fn expanded_timing_anchor(anchor: Rect32) -> Rect32 {
    Rect32 {
        lx: anchor.lx.saturating_sub(TIMING_ANCHOR_TOLERANCE_DBU),
        ly: anchor.ly.saturating_sub(TIMING_ANCHOR_TOLERANCE_DBU),
        hx: anchor.hx.saturating_add(TIMING_ANCHOR_TOLERANCE_DBU),
        hy: anchor.hy.saturating_add(TIMING_ANCHOR_TOLERANCE_DBU),
    }
}

fn timing_route_seed_indices(
    nodes: &[TimingRouteShape],
    stage: &TimingStageGeometry,
) -> Vec<usize> {
    let fallback = stage.anchor_bbox.map(expanded_timing_anchor);
    nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| {
            if stage.pin_shapes.is_empty() {
                fallback.is_some_and(|bbox| node.bbox.intersects(bbox))
            } else {
                // Pins have no via key, so connects requires same-layer contact.
                stage.pin_shapes.iter().any(|pin| node.connects(pin))
            }
        })
        .map(|(index, _)| index)
        .collect()
}

fn shortest_timing_route_shape_ids(
    nodes: &[TimingRouteShape],
    starts: &[usize],
    sinks: &[usize],
) -> Option<Vec<ShapeId>> {
    let sinks = sinks.iter().copied().collect::<BTreeSet<_>>();
    crate::timing_route::connected_chain(
        nodes.len(),
        starts.iter().copied(),
        |i| sinks.contains(&i),
        |i| {
            nodes
                .iter()
                .enumerate()
                .filter_map(move |(j, other)| (i != j && nodes[i].connects(other)).then_some(j))
        },
    )
    .map(|indices| {
        let mut seen = BTreeSet::new();
        indices
            .into_iter()
            .map(|i| nodes[i].shape_id)
            .filter(|id| seen.insert(*id))
            .collect()
    })
}

fn timing_stage_net_name(db: &ChipViewDb, stage: &TimingStage) -> Option<String> {
    let local_pin = stage.local_pin_name();
    let endpoints = if stage.instance.trim().is_empty() {
        db.connectivity_for_pin(local_pin)
    } else {
        db.connectivity_for_instance(&stage.instance)
    };
    endpoints
        .into_iter()
        .find(|endpoint| timing_pin_matches(local_pin, &endpoint.pin_name))
        .map(|endpoint| endpoint.net_name.clone())
        .filter(|net_name| !net_name.trim().is_empty())
}

fn timing_stage_has_routed_incoming_connection(stage: &TimingStage) -> bool {
    stage.kind.eq_ignore_ascii_case("net_arc")
}

fn timing_selected_route_stage_index(stages: &[TimingStage], stage_index: usize) -> Option<usize> {
    if stages
        .get(stage_index)
        .is_some_and(timing_stage_has_routed_incoming_connection)
    {
        return Some(stage_index);
    }
    let previous_index = stage_index.checked_sub(1)?;
    stages
        .get(previous_index)
        .is_some_and(timing_stage_has_routed_incoming_connection)
        .then_some(previous_index)
}

fn timing_stage_focus_bbox(
    path: &TimingPath,
    geometry: &TimingPathGeometry,
    stage_index: usize,
) -> Option<Rect32> {
    let current = geometry.stages.get(stage_index)?.anchor_bbox?;
    let mut bbox = current;
    if stage_index == 0 {
        return Some(bbox);
    }
    if let Some(previous) = geometry
        .stages
        .get(stage_index - 1)
        .and_then(|stage| stage.anchor_bbox)
    {
        bbox.lx = bbox.lx.min(previous.lx);
        bbox.ly = bbox.ly.min(previous.ly);
        bbox.hx = bbox.hx.max(previous.hx);
        bbox.hy = bbox.hy.max(previous.hy);
    }
    if let Some(shape_bbox) = timing_selected_route_stage_index(&path.stages, stage_index)
        .and_then(|route_index| geometry.stages.get(route_index))
        .and_then(|stage_geometry| stage_geometry.wire_bbox)
    {
        bbox.lx = bbox.lx.min(shape_bbox.lx);
        bbox.ly = bbox.ly.min(shape_bbox.ly);
        bbox.hx = bbox.hx.max(shape_bbox.hx);
        bbox.hy = bbox.hy.max(shape_bbox.hy);
    }
    Some(bbox)
}

fn timing_pin_matches(requested: &str, endpoint: &str) -> bool {
    let requested = requested.trim();
    let endpoint = endpoint.trim();
    requested.eq_ignore_ascii_case(endpoint)
        || requested
            .rsplit_once('/')
            .is_some_and(|(_, local)| local.eq_ignore_ascii_case(endpoint))
}

fn expand_bbox(bbox: &mut Option<Rect32>, value: Rect32) {
    *bbox = Some(match *bbox {
        Some(current) => Rect32 {
            lx: current.lx.min(value.lx),
            ly: current.ly.min(value.ly),
            hx: current.hx.max(value.hx),
            hy: current.hy.max(value.hy),
        },
        None => value,
    });
}

fn timing_path_color(analysis_type: TimingAnalysisType) -> egui::Color32 {
    match analysis_type {
        TimingAnalysisType::Setup => egui::Color32::from_rgb(255, 92, 110),
        TimingAnalysisType::Hold => egui::Color32::from_rgb(255, 190, 64),
    }
}

fn paint_timing_clock_endpoint_marker(
    painter: &egui::Painter,
    center: egui::Pos2,
    color: egui::Color32,
    is_launch: bool,
) {
    let radius = 9.0;
    painter.circle_filled(
        center,
        radius + 6.0,
        egui::Color32::from_rgba_unmultiplied(5, 8, 12, 225),
    );
    painter.circle_stroke(center, radius + 5.0, egui::Stroke::new(1.6_f32, color));
    let points = if is_launch {
        vec![
            egui::pos2(center.x, center.y - radius),
            egui::pos2(center.x + radius, center.y + radius * 0.8),
            egui::pos2(center.x - radius, center.y + radius * 0.8),
        ]
    } else {
        vec![
            egui::pos2(center.x - radius, center.y - radius * 0.8),
            egui::pos2(center.x + radius, center.y - radius * 0.8),
            egui::pos2(center.x, center.y + radius),
        ]
    };
    painter.add(egui::Shape::convex_polygon(
        points,
        color,
        egui::Stroke::new(1.4_f32, egui::Color32::WHITE),
    ));
    painter.text(
        center,
        egui::Align2::CENTER_CENTER,
        if is_launch { "L" } else { "C" },
        egui::FontId::monospace(9.0),
        egui::Color32::from_rgb(8, 12, 18),
    );
}

fn timing_badge(ui: &mut egui::Ui, label: &str, color: egui::Color32) {
    egui::Frame::NONE
        .fill(color.gamma_multiply(0.10))
        .stroke(egui::Stroke::new(1.0, color.gamma_multiply(0.55)))
        .corner_radius(4)
        .inner_margin(egui::Margin::symmetric(4, 1))
        .show(ui, |ui| {
            ui.label(egui::RichText::new(label).small().strong().color(color));
        });
}

fn timing_slack_status(ui: &mut egui::Ui, path: &TimingPath, precision: usize) {
    let (status, color) = if path.is_violation() {
        (
            "VIOL",
            super::theme_fonts::palette([255, 133, 146], [163, 31, 55]),
        )
    } else {
        ("MET", super::success_color(ui))
    };
    timing_badge(ui, status, color);
    ui.label(
        egui::RichText::new(format!("{:+.precision$} ns", path.slack_ns))
            .strong()
            .color(color),
    );
}

fn timing_path_card(ui: &mut egui::Ui, path: &TimingPath, selected: bool) -> bool {
    let color = timing_path_color(path.analysis_type);
    let response = egui::Frame::NONE
        .fill(ui.visuals().faint_bg_color)
        .stroke(if selected {
            egui::Stroke::new(1.5_f32, super::ecos_accent())
        } else {
            egui::Stroke::new(1.0_f32, ecos_border())
        })
        .corner_radius(8)
        .inner_margin(egui::Margin::symmetric(10, 8))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Truncate);
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new(path.analysis_type.label().to_ascii_uppercase())
                        .small()
                        .strong()
                        .color(color),
                );
                timing_slack_status(ui, path, 4);
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.label(
                        egui::RichText::new(format!("{} stages", path.stages.len()))
                            .small()
                            .color(ecos_text_secondary()),
                    );
                });
            });
            ui.label(
                egui::RichText::new(&path.path_group)
                    .small()
                    .color(ecos_text_primary()),
            );
            ui.label(
                egui::RichText::new(format!(
                    "{} → {}",
                    abbreviate_timing_name(&path.start_point, MAX_START_END_PREVIEW_CHARS),
                    abbreviate_timing_name(&path.end_point, MAX_START_END_PREVIEW_CHARS)
                ))
                .small()
                .color(ecos_text_secondary()),
            )
            .on_hover_text(format!(
                "Start: {}\nEnd: {}",
                path.start_point, path.end_point
            ));
        })
        .response
        .interact(egui::Sense::click());
    response.clicked()
}

fn timing_color_legend(ui: &mut egui::Ui, color: egui::Color32, label: &str) {
    ui.label(
        egui::RichText::new(format!("● {label}"))
            .small()
            .color(color),
    );
}

fn timing_clock_labels(
    ui: &mut egui::Ui,
    endpoint: &TimingClockEndpointGeometry,
    color: egui::Color32,
    role: &str,
) {
    let names = [
        endpoint.source_pin_label.as_deref(),
        endpoint.pin_label.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(" → ");
    if !names.is_empty() || endpoint.virtual_clock {
        let kind = if endpoint.virtual_clock {
            " (virtual)"
        } else {
            ""
        };
        let line = format!("{role}{kind} · {names}");
        ui.add(egui::Label::new(egui::RichText::new(&line).small().color(color)).truncate())
            .on_hover_text(line);
    }
}

#[derive(Clone, Copy, Debug)]
struct TimelineDelayScale {
    min_ns: f64,
    max_ns: f64,
}

impl TimelineDelayScale {
    fn new(delays: &[Option<f64>]) -> Self {
        let mut min_ns = 0.0_f64;
        let mut max_ns = 0.0_f64;
        for delay_ns in delays.iter().flatten() {
            min_ns = min_ns.min(*delay_ns);
            max_ns = max_ns.max(*delay_ns);
        }
        if max_ns <= min_ns {
            max_ns = min_ns + 1.0e-3;
        }
        Self { min_ns, max_ns }
    }

    fn y(self, delay_ns: Option<f64>, plot_top: f32, plot_bottom: f32) -> f32 {
        let fraction = ((delay_ns.unwrap_or(0.0) - self.min_ns) / (self.max_ns - self.min_ns))
            .clamp(0.0, 1.0) as f32;
        plot_bottom - fraction * (plot_bottom - plot_top)
    }
}

fn paint_timeline_axis(
    painter: egui::Painter,
    rect: egui::Rect,
    scale: &TimelineDelayScale,
    plot_top: f32,
    plot_bottom: f32,
) {
    painter.rect_filled(rect, 6.0, egui::Color32::from_rgb(24, 26, 30));
    painter.text(
        egui::pos2(rect.left() + 4.0, rect.top() + 3.0),
        egui::Align2::LEFT_TOP,
        "delay",
        egui::FontId::monospace(9.0),
        ecos_text_secondary(),
    );

    let mut previous_value = f64::NAN;
    for (value, color) in [
        (scale.max_ns, MAX_DELAY_COLOR),
        (0.0, ecos_text_secondary()),
        (scale.min_ns, NEGATIVE_DELAY_COLOR),
    ] {
        if value.is_nan() || (value - previous_value).abs() < f64::EPSILON {
            continue;
        }
        previous_value = value;
        let y = scale.y(Some(value), plot_top, plot_bottom);
        painter.text(
            egui::pos2(rect.right() - 6.0, y),
            egui::Align2::RIGHT_CENTER,
            format_timeline_axis_delay(value),
            egui::FontId::monospace(8.5),
            color,
        );
        painter.line_segment(
            [
                egui::pos2(rect.right() - 4.0, y),
                egui::pos2(rect.right(), y),
            ],
            egui::Stroke::new(1.0_f32, color),
        );
    }
}

fn paint_timeline_grid(
    painter: &egui::Painter,
    rect: egui::Rect,
    scale: &TimelineDelayScale,
    plot_top: f32,
    plot_bottom: f32,
) {
    let mut previous_value = f64::NAN;
    for (value, color, width) in [
        (scale.max_ns, egui::Color32::from_white_alpha(24), 1.0),
        (0.0, egui::Color32::from_white_alpha(64), 1.2),
        (scale.min_ns, egui::Color32::from_white_alpha(24), 1.0),
    ] {
        if (value - previous_value).abs() < f64::EPSILON {
            continue;
        }
        previous_value = value;
        let y = scale.y(Some(value), plot_top, plot_bottom);
        painter.line_segment(
            [egui::pos2(rect.left(), y), egui::pos2(rect.right(), y)],
            egui::Stroke::new(width, color),
        );
    }
}

fn format_timeline_axis_delay(value: f64) -> String {
    if value.abs() < f64::EPSILON {
        "0".to_string()
    } else if value.abs() < 1.0 {
        format!("{:.1}ps", value * 1000.0)
    } else {
        format!("{value:.2}ns")
    }
}

fn timing_delay_segment_color(
    delay_ns: Option<f64>,
    is_max: bool,
    path_color: egui::Color32,
) -> egui::Color32 {
    if delay_ns.is_some_and(|delay| delay < 0.0) {
        NEGATIVE_DELAY_COLOR
    } else if is_max {
        MAX_DELAY_COLOR
    } else {
        path_color
    }
}

fn timing_stage_tooltip(stage_index: usize, stage: &TimingStage, is_max: bool) -> String {
    let full_pin = timing_stage_full_pin(stage);
    format!(
        "Stage #{}\nKind: {}\nPin: {}\nCell: {}\nDelay: {}\nArrival: {}\nTransition: {}{}",
        stage_index + 1,
        if stage.kind.trim().is_empty() {
            "stage"
        } else {
            stage.kind.as_str()
        },
        full_pin,
        if stage.cell.trim().is_empty() {
            "—"
        } else {
            stage.cell.as_str()
        },
        format_timing_delay(stage.delay_ns),
        format_timing_ns(stage.arrival_ns),
        if stage.transition.trim().is_empty() {
            "—"
        } else {
            stage.transition.as_str()
        },
        if is_max { "\n\nLargest delay node" } else { "" }
    )
}

fn timing_stage_full_pin(stage: &TimingStage) -> String {
    if stage.instance.trim().is_empty() {
        stage.pin.clone()
    } else {
        format!("{}:{}", stage.instance, stage.local_pin_name())
    }
}

fn format_timing_delay(value: Option<f64>) -> String {
    value.map_or_else(
        || "—".to_string(),
        |value| {
            if value.abs() < 1.0 {
                format!("{:+.2}ps", value * 1000.0)
            } else {
                format!("{value:+.3}ns")
            }
        },
    )
}

fn format_timing_ns(value: Option<f64>) -> String {
    value.map_or_else(|| "—".to_string(), |value| format!("{value:.6} ns"))
}

fn abbreviate_timing_name(name: &str, max_chars: usize) -> String {
    if name.chars().count() <= max_chars {
        return name.to_string();
    }
    let suffix = name
        .chars()
        .rev()
        .take(max_chars.saturating_sub(2))
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>();
    format!("…{suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timing_panel_falls_back_to_the_tightest_path_when_native_display_is_invalid() {
        use crate::app::tests::{temp_snapshot_dir, write_empty_snapshot};

        let directory = temp_snapshot_dir("clean_timing_panel");
        write_empty_snapshot(&directory, false);
        let manifest_path = directory.join("geometry.manifest");
        let mut manifest = std::fs::read_to_string(&manifest_path).unwrap();
        manifest.push_str("\ndisplay.broken=broken.gdisplay\n");
        std::fs::write(&manifest_path, manifest).unwrap();
        std::fs::write(directory.join("broken.gdisplay"), b"broken").unwrap();
        let db = ChipViewDb::open(directory.join("geometry.manifest")).unwrap();
        let path = |id: &str, slack| {
            serde_json::json!({
                "path_id": id,
                "analysis_type": "setup",
                "path_group": id,
                "start_point": "in",
                "end_point": format!("out_{id}"),
                "launch_clock": "clk",
                "capture_clock": "clk",
                "check_type": "setup",
                "slack_ns": slack,
                "stages": []
            })
        };
        std::fs::write(
            directory.join("timing_paths.json"),
            serde_json::json!({
                "schema_version": 1,
                "corner": "typical",
                "paths": [path("wide", 0.5), path("tight", 0.001)]
            })
            .to_string(),
        )
        .unwrap();

        let mut state = TimingPanelState::load(&directory, &db);
        assert!(crate::geometry_maps::assets(&manifest_path).is_err());
        assert!(state.has_paths());
        assert!(state.analysis.load_error.is_none());
        assert_eq!(state.analysis.corners.len(), 1);
        assert_eq!(state.analysis.corners[0].path_count, 2);
        assert_eq!(state.analysis.corners[0].violation_count, 0);
        assert_eq!(state.visible_path_indices().len(), 2);
        assert_eq!(
            state.analysis.paths[state.selected_path.unwrap()].path_id,
            "tight"
        );
        state.query = "OUT_WIDE".into();
        assert_eq!(state.visible_path_indices().len(), 1);
        assert_eq!(
            state.analysis.paths[state.visible_path_indices()[0]].path_id,
            "wide"
        );
        state.group = Some("tight".into());
        assert!(state.visible_path_indices().is_empty());
        state.query.clear();
        assert_eq!(
            state.analysis.paths[state.visible_path_indices()[0]].path_id,
            "tight"
        );
        drop(db);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn timing_completion_respects_the_selected_tab() {
        use super::super::AnalysisTab;
        assert!(timing_may_take_focus(AnalysisTab::Map, false));
        assert!(timing_may_take_focus(AnalysisTab::Timing, true));
        assert!(!timing_may_take_focus(AnalysisTab::Drc, true));
    }

    #[test]
    fn timeline_scale_maps_delay_to_vertical_axis() {
        let scale = TimelineDelayScale::new(&[Some(-0.2), Some(0.6), None]);

        assert!((scale.y(Some(-0.2), 10.0, 110.0) - 110.0).abs() < 1.0e-6);
        assert!((scale.y(Some(0.6), 10.0, 110.0) - 10.0).abs() < 1.0e-6);
        assert!((scale.y(Some(0.0), 10.0, 110.0) - 85.0).abs() < 1.0e-6);
    }

    #[test]
    fn timeline_scale_handles_all_zero_delays() {
        let scale = TimelineDelayScale::new(&[Some(0.0), Some(0.0)]);

        assert!(scale.max_ns > scale.min_ns);
        assert!((scale.y(Some(0.0), 10.0, 110.0) - 110.0).abs() < 1.0e-6);
    }

    fn timing_stage(kind: &str) -> TimingStage {
        TimingStage {
            kind: kind.to_string(),
            pin: "u0:A".to_string(),
            instance: "u0".to_string(),
            cell: "BUF".to_string(),
            delay_ns: Some(0.1),
            arrival_ns: Some(0.1),
            transition: "rise".to_string(),
        }
    }

    #[test]
    fn selected_net_stage_uses_its_own_routed_net() {
        let stages = [timing_stage("net_arc"), timing_stage("cell_arc")];

        assert_eq!(timing_selected_route_stage_index(&stages, 0), Some(0));
    }

    #[test]
    fn selected_cell_stage_uses_previous_routed_net() {
        let stages = [
            timing_stage("point"),
            timing_stage("net_arc"),
            timing_stage("cell_arc"),
        ];

        assert_eq!(timing_selected_route_stage_index(&stages, 2), Some(1));
    }

    #[test]
    fn selected_start_stage_has_no_incoming_routed_net() {
        let stages = [timing_stage("point"), timing_stage("net_arc")];

        assert_eq!(timing_selected_route_stage_index(&stages, 0), None);
    }

    fn route_shape(
        shape_id: u64,
        layer_id: u16,
        lx: i32,
        ly: i32,
        hx: i32,
        hy: i32,
    ) -> TimingRouteShape {
        TimingRouteShape::wire(shape_id, layer_id, Rect32 { lx, ly, hx, hy })
    }

    #[test]
    fn shortest_route_excludes_branches_that_do_not_reach_the_sink() {
        let nodes = vec![
            route_shape(1, 1, 0, 0, 20, 10),
            route_shape(2, 1, 20, 0, 60, 10),
            route_shape(3, 1, 25, -30, 45, 0),
            route_shape(4, 1, 60, 0, 100, 10),
            route_shape(5, 1, 100, 0, 120, 10),
        ];

        let route = shortest_timing_route_shape_ids(&nodes, &[0], &[4]).unwrap();

        assert_eq!(route, vec![1, 2, 4, 5]);
    }

    #[test]
    fn shortest_route_crosses_layers_only_through_a_via() {
        crate::v2_fixture::pair(|_, db| {
            let mut nodes = vec![route_shape(1, 1, 400, 390, 430, 410)];
            nodes.extend(db.shape_parts(3).map(TimingRouteShape::from));
            nodes.push(route_shape(4, 3, 490, 460, 510, 490));
            assert_eq!(
                shortest_timing_route_shape_ids(&nodes, &[0], &[4]),
                Some(vec![1, 3, 4])
            );

            // The top extends beyond the horizontal bottom metal. M1 cannot touch it.
            nodes[0] = route_shape(1, 1, 490, 320, 510, 340);
            assert_eq!(shortest_timing_route_shape_ids(&nodes, &[0], &[4]), None);
            // Inside the placement envelope, outside both arms of the cross.
            nodes[0] = route_shape(1, 1, 400, 330, 435, 340);
            assert_eq!(shortest_timing_route_shape_ids(&nodes, &[0], &[4]), None);
        });
    }

    #[test]
    fn shortest_route_returns_none_when_source_and_sink_are_disconnected() {
        let nodes = vec![
            route_shape(1, 1, 0, 0, 10, 10),
            route_shape(2, 1, 20, 0, 30, 10),
        ];

        assert_eq!(shortest_timing_route_shape_ids(&nodes, &[0], &[1]), None);
    }

    #[test]
    fn clock_pin_scoring_prefers_clock_connectivity_over_the_data_pin() {
        assert_eq!(timing_clock_pin_score("D", "data", "CLK_clk", "D"), 0);
        assert!(timing_clock_pin_score("CK", "cts_flow_CLK_clk", "CLK_clk", "D") > 100);
    }

    #[test]
    fn virtual_clock_without_a_route_has_no_physical_anchor() {
        let (endpoint, route) = virtual_timing_clock_geometry("VCLK_clk");

        assert!(endpoint.virtual_clock);
        assert_eq!(endpoint.pin_label.as_deref(), Some("VCLK_clk"));
        assert_eq!(endpoint.source_bbox, None);
        assert_eq!(endpoint.anchor_bbox, None);
        assert!(route.stages.is_empty());
        assert!(route.wire_shape_ids.is_empty());
    }

    #[test]
    fn timing_route_trim_keeps_via_under_m2_pin_overlapping_m1_wire() {
        crate::v2_fixture::pair(|_, db| {
            let source = Rect32 {
                lx: 800,
                ly: 350,
                hx: 850,
                hy: 420,
            };
            let mut pin = db.query_endpoint_pin_primitives("U1", "A").pop().unwrap();
            pin.layer_id = 3; // Move the pin to M2 without changing its XY projection.
            let source = TimingStageGeometry::new(Some(source), vec![]);
            let sink = TimingStageGeometry::new(Some(pin.bbox), vec![pin]);
            assert_eq!(
                trim_net_route_shapes(&db, &[2, 3], &source, &sink),
                Some(vec![2, 3])
            );
        });
    }

    #[test]
    fn timing_route_trim_keeps_three_layer_via_connection_in_v2() {
        crate::v2_fixture::pair(|_v1, db| {
            let nodes = db.shape_parts(3).collect::<Vec<_>>();
            assert_eq!(
                nodes
                    .iter()
                    .map(|part| part.layer_id)
                    .collect::<BTreeSet<_>>(),
                BTreeSet::from([1, 2, 3])
            );
            let anchor =
                |lx, ly, hx, hy| TimingStageGeometry::new(Some(Rect32 { lx, ly, hx, hy }), vec![]);
            let source = anchor(800, 350, 850, 420);
            let top = anchor(490, 460, 510, 465);
            let empty_corner = anchor(425, 335, 435, 340);
            assert_eq!(
                trim_net_route_shapes(&db, &[2, 3], &source, &top),
                Some(vec![2, 3])
            );
            assert_eq!(
                trim_net_route_shapes(&db, &[2, 3], &source, &empty_corner),
                None
            );
        });
    }
}
