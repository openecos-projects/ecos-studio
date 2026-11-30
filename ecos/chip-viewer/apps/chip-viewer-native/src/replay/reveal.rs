//! Staged display of a captured Floorplan batch, not per-object EDA timestamps.
use chipgeom_format::replay::{Frame, Object, Scene};
use std::collections::BTreeMap;

struct Entry {
    start: f64,
}

#[derive(Clone, Copy)]
enum Pattern {
    ByType,
    FillerRows,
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
        self.begin_changes(before, after, Pattern::ByType);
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
        for (id, old) in before.objects.iter() {
            if !matches!(
                old.kind.as_str(),
                "route_congestion" | "route_violation" | "route_region"
            ) && after.objects.get(id) != Some(old)
            {
                self.ghosts.push(old.clone());
            }
        }
        let mut groups: BTreeMap<(u8, u32, String), Vec<(&String, &Object)>> = BTreeMap::new();
        for (id, object) in after.objects.iter() {
            if before.objects.get(id) == Some(object) {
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
            // A deterministic left-to-right presentation within each type/layer.
            objects.sort_by_key(|(id, object)| match pattern {
                Pattern::ByType => (object.bbox[0], object.bbox[1], *id),
                Pattern::FillerRows => (object.bbox[1], object.bbox[0], *id),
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
        let t = f64::from(fraction);
        let mut bounds = object.bbox;
        if matches!(object.kind.as_str(), "instance" | "macro") {
            for axis in 0..2 {
                let extent = bounds[axis + 2] - bounds[axis];
                let visible = (extent as f64 * t).round() as i64;
                let center = bounds[axis] + extent / 2;
                bounds[axis] = center - visible / 2;
                bounds[axis + 2] = center + (visible + 1) / 2;
            }
        } else if matches!(
            object.kind.as_str(),
            "pdn" | "wire" | "via" | "route" | "row" | "track_grid"
        ) {
            let axis = if bounds[2] - bounds[0] >= bounds[3] - bounds[1] {
                0
            } else {
                1
            };
            bounds[axis + 2] =
                bounds[axis] + ((bounds[axis + 2] - bounds[axis]) as f64 * t).round() as i64;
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
        "pdn" | "wire" | "via" | "route" | "route_patch" => (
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
    let layer = if matches!(object.kind.as_str(), "pdn" | "wire" | "via" | "route_patch") {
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
