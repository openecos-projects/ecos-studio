//! Planar observations projected through the same 3D camera as physical bounds.
use super::{view3d::outline, ReplayApp};
use egui::{Color32, Pos2, Stroke};

impl ReplayApp {
    pub(super) fn overlays3d(
        &self,
        painter: &egui::Painter,
        project: &impl Fn(i64, i64, f32) -> Option<Pos2>,
    ) {
        let (Some(record), Some(scene)) = (&self.recording, &self.view3d.scene) else {
            return;
        };
        let meta = &scene.metadata;
        for (id, object) in &scene.boundaries {
            if matches!(object.kind.as_str(), "die" | "core" | "row" | "halo") {
                let fraction = self.reveal.fraction(id);
                if fraction <= 0.0 {
                    continue;
                }
                let color = match object.kind.as_str() {
                    "die" => Color32::from_rgb(131, 193, 234),
                    "core" => Color32::from_rgb(218, 175, 107),
                    _ => Color32::from_rgba_unmultiplied(100, 145, 155, 90),
                }
                .gamma_multiply(fraction);
                outline(
                    painter,
                    project,
                    self.reveal.bounds(id, object),
                    0.0,
                    color,
                    0.7,
                );
            }
        }
        for old in &self.reveal.ghosts {
            let opacity = self.reveal.ghost_opacity();
            if opacity > 0.0 {
                outline(
                    painter,
                    project,
                    old.bbox,
                    meta.band(old).1,
                    Color32::LIGHT_RED.gamma_multiply(opacity),
                    0.7,
                );
            }
        }
        for (start, end) in self.motion.trails(&record.scene) {
            if let (Some(a), Some(b)) = (
                project(start[0], start[1], 240.0),
                project(end[0], end[1], 240.0),
            ) {
                painter.line_segment([a, b], Stroke::new(1.0, Color32::from_rgb(237, 179, 198)));
            }
        }
        for id in &self.selected_objects {
            if let Some(object) = record.scene.objects.get(id) {
                let b = self.motion.bounds(id, self.reveal.bounds(id, object));
                if self.reveal.fraction(id) > 0.0 {
                    outline(
                        painter,
                        project,
                        b,
                        meta.band(object).1,
                        Color32::WHITE,
                        2.0,
                    );
                }
            }
        }
        if !self.complete {
            self.route_overlay.visit_3d(|object, color, filled| {
                let z = if object.kind == "route_region" {
                    0.0
                } else {
                    meta.band(object).1
                };
                if filled {
                    quad(painter, project, object.bbox, z, color);
                } else {
                    outline(painter, project, object.bbox, z, color, 1.0);
                }
            });
        }
        if self.complete && self.pending.is_none() {
            if self.view3d.auto_layers {
                if let Some(scan) = self.analysis.drc_scan().filter(|scan| !scan.restoring) {
                    if let Some(die) = record.scene.objects.get("die") {
                        quad(
                            painter,
                            project,
                            die.bbox,
                            scan.height,
                            Color32::from_rgba_unmultiplied(83, 206, 237, 16),
                        );
                        outline(
                            painter,
                            project,
                            die.bbox,
                            scan.height,
                            Color32::from_rgb(83, 206, 237),
                            1.2,
                        );
                    }
                    painter.text(
                        painter.clip_rect().left_top() + egui::vec2(10.0, 10.0),
                        egui::Align2::LEFT_TOP,
                        self.analysis.drc.caption(scan),
                        egui::FontId::proportional(13.0),
                        Color32::from_rgb(139, 221, 240),
                    );
                }
            }
            if let Some(data) = self.maps.active_data() {
                let mut mesh = egui::Mesh::default();
                for ((row, col), b) in data.cells() {
                    if let Some(value) = data.normalized_value(row, col) {
                        let [r, g, blue, _] = crate::map_data::ColormapMode::Turbo.sample(value);
                        append_quad(
                            &mut mesh,
                            project,
                            [b.lx.into(), b.ly.into(), b.hx.into(), b.hy.into()],
                            0.0,
                            Color32::from_rgba_unmultiplied(r, g, blue, 155),
                        );
                    }
                }
                if !mesh.is_empty() {
                    painter.add(mesh);
                }
            }
            if let Some(progress) = self.clock_progress() {
                self.clock_overlay.paint(
                    painter,
                    |x, y, layer| {
                        let z = layer
                            .and_then(|id| meta.stack.band(id))
                            .map_or(300.0, |band| band.z1 + 300.0);
                        project(x, y, z)
                    },
                    progress,
                );
            }
            self.analysis.paint_layers(painter, |x, y, layer| {
                let z = layer
                    .and_then(|id| meta.stack.band(id))
                    .map_or(240.0, |band| band.z1 + 300.0);
                project(x, y, if layer.is_some() { z } else { 0.0 })
            });
        }
    }
}
fn quad(
    painter: &egui::Painter,
    project: &impl Fn(i64, i64, f32) -> Option<Pos2>,
    b: [i64; 4],
    z: f32,
    color: Color32,
) {
    let mut mesh = egui::Mesh::default();
    append_quad(&mut mesh, project, b, z, color);
    if !mesh.is_empty() {
        painter.add(mesh);
    }
}
fn append_quad(
    mesh: &mut egui::Mesh,
    project: &impl Fn(i64, i64, f32) -> Option<Pos2>,
    b: [i64; 4],
    z: f32,
    color: Color32,
) {
    let [Some(a), Some(b), Some(c), Some(d)] =
        [(b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3])].map(|(x, y)| project(x, y, z))
    else {
        return;
    };
    let start = mesh.vertices.len() as u32;
    for point in [a, b, c, d] {
        mesh.colored_vertex(point, color);
    }
    mesh.add_triangle(start, start + 1, start + 2);
    mesh.add_triangle(start, start + 2, start + 3);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clipped_cells_leave_no_partial_vertices_in_a_shared_mesh() {
        let project = |x, y, _| (x >= 0).then(|| Pos2::new(x as f32, y as f32));
        let mut mesh = egui::Mesh::default();
        for bounds in [[0, 0, 1, 1], [-1, 0, 3, 1], [1, 0, 2, 1]] {
            append_quad(&mut mesh, &project, bounds, 0.0, Color32::WHITE);
        }
        assert_eq!(mesh.vertices.len(), 8);
        assert_eq!(mesh.indices, [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    }
}
