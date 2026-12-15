//! A second projection of the Replay sample, sharing its clock and loader.
use crate::{
    canvas_gpu3d::{CanvasGpu3dCallback, CanvasUniform3d, ShadingStyle},
    nav3d::CameraController3d,
    replay::camera_plan::{blend, Preset},
    replay::scene3d::Scene3d,
};
use chip_view_backend::replay_lod::{ReplayPickStyle, ReplayPickView};
use egui::{Color32, Pos2, Sense, Stroke};

const AUTO_SPIN_DEGREES_PER_SECOND: f32 = 2.5;
const DEFAULT_Z_SCALE: f32 = 1.0;

pub struct View3d {
    pub enabled: bool,
    pub budget: usize,
    pub scene: Option<Scene3d>,
    pub error: String,
    pub needs_prepare: bool,
    pub automatic: bool,
    pub auto_spin: bool,
    pub(super) yaw_drift: f32,
    pub(super) stage_pose: Option<Preset>,
    pub(super) z_scale_manual: bool,
    pub fit_requested: bool,
    pub(super) camera_fitted: bool,
    pub camera: CameraController3d,
    pub state: Option<egui_wgpu::RenderState>,
    pub z_cut: f32,
    pub z_scale: f32,
    pub hidden_layers: std::collections::BTreeSet<u16>,
    pub io_macro_always_all_layers: bool,
    pub auto_layers: bool,
    pub filtered: Option<std::sync::Arc<Vec<crate::canvas_gpu3d::GpuShapeInstance3d>>>,
    pub epoch: u64,
    base_generation: u64,
}
impl Default for View3d {
    fn default() -> Self {
        Self {
            enabled: false,
            budget: 250_000,
            scene: None,
            error: String::new(),
            needs_prepare: false,
            automatic: true,
            auto_spin: false,
            yaw_drift: 0.0,
            stage_pose: None,
            z_scale_manual: false,
            fit_requested: false,
            camera_fitted: false,
            camera: Default::default(),
            state: None,
            z_cut: 1.0,
            z_scale: DEFAULT_Z_SCALE,
            hidden_layers: Default::default(),
            io_macro_always_all_layers: true,
            auto_layers: true,
            filtered: None,
            epoch: 0,
            base_generation: 0,
        }
    }
}
impl View3d {
    pub(super) fn set_full_layers(&mut self, enabled: bool) {
        if self.io_macro_always_all_layers != enabled {
            self.io_macro_always_all_layers = enabled;
            self.filtered = None;
            self.epoch = self.epoch.wrapping_add(1);
        }
    }
    fn exempt(&self, flags: u32) -> bool {
        self.io_macro_always_all_layers && flags & crate::canvas_gpu3d::FLAG_REPLAY_FULL_LAYERS != 0
    }
    pub fn configure(&mut self, cc: &eframe::CreationContext<'_>) {
        self.state = cc.wgpu_render_state.clone();
        if let Some(state) = &self.state {
            self.budget = ((state.device.limits().max_storage_buffer_binding_size as usize)
                / std::mem::size_of::<crate::canvas_gpu3d::GpuShapeInstance3d>())
            .min(600_000);
        }
    }
    pub fn accept(&mut self, value: Option<Result<Scene3d, String>>) {
        self.needs_prepare = false;
        self.base_generation = self.epoch.wrapping_add(1);
        self.epoch = self.epoch.wrapping_add(1);
        self.filtered = None;
        self.scene = None;
        self.error.clear();
        if !self.enabled {
            return;
        }
        match value {
            Some(Ok(scene)) => self.scene = Some(scene),
            Some(Err(error)) => self.error = error,
            None => {}
        }
    }
}
impl crate::replay::ReplayApp {
    pub(super) fn set_three_d(&mut self, enabled: bool) {
        if enabled && !self.three_d_supported() {
            self.view3d.error = "3D needs a GPU with storage-buffer support".into();
            return;
        }
        let exact_frame = (self.camera_exact && !self.completion_node_selected)
            .then(|| {
                self.pending
                    .map(|pending| pending.frame)
                    .or_else(|| self.recording.as_ref().and_then(|r| r.scene.revision))
            })
            .flatten();
        self.view3d.enabled = enabled;
        self.view3d.scene = None;
        self.view3d.filtered = None;
        self.view3d.error.clear();
        if !enabled {
            if let Some(state) = &self.view3d.state {
                crate::canvas_gpu3d::release_replay_resources(
                    &mut state.renderer.write().callback_resources,
                );
            }
        }
        self.view3d.needs_prepare = true;
        self.invalidate_prefetch();
        self.pending = None;
        self.active_clip = None;
        if let Some(frame) = exact_frame {
            self.select_node_frame(self.step, self.position, Some((0.0, Some(frame))));
        } else {
            self.select(self.step, self.position, self.completion_node_selected);
        }
    }
    pub(super) fn camera_preset(&self) -> Preset {
        let name = &self.catalog.steps[self.step].name;
        let Some(record) = &self.recording else {
            return Preset::for_phase(name, "", false);
        };
        let revision = record.scene.revision.unwrap_or(0);
        let frames = &record.manifest.frames;
        let map = self.complete && self.maps.selected.is_some();
        let current = Preset::for_phase(name, &frames[revision].phase, map);
        if self.camera_exact {
            return current;
        }
        let local = self.position - self.starts[self.step];
        if map {
            return blend(
                Preset::for_phase(name, &frames[revision].phase, false),
                current,
                ((local
                    - self.plans[self.step].process_seconds
                    - self.plans[self.step].result_hold())
                    / 0.4) as f32,
            );
        }
        let mut previous = Preset::for_phase(name, &frames[0].phase, false);
        let mut from = previous;
        let mut start = 0.0;
        let mut duration = 0.0;
        for clip in &self.plans[self.step].clips {
            if clip.frame > revision {
                break;
            }
            let next = Preset::for_phase(name, &frames[clip.frame].phase, false);
            if next != previous {
                from = previous;
                previous = next;
                start = clip.start;
                duration = ((clip.end - clip.start) * 0.25).min(0.5);
            }
        }
        if duration > 0.0 {
            blend(from, current, ((local - start) / duration) as f32)
        } else {
            current
        }
    }
    pub(super) fn canvas3d(&mut self, ui: &mut egui::Ui) {
        let retained = self.retained_display();
        let mut preset = retained.map_or_else(|| self.camera_preset(), |frame| frame.camera);
        let retained_scale = retained.map(|frame| frame.z_scale);
        let layer_transition = if self.view3d.auto_layers {
            retained.map_or_else(|| self.layer_transition(), |frame| frame.layers)
        } else {
            Default::default()
        };
        let spotlight = retained.map_or_else(|| self.spotlight(), |frame| frame.spotlight);
        let reroute_spotlight = self.view3d.auto_layers
            && retained.map_or_else(|| self.reroute_spotlight(), |frame| frame.reroute_spotlight);
        let dt = ui.input(|input| input.stable_dt).clamp(0.0, 0.1);
        let recording_video = self.export.recording();
        let ease = if recording_video {
            1.0
        } else {
            1.0 - (-9.0 * dt).exp()
        };
        if !self.view3d.z_scale_manual {
            let goal = retained_scale.unwrap_or_else(|| {
                super::camera_plan::stage_scale(
                    &self.catalog.steps[self.step].name,
                    self.recording
                        .as_ref()
                        .and_then(|r| {
                            r.scene
                                .revision
                                .map(|i| r.manifest.frames[i].phase.as_str())
                        })
                        .unwrap_or(""),
                )
            });
            let delta = goal - self.view3d.z_scale;
            self.view3d.z_scale += if delta.abs() > 0.002 {
                delta * ease
            } else {
                delta
            };
            if delta != 0.0 {
                ui.ctx().request_repaint();
            }
        }
        let locate = self.viewport3d_controls(ui);
        let (rect, response) = ui.allocate_exact_size(
            ui.available_size().max(egui::vec2(1.0, 1.0)),
            Sense::click_and_drag(),
        );
        let painter = ui.painter_at(rect);
        painter.rect_filled(rect, 0.0, Color32::from_rgb(12, 18, 24));
        let Some(display) = self.displayed_scene() else {
            return;
        };
        let Some(die) = display.objects.get("die").map(|die| die.bbox) else {
            painter.text(
                rect.center(),
                egui::Align2::CENTER_CENTER,
                "No physical layout in this stage",
                egui::FontId::proportional(14.0),
                Color32::GRAY,
            );
            return;
        };
        let Some(scene) = &self.view3d.scene else {
            painter.text(
                rect.center(),
                egui::Align2::CENTER_CENTER,
                if !self.view3d.error.is_empty() {
                    &self.view3d.error
                } else {
                    "Preparing synchronized 3D…"
                },
                egui::FontId::proportional(13.0),
                Color32::LIGHT_GRAY,
            );
            return;
        };
        let unit = scene
            .metadata
            .units
            .map_or("DBU".to_owned(), |u| format!("{u} DBU/µm"));
        painter.text(
            rect.left_bottom() - egui::vec2(-6.0, 6.0),
            egui::Align2::LEFT_BOTTOM,
            unit,
            egui::FontId::proportional(10.0),
            Color32::GRAY,
        );
        let aspect = (rect.width() / rect.height().max(1.0)).max(0.1);
        let sync = self.sync_2d_3d_camera
            && self.effective_view_mode() == super::layout::ViewMode::Split
            && self.retained_display().is_none();
        let mapping = super::camera_sync::Mapping {
            aspect,
            origin: scene.metadata.origin,
            divisor: scene.metadata.divisor,
        };
        if sync {
            self.view3d.automatic = false;
            self.view3d.auto_spin = false;
        }
        let fit = if self.view3d.automatic {
            let pose = if self.camera_exact {
                preset
            } else {
                self.view3d
                    .stage_pose
                    .map_or(preset, |previous| blend(previous, preset, ease.sqrt()))
            };
            self.view3d.stage_pose = Some(pose);
            if (preset.pitch - pose.pitch).abs() > 0.01
                || ((preset.yaw - pose.yaw + 180.0).rem_euclid(360.0) - 180.0).abs() > 0.01
            {
                ui.ctx().request_repaint();
            }
            if self.view3d.auto_spin && self.playing && !self.show_harden_signoff() {
                self.view3d.yaw_drift =
                    (self.view3d.yaw_drift + dt * AUTO_SPIN_DEGREES_PER_SECOND).rem_euclid(360.0);
            }
            preset = pose;
            preset.yaw += if recording_video && self.view3d.auto_spin {
                (self.position as f32 * AUTO_SPIN_DEGREES_PER_SECOND).rem_euclid(360.0)
            } else {
                self.view3d.yaw_drift
            };
            if self.view3d.auto_spin && self.show_harden_signoff() {
                let elapsed = super::signoff_cards::animation_elapsed(ui.ctx());
                preset.yaw += (elapsed * 2.0).rem_euclid(360.0) as f32;
                ui.ctx().request_repaint();
            }
            Some(preset)
        } else if self.view3d.fit_requested || !self.view3d.camera_fitted {
            Some(Preset {
                pitch: self.view3d.camera.current.pitch.to_degrees(),
                yaw: self.view3d.camera.current.yaw.to_degrees(),
            })
        } else {
            None
        };
        if let Some(fit) = fit {
            let camera = fit.camera(
                scene.world,
                scene.metadata.height(),
                aspect,
                self.view3d.z_scale,
            );
            self.view3d.camera.current = camera;
            self.view3d.camera.target = camera;
            self.view3d.fit_requested = false;
            self.view3d.camera_fitted = true;
        }
        if locate && !sync {
            if self.effective_view_mode() == super::layout::ViewMode::ThreeD {
                self.view_mode = super::layout::ViewMode::Split;
            }

            let bounds = panned_bounds(self.focus.unwrap_or(die), self.pan_2d);
            if let Ok(world) = scene.metadata.rect(bounds) {
                let old = self.view3d.camera.current;
                let mut camera = Preset {
                    pitch: old.pitch.to_degrees(),
                    yaw: old.yaw.to_degrees(),
                }
                .camera(
                    world,
                    scene.metadata.height(),
                    aspect,
                    self.view3d.z_scale,
                );
                camera.distance /= self.zoom.max(0.2);
                self.view3d.camera.current = camera;
                self.view3d.automatic = false;
                self.view3d.auto_spin = false;
                self.view3d.stage_pose = None;
                self.view3d.yaw_drift = 0.0;
            }
        }
        if sync {
            if fit.is_some() {
                self.camera_sync.invalidate();
            }
            self.camera_sync
                .apply_viewport(mapping, &mut self.view3d.camera.current);
        }
        let before_input = self.view3d.camera.current;
        if response.dragged() {
            self.view3d.automatic = false;
            self.view3d.auto_spin = false;
            self.view3d.stage_pose = None;
            self.view3d.yaw_drift = 0.0;
            let delta = ui.input(|i| i.pointer.delta());
            if response.dragged_by(egui::PointerButton::Secondary)
                || ui.input(|i| i.modifiers.shift)
            {
                self.view3d.camera.current.pan(delta.x, delta.y);
            } else {
                self.view3d
                    .camera
                    .current
                    .orbit(delta.x * 0.006, -delta.y * 0.006);
            }
        }
        if response.hovered() {
            let zoom = ui.input(|i| i.zoom_delta() * (i.smooth_scroll_delta.y * 0.002).exp());
            if (zoom - 1.0).abs() > 0.0001 {
                self.view3d.automatic = false;
                self.view3d.auto_spin = false;
                self.view3d.stage_pose = None;
                self.view3d.yaw_drift = 0.0;
                self.view3d.camera.current.distance =
                    (self.view3d.camera.current.distance / zoom).clamp(1.0, 1.0e12);
            }
        }
        if sync {
            if self.view3d.camera.current.target != before_input.target
                || self.view3d.camera.current.distance != before_input.distance
            {
                if let Some((pan, zoom)) = self
                    .camera_sync
                    .apply_orbit(mapping, &mut self.view3d.camera.current)
                {
                    self.pan_2d = pan;
                    self.zoom = zoom;
                    ui.ctx().request_repaint();
                }
            }
            // Orbit-only gestures keep the linked 2D region and refit it at the new angle.
            self.camera_sync
                .apply_viewport(mapping, &mut self.view3d.camera.current);
            self.view3d.camera.target = self.view3d.camera.current;
        }
        let mut camera = self.view3d.camera.current;
        camera.z_scale = self.view3d.z_scale;
        let progress = self
            .reveal
            .progress()
            .unwrap_or_else(|| self.motion.progress());
        let Some(state) = &self.view3d.state else {
            return;
        };
        let mut slice = crate::slice3d::Slice3d::default();
        if !self.view3d.auto_layers {
            slice.z.set_max(self.view3d.z_cut);
        }
        let slice = slice.bounds(Default::default(), scene.metadata.height() * camera.z_scale);
        let mut uniform = CanvasUniform3d::from_camera(
            camera,
            aspect,
            [0.047, 0.07, 0.094, 1.0],
            false,
            false,
            slice,
            if self.show_harden_signoff() {
                ShadingStyle::Iridescent
            } else {
                ShadingStyle::Normal
            },
            chip_display::LightingPreset::Studio,
            progress,
        );
        if self.view3d.io_macro_always_all_layers {
            uniform.render_flags |= crate::canvas_gpu3d::RENDER_FLAG_IO_MACRO_EXEMPT_SLICE;
        }
        layer_transition.apply(&mut uniform);
        if spotlight {
            uniform.replay_blend[2] = 0.68;
        } else if reroute_spotlight {
            uniform.replay_blend[3] = 1.0;
        }
        if let Some(scan) = self.drc_scan_3d() {
            uniform.replay_blend[1] = scan.glare_reduction();
        }
        uniform.render_flags |= crate::canvas_gpu3d::REPLAY_LAYER_SLOTS;
        let mut has_hidden_overflow = false;
        if !self.view3d.auto_layers {
            for slot in self
                .view3d
                .hidden_layers
                .iter()
                .filter_map(|id| scene.layer_slots.get(id).copied())
            {
                if slot < 128 {
                    uniform.layer_visibility_mask[usize::from(slot / 32)] &= !(1 << (slot % 32));
                } else {
                    has_hidden_overflow = true;
                }
            }
        }
        if has_hidden_overflow && self.view3d.filtered.is_none() {
            self.view3d.filtered = Some(std::sync::Arc::new(
                scene
                    .instances
                    .iter()
                    .filter(|i| {
                        (i._pad[0] >> 16) < 128
                            || self.view3d.exempt(i.flags)
                            || !self.view3d.hidden_layers.contains(&(i._pad[0] as u16))
                    })
                    .copied()
                    .collect(),
            ));
        }
        painter.add(egui_wgpu::Callback::new_paint_callback(
            rect,
            CanvasGpu3dCallback::<true> {
                uniform,
                instances: if self.view3d.auto_layers {
                    scene.instances.clone()
                } else {
                    self.view3d
                        .filtered
                        .clone()
                        .unwrap_or_else(|| scene.instances.clone())
                },
                instances_key: if self.view3d.auto_layers || self.view3d.filtered.is_none() {
                    self.view3d.base_generation
                } else {
                    self.view3d.epoch
                },
                overlay: None,
                target_pixels: [
                    (rect.width() * ui.ctx().pixels_per_point()).max(1.0) as u32,
                    (rect.height() * ui.ctx().pixels_per_point()).max(1.0) as u32,
                ],
                target_format: state.target_format,
            },
        ));
        let view_proj = camera.view_proj(aspect);
        let project = |x: i64, y: i64, z: f32| -> Option<Pos2> {
            let Ok(b) = scene.metadata.rect([x, y, x, y]) else {
                return None;
            };
            let p = view_proj.transform_point([b.lx as f32, b.ly as f32, z * camera.z_scale, 1.0]);
            if p[3] <= 1e-5 || !p[3].is_finite() {
                return None;
            }
            Some(Pos2::new(
                rect.center().x + p[0] / p[3] * rect.width() * 0.5,
                rect.center().y - p[1] / p[3] * rect.height() * 0.5,
            ))
        };
        let hud = (self.effective_view_mode() == super::layout::ViewMode::ThreeD
            && !self.show_harden_signoff())
        .then(|| self.paint_caption(ui, rect));
        let corner_rays = |margin: f32| {
            let expanded = rect.expand(margin);
            [
                expanded.left_top(),
                expanded.right_top(),
                expanded.right_bottom(),
                expanded.left_bottom(),
            ]
            .map(|point| {
                camera.ray_from_screen(
                    [point.x, point.y],
                    [rect.min.x, rect.min.y],
                    [rect.width(), rect.height()],
                )
            })
        };
        let plane_bounds = |rays: &[Option<crate::camera3d::Ray3>; 4], z| {
            bounds_on_plane(
                rays,
                camera.eye().z,
                z * camera.z_scale,
                &scene.metadata.projection,
            )
        };
        let mut normal_rays = None;
        let mut hotspot_rays = None;
        self.overlays3d(
            &painter,
            rect,
            hud,
            &project,
            &mut |z| plane_bounds(normal_rays.get_or_insert_with(|| corner_rays(2.0)), z),
            &mut |z| {
                plane_bounds(
                    hotspot_rays
                        .get_or_insert_with(|| corner_rays(super::route::HOTSPOT_PAINT_MARGIN)),
                    z,
                )
            },
        );
        if response.clicked() {
            self.view3d.automatic = false;
            self.view3d.auto_spin = false;
            self.view3d.stage_pose = None;
            self.view3d.yaw_drift = 0.0;
            if let Some(pos) = response.interact_pointer_pos() {
                if let Some(ray) = camera.ray_from_screen(
                    [pos.x, pos.y],
                    [rect.left(), rect.top()],
                    [rect.width(), rect.height()],
                ) {
                    let hidden_layers = if self.view3d.auto_layers {
                        Vec::new()
                    } else {
                        self.view3d.hidden_layers.iter().copied().collect()
                    };
                    let style = |style: super::layer_focus::Style| ReplayPickStyle {
                        classes: style.classes,
                        band: style.band,
                    };
                    let slot = scene.picker.pick(
                        &[ray.origin.x, ray.origin.y, ray.origin.z],
                        &[ray.direction.x, ray.direction.y, ray.direction.z],
                        &hidden_layers,
                        &ReplayPickView {
                            from: style(layer_transition.from),
                            to: style(layer_transition.to),
                            blend: layer_transition.fraction,
                            progress,
                            z_cut: uniform.z_cut,
                            z_scale: camera.z_scale,
                        },
                    );
                    self.selected_objects.clear();
                    if let Some(Some(id)) = scene.ids.get(slot) {
                        self.selected_objects.insert(id.clone());
                    }
                }
            }
        }
        if scene.simplified {
            use super::overlays3d::{caption3d, CaptionCorner, SIMPLIFIED_BANNER};
            caption3d(
                &painter,
                rect,
                CaptionCorner::Right,
                SIMPLIFIED_BANNER,
                12.0,
                Color32::LIGHT_YELLOW,
            );
        }
    }
}

fn bounds_on_plane(
    rays: &[Option<crate::camera3d::Ray3>; 4],
    eye_height: f32,
    height: f32,
    projection: &chip_view_backend::replay_lod::ReplayWorldProjection,
) -> Option<[i64; 4]> {
    let mut min = [f32::INFINITY; 2];
    let mut max = [f32::NEG_INFINITY; 2];
    for ray in rays {
        let ray = (*ray)?;
        // A near-plane ray origin alone cannot tell whether the plane is
        // behind the camera when the viewport crosses the horizon.
        if (height - eye_height) * ray.direction.z <= 0.0 {
            return None;
        }
        let point = ray.intersect_z_plane(height)?;
        for (axis, value) in [point.x, point.y].into_iter().enumerate() {
            if !value.is_finite() {
                return None;
            }
            min[axis] = min[axis].min(value);
            max[axis] = max[axis].max(value);
        }
    }
    // The renderer rounds world coordinates to local integer DBU and then to
    // f32. Round outwards and include several f32 ULPs at either boundary.
    let pad = |value: f32| 2.0 + f64::from(value.abs()) * f64::from(f32::EPSILON) * 8.0;
    let convert = |axis: usize, value: f64, round: fn(f64) -> f64| {
        let offset = round(value * projection.divisor) as i128;
        offset
            .saturating_add(i128::from(projection.origin[axis]))
            .clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64
    };
    Some([
        convert(0, f64::from(min[0]) - pad(min[0]), f64::floor),
        convert(1, f64::from(min[1]) - pad(min[1]), f64::floor),
        convert(0, f64::from(max[0]) + pad(max[0]), f64::ceil),
        convert(1, f64::from(max[1]) + pad(max[1]), f64::ceil),
    ])
}

fn panned_bounds(bounds: [i64; 4], pan: [f64; 2]) -> [i64; 4] {
    std::array::from_fn(|i| bounds[i].saturating_add(pan[i % 2].round() as i64))
}

#[cfg(test)]
#[test]
fn route_viewport_bounds_include_plane_corners_and_fall_back_at_horizon() {
    use crate::camera3d::{Ray3, Vec3};
    use chip_view_backend::replay_lod::ReplayWorldProjection;

    let projection = ReplayWorldProjection {
        origin: [i64::MIN, 100],
        divisor: 2.0,
    };
    let mut rays = [[0.0, 0.0], [10.0, 0.0], [10.0, 20.0], [0.0, 20.0]].map(|[x, y]| {
        Some(Ray3 {
            origin: Vec3::new(0.0, 0.0, 10.0),
            direction: Vec3::new(x, y, -10.0),
        })
    });
    let bounds = bounds_on_plane(&rays, 10.0, 0.0, &projection).unwrap();
    assert_eq!(bounds[0], i64::MIN);
    assert!(bounds[1] < 100);
    assert!(bounds[2] > i64::MIN + 20);
    assert!(bounds[3] > 140);

    rays[3].as_mut().unwrap().direction.z = 1.0;
    assert!(bounds_on_plane(&rays, 10.0, 0.0, &projection).is_none());
}

#[cfg(test)]
#[test]
fn region_framing_uses_the_panned_2d_center() {
    let bounds = [1000, 2000, 1200, 2100];
    let pan = [-15.0, 60.0];
    let rect = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(400.0, 200.0));
    let viewport = super::viewport2d::Viewport2d::new(rect, bounds, pan, 2.0);
    let [lx, ly, hx, hy] = panned_bounds(bounds, pan);
    assert_eq!([lx, ly, hx, hy], [985, 2060, 1185, 2160]);
    assert_eq!(
        [lx.midpoint(hx), ly.midpoint(hy)],
        viewport.pick(rect.center())
    );
}

pub fn outline(
    painter: &egui::Painter,
    project: &impl Fn(i64, i64, f32) -> Option<Pos2>,
    b: [i64; 4],
    z: f32,
    color: Color32,
    width: f32,
) {
    let [Some(p0), Some(p1), Some(p2), Some(p3)] = [
        project(b[0], b[1], z),
        project(b[2], b[1], z),
        project(b[2], b[3], z),
        project(b[0], b[3], z),
    ] else {
        return;
    };
    let points = vec![p0, p1, p2, p3];
    painter.add(egui::Shape::closed_line(points, Stroke::new(width, color)));
}
