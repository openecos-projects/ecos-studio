//! Staged display of a captured Floorplan batch, not per-object EDA timestamps.
use chipgeom_format::replay::{Frame, Object, Scene};
use std::collections::{BTreeMap, HashMap};

struct Entry {
    start: f64,
}

#[derive(Clone, Copy)]
enum Pattern {
    ByType,
    FillerRows,
    Reroute,
}

type RoutedShape<'a> = (&'a str, &'a str, &'a str, &'a [i64; 4]);

fn routed_shape(object: &Object) -> Option<RoutedShape<'_>> {
    matches!(
        object.kind.as_str(),
        "wire" | "via" | "route" | "route_patch"
    )
    .then_some((&object.kind, &object.layer, &object.name, &object.bbox))
}

#[derive(Default)]
pub struct Reveal {
    entries: BTreeMap<String, Entry>,
    groups: Vec<(f64, String)>,
    elapsed: f64,
    duration: f64,
    pub ghosts: Vec<std::sync::Arc<Object>>,
}

impl Reveal {
    pub fn interval(&self, id: &str) -> Option<(f32, f32)> {
        self.entries.get(id).map(|entry| {
            (
                (entry.start / self.duration) as f32,
                (0.4 / self.duration) as f32,
            )
        })
    }
    pub fn progress(&self) -> Option<f32> {
        (self.duration > 0.0).then(|| (self.elapsed / self.duration) as f32)
    }
    pub fn contains(&self, id: &str) -> bool {
        self.entries.contains_key(id)
    }
    pub fn clear(&mut self) {
        *self = Self::default();
    }
    pub fn active(&self) -> bool {
        self.elapsed < self.duration
    }
    pub fn set_progress(&mut self, fraction: f64) {
        self.elapsed = fraction.clamp(0.0, 1.0) * self.duration;
    }
    pub fn ghost_opacity(&self) -> f32 {
        (1.0 - self.elapsed / 0.4).clamp(0.0, 1.0) as f32
    }
    pub fn label(&self) -> &str {
        self.groups
            .iter()
            .rev()
            .find(|(time, _)| *time <= self.elapsed)
            .map_or("", |(_, name)| name.as_str())
    }

    /// Captured batch display groups, using the same cursor as object reveal.
    pub fn group_transition(&self) -> Option<(&str, Option<&str>, f32)> {
        let index = self
            .groups
            .iter()
            .rposition(|(time, _)| *time <= self.elapsed)?;
        let (start, label) = &self.groups[index];
        Some((
            label,
            index.checked_sub(1).map(|i| self.groups[i].1.as_str()),
            ((self.elapsed - start) / 0.3).clamp(0.0, 1.0) as f32,
        ))
    }

    pub fn begin(&mut self, before: &Scene, after: &Scene, frames: &[Frame]) {
        self.clear();
        let Some(b) = after.revision else {
            return;
        };
        if before.revision.map_or(b != 0, |a| b != a + 1)
            || frames[b].state_domain == "native_input"
        {
            return;
        }
        let pattern = if super::route::is_reroute_pass(&frames[b]) {
            Pattern::Reroute
        } else {
            Pattern::ByType
        };
        self.begin_changes(before, after, pattern);
    }

    pub fn begin_filler(&mut self, before: &Scene, after: &Scene, frames: &[Frame]) {
        self.clear();
        let first = before.revision.map_or(0, |revision| revision + 1);
        let Some(last) = after.revision else {
            return;
        };
        let Some(batch) = frames.get(first..=last).filter(|batch| !batch.is_empty()) else {
            return;
        };
        if batch.iter().any(|frame| {
            frame.phase != "filler_row"
                || frame.subflow != batch[0].subflow
                || frame.state_domain == "native_input"
        }) {
            return;
        }
        self.begin_changes(before, after, Pattern::FillerRows);
    }

    fn begin_changes(&mut self, before: &Scene, after: &Scene, pattern: Pattern) {
        // Reroute checkpoints can renumber shapes. Match the remaining captured
        // shapes by geometry and net after exact ID matches, counting duplicates.
        let mut replacements = HashMap::<RoutedShape<'_>, [usize; 2]>::new();
        if matches!(pattern, Pattern::Reroute) {
            for (side, (scene, other)) in [(before, after), (after, before)].into_iter().enumerate()
            {
                for (id, object) in scene.objects.iter() {
                    if let Some(shape) =
                        routed_shape(object).filter(|_| other.objects.get(id) != Some(object))
                    {
                        replacements.entry(shape).or_default()[side] += 1;
                    }
                }
            }
        }
        let mut consume_match = |object, other_side: usize| {
            if let Some(counts) = routed_shape(object)
                .and_then(|shape| replacements.get_mut(&shape))
                .filter(|counts| counts[other_side] > 0)
            {
                counts[other_side] -= 1;
                return true;
            }
            false
        };
        for (id, old) in before.objects.iter() {
            if !matches!(
                old.kind.as_str(),
                "route_congestion" | "route_violation" | "route_region"
            ) && after.objects.get(id) != Some(old)
                && !consume_match(old, 1)
            {
                self.ghosts.push(old.clone());
            }
        }
        let mut groups: BTreeMap<(u8, u32, String), Vec<(&String, &Object)>> = BTreeMap::new();
        for (id, object) in after.objects.iter() {
            if before.objects.get(id) == Some(object) || consume_match(object, 0) {
                continue;
            }
            let Some(mut key) = group(object) else {
                continue;
            };
            if matches!(pattern, Pattern::FillerRows)
                && matches!(object.kind.as_str(), "instance" | "macro")
            {
                key = (6, 0, "Filler cells".into());
            }
            groups.entry(key).or_default().push((id, object));
        }
        for ((_, _, name), mut objects) in groups {
            objects.sort_by_key(|(id, object)| {
                let [x, y, ..] = object.bbox;
                match pattern {
                    Pattern::ByType | Pattern::Reroute => (x, y, 0, *id),
                    Pattern::FillerRows => (x.saturating_add(y), y, x, *id),
                }
            });
            let start = self.duration;
            self.groups.push((start, name));
            let count = objects.len();
            for (i, (id, _)) in objects.into_iter().enumerate() {
                self.entries.insert(
                    id.clone(),
                    Entry {
                        start: start
                            + if count > 1 {
                                0.7 * i as f64 / (count - 1) as f64
                            } else {
                                0.0
                            },
                    },
                );
            }
            self.duration += if count > 1 { 1.1 } else { 0.6 };
        }
        if !self.ghosts.is_empty() {
            self.duration = self.duration.max(0.6);
        }
    }

    pub fn fraction(&self, id: &str) -> f32 {
        self.entries.get(id).map_or(1.0, |entry| {
            let t = ((self.elapsed - entry.start) / 0.4).clamp(0.0, 1.0);
            (t * t * (3.0 - 2.0 * t)) as f32
        })
    }

    pub fn bounds(&self, id: &str, object: &Object) -> [i64; 4] {
        Self::bounds_at(object, self.fraction(id))
    }

    pub fn bounds_at(object: &Object, fraction: f32) -> [i64; 4] {
        if fraction >= 1.0 {
            return object.bbox;
        }
        let t = f64::from(fraction).max(0.0);
        let mut bounds = object.bbox;
        if matches!(object.kind.as_str(), "instance" | "macro") {
            for axis in 0..2 {
                let low = i128::from(bounds[axis]);
                let extent = i128::from(bounds[axis + 2]) - low;
                let visible = ((extent as f64 * t).round() as i128).min(extent);
                let center = low + extent / 2;
                bounds[axis] = (center - visible / 2) as i64;
                bounds[axis + 2] = (center + (visible + 1) / 2) as i64;
            }
        } else if matches!(
            object.kind.as_str(),
            "pdn" | "wire" | "via" | "route" | "route_patch" | "guide" | "row" | "track_grid"
        ) {
            let extent = |axis: usize| i128::from(bounds[axis + 2]) - i128::from(bounds[axis]);
            let axis = if extent(0) >= extent(1) { 0 } else { 1 };
            let visible = ((extent(axis) as f64 * t).round() as i128).min(extent(axis));
            bounds[axis + 2] = (i128::from(bounds[axis]) + visible) as i64;
        }
        bounds
    }
}

pub fn group(object: &Object) -> Option<(u8, u32, String)> {
    if matches!(
        object.kind.as_str(),
        "route_congestion" | "route_violation" | "route_region"
    ) {
        return None;
    }
    let (rank, name) = match object.kind.as_str() {
        "die" => (0, "Die boundary".into()),
        "core" => (1, "Core boundary".into()),
        "row" => (2, "Placement rows".into()),
        "track_grid" => (3, "Routing tracks".into()),
        "pin" => (4, "IO pins".into()),
        "halo" => (5, "Macro halos".into()),
        "instance" | "macro" => (6, format!("Cells · {}", object.master)),
        "pdn" | "wire" | "via" | "route" | "route_patch" | "guide" => (
            7,
            if object.kind == "pdn" && object.layer.is_empty() {
                "PDN · connections".into()
            } else if object.kind == "pdn" {
                format!("PDN · {}", object.layer)
            } else {
                format!("{} · {}", object.kind, object.layer)
            },
        ),
        _ => (8, format!("{} · {}", object.kind, object.layer)),
    };
    let layer = if rank == 7 {
        numeric_layer(&object.layer)
    } else {
        0
    };
    Some((rank, layer, name))
}

fn numeric_layer(layer: &str) -> u32 {
    let suffix = layer
        .chars()
        .rev()
        .take_while(|character| character.is_ascii_digit())
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<String>();
    suffix.parse().unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn filler_tiles_reveal_diagonally_with_stable_ties() {
        let after = Scene {
            objects: serde_json::from_value(json!({
                "east": {"kind":"instance","bbox":[30,0,31,1]},
                "north": {"kind":"instance","bbox":[0,20,1,21]},
                "middle": {"kind":"instance","bbox":[10,10,11,11]},
                "origin": {"kind":"instance","bbox":[0,0,1,1]}
            }))
            .unwrap(),
            ..Scene::default()
        };
        let mut reveal = Reveal::default();
        reveal.begin_changes(&Scene::default(), &after, Pattern::FillerRows);
        assert!(["origin", "middle", "north", "east"]
            .windows(2)
            .all(|ids| reveal.interval(ids[0]).unwrap().0 < reveal.interval(ids[1]).unwrap().0));
    }

    #[test]
    fn reroute_checkpoints_only_animate_changes_to_net_geometry() {
        let scene = |objects| Scene {
            objects: serde_json::from_value(objects).unwrap(),
            ..Scene::default()
        };
        let before = scene(json!({
            "old_id": {"kind":"wire","layer":"MET4","bbox":[0,0,80,5],"name":"unchanged"},
            "via": {"kind":"via","layer":"VIA3","bbox":[0,0,5,5],"name":"same"},
            "reused_id": {"kind":"wire","layer":"MET1","bbox":[0,0,40,5],"name":"old_net"}
        }));
        let after = scene(json!({
            "new_id": {"kind":"wire","layer":"MET4","bbox":[0,0,80,5],"name":"unchanged"},
            "new_id_duplicate": {"kind":"wire","layer":"MET4","bbox":[0,0,80,5],"name":"unchanged"},
            "via": {"kind":"via","layer":"VIA3","bbox":[0,0,5,5],"name":"same"},
            "reused_id": {"kind":"wire","layer":"MET1","bbox":[0,0,40,5],"name":"new_net"}
        }));
        let mut reveal = Reveal::default();
        reveal.begin_changes(&before, &after, Pattern::Reroute);
        assert!(!reveal.contains("new_id"));
        assert!(!reveal.contains("via"));
        assert!(reveal.contains("new_id_duplicate"));
        assert!(reveal.contains("reused_id"));
        assert_eq!(reveal.ghosts, [before.objects["reused_id"].clone()]);
    }

    #[test]
    fn routing_guides_wires_and_patches_grow_in_numeric_layer_order() {
        let after = Scene {
            objects: serde_json::from_value(json!({
                "guide10": {"kind":"guide","layer":"MET10","bbox":[0,2,80,6]},
                "patch2": {"kind":"route_patch","layer":"MET2","bbox":[4,0,8,80]},
                "guide1": {"kind":"guide","layer":"MET1","bbox":[0,2,80,6]},
                "wire3": {"kind":"wire","layer":"MET3","bbox":[0,2,80,6]},
                "route4": {"kind":"route","layer":"MET4","bbox":[0,2,80,6]},
                "via5": {"kind":"via","layer":"VIA5","bbox":[0,0,5,5]}
            }))
            .unwrap(),
            ..Scene::default()
        };
        let mut reveal = Reveal::default();
        reveal.begin_changes(&Scene::default(), &after, Pattern::ByType);
        assert_eq!(
            reveal
                .groups
                .iter()
                .map(|(_, name)| name.as_str())
                .collect::<Vec<_>>(),
            [
                "guide · MET1",
                "route_patch · MET2",
                "wire · MET3",
                "route · MET4",
                "via · VIA5",
                "guide · MET10"
            ]
        );
        for (id, start, half) in [
            ("guide1", [0, 2, 0, 6], [0, 2, 40, 6]),
            ("patch2", [4, 0, 8, 0], [4, 0, 8, 40]),
        ] {
            let object = &after.objects[id];
            assert_eq!(Reveal::bounds_at(object, 0.0), start);
            assert_eq!(Reveal::bounds_at(object, 0.5), half);
            assert_eq!(Reveal::bounds_at(object, 1.0), object.bbox);
        }
    }

    #[test]
    fn revealed_odd_negative_bounds_land_on_the_exact_captured_geometry() {
        let object: Object = serde_json::from_value(json!({
            "kind":"instance", "bbox":[-5,-7,0,0]
        }))
        .unwrap();
        assert_eq!(Reveal::bounds_at(&object, 1.0), object.bbox);
        let partial = Reveal::bounds_at(&object, 0.5);
        assert!(partial[0] >= -5 && partial[1] >= -7 && partial[2] <= 0 && partial[3] <= 0);
    }

    #[test]
    fn layers_types_and_positions_define_progressive_reveal_without_changing_scene() {
        let objects = serde_json::from_value(json!({
            "m10":{"kind":"pdn","layer":"MET10","bbox":[0,0,100,5]},
            "m2":{"kind":"pdn","layer":"MET2","bbox":[0,10,100,15]},
            "right":{"kind":"instance","master":"TAP","bbox":[90,0,100,10]},
            "left":{"kind":"instance","master":"TAP","bbox":[0,0,10,10]}
        }))
        .unwrap();
        let before = Scene {
            revision: Some(0),
            ..Default::default()
        };
        let after = Scene {
            objects,
            revision: Some(1),
            ..Default::default()
        };
        let original = after.clone();
        let frames: Vec<Frame> = (0..2)
            .map(|i| {
                serde_json::from_value(json!({
                    "sequence":i,"elapsed_ns":i,"phase":"stripes","subflow":"PDN",
                    "state_domain":"algorithm_state","path":"x","checkpoint":false
                }))
                .unwrap()
            })
            .collect();
        let mut reveal = Reveal::default();
        reveal.begin(&before, &after, &frames);
        reveal.set_progress(0.4 / reveal.duration);
        assert_eq!(reveal.fraction("left"), 1.0);
        assert_eq!(reveal.fraction("right"), 0.0);
        assert_eq!(reveal.fraction("m2"), 0.0);
        reveal.set_progress(1.3 / reveal.duration);
        assert_eq!(reveal.label(), "PDN · MET2");
        assert!(reveal.bounds("m2", &after.objects["m2"])[2] > 0);
        assert_eq!(reveal.fraction("m10"), 0.0);
        reveal.clear();
        assert_eq!(
            reveal.bounds("m10", &after.objects["m10"]),
            after.objects["m10"].bbox
        );
        assert_eq!(after, original);
    }

    #[test]
    fn signal_wires_reveal_in_numeric_layer_order() {
        let objects = serde_json::from_value(json!({
            "wire10":{"kind":"wire","layer":"10","bbox":[0,0,100,1]},
            "wire2":{"kind":"wire","layer":"2","bbox":[0,2,100,3]}
        }))
        .unwrap();
        let before = Scene {
            revision: Some(0),
            ..Default::default()
        };
        let after = Scene {
            objects,
            revision: Some(1),
            ..Default::default()
        };
        let frames: Vec<Frame> = (0..2)
            .map(|i| {
                serde_json::from_value(json!({
                    "sequence":i,"elapsed_ns":i,"phase":"route","subflow":"run routing",
                    "state_domain":"algorithm_state","path":"x","checkpoint":false
                }))
                .unwrap()
            })
            .collect();
        let mut reveal = Reveal::default();
        reveal.begin(&before, &after, &frames);
        assert_eq!(reveal.label(), "wire · 2");
        reveal.set_progress(0.7 / reveal.duration);
        assert_eq!(reveal.label(), "wire · 10");
    }
}
