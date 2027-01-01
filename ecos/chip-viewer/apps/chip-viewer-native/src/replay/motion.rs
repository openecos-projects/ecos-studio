//! Display-only translation between captured Place samples. Never mutates Scene.
#[cfg(test)]
use chip_view_backend::replay_frames::plan_replay_motion;
use chip_view_backend::replay_frames::ReplayMotionPlan;
#[cfg(test)]
use chipgeom_format::replay::Frame;
use chipgeom_format::replay::Scene;
use std::collections::BTreeMap;

#[derive(Default)]
pub struct Motion {
    starts: BTreeMap<String, [i64; 4]>,
    progress: f64,
    trails: Vec<(String, f32)>,
}

impl Motion {
    pub fn start_bounds(&self, id: &str) -> Option<[i64; 4]> {
        self.starts.get(id).copied()
    }
    pub fn progress(&self) -> f32 {
        self.progress as f32
    }
    pub fn contains(&self, id: &str) -> bool {
        self.starts.contains_key(id)
    }
    pub fn clear(&mut self) {
        self.starts.clear();
        self.trails.clear();
        self.progress = 0.0;
    }

    pub fn active(&self) -> bool {
        !self.starts.is_empty() && self.progress < 1.0
    }

    pub fn set_progress(&mut self, fraction: f64) {
        self.progress = fraction.clamp(0.0, 1.0);
    }

    #[cfg(test)]
    pub fn begin(&mut self, before: &Scene, after: &Scene, frames: &[Frame]) {
        self.install(plan_replay_motion(before, after, frames, &|| true).unwrap());
    }

    pub(super) fn install(&mut self, plan: ReplayMotionPlan) {
        self.progress = 0.0;
        self.starts = plan.starts;
        self.trails = plan.trails;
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
            let center = |b: [i64; 4]| [b[0].midpoint(b[2]), b[1].midpoint(b[3])];
            Some((center(start), center(current), *speed))
        })
    }

    pub fn bounds(&self, id: &str, target: [i64; 4]) -> [i64; 4] {
        let Some(start) = self.starts.get(id) else {
            return target;
        };
        let t = self.progress;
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
    fn motion_handles_extreme_coordinate_differences_and_extents() {
        let (mut before, mut after, frames) = fixture();
        for scene in [&mut before, &mut after] {
            let object = std::sync::Arc::make_mut(&mut scene.objects)
                .values_mut()
                .next()
                .unwrap();
            std::sync::Arc::make_mut(object).bbox = [i64::MIN, i64::MIN, i64::MAX, i64::MAX];
        }
        let object = std::sync::Arc::make_mut(&mut after.objects)
            .values_mut()
            .next()
            .unwrap();
        std::sync::Arc::make_mut(object).bbox = [i64::MIN, i64::MIN + 1, i64::MAX, i64::MAX];
        let mut motion = Motion::default();
        motion.begin(&before, &after, &frames);
        let object = std::sync::Arc::make_mut(&mut after.objects)
            .values_mut()
            .next()
            .unwrap();
        std::sync::Arc::make_mut(object).bbox = [i64::MAX - 1, i64::MAX - 1, i64::MAX, i64::MAX];
        let object = std::sync::Arc::make_mut(&mut before.objects)
            .values_mut()
            .next()
            .unwrap();
        std::sync::Arc::make_mut(object).bbox = [i64::MIN, i64::MIN, i64::MIN + 1, i64::MIN + 1];
        motion.begin(&before, &after, &frames);
        assert_eq!(motion.trails(&after).count(), 1);
    }

    #[test]
    fn smooth_translation_preserves_samples_and_lands_exactly() {
        for (from, to) in [
            ("initial_working_state", "pre_optimizer_step"),
            ("pre_optimizer_step", "pre_optimizer_step"),
            ("initial_working_state", "after_legalization"),
            ("pre_optimizer_step", "after_legalization"),
            ("after_legalization", "after_detailed_placement"),
            ("after_detailed_placement", "placement_end"),
        ] {
            let (before, after, mut frames) = fixture();
            frames[0].phase = from.into();
            frames[1].phase = to.into();
            let original = after.clone();
            let target = after.objects["inst:a"].bbox;
            let mut motion = Motion::default();
            motion.begin(&before, &after, &frames);
            assert!(motion.active(), "{from} → {to}");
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
    }

    #[test]
    fn seek_pause_and_structural_changes_never_interpolate() {
        let (before, mut after, mut frames) = fixture();
        let target = after.objects["inst:a"].bbox;
        let mut motion = Motion::default();
        motion.begin(&before, &after, &frames);
        motion.clear();
        assert_eq!(motion.bounds("inst:a", target), target);
        for structural in [
            serde_json::json!({"kind":"instance", "bbox":[100,40,110,50], "master":"BUF", "orient":"N"}),
            serde_json::json!({"kind":"instance", "bbox":[100,40,115,50], "master":"INV", "orient":"N"}),
            serde_json::json!({"kind":"instance", "bbox":[100,40,110,50], "master":"INV", "orient":"FS"}),
        ] {
            std::sync::Arc::make_mut(&mut after.objects)
                .insert("inst:a".into(), serde_json::from_value(structural).unwrap());
            motion.begin(&before, &after, &frames);
            assert!(!motion.active());
        }
        let (_, after, _) = fixture();
        for phase in ["sizing_committed", "committed_database", "rollback"] {
            frames[1].phase = phase.into();
            motion.begin(&before, &after, &frames);
            assert!(!motion.active(), "{phase}");
        }
        frames[1].phase = "pre_optimizer_step".into();
        frames[1].state_domain = "native_committed".into();
        motion.begin(&before, &after, &frames);
        assert!(!motion.active());
        frames[1].state_domain = "algorithm_state".into();
        motion.begin(&after, &before, &frames);
        assert!(!motion.active());
    }
}
