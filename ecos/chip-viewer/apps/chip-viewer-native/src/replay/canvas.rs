use super::{viewport2d::Viewport2d, ReplayApp};
use crate::replay::gpu_mesh::{paint, Slot};
use egui::{Color32, Rect, Sense, Stroke};

impl ReplayApp {
    pub(super) fn canvas(&mut self, ui: &mut egui::Ui, hud: Option<Rect>) {
        let (rect, response) = ui.allocate_exact_size(ui.available_size(), Sense::click_and_drag());
        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 0.0, Color32::from_rgb(12, 18, 24));
        let Some(scene) = self.displayed_scene().cloned() else {
            painter.text(
                rect.center(),
                egui::Align2::CENTER_CENTER,
                if self.error.is_empty() {
                    &self.catalog.steps[self.step].reason
                } else {
                    &self.error
                },
                egui::FontId::proportional(15.0),
                Color32::LIGHT_GRAY,
            );
            return;
        };
        let scene = &scene;
        let complete = self.displayed_complete();
        let drc_scan = self
            .analysis
            .drc_scan()
            .filter(|_| self.show_result_overlays());
        let Some(die) = scene.objects.get("die") else {
            painter.text(
                rect.center(),
                egui::Align2::CENTER_CENTER,
                "Waiting for the first captured layout",
                egui::FontId::proportional(15.0),
                Color32::LIGHT_GRAY,
            );
            return;
        };
        let old_zoom = self.zoom;
        if response.hovered() && !self.is_step_transition_pending() {
            self.zoom = (self.zoom
                * ui.input(|i| i.zoom_delta() * (i.smooth_scroll_delta.y * 0.002).exp()))
            .clamp(0.2, 256.0);
        }
        let (focus, held_pan, zoom) = self
            .retained_display()
            .map_or((self.focus, None, self.zoom), |frame| {
                (frame.focus, Some(frame.pan_2d), frame.zoom)
            });
        let [lx, ly, hx, hy] = focus.unwrap_or(die.bbox);
        let base_scale = ((rect.width() - 60.0).max(1.0) / hx.saturating_sub(lx).max(1) as f32)
            .min((rect.height() - 60.0).max(1.0) / hy.saturating_sub(ly).max(1) as f32);
        let scale = (base_scale * zoom).max(1e-6);
        if held_pan.is_none() && zoom != old_zoom {
            Viewport2d::anchor_zoom(
                &mut self.pan_2d,
                response.hover_pos().unwrap_or(rect.center()) - rect.center(),
                old_zoom,
                zoom,
                scale,
            );
        }
        if response.dragged() && held_pan.is_none() {
            Viewport2d::pan(&mut self.pan_2d, response.drag_delta(), scale);
        }
        let pan = held_pan.unwrap_or(self.pan_2d);
        self.camera_sync.viewport = Some(super::camera_sync::Viewport {
            bounds: [lx, ly, hx, hy],
            size: rect.size(),
            base_scale: scale / zoom,
            pan,
            zoom,
        });
        let transform = Viewport2d::new(rect, [lx, ly, hx, hy], pan, scale);
        let project = |x, y| transform.project(x, y);
        let viewport = transform.bounds();
        if response.clicked() && held_pan.is_none() {
            if let Some(pos) = response.interact_pointer_pos() {
                let [x, y] = transform.pick(pos);
                let hit = self
                    .scene_index
                    .visible([x, y, x, y])
                    .filter(|(id, object)| {
                        let b = self.motion.bounds(id, self.reveal.bounds(id, object));
                        self.reveal.fraction(id) > 0.0
                            && matches!(
                                object.kind.as_str(),
                                "instance" | "macro" | "wire" | "via" | "pin"
                            )
                            && x >= b[0]
                            && x <= b[2]
                            && y >= b[1]
                            && y <= b[3]
                    })
                    .min_by_key(|(_, o)| {
                        (o.bbox[2] as i128 - o.bbox[0] as i128)
                            * (o.bbox[3] as i128 - o.bbox[1] as i128)
                    });
                self.selected_objects.clear();
                if let Some((id, _)) = hit {
                    self.selected_objects.insert(id.to_owned());
                }
                ui.ctx().request_repaint();
            }
        }
        let spotlight = self
            .retained_display()
            .map_or_else(|| self.spotlight(), |f| f.spotlight);
        let key = (
            rect,
            [lx, ly, hx, hy],
            zoom.to_bits(),
            pan,
            scene.revision,
            if spotlight {
                super::report_stage::AMBER
            } else {
                super::batch::CHANGED_ACCENT
            },
        );
        if self.canvas_cache.key.as_ref() != Some(&key) {
            let (cat, clocks) = self
                .retained_display()
                .map(|f| (&f.macro_io, &f.clock_instances))
                .unwrap_or((&self.macro_io, &self.clock_instances));
            let cat = cat.clone();
            let clocks = clocks.clone();
            self.canvas_cache.prepare_with_style(
                key,
                scene,
                &self.scene_index,
                &self.motion,
                &self.reveal,
                viewport,
                focus.is_some(),
                &project,
                scale,
                &cat,
                clocks,
            );
            if self.gpu_format.is_some() {
                let cache = &mut self.canvas_cache;
                cache.static_truncated = false;
                for slot in [
                    &mut cache.base,
                    &mut cache.macro_io,
                    &mut cache.ghosts,
                    &mut cache.deleted,
                    &mut cache.highlights,
                ] {
                    cache.static_truncated |=
                        super::gpu_mesh::fit_static(slot, self.gpu_max_buffer_size);
                }
                self.canvas_cache.animation = crate::replay::gpu_animation::Animation::build(
                    &self.canvas_cache.dynamic,
                    &self.motion,
                    &self.reveal,
                    &project,
                    scale,
                    Rect::EVERYTHING,
                );
                let animation = &self.canvas_cache.animation;
                self.canvas_cache.gpu_animated = [&animation.geometry, &animation.highlights]
                    .into_iter()
                    .all(|mesh| {
                        super::gpu_mesh::animation_fits(
                            mesh,
                            self.gpu_max_buffer_size,
                            self.gpu_animation_limit,
                        )
                    });
                if !self.canvas_cache.gpu_animated {
                    self.canvas_cache.animation = Default::default();
                }
            }
        }
        paint(
            &painter,
            self.canvas_cache.ghosts.clone(),
            Slot::Ghosts,
            self.gpu_format,
            self.reveal.ghost_opacity(),
        );
        paint(
            &painter,
            self.canvas_cache.base.clone(),
            Slot::Base,
            self.gpu_format,
            if complete
                || self.routing_frame().is_some_and(|f| {
                    matches!(
                        f.phase.as_str(),
                        "detailed_route_final" | "committed_database"
                    )
                })
            {
                1.0
            } else if self
                .retained_display()
                .map_or_else(|| self.reroute_spotlight(), |frame| frame.reroute_spotlight)
            {
                super::route::REROUTE_CONTEXT_OPACITY
            } else {
                self.route_overlay.context_opacity() * if spotlight { 0.32 } else { 1.0 }
            },
        );
        let scanning = drc_scan.is_some_and(|scan| !scan.restoring);
        if scanning {
            painter.rect_filled(rect, 0.0, Color32::from_black_alpha(180));
        }
        let reroute = self
            .retained_display()
            .map_or_else(|| self.reroute_spotlight(), |f| f.reroute_spotlight);
        paint(
            &painter,
            self.canvas_cache.macro_io.clone(),
            Slot::MacroIo,
            self.gpu_format,
            if scanning {
                0.70
            } else if spotlight || reroute {
                0.80
            } else {
                1.
            },
        );
        let mut moving = egui::Mesh::default();
        let mut highlights = egui::Mesh::default();
        let progress = self
            .reveal
            .progress()
            .unwrap_or_else(|| self.motion.progress());
        if let Some(format) = self.gpu_format {
            crate::replay::gpu_mesh::paint_animated(
                &painter,
                &self.canvas_cache.animation.geometry,
                Slot::Dynamic,
                format,
                progress,
            );
        }
        for item in &self.canvas_cache.dynamic {
            if self.canvas_cache.gpu_animated
                && crate::replay::gpu_animation::supported(&item.object)
            {
                continue;
            }
            crate::replay::batch::paint_object(
                &mut moving,
                &mut highlights,
                &item.id,
                &item.object,
                item.cell_kind,
                item.accent,
                &self.motion,
                &self.reveal,
                &project,
                scale,
                rect,
            );
        }
        painter.add(egui::Shape::mesh(moving));
        if !complete {
            self.route_overlay.paint(&painter, &project);
        }
        if self.show_result_overlays() {
            self.maps.paint(&painter, project);
            if drc_scan.is_none() {
                self.analysis.paint(&painter, hud, project);
            }
        }
        paint(
            &painter,
            self.canvas_cache.deleted.clone(),
            Slot::Deleted,
            self.gpu_format,
            1.0,
        );
        // Draw highlights last so PDN geometry and heatmaps cannot obscure them.
        paint(
            &painter,
            self.canvas_cache.highlights.clone(),
            Slot::Highlights,
            self.gpu_format,
            1.0,
        );
        if let Some(format) = self.gpu_format {
            crate::replay::gpu_mesh::paint_animated(
                &painter,
                &self.canvas_cache.animation.highlights,
                Slot::DynamicHighlights,
                format,
                progress,
            );
        }
        painter.add(egui::Shape::mesh(highlights));
        if self.pin_arrivals_active() {
            for item in &self.canvas_cache.dynamic {
                if item.object.kind == "pin" {
                    super::verification_effects::paint_pin_arrival(
                        &painter,
                        item.object.bbox,
                        self.reveal.fraction(&item.id),
                        |x, y| Some(project(x, y)),
                    );
                }
            }
        }
        if self.retained.is_none() {
            self.paint_verification_sweep(&painter, die.bbox, |x, y| Some(project(x, y)));
        }
        if !complete {
            self.route_overlay
                .paint_violations(&painter, self.route_progress(), |_, x, y| {
                    Some(project(x, y))
                });
        }
        for (start, end, speed) in self.motion.trails(scene) {
            super::motion::paint_trail(
                &painter,
                project(start[0], start[1]),
                project(end[0], end[1]),
                speed,
            );
        }
        self.paint_clock_evolution(&painter, |x, y, _| Some(project(x, y)));
        if let Some(scan) = drc_scan {
            if !scan.restoring {
                self.analysis
                    .drc
                    .paint_2d(&painter, transform, &self.scene_index, scan);
            }
            self.analysis.paint(&painter, hud, project);
        }
        if let Some(text) = self.displayed_sampling().hud_text() {
            let offset = if self.canvas_cache.static_truncated {
                26.
            } else {
                8.
            };
            painter.text(
                rect.left_bottom() + egui::vec2(8., -offset),
                egui::Align2::LEFT_BOTTOM,
                text,
                egui::FontId::proportional(13.),
                Color32::YELLOW,
            );
        }
        if self.canvas_cache.static_truncated {
            painter.text(
                rect.left_bottom() + egui::vec2(8., -8.),
                egui::Align2::LEFT_BOTTOM,
                "Geometry sampled to fit GPU buffer limit",
                egui::FontId::proportional(13.),
                Color32::YELLOW,
            );
        }
        for id in &self.selected_objects {
            if let Some(obj) = scene.objects.get(id) {
                let [x1, y1, x2, y2] = self.motion.bounds(id, self.reveal.bounds(id, obj));
                painter.rect_stroke(
                    Rect::from_two_pos(project(x1, y1), project(x2, y2)).expand(2.0),
                    0.0,
                    Stroke::new(2.0, Color32::WHITE),
                    egui::StrokeKind::Outside,
                );
            }
        }
    }
}

#[cfg(test)]
mod benchmarks {
    use super::*;
    use crate::replay::data::Recording;
    use egui::Pos2;
    use std::{path::Path, time::Instant};

    #[test]
    #[ignore = "set ECOS_REPLAY_TEST_CATALOG to a real workspace catalog"]
    fn real_layout_animation_cpu_frame_time() {
        let path = std::env::var("ECOS_REPLAY_TEST_CATALOG").unwrap();
        let mut app = ReplayApp::open(Path::new(&path)).unwrap();
        // Let the independent planner finish before measuring canvas work.
        let _ = app.preparation.take().unwrap().recv().unwrap();
        let step = app
            .catalog
            .steps
            .iter()
            .find(|s| crate::replay::step_kind(&s.name) == "placement")
            .unwrap();
        let mut record =
            Recording::open(&app.catalog.workspace, step.manifest.as_ref().unwrap()).unwrap();
        let target = record
            .manifest
            .frames
            .windows(2)
            .position(|frames| crate::replay::motion::compatible_frames(&frames[0], &frames[1]))
            .unwrap()
            + 1;
        record.seek_frame(target - 1).unwrap();
        let before = record.scene.clone();
        record.seek_frame(target).unwrap();
        app.motion
            .begin(&before, &record.scene, &record.manifest.frames);
        app.scene_index = crate::replay::index::SceneIndex::build(&record.scene, &app.motion);
        app.recording = Some(record);
        let ctx = egui::Context::default();
        let mut times = Vec::new();
        for frame in 0..120 {
            app.motion.set_progress((frame % 60) as f64 / 59.0);
            let start = Instant::now();
            let output = ctx.run(
                egui::RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, egui::vec2(1000.0, 800.0))),
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default().show(ctx, |ui| app.canvas(ui, None));
                },
            );
            let _ = ctx.tessellate(output.shapes, output.pixels_per_point);
            if frame > 0 {
                times.push(start.elapsed().as_secs_f64() * 1000.0);
            }
        }
        times.sort_by(f64::total_cmp);
        println!(
            "Replay CPU canvas+tessellation P95: {:.1}ms (1000x800, no GPU submission)",
            times[112]
        );
    }
}
