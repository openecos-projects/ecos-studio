use super::egui;

const DASH_LENGTH: f64 = 8.0;
const STEP: f64 = DASH_LENGTH + 5.0;
const MAX_DASHES: usize = 256;

pub(super) struct FlylineDashes {
    begin: [f64; 2],
    direction: [f64; 2],
    start: f64,
    end: f64,
    first_dash: f64,
}

impl FlylineDashes {
    pub(super) fn clipped(begin: egui::Pos2, end: egui::Pos2, clip: egui::Rect) -> Option<Self> {
        let begin = [f64::from(begin.x), f64::from(begin.y)];
        let delta = [f64::from(end.x) - begin[0], f64::from(end.y) - begin[1]];
        let length = delta[0].hypot(delta[1]);
        if !length.is_finite() || length <= 0.5 {
            return None;
        }
        let direction = delta.map(|value| value / length);
        let mut t0: f64 = 0.0;
        let mut t1: f64 = 1.0;
        // Intersect the segment's parameter interval with each axis slab.
        for (axis, (min, max)) in [(clip.min.x, clip.max.x), (clip.min.y, clip.max.y)]
            .into_iter()
            .enumerate()
        {
            let min = f64::from(min) - begin[axis];
            let max = f64::from(max) - begin[axis];
            if delta[axis] == 0.0 {
                if min > 0.0 || max < 0.0 {
                    return None;
                }
                continue;
            }
            let (a, b) = (min / delta[axis], max / delta[axis]);
            t0 = t0.max(a.min(b));
            t1 = t1.min(a.max(b));
        }
        if t0 >= t1 {
            return None;
        }

        let start = t0 * length;
        let end = t1 * length;
        let phase = start.rem_euclid(STEP);
        let first_dash = if phase < DASH_LENGTH {
            start - phase
        } else {
            start + (STEP - phase)
        };
        Some(Self {
            begin,
            direction,
            start,
            end,
            first_dash,
        })
    }

    pub(super) fn len(&self) -> usize {
        (((self.end - self.first_dash) / STEP).ceil() as usize).min(MAX_DASHES)
    }

    pub(super) fn segments(&self) -> impl Iterator<Item = [egui::Pos2; 2]> + '_ {
        let point = |offset| {
            egui::pos2(
                (self.begin[0] + self.direction[0] * offset) as f32,
                (self.begin[1] + self.direction[1] * offset) as f32,
            )
        };
        (0..self.len()).map(move |index| {
            let offset = self.first_dash + index as f64 * STEP;
            [
                point(offset.max(self.start)),
                point((offset + DASH_LENGTH).min(self.end)),
            ]
        })
    }
}
