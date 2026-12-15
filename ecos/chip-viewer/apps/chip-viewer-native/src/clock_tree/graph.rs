use crate::clock_tree::view_model::{ClockGraphIndex, ClockNode};

use super::layout::{
    self, TreeAxis, TreeAxisKind, TreeRow, LEAF_HEIGHT, LEAF_ROW_SPACING, LEAF_WIDTH, NODE_HEIGHT,
    NODE_WIDTH,
};
use super::{layout_target_for_node, ClockTreePanel, LayoutTarget, TreeViewMode};

const VIEW_PADDING: f32 = 28.0;
const MIN_ZOOM: f32 = 0.002;
const MAX_ZOOM: f32 = 4.0;
const MIN_INTERNAL_LABEL_ZOOM: f32 = 0.55;
const LEAF_LABEL_ZOOM: f32 = 1.25;
const LEAF_TRIANGLE_MIN_PIXELS: f32 = 3.0;
const MIN_NODE_HIT_SIZE: f32 = 8.0;
const MAX_EDGE_INTERACTIONS: usize = 1200;
const MIN_EDGE_INTERACTION_ZOOM: f32 = 0.4;
const FANOUT_RAIL_OFFSET: f32 = 14.0;
const TREE_AXIS_WIDTH: f32 = 72.0;
const TREE_AXIS_TICK_TARGET_PX: f32 = 24.0;
const TREE_AXIS_TICK_LIMIT: usize = 256;

fn delay_tick_decimals(step: f64) -> usize {
    if step >= 0.01 {
        3
    } else if step >= 0.001 {
        4
    } else if step >= 0.0001 {
        5
    } else {
        6
    }
}

fn smoothstep(edge0: f32, edge1: f32, value: f32) -> f32 {
    let t = ((value - edge0) / (edge1 - edge0).max(f32::EPSILON)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn is_leaf(index: &ClockGraphIndex, row: &TreeRow) -> bool {
    let node = &index.nodes[row.node];
    node.sink || node.kind == chip_model::ClockNodeKind::Sink
}

fn leaf_visual_size(zoom: f32) -> egui::Vec2 {
    let detail = smoothstep(0.38, 0.95, zoom);
    let normal = egui::vec2(
        (LEAF_WIDTH * zoom).clamp(3.0, 14.0),
        (LEAF_HEIGHT * zoom).clamp(3.0, 14.0),
    );
    egui::vec2(1.2, 1.2) * (1.0 - detail) + normal * detail
}

fn leaf_is_dot(size: egui::Vec2) -> bool {
    size.x < LEAF_TRIANGLE_MIN_PIXELS
}

fn triangle_vertices(point: egui::Pos2, size: egui::Vec2, apex_up: bool) -> [egui::Pos2; 3] {
    let half = size * 0.5;
    if apex_up {
        [
            egui::pos2(point.x, point.y - half.y),
            egui::pos2(point.x + half.x, point.y + half.y),
            egui::pos2(point.x - half.x, point.y + half.y),
        ]
    } else {
        [
            egui::pos2(point.x - half.x, point.y - half.y),
            egui::pos2(point.x + half.x, point.y - half.y),
            egui::pos2(point.x, point.y + half.y),
        ]
    }
}

fn clock_tree_edge_points(start: egui::Pos2, end: egui::Pos2, zoom: f32) -> Vec<egui::Pos2> {
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    if dy <= 1.0 || dx.abs() <= 0.5 {
        return vec![start, end];
    }

    let stub_y = start.y + (FANOUT_RAIL_OFFSET * zoom).clamp(6.0, 18.0).min(dy * 0.35);
    let diagonal_dx = (18.0 * zoom).clamp(5.0, 28.0).min(dx.abs() * 0.5);
    let diagonal_dy = (12.0 * zoom).clamp(4.0, 20.0).min((end.y - stub_y) * 0.55);
    let horizontal_end_x = end.x - dx.signum() * diagonal_dx;
    let diagonal_end_y = stub_y + diagonal_dy;

    vec![
        start,
        egui::pos2(start.x, stub_y),
        egui::pos2(horizontal_end_x, stub_y),
        egui::pos2(end.x, diagonal_end_y),
        end,
    ]
}

fn nice_tick_step(raw_step: f64) -> f64 {
    if !raw_step.is_finite() || raw_step <= 0.0 {
        return 1.0;
    }
    let magnitude = 10.0_f64.powf(raw_step.log10().floor());
    let normalized = raw_step / magnitude;
    let rounded = if normalized <= 1.0 {
        1.0
    } else if normalized <= 2.0 {
        2.0
    } else if normalized <= 2.5 {
        2.5
    } else if normalized <= 5.0 {
        5.0
    } else {
        10.0
    };
    rounded * magnitude
}

fn delay_tick_values(minimum: f64, maximum: f64, height: f32) -> Vec<f64> {
    if !minimum.is_finite()
        || !maximum.is_finite()
        || maximum <= minimum
        || !height.is_finite()
        || height <= 0.0
    {
        return Vec::new();
    }
    let maximum_intervals =
        ((height / TREE_AXIS_TICK_TARGET_PX).floor() as usize).clamp(1, TREE_AXIS_TICK_LIMIT);
    let step = nice_tick_step((maximum - minimum) / maximum_intervals as f64);
    let first = (minimum / step).ceil() * step;
    let mut values = Vec::with_capacity(maximum_intervals + 2);
    let mut value = first;
    while value < maximum - step * 1e-6 && values.len() < TREE_AXIS_TICK_LIMIT {
        if value >= minimum - step * 1e-6 {
            values.push(value);
        }
        value += step;
    }
    values
}

fn internal_visual_size(zoom: f32) -> egui::Vec2 {
    let overview = egui::vec2(
        (NODE_WIDTH * zoom).clamp(5.0, 18.0),
        (NODE_HEIGHT * zoom).clamp(4.0, 12.0),
    );
    let compact = smoothstep(0.35, 1.0, zoom);
    overview * (1.0 - compact) + leaf_visual_size(zoom) * compact
}

fn node_visual_size(index: &ClockGraphIndex, row: &TreeRow, zoom: f32) -> egui::Vec2 {
    if is_leaf(index, row) {
        leaf_visual_size(zoom)
    } else {
        internal_visual_size(zoom)
    }
}

fn node_hit_size(index: &ClockGraphIndex, row: &TreeRow, zoom: f32) -> egui::Vec2 {
    let size = node_visual_size(index, row, zoom);
    egui::vec2(size.x.max(MIN_NODE_HIT_SIZE), size.y.max(MIN_NODE_HIT_SIZE))
}

fn delay_color(value: f64, bounds: (f64, f64)) -> egui::Color32 {
    let range = (bounds.1 - bounds.0).max(0.001);
    let t = ((value - bounds.0) / range).clamp(0.0, 1.0);
    let (from, to, local) = if t < 0.55 {
        ((232.0, 210.0, 58.0), (255.0, 146.0, 32.0), t / 0.55)
    } else {
        ((255.0, 146.0, 32.0), (226.0, 48.0, 38.0), (t - 0.55) / 0.45)
    };
    egui::Color32::from_rgb(
        (from.0 + (to.0 - from.0) * local) as u8,
        (from.1 + (to.1 - from.1) * local) as u8,
        (from.2 + (to.2 - from.2) * local) as u8,
    )
}

fn node_color(
    index: &ClockGraphIndex,
    node: &ClockNode,
    row: &TreeRow,
    view_mode: TreeViewMode,
    delay_bounds: (f64, f64),
    maximum_depth: usize,
) -> egui::Color32 {
    if !index.issues[node.index].is_empty() {
        egui::Color32::from_rgb(163, 66, 62)
    } else {
        match view_mode {
            TreeViewMode::RealDelay => node
                .arrival_ns
                .map_or(egui::Color32::from_gray(65), |arrival| {
                    delay_color(arrival, delay_bounds)
                }),
            TreeViewMode::UnitDelay => {
                delay_color(row.depth as f64, (0.0, maximum_depth.max(1) as f64))
            }
        }
    }
}

fn row_at_position(
    index: &ClockGraphIndex,
    rows: &[TreeRow],
    render_rows: &[usize],
    y_bands: &[layout::YBand],
    pointer: egui::Pos2,
    origin: egui::Pos2,
    rect: egui::Rect,
    zoom: f32,
) -> Option<usize> {
    if !rect.contains(pointer) || y_bands.is_empty() {
        return None;
    }
    let world = (pointer - origin) / zoom;
    let pixel_margin = MIN_NODE_HIT_SIZE * 0.5 / zoom;
    let y_margin = (NODE_HEIGHT.max(LEAF_ROW_SPACING) * 0.5 + 2.0).max(pixel_margin);
    let x_margin = NODE_WIDTH.max(pixel_margin);
    let first_band = y_bands.partition_point(|band| band.y < f64::from(world.y - y_margin));
    let end_band = y_bands.partition_point(|band| band.y <= f64::from(world.y + y_margin));
    for band in &y_bands[first_band..end_band] {
        let order = &render_rows[band.rows.clone()];
        let first =
            order.partition_point(|&ordinal| rows[ordinal].x < f64::from(world.x - x_margin));
        let end =
            order.partition_point(|&ordinal| rows[ordinal].x <= f64::from(world.x + x_margin));
        for &ordinal in &order[first..end] {
            let row = &rows[ordinal];
            let point = origin + egui::vec2(row.x as f32, row.y as f32) * zoom;
            let hit = egui::Rect::from_center_size(point, node_hit_size(index, row, zoom));
            if hit.contains(pointer) {
                return Some(ordinal);
            }
        }
    }
    None
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum GraphHost {
    LeftDock,
    Embedded,
}

impl ClockTreePanel {
    fn tree_bounds(&self) -> Option<egui::Rect> {
        let mut bounds: Option<egui::Rect> = None;
        for row in &self.rows {
            let half_width = if row.leaf_fan {
                LEAF_WIDTH * 0.5
            } else {
                NODE_WIDTH * 0.5
            };
            let half_height = if row.leaf_fan {
                LEAF_HEIGHT * 0.5
            } else {
                NODE_HEIGHT * 0.5
            };
            let node_rect = egui::Rect::from_min_max(
                egui::pos2(row.x as f32 - half_width, row.y as f32 - half_height),
                egui::pos2(row.x as f32 + half_width, row.y as f32 + half_height),
            );
            bounds = Some(bounds.map_or(node_rect, |current| current.union(node_rect)));
        }
        bounds
    }

    fn center_tree_on_root(&mut self, rect: egui::Rect) {
        self.zoom = 0.8;
        let (root_x, root_y) = self
            .rows
            .iter()
            .find(|row| row.parent.is_none())
            .map_or((0.0, 0.0), |row| (row.x as f32, row.y as f32));
        self.pan = egui::vec2(
            rect.width() * 0.5 - root_x * self.zoom,
            VIEW_PADDING + NODE_HEIGHT * 0.5 * self.zoom - root_y * self.zoom,
        );
    }

    fn fit_tree_to_rect(&mut self, rect: egui::Rect) {
        let Some(bounds) = self.tree_bounds() else {
            return;
        };
        let available_width = (rect.width() - 2.0 * VIEW_PADDING).max(1.0);
        let available_height = (rect.height() - 2.0 * VIEW_PADDING).max(1.0);
        self.zoom = (available_width / bounds.width().max(1.0))
            .min(available_height / bounds.height().max(1.0))
            .min(1.0)
            .max(MIN_ZOOM);
        self.pan = rect.size() * 0.5 - bounds.center().to_vec2() * self.zoom;
    }

    fn paint_tree_axis(
        &self,
        painter: &egui::Painter,
        rect: egui::Rect,
        origin: egui::Pos2,
        zoom: f32,
        axis: TreeAxis,
        axis_width: f32,
    ) {
        let top_y = origin.y + axis.top_y as f32 * zoom;
        let bottom_y = origin.y + axis.bottom_y as f32 * zoom;
        if bottom_y < rect.top() || top_y > rect.bottom() {
            return;
        }

        let gutter = egui::Rect::from_min_max(
            rect.min,
            egui::pos2(rect.left() + axis_width, rect.bottom()),
        );
        painter.rect_filled(
            gutter,
            0.0,
            egui::Color32::from_rgba_unmultiplied(15, 20, 27, 230),
        );
        let axis_label = match axis.kind {
            TreeAxisKind::Level => "LEVEL",
            TreeAxisKind::DelayNs if axis_width < TREE_AXIS_WIDTH => "ns",
            TreeAxisKind::DelayNs => "DELAY (ns)",
        };
        painter.text(
            egui::pos2(rect.left() + 8.0, rect.top() + 8.0),
            egui::Align2::LEFT_TOP,
            axis_label,
            egui::FontId::proportional(10.0),
            egui::Color32::from_gray(185),
        );

        let axis_x = rect.left() + axis_width - 10.0;
        let line_top = top_y.max(rect.top() + 28.0);
        let line_bottom = bottom_y.min(rect.bottom() - 8.0);
        if line_bottom <= line_top {
            return;
        }
        let axis_color = egui::Color32::from_rgb(117, 139, 158);
        let guide_color = egui::Color32::from_rgba_unmultiplied(117, 139, 158, 64);

        painter.line_segment(
            [
                egui::pos2(axis_x, line_top),
                egui::pos2(axis_x, line_bottom),
            ],
            egui::Stroke::new(1.0, axis_color),
        );
        let paint_tick = |y: f32, label: String| {
            if y < line_top - 0.5 || y > line_bottom + 0.5 {
                return;
            }
            painter.line_segment(
                [egui::pos2(axis_x - 5.0, y), egui::pos2(axis_x, y)],
                egui::Stroke::new(1.0, axis_color),
            );
            painter.extend(egui::Shape::dotted_line(
                &[
                    egui::pos2(axis_x + 2.0, y),
                    egui::pos2(rect.right() - 8.0, y),
                ],
                guide_color,
                6.0,
                0.8,
            ));
            painter.text(
                egui::pos2(axis_x - 8.0, y),
                egui::Align2::RIGHT_CENTER,
                label,
                egui::FontId::proportional(9.0),
                egui::Color32::from_gray(182),
            );
        };

        let pixel_span = (bottom_y - top_y).max(f32::EPSILON);
        let axis_range = axis.maximum - axis.minimum;
        let visible_minimum =
            axis.minimum + axis_range * f64::from((line_top - top_y) / pixel_span);
        let visible_maximum =
            axis.minimum + axis_range * f64::from((line_bottom - top_y) / pixel_span);
        let maximum_intervals = (((line_bottom - line_top) / TREE_AXIS_TICK_TARGET_PX).floor()
            as usize)
            .clamp(1, TREE_AXIS_TICK_LIMIT);
        let mut ticks = Vec::with_capacity(maximum_intervals + 2);
        let mut push_tick = |value: f64, y: f32| {
            if ticks
                .iter()
                .all(|(_, existing_y): &(f64, f32)| (existing_y - y).abs() >= 8.0)
            {
                ticks.push((value, y));
            }
        };
        match axis.kind {
            TreeAxisKind::Level => {
                let step = ((visible_maximum - visible_minimum) / maximum_intervals as f64)
                    .ceil()
                    .max(1.0);
                let mut level = (visible_minimum / step).ceil() * step;
                while level <= visible_maximum + step * 1e-6 {
                    let fraction = ((level - axis.minimum) / axis_range.max(f64::EPSILON)) as f32;
                    push_tick(level, top_y + (bottom_y - top_y) * fraction);
                    level += step;
                }
                if top_y >= line_top - 0.5 {
                    push_tick(axis.minimum, top_y);
                }
                if bottom_y <= line_bottom + 0.5 {
                    push_tick(axis.maximum, bottom_y);
                }
            }
            TreeAxisKind::DelayNs => {
                let step =
                    nice_tick_step((visible_maximum - visible_minimum) / maximum_intervals as f64);
                for value in
                    delay_tick_values(visible_minimum, visible_maximum, line_bottom - line_top)
                {
                    let fraction = ((value - axis.minimum) / axis_range.max(f64::EPSILON)) as f32;
                    push_tick(value, top_y + (bottom_y - top_y) * fraction);
                }
                if top_y >= line_top - 0.5 {
                    push_tick(axis.minimum, top_y);
                }
                if bottom_y <= line_bottom + 0.5 {
                    push_tick(axis.maximum, bottom_y);
                }
                ticks.sort_by(|left, right| left.1.total_cmp(&right.1));
                let decimals = delay_tick_decimals(step);
                for (value, y) in ticks {
                    paint_tick(y, format!("{value:.decimals$}"));
                }
                return;
            }
        }
        for (value, y) in ticks {
            paint_tick(y, format!("{value:.0}"));
        }
    }

    pub(super) fn draw_graph(
        &mut self,
        ui: &mut egui::Ui,
        host: GraphHost,
    ) -> Option<LayoutTarget> {
        if !self.open {
            return None;
        }
        self.poll(ui.ctx());
        let Some(data) = self.data.clone() else {
            ui.spinner();
            ui.label("Loading clock tree…");
            return None;
        };
        let Some(index) = data.view.clocks.get(self.clock) else {
            ui.label("No clock graph is available.");
            return None;
        };
        let timed_nodes = index.timed_node_count;
        let has_timing = timed_nodes > 0;
        let complete_timing = timed_nodes == index.nodes.len();
        if !has_timing && self.view_mode != TreeViewMode::UnitDelay {
            self.view_mode = TreeViewMode::UnitDelay;
            self.rows_dirty = true;
        }
        let dock = host == GraphHost::LeftDock;
        let compact = dock && ui.available_width() < 360.0;
        let mut action = None;
        ui.horizontal_wrapped(|ui| {
            self.rows_dirty |= ui
                .add(
                    egui::TextEdit::singleline(&mut self.search)
                        .hint_text("Find pin")
                        .desired_width(if compact { 72.0 } else { 130.0 }),
                )
                .on_hover_text("Search instance or qualified pin name")
                .changed();
            self.rows_dirty |= ui
                .checkbox(
                    &mut self.only_issues,
                    if dock { "Attention" } else { "Attention paths" },
                )
                .changed();
            self.rows_dirty |= ui
                .selectable_value(
                    &mut self.view_mode,
                    TreeViewMode::UnitDelay,
                    if dock { "Unit" } else { "Unit delay" },
                )
                .changed();
            ui.add_enabled_ui(has_timing, |ui| {
                self.rows_dirty |= ui
                    .selectable_value(
                        &mut self.view_mode,
                        TreeViewMode::RealDelay,
                        if dock { "Real" } else { "Real delay" },
                    )
                    .changed();
            });
        });
        if dock {
            if !complete_timing {
                ui.small(format!(
                    "Timing available for {timed_nodes}/{} nodes",
                    index.nodes.len()
                ));
            }
        } else {
            if !has_timing {
                ui.colored_label(
                    egui::Color32::YELLOW,
                    "Unit delay view · insertion timing is unavailable for this clock.",
                );
            } else if self.view_mode == TreeViewMode::RealDelay && !complete_timing {
                let total = index.nodes.len();
                ui.colored_label(
                    egui::Color32::YELLOW,
                    format!("Partial timing: {timed_nodes}/{total} nodes have an arrival. Untimed nodes stay at their unit-delay level."),
                );
            }
            if self.view_mode == TreeViewMode::UnitDelay {
                ui.label(
                    egui::RichText::new("Unit delay view · node height follows topology level")
                        .small()
                        .color(egui::Color32::from_gray(170)),
                );
            } else if let Some(axis) = self.tree_axis {
                ui.label(
                    egui::RichText::new(format!(
                        "Node Y = insertion delay from root (0 → late ↓) · {:.4}–{:.4} ns",
                        axis.minimum, axis.maximum
                    ))
                    .small()
                    .color(egui::Color32::from_gray(170)),
                );
            }
        }
        ui.horizontal_wrapped(|ui| {
            if ui.small_button("Collapse").clicked() {
                self.collapsed.clear();
                for (node, children) in index.children.iter().enumerate() {
                    if !children.is_empty() {
                        self.collapsed.insert(node);
                    }
                }
                for &root in &index.roots {
                    self.collapsed.remove(&root);
                }
                self.rows_dirty = true;
            }
            if ui
                .small_button(if dock { "+level" } else { "Expand level" })
                .on_hover_text("Expand level")
                .clicked()
            {
                for row in &self.rows {
                    self.collapsed.remove(&row.node);
                }
                self.rows_dirty = true;
            }
            if ui
                .small_button(if dock { "All" } else { "Expand all" })
                .on_hover_text("Expand all")
                .clicked()
            {
                self.collapsed.clear();
                self.rows_dirty = true;
            }
            if ui.small_button("-").on_hover_text("Zoom out").clicked() {
                self.zoom_step -= 1;
            }
            if ui.small_button("+").on_hover_text("Zoom in").clicked() {
                self.zoom_step += 1;
            }
            if ui
                .small_button(if dock { "Root" } else { "Center root" })
                .on_hover_text("Center root")
                .clicked()
            {
                self.center_root_view = true;
                self.fit_tree_view = false;
            }
            if ui
                .small_button(if dock { "Fit" } else { "Fit tree" })
                .on_hover_text("Fit tree")
                .clicked()
            {
                self.fit_tree_view = true;
                self.center_root_view = false;
            }
            if !dock {
                ui.label("Scroll: zoom · Drag: pan · Double-click: fold · Click: select");
            }
        });
        if self.rows_dirty {
            let layout_mode = match self.view_mode {
                TreeViewMode::UnitDelay => layout::TreeLayoutMode::UnitDelay,
                TreeViewMode::RealDelay => layout::TreeLayoutMode::RealDelay,
            };
            let layout = layout::visible_rows(
                index,
                &self.collapsed,
                &self.search,
                self.only_issues,
                layout_mode,
            );
            self.rows = layout.rows;
            // A real-delay scale can be thousands of units taller than a
            // small tree is wide. Spread branches without changing delays
            // or the ordering used by the hit-test index.
            if let Some(bounds) = dock.then(|| self.tree_bounds()).flatten() {
                let scale = (bounds.height() * 0.5 / bounds.width().max(1.0)).clamp(1.0, 12.0);
                for row in &mut self.rows {
                    row.x *= f64::from(scale);
                }
            }
            self.render_rows = layout.render_rows;
            self.y_bands = layout.y_bands;
            self.tree_axis = layout.axis;
            self.delay_bounds = layout
                .axis
                .filter(|axis| axis.kind == TreeAxisKind::DelayNs)
                .map_or((0.0, 1.0), |axis| (axis.minimum, axis.maximum));
            self.rows_dirty = false;
            if dock && !self.focus_selected {
                self.fit_tree_view = true;
            }
        }
        if self.rows.is_empty() {
            ui.label("No matching clock nodes.");
            return None;
        }
        if !dock && !index.diagnostics.is_empty() {
            ui.colored_label(egui::Color32::YELLOW, index.diagnostics.join(" · "));
        }
        let (rect, response) = ui.allocate_exact_size(
            ui.available_size().max(egui::vec2(1.0, 1.0)),
            egui::Sense::click_and_drag(),
        );
        let axis_width = if compact { 52.0 } else { TREE_AXIS_WIDTH };
        let gutter = if dock && self.tree_axis.is_some() {
            axis_width
        } else {
            0.0
        };
        let plot = rect.with_min_x(rect.left() + gutter);
        if dock {
            let id = response.id.with("plot_size");
            if let Some(previous) = ui.data_mut(|data| {
                let previous = data.get_temp::<egui::Vec2>(id);
                data.insert_temp(id, plot.size());
                previous
            }) {
                self.pan += (plot.size() - previous) * 0.5;
            }
        }
        if self.fit_tree_view {
            self.fit_tree_to_rect(plot);
            self.pan.x += gutter;
            self.fit_tree_view = false;
        } else if self.center_root_view {
            self.center_tree_on_root(plot);
            self.pan.x += gutter;
            self.center_root_view = false;
        }
        if self.zoom_step != 0 {
            let old_zoom = self.zoom;
            self.zoom = (self.zoom * 1.25_f32.powi(self.zoom_step)).clamp(MIN_ZOOM, MAX_ZOOM);
            let anchor = rect.center() - rect.min;
            self.pan = anchor - (anchor - self.pan) * (self.zoom / old_zoom);
            self.zoom_step = 0;
        }
        if response.dragged() {
            self.pan += ui.input(|input| input.pointer.delta());
        }
        if response.hovered() {
            let scroll = ui.input(|input| input.smooth_scroll_delta.y);
            if scroll != 0.0 {
                let old_zoom = self.zoom;
                self.zoom = (self.zoom * (scroll * 0.002).exp()).clamp(MIN_ZOOM, MAX_ZOOM);
                let anchor = response.hover_pos().unwrap_or(rect.center()) - rect.min;
                self.pan = anchor - (anchor - self.pan) * (self.zoom / old_zoom);
            }
        }
        if self.focus_selected {
            if let Some(row) = self.rows.iter().find(|row| Some(row.node) == self.selected) {
                self.pan.x = gutter + plot.width() * 0.5 - row.x as f32 * self.zoom;
                self.pan.y = rect.height() * 0.45 - row.y as f32 * self.zoom;
            }
            self.focus_selected = false;
        }

        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 4.0, egui::Color32::from_rgb(22, 27, 35));
        let origin = rect.min + self.pan;
        let zoom = self.zoom;
        let node_point = |row: &TreeRow| origin + egui::vec2(row.x as f32, row.y as f32) * zoom;

        let top = f64::from((rect.top() - origin.y) / zoom - NODE_HEIGHT);
        let bottom = f64::from((rect.bottom() - origin.y) / zoom + NODE_HEIGHT);
        let left = f64::from((rect.left() - origin.x) / zoom - NODE_WIDTH);
        let right = f64::from((rect.right() - origin.x) / zoom + NODE_WIDTH);
        let first_band = self.y_bands.partition_point(|band| band.y < top);
        let end_band = self.y_bands.partition_point(|band| band.y <= bottom);
        let mut visible_ranges = Vec::new();
        for band in &self.y_bands[first_band..end_band] {
            let order = &self.render_rows[band.rows.clone()];
            let start = order.partition_point(|&ordinal| self.rows[ordinal].x < left);
            let end = order.partition_point(|&ordinal| self.rows[ordinal].x <= right);
            if start < end {
                visible_ranges.push(band.rows.start + start..band.rows.start + end);
            }
        }
        let visible_count = visible_ranges
            .iter()
            .map(|range| range.len())
            .sum::<usize>();
        let interact_with_edges =
            visible_count <= MAX_EDGE_INTERACTIONS && zoom >= MIN_EDGE_INTERACTION_ZOOM;
        let maximum_depth = self.rows.iter().map(|row| row.depth).max().unwrap_or(1);
        let edge_alpha = (zoom * 1.8).clamp(0.32, 1.0);
        let edge_stroke = egui::Stroke::new(
            (zoom * 1.1).clamp(0.55, 1.4),
            egui::Color32::from_rgba_unmultiplied(116, 132, 148, (edge_alpha * 255.0) as u8),
        );
        let mut edge_shapes = Vec::with_capacity(visible_count);
        let mut node_shapes = Vec::with_capacity(visible_count);
        let mut labels = Vec::new();
        let mut net_clicked = None;
        for visible in &visible_ranges {
            for &ordinal in &self.render_rows[visible.clone()] {
                let row = &self.rows[ordinal];
                let node = &index.nodes[row.node];
                let point = node_point(row);
                let child_size = node_visual_size(index, row, zoom);
                if let Some(parent) = row.parent {
                    let parent_row = &self.rows[parent];
                    let parent_point = node_point(parent_row);
                    let parent_size = node_visual_size(index, parent_row, zoom);
                    let start = egui::pos2(parent_point.x, parent_point.y + parent_size.y * 0.5);
                    let end = egui::pos2(point.x, point.y - child_size.y * 0.5);
                    let points = clock_tree_edge_points(start, end, zoom);
                    let route_anchor = points
                        .get(points.len().saturating_sub(2))
                        .zip(points.last())
                        .map_or(end, |(from, to)| {
                            egui::pos2((from.x + to.x) * 0.5, (from.y + to.y) * 0.5)
                        });
                    edge_shapes.push(egui::Shape::line(points, edge_stroke));
                    if interact_with_edges {
                        if let Some(edge_index) = index
                            .edge_by_pair
                            .get(&(parent_row.node, row.node))
                            .copied()
                        {
                            if let Some(edge) = index.edges.get(edge_index) {
                                let hit = ui
                                    .interact(
                                        egui::Rect::from_center_size(
                                            route_anchor,
                                            egui::vec2(18.0, 18.0),
                                        ),
                                        egui::Id::new(("clock_tree_edge", ordinal)),
                                        egui::Sense::click(),
                                    )
                                    .on_hover_ui(|ui| {
                                        ui.label(format!(
                                            "net {} · cell {} · {:?} edge · {:?} polarity",
                                            if edge.net_name.is_empty() {
                                                "unavailable"
                                            } else {
                                                &edge.net_name
                                            },
                                            if edge.cell_name.is_empty() {
                                                "unavailable"
                                            } else {
                                                &edge.cell_name
                                            },
                                            edge.kind,
                                            edge.polarity
                                        ));
                                    });
                                if hit.clicked() && !edge.net_name.is_empty() {
                                    net_clicked = Some(edge_index);
                                }
                            }
                        }
                    }
                }

                let color = node_color(
                    index,
                    node,
                    row,
                    self.view_mode,
                    self.delay_bounds,
                    maximum_depth,
                );
                if is_leaf(index, row) {
                    if leaf_is_dot(child_size) {
                        node_shapes.push(egui::Shape::circle_filled(
                            point,
                            child_size.x.max(1.0) * 0.5,
                            color,
                        ));
                        if self.selected == Some(row.node) {
                            node_shapes.push(egui::Shape::circle_stroke(
                                point,
                                child_size.x.max(1.0) * 0.5 + 1.0,
                                egui::Stroke::new(1.0, egui::Color32::WHITE),
                            ));
                        }
                    } else {
                        let triangle = triangle_vertices(point, child_size, true);
                        let stroke = if self.selected == Some(row.node) {
                            egui::Stroke::new(1.5, egui::Color32::WHITE)
                        } else {
                            egui::Stroke::NONE
                        };
                        node_shapes.push(egui::Shape::convex_polygon(
                            triangle.to_vec(),
                            color,
                            stroke,
                        ));
                    }
                    let fan_has_room =
                        row.fan_spacing <= f32::EPSILON || row.fan_spacing * zoom >= 8.0;
                    if self.selected == Some(row.node) || (zoom >= LEAF_LABEL_ZOOM && fan_has_room)
                    {
                        let label: String = node.name.chars().take(20).collect();
                        let label = node
                            .arrival_ns
                            .map_or(label.clone(), |arrival| format!("{label}\n{arrival:.4} ns"));
                        labels.push((
                            egui::pos2(point.x, point.y + child_size.y * 0.5 + 2.0),
                            egui::Align2::CENTER_TOP,
                            label,
                            egui::FontId::proportional((8.0 * zoom).clamp(6.0, 8.0)),
                            egui::Color32::from_gray(205),
                        ));
                    }
                } else {
                    let triangle = triangle_vertices(point, child_size, false);
                    let stroke = if self.selected == Some(row.node) {
                        egui::Stroke::new((1.5 * zoom).clamp(1.0, 2.0), egui::Color32::WHITE)
                    } else {
                        egui::Stroke::NONE
                    };
                    node_shapes.push(egui::Shape::convex_polygon(
                        triangle.to_vec(),
                        color,
                        stroke,
                    ));
                    if zoom >= MIN_INTERNAL_LABEL_ZOOM {
                        let prefix = if row.reference {
                            "↪ "
                        } else if !index.children[row.node].is_empty()
                            && self.collapsed.contains(&row.node)
                        {
                            "+ "
                        } else {
                            ""
                        };
                        let label: String = node.name.chars().take(23).collect();
                        let arrival = node
                            .arrival_ns
                            .map_or_else(|| "?".to_string(), |value| format!("{value:.4} ns"));
                        labels.push((
                            point,
                            egui::Align2::CENTER_CENTER,
                            format!("{prefix}{label}\n{arrival}"),
                            egui::FontId::proportional((11.0 * zoom).clamp(6.0, 18.0)),
                            egui::Color32::WHITE,
                        ));
                    }
                }
            }
        }

        painter.extend(edge_shapes);
        painter.extend(node_shapes);
        for (point, align, text, font, color) in labels {
            painter.text(point, align, text, font, color);
        }

        if let Some(axis) = self.tree_axis {
            self.paint_tree_axis(&painter, rect, origin, zoom, axis, axis_width);
        }

        let pointer = response
            .hover_pos()
            .or_else(|| response.interact_pointer_pos())
            .filter(|pointer| self.tree_axis.is_none() || pointer.x >= rect.left() + axis_width);
        let hovered = pointer.and_then(|pointer| {
            row_at_position(
                index,
                &self.rows,
                &self.render_rows,
                &self.y_bands,
                pointer,
                origin,
                rect,
                zoom,
            )
        });
        if let Some(ordinal) = hovered {
            let row = &self.rows[ordinal];
            let node = &index.nodes[row.node];
            let _ = response.clone().on_hover_ui(|ui| {
                ui.label(format!(
                    "{}\ninstance {} · pin {}\nmaster {} · kind {:?}\narrival {} · slew {}\nfanout {} · subtree {} sinks · spread {}\n{}",
                    node.name,
                    if node.instance_name.is_empty() {
                        "top-level"
                    } else {
                        &node.instance_name
                    },
                    node.pin_name,
                    if node.master.is_empty() { "n/a" } else { &node.master },
                    node.kind,
                    super::measurement(node.arrival_ns, "ns"),
                    super::measurement(node.slew_ns, "ns"),
                    index.children[row.node].len(),
                    index.stats[row.node].sink_count,
                    super::measurement(index.stats[row.node].skew_ns(), "ns"),
                    index.issues[row.node].join("\n")
                ));
            });
            if response.clicked() {
                self.selected = Some(row.node);
                action = Some(layout_target_for_node(index, row.node));
            }
            if response.double_clicked() && !row.reference {
                let node = row.node;
                if !self.collapsed.remove(&node) {
                    self.collapsed.insert(node);
                }
                self.rows_dirty = true;
            }
        }
        if let Some(edge_index) = net_clicked {
            let edge = &index.edges[edge_index];
            action = Some(LayoutTarget::Net(edge.net_name.clone()));
        }
        action
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaf_lod_grows_from_dot_to_triangle() {
        let panorama = leaf_visual_size(0.1);
        let detail = leaf_visual_size(1.0);

        assert!(leaf_is_dot(panorama));
        assert!(!leaf_is_dot(detail));
        assert!(detail.x > panorama.x * 3.0);
        assert!(detail.y > panorama.y * 3.0);
    }

    #[test]
    fn internal_nodes_keep_a_visible_minimum() {
        let size = internal_visual_size(0.01);

        assert!(size.x >= 5.0);
        assert!(size.y >= 4.0);
    }

    #[test]
    fn internal_nodes_converge_to_leaf_size_when_zoomed_in() {
        for zoom in [1.0, 1.5, 2.0] {
            assert_eq!(internal_visual_size(zoom), leaf_visual_size(zoom));
        }

        let overview = internal_visual_size(0.4);
        let leaf = leaf_visual_size(0.4);
        assert!(overview.x > leaf.x);
        assert!(overview.y > leaf.y);
    }

    #[test]
    fn non_leaf_triangle_points_down() {
        let triangle = triangle_vertices(egui::pos2(10.0, 20.0), egui::vec2(20.0, 10.0), false);

        assert_eq!(triangle[0], egui::pos2(0.0, 15.0));
        assert_eq!(triangle[1], egui::pos2(20.0, 15.0));
        assert_eq!(triangle[2], egui::pos2(10.0, 25.0));
    }

    #[test]
    fn delay_axis_precision_tracks_tick_step() {
        assert_eq!(delay_tick_decimals(0.02), 3);
        assert_eq!(delay_tick_decimals(0.002), 4);
        assert_eq!(delay_tick_decimals(0.0002), 5);
        assert_eq!(delay_tick_decimals(0.00002), 6);
    }

    #[test]
    fn delay_color_ramps_from_yellow_through_orange_to_red() {
        let early = delay_color(0.0, (0.0, 1.0));
        let middle = delay_color(0.55, (0.0, 1.0));
        let late = delay_color(1.0, (0.0, 1.0));

        assert!(early.r() > 200 && early.g() > 180 && early.b() < 100);
        assert!(middle.r() > 240 && middle.g() > 100 && middle.g() < 190);
        assert!(late.r() > 190 && late.g() < 100 && late.b() < 100);
    }

    #[test]
    fn edge_route_uses_vertical_horizontal_diagonal_and_vertical_segments() {
        let start = egui::pos2(100.0, 100.0);
        let end = egui::pos2(180.0, 260.0);
        let points = clock_tree_edge_points(start, end, 1.0);

        assert_eq!(points.len(), 5);
        assert_eq!(points[0], start);
        assert_eq!(points[1].x, start.x);
        assert!(points[1].y > start.y && points[1].y < end.y);
        assert_eq!(points[2].y, points[1].y);
        assert!(points[2].x > start.x && points[2].x < end.x);
        assert_eq!(points[3].x, end.x);
        assert!(points[3].y > points[2].y && points[3].y < end.y);
        assert_eq!(points[4], end);
    }

    #[test]
    fn edge_route_stays_vertical_when_nodes_are_aligned() {
        let start = egui::pos2(100.0, 100.0);
        let end = egui::pos2(100.0, 260.0);

        assert_eq!(clock_tree_edge_points(start, end, 1.0), vec![start, end]);
    }

    #[test]
    fn delay_ticks_get_denser_as_the_visible_range_shrinks() {
        let overview = delay_tick_values(0.0, 0.60, 180.0);
        let zoomed = delay_tick_values(0.20, 0.30, 180.0);

        assert!(overview.len() >= 6);
        assert!(zoomed.len() >= 5);
        assert!(overview.windows(2).all(|pair| pair[1] > pair[0]));
        assert!(overview.windows(2).all(|pair| pair[1] - pair[0] >= 0.05));
        assert!(zoomed.windows(2).all(|pair| pair[1] - pair[0] <= 0.05));
    }

    #[test]
    fn delay_ticks_use_nice_steps() {
        assert_eq!(nice_tick_step(0.083), 0.1);
        assert_eq!(nice_tick_step(0.021), 0.025);
        assert_eq!(nice_tick_step(0.007), 0.01);
    }
}
