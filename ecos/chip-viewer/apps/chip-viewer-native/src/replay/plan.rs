//! Display-time clips derived from real changes; never rewrites capture timestamps.
use crate::replay::data::{Catalog, Recording};
use crate::replay::maps::ReplayMaps;
use anyhow::Result;
use chip_view_backend::replay_frames::{compatible_motion_frames, compatible_motion_objects};
use chip_view_backend::replay_reveal::group;
use chipgeom_format::replay::{Delta, Frame, Scene};
use std::collections::BTreeMap;
use std::sync::mpsc::{self, Receiver};

pub const RESULT_SECONDS: f64 = 2.0;
pub const MAP_SECONDS: f64 = 2.0;
const FILLER_SECONDS: f64 = 4.0;
// Captured clip hints control on-screen pacing. Reject implausible durations
// before using them in timeline arithmetic or accumulating multiple clips.
const MAX_CLIP_SECONDS: f64 = 3600.0;

pub use chip_view_backend::replay_frames::Kind;

#[derive(Clone, Debug, PartialEq)]
pub struct Clip {
    pub frame: usize,
    pub start: f64,
    pub end: f64,
    pub kind: Kind,
}

pub struct StepPlan {
    pub clips: Vec<Clip>,
    pub process_seconds: f64,
    pub seconds: f64,
    pub geometry_manifest: Option<std::path::PathBuf>,
    pub attempt_id: Option<String>,
    pub(super) publication: Option<chip_view_backend::replay_frames::ReplayPublication>,
    pub error: String,
    pub(super) cinema: Option<super::cinema::Filter>,
    pub(super) alternate: Option<Box<Self>>,
    frame_ends: Vec<f64>,
    source_ns: Vec<u64>,
    subflow_starts: BTreeMap<String, f64>,
}

impl StepPlan {
    pub fn unavailable(error: String) -> Self {
        Self {
            clips: Vec::new(),
            process_seconds: 0.0,
            seconds: RESULT_SECONDS,
            geometry_manifest: None,
            attempt_id: None,
            publication: None,
            error,
            cinema: None,
            alternate: None,
            frame_ends: Vec::new(),
            source_ns: Vec::new(),
            subflow_starts: BTreeMap::new(),
        }
    }

    #[cfg(test)]
    pub fn build(recording: &Recording, maps: usize) -> Result<Self> {
        Self::build_with_progress(recording, maps, |_, _| {})
    }

    fn build_with_progress(
        recording: &Recording,
        maps: usize,
        progress: impl Fn(usize, usize),
    ) -> Result<Self> {
        let frames = &recording.manifest.frames;
        let summaries = frames
            .iter()
            .enumerate()
            .map(|(i, frame)| {
                let kind = match frame.clip_kind.as_deref()? {
                    "hold" => Kind::Hold,
                    "motion" => Kind::Motion,
                    // Older summaries predate motion during legalization and refinement.
                    "reveal" if i > 0 && compatible_motion_frames(&frames[i - 1], frame) => {
                        Kind::Motion
                    }
                    "reveal" => Kind::Reveal,
                    "filler" => Kind::Filler { first: i },
                    _ => return None,
                };
                let seconds = frame
                    .clip_seconds
                    .filter(|s| (0.0..=MAX_CLIP_SECONDS).contains(s))?;
                let seconds =
                    if kind == Kind::Motion && frame.clip_kind.as_deref() == Some("reveal") {
                        seconds.min(1.5)
                    } else {
                        seconds
                    };
                Some((kind, seconds))
            })
            .collect::<Option<Vec<_>>>();
        let mut scene = Scene::default();
        let mut clips: Vec<Clip> = Vec::new();
        for (i, frame) in frames.iter().enumerate() {
            progress(i, frames.len());
            let (mut kind, mut seconds) = if let Some(items) = &summaries {
                items[i]
            } else {
                let (delta, _) = recording.scene_delta(i, &|| true)?;
                let clip = classify(&scene, &delta, frames, i);
                chip_view_backend::replay_frames::apply_delta(&mut scene, delta)?;
                clip
            };
            // Older captures include RCX's helper events used to measure the
            // final clock tree. Apply their deltas, but give them no filler clip.
            if recording.manifest.step.eq_ignore_ascii_case("filler")
                && frame.subflow.eq_ignore_ascii_case("run rcx")
            {
                continue;
            }
            if frame.phase == "filler_row" {
                if let Some(clip) = clips.last_mut().filter(|clip| {
                    matches!(clip.kind, Kind::Filler { .. })
                        && frames[clip.frame].subflow == frame.subflow
                        && frames[clip.frame + 1..i]
                            .iter()
                            .all(|f| f.phase == "filler_row" && f.subflow == frame.subflow)
                }) {
                    clip.frame = i;
                    clip.end = (clip.end + seconds).min(FILLER_SECONDS);
                    continue;
                }
                kind = Kind::Filler { first: i };
                seconds = seconds.min(FILLER_SECONDS);
            }
            if seconds > 0.0 {
                clips.push(Clip {
                    frame: i,
                    start: 0.0,
                    end: seconds,
                    kind,
                });
            }
        }
        recording.check_current()?;
        let mut plan = Self::assemble(clips, frames, maps, recording.manifest.attempt_id.clone());
        plan.publication = Some(recording.publication);
        Ok(plan)
    }

    pub(super) fn assemble(
        mut clips: Vec<Clip>,
        frames: &[Frame],
        maps: usize,
        attempt: String,
    ) -> Self {
        let mut duration = 0.0;
        for clip in &mut clips {
            if !(0.0..=MAX_CLIP_SECONDS).contains(&clip.end) {
                return Self::unavailable("Invalid Replay clip duration".into());
            }
            clip.start = duration;
            duration += clip.end;
            clip.end = duration;
        }
        let seconds = duration + RESULT_SECONDS + maps as f64 * MAP_SECONDS;
        if !seconds.is_finite() {
            return Self::unavailable("Invalid Replay timeline duration".into());
        }
        let mut frame_ends = vec![0.0; frames.len()];
        let mut cursor = 0;
        let mut last = 0.0;
        for (i, value) in frame_ends.iter_mut().enumerate() {
            if let Some(clip) = clips.get(cursor) {
                if let Kind::Filler { first } = clip.kind {
                    if i >= first {
                        // Keep exact source-frame nodes addressable within the batch.
                        last = clip.start
                            + (clip.end - clip.start) * (i - first + 1) as f64
                                / (clip.frame - first + 1) as f64;
                    }
                }
            }
            if clips.get(cursor).is_some_and(|clip| clip.frame == i) {
                last = clips[cursor].end;
                cursor += 1;
            }
            *value = last;
        }
        let mut subflow_starts = BTreeMap::new();
        for (i, frame) in frames.iter().enumerate() {
            subflow_starts
                .entry(frame.subflow.clone())
                .or_insert_with(|| {
                    i.checked_sub(1)
                        .map_or(0.0, |previous| frame_ends[previous])
                });
        }
        Self {
            clips,
            process_seconds: duration,
            seconds,
            geometry_manifest: None,
            attempt_id: Some(attempt),
            publication: None,
            error: String::new(),
            cinema: None,
            alternate: None,
            frame_ends,
            source_ns: frames.iter().map(|frame| frame.elapsed_ns).collect(),
            subflow_starts,
        }
    }

    pub(super) fn final_frame(&self) -> Option<usize> {
        self.source_ns.len().checked_sub(1)
    }

    pub fn clip_at(&self, seconds: f64) -> Option<usize> {
        let index = self.clips.partition_point(|clip| clip.end <= seconds);
        (index < self.clips.len()).then_some(index)
    }

    /// Source markers retain exact frame selection, including frames inside a batch.
    pub fn display_at_frame(&self, frame: usize) -> Option<f64> {
        self.frame_ends.get(frame).copied()
    }

    pub fn subflow_start(&self, label: &str) -> Option<f64> {
        let name = label.split_once(" · ").map_or(label, |(name, _)| name);
        self.subflow_starts.get(name).copied()
    }

    pub fn display_at_source(&self, seconds: f64) -> f64 {
        self.frame_at_source(seconds)
            .map_or(0.0, |i| self.frame_ends[i])
    }

    pub fn frame_at_source(&self, seconds: f64) -> Option<usize> {
        let ns = (seconds * 1e9).round();
        self.source_ns
            .partition_point(|time| *time as f64 <= ns)
            .checked_sub(1)
    }
}

fn classify(scene: &Scene, delta: &Delta, frames: &[Frame], i: usize) -> (Kind, f64) {
    let frame = &frames[i];
    if i == 0 && frame.state_domain == "native_input" {
        return (Kind::Hold, 0.35);
    }
    let removed = delta.remove.iter().any(|id| scene.objects.contains_key(id))
        || (delta.checkpoint
            && scene
                .objects
                .keys()
                .any(|id| !delta.upsert.contains_key(id)));
    let placement_move = i > 0 && compatible_motion_frames(&frames[i - 1], frame);
    let mut motion = false;
    let mut groups = BTreeMap::new();
    let mut largest_move = 0.0_f64;
    for (id, object) in delta.upsert.iter() {
        let old = scene.objects.get(id);
        if old == Some(object) {
            continue;
        }
        motion |= placement_move
            && old.is_some_and(|old| {
                old.bbox != object.bbox && compatible_motion_objects(old, object)
            });
        if let Some(old) = old {
            let dx = (i128::from(object.bbox[0]) - i128::from(old.bbox[0])) as f64;
            let dy = (i128::from(object.bbox[1]) - i128::from(old.bbox[1])) as f64;
            largest_move = largest_move.max(dx.hypot(dy));
        }
        if let Some(key) = group(object) {
            *groups.entry(key).or_insert(0usize) += 1;
        }
    }
    for (id, [dx, dy]) in &delta.translate {
        if let Some(object) = scene.objects.get(id) {
            motion |=
                placement_move && [*dx, *dy] != [0, 0] && compatible_motion_objects(object, object);
            largest_move = largest_move.max((*dx as f64).hypot(*dy as f64));
            if let Some(key) = group(object) {
                *groups.entry(key).or_insert(0usize) += 1;
            }
        }
    }
    if !groups.is_empty() || removed {
        if motion {
            let extent = scene.objects.get("die").map_or(1.0, |die| {
                ((i128::from(die.bbox[2]) - i128::from(die.bbox[0])) as f64)
                    .hypot((i128::from(die.bbox[3]) - i128::from(die.bbox[1])) as f64)
                    .max(1.0)
            });
            return (
                Kind::Motion,
                (0.3 + (largest_move / extent).sqrt() * 2.0).clamp(0.3, 1.2),
            );
        }
        let seconds = groups
            .values()
            .map(|n| if *n > 1 { 1.1 } else { 0.6 })
            .sum::<f64>();
        return (Kind::Reveal, seconds.clamp(0.6, 6.0));
    }
    let boundary =
        i == 0 || frames[i - 1].subflow != frame.subflow || frames[i - 1].phase != frame.phase;
    let metrics = i > 0 && frames[i - 1].metrics != frame.metrics;
    if metrics {
        (Kind::Hold, 0.5)
    } else if boundary {
        (Kind::Hold, 0.25)
    } else {
        (Kind::Hold, 0.0)
    }
}

/// Read and compare frames off the UI thread. Only compact plans cross back.
pub fn prepare(catalog: &Catalog, progress: super::loading::Progress) -> Receiver<Vec<StepPlan>> {
    let (sender, receiver) = mpsc::channel();
    let workspace = catalog.workspace.clone();
    let paths = catalog
        .steps
        .iter()
        .map(|step| (step.name.clone(), step.manifest.clone()))
        .collect::<Vec<_>>();
    std::thread::spawn(move || {
        let count = paths.len();
        let prepare_step = |index: usize| {
            let (name, path) = &paths[index];
            let progress = progress.preparing(index, count, name);
            let Some(path) = path else {
                return StepPlan::unavailable(String::new());
            };
            let result = (|| -> Result<StepPlan> {
                let recording = Recording::open(&workspace, path)?;
                let _verification = recording.cache_verified_geometry();
                progress.phase("Reading layer and map catalogs");
                let geometry = recording.catalog_geometry()?;
                let mut maps = ReplayMaps::from_catalog(&recording, geometry.as_ref())?;
                if matches!(
                    super::step_kind(&recording.manifest.step).as_str(),
                    "placement" | "diffsizing" | "cts"
                ) {
                    maps.preload(|| true);
                }
                let mut plan =
                    StepPlan::build_with_progress(&recording, maps.len(), |frame, frames| {
                        progress.frame(frame, frames)
                    })?;
                progress.phase("Preparing result views");
                let views = super::analysis_data::catalog(&recording, geometry.as_ref())?;
                plan.seconds += views.iter().map(|view| view.seconds).sum::<f64>();
                plan.alternate = Some(Box::new(super::cinema::curate_step(
                    &recording, &plan, &maps, &views,
                )));
                recording.check_current()?;
                plan.geometry_manifest = geometry.map(|catalog| catalog.path);
                if let Some(alternate) = &mut plan.alternate {
                    alternate.geometry_manifest = plan.geometry_manifest.clone();
                }
                Ok(plan)
            })();
            result.unwrap_or_else(|error| StepPlan::unavailable(error.to_string()))
        };
        let workers = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(16)
            .min(count);
        let next = std::sync::atomic::AtomicUsize::new(0);
        let plans = (0..count)
            .map(|_| std::sync::OnceLock::new())
            .collect::<Vec<_>>();
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(slot) = plans.get(index) else { break };
                    slot.get_or_init(|| prepare_step(index));
                });
            }
        });
        let plans = plans
            .into_iter()
            .enumerate()
            .map(|(index, (name, path))| {
                progress.step(index, count, &name);
                let Some(path) = path else {
                    return StepPlan::unavailable(String::new());
                };
                let result = (|| -> Result<StepPlan> {
                    let recording = Recording::open(&workspace, &path)?;
                    let _verification = recording.cache_verified_geometry();
                    progress.phase("Reading layer and map catalogs");
                    let mut maps = ReplayMaps::from_record(&recording)?;
                    if matches!(
                        super::step_kind(&recording.manifest.step).as_str(),
                        "placement" | "diffsizing" | "cts"
                    ) {
                        maps.preload(|| true);
                    }
                    let mut plan =
                        StepPlan::build_with_progress(&recording, maps.len(), |frame, frames| {
                            progress.frame(frame, frames)
                        })?;
                    progress.phase("Preparing result views");
                    let views = super::analysis_data::catalog(&recording)?;
                    plan.seconds += views.iter().map(|view| view.seconds).sum::<f64>();
                    plan.alternate = Some(Box::new(super::cinema::curate_step(
                        &recording, &plan, &maps, &views,
                    )));
                    recording.check_current()?;
                    Ok(plan)
                })();
                result.unwrap_or_else(|error| StepPlan::unavailable(error.to_string()))
            })
            .collect();
        progress.phase("Loading the first layout");
        let _ = sender.send(plans);
    });
    receiver
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::data::{read, tests::Fixture};
    use serde_json::json;

    #[test]
    fn assembling_extreme_clips_reports_an_unavailable_timeline() {
        let fixture = Fixture::new();
        let record = fixture.open();
        let clips = (0..2)
            .map(|frame| Clip {
                frame,
                start: 0.0,
                end: 1e308,
                kind: Kind::Hold,
            })
            .collect();
        let plan = StepPlan::assemble(clips, &record.manifest.frames, 0, "a".into());
        assert!(plan.clips.is_empty());
        assert_eq!((plan.process_seconds, plan.seconds), (0.0, RESULT_SECONDS));
        assert_eq!(plan.error, "Invalid Replay clip duration");
    }

    #[test]
    fn manifest_plan_matches_fallback_without_delta_files() {
        let fixture = Fixture::new();
        let mut record = fixture.open();
        record.manifest.step = "filler".into();
        record.manifest.frames[0].subflow = "run rcx".into();
        for frame in &mut record.manifest.frames[1..] {
            frame.phase = "filler_row".into();
        }
        let legacy = StepPlan::build(&record, 1).unwrap();
        assert_eq!(legacy.clips.len(), 1);
        assert_eq!(legacy.clips[0].kind, Kind::Filler { first: 1 });
        let mut scene = Scene::default();
        for i in 0..3 {
            let delta = record.delta(i).unwrap();
            let (_, seconds) = classify(&scene, &delta, &record.manifest.frames, i);
            scene.apply(delta).unwrap();
            record.manifest.frames[i].clip_kind =
                Some(if i == 0 { "hold" } else { "filler" }.into());
            record.manifest.frames[i].clip_seconds = Some(seconds);
            record.manifest.frames[i].path = "absent".into();
        }
        // Use a fresh Recording so that its delta and anchor caches are empty.
        let mut fresh = fixture.open();
        fresh.manifest = record.manifest;
        let plan = StepPlan::build(&fresh, 1).unwrap();
        assert_eq!(plan.clips, legacy.clips);
        assert_eq!(plan.frame_ends, legacy.frame_ends);
        assert_eq!(plan.seconds, legacy.seconds);
        fresh.manifest.frames[2].clip_seconds = Some(-1.0);
        assert!(StepPlan::build(&fresh, 1).is_err());
    }

    #[test]
    fn malformed_hints_fall_back_for_the_entire_step() {
        let f = Fixture::new();
        let path = "attempts/a/manifest.json";
        let mut manifest: serde_json::Value = read(&f.0.join(path)).unwrap();
        for frame in manifest["frames"].as_array_mut().unwrap() {
            frame["clip_kind"] = json!("hold");
            frame["clip_seconds"] = json!(100);
        }
        let legacy = StepPlan::build(&f.open(), 0).unwrap();
        for (kind, seconds) in [
            (json!(5), json!(10)),
            (json!("hold"), json!("typo")),
            (json!("other"), json!(10)),
            (json!("hold"), json!(1e308)),
        ] {
            manifest["frames"][2]["clip_kind"] = kind;
            manifest["frames"][2]["clip_seconds"] = seconds;
            f.write(path, manifest.clone());
            assert_eq!(StepPlan::build(&f.open(), 0).unwrap().clips, legacy.clips);
        }
    }

    #[test]
    fn filler_skips_auxiliary_rcx_clips_but_keeps_final_geometry_and_source_nodes() {
        let fixture = Fixture::new();
        let mut record = fixture.open();
        record.manifest.step = "filler".into();
        record.manifest.frames[1].subflow = "run rcx".into();
        let plan = StepPlan::build(&record, 0).unwrap();
        assert!(!plan.clips.iter().any(|clip| clip.frame == 1));
        assert_eq!(plan.display_at_frame(1), plan.display_at_frame(0));
        assert_eq!(plan.clips.last().unwrap().frame, 2);
        record.seek_frame(2).unwrap();
        assert_eq!(record.scene.objects["inst:a"].bbox, [20, 0, 25, 5]);
        record.manifest.step = "RCX".into();
        assert!(StepPlan::build(&record, 0)
            .unwrap()
            .clips
            .iter()
            .any(|clip| clip.frame == 1));
    }

    #[test]
    fn idle_execution_time_does_not_change_display_and_final_delta_has_a_clip() {
        let fixture = Fixture::new();
        let ordinary = StepPlan::build(&fixture.open(), 0).unwrap();
        let mut manifest: serde_json::Value =
            read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
        for (i, frame) in manifest["frames"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .enumerate()
        {
            frame["elapsed_ns"] = json!(i as u64 * 600_000_000_000);
        }
        manifest["duration_ns"] = json!(3_600_000_000_000u64);
        fixture.write("attempts/a/manifest.json", manifest);
        let slow = StepPlan::build(&fixture.open(), 2).unwrap();
        assert_eq!(ordinary.process_seconds, slow.process_seconds);
        assert_eq!(
            slow.seconds,
            slow.process_seconds + RESULT_SECONDS + 2.0 * MAP_SECONDS
        );
        let last = slow.clips.last().unwrap();
        assert_eq!((last.frame, last.kind), (2, Kind::Reveal));
        assert_eq!(slow.clip_at(last.start), Some(slow.clips.len() - 1));
        assert_eq!(slow.clip_at(slow.process_seconds), None);
        assert_eq!(slow.display_at_source(600.0), slow.clips[1].end);
    }

    #[test]
    fn repeated_checkpoints_collapse_but_metric_and_subflow_changes_survive() {
        let fixture = Fixture::new();
        let mut manifest: serde_json::Value =
            read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
        let baseline: serde_json::Value =
            read(&fixture.0.join("attempts/a/frames/0.json")).unwrap();
        for i in 1..3 {
            let mut delta = baseline.clone();
            delta["sequence"] = json!(i);
            fixture.write(&format!("attempts/a/frames/{i}.json"), delta);
            manifest["frames"][i]["checkpoint"] = json!(true);
        }
        fixture.write("attempts/a/manifest.json", manifest.clone());
        let same = StepPlan::build(&fixture.open(), 0).unwrap();
        assert_eq!(same.clips.len(), 1);
        assert_eq!(same.display_at_source(1.0), same.display_at_source(2.0));
        manifest["frames"][1]["metrics"] = json!({"overflow": 0.1});
        manifest["frames"][2]["metrics"] = json!({"overflow": 0.1});
        manifest["frames"][2]["subflow"] = json!("analysis");
        fixture.write("attempts/a/manifest.json", manifest);
        let changed = StepPlan::build(&fixture.open(), 0).unwrap();
        assert_eq!(
            changed
                .clips
                .iter()
                .map(|clip| (clip.frame, clip.kind))
                .collect::<Vec<_>>(),
            vec![(0, Kind::Reveal), (1, Kind::Hold), (2, Kind::Hold)]
        );
    }

    #[test]
    fn dense_motion_keeps_each_captured_transition_legible() {
        let frames = (0..100)
            .map(|i| {
                serde_json::from_value(json!({
            "sequence":i,"elapsed_ns":i,"phase":"pre_optimizer_step",
            "subflow":"placement","state_domain":"algorithm_state","path":"x","checkpoint":false
        })).unwrap()
            })
            .collect::<Vec<Frame>>();
        let clips = (0..100)
            .map(|i| Clip {
                frame: i,
                start: 0.0,
                end: 0.3,
                kind: Kind::Motion,
            })
            .collect();
        let plan = StepPlan::assemble(clips, &frames, 0, "a".into());
        assert_eq!(plan.clips.len(), 100);
        assert!((plan.process_seconds - 30.0).abs() < 1e-9);
        assert_eq!(plan.frame_at_source(0.000000099), Some(99));
    }

    #[test]
    fn deletion_and_layer_only_changes_are_visible() {
        let fixture = Fixture::new();
        fixture.write(
            "attempts/a/frames/1.json",
            json!({
                "sequence":1,"base_revision":0,"checkpoint":false,
                "upsert":{},"remove":["inst:a"],"touched":[]
            }),
        );
        let plan = StepPlan::build(&fixture.open(), 0).unwrap();
        assert_eq!(plan.clips[1].kind, Kind::Reveal);
        fixture.write(
            "attempts/a/frames/1.json",
            json!({
                "sequence":1,"base_revision":0,"checkpoint":false,
                "upsert":{"inst:a":{"kind":"instance","bbox":[0,0,5,5],"layer":"2"}},
                "remove":[],"touched":["inst:a"]
            }),
        );
        let plan = StepPlan::build(&fixture.open(), 0).unwrap();
        assert_eq!(plan.clips[1].kind, Kind::Reveal);
    }

    #[test]
    fn preparation_preserves_catalog_order_including_missing_and_invalid_steps() {
        use crate::replay::data::Step;
        let fixture = Fixture::new();
        let catalog = Catalog {
            schema: String::new(),
            workspace: fixture.0.clone(),
            steps: (0..35)
                .map(|index| Step {
                    name: index.to_string(),
                    seconds: 0.0,
                    manifest: match index % 3 {
                        0 => Some(fixture.0.join("attempts/a/manifest.json")),
                        1 => None,
                        _ => Some(fixture.0.join("absent")),
                    },
                    reason: String::new(),
                    metrics: vec![],
                    nodes: vec![],
                })
                .collect(),
        };
        let plans = prepare(&catalog, Default::default()).recv().unwrap();
        assert_eq!(plans.len(), catalog.steps.len());
        for (index, plan) in plans.iter().enumerate() {
            let expected = match index % 3 {
                0 => (Some("a"), true, true),
                1 => (None, true, false),
                _ => (None, false, false),
            };
            assert_eq!(
                (
                    plan.attempt_id.as_deref(),
                    plan.error.is_empty(),
                    plan.alternate.is_some()
                ),
                expected
            );
        }
    }
}
