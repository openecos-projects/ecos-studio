//! The showcase clock is derived from the same clips and result catalogs as Inspect.
use super::{
    analysis_data::ViewClip,
    data::Recording,
    maps::ReplayMaps,
    plan::{Kind, StepPlan},
    ReplayApp,
};

const RESULT_SECONDS: f64 = 1.4;
const MAP_SECONDS: f64 = 2.5;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PlaybackMode {
    #[default]
    Cinema,
    Inspect,
}

pub(super) struct Filter {
    pub hold: f64,
    pub map: Option<usize>,
    pub views: Vec<ViewClip>,
    pub milestone: Option<&'static str>,
    pub gate: Option<&'static str>,
}

impl Filter {
    pub fn select(
        &self,
        mut time: f64,
        maps: &mut ReplayMaps,
        analysis: &mut super::analysis::ReplayAnalysis,
    ) {
        if let Some(index) = self
            .map
            .filter(|_| time >= 0.0 && (time < MAP_SECONDS || self.views.is_empty()))
        {
            maps.select(index);
            return;
        }
        maps.clear_selection();
        if self.map.is_some() {
            time -= MAP_SECONDS;
        }
        if time < 0.0 {
            return;
        }
        for (index, clip) in self.views.iter().enumerate() {
            if time < clip.seconds || index + 1 == self.views.len() {
                analysis.select_clip(clip, time);
                break;
            }
            time -= clip.seconds;
        }
    }
}

pub(super) fn curate_step(
    record: &Recording,
    inspect: &StepPlan,
    maps: &ReplayMaps,
    views: &[ViewClip],
) -> StepPlan {
    let manifest = &record.manifest;
    let step = super::step_kind(&manifest.step);
    let has_mutations = inspect.clips.iter().any(|clip| clip.kind != Kind::Hold);
    let mut filter = Filter {
        hold: RESULT_SECONDS,
        map: None,
        views: views.to_vec(),
        milestone: None,
        gate: None,
    };
    let gate = match step.as_str() {
        "lvs" => Some(("lvs", "LVS CLEAN · 0 Errors")),
        "drc" => Some(("drc", "DRC CLEAN · 0 Violations")),
        "antennacheck" => Some(("antenna", "ANTENNA CLEAN · 0 Violations")),
        _ => None,
    };
    if let Some((kind, badge)) = gate.filter(|_| !manifest.diagnostic_only) {
        let mut checks = views.iter().filter(|view| view.kind == kind).peekable();
        if checks.peek().is_some() && checks.all(|view| view.items == 0) {
            filter.gate = Some(badge);
        }
    }
    let mut compact = false;
    if !manifest.diagnostic_only {
        match step.as_str() {
            "macroplacement" if !has_mutations && no_hard_macros(record) => {
                filter.hold = 0.8;
                filter.milestone = Some("Macro Placement · No hard macros in design");
                compact = true;
            }
            "lvs" | "antennacheck" if filter.gate.is_some() && !has_mutations => {
                filter.hold = 1.8;
                compact = true;
            }
            "postroutelec" if steps_proven(views) => {
                filter.hold = 2.2;
                compact = true;
            }
            "harden" => {
                filter.hold = 1.5;
                filter.views.clear();
            }
            _ => {}
        }
    }
    if compact {
        filter.views.clear();
    } else {
        let selected = |kind: &'static str| views.iter().filter(move |view| view.kind == kind);
        let choose = |kind, matches: fn(&str) -> bool, seconds| {
            selected(kind)
                .find(|v| matches(&v.label.to_ascii_lowercase()))
                .or_else(|| selected(kind).next())
                .map(|view| paced(view, seconds))
                .into_iter()
                .collect()
        };
        filter.views = match step.as_str() {
            "rcx" => choose("rcx", |label| label.contains("typ"), 3.5),
            "sta" => {
                let mut corners: Vec<_> = selected("timing").collect();
                corners.sort_by_key(|v| {
                    let name = v.label.to_ascii_lowercase();
                    if name.contains("typ") {
                        0
                    } else if name.contains("min") {
                        1
                    } else {
                        2
                    }
                });
                if let Some(hold) = corners
                    .iter()
                    .position(|v| v.label.to_ascii_lowercase().contains("min"))
                {
                    if hold > 1 {
                        corners.swap(1, hold);
                    }
                }
                corners.into_iter().take(2).map(|v| paced(v, 4.5)).collect()
            }
            "poweranalysis" => choose("power", |label| label.contains("total power"), 3.5),
            "emir" => ["VDD", "VSS"]
                .into_iter()
                .filter_map(|rail| {
                    selected("ir")
                        .find(|v| {
                            v.label
                                .split_once('·')
                                .is_some_and(|(name, _)| name.trim().eq_ignore_ascii_case(rail))
                        })
                        .map(|v| paced(v, 3.5))
                })
                .collect(),
            "drc" if filter.gate.is_some() => {
                filter.hold = 0.0;
                selected("drc").take(1).map(|v| paced(v, 4.5)).collect()
            }
            _ => filter.views,
        };
        if step == "placement" && maps.len() != 0 {
            filter.map = Some(
                maps.labels()
                    .position(|label| {
                        let label = label.to_ascii_lowercase();
                        label.contains("density") || label.contains("congestion")
                    })
                    .unwrap_or(0),
            );
        }
    }

    let shared = manifest.geometry_detail.as_deref() == Some("shared_geometry");
    let mut clips: Vec<_> = inspect
        .clips
        .iter()
        .filter_map(|clip| {
            if compact || (shared && clip.kind == Kind::Hold) {
                return None;
            }
            let mut clip = clip.clone();
            clip.end = (clip.end - clip.start).min(match clip.kind {
                Kind::Reveal => 2.0,
                Kind::Filler { .. } => 2.4,
                _ => f64::INFINITY,
            });
            Some(clip)
        })
        .collect();
    if !manifest.diagnostic_only {
        pace_process(&step, &manifest.frames, &mut clips);
    }
    let mut plan = StepPlan::assemble(clips, &manifest.frames, 0, manifest.attempt_id.clone());
    plan.seconds = plan.process_seconds
        + filter.hold
        + filter.map.map_or(0.0, |_| MAP_SECONDS)
        + filter.views.iter().map(|v| v.seconds).sum::<f64>();
    plan.cinema = Some(filter);
    plan
}

// Keep every physical change in the playback clock. Longer recordings give
// individual process samples less time, while the main visual beats keep room.
fn pace_process(
    step: &str,
    frames: &[chipgeom_format::replay::Frame],
    clips: &mut [super::plan::Clip],
) {
    let budget = match step {
        "prefloorplan" => 3.0,
        "postfloorplan" => 5.25,
        "preplace" => 1.75,
        "placement" => 6.0,
        "diffsizing" => 2.5,
        "cts" => 2.4,
        "legalization" => 3.0,
        "timingoptimization" => 5.6,
        "routing" => 6.3,
        _ => return,
    };
    let reserved = |clip: &super::plan::Clip| {
        let keyframe: f64 = match frames[clip.frame].phase.as_str() {
            "pdn_complete" | "clock_instantiation_committed" | "final_sizing_applied" => 1.1,
            "detailed_route_final" => 0.75,
            _ => 0.0,
        };
        clip.end.min(match clip.kind {
            Kind::Motion | Kind::Filler { .. } => clip.end,
            Kind::Reveal => keyframe.max(0.20),
            Kind::Hold => keyframe.max(0.02),
        })
    };
    let total: f64 = clips.iter().map(|clip| clip.end).sum();
    if total <= budget {
        return;
    }
    let floor: f64 = clips.iter().map(reserved).sum();
    let scale = ((budget - floor) / (total - floor).max(f64::EPSILON)).max(0.0);
    for clip in clips {
        let keep = reserved(clip);
        clip.end = keep + (clip.end - keep) * scale;
    }
}

fn steps_proven(views: &[ViewClip]) -> bool {
    let mut formal = views.iter().filter(|v| v.kind == "formal").peekable();
    formal.peek().is_some() && formal.all(|v| v.proven)
}

fn paced(view: &ViewClip, seconds: f64) -> ViewClip {
    ViewClip {
        seconds,
        ..view.clone()
    }
}

fn no_hard_macros(record: &Recording) -> bool {
    let mut scene = chipgeom_format::replay::Scene::default();
    for index in 0..record.manifest.frames.len() {
        let before = scene.objects.clone();
        if record
            .delta(index)
            .and_then(|delta| scene.apply(delta).map_err(anyhow::Error::msg))
            .is_err()
            || (index > 0 && scene.objects != before)
            || scene.objects.values().any(|object| object.kind == "macro")
        {
            return false;
        }
    }
    true
}

impl StepPlan {
    pub(super) fn result_hold(&self) -> f64 {
        self.cinema
            .as_ref()
            .map_or(super::plan::RESULT_SECONDS, |filter| filter.hold)
    }

    pub(super) fn swap_mode(&mut self) {
        if let Some(mut alternate) = self.alternate.take() {
            std::mem::swap(self, &mut alternate);
            self.alternate = Some(alternate);
        }
    }
}

impl ReplayApp {
    pub(super) fn set_playback_mode(&mut self, mode: PlaybackMode) {
        if self.playback_mode == mode {
            return;
        }
        self.playback_mode = mode;
        if self.plans.is_empty() {
            return;
        }
        let old = &self.plans[self.step];
        let local = self.position - self.starts[self.step];
        let frame = self
            .pending
            .map(|(_, frame, _)| frame)
            .or_else(|| self.recording.as_ref().and_then(|r| r.scene.revision));
        let source = frame.filter(|_| self.camera_exact && !self.completion_node_selected);
        let completed = self.completion_node_selected;
        let fraction = if self.complete {
            (local - old.process_seconds) / (old.seconds - old.process_seconds).max(f64::EPSILON)
        } else {
            old.clip_at(local).map_or(0.0, |i| {
                let clip = &old.clips[i];
                (local - clip.start) / (clip.end - clip.start)
            })
        }
        .clamp(0.0, 1.0);
        for plan in &mut self.plans {
            plan.swap_mode();
        }
        self.rebuild_timeline();
        let new = &self.plans[self.step];
        let offset = if self.complete {
            new.process_seconds + fraction * (new.seconds - new.process_seconds)
        } else {
            let end = frame.and_then(|i| new.display_at_frame(i)).unwrap_or(0.0);
            new.clips
                .iter()
                .find(|clip| Some(clip.frame) == frame)
                .map_or(end, |clip| clip.start + fraction * (clip.end - clip.start))
        };
        self.invalidate_prefetch();
        self.pending = None;
        self.active_clip = None;
        let seconds = self.starts[self.step] + offset;
        if let Some(frame) = source {
            self.select_node_frame(self.step, seconds, Some((0.0, Some(frame))));
        } else {
            self.select(self.step, seconds, completed);
        }
        self.tick = std::time::Instant::now();
    }

    pub(super) fn rebuild_timeline(&mut self) {
        self.total = 0.0;
        for (start, plan) in self.starts.iter_mut().zip(&self.plans) {
            *start = self.total;
            self.total += plan.seconds;
        }
    }
}
