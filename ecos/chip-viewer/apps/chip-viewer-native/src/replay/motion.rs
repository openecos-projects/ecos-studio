//! Display-only translation between captured Place samples. Never mutates Scene.
use chipgeom_format::replay::{Frame, Scene};
use std::collections::BTreeMap;

const TRANSITION_SECONDS: f64 = 0.3;

#[derive(Default)]
pub struct Motion {
    starts: BTreeMap<String, [i64; 4]>,
    elapsed: f64,
    trails: Vec<(String, f32)>,
}

impl Motion {
    pub fn start_bounds(&self, id: &str) -> Option<[i64; 4]> {
        self.starts.get(id).copied()
    }
    pub fn progress(&self) -> f32 {
        (self.elapsed / TRANSITION_SECONDS).clamp(0.0, 1.0) as f32
    }
    pub fn contains(&self, id: &str) -> bool {
        self.starts.contains_key(id)
    }
    pub fn clear(&mut self) {
        self.starts.clear();
        self.trails.clear();
        self.elapsed = 0.0;
    }

    pub fn active(&self) -> bool {
        !self.starts.is_empty() && self.elapsed < TRANSITION_SECONDS
    }

    pub fn set_progress(&mut self, fraction: f64) {
        self.elapsed = fraction.clamp(0.0, 1.0) * TRANSITION_SECONDS;
    }

    pub fn begin(&mut self, before: &Scene, after: &Scene, frames: &[Frame]) {
        self.clear();
        let (Some(a), Some(b)) = (before.revision, after.revision) else {
            return;
        };
        if b != a + 1 {
            return;
        }
        let (a, b) = (&frames[a], &frames[b]);
        // Legalization, rollback, commits and phase boundaries remain exact.
        // Only adjacent optimizer samples describe the same continuous phase.
        if !compatible_frames(a, b) {
            return;
        }
        for (id, new) in after.objects.iter() {
            let Some(old) = before.objects.get(id) else {
                continue;
            };
            if compatible_objects(old, new) && old.bbox != new.bbox {
                self.starts.insert(id.clone(), old.bbox);
            }
        }
        let mut distances = self
            .starts
            .iter()
            .map(|(id, b)| {
                let target = after.objects[id].bbox;
                let distance = ((target[0] - b[0]) as f64).hypot((target[1] - b[1]) as f64);
                (id.clone(), distance)
            })
            .collect::<Vec<_>>();
        distances.sort_unstable_by(|a, b| b.1.total_cmp(&a.1));
        let max = distances
            .first()
            .map_or(1.0, |(_, distance)| *distance)
            .max(1.0);
        if distances.len() <= 64 {
            self.trails = distances
                .into_iter()
                .map(|(id, distance)| (id, (distance / max) as f32))
                .collect();
        } else {
            // Keep prominent motion and sample the rest of the recorded
            // displacement range so small moves remain visible in context.
            let count = distances.len();
            self.trails = distances
                .into_iter()
                .enumerate()
                .filter_map(|(i, (id, distance))| {
                    (i < 32 || (i - 32) % (count - 32).div_ceil(32) == 0)
                        .then_some((id, (distance / max) as f32))
                })
                .collect();
        }
    }

    pub fn trails<'a>(
        &'a self,
        scene: &'a Scene,
    ) -> impl Iterator<Item = ([i64; 2], [i64; 2], f32)> + 'a {
        self.trails.iter().filter_map(move |(id, speed)| {
            if !self.active() {
                return None;
            }
            let start = self.starts[id];
            let current = self.bounds(id, scene.objects.get(id)?.bbox);
            let center = |b: [i64; 4]| [b[0] + (b[2] - b[0]) / 2, b[1] + (b[3] - b[1]) / 2];
            Some((center(start), center(current), *speed))
        })
    }

    pub fn bounds(&self, id: &str, target: [i64; 4]) -> [i64; 4] {
        let Some(start) = self.starts.get(id) else {
            return target;
        };
        let t = (self.elapsed / TRANSITION_SECONDS).clamp(0.0, 1.0);
        let t = t * t * (3.0 - 2.0 * t);
        std::array::from_fn(|i| {
            (start[i] as f64 + (target[i] as f64 - start[i] as f64) * t).round() as i64
        })
    }
}

pub(super) fn paint_trail(painter: &egui::Painter, start: egui::Pos2, tip: egui::Pos2, speed: f32) {
    use egui::{Color32, Rgba, Stroke};
    let cyan = Rgba::from(Color32::from_rgb(74, 237, 244));
    let magenta = Rgba::from(Color32::from_rgb(247, 90, 219));
    let gold = Rgba::from(Color32::from_rgb(255, 201, 102));
    let (a, b, t) = if speed < 0.5 {
        (cyan, magenta, speed * 2.0)
    } else {
        (magenta, gold, (speed - 0.5) * 2.0)
    };
    let color: Color32 = (a * (1.0 - t) + b * t).into();
    if start.distance_sq(tip) < 0.25 {
        return;
    }
    painter.line_segment([start, tip], Stroke::new(4.5, color.gamma_multiply(0.22)));
    painter.line_segment([start, tip], Stroke::new(1.35, color));
    painter.circle_filled(tip, 4.0, color.gamma_multiply(0.30));
    painter.circle_filled(tip, 1.75, color);
}

pub fn compatible_frames(a: &Frame, b: &Frame) -> bool {
    a.phase == "pre_optimizer_step"
        && b.phase == a.phase
        && a.subflow == b.subflow
        && a.state_domain == "algorithm_state"
        && b.state_domain == a.state_domain
}

pub fn compatible_objects(
    old: &chipgeom_format::replay::Object,
    new: &chipgeom_format::replay::Object,
) -> bool {
    matches!(new.kind.as_str(), "instance" | "macro")
        && old.kind == new.kind
        && old.master == new.master
        && old.orient == new.orient
        && old.layer == new.layer
        && old.bbox[2] - old.bbox[0] == new.bbox[2] - new.bbox[0]
        && old.bbox[3] - old.bbox[1] == new.bbox[3] - new.bbox[1]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> (Scene, Scene, Vec<Frame>) {
        let old = serde_json::from_value(json!({
            "kind":"instance", "bbox":[0,0,10,10], "master":"INV", "orient":"N"
        }))
        .unwrap();
        let new = serde_json::from_value(json!({
            "kind":"instance", "bbox":[100,40,110,50], "master":"INV", "orient":"N"
        }))
        .unwrap();
        let before = Scene {
            objects: BTreeMap::from([("inst:a".into(), old)]).into(),
            revision: Some(0),
            ..Default::default()
        };
        let after = Scene {
            objects: BTreeMap::from([("inst:a".into(), new)]).into(),
            revision: Some(1),
            ..Default::default()
        };
        let frames = (0..2).map(|i| serde_json::from_value(json!({
            "sequence":i,"elapsed_ns":i*100_000_000,"phase":"pre_optimizer_step",
            "subflow":"run placement","state_domain":"algorithm_state","path":"frame.json","checkpoint":i==0
        })).unwrap()).collect();
        (before, after, frames)
    }

    #[test]
    fn smooth_translation_preserves_samples_and_lands_exactly() {
        let (before, after, frames) = fixture();
        let original = after.clone();
        let target = after.objects["inst:a"].bbox;
        let mut motion = Motion::default();
        motion.begin(&before, &after, &frames);
        assert_eq!(
            motion.bounds("inst:a", target),
            before.objects["inst:a"].bbox
        );
        motion.set_progress(0.5);
        assert_eq!(motion.bounds("inst:a", target), [50, 20, 60, 30]);
        motion.set_progress(1.0);
        assert_eq!(motion.bounds("inst:a", target), target);
        assert!(!motion.active());
        assert_eq!(after, original);
    }

    #[test]
    fn seek_pause_and_structural_changes_never_interpolate() {
        let (before, mut after, mut frames) = fixture();
        let target = after.objects["inst:a"].bbox;
        let mut motion = Motion::default();
        motion.begin(&before, &after, &frames);
        motion.clear();
        assert_eq!(motion.bounds("inst:a", target), target);
        std::sync::Arc::make_mut(
            std::sync::Arc::make_mut(&mut after.objects)
                .get_mut("inst:a")
                .unwrap(),
        )
        .master = "BUF".into();
        motion.begin(&before, &after, &frames);
        assert!(!motion.active());
        std::sync::Arc::make_mut(
            std::sync::Arc::make_mut(&mut after.objects)
                .get_mut("inst:a")
                .unwrap(),
        )
        .master = "INV".into();
        frames[1].phase = "after_legalization".into();
        motion.begin(&before, &after, &frames);
        assert!(!motion.active());
        frames[1].phase = "pre_optimizer_step".into();
        motion.begin(&after, &before, &frames);
        assert!(!motion.active());
    }
}
