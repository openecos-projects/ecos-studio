//! The showcase clock is derived from the same clips and result catalogs as Inspect.
use super::{
    analysis_data::ViewClip,
    data::Recording,
    maps::ReplayMaps,
    plan::{Kind, StepPlan},
    ReplayApp,
};

const RESULT_SECONDS: f64 = 1.4;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PlaybackMode {
    #[default]
    Cinema,
    Inspect,
}

#[derive(Clone, Debug)]
pub(super) struct MapClip {
    pub index: usize,
    pub label: String,
    pub seconds: f64,
}

pub(super) struct Filter {
    pub hold: f64,
    pub maps: Vec<MapClip>,
    pub views: Vec<ViewClip>,
    pub milestone: Option<&'static str>,
    pub gate: Option<&'static str>,
}

impl Filter {
    pub(super) fn map_seconds(&self) -> f64 {
        self.maps.iter().map(|clip| clip.seconds).sum()
    }

    pub fn view_offset(&self, kind: &str, label: &str) -> Option<f64> {
        let mut offset = self.map_seconds();
        for clip in &self.views {
            if clip.kind == kind && clip.label == label {
                return Some(offset);
            }
            offset += clip.seconds;
        }
        None
    }

    pub fn view_duration(&self, kind: &str, label: &str) -> Option<f64> {
        self.views
            .iter()
            .find(|clip| clip.kind == kind && clip.label == label)
            .map(|clip| clip.seconds)
    }

    pub fn select(
        &self,
        position: f64,
        start: f64,
        maps: &mut ReplayMaps,
        analysis: &mut super::analysis::ReplayAnalysis,
    ) {
        let mut offset = 0.0;
        if position >= start {
            for (index, clip) in self.maps.iter().enumerate() {
                let end = offset + clip.seconds;
                if position < start + end || (self.views.is_empty() && index + 1 == self.maps.len())
                {
                    // A seek into a blend uses the preceding clip, even if it was never drawn.
                    if maps.selected != Some(clip.index) {
                        if let Some(previous) = index.checked_sub(1).map(|i| &self.maps[i]) {
                            maps.select_morph(previous.index, previous.seconds);
                        } else {
                            maps.clear_selection();
                        }
                    }
                    maps.select_morph(clip.index, position - (start + offset));
                    return;
                }
                offset = end;
            }
        }
        maps.clear_selection();
        if position < start {
            return;
        }
        // Compare absolute boundaries so seeking to a clip's offset selects it
        // even when subtracting the stage start would round just below it.
        for (index, clip) in self.views.iter().enumerate() {
            let end = offset + clip.seconds;
            if position < start + end || index + 1 == self.views.len() {
                let previous = index.checked_sub(1).map(|i| &self.views[i]);
                analysis.select_clip(clip, previous, position - (start + offset));
                break;
            }
            offset = end;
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
        hold: match step.as_str() {
            "cts" => 2.6,
            "filler" => 2.8,
            _ => RESULT_SECONDS,
        },
        maps: Vec::new(),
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
        let ordered = |kind, priority: fn(&str) -> u8, pace: fn(usize) -> f64| {
            let mut views: Vec<_> = selected(kind).collect();
            views.sort_by_key(|view| priority(&view.label));
            let seconds = pace(views.len());
            views.into_iter().map(|view| paced(view, seconds)).collect()
        };
        filter.views = match step.as_str() {
            "rcx" => ordered(
                "rcx",
                |label| u8::from(corner_priority(label) != 0),
                |count| if count > 4 { 2.0 } else { 2.8 },
            ),
            "sta" => ordered(
                "timing",
                corner_priority,
                |count| {
                    if count > 6 {
                        2.5
                    } else {
                        3.0
                    }
                },
            ),
            "poweranalysis" => ordered("power", power_priority, |_| 2.5),
            "emir" => ordered("ir", rail_priority, |_| 3.5),
            "drc" if filter.gate.is_some() => {
                filter.hold = 0.0;
                selected("drc").take(1).map(|v| paced(v, 4.5)).collect()
            }
            _ => filter.views,
        };
        filter.maps = map_reel(&step, maps);
    }

    let shared = manifest.geometry_detail.as_deref() == Some("shared_geometry");
    let first_dr = manifest
        .frames
        .iter()
        .position(|f| f.phase == "detailed_route_iteration");
    let mut clips: Vec<_> = inspect
        .clips
        .iter()
        .filter_map(|clip| {
            if compact || (shared && clip.kind == Kind::Hold) {
                return None;
            }
            let mut clip = clip.clone();
            clip.end = (clip.end - clip.start).min(match clip.kind {
                Kind::Reveal
                    if step == "routing"
                        && (Some(clip.frame) == first_dr
                            || matches!(
                                manifest.frames[clip.frame].phase.as_str(),
                                "patternRoute" | "track_assignment_complete"
                            )) =>
                {
                    3.0
                }
                Kind::Reveal => 2.0,
                Kind::Motion if step == "placement" => 1.5,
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
        + filter.map_seconds()
        + filter.views.iter().map(|v| v.seconds).sum::<f64>();
    plan.cinema = Some(filter);
    plan.publication = inspect.publication;
    plan
}

fn map_reel(step: &str, maps: &ReplayMaps) -> Vec<MapClip> {
    if !matches!(step, "placement" | "diffsizing" | "cts") {
        return Vec::new();
    }
    let mut ordered: Vec<_> = maps
        .labels()
        .enumerate()
        .filter(|&(index, _)| maps.is_non_empty(index))
        .map(|(index, label)| (map_family_order(label), index, label))
        .collect();
    ordered.sort_by_key(|&(order, ..)| order);

    let seconds = if step == "placement" {
        if ordered.len() > 30 {
            (11.5 / ordered.len() as f64).clamp(0.35, 0.55)
        } else {
            0.55
        }
    } else {
        // The shorter sizing/CTS reel covers these five map families.
        ordered.retain(|&((family, _), ..)| matches!(family, 0 | 1 | 3 | 4 | 5));
        ordered.dedup_by_key(|&mut ((family, _), ..)| family);
        0.65
    };
    ordered
        .into_iter()
        .map(|(_, index, label)| MapClip {
            index,
            label: label.into(),
            seconds,
        })
        .collect()
}

fn map_family_order(label: &str) -> (u8, u8) {
    let label = label.to_ascii_lowercase();
    let families: &[&[&str]] = &[
        &["allcell_density", "stdcell_density", "macro_density"],
        &[
            "allcell_pin_density",
            "stdcell_pin_density",
            "macro_pin_density",
        ],
        &["allnet_density", "global_net_density", "local_net_density"],
        &[
            "rudy_union",
            "rudy_horizontal",
            "rudy_vertical",
            "lut_rudy_union",
            "lut_rudy_horizontal",
            "lut_rudy_vertical",
        ],
        &[
            "egr_union_overflow",
            "egr_horizontal_overflow",
            "egr_vertical_overflow",
        ],
        &["union_margin", "horizontal_margin", "vertical_margin"],
    ];
    for (family, variants) in families.iter().enumerate() {
        // Match complete suffixes after the recorded stage prefix.
        if let Some(variant) = variants.iter().rposition(|name| {
            label == *name
                || label
                    .strip_suffix(name)
                    .is_some_and(|prefix| prefix.ends_with('_'))
        }) {
            return (family as u8, variant as u8);
        }
    }
    (6, 0)
}

fn corner_priority(label: &str) -> u8 {
    label
        .split(|c: char| !c.is_ascii_alphanumeric())
        .map(|word| match word.to_ascii_lowercase().as_str() {
            "typ" | "typical" => 0,
            "max" | "maximum" => 1,
            "min" | "minimum" => 2,
            _ => 3,
        })
        .min()
        .unwrap_or(3)
}

fn power_priority(label: &str) -> u8 {
    let label = label.to_ascii_lowercase();
    if label.contains("total power") {
        4
    } else if label.contains("internal") {
        0
    } else if label.contains("switching") {
        1
    } else if label.contains("leakage") {
        2
    } else {
        3
    }
}

fn rail_priority(label: &str) -> u8 {
    match label
        .split('·')
        .next()
        .unwrap_or(label)
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "vdd" => 0,
        "vss" => 1,
        _ => 2,
    }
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
        "placement" => 14.5,
        "diffsizing" => 4.5,
        "cts" => 2.4,
        "legalization" => 4.5,
        "timingoptimization" => 6.5,
        "routing" => 13.5,
        _ => return,
    };
    let first_dr = frames
        .iter()
        .position(|f| f.phase == "detailed_route_iteration");
    let reserved = |clip: &super::plan::Clip| {
        let phase = frames[clip.frame].phase.as_str();
        match (step, phase) {
            ("placement", "initial_working_state") => 1.1,
            ("placement" | "diffsizing" | "timingoptimization", "sizing_committed") => 1.2,
            ("placement" | "legalization", "after_legalization" | "after_detailed_placement") => {
                1.4
            }
            ("placement", "committed_database") => 0.9,
            ("routing", "patternRoute") => 2.0,
            ("routing", "track_assignment_complete") => 1.8,
            ("routing", "detailed_route_iteration") if Some(clip.frame) == first_dr => 2.6,
            ("routing", "detailed_route_iteration") => 1.3,
            ("routing", "detailed_route_final") => 0.9,
            ("routing", "committed_database") => 1.0,
            (_, "pdn_complete" | "clock_instantiation_committed" | "final_sizing_applied") => {
                clip.end.min(1.1)
            }
            _ => match clip.kind {
                Kind::Motion => 0.75,
                Kind::Filler { .. } => clip.end,
                Kind::Reveal => clip.end.min(0.20),
                Kind::Hold => clip.end.min(0.02),
            },
        }
    };
    let floor: f64 = clips.iter().map(reserved).sum();
    let flexible: f64 = clips
        .iter()
        .map(|clip| (clip.end - reserved(clip)).max(0.0))
        .sum();
    // Dense recordings can exceed the target when the milestone floors alone require it.
    let scale = ((budget - floor) / flexible.max(f64::EPSILON)).clamp(0.0, 1.0);
    for clip in clips {
        let keep = reserved(clip);
        clip.end = keep + (clip.end - keep).max(0.0) * scale;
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
            .scene_delta(index)
            .and_then(|delta| {
                chip_view_backend::replay_frames::apply_delta(&mut scene, delta)?;
                Ok(())
            })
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
            .map(|pending| pending.frame)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::data::tests::Fixture;

    #[test]
    fn shared_native_macro_prevents_empty_macro_caption() {
        let (_fixture, _, record) =
            super::super::analysis::shared_scene_tests::shared_recording(chipgeom_format::Rect32 {
                lx: 1,
                ly: 2,
                hx: 7,
                hy: 8,
            });
        assert!(!no_hard_macros(&record));
    }

    #[test]
    fn cinema_keeps_all_analysis_views_in_stable_order_with_stage_pacing() {
        let fixture = Fixture::new();
        let mut record = fixture.open();
        type Case<'a> = (&'a str, &'a str, &'a [&'a str], &'a [usize], f64, f64);
        let cases: &[Case<'_>] = &[
            (
                "sta",
                "timing",
                &["MIN_1", "MAX_1", "other1", "TYP_1", "MAX_2", "TYP_2"],
                &[3, 5, 1, 4, 0, 2],
                3.0,
                6.0,
            ),
            (
                "sta",
                "timing",
                &[
                    "MIN_1", "MAX_1", "other1", "TYP_1", "MAX_2", "other2", "MIN_2",
                ],
                &[3, 1, 4, 0, 6, 2, 5],
                2.5,
                6.0,
            ),
            (
                "rcx",
                "rcx",
                &["RCbest", "design_TYPICAL_25C", "Cworst", "RCworst"],
                &[1, 0, 2, 3],
                2.8,
                4.0,
            ),
            (
                "rcx",
                "rcx",
                &["RCbest", "design_TYPICAL_25C", "Cworst", "RCworst", "Cbest"],
                &[1, 0, 2, 3, 4],
                2.0,
                4.0,
            ),
            (
                "power_analysis",
                "power",
                &[
                    "total power [W]",
                    "other",
                    "leakage power [W]",
                    "internal power [W]",
                    "switching power [W]",
                ],
                &[3, 4, 2, 1, 0],
                2.5,
                4.0,
            ),
            (
                "emir",
                "ir",
                &[
                    "VDDA · IR drop",
                    "VSS · IR drop",
                    "VDD · IR drop",
                    "VSS_IO · IR drop",
                ],
                &[2, 1, 0, 3],
                3.5,
                4.0,
            ),
        ];
        for &(step, kind, labels, order, seconds, inspect_seconds) in cases {
            record.manifest.step = step.into();
            let inspect = StepPlan::assemble(
                Vec::new(),
                &record.manifest.frames,
                0,
                record.manifest.attempt_id.clone(),
            );
            let mut views: Vec<_> = labels
                .iter()
                .map(|label| ViewClip::new(kind, label, 0, false, 0))
                .collect();
            assert!(views.iter().all(|view| view.seconds == inspect_seconds));
            views.push(ViewClip::new("lvs", "Unrelated", 0, false, 0));
            let plan = curate_step(&record, &inspect, &ReplayMaps::default(), &views);
            let mut filter = plan.cinema.unwrap();
            assert_eq!(
                filter
                    .views
                    .iter()
                    .map(|view| (view.label.as_str(), view.seconds))
                    .collect::<Vec<_>>(),
                order
                    .iter()
                    .map(|&i| (labels[i], seconds))
                    .collect::<Vec<_>>(),
                "{step}"
            );
            assert_eq!(plan.seconds, filter.hold + seconds * order.len() as f64);
            assert_eq!(filter.view_offset(kind, labels[order[0]]), Some(0.0));
            filter.maps.push(MapClip {
                index: 0,
                label: "Density".into(),
                seconds: 0.55,
            });
            assert_eq!(
                filter.view_offset(kind, labels[order[1]]),
                Some(0.55 + seconds)
            );
            assert_eq!(filter.view_duration(kind, labels[order[1]]), Some(seconds));
            assert_eq!(filter.view_offset("lvs", "Unrelated"), None);
            assert_eq!(filter.view_duration("lvs", "Unrelated"), None);
        }
    }
}

#[cfg(test)]
#[path = "cinema_pacing_tests.rs"]
mod pacing_tests;
