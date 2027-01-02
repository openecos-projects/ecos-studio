//! Versioned, sampled physical-bounds replay contract. No synthetic frames.
pub use crate::replay_object::ObjectSeed;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::Arc;

pub const SCHEMA: &str = "ecos.replay.v1";
pub const SCHEMA_V2: &str = "ecos.replay.v2";
pub const SCHEMA_V3: &str = "ecos.replay.v3";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(untagged)]
pub enum Orientation {
    Code(i64),
    Name(String),
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Object {
    pub kind: String,
    pub bbox: [i64; 4],
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub layer: String,
    #[serde(default)]
    pub master: String,
    #[serde(default)]
    pub orient: Option<Orientation>,
    #[serde(flatten)]
    pub attributes: BTreeMap<String, serde_json::Value>,
}

impl Object {
    /// Signal routing is replaced as a group; clock, power and pin shapes survive.
    pub fn is_signal_routing(&self) -> bool {
        matches!(
            self.kind.as_str(),
            "wire"
                | "via"
                | "guide"
                | "route_patch"
                | "access_point"
                | "access_candidate"
                | "route_congestion"
                | "route_violation"
                | "route_region"
        ) && self
            .attributes
            .get("net_kind")
            .is_none_or(|kind| kind == "signal")
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Frame {
    #[serde(default)]
    pub object_count: Option<usize>,
    pub sequence: usize,
    pub elapsed_ns: u64,
    pub phase: String,
    pub subflow: String,
    pub state_domain: String,
    pub path: String,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub geometry_ref: Option<String>,
    #[serde(default)]
    pub logical: Option<String>,
    pub checkpoint: bool,
    #[serde(default, deserialize_with = "clip_kind_hint")]
    pub clip_kind: Option<String>,
    #[serde(default, deserialize_with = "clip_seconds_hint")]
    pub clip_seconds: Option<f64>,
    #[serde(default)]
    pub metrics: BTreeMap<String, serde_json::Value>,
}

// Clip summaries are optional hints. A malformed hint falls back to classifying
// the original frames just as an absent hint does.
fn clip_kind_hint<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(match serde_json::Value::deserialize(d)? {
        serde_json::Value::String(kind) => Some(kind),
        _ => None,
    })
}

fn clip_seconds_hint<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    Ok(serde_json::Value::deserialize(d)?.as_f64())
}

#[derive(Clone, Debug, Deserialize)]
pub struct Fingerprint {
    pub size: u64,
    pub sha256: String,
}

/// Bundle-relative geometry reference. Every native side file is content-verified.
#[derive(Clone, Debug, Deserialize)]
pub struct SharedGeometry {
    pub manifest: String,
    pub files: BTreeMap<String, Fingerprint>,
    pub clock_tree: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Manifest {
    pub schema: String,
    #[serde(default)]
    pub step: String,
    pub status: String,
    #[serde(default)]
    pub diagnostic_only: bool,
    #[serde(default)]
    pub flow_state: Option<String>,
    pub attempt_id: String,
    pub duration_ns: u64,
    pub frames: Vec<Frame>,
    #[serde(default)]
    pub maps: Option<String>,
    #[serde(default)]
    pub log_index: Option<String>,
    #[serde(default)]
    pub analysis: Option<String>,
    #[serde(default)]
    pub analysis_view_count: usize,
    #[serde(default)]
    pub geometry_detail: Option<String>,
    #[serde(default)]
    pub final_geometry: Option<String>,
    #[serde(default)]
    pub shared_geometry: Option<SharedGeometry>,
    #[serde(default)]
    pub input_geometry: Option<SharedGeometry>,
    #[serde(default)]
    pub capabilities: serde_json::Value,
    #[serde(default)]
    pub clock_tree_manifest: Option<String>,
    #[serde(default)]
    pub started_at_unix_ns: Option<u64>,
    #[serde(default)]
    pub capture_started_fs_ns: Option<u64>,
    #[serde(default)]
    pub frozen_clock_tree: Option<String>,
    #[serde(default)]
    pub results_frozen: bool,
    #[serde(default)]
    pub result_checklist: Option<serde_json::Value>,
    #[serde(default)]
    pub result_metrics: Vec<serde_json::Value>,
    #[serde(default)]
    pub result_feature_files: Vec<String>,
    #[serde(default)]
    pub files: BTreeMap<String, Fingerprint>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Delta {
    pub sequence: usize,
    pub base_revision: i64,
    pub checkpoint: bool,
    #[serde(default)]
    pub base_checkpoint: Option<usize>,
    #[serde(default)]
    pub replace_scope: Option<String>,
    pub upsert: Arc<BTreeMap<String, Arc<Object>>>,
    pub remove: Vec<String>,
    #[serde(default)]
    pub translate: BTreeMap<String, [i64; 2]>,
    #[serde(default)]
    pub incremental_state: bool,
    #[serde(default)]
    pub touched_add: Vec<String>,
    #[serde(default)]
    pub deleted_add: BTreeMap<String, Object>,
    #[serde(default)]
    pub deleted_remove: Vec<String>,
    #[serde(default)]
    pub restored_add: Vec<String>,
    #[serde(default)]
    pub restored_remove: Vec<String>,
    #[serde(default)]
    pub touched: Arc<BTreeSet<String>>,
    #[serde(default)]
    pub deleted: Arc<BTreeMap<String, Object>>,
    #[serde(default)]
    pub restored: Arc<BTreeSet<String>>,
}

#[derive(Clone, Default, Debug, PartialEq)]
pub struct Scene {
    // Share immutable tables during worker/UI handoff and checkpoint lookup.
    // Mutation detaches the ordered map and then only the changed objects.
    pub objects: Arc<BTreeMap<String, Arc<Object>>>,
    pub touched: Arc<BTreeSet<String>>,
    pub revision: Option<usize>,
    pub deleted: Arc<BTreeMap<String, Object>>,
    pub restored: Arc<BTreeSet<String>>,
}

impl Delta {
    /// Validate before resolving a relative checkpoint or mutating a live scene.
    pub fn validate_replace_scope(&self) -> Result<(), &'static str> {
        match self.replace_scope.as_deref() {
            None => Ok(()),
            Some("routing") if self.checkpoint && self.base_checkpoint.is_none() => {
                Err("Independent Replay checkpoint cannot have replace_scope")
            }
            Some("routing") => Ok(()),
            Some(_) => Err("Unknown Replay replace_scope"),
        }
    }
}

impl Scene {
    pub fn apply(&mut self, delta: Delta) -> Result<(), &'static str> {
        delta.validate_replace_scope()?;
        if delta.base_checkpoint.is_some() {
            return Err("Replay checkpoint base was not resolved");
        }
        if !delta.checkpoint && self.revision.map(|n| n as i64) != Some(delta.base_revision) {
            return Err("Replay revision gap");
        }
        if delta
            .upsert
            .values()
            .any(|o| o.bbox[2] < o.bbox[0] || o.bbox[3] < o.bbox[1])
        {
            return Err("Invalid Replay bounds");
        }
        if delta.checkpoint && !delta.translate.is_empty() {
            return Err("Checkpoint cannot contain translations");
        }
        let removals = if delta.translate.is_empty() || delta.remove.is_empty() {
            HashSet::new()
        } else {
            delta.remove.iter().map(String::as_str).collect()
        };
        for (id, [dx, dy]) in &delta.translate {
            if delta.upsert.contains_key(id) || removals.contains(id.as_str()) {
                return Err("Conflicting Replay translation");
            }
            let object = self
                .objects
                .get(id)
                .ok_or("Translation references absent object")?;
            if !matches!(object.kind.as_str(), "instance" | "macro") {
                return Err("Only instances can be translated");
            }
            for axis in 0..4 {
                object.bbox[axis]
                    .checked_add(if axis % 2 == 0 { *dx } else { *dy })
                    .ok_or("Translation coordinate overflow")?;
            }
            if let Some(pins) = object
                .attributes
                .get("pins")
                .and_then(serde_json::Value::as_object)
            {
                for pin in pins.values() {
                    for (axis, offset) in [*dx, *dy].into_iter().enumerate() {
                        let coordinate = pin["position"][axis]
                            .as_i64()
                            .ok_or("Invalid pin position")?;
                        coordinate
                            .checked_add(offset)
                            .ok_or("Pin translation overflow")?;
                    }
                }
            }
        }
        if delta.checkpoint {
            // A checkpoint already owns a complete ordered map. Move it rather
            // than reinserting every object into another tree on each seek.
            self.objects = delta.upsert;
        } else if delta.replace_scope.is_some()
            || !delta.remove.is_empty()
            || !delta.upsert.is_empty()
        {
            let objects = Arc::make_mut(&mut self.objects);
            if delta.replace_scope.as_deref() == Some("routing") {
                objects.retain(|_, object| !object.is_signal_routing());
            }
            for key in delta.remove {
                objects.remove(&key);
            }
            if !delta.upsert.is_empty() {
                objects.extend(Arc::unwrap_or_clone(delta.upsert));
            }
        }
        // All translations have been validated before any mutation. Preserve
        // shared historical snapshots, but reuse uniquely owned objects across
        // consecutive deltas instead of copying every pin/attribute each time.
        if !delta.translate.is_empty() {
            let objects = Arc::make_mut(&mut self.objects);
            for (id, [dx, dy]) in delta.translate {
                let object = Arc::make_mut(objects.get_mut(&id).unwrap());
                for axis in 0..4 {
                    object.bbox[axis] += if axis % 2 == 0 { dx } else { dy };
                }
                if let Some(pins) = object
                    .attributes
                    .get_mut("pins")
                    .and_then(serde_json::Value::as_object_mut)
                {
                    for pin in pins.values_mut() {
                        for (axis, offset) in [dx, dy].into_iter().enumerate() {
                            pin["position"][axis] =
                                (pin["position"][axis].as_i64().unwrap() + offset).into();
                        }
                    }
                }
            }
        }
        if delta.checkpoint || !delta.incremental_state {
            self.touched = delta.touched;
            self.deleted = delta.deleted;
            self.restored = delta.restored;
        } else {
            if !delta.touched_add.is_empty() {
                Arc::make_mut(&mut self.touched).extend(delta.touched_add);
            }
            if !delta.deleted_remove.is_empty() || !delta.deleted_add.is_empty() {
                let deleted = Arc::make_mut(&mut self.deleted);
                for id in delta.deleted_remove {
                    deleted.remove(&id);
                }
                deleted.extend(delta.deleted_add);
            }
            if !delta.restored_remove.is_empty() || !delta.restored_add.is_empty() {
                let restored = Arc::make_mut(&mut self.restored);
                for id in delta.restored_remove {
                    restored.remove(&id);
                }
                restored.extend(delta.restored_add);
            }
        }
        self.revision = Some(delta.sequence);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn delta(sequence: usize, checkpoint: bool, x: i64) -> Delta {
        Delta {
            sequence,
            base_revision: sequence as i64 - 1,
            checkpoint,
            base_checkpoint: None,
            replace_scope: None,
            upsert: Arc::new(BTreeMap::from([(
                "a".into(),
                Arc::new(Object {
                    kind: "instance".into(),
                    bbox: [x, 0, x + 10, 10],
                    name: "a".into(),
                    layer: String::new(),
                    master: String::new(),
                    orient: None,
                    attributes: BTreeMap::new(),
                }),
            )])),
            incremental_state: Default::default(),
            touched_add: Default::default(),
            deleted_add: Default::default(),
            deleted_remove: Default::default(),
            restored_add: Default::default(),
            restored_remove: Default::default(),
            remove: vec![],
            translate: BTreeMap::new(),
            touched: Arc::new(BTreeSet::from(["a".into()])),
            deleted: Default::default(),
            restored: Default::default(),
        }
    }
    #[test]
    fn routing_only_clear_protects_non_signal_nets_and_rejects_bad_scopes_atomically() {
        use serde_json::json;
        let mut initial = delta(0, true, 0);
        for kind in [
            "wire",
            "via",
            "guide",
            "route_patch",
            "access_point",
            "access_candidate",
            "route_congestion",
            "route_violation",
            "route_region",
            "macro",
            "pdn",
            "pin",
        ] {
            for net in [
                None,
                Some("signal"),
                Some("clock"),
                Some("power"),
                Some("pin"),
            ] {
                let mut value = json!({"kind":kind,"bbox":[0,0,1,1]});
                if let Some(net) = net {
                    value["net_kind"] = net.into();
                }
                Arc::make_mut(&mut initial.upsert).insert(
                    format!("{kind}:{}", net.unwrap_or_default()),
                    serde_json::from_value(value).unwrap(),
                );
            }
        }
        let mut scene = Scene::default();
        scene.apply(initial).unwrap();
        let before = scene.clone();
        let mut update = Delta {
            sequence: 1,
            base_revision: 0,
            replace_scope: Some("routing".into()),
            ..Default::default()
        };
        for (scope, checkpoint) in [("anything", false), ("routing", true)] {
            let invalid = Delta {
                checkpoint,
                replace_scope: Some(scope.into()),
                ..update.clone()
            };
            assert!(scene.apply(invalid).unwrap_err().contains("replace_scope"));
            assert_eq!(scene, before);
        }
        update.translate.insert("a".into(), [3, 4]);
        scene.apply(update).unwrap();
        assert_eq!(scene.objects["a"].bbox, [3, 4, 13, 14]);
        for (id, object) in before.objects.iter() {
            let protected = matches!(object.kind.as_str(), "instance" | "macro" | "pdn" | "pin")
                || matches!(
                    object
                        .attributes
                        .get("net_kind")
                        .and_then(serde_json::Value::as_str),
                    Some("clock" | "power" | "pin")
                );
            assert_eq!(scene.objects.contains_key(id), protected, "{id}");
        }
    }

    #[test]
    fn translation_checks_removal_conflicts_without_mutating_the_scene() {
        let mut scene = Scene::default();
        scene.apply(delta(0, true, 0)).unwrap();
        let before = scene.clone();
        let mut update = delta(1, false, 0);
        update.upsert = Default::default();
        update.translate.insert("a".into(), [1, 0]);
        update.remove = (0..1000).map(|i| format!("removed:{i}")).collect();
        update.remove.push("a".into());
        assert_eq!(
            scene.apply(update.clone()),
            Err("Conflicting Replay translation")
        );
        assert_eq!(scene, before);
        update.remove.pop();
        scene.apply(update).unwrap();
        assert_eq!(scene.objects["a"].bbox, [1, 0, 11, 10]);
    }

    #[test]
    fn incremental_state_matches_full_frames_and_resets_at_checkpoints() {
        use serde_json::json;
        let mut incremental = Scene::default();
        let mut full = Scene::default();
        let object = json!({"kind":"instance", "bbox":[0,0,5,5]});
        for (i, (patch, state)) in [
            (json!({}), json!({"touched":["a"],"restored":["a"]})),
            (
                json!({"touched_add":["b"],"deleted_add":{"b":object},"restored_remove":["a"]}),
                json!({"touched":["a","b"],"deleted":{"b":object}}),
            ),
            (
                json!({"deleted_remove":["b"],"restored_add":["b"]}),
                json!({"touched":["a","b"],"restored":["b"]}),
            ),
            (json!({"touched_add":["ignored"]}), json!({"touched":["c"]})),
        ]
        .into_iter()
        .enumerate()
        {
            let checkpoint = i == 0 || i == 3;
            let mut frame = json!({"sequence":i,"base_revision":i as i64-1,"checkpoint":checkpoint,"upsert":{},"remove":[]});
            let mut compact = frame.clone();
            frame
                .as_object_mut()
                .unwrap()
                .extend(state.as_object().unwrap().clone());
            if checkpoint {
                compact = frame.clone();
            }
            compact["incremental_state"] = true.into();
            compact
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            full.apply(serde_json::from_value(frame).unwrap()).unwrap();
            incremental
                .apply(serde_json::from_value(compact).unwrap())
                .unwrap();
            assert_eq!(incremental, full);
        }
    }

    #[test]
    fn replay_accepts_native_and_named_orientation_metadata() {
        for (value, expected) in [
            (serde_json::json!(1), Some(Orientation::Code(1))),
            (serde_json::json!("N"), Some(Orientation::Name("N".into()))),
            (serde_json::Value::Null, None),
        ] {
            let object: Object = serde_json::from_value(serde_json::json!({
                "kind":"instance", "bbox":[0,0,10,10], "orient":value
            }))
            .unwrap();
            assert_eq!(object.orient, expected);
        }
    }

    #[test]
    fn restore_checkpoint_replaces_future_state_and_highlights() {
        let mut scene = Scene::default();
        scene.apply(delta(0, true, 0)).unwrap();
        let initial = scene.clone();
        scene.apply(delta(1, false, 20)).unwrap();
        assert_ne!(scene, initial);
        scene.apply(delta(0, true, 0)).unwrap();
        assert_eq!(scene, initial);
        assert!(scene.apply(delta(3, false, 30)).is_err());
        assert_eq!(scene, initial);
    }
}

#[cfg(test)]
mod translation_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn repeated_moves_preserve_shared_history_and_reuse_private_objects() {
        let initial: Delta = serde_json::from_value(json!({
            "sequence":0,"base_revision":-1,"checkpoint":true,
            "upsert":{"a":{"kind":"instance","bbox":[1,2,4,6],
                "pins":{"A":{"net":"n","position":[2,3]}}}},
            "remove":[],"touched":[]
        }))
        .unwrap();
        let mut scene = Scene::default();
        scene.apply(initial).unwrap();
        let history = scene.clone();
        for sequence in 1..=3 {
            let previous = Arc::as_ptr(&scene.objects["a"]);
            scene
                .apply(
                    serde_json::from_value(json!({
                        "sequence":sequence,"base_revision":sequence-1,"checkpoint":false,
                        "upsert":{},"translate":{"a":[10,-2]},"remove":[],"touched":["a"]
                    }))
                    .unwrap(),
                )
                .unwrap();
            if sequence > 1 {
                assert_eq!(Arc::as_ptr(&scene.objects["a"]), previous);
            }
        }
        assert_eq!(history.objects["a"].bbox, [1, 2, 4, 6]);
        assert_eq!(
            history.objects["a"].attributes["pins"]["A"]["position"],
            json!([2, 3])
        );
        assert_eq!(scene.objects["a"].bbox, [31, -4, 34, 0]);
        assert_eq!(
            scene.objects["a"].attributes["pins"]["A"]["position"],
            json!([32, -3])
        );
    }

    #[test]
    fn late_invalid_pin_or_coordinate_rejects_all_translations() {
        for pin in [json!([i64::MAX, 0]), json!([null, 0])] {
            let mut scene = Scene::default();
            scene
                .apply(
                    serde_json::from_value(json!({
                        "sequence":0,"base_revision":-1,"checkpoint":true,
                        "upsert":{
                            "a":{"kind":"instance","bbox":[0,0,1,1]},
                            "z":{"kind":"instance","bbox":[0,0,1,1],"pins":{"A":{"position":pin}}}
                        },"remove":[],"touched":[]
                    }))
                    .unwrap(),
                )
                .unwrap();
            let before = scene.clone();
            assert!(scene
                .apply(
                    serde_json::from_value(json!({
                        "sequence":1,"base_revision":0,"checkpoint":false,
                        "upsert":{},"translate":{"a":[1,1],"z":[1,1]},
                        "remove":[],"touched":["a","z"]
                    }))
                    .unwrap()
                )
                .is_err());
            assert_eq!(scene, before);
        }
    }
    #[test]
    fn translated_instances_keep_pins_exact_and_invalid_batch_is_atomic() {
        let mut scene = Scene::default();
        let initial = json!({"sequence":0,"base_revision":-1,"checkpoint":true,
            "upsert":{"a":{"kind":"instance","bbox":[1,2,4,6],
                "pins":{"A":{"net":"n","position":[2,3]}}}},"remove":[],"touched":[]});
        scene
            .apply(serde_json::from_value(initial).unwrap())
            .unwrap();
        let move_by = json!({"sequence":1,"base_revision":0,"checkpoint":false,
            "upsert":{},"translate":{"a":[10,-2]},"remove":[],"touched":["a"]});
        scene
            .apply(serde_json::from_value(move_by).unwrap())
            .unwrap();
        assert_eq!(scene.objects["a"].bbox, [11, 0, 14, 4]);
        assert_eq!(
            scene.objects["a"].attributes["pins"]["A"],
            json!({"net":"n","position":[12,1]})
        );
        let before = scene.clone();
        let bad = json!({"sequence":2,"base_revision":1,"checkpoint":false,
            "upsert":{},"translate":{"a":[1,1],"absent":[1,1]},"remove":[],"touched":[]});
        assert!(scene.apply(serde_json::from_value(bad).unwrap()).is_err());
        assert_eq!(scene, before);
    }
}
