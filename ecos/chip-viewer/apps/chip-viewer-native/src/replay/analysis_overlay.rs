//! Paint the selected analysis in the flat or layer-aware projection.
use super::ReplayAnalysis;
use crate::replay::{drc_review::MarkerViewport, timing};
use egui::{Color32, Pos2, Rect, Stroke};

impl ReplayAnalysis {
    pub fn paint(
        &self,
        painter: &egui::Painter,
        hud: Option<Rect>,
        viewport: [i64; 4],
        project: impl Fn(i64, i64) -> Pos2,
    ) {
        self.paint_projected(painter, hud, MarkerViewport::Layout(viewport), |x, y, _| {
            Some(project(x, y))
        });
    }

    pub fn paint_layers(
        &self,
        painter: &egui::Painter,
        hud: Option<Rect>,
        mut viewport_on_layer: impl FnMut(Option<u16>) -> Option<[i64; 4]>,
        project_layer: impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
    ) {
        self.paint_projected(
            painter,
            hud,
            MarkerViewport::Planes(&mut viewport_on_layer),
            project_layer,
        );
    }

    fn paint_projected(
        &self,
        painter: &egui::Painter,
        hud: Option<Rect>,
        mut viewport: MarkerViewport<'_>,
        project_layer: impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
    ) {
        let project = |x, y| project_layer(x, y, None);
        let Some(index) = self.selected else {
            return;
        };
        let view = &self.data.views[index];
        if view.kind == "drc" {
            self.drc.paint_items(
                painter,
                &project_layer,
                index,
                self.progress,
                self.item,
                viewport,
            );
            return;
        }
        if view.kind == "ir" {
            if self.ir.available(index) {
                painter.rect_filled(painter.clip_rect(), 0.0, Color32::from_black_alpha(110));
                let bounds = match viewport {
                    MarkerViewport::Layout(bounds) => Some(bounds),
                    MarkerViewport::Planes(bounds_for_layer) => bounds_for_layer(None),
                };
                self.ir
                    .paint(painter, bounds, project, index, self.progress);
            }
            return;
        }
        let Some(geometry) = self.geometry.get(index) else {
            return;
        };
        if view.kind == "rcx" {
            self.rcx.paint(
                painter,
                project_layer,
                index,
                |layer| match &mut viewport {
                    MarkerViewport::Layout(bounds) => Some(*bounds),
                    MarkerViewport::Planes(bounds_for_layer) => bounds_for_layer(layer),
                },
                (&view.items, self.active_cap_range()),
                self.progress,
                self.item,
            );
            return;
        }
        if matches!(view.kind.as_str(), "timing" | "power") {
            painter.rect_filled(painter.clip_rect(), 0.0, Color32::from_black_alpha(135));
        }
        if view.kind == "timing" {
            let mut occupied = timing::Labels::default();
            occupied.hud = hud;
            let path = |i: usize| geometry.get(i).and_then(|g| g.timing.as_ref());
            if let Some(i) = self.item {
                if let Some(path) = path(i) {
                    path.paint(
                        painter,
                        &project_layer,
                        &view.items[i],
                        self.progress,
                        &mut occupied,
                        timing::PathStyle {
                            emphasized: true,
                            details: true,
                        },
                    );
                }
                return;
            }
            let critical = timing::critical_paths(&view.items);
            let mut clocks = std::collections::BTreeSet::new();
            for &i in &critical {
                if let Some(path) = path(i) {
                    path.paint_clock(painter, &project_layer, self.progress, &mut clocks);
                }
            }
            let visible = self.report_index.get(index).map(|index| {
                index.visible(|layer| match &mut viewport {
                    MarkerViewport::Layout(bounds) => Some(*bounds),
                    MarkerViewport::Planes(bounds_for_layer) => bounds_for_layer(layer),
                })
            });
            let in_view = |i| {
                visible
                    .as_ref()
                    .is_none_or(|items| items.binary_search(&i).is_ok())
            };
            let wave = timing::wave_order(&view.items, &critical);
            let clip = wave.iter().copied().enumerate();
            // Paint the critical strokes above the rest of the corner.
            for (rank, i) in clip
                .clone()
                .skip(critical.len())
                .chain(clip.take(critical.len()))
            {
                if let Some(path) = path(i).filter(|_| in_view(i)) {
                    path.paint(
                        painter,
                        &project_layer,
                        &view.items[i],
                        timing::wave_progress(self.progress, rank, wave.len()),
                        &mut occupied,
                        timing::PathStyle {
                            emphasized: rank < critical.len(),
                            details: false,
                        },
                    );
                }
            }
            for i in timing::slack_paths(&view.items, &critical) {
                if let Some(path) = path(i).filter(|_| in_view(i)) {
                    path.paint_slack(painter, &project_layer, &view.items[i], &mut occupied);
                }
            }
            return;
        }
        let maximum = self
            .value_ranges
            .get(index)
            .copied()
            .flatten()
            .map_or(f64::EPSILON, |(_, maximum)| maximum.max(f64::EPSILON));
        let mut power_mesh = egui::Mesh::default();
        let draw_items = self.item.map_or_else(
            || {
                self.report_index.get(index).map_or_else(
                    || (0..geometry.len()).collect(),
                    |index| match viewport {
                        MarkerViewport::Layout(bounds) => index.visible(|_| Some(bounds)),
                        MarkerViewport::Planes(bounds_for_layer) => index.visible(bounds_for_layer),
                    },
                )
            },
            |selected| vec![selected],
        );
        for i in draw_items {
            let Some(geometry) = geometry.get(i) else {
                continue;
            };
            let fade = if view.kind == "power" && self.item.is_none() {
                power_fade(self.progress, i, self.geometry[index].len())
            } else {
                if i as f32 >= self.geometry[index].len() as f32 * self.progress
                    && self.item.is_none()
                {
                    continue;
                }
                1.0
            };
            if fade <= 0.0 {
                continue;
            }
            let project = |x, y| project_layer(x, y, geometry.layer);
            let color = if view.items[i].value.is_none()
                && matches!(view.kind.as_str(), "power" | "ir" | "em" | "rcx")
            {
                Color32::GRAY
            } else if view.kind == "power" {
                let value = (view.items[i].value.unwrap_or(0.0) / maximum).clamp(0.0, 1.0) as f32;
                let [r, g, b, _] = crate::map_data::ColormapMode::Turbo.sample(value);
                Color32::from_rgba_unmultiplied(r, g, b, 210)
            } else if matches!(view.kind.as_str(), "ir" | "em" | "rcx") {
                let value = (view.items[i].value.unwrap_or(0.0) / maximum).clamp(0.0, 1.0) as f32;
                Color32::from_rgba_unmultiplied(
                    (80.0 + value * 175.0) as u8,
                    (190.0 - value * 140.0) as u8,
                    90,
                    180,
                )
            } else {
                Color32::from_rgba_unmultiplied(255, 102, 129, 180)
            }
            .gamma_multiply(fade);
            for b in &geometry.boxes {
                // Preserve the layout plane in either projection. Two projected
                // corners only describe a screen-aligned bounding rectangle.
                let [Some(p0), Some(p1), Some(p2), Some(p3)] = [
                    project(b[0], b[1]),
                    project(b[2], b[1]),
                    project(b[2], b[3]),
                    project(b[0], b[3]),
                ] else {
                    continue;
                };
                let points = vec![p0, p1, p2, p3];
                if !Rect::from_points(&points)
                    .expand(1.0)
                    .intersects(painter.clip_rect())
                {
                    continue;
                }
                if view.kind == "power" {
                    let start = power_mesh.vertices.len() as u32;
                    for point in points {
                        power_mesh.vertices.push(egui::epaint::Vertex {
                            pos: point,
                            uv: egui::epaint::WHITE_UV,
                            color,
                        });
                    }
                    power_mesh.indices.extend_from_slice(&[
                        start,
                        start + 1,
                        start + 2,
                        start,
                        start + 2,
                        start + 3,
                    ]);
                    continue;
                }
                painter.add(egui::Shape::convex_polygon(
                    points,
                    color.gamma_multiply(0.35),
                    Stroke::new(1.5, color),
                ));
            }
            for pair in geometry.points.windows(2) {
                if let (Some(a), Some(b)) = (pair[0], pair[1]) {
                    if let (Some(a), Some(b)) = (project(a[0], a[1]), project(b[0], b[1])) {
                        painter.line_segment([a, b], Stroke::new(2.0, color));
                    }
                }
            }
            for [a, b] in &geometry.segments {
                if let (Some(a), Some(b)) = (project(a[0], a[1]), project(b[0], b[1])) {
                    painter.line_segment([a, b], Stroke::new(1.5, color));
                }
            }
            for point in &geometry.positions {
                if let Some(pos) = project(point[0], point[1]) {
                    painter.circle_filled(pos, 2.0, color);
                }
            }
        }
        if !power_mesh.is_empty() {
            painter.add(power_mesh);
        }
        let peak = self
            .power_peaks
            .get(index)
            .copied()
            .flatten()
            .filter(|peak| {
                self.item.is_none() && power_fade(self.progress, peak.index, geometry.len()) > 0.5
            });
        if let Some(peak) = peak {
            let [lx, ly, hx, hy] = peak.bbox;
            if let Some(center) = project(lx.midpoint(hx), ly.midpoint(hy))
                .filter(|point| painter.clip_rect().contains(*point))
            {
                crate::ir_drop::paint_peak(
                    painter,
                    center,
                    format!("Peak {:.2e} W", peak.value),
                    hud,
                );
            }
        }
    }
}

pub(super) fn power_fade(progress: f32, index: usize, count: usize) -> f32 {
    let t = ((progress * 1.2 - index as f32 / count.max(1) as f32) / 0.2).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
