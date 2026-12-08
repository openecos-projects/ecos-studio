use super::*;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum RulerMode {
    #[default]
    Orthogonal,
    Euclidean,
}

#[derive(Default)]
pub(in crate::app) struct RulerTool {
    pub(super) enabled: bool,
    pub(super) mode: RulerMode,
    draft: Vec<Point32>,
    saved: Vec<Ruler>,
}

struct Ruler {
    mode: RulerMode,
    points: Vec<Point32>,
}

#[derive(Debug, Default, PartialEq)]
struct Distances {
    dx: i64,
    dy: i64,
    length: f64,
}

impl RulerMode {
    fn distances(self, points: &[Point32], preview: Option<Point32>) -> Distances {
        let mut total = Distances::default();
        let points = points.iter().copied().chain(preview);
        for (start, end) in points.clone().zip(points.skip(1)) {
            let dx = (i64::from(end.x) - i64::from(start.x)).abs();
            let dy = (i64::from(end.y) - i64::from(start.y)).abs();
            total.dx += dx;
            total.dy += dy;
            total.length += match self {
                Self::Orthogonal => (dx + dy) as f64,
                Self::Euclidean => (dx as f64).hypot(dy as f64),
            };
        }
        total
    }
}

impl Distances {
    fn label(&self, unit: CoordinateUnit, scale: Option<u32>) -> String {
        let unit = effective_coordinate_unit(unit, scale);
        let dx = format_distance_i64(self.dx, unit, scale);
        let dy = format_distance_i64(self.dy, unit, scale);
        let length = match unit {
            CoordinateUnit::Dbu => format_compact_number(self.length, ""),
            CoordinateUnit::Micron => format!("{:.3}", self.length / f64::from(scale.unwrap_or(1))),
        };
        format!("ΔX {dx}  ΔY {dy}  L {length} {}", unit.label())
    }
}

impl RulerTool {
    pub(super) fn toggle(&mut self) {
        self.finish();
        self.enabled = !self.enabled;
    }

    pub(super) fn cancel(&mut self) {
        self.draft.clear();
    }

    pub(super) fn anchor(&self) -> Option<Point32> {
        self.draft.last().copied()
    }

    fn preview(&self, pointer: Point32) -> Option<Point32> {
        self.anchor().map(|anchor| match self.mode {
            RulerMode::Orthogonal => orthogonal_ruler_point(anchor, pointer),
            RulerMode::Euclidean => pointer,
        })
    }

    pub(super) fn commit(&mut self, pointer: Point32) {
        let point = self.preview(pointer).unwrap_or(pointer);
        if self.anchor() != Some(point) {
            self.draft.push(point);
        }
    }

    pub(super) fn finish(&mut self) {
        let points = std::mem::take(&mut self.draft);
        if points.len() >= 2 {
            self.saved.push(Ruler {
                mode: self.mode,
                points,
            });
        }
    }

    pub(super) fn controls_visible(&self) -> bool {
        self.enabled || !self.saved.is_empty()
    }

    pub(super) fn controls(&mut self, ui: &mut egui::Ui) {
        if !self.controls_visible() {
            return;
        }
        ui.horizontal_wrapped(|ui| {
            let mut mode = self.mode;
            ui.selectable_value(&mut mode, RulerMode::Orthogonal, "Orthogonal");
            ui.selectable_value(&mut mode, RulerMode::Euclidean, "Euclidean");
            if mode != self.mode {
                self.finish();
                self.mode = mode;
            }
            if ui
                .add_enabled(
                    !self.saved.is_empty(),
                    egui::Button::new("Remove Last").small(),
                )
                .clicked()
            {
                self.saved.pop();
            }
            if ui.small_button("Clear Rulers").clicked() {
                self.cancel();
                self.saved.clear();
            }
        });
    }
}

impl LoadedViewer {
    pub(super) fn paint_measurements(
        &self,
        painter: &egui::Painter,
        world: Rect32,
        canvas: egui::Rect,
        pointer: Option<Point32>,
        snap: Option<Point32>,
    ) {
        let tool = &self.ruler_tool;
        let color = theme_fonts::palette([240, 197, 78], [139, 82, 0]);
        let stroke = egui::Stroke::new(1.5, color);
        let project = |point| world_to_screen_point(point, world, canvas, self.zoom, self.pan);
        let scale = self.db.snapshot().manifest().dbu_per_micron;
        let paint = |mode: RulerMode, points: &[Point32], preview: Option<Point32>| {
            for pair in points.windows(2) {
                painter.line_segment([project(pair[0]), project(pair[1])], stroke);
            }
            for &point in points {
                painter.circle_filled(project(point), 3.0, color);
            }
            let Some(last) = points.last().copied() else {
                return;
            };
            if let Some(end) = preview {
                paint_dashed_line(painter, project(last), project(end), stroke, 5.0, 3.0);
            }
            if points.len() >= 2 || preview.is_some() {
                painter.text(
                    project(preview.unwrap_or(last)) + egui::vec2(6.0, -6.0),
                    egui::Align2::LEFT_BOTTOM,
                    mode.distances(points, preview)
                        .label(self.coordinate_unit, scale),
                    egui::FontId::monospace(11.0),
                    color,
                );
            }
        };
        for ruler in &tool.saved {
            paint(ruler.mode, &ruler.points, None);
        }
        let preview = pointer.and_then(|point| tool.preview(point));
        paint(tool.mode, &tool.draft, preview);
        if let Some(point) = snap {
            painter.circle_stroke(project(point), 6.0, stroke);
        }
        if tool.enabled || !tool.saved.is_empty() {
            let text = if !tool.draft.is_empty() {
                tool.mode
                    .distances(&tool.draft, preview)
                    .label(self.coordinate_unit, scale)
            } else if let Some(last) = tool.saved.last() {
                last.mode
                    .distances(&last.points, None)
                    .label(self.coordinate_unit, scale)
            } else {
                "Click to add vertices · Right-click to finish · Esc to cancel".into()
            };
            painter.text(
                canvas.left_top() + egui::vec2(10.0, 46.0),
                egui::Align2::LEFT_TOP,
                text,
                egui::FontId::monospace(12.0),
                ecos_info_text(),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rulers_keep_independent_modes_and_measure_polyline_lengths() {
        let start = Point32 { x: 0, y: 0 };
        let corner = Point32 { x: 3, y: 0 };
        let end = Point32 { x: 3, y: 4 };
        let mut tool = RulerTool::default();
        for point in [start, corner, end] {
            tool.commit(point);
        }
        tool.finish();
        tool.mode = RulerMode::Euclidean;
        tool.commit(start);
        tool.commit(end);
        tool.commit(Point32 { x: 0, y: 8 });
        tool.finish();
        assert_eq!(tool.saved.len(), 2);
        let measurements: Vec<_> = tool
            .saved
            .iter()
            .map(|r| r.mode.distances(&r.points, None))
            .collect();
        assert_eq!(
            measurements,
            [
                Distances {
                    dx: 3,
                    dy: 4,
                    length: 7.0
                },
                Distances {
                    dx: 6,
                    dy: 8,
                    length: 10.0
                },
            ]
        );
        assert_eq!(
            measurements[0].label(CoordinateUnit::Micron, Some(1000)),
            "ΔX 0.003 µm  ΔY 0.004 µm  L 0.007 µm"
        );
        tool.commit(start);
        tool.cancel();
        assert!(tool.anchor().is_none());
        assert_eq!(tool.saved.len(), 2);
    }
}

#[test]
fn free_anchor_snaps_to_nearest_edge_and_saved_rulers_keep_controls_visible() {
    let rect = Rect32 {
        lx: 0,
        ly: 10,
        hx: 20,
        hy: 30,
    };
    let pointer = Point32 { x: 19, y: 25 };
    assert_eq!(
        nearest_ruler_edge_snap(None, pointer, &[rect], 2),
        Some(Point32 { x: 20, y: 25 })
    );
    let mut ruler = RulerTool::default();
    ruler.toggle();
    ruler.commit(pointer);
    ruler.commit(Point32 { x: 30, y: 25 });
    ruler.toggle();
    assert!(ruler.controls_visible());
}
