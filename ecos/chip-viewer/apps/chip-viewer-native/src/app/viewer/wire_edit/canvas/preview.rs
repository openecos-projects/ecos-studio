use super::geometry::orthogonal_push;
use super::*;

impl LoadedViewer {
    pub(in crate::app) fn wire_preview(
        &self,
        painter: &egui::Painter,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        if !self.edit_domain.is_wire() {
            return;
        }
        let t = &self.wire_tools;
        let hover = t.hover;
        let screen = |p: [i32; 2]| {
            world_to_screen_point(
                Point32 { x: p[0], y: p[1] },
                world,
                canvas,
                self.zoom,
                self.pan,
            )
        };
        for &pick in &t.secondary_selection {
            let outline = |[lx, ly, hx, hy]: [i32; 4]| {
                painter.rect_stroke(
                    world_to_screen_rect(
                        Rect32 { lx, ly, hx, hy },
                        world,
                        canvas,
                        self.zoom,
                        self.pan,
                    ),
                    0.,
                    egui::Stroke::new(1., egui::Color32::WHITE),
                    egui::StrokeKind::Outside,
                );
            };
            match self.wire_object(pick) {
                Some(WireObject::Wire(w)) => w.rects().for_each(outline),
                Some(WireObject::Via(v)) => outline(v.bbox()),
                None => {}
            }
        }
        let preview = if self.wire_can_mutate() {
            match (t.tool, hover) {
                (WireTool::Via, Some(p)) => self.via_at(p).map(WireObject::Via),
                (WireTool::Move, Some(p)) => t.drag.as_ref().map(|d| d.updated(p)),
                (WireTool::Draw, _) if !t.points.is_empty() => {
                    let mut points = t.points.clone();
                    if let Some(p) = hover {
                        orthogonal_push(&mut points, p, self.active_vertical());
                    }
                    self.wire_at(points).map(WireObject::Wire)
                }
                _ => None,
            }
        } else {
            None
        };
        let is_preview = preview.is_some();
        if let Some(object) = preview.or_else(|| self.wire_selected_object()) {
            match object {
                WireObject::Via(v) if is_preview => {
                    self.paint_wire_via_preview(&v, painter, world, canvas)
                }
                WireObject::Via(v) => {
                    let [lx, ly, hx, hy] = v.bbox();
                    let rect = world_to_screen_rect(
                        Rect32 { lx, ly, hx, hy },
                        world,
                        canvas,
                        self.zoom,
                        self.pan,
                    );
                    painter.rect_stroke(
                        rect,
                        0.,
                        egui::Stroke::new(1.5, egui::Color32::WHITE),
                        egui::StrokeKind::Outside,
                    );
                }
                WireObject::Wire(w) => {
                    for [lx, ly, hx, hy] in w.rects() {
                        let rect = world_to_screen_rect(
                            Rect32 { lx, ly, hx, hy },
                            world,
                            canvas,
                            self.zoom,
                            self.pan,
                        );
                        if is_preview {
                            painter.rect_filled(
                                rect,
                                0.,
                                egui::Color32::from_rgba_unmultiplied(34, 205, 240, 88),
                            );
                        }
                        painter.rect_stroke(
                            rect,
                            0.,
                            egui::Stroke::new(1., egui::Color32::WHITE),
                            egui::StrokeKind::Outside,
                        );
                    }
                    if t.tool == WireTool::Move {
                        for p in w.points.first().into_iter().chain(w.points.last()) {
                            painter.rect_filled(
                                egui::Rect::from_center_size(screen(*p), egui::vec2(6., 6.)),
                                0.,
                                egui::Color32::WHITE,
                            );
                        }
                    }
                    if t.tool == WireTool::Draw && is_preview {
                        let length: u64 = w
                            .points
                            .windows(2)
                            .map(|s| {
                                u64::from(s[0][0].abs_diff(s[1][0]))
                                    + u64::from(s[0][1].abs_diff(s[1][1]))
                            })
                            .sum();
                        let scale = f64::from(
                            self.db
                                .snapshot()
                                .manifest()
                                .dbu_per_micron
                                .unwrap_or(1)
                                .max(1),
                        );
                        if let Some(p) = w.points.last() {
                            painter.text(
                                screen(*p) + egui::vec2(10., -8.),
                                egui::Align2::LEFT_BOTTOM,
                                format!(
                                    "L {:.3} µm   W {:.3} µm",
                                    length as f64 / scale,
                                    f64::from(w.width) / scale
                                ),
                                egui::FontId::monospace(12.),
                                egui::Color32::WHITE,
                            );
                        }
                    }
                }
            }
        }
    }
}
