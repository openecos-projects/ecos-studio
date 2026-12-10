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
                (WireTool::Draw, _) if !t.points.is_empty() || t.placement_drag.is_some() => {
                    let mut points = t.points.clone();
                    if points.is_empty() {
                        points.extend(t.placement_drag.map(|(_, p)| p));
                    }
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
                    self.paint_wire_via_preview(&v, painter, world, canvas);
                    let [lx, ly, hx, hy] = v.bbox();
                    let rect = egui::Rect::from_two_pos(screen([lx, ly]), screen([hx, hy]));
                    if t.tool == WireTool::Via && rect.width().min(rect.height()) < 8.0 {
                        painter.rect_stroke(
                            egui::Rect::from_center_size(screen(v.at), egui::Vec2::splat(8.0)),
                            0.,
                            egui::Stroke::new(1.5, ecos_accent()),
                            egui::StrokeKind::Inside,
                        );
                    }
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
                        if w.points.len() >= 2 {
                            painter.add(egui::Shape::line(
                                w.points.iter().copied().map(screen).collect(),
                                egui::Stroke::new(2., ecos_accent()),
                            ));
                        }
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
                            let galley = painter.layout_no_wrap(
                                format!(
                                    "L {:.3} µm  W {:.3} µm  (Enter / Right-click to finish)",
                                    length as f64 / scale,
                                    f64::from(w.width) / scale
                                ),
                                egui::FontId::monospace(12.),
                                egui::Color32::WHITE,
                            );
                            let padding = egui::vec2(5., 3.);
                            let size = galley.size() + padding * 2.;
                            let corner = screen(*p) + egui::vec2(10., -8. - size.y);
                            let corner = corner.min(canvas.max - size).max(canvas.min);
                            painter.rect_filled(
                                egui::Rect::from_min_size(corner, size),
                                4.,
                                egui::Color32::from_rgba_unmultiplied(20, 20, 24, 210),
                            );
                            painter.galley(corner + padding, galley, egui::Color32::WHITE);
                        }
                    }
                }
            }
        }
        if self.wire_can_mutate() && matches!(t.tool, WireTool::Draw | WireTool::Via) {
            if t.tool == WireTool::Draw {
                for &p in &t.points {
                    painter.circle(
                        screen(p),
                        4.,
                        ecos_accent(),
                        egui::Stroke::new(1.5, egui::Color32::WHITE),
                    );
                }
            }
            if let Some(p) = hover {
                let center = screen(p);
                let color = if t.net.is_empty() {
                    ecos_warning()
                } else {
                    ecos_accent()
                };
                let stroke = egui::Stroke::new(1., color);
                for delta in [egui::vec2(7., 0.), egui::vec2(0., 7.)] {
                    painter.line_segment([center - delta, center + delta], stroke);
                }
                painter.circle_stroke(center, 3., stroke);
            }
        }
    }
}
