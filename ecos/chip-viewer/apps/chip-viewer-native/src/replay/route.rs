//! Frame-local router observations, separate from completion-only analysis.
use chip_view_backend::replay_reveal::is_reroute_pass;
use chip_view_backend::replay_route::{
    build_replay_route_index, project_replay_route, ReplayRouteEntry, ReplayRouteHotspot,
    ReplayRouteIndex, ReplayRouteKind, ReplayRoutePlane, ReplayRouteRegion, ReplayRouteSample,
    ReplayRouteViolations,
};
use chipgeom_format::replay::{Object, Scene};
use egui::{Color32, Painter, Pos2, Rect, Stroke};
use std::{collections::BTreeMap, sync::Arc};

pub(super) const REROUTE_CONTEXT_OPACITY: f32 = 0.42;
const METRICS: [&str; 3] = ["overflow", "demand", "capacity"];
pub(super) const HOTSPOT_PAINT_MARGIN: f32 = 12.0;

fn visible_slots(slots: Option<&[usize]>, count: usize) -> impl Iterator<Item = usize> + '_ {
    slots
        .into_iter()
        .flatten()
        .copied()
        .chain(0..if slots.is_none() { count } else { 0 })
}

#[derive(Default)]
pub struct RouteOverlay {
    objects: Vec<Arc<Object>>,
    index: Option<ReplayRouteIndex>,
    layers: BTreeMap<String, Vec<ReplayRouteSample>>,
    regions: Vec<ReplayRouteRegion>,
    active_regions: usize,
    violations: Option<ReplayRouteViolations>,
    layer: String,
    mode: usize,
    manual_metric: bool,
    visible: bool,
}

impl RouteOverlay {
    pub fn from_scene(scene: &Scene) -> Self {
        let mut objects = Vec::new();
        let mut entries = Vec::new();
        for object in scene.objects.values() {
            let (kind, layer, values, flag) = match object.kind.as_str() {
                "route_region" => (ReplayRouteKind::Region, String::new(), [0.0; 3], "active"),
                "route_violation" => (
                    ReplayRouteKind::Violation,
                    object.layer.clone(),
                    [0.0; 3],
                    "",
                ),
                "route_congestion" => (
                    ReplayRouteKind::Congestion,
                    object.layer.clone(),
                    METRICS.map(|field| {
                        object
                            .attributes
                            .get(field)
                            .and_then(|value| value.as_f64())
                            .unwrap_or(0.0)
                    }),
                    "blocked",
                ),
                _ => continue,
            };
            entries.push(ReplayRouteEntry {
                kind,
                layer,
                bounds: object.bbox,
                values,
                flagged: object
                    .attributes
                    .get(flag)
                    .and_then(|value| value.as_bool())
                    == Some(true),
            });
            objects.push(object.clone());
        }
        if entries.is_empty() {
            return Self::default();
        }
        let projection = project_replay_route(&entries);
        let index = build_replay_route_index(&entries, &projection);
        let layer = projection
            .layers
            .get(projection.default_layer)
            .map(|layer| layer.name.clone())
            .unwrap_or_default();
        Self {
            objects,
            index: Some(index),
            layers: projection
                .layers
                .into_iter()
                .map(|layer| (layer.name, layer.samples))
                .collect(),
            regions: projection.regions,
            active_regions: projection.active_regions,
            violations: (projection.violations.count != 0).then_some(projection.violations),
            layer,
            mode: projection.default_metric,
            manual_metric: false,
            visible: true,
        }
    }

    pub fn inherit_selection(&mut self, previous: &Self) {
        if self.layers.contains_key(&previous.layer) {
            self.layer.clone_from(&previous.layer);
        }
        if previous.manual_metric {
            self.mode = previous.mode;
            self.manual_metric = true;
        }
        self.visible = previous.visible || previous.is_empty();
    }

    fn is_empty(&self) -> bool {
        self.objects.is_empty()
    }

    pub fn paint_violations_3d(
        &self,
        painter: &Painter,
        progress: f32,
        mut viewport_on_layer: impl FnMut(&str) -> Option<[i64; 4]>,
        project: impl Fn(&Object, i64, i64) -> Option<Pos2>,
    ) {
        let Some(violations) = self.violations.as_ref().filter(|_| self.visible) else {
            return;
        };
        let Some(index) = self.index.as_ref().and_then(ReplayRouteIndex::as_ref) else {
            return;
        };
        let planes: Vec<_> = violations
            .layers
            .iter()
            .map(|layer| {
                let bounds = viewport_on_layer(layer);
                ReplayRoutePlane {
                    bounded: bounds.is_some(),
                    bounds: bounds.unwrap_or_default(),
                }
            })
            .collect();
        let hits = index.hotspots_in_planes(&planes);
        self.paint_hotspots(
            painter,
            progress,
            hits.iter().map(|&slot| &violations.hotspots[slot]),
            project,
        );
    }

    pub fn paint_violations_2d(
        &self,
        painter: &Painter,
        progress: f32,
        viewport: [i64; 4],
        project: impl Fn(&Object, i64, i64) -> Option<Pos2>,
    ) {
        let Some(violations) = self.violations.as_ref().filter(|_| self.visible) else {
            return;
        };
        let Some(index) = self.index.as_ref().and_then(ReplayRouteIndex::as_ref) else {
            return;
        };
        let slots = index.hotspots(&viewport);
        self.paint_hotspots(
            painter,
            progress,
            slots.iter().map(|&slot| &violations.hotspots[slot]),
            project,
        );
    }

    fn paint_hotspots<'a>(
        &self,
        painter: &Painter,
        progress: f32,
        hotspots: impl IntoIterator<Item = &'a ReplayRouteHotspot>,
        project: impl Fn(&Object, i64, i64) -> Option<Pos2>,
    ) {
        for hotspot in hotspots {
            let object = &self.objects[hotspot.slot];
            let index = hotspot.ordinal;
            let [lx, ly, hx, hy] = object.bbox;
            let Some(at) = project(object, lx.midpoint(hx), ly.midpoint(hy)) else {
                continue;
            };
            if !painter
                .clip_rect()
                .expand(HOTSPOT_PAINT_MARGIN)
                .contains(at)
            {
                continue;
            }
            let phase = (progress * 2.0 + (index % 7) as f32 * 0.07) * std::f32::consts::TAU;
            let pulse = 0.5 - 0.5 * phase.cos();
            let radius = 4.5 + 4.0 * pulse;
            painter.circle_filled(
                at,
                radius + 2.5,
                Color32::from_rgba_unmultiplied(231, 34, 74, 43),
            );
            painter.circle_stroke(
                at,
                radius,
                Stroke::new(
                    1.35,
                    Color32::from_rgba_unmultiplied(255, 100 + (pulse * 62.0) as u8, 76, 218),
                ),
            );
            painter.circle_filled(at, 1.55, Color32::from_rgb(255, 205, 154));
        }
    }

    pub fn context_opacity(&self) -> f32 {
        if self.visible && (!self.layers.is_empty() || !self.regions.is_empty()) {
            0.4
        } else {
            1.0
        }
    }

    pub fn controls(&mut self, ui: &mut egui::Ui) {
        if self.is_empty() {
            return;
        }
        ui.separator();
        ui.checkbox(&mut self.visible, "Routing process overlay");
        ui.small("Captured at this frame · router observations, not signoff");
        if !self.regions.is_empty() {
            ui.small(format!(
                "Partition: {} boxes · {} active in this batch",
                self.regions.len(),
                self.active_regions
            ));
        }
        if let Some(violations) = &self.violations {
            ui.small(format!(
                "{} violation hotspots across all layers",
                violations.count
            ));
        }
        if self.layers.is_empty() {
            return;
        }
        egui::ComboBox::from_id_salt("route_process_layer")
            .selected_text(&self.layer)
            .show_ui(ui, |ui| {
                for layer in self.layers.keys() {
                    ui.selectable_value(&mut self.layer, layer.clone(), layer);
                }
            });
        ui.horizontal(|ui| {
            for (mode, label) in ["Overflow", "Demand", "Capacity"].iter().enumerate() {
                self.manual_metric |= ui.selectable_value(&mut self.mode, mode, *label).changed();
            }
        });
        if let Some(objects) = self.layers.get(&self.layer) {
            ui.small(format!("{} samples · gray = zero capacity", objects.len()));
        }
    }

    pub(super) fn visit_3d(
        &self,
        regions_viewport: Option<[i64; 4]>,
        samples_viewport: impl FnOnce(&str) -> Option<[i64; 4]>,
        mut emit: impl FnMut(&Object, Color32, bool),
    ) {
        if !self.visible {
            return;
        }
        let Some(index) = self.index.as_ref().and_then(ReplayRouteIndex::as_ref) else {
            return;
        };
        let regions = regions_viewport.map(|bounds| index.regions(&bounds));
        for slot in visible_slots(regions.as_deref(), self.regions.len()) {
            let region = &self.regions[slot];
            emit(
                &self.objects[region.slot],
                if region.active {
                    Color32::from_rgb(90, 220, 245)
                } else {
                    Color32::from_rgba_unmultiplied(160, 190, 210, 90)
                },
                false,
            );
        }
        let Some(objects) = self.layers.get(&self.layer) else {
            return;
        };
        let samples =
            samples_viewport(&self.layer).map(|bounds| index.samples(&bounds, &self.layer));
        for slot in visible_slots(samples.as_deref(), objects.len()) {
            let sample = &objects[slot];
            let object = &self.objects[sample.slot];
            if sample.blocked {
                emit(
                    object,
                    Color32::from_rgba_unmultiplied(140, 140, 140, 40),
                    true,
                );
            } else {
                let ratio = sample.levels[self.mode];
                if ratio > 0.0 {
                    emit(
                        object,
                        Color32::from_rgba_unmultiplied(
                            (70.0 + 185.0 * ratio) as u8,
                            (190.0 - 110.0 * ratio) as u8,
                            80,
                            85,
                        ),
                        true,
                    );
                }
            }
        }
    }

    pub fn paint(
        &self,
        painter: &Painter,
        viewport: [i64; 4],
        project: &impl Fn(i64, i64) -> Pos2,
    ) {
        let Some(index) = self
            .index
            .as_ref()
            .and_then(ReplayRouteIndex::as_ref)
            .filter(|_| self.visible)
        else {
            return;
        };
        for slot in index.regions(&viewport) {
            let region = &self.regions[slot];
            let [lx, ly, hx, hy] = self.objects[region.slot].bbox;
            let rect = Rect::from_two_pos(project(lx, ly), project(hx, hy));
            if !rect.intersects(painter.clip_rect()) {
                continue;
            }
            let active = region.active;
            if active {
                painter.rect_filled(rect, 0.0, Color32::from_rgba_unmultiplied(70, 205, 240, 22));
            }
            painter.rect_stroke(
                rect,
                0.0,
                Stroke::new(
                    if active { 1.7 } else { 0.6 },
                    if active {
                        Color32::from_rgb(90, 220, 245)
                    } else {
                        Color32::from_rgba_unmultiplied(160, 190, 210, 90)
                    },
                ),
                egui::StrokeKind::Inside,
            );
        }
        let Some(objects) = self.layers.get(&self.layer) else {
            return;
        };
        for slot in index.samples(&viewport, &self.layer) {
            let sample = &objects[slot];
            let object = &self.objects[sample.slot];
            let [lx, ly, hx, hy] = object.bbox;
            let rect = Rect::from_two_pos(project(lx, ly), project(hx, hy));
            if !rect.intersects(painter.clip_rect()) {
                continue;
            }
            if rect.width() >= 4.0 && rect.height() >= 4.0 {
                painter.rect_stroke(
                    rect,
                    0.0,
                    Stroke::new(0.5, Color32::from_rgba_unmultiplied(140, 170, 195, 65)),
                    egui::StrokeKind::Inside,
                );
            }
            if sample.blocked {
                painter.rect_filled(
                    rect,
                    0.0,
                    Color32::from_rgba_unmultiplied(140, 140, 140, 40),
                );
            } else {
                let ratio = sample.levels[self.mode];
                if ratio > 0.0 {
                    painter.rect_filled(
                        rect,
                        0.0,
                        Color32::from_rgba_unmultiplied(
                            (70.0 + 185.0 * ratio) as u8,
                            (190.0 - 110.0 * ratio) as u8,
                            80,
                            85,
                        ),
                    );
                }
            }
        }
    }
}

impl super::ReplayApp {
    pub(super) fn routing_frame(&self) -> Option<&chipgeom_format::replay::Frame> {
        if self.displayed_complete()
            || super::step_kind(&self.catalog.steps[self.displayed_step()].name) != "routing"
        {
            return None;
        }
        let recording = self.displayed_recording()?;
        recording.manifest.frames.get(recording.scene.revision?)
    }

    pub(super) fn reroute_spotlight(&self) -> bool {
        self.reveal.active() && self.routing_frame().is_some_and(is_reroute_pass)
    }

    pub(super) fn route_progress(&self) -> f32 {
        if let Some(clip) = self
            .active_clip
            .filter(|_| self.retained_display().is_none())
            .and_then(|i| self.plans[self.step].clips.get(i))
        {
            let local = self.position - self.starts[self.step];
            ((local - clip.start) / (clip.end - clip.start)).clamp(0.0, 1.0) as f32
        } else {
            0.0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn process_layers_are_reconstructed_from_current_scene_only() {
        let scene = Scene { objects: serde_json::from_value(serde_json::json!({
            "wire":{"kind":"wire","layer":"M1","bbox":[0,0,10,2]},
            "a":{"kind":"route_congestion","layer":"M2","bbox":[0,0,10,10],"capacity":0,"blocked":true},
            "b":{"kind":"route_violation","layer":"V1","bbox":[1,1,2,2]},
            "c":{"kind":"route_violation","layer":"M1","bbox":[2,2,3,3]},
            "d":{"kind":"route_violation","layer":"M3","bbox":[3,3,4,4]}
        })).unwrap(), ..Default::default() };
        let overlay = RouteOverlay::from_scene(&scene);
        assert_eq!(
            overlay
                .layers
                .keys()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            vec!["M2"]
        );
        assert_eq!(
            overlay
                .violations
                .as_ref()
                .unwrap()
                .hotspots
                .iter()
                .map(|item| overlay.objects[item.slot].layer.as_str())
                .collect::<Vec<_>>(),
            ["V1", "M1", "M3"]
        );
        assert!(RouteOverlay::from_scene(&Scene::default())
            .layers
            .is_empty());
    }
    #[test]
    fn partition_and_supply_are_visible_before_any_routing_demand() {
        let scene = Scene { objects: serde_json::from_value(serde_json::json!({
            "box":{"kind":"route_region","bbox":[0,0,10,10],"active":true},
            "edge":{"kind":"route_congestion","layer":"M2","bbox":[0,0,10,10],"demand":0,"capacity":12,"overflow":0}
        })).unwrap(), ..Default::default() };
        let overlay = RouteOverlay::from_scene(&scene);
        assert_eq!(
            (
                overlay.regions.len(),
                overlay.active_regions,
                overlay.layer.as_str(),
                overlay.mode
            ),
            (1, 1, "M2", 2)
        );
    }

    #[test]
    fn projection_prioritizes_metrics_and_keeps_blocked_samples_in_the_scale() {
        let scene = Scene {
            objects: serde_json::from_value(serde_json::json!({
                "cap":{"kind":"route_congestion","layer":"M1","bbox":[0,0,10,10],"capacity":20},
                "first":{"kind":"route_congestion","layer":"M2","bbox":[0,0,10,10],"overflow":0.5},
                "max":{"kind":"route_congestion","layer":"M2","bbox":[10,0,20,10],"overflow":2,"blocked":true},
                "tie":{"kind":"route_congestion","layer":"M3","bbox":[0,0,10,10],"overflow":12}
            })).unwrap(),
            ..Default::default()
        };
        let mut overlay = RouteOverlay::from_scene(&scene);
        assert_eq!((overlay.layer.as_str(), overlay.mode), ("M2", 0));
        let m2 = &overlay.layers["M2"];
        assert_eq!(m2[0].levels, [0.25, 0.0, 0.0]);
        assert!(m2[1].blocked);
        overlay.layer = "M3".into();
        overlay.mode = 2;
        overlay.manual_metric = true;
        overlay.visible = false;
        let mut next = RouteOverlay::from_scene(&scene);
        next.inherit_selection(&overlay);
        assert_eq!(
            (next.layer.as_str(), next.mode, next.visible),
            ("M3", 2, false)
        );
    }
}
