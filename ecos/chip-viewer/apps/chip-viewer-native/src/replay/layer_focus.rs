//! Display-only layer policy. All transitions are functions of the replay cursor.
use super::{data::Recording, scene3d::Metadata, ReplayApp};
use crate::canvas_gpu3d::CanvasUniform3d;
#[cfg(test)]
use crate::canvas_gpu3d::GpuShapeInstance3d;
use chip_display::LayerRole;
use chip_view_backend::replay_spatial::{build_replay_layers, ReplayLayerCatalog, ReplayLayerName};
use chipgeom_format::replay::Object;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Style {
    /// Brightness multiplier for solid IO and macro layers.
    pub full_layers: f32,
    /// Coverage for other, cell, signal, and power geometry.
    pub classes: [f32; 4],
    /// Focus lower/upper Z and context coverage below/above it.
    pub band: [f32; 4],
}
impl Default for Style {
    fn default() -> Self {
        Self {
            full_layers: 1.,
            classes: [1.0; 4],
            band: [-f32::MAX, f32::MAX, 1.0, 1.0],
        }
    }
}
impl Style {
    #[cfg(test)]
    pub fn coverage(self, class: u32, z: f32) -> f32 {
        self.classes[class.min(3) as usize]
            * if z < self.band[0] {
                self.band[2]
            } else if z > self.band[1] {
                self.band[3]
            } else {
                1.0
            }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Transition {
    pub from: Style,
    pub to: Style,
    pub fraction: f32,
}
impl Transition {
    pub fn between(from: Style, to: Style, fraction: f32) -> Self {
        Self {
            from,
            to,
            fraction: smooth(fraction),
        }
    }
    pub fn apply(self, uniform: &mut CanvasUniform3d) {
        uniform.replay_full_layers_from = self.from.full_layers;
        uniform.replay_full_layers_to = self.to.full_layers;
        uniform.replay_classes_from = self.from.classes;
        uniform.replay_classes_to = self.to.classes;
        uniform.replay_band_from = self.from.band;
        uniform.replay_band_to = self.to.band;
        uniform.replay_blend[0] = self.fraction;
    }
    #[cfg(test)]
    pub fn coverage(self, instance: &GpuShapeInstance3d) -> f32 {
        if instance.flags & crate::canvas_gpu3d::FLAG_REPLAY_FULL_LAYERS != 0 {
            1.0
        } else {
            self.band_coverage(instance)
        }
    }
    pub fn coverage_with_policy(
        self,
        instance: &GpuShapeInstance3d,
        keep_full_layers: bool,
    ) -> f32 {
        if keep_full_layers {
            self.coverage(instance)
        } else {
            self.band_coverage(instance)
        }
    }
    fn band_coverage(self, instance: &GpuShapeInstance3d) -> f32 {
        let z = (instance.z0 + instance.z1) * 0.5;
        let a = self.from.coverage(instance._pad[1], z);
        let b = self.to.coverage(instance._pad[1], z);
        a + (b - a) * self.fraction
    }
}
pub fn smooth(t: f32) -> f32 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
pub fn class(object: &Object) -> u32 {
    match object.kind.as_str() {
        "instance" | "macro" => 1,
        "wire" | "via" | "route" | "route_patch" | "guide" => 2,
        "pdn" => 3,
        _ => 0,
    }
}

pub fn for_phase(step: &str, phase: &str, active_band: Option<[f32; 2]>) -> Style {
    let step = super::step_kind(step);
    let phase = phase.to_ascii_lowercase();
    let pdn = phase.contains("pdn")
        || phase.contains("power_grid")
        || matches!(
            phase.as_str(),
            "rails" | "stripes" | "rings" | "layer_macro_connect" | "io_core_connect"
        );
    let mut style = Style::default();
    if pdn {
        style.classes = [1.0, 0.45, 0.25, 1.0];
        if let Some([lo, hi]) = active_band {
            style.band = [lo, hi, 0.25, 0.0];
        }
    } else if step == "routing" {
        style.classes = [1.0, 0.3, 1.0, 0.0];
        if let Some([lo, hi]) = active_band {
            style.classes = [1.0, 0.28, 1.0, 0.0];
            style.band = [lo, hi, 0.52, 0.0];
        }
    } else if matches!(
        step.as_str(),
        "floorplan"
            | "prefloorplan"
            | "postfloorplan"
            | "macroplacement"
            | "preplace"
            | "placement"
            | "legalization"
            | "diffopt"
            | "diffsizing"
            | "timingoptimization"
            | "cts"
            | "filler"
    ) {
        style.classes = [1.0, 1.0, 0.0, 0.0];
    }
    style
}

pub fn for_result_overlay(view_kind: Option<&str>, has_map: bool, has_clock: bool) -> Style {
    let classes = match view_kind {
        Some("ir") => [0.45, 0.24, 0.04, 0.14],
        Some("power") => [0.50, 0.72, 0.04, 0.06],
        Some("timing") => [0.55, 0.34, 0.14, 0.08],
        Some("rcx") => [0.50, 0.25, 0.14, 0.08],
        _ if has_map => [0.60, 0.55, 0.04, 0.08],
        _ if has_clock => [0.50, 0.36, 0.14, 0.08],
        _ => return Style::default(),
    };
    Style {
        full_layers: 0.70,
        classes,
        ..Style::default()
    }
}

fn band_for_label(metadata: &Metadata, label: &str) -> Option<[f32; 2]> {
    let (kind, name) = label.split_once(" · ")?;
    if !["pdn", "wire", "via", "route", "route_patch", "guide"]
        .iter()
        .any(|candidate| kind.eq_ignore_ascii_case(candidate))
    {
        return None;
    }
    let &(id, _, _) = metadata.layer(name)?;
    let band = metadata.stack.band(id)?;
    Some([band.z0 + 300.0, band.z1 + 300.0])
}

fn result_transition(
    target: Style,
    base: Style,
    result: Style,
    elapsed: f64,
    result_hold: f64,
    early_overlay: &std::cell::Cell<bool>,
) -> Transition {
    if result == base {
        early_overlay.set(false);
    } else if elapsed < result_hold {
        early_overlay.set(true);
    } else if !early_overlay.get() {
        let start = result_hold.max(0.45);
        if elapsed >= start {
            return Transition::between(base, result, ((elapsed - start) / 0.45) as f32);
        }
        return Transition::between(target, base, (elapsed / 0.45) as f32);
    }
    Transition::between(target, result, (elapsed / 0.45) as f32)
}

#[derive(Clone, Debug)]
pub struct RoutingLayer {
    pub id: u16,
    pub name: String,
    pub z0: f32,
    pub z1: f32,
}

pub(super) fn layer_catalog<'a>(
    layers: impl IntoIterator<Item = (&'a str, u16)>,
) -> ReplayLayerCatalog {
    let names: Vec<_> = layers
        .into_iter()
        .map(|(name, id)| ReplayLayerName {
            name: name.into(),
            id,
        })
        .collect();
    build_replay_layers(&names)
}

/// Small metadata only: no geometry duplication and no inference from layer names.
pub fn routing_layers(record: &Recording) -> anyhow::Result<Vec<RoutingLayer>> {
    routing_catalog(record).map(|(layers, _)| layers)
}

pub(super) fn routing_catalog(
    record: &Recording,
) -> anyhow::Result<(Vec<RoutingLayer>, ReplayLayerCatalog)> {
    let Some(layout) = record.frozen_layout()? else {
        return Ok((Vec::new(), ReplayLayerCatalog::null()));
    };
    let mut layers: Vec<_> = layout
        .layers
        .iter()
        .map(|(name, &(id, role, order))| (id, name.clone(), role, order))
        .collect();
    let catalog = layer_catalog(layers.iter().map(|(id, name, _, _)| (name.as_str(), *id)));
    layers.sort_by_key(|(id, _, _, order)| (*order, *id));
    let stack = chip_display::heuristic_layer_stack(
        layers.iter().map(|&(id, _, role, order)| (id, role, order)),
    );
    let routing = layers
        .into_iter()
        .filter(|(_, _, role, _)| {
            matches!(
                role,
                LayerRole::Metal { .. }
                    | LayerRole::TopMetal { .. }
                    | LayerRole::Routing
                    | LayerRole::Rdl
            )
        })
        .filter_map(|(id, name, _, _)| {
            stack.band(id).map(|band| RoutingLayer {
                id,
                name,
                z0: band.z0 + 300.0,
                z1: band.z1 + 300.0,
            })
        })
        .collect();
    Ok((routing, catalog))
}

impl ReplayApp {
    pub(super) fn layer_transition(&self) -> Transition {
        if !self.complete || self.completion_node_selected {
            self.early_result_overlay.set(false);
        }
        if !self.view3d.auto_layers || self.completion_node_selected {
            return Transition::default();
        }
        if let Some(scan) = self.drc_scan_3d() {
            return scan.transition;
        }
        if self.reroute_spotlight() {
            let style = Style {
                full_layers: 0.70,
                classes: [1.0, 0.25, 1.0, 0.0],
                ..Style::default()
            };
            return Transition::between(style, style, 1.0);
        }
        let Some(record) = &self.recording else {
            return Transition::default();
        };
        let Some(revision) = record.scene.revision else {
            return Transition::default();
        };
        let Some(frame) = record.manifest.frames.get(revision) else {
            return Transition::default();
        };
        let step = &self.catalog.steps[self.step].name;
        let label_band = |label: &str| {
            self.view3d
                .scene
                .as_ref()
                .and_then(|scene| band_for_label(&scene.metadata, label))
        };
        let band = label_band(self.reveal.label()).or_else(|| {
            self.view3d
                .scene
                .as_ref()
                .and_then(|scene| scene.active_band)
        });
        let target = for_phase(step, &frame.phase, band);
        let local = self.position - self.starts[self.step];
        if self.complete {
            let plan = &self.plans[self.step];
            let has_clock = self.clock_overlay.len() > 0 && self.clock_progress().is_some();
            let result = for_result_overlay(
                self.analysis.selected_description().map(|(kind, _)| kind),
                self.maps.selected.is_some(),
                has_clock,
            );
            return result_transition(
                target,
                for_result_overlay(None, false, has_clock),
                result,
                local - plan.process_seconds,
                plan.result_hold(),
                &self.early_result_overlay,
            );
        }
        if self.camera_exact {
            return Transition::between(target, target, 1.0);
        }
        if let Some((current, previous, fraction)) = self.reveal.group_transition() {
            if label_band(current).is_some() && target.band != Style::default().band {
                let prior = previous.and_then(label_band).or(band);
                return Transition::between(for_phase(step, &frame.phase, prior), target, fraction);
            }
        }
        let Some(clip) = self.active_clip.map(|i| &self.plans[self.step].clips[i]) else {
            return Transition::between(target, target, 1.0);
        };
        let previous = revision.checked_sub(1).map_or_else(Style::default, |i| {
            for_phase(step, &record.manifest.frames[i].phase, band)
        });
        Transition::between(previous, target, ((local - clip.start) / 0.35) as f32)
    }
}

#[cfg(test)]
#[path = "layer_focus_tests.rs"]
mod tests;

impl super::ReplayApp {
    pub(super) fn spotlight(&self) -> bool {
        !self.complete
            && self.active_clip.is_some()
            && matches!(
                super::step_kind(&self.catalog.steps[self.step].name).as_str(),
                "diffsizing" | "timingoptimization" | "preplace"
            )
            && self
                .recording
                .as_ref()
                .is_some_and(|r| !r.scene.touched.is_empty())
    }
}
