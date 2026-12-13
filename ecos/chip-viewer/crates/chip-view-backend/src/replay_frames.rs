use chipgeom_format::replay::{Delta, Frame, Object, Scene};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Hold,
    Motion,
    Reveal,
    /// Consecutive filler rows share one reveal and one prepared mesh.
    Filler {
        first: usize,
    },
}

pub struct ReplayLoadRequest {
    pub step: usize,
    pub workspace: PathBuf,
    pub manifest: PathBuf,
    pub attempt: String,
    pub publication: Option<ReplayPublication>,
    pub open_stage: Option<String>,
    pub frame: usize,
    pub kind: Kind,
    pub animate: bool,
    pub results: bool,
    pub reuse_frame: bool,
    pub three_d_budget: Option<usize>,
}

struct ReplayLogRead<'a>(&'a AtomicBool);

impl ReplayLogRead<'_> {
    fn cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrefetchKey {
    step: usize,
    manifest: PathBuf,
    attempt: String,
    publication: Option<ReplayPublication>,
    frame: usize,
    kind: Kind,
    animate: bool,
    results: bool,
    three_d_budget: Option<usize>,
}

impl ReplayLoadRequest {
    pub fn expected_assets(&self) -> ReplayPreparedIdentity {
        ReplayPreparedIdentity {
            step: self.step,
            sequence: self.frame,
            has_frame: !self.reuse_frame,
            has_results: self.results,
            has_3d: !self.reuse_frame && self.three_d_budget.is_some(),
        }
    }

    pub fn prefetch_key(&self) -> PrefetchKey {
        PrefetchKey {
            step: self.step,
            manifest: self.manifest.clone(),
            attempt: self.attempt.clone(),
            publication: self.publication,
            frame: self.frame,
            kind: self.kind,
            animate: self.animate,
            results: self.results,
            three_d_budget: self.three_d_budget,
        }
    }
}

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct ReplayPublication {
        device: u64,
        inode: u64,
        size: u64,
        modified: [i64; 2],
        changed: [i64; 2],
    }

    struct ReplayCacheUpdate {
        retained: bool,
        evicted: Vec<usize>,
    }

    struct ReplayFrameIdentity {
        sequence: usize,
        elapsed_ns: u64,
        checkpoint: bool,
        committed: bool,
    }

    struct ReplayPreparedIdentity {
        step: usize,
        sequence: usize,
        has_frame: bool,
        has_results: bool,
        has_3d: bool,
    }

    struct ReplayPinPosition {
        x: i64,
        y: i64,
        valid: bool,
    }

    struct ReplayTranslation {
        bbox: [i64; 4],
        offset: [i64; 2],
        pins: Vec<ReplayPinPosition>,
        exists: bool,
        movable: bool,
        conflicting: bool,
    }

    struct ReplayMotionInput {
        start: [i64; 4],
        end: [i64; 4],
    }

    struct ReplayMotionTrail {
        slot: usize,
        speed: f32,
    }

    struct ReplayRouteShapeKey<'a> {
        kind: &'a str,
        layer: &'a str,
        net: &'a str,
        bounds: [i64; 4],
        slot: usize,
    }

    struct ReplayRouteMatches {
        before: Vec<usize>,
        after: Vec<usize>,
    }

    extern "Rust" {
        type ReplayLoadRequest;
        type ReplayLogRead<'a>;
        fn cancelled(self: &ReplayLogRead<'_>) -> bool;

        type SceneDelta<'a>;
        fn validate_bounds(self: &SceneDelta<'_>) -> bool;
        fn translation_inputs(self: &SceneDelta<'_>) -> Vec<ReplayTranslation>;
        fn replace_or_patch_objects(self: &mut SceneDelta<'_>, checkpoint: bool);
        fn translate_objects(self: &mut SceneDelta<'_>, translations: &[ReplayTranslation]);
        fn publish_change_markers(self: &mut SceneDelta<'_>, replace: bool);
        fn set_revision(self: &mut SceneDelta<'_>, sequence: usize);

        type ReplaySceneStorage;
        fn clone_scene(scene: &ReplaySceneStorage) -> Box<ReplaySceneStorage>;
        fn scene_sequence(scene: &ReplaySceneStorage) -> usize;
        type ReplaySeek<'a>;
        fn current(self: &ReplaySeek<'_>) -> bool;
        fn verify_source(self: &ReplaySeek<'_>) -> Result<()>;
        fn apply_frame(
            self: &ReplaySeek<'_>,
            scene: &mut ReplaySceneStorage,
            frame: usize,
        ) -> Result<()>;
    }

    unsafe extern "C++" {
        include!("replay_frames.h");
        fn sample_motion_trails(moves: &[ReplayMotionInput]) -> Vec<ReplayMotionTrail>;
        fn match_replay_routes(
            before: &[ReplayRouteShapeKey<'_>],
            after: &[ReplayRouteShapeKey<'_>],
        ) -> ReplayRouteMatches;
        type ReplayFrameCatalog;
        type ReplayRequestQueue;
        type ReplayWork;
        fn new_replay_request_queue() -> SharedPtr<ReplayRequestQueue>;
        fn submit(self: &ReplayRequestQueue, request: Box<ReplayLoadRequest>) -> Result<u64>;
        fn prefetch(self: &ReplayRequestQueue, request: Box<ReplayLoadRequest>);
        fn is_current(self: &ReplayRequestQueue, token: u64) -> bool;
        fn wait_for_work(self: &ReplayRequestQueue, cache_epoch: u64) -> UniquePtr<ReplayWork>;
        fn invalidate(self: &ReplayRequestQueue);
        fn close(self: &ReplayRequestQueue);
        fn is_invalidation(self: &ReplayWork) -> bool;
        fn token(self: &ReplayWork) -> u64;
        fn prefetch_epoch(self: &ReplayWork) -> u64;
        fn is_speculative(self: &ReplayWork) -> bool;
        fn take_replay_request(work: UniquePtr<ReplayWork>) -> Box<ReplayLoadRequest>;

        type ReplayCachePolicy;
        fn new_replay_cache(limit: usize, checkpoint_limit: usize) -> UniquePtr<ReplayCachePolicy>;
        fn hit(self: Pin<&mut ReplayCachePolicy>, index: usize) -> bool;
        fn retain_frame(
            self: Pin<&mut ReplayCachePolicy>,
            index: usize,
            size: usize,
            checkpoint: bool,
        ) -> ReplayCacheUpdate;

        fn open_replay_frames(
            frames: &[ReplayFrameIdentity],
            duration_ns: u64,
        ) -> Result<UniquePtr<ReplayFrameCatalog>>;
        fn validate_replay_catalog(schema: &str, durations: &[f64]) -> Result<()>;
        fn check_replay_flow(path: &[u8], step: &str, expected_state: &str) -> Result<()>;
        fn checkpoint_for(self: &ReplayFrameCatalog, frame: usize) -> Result<usize>;
        type ReplayFrameState;
        fn new_replay_frame_state(scene: Box<ReplaySceneStorage>) -> UniquePtr<ReplayFrameState>;
        fn current_scene(self: &ReplayFrameState) -> &ReplaySceneStorage;
        fn restore(
            self: Pin<&mut ReplayFrameState>,
            catalog: &ReplayFrameCatalog,
            seek: &ReplaySeek<'_>,
            target: usize,
        ) -> Result<()>;
        fn replay_publication(path: &[u8]) -> Result<ReplayPublication>;
        fn check_replay_attempt(
            pointer: &[u8],
            manifest: &[u8],
            status: &str,
            attempt: &str,
            publication: &ReplayPublication,
        ) -> Result<()>;
        fn validate_replay_prepared(
            expected: &ReplayPreparedIdentity,
            prepared: &ReplayPreparedIdentity,
            expected_attempt: &str,
            prepared_attempt: &str,
            geometry_sequence: usize,
        ) -> Result<()>;
        fn read_replay_frame_bytes(path: &[u8], gzip: bool) -> Result<UniquePtr<CxxVector<u8>>>;
        fn read_replay_gzip_log(
            path: &[u8],
            log: &ReplayLogRead<'_>,
        ) -> Result<UniquePtr<CxxVector<u8>>>;
        fn apply_replay_delta(
            scene: &mut SceneDelta<'_>,
            sequence: usize,
            base_revision: i64,
            revision: usize,
            checkpoint: bool,
            incremental: bool,
            unresolved_base: bool,
        ) -> Result<()>;
    }
}

pub(super) use ffi::{match_replay_routes, ReplayRouteShapeKey};

pub fn compatible_motion_frames(a: &Frame, b: &Frame) -> bool {
    matches!(
        (a.phase.as_str(), b.phase.as_str()),
        (
            "initial_working_state" | "pre_optimizer_step",
            "pre_optimizer_step" | "after_legalization"
        ) | ("after_legalization", "after_detailed_placement")
            | ("after_detailed_placement", "placement_end")
    ) && a.subflow == b.subflow
        && a.state_domain == "algorithm_state"
        && b.state_domain == a.state_domain
}

pub fn compatible_motion_objects(old: &Object, new: &Object) -> bool {
    matches!(new.kind.as_str(), "instance" | "macro")
        && old.kind == new.kind
        && old.master == new.master
        && old.orient == new.orient
        && old.layer == new.layer
        && i128::from(old.bbox[2]) - i128::from(old.bbox[0])
            == i128::from(new.bbox[2]) - i128::from(new.bbox[0])
        && i128::from(old.bbox[3]) - i128::from(old.bbox[1])
            == i128::from(new.bbox[3]) - i128::from(new.bbox[1])
}

/// The starting rectangles of moved instances and the subset with visible trails.
#[derive(Default)]
pub struct ReplayMotionPlan {
    pub starts: std::collections::BTreeMap<String, [i64; 4]>,
    pub trails: Vec<(String, f32)>,
}

pub fn plan_replay_motion(
    before: &Scene,
    after: &Scene,
    frames: &[Frame],
    current: &dyn Fn() -> bool,
) -> Option<ReplayMotionPlan> {
    let (Some(from), Some(to)) = (before.revision, after.revision) else {
        return Some(ReplayMotionPlan::default());
    };
    if from.checked_add(1) != Some(to)
        || !frames
            .get(from)
            .zip(frames.get(to))
            .is_some_and(|(a, b)| compatible_motion_frames(a, b))
    {
        return Some(ReplayMotionPlan::default());
    }
    let mut ids = Vec::new();
    let mut moves = Vec::new();
    for (slot, (id, new)) in after.objects.iter().enumerate() {
        if slot % 1024 == 0 && !current() {
            return None;
        }
        if !matches!(new.kind.as_str(), "instance" | "macro") {
            continue;
        }
        let Some(old) = before.objects.get(id) else {
            continue;
        };
        if old.bbox != new.bbox && compatible_motion_objects(old, new) {
            ids.push(id);
            moves.push(ffi::ReplayMotionInput {
                start: old.bbox,
                end: new.bbox,
            });
        }
    }
    let trails = ffi::sample_motion_trails(&moves);
    if !current() {
        return None;
    }
    Some(ReplayMotionPlan {
        trails: trails
            .into_iter()
            .map(|trail| (ids[trail.slot].clone(), trail.speed))
            .collect(),
        starts: ids
            .into_iter()
            .zip(moves)
            .map(|(id, item)| (id.clone(), item.start))
            .collect(),
    })
}

// Requests contain only owned Send values. The queue synchronizes both slots
// and shutdown internally, and exposes cancellation through an atomic generation.
unsafe impl Send for ffi::ReplayRequestQueue {}
unsafe impl Sync for ffi::ReplayRequestQueue {}

pub use ffi::{
    check_replay_attempt, check_replay_flow, new_replay_request_queue, open_replay_frames,
    read_replay_frame_bytes, replay_publication, validate_replay_catalog, ReplayFrameIdentity,
    ReplayPreparedIdentity, ReplayPublication, ReplayRequestQueue,
};
pub type ReplayRequestQueueHandle = cxx::SharedPtr<ReplayRequestQueue>;
pub type ReplayFrameCatalog = cxx::UniquePtr<ffi::ReplayFrameCatalog>;

pub fn read_replay_gzip_log(
    path: &[u8],
    cancel: &AtomicBool,
) -> Result<cxx::UniquePtr<cxx::CxxVector<u8>>, cxx::Exception> {
    ffi::read_replay_gzip_log(path, &ReplayLogRead(cancel))
}

pub fn take_replay_request(
    work: cxx::UniquePtr<ffi::ReplayWork>,
) -> Option<Box<ReplayLoadRequest>> {
    if work.is_null() || work.is_invalidation() {
        return None;
    }
    Some(ffi::take_replay_request(work))
}

// The catalog contains an immutable frame-to-checkpoint table.
unsafe impl Send for ffi::ReplayFrameCatalog {}
unsafe impl Sync for ffi::ReplayFrameCatalog {}

const NO_FRAME: usize = usize::MAX;

pub fn validate_prepared(
    expected: &ReplayPreparedIdentity,
    prepared: &ReplayPreparedIdentity,
    expected_attempt: &str,
    prepared_attempt: &str,
    geometry_sequence: Option<usize>,
) -> Result<(), cxx::Exception> {
    ffi::validate_replay_prepared(
        expected,
        prepared,
        expected_attempt,
        prepared_attempt,
        geometry_sequence.unwrap_or(NO_FRAME),
    )
}

struct ReplaySceneStorage(Scene);

fn clone_scene(scene: &ReplaySceneStorage) -> Box<ReplaySceneStorage> {
    Box::new(ReplaySceneStorage(scene.0.clone()))
}

fn scene_sequence(scene: &ReplaySceneStorage) -> usize {
    scene.0.revision.unwrap_or(NO_FRAME)
}

pub struct ReplaySeek<'a> {
    pub alive: &'a dyn Fn() -> bool,
    pub verify: &'a dyn Fn() -> Result<(), String>,
    pub read: &'a dyn Fn(usize) -> Result<Delta, String>,
}

impl ReplaySeek<'_> {
    fn current(&self) -> bool {
        (self.alive)()
    }

    fn verify_source(&self) -> Result<(), String> {
        (self.verify)()
    }

    fn apply_frame(&self, scene: &mut ReplaySceneStorage, frame: usize) -> Result<(), String> {
        let delta = (self.read)(frame)?;
        apply_delta(&mut scene.0, delta).map_err(|error| error.to_string())
    }
}

/// Holds the backend's last successfully restored scene for one recording.
pub struct ReplayFrameState(cxx::UniquePtr<ffi::ReplayFrameState>);

// Each state is moved with its worker. Its Rust object tables share only
// immutable Arcs when copied into display frames.
unsafe impl Send for ffi::ReplayFrameState {}

impl Default for ReplayFrameState {
    fn default() -> Self {
        Self(ffi::new_replay_frame_state(Box::new(ReplaySceneStorage(
            Scene::default(),
        ))))
    }
}

impl ReplayFrameState {
    pub fn restore(
        &mut self,
        catalog: &ReplayFrameCatalog,
        target: usize,
        seek: ReplaySeek<'_>,
    ) -> Result<&Scene, cxx::Exception> {
        self.0.pin_mut().restore(catalog, &seek, target)?;
        Ok(&self.0.current_scene().0)
    }
}

struct SceneDelta<'a> {
    scene: &'a mut Scene,
    delta: Delta,
}

pub fn apply_delta(scene: &mut Scene, delta: Delta) -> Result<(), cxx::Exception> {
    let (sequence, base, revision, checkpoint, incremental, unresolved_base) = (
        delta.sequence,
        delta.base_revision,
        scene.revision.unwrap_or(NO_FRAME),
        delta.checkpoint,
        delta.incremental_state,
        delta.base_checkpoint.is_some(),
    );
    ffi::apply_replay_delta(
        &mut SceneDelta { scene, delta },
        sequence,
        base,
        revision,
        checkpoint,
        incremental,
        unresolved_base,
    )
}

impl SceneDelta<'_> {
    fn validate_bounds(&self) -> bool {
        self.delta.upsert.values().all(|object| {
            let [lx, ly, hx, hy] = object.bbox;
            hx >= lx && hy >= ly
        })
    }

    fn translation_inputs(&self) -> Vec<ffi::ReplayTranslation> {
        let removals = self.delta.remove.iter().collect::<HashSet<_>>();
        self.delta
            .translate
            .iter()
            .map(|(id, &offset)| {
                let mut translation = ffi::ReplayTranslation {
                    bbox: [0; 4],
                    offset,
                    pins: Vec::new(),
                    exists: false,
                    movable: false,
                    conflicting: self.delta.upsert.contains_key(id) || removals.contains(id),
                };
                if let Some(object) = self.scene.objects.get(id) {
                    translation.exists = true;
                    translation.movable = matches!(object.kind.as_str(), "instance" | "macro");
                    translation.bbox = object.bbox;
                    if let Some(pins) = object.attributes.get("pins").and_then(|v| v.as_object()) {
                        translation.pins = pins
                            .values()
                            .map(|pin| {
                                let x = pin["position"][0].as_i64();
                                let y = pin["position"][1].as_i64();
                                ffi::ReplayPinPosition {
                                    x: x.unwrap_or_default(),
                                    y: y.unwrap_or_default(),
                                    valid: x.is_some() && y.is_some(),
                                }
                            })
                            .collect();
                    }
                }
                translation
            })
            .collect()
    }

    fn replace_or_patch_objects(&mut self, checkpoint: bool) {
        if checkpoint {
            self.scene.objects = std::mem::take(&mut self.delta.upsert);
        } else if !self.delta.remove.is_empty() || !self.delta.upsert.is_empty() {
            let objects = Arc::make_mut(&mut self.scene.objects);
            for id in &self.delta.remove {
                objects.remove(id);
            }
            objects.extend(Arc::unwrap_or_clone(std::mem::take(&mut self.delta.upsert)));
        }
    }

    fn translate_objects(&mut self, translations: &[ffi::ReplayTranslation]) {
        if translations.is_empty() {
            return;
        }
        let objects = Arc::make_mut(&mut self.scene.objects);
        for (id, coordinates) in self.delta.translate.keys().zip(translations) {
            let object = Arc::make_mut(objects.get_mut(id).expect("validated translation target"));
            object.bbox = coordinates.bbox;
            if let Some(pins) = object
                .attributes
                .get_mut("pins")
                .and_then(|v| v.as_object_mut())
            {
                for (pin, position) in pins.values_mut().zip(&coordinates.pins) {
                    pin["position"][0] = position.x.into();
                    pin["position"][1] = position.y.into();
                }
            }
        }
    }

    fn publish_change_markers(&mut self, replace: bool) {
        if replace {
            self.scene.touched = std::mem::take(&mut self.delta.touched);
            self.scene.deleted = std::mem::take(&mut self.delta.deleted);
            self.scene.restored = std::mem::take(&mut self.delta.restored);
            return;
        }
        if !self.delta.touched_add.is_empty() {
            Arc::make_mut(&mut self.scene.touched).extend(self.delta.touched_add.drain(..));
        }
        if !self.delta.deleted_remove.is_empty() || !self.delta.deleted_add.is_empty() {
            let deleted = Arc::make_mut(&mut self.scene.deleted);
            for id in &self.delta.deleted_remove {
                deleted.remove(id);
            }
            deleted.append(&mut self.delta.deleted_add);
        }
        if !self.delta.restored_remove.is_empty() || !self.delta.restored_add.is_empty() {
            let restored = Arc::make_mut(&mut self.scene.restored);
            for id in &self.delta.restored_remove {
                restored.remove(id);
            }
            restored.extend(self.delta.restored_add.drain(..));
        }
    }

    fn set_revision(&mut self, sequence: usize) {
        self.scene.revision = Some(sequence);
    }
}

mod cache_size;

pub struct DeltaCache {
    policy: cxx::UniquePtr<ffi::ReplayCachePolicy>,
    frames: HashMap<usize, Delta>,
}

// A cache is moved into its owning Replay worker and accessed exclusively.
unsafe impl Send for ffi::ReplayCachePolicy {}

impl Default for DeltaCache {
    fn default() -> Self {
        const MIB: usize = 1024 * 1024;
        let mib = std::env::var("ECOS_REPLAY_CACHE_MIB")
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(128)
            .min(512);
        Self::new(mib * MIB, (mib * 8).min(1024) * MIB)
    }
}

impl DeltaCache {
    fn new(limit: usize, checkpoint_limit: usize) -> Self {
        Self {
            policy: ffi::new_replay_cache(limit, checkpoint_limit),
            frames: HashMap::new(),
        }
    }

    pub fn get(&mut self, index: usize) -> Option<Delta> {
        if self.policy.pin_mut().hit(index) {
            return self.frames.get(&index).cloned();
        }
        None
    }

    pub fn insert(&mut self, index: usize, delta: &Delta) {
        let checkpoint = delta.checkpoint && delta.base_checkpoint.is_none();
        let update =
            self.policy
                .pin_mut()
                .retain_frame(index, cache_size::delta_bytes(delta), checkpoint);
        for index in update.evicted {
            self.frames.remove(&index);
        }
        if update.retained {
            self.frames.insert(index, delta.clone());
        }
    }
}

#[cfg(test)]
mod cache_tests {
    use super::*;
    use serde_json::json;

    fn delta(upsert: serde_json::Value) -> Delta {
        serde_json::from_value(json!({
            "sequence":0,"base_revision":-1,"checkpoint":true,
            "upsert":upsert,"remove":[],"touched":[]
        }))
        .unwrap()
    }

    #[test]
    fn cache_evicts_old_frames_and_zero_budget_keeps_nothing() {
        let frame = delta(json!({}));
        let mut cache = DeltaCache::new(cache_size::delta_bytes(&frame), 0);
        cache.insert(0, &frame);
        cache.insert(0, &frame);
        assert_eq!(cache.frames.len(), 1);
        cache.insert(1, &frame);
        assert!(cache.get(0).is_none());
        assert!(cache.get(1).is_some());

        let mut disabled = DeltaCache::new(0, 0);
        disabled.insert(0, &frame);
        assert!(disabled.get(0).is_none());
    }

    #[test]
    fn oversized_checkpoints_share_objects_and_evict_in_lru_order() {
        let delta = delta(json!({"wire":{"kind":"wire","bbox":[0,0,100,10]}}));
        let size = cache_size::delta_bytes(&delta);
        let mut cache = DeltaCache::new(1, 2 * size);
        cache.insert(0, &delta);
        cache.insert(1, &delta);
        let first = cache.get(0).unwrap();
        assert!(Arc::ptr_eq(&first.upsert["wire"], &delta.upsert["wire"]));
        cache.insert(2, &delta);
        assert!(cache.get(1).is_none());
        assert!(cache.get(0).is_some());
        assert!(cache.get(2).is_some());
        assert_eq!(cache.frames.len(), 2);
        let mut sparse = delta.clone();
        sparse.checkpoint = false;
        cache.insert(3, &sparse);
        assert!(cache.get(3).is_none());

        let mut bounded = DeltaCache::new(1, size);
        bounded.insert(0, &delta);
        bounded.insert(1, &delta);
        assert!(bounded.get(0).is_none());
        assert!(bounded.get(1).is_some());
        assert_eq!(bounded.frames.len(), 1);
    }
}
