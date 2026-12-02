//! Signal accents follow the same native strokes as the timing overlay.
use super::endpoint;
use crate::timing_route::Route;
use chipgeom_format::replay_analysis::Item;
use egui::{Color32, Painter, Pos2, Stroke};
use std::{collections::BTreeSet, ops::RangeInclusive, sync::Arc};

const CLOCK_FRACTION: f32 = 0.24;
const MAX_CLOCK_ARCS: usize = 32;

#[derive(Default)]
pub(super) struct ClockRoutes([Vec<Arc<Route>>; 2]);

impl ClockRoutes {
    pub fn resolve(
        item: &Item,
        mut resolve: impl FnMut((&str, &str), (&str, &str)) -> Option<Arc<Route>>,
    ) -> Self {
        Self(["launch_clock_path", "capture_clock_path"].map(|key| {
            let Some(stages) = item.details[key].as_array() else {
                return Vec::new();
            };
            let mut seen = BTreeSet::new();
            stages
                .windows(2)
                .take(MAX_CLOCK_ARCS)
                .filter_map(|stage| {
                    let (a, b) = (endpoint(&stage[0]), endpoint(&stage[1]));
                    // The report also lists in-cell clock arcs. The native
                    // route resolver handles only actual point-to-point nets.
                    if a.0.is_empty()
                        || b.0.is_empty()
                        || a == b
                        || (!a.1.is_empty() && a.1 == b.1)
                        || !seen.insert((a, b))
                    {
                        return None;
                    }
                    resolve(a, b)
                })
                .collect()
        }))
    }

    #[cfg(test)]
    pub fn count(&self) -> usize {
        self.0.iter().map(Vec::len).sum()
    }

    pub fn paint(
        &self,
        painter: &Painter,
        project: &impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
        progress: f32,
        shown: &mut BTreeSet<*const Route>,
    ) {
        if !(0.0..CLOCK_FRACTION).contains(&progress) {
            return;
        }
        let time = progress / CLOCK_FRACTION;
        let sweep = (time / 0.80).min(1.0);
        let fade = ((1.0 - time) / 0.20).min(1.0);
        let color = Color32::from_rgb(174, 199, 255).gamma_multiply(0.42 * fade);
        for chain in &self.0 {
            let length: f64 = chain.iter().map(|r| r.length).sum();
            let mut remaining = length * f64::from(sweep);
            for route in chain {
                if remaining <= 0.0 {
                    break;
                }
                if !shown.insert(Arc::as_ptr(route)) {
                    remaining -= route.length;
                    continue;
                }
                for stroke in &route.strokes {
                    if remaining <= 0.0 {
                        break;
                    }
                    let length = stroke.length();
                    let fraction = (remaining / length).min(1.0) as f32;
                    let points = [stroke.a, stroke.b].map(|p| project(p.x, p.y, Some(p.layer)));
                    if let [Some(a), Some(b)] = points {
                        let tip = a.lerp(b, fraction);
                        painter.line_segment([a, tip], Stroke::new(1.2, color));
                        if remaining <= length {
                            painter.circle_filled(tip, 1.6, Color32::WHITE.gamma_multiply(fade));
                        }
                    }
                    remaining -= length;
                }
            }
        }
    }
}

pub(super) fn pulse_bead(painter: &Painter, tip: Pos2, color: Color32, emphasized: bool) {
    let (glow, core) = if emphasized { (4.5, 1.8) } else { (2.8, 1.15) };
    painter.circle_filled(tip, glow, color.gamma_multiply(0.42));
    let ink = if emphasized {
        Color32::WHITE
    } else {
        color.lerp_to_gamma(Color32::WHITE, 0.45)
    };
    painter.circle_filled(tip, core, ink);
}

pub(super) fn comet(
    painter: &Painter,
    [a, b]: [Pos2; 2],
    visible: RangeInclusive<f64>,
    length: f64,
    head: f64,
    tail: f64,
    color: Color32,
) {
    if head < *visible.start() || head - tail > *visible.end() {
        return;
    }
    let at = |distance| a.lerp(b, ((distance - visible.start()) / length) as f32);
    for (from, to, width, alpha) in [
        (1.0, 0.66, 3.0, 0.25),
        (0.66, 0.33, 4.2, 0.46),
        (0.33, 0.0, 5.4, 0.75),
    ] {
        let start = (head - tail * from).max(*visible.start());
        let end = (head - tail * to).min(*visible.end());
        if start < end {
            painter.line_segment(
                [at(start), at(end)],
                Stroke::new(width, color.gamma_multiply(alpha)),
            );
        }
    }
    if *visible.start() < head && head <= *visible.end() {
        pulse_bead(painter, at(head), color, true);
    }
}

pub(super) fn anchors(
    painter: &Painter,
    project: &impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
    points: &[Option<[i64; 2]>],
    color: Color32,
    progress: f32,
    draw_fraction: f32,
) {
    let pin = |point: Option<&Option<[i64; 2]>>| {
        let [x, y] = (*point?)?;
        project(x, y, None)
    };
    let dot = |at: Pos2, strength| {
        painter.circle_filled(at, 4.3, color.gamma_multiply(0.28 * strength));
        painter.circle_filled(at, 1.9, color.gamma_multiply(strength));
    };
    if let Some(start) = pin(points.first()) {
        dot(start, 1.0);
    }
    if let Some(end) = pin(points.last()) {
        let ripple = ((progress - draw_fraction) / (1.0 - draw_fraction)).clamp(0.0, 1.0);
        dot(end, 0.36 + 0.64 * (progress / draw_fraction).min(1.0));
        if (draw_fraction..1.0).contains(&progress) {
            painter.circle_stroke(
                end,
                3.5 + 9.0 * ripple,
                Stroke::new(1.1, color.gamma_multiply(0.78 * (1.0 - ripple))),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn clock_prelude_resolves_recorded_net_pairs_and_handles_absent_details() {
        let missing = ClockRoutes::resolve(&Item::default(), |_, _| panic!("No clock path"));
        assert_eq!(missing.count(), 0);
        let clock = Item {
            details: json!({"launch_clock_path": [],
                "capture_clock_path": [{"pin":"clk"},
                    {"pin":"buf:A","instance":"buf"}, {"pin":"buf:Y","instance":"buf"},
                    {"pin":"reg:CK","instance":"reg"}]}),
            ..Item::default()
        };
        let mut pairs = Vec::new();
        let paths = ClockRoutes::resolve(&clock, |a, b| {
            pairs.push((a.0.to_owned(), b.0.to_owned()));
            Some(Arc::new(Route::default()))
        });
        assert_eq!(
            pairs,
            [
                ("clk".into(), "buf:A".into()),
                ("buf:Y".into(), "reg:CK".into())
            ]
        );
        assert_eq!(paths.count(), 2);
        assert_eq!(ClockRoutes::resolve(&clock, |_, _| None).count(), 0);
    }
}
