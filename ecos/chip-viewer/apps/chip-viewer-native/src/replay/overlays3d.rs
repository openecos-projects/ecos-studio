//! Planar observations projected through the same 3D camera as physical bounds.
use super::{view3d::outline, ReplayApp};
use egui::{Color32, Pos2};

const MAP_BASE_HEIGHT: f32 = 225.0;
const MAP_HEIGHT_RANGE: f32 = 165.0;

impl ReplayApp {
    pub(super) fn overlays3d(
        &self,
        painter: &egui::Painter,
        canvas: egui::Rect,
        camera: crate::camera3d::OrbitCamera,
        hud: Option<egui::Rect>,
        project: &impl Fn(i64, i64, f32) -> Option<Pos2>,
        viewport_on_plane: &mut impl FnMut(f32) -> Option<[i64; 4]>,
        hotspot_viewport_on_plane: &mut impl FnMut(f32) -> Option<[i64; 4]>,
    ) {
        let (Some(record), Some(scene)) = (self.displayed_recording(), &self.view3d.scene) else {
            return;
        };
        let meta = &scene.metadata;
        if self.pin_arrivals_active() {
            for (id, object) in &scene.pins {
                super::verification_effects::paint_pin_arrival(
                    painter,
                    object.bbox,
                    self.reveal.fraction(id),
                    |x, y| project(x, y, meta.band(object).1),
                );
            }
        }
        for (id, object) in &scene.boundaries {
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
        for (start, end, speed) in self.motion.trails(&record.scene) {
            if let (Some(a), Some(b)) = (
                project(start[0], start[1], 240.0),
                project(end[0], end[1], 240.0),
            ) {
                super::motion::paint_trail(painter, a, b, speed);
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
        if !self.displayed_complete() {
            self.route_overlay.visit_3d(
                viewport_on_plane(0.0),
                |layer| viewport_on_plane(meta.layer_band(layer).1),
                |object, color, filled| {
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
                },
            );
            self.route_overlay.paint_violations_3d(
                painter,
                self.route_progress(),
                |layer| hotspot_viewport_on_plane(meta.layer_band(layer).1),
                |object, x, y| project(x, y, meta.band(object).1),
            );
        }
        if self.show_result_overlays() {
            if let Some(scan) = self.drc_scan_3d().filter(|scan| !scan.restoring) {
                if let Some(die) = record.scene.objects.get("die") {
                    quad(
                        painter,
                        project,
                        die.bbox,
                        scan.height,
                        Color32::from_rgba_unmultiplied(83, 206, 237, 8),
                    );
                    outline(
                        painter,
                        project,
                        die.bbox,
                        scan.height,
                        Color32::from_rgba_unmultiplied(95, 240, 255, 45),
                        5.0,
                    );
                    outline(
                        painter,
                        project,
                        die.bbox,
                        scan.height,
                        Color32::from_rgb(95, 240, 255),
                        1.8,
                    );
                }
                if self.effective_view_mode() != super::layout::ViewMode::ThreeD {
                    caption3d(
                        painter,
                        canvas,
                        CaptionCorner::Left,
                        self.analysis.drc.caption(scan),
                        13.0,
                        Color32::from_rgb(139, 221, 240),
                    );
                }
            }
            if let Some(scan) = self.drc_scan_3d() {
                self.analysis.drc.paint_layer_strip(painter, canvas, scan);
            }
            let mut mesh = egui::Mesh::default();
            let map_viewport =
                viewport_on_plane(225.0)
                    .zip(viewport_on_plane(390.0))
                    .map(|(low, high)| {
                        [
                            low[0].min(high[0]),
                            low[1].min(high[1]),
                            low[2].max(high[2]),
                            low[3].max(high[3]),
                        ]
                    });
            for (b, value) in self.maps.morphed_cells_in(map_viewport) {
                let [r, g, blue, _] = crate::map_data::ColormapMode::Turbo.sample(value);
                append_quad(
                    &mut mesh,
                    project,
                    [b.lx.into(), b.ly.into(), b.hx.into(), b.hy.into()],
                    MAP_BASE_HEIGHT + value * MAP_HEIGHT_RANGE,
                    Color32::from_rgba_unmultiplied(r, g, blue, 195),
                );
            }
            if let Some((_, mesh)) = cached.as_ref().filter(|(_, m)| !m.is_empty()) {
                painter.add(egui::Shape::Mesh(mesh.clone()));
            }
            self.paint_clock_evolution(painter, |x, y, layer| {
                let z = layer
                    .and_then(|id| meta.stack.band(id))
                    .map_or(300.0, |band| band.z1 + 300.0);
                project(x, y, z)
            });
            self.analysis.paint_layers(
                painter,
                hud,
                |layer| match layer {
                    None => viewport_on_plane(0.0),
                    Some(layer) => meta
                        .stack
                        .band(layer)
                        .and_then(|band| viewport_on_plane(band.z1 + 300.0)),
                },
                |x, y, layer| {
                    let z = layer
                        .and_then(|id| meta.stack.band(id))
                        .map_or(240.0, |band| band.z1 + 300.0);
                    project(x, y, if layer.is_some() { z } else { 0.0 })
                },
            );
            if let Some(die) = record.scene.objects.get("die") {
                self.paint_verification_sweep(painter, die.bbox, |x, y| {
                    project(x, y, meta.height())
                });
            }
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

pub(super) const SIMPLIFIED_BANNER: &str = "Simplified background · zoom 2D to inspect";

pub(super) enum CaptionCorner {
    Left,
    Right,
}

pub(super) fn caption3d(
    painter: &egui::Painter,
    canvas: egui::Rect,
    corner: CaptionCorner,
    text: impl Into<String>,
    font_size: f32,
    color: Color32,
) -> egui::Rect {
    let (align, anchor, share) = match corner {
        CaptionCorner::Left => (
            egui::Align2::LEFT_TOP,
            canvas.left_top() + egui::vec2(10.0, 10.0),
            0.44,
        ),
        CaptionCorner::Right => (
            egui::Align2::RIGHT_TOP,
            canvas.right_top() + egui::vec2(-10.0, 10.0),
            0.56,
        ),
    };
    let padding = egui::vec2(5.0, 3.0);
    let max_width = canvas.width() * share - 2.0 * padding.x - 12.0;
    if max_width <= 0.0 {
        return egui::Rect::NOTHING;
    }
    let mut job = egui::text::LayoutJob::simple(
        text.into(),
        egui::FontId::proportional(font_size),
        color,
        max_width,
    );
    job.wrap.max_rows = 1;
    job.wrap.break_anywhere = true;
    let galley = painter.layout_job(job);
    let size = egui::vec2(galley.size().x.min(max_width), galley.size().y);
    let pill = align.anchor_size(anchor, size + 2.0 * padding);
    painter.rect_filled(pill, 5.0, Color32::from_black_alpha(150));
    painter
        .with_clip_rect(pill)
        .galley(pill.min + padding, galley, color);
    pill
}

#[cfg(test)]
mod caption_tests {
    use super::*;

    #[test]
    fn drc_caption_and_simplified_banner_have_disjoint_pills() {
        for [width, height] in [[1440.0, 900.0], [1280.0, 860.0]] {
            let _ = egui::Context::default().run(Default::default(), |ctx| {
                // Check both a full-width pane and a narrow synchronized pane.
                for pane_width in [width, width / 3.0, 120.0] {
                    let canvas =
                        egui::Rect::from_min_size(Pos2::ZERO, egui::vec2(pane_width, height));
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    let drc = caption3d(
                        &painter,
                        canvas,
                        CaptionCorner::Left,
                        "DRC layer review · METAL10 · 10/10",
                        13.0,
                        Color32::WHITE,
                    );
                    let banner = caption3d(
                        &painter,
                        canvas,
                        CaptionCorner::Right,
                        SIMPLIFIED_BANNER,
                        12.0,
                        Color32::LIGHT_YELLOW,
                    );
                    assert!(!drc.intersects(banner), "{drc:?} overlaps {banner:?}");
                    assert_eq!(drc.left_top(), canvas.left_top() + egui::vec2(10.0, 10.0));
                    assert_eq!(
                        banner.right_top(),
                        canvas.right_top() + egui::vec2(-10.0, 10.0)
                    );
                }
            });
        }
    }
}
