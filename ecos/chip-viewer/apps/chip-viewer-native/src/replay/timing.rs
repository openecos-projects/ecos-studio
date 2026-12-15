//! Animate recorded routed geometry. Cell arcs use cell/pin highlights, never flylines.
use crate::timing_route::{Resolver, Route};
use chipgeom_format::replay_analysis::Item;
use egui::{Align2, Color32, FontId, Pos2, Rect, Stroke};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

#[path = "timing_effects.rs"]
mod effects;
use effects::{anchors, comet, pulse_bead, ClockRoutes};

pub const CORNER_SECONDS: f64 = 6.0;
const DRAW_FRACTION: f32 = 0.75;

#[derive(Default)]
pub struct Labels {
    occupied: Vec<Rect>,
    shown: BTreeSet<(i32, i32, String)>,
    pub(super) hud: Option<Rect>,
}

#[derive(Default)]
pub struct TimingPath {
    pub points: Vec<Option<[i64; 2]>>,
    stages: Vec<Stage>,
    clocks: ClockRoutes,
    route_length: f64,
    pub routed: usize,
    pub unresolved: usize,
}
struct Stage {
    route: Option<Arc<Route>>,
    cell: Option<[i64; 4]>,
    delay: Option<f64>,
}

impl TimingPath {
    pub fn resolve(item: &Item, resolver: &mut Resolver) -> Self {
        let mut path = Self {
            clocks: ClockRoutes::resolve(item, |a, b| resolver.route(a, b)),
            ..Self::default()
        };
        let Some(stages) = item.details["stages"].as_array() else {
            path.unresolved = 1;
            return path;
        };
        let start = item.details["start_point"].as_str();
        let first = stages
            .iter()
            .position(|s| s["pin"].as_str() == start)
            .unwrap_or(0);
        let stages = &stages[first..];
        for (i, s) in stages.iter().enumerate() {
            let (pin, instance) = endpoint(s);
            let geometry = resolver.pin(pin, instance);
            path.points.push(geometry.center);
            if i == 0 {
                continue;
            }
            let mut stage = Stage {
                route: None,
                cell: None,
                delay: s["incremental_delay_ns"].as_f64().filter(|v| v.is_finite()),
            };
            let (previous, previous_instance) = endpoint(&stages[i - 1]);
            match s["kind"].as_str() {
                Some("net_arc") => {
                    stage.route = resolver.route((previous, previous_instance), (pin, instance));
                    if let Some(route) = &stage.route {
                        path.routed += 1;
                        path.route_length += route.length;
                    } else {
                        path.unresolved += 1;
                    }
                }
                Some("cell_arc") if !instance.is_empty() && instance == previous_instance => {
                    // No cell-internal route is in the report. Mark its real pin area only.
                    stage.cell = geometry.bbox;
                    if stage.cell.is_none() {
                        path.unresolved += 1;
                    }
                }
                _ => {
                    path.unresolved += 1;
                }
            }
            path.stages.push(stage);
        }
        path
    }

    pub(super) fn paint_clock(
        &self,
        painter: &egui::Painter,
        project: &impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
        progress: f32,
        shown: &mut BTreeSet<*const Route>,
    ) {
        self.clocks.paint(painter, project, progress, shown);
    }

    #[cfg(test)]
    pub fn clock_routes(&self) -> usize {
        self.clocks.count()
    }

    pub(super) fn routed_strokes(&self) -> impl Iterator<Item = &crate::timing_route::Stroke> {
        self.stages
            .iter()
            .filter_map(|s| s.route.as_ref())
            .flat_map(|r| &r.strokes)
    }

    /// Conservative per-plane bounds for data paths and their endpoint labels.
    /// Launch/capture clocks have their own rendering pass.
    pub(super) fn layer_bounds(&self) -> BTreeMap<Option<u16>, [i64; 4]> {
        let mut layers = BTreeMap::<_, [i64; 4]>::new();
        let mut include = |layer, b: [i64; 4]| {
            layers
                .entry(layer)
                .and_modify(|bounds| {
                    bounds[0] = bounds[0].min(b[0]);
                    bounds[1] = bounds[1].min(b[1]);
                    bounds[2] = bounds[2].max(b[2]);
                    bounds[3] = bounds[3].max(b[3]);
                })
                .or_insert(b);
        };
        for stroke in self.routed_strokes() {
            let bounds = [
                stroke.a.x.min(stroke.b.x),
                stroke.a.y.min(stroke.b.y),
                stroke.a.x.max(stroke.b.x),
                stroke.a.y.max(stroke.b.y),
            ];
            include(Some(stroke.a.layer), bounds);
            if stroke.a.layer != stroke.b.layer {
                include(Some(stroke.b.layer), bounds);
                // The projection of a cross-layer segment can enter the frame
                // between its two physical planes. Keep that path queryable.
                include(None, [i64::MIN, i64::MIN, i64::MAX, i64::MAX]);
            }
        }
        for &point in self.points.iter().flatten() {
            let [x, y] = point;
            include(None, [x, y, x, y]);
        }
        for cell in self.stages.iter().filter_map(|stage| stage.cell) {
            include(None, cell);
        }
        layers
    }

    pub(super) fn locate_bounds(&self) -> Option<[i64; 4]> {
        let points = self.points.iter().flatten().copied().chain(
            self.routed_strokes()
                .flat_map(|stroke| [[stroke.a.x, stroke.a.y], [stroke.b.x, stroke.b.y]]),
        );
        chip_view_backend::replay_analysis::report_focus(
            points
                .map(|[x, y]| [x, y, x, y])
                .chain(self.stages.iter().filter_map(|stage| stage.cell)),
        )
    }

    pub fn paint(
        &self,
        painter: &egui::Painter,
        project: &impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
        item: &Item,
        progress: f32,
        occupied: &mut Labels,
        style: PathStyle,
    ) {
        if progress <= 0.0 && !style.details {
            return;
        }
        let color = path_color(item);
        let (core, glow, glow_alpha) = if style.emphasized {
            (2.4, 5.8, 0.28)
        } else {
            (1.35, 3.2, 0.18)
        };
        let ink = color.gamma_multiply(if style.emphasized { 1.0 } else { 0.60 });
        let draw = (progress / DRAW_FRACTION).clamp(0.0, 1.0);
        let drawn: f64 = self
            .stages
            .iter()
            .enumerate()
            .filter_map(|(index, stage)| {
                Some(
                    stage.route.as_ref()?.length
                        * f64::from(segment_progress(draw, self.stages.len(), index)),
                )
            })
            .sum();
        let pulse = (!style.details && progress < 1.0).then(|| {
            if draw < 1.0 {
                drawn
            } else {
                let sweep = (progress - DRAW_FRACTION) / (1.0 - DRAW_FRACTION);
                f64::from(sweep) * self.route_length
            }
        });
        let tail = self.route_length * 0.08;
        let mut traversed = 0.0;
        let mut last_point = None;
        for (i, stage) in self.stages.iter().enumerate() {
            let fraction = segment_progress(draw, self.stages.len(), i);
            if fraction <= 0.0 {
                break;
            }
            if let Some(route) = &stage.route {
                let mut remaining = route.length * fraction as f64;
                let mut label_at = None;
                let stage_start = traversed;
                traversed += route.length;
                let mut distance = 0.0;
                for stroke in &route.strokes {
                    let length = stroke.length();
                    let a = project(stroke.a.x, stroke.a.y, Some(stroke.a.layer));
                    let b = project(stroke.b.x, stroke.b.y, Some(stroke.b.layer));
                    let (Some(a), Some(b)) = (a, b) else {
                        remaining -= length;
                        distance += length;
                        continue;
                    };
                    if label_at.is_none() && distance + length >= route.length * 0.5 {
                        label_at =
                            Some(a.lerp(b, ((route.length * 0.5 - distance) / length) as f32));
                    }
                    let stroke_start = stage_start + distance;
                    distance += length;
                    if remaining <= 0.0 {
                        continue;
                    }
                    let f = (remaining / length).clamp(0.0, 1.0) as f32;
                    let tip = a.lerp(b, f);
                    painter.line_segment(
                        [a, tip],
                        Stroke::new(glow, color.gamma_multiply(glow_alpha)),
                    );
                    painter.line_segment([a, tip], Stroke::new(core, ink));
                    last_point = Some(tip);
                    if let Some(pulse) = pulse {
                        let start = stroke_start;
                        let end = stroke_start + remaining.min(length);
                        if style.emphasized {
                            comet(painter, [a, b], start..=end, length, pulse, tail, color);
                        } else {
                            for bead in [
                                Some(pulse),
                                (draw < 1.0).then(|| drawn * f64::from((progress * 3.0).fract())),
                            ]
                            .into_iter()
                            .flatten()
                            {
                                if start < bead && bead <= end {
                                    pulse_bead(
                                        painter,
                                        a.lerp(b, ((bead - start) / length) as f32),
                                        ink,
                                        false,
                                    );
                                }
                            }
                        }
                    }
                    remaining -= length;
                }
                if style.details && fraction >= 1.0 {
                    if let Some(at) = label_at {
                        label(
                            painter,
                            at,
                            &format!("{} ns", number(stage.delay, false)),
                            color,
                            occupied,
                        );
                    }
                }
            } else if let Some(b) = stage.cell {
                let [Some(p0), Some(p1), Some(p2), Some(p3)] = [
                    project(b[0], b[1], None),
                    project(b[2], b[1], None),
                    project(b[2], b[3], None),
                    project(b[0], b[3], None),
                ] else {
                    continue;
                };
                let points = vec![p0, p1, p2, p3];
                painter.add(egui::Shape::closed_line(
                    points,
                    Stroke::new(1.2, color.gamma_multiply(fraction)),
                ));
                if style.details && fraction >= 1.0 {
                    let Some(center) = project(b[0].midpoint(b[2]), b[1].midpoint(b[3]), None)
                    else {
                        continue;
                    };
                    label(
                        painter,
                        center,
                        &format!("cell {} ns", number(stage.delay, false)),
                        color,
                        occupied,
                    );
                }
            }
        }
        if style.emphasized && !style.details {
            anchors(painter, project, &self.points, ink, progress, DRAW_FRACTION);
        }
        if style.details && draw >= 1.0 {
            if let Some(end) = last_point {
                let d = &item.details;
                label(
                    painter,
                    end,
                    &format!(
                        "{} · slack {} ns\nArrival {} · Required {} ns",
                        d["analysis_type"].as_str().unwrap_or("path"),
                        number(d["slack_ns"].as_f64(), true),
                        number(d["arrival_ns"].as_f64(), false),
                        number(d["required_ns"].as_f64(), false)
                    ),
                    color,
                    occupied,
                );
            }
        }
    }

    pub(super) fn paint_slack(
        &self,
        painter: &egui::Painter,
        project: &impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
        item: &Item,
        occupied: &mut Labels,
    ) {
        if let Some((end, slack)) = self
            .points
            .last()
            .copied()
            .flatten()
            .and_then(|[x, y]| project(x, y, None))
            .zip(slack(item))
        {
            let kind = if analysis_type(item) == "hold" {
                "Hold"
            } else {
                "Setup"
            };
            label(
                painter,
                end,
                &format!("{kind} {slack:+.2} ns"),
                path_color(item),
                occupied,
            );
        }
    }
}

pub(super) struct PathStyle {
    pub emphasized: bool,
    pub details: bool,
}

fn path_color(item: &Item) -> Color32 {
    if analysis_type(item) == "hold" {
        Color32::from_rgb(90, 210, 240)
    } else {
        Color32::from_rgb(255, 177, 92)
    }
}

fn analysis_type(item: &Item) -> &str {
    item.details["analysis_type"].as_str().unwrap_or("")
}

fn slack(item: &Item) -> Option<f64> {
    item.details["slack_ns"]
        .as_f64()
        .or(item.value)
        .filter(|v| v.is_finite())
}

fn endpoint_key(item: &Item) -> &str {
    item.details["end_point"]
        .as_str()
        .filter(|pin| !pin.is_empty())
        .unwrap_or(&item.label)
}

pub(super) fn critical_paths(items: &[Item]) -> Vec<usize> {
    let select = |kind| {
        let mut paths: Vec<_> = items
            .iter()
            .enumerate()
            .filter(|(_, item)| analysis_type(item) == kind)
            .filter_map(|(index, item)| Some((index, slack(item)?)))
            .collect();
        paths.sort_by(|a, b| a.1.total_cmp(&b.1));
        let mut endpoints = BTreeSet::new();
        paths
            .into_iter()
            .filter_map(move |(i, _)| endpoints.insert(endpoint_key(&items[i])).then_some(i))
            .take(3)
    };
    interleave(select("setup"), select("hold")).collect()
}

pub(super) fn slack_paths(items: &[Item], critical: &[usize]) -> Vec<usize> {
    let mut endpoints = BTreeSet::new();
    let mut counts = BTreeMap::new();
    critical
        .iter()
        .copied()
        .filter(|&i| {
            let item = &items[i];
            let count = counts.entry(analysis_type(item)).or_insert(0);
            if *count < 2 && endpoints.insert(endpoint_key(item)) {
                *count += 1;
                true
            } else {
                false
            }
        })
        .collect()
}

pub(super) fn wave_order(items: &[Item], critical: &[usize]) -> Vec<usize> {
    let ordinary = (0..items.len()).filter(|i| !critical.contains(i));
    critical
        .iter()
        .copied()
        .chain(interleave(
            ordinary
                .clone()
                .filter(|&i| analysis_type(&items[i]) != "hold"),
            ordinary.filter(|&i| analysis_type(&items[i]) == "hold"),
        ))
        .collect()
}

fn interleave<T>(
    mut a: impl Iterator<Item = T>,
    mut b: impl Iterator<Item = T>,
) -> impl Iterator<Item = T> {
    std::iter::from_fn(move || match (a.next(), b.next()) {
        (None, None) => None,
        (a, b) => Some([a, b].into_iter().flatten()),
    })
    .flatten()
}

pub(super) fn wave_progress(progress: f32, rank: usize, count: usize) -> f32 {
    let delay = 0.28 * rank as f32 / count.saturating_sub(1).max(1) as f32;
    ((progress - delay) / (1.0 - delay)).clamp(0.0, 1.0)
}

fn endpoint(stage: &serde_json::Value) -> (&str, &str) {
    (
        stage["pin"].as_str().unwrap_or_default(),
        stage["instance"].as_str().unwrap_or_default(),
    )
}

fn number(value: Option<f64>, signed: bool) -> String {
    value.filter(|v| v.is_finite()).map_or_else(
        || "N/A".into(),
        |v| {
            if v != 0.0 && v.abs() < 0.001 {
                format!("{v:.3e}")
            } else if signed {
                format!("{v:+.3}")
            } else {
                format!("{v:.3}")
            }
        },
    )
}

fn segment_progress(progress: f32, count: usize, index: usize) -> f32 {
    (progress * count as f32 - index as f32).clamp(0.0, 1.0)
}

fn label(painter: &egui::Painter, anchor: Pos2, text: &str, color: Color32, occupied: &mut Labels) {
    if !painter.clip_rect().contains(anchor)
        || !occupied.shown.insert((
            anchor.x.round() as i32,
            anchor.y.round() as i32,
            text.to_owned(),
        ))
    {
        return;
    }
    let galley = painter.layout_no_wrap(text.into(), FontId::proportional(10.0), color);
    let size = galley.size() + egui::vec2(8.0, 4.0);
    // Small callouts stay tied to their projected segments in both 2D and 3D.
    // Stagger nearby labels instead of stacking illegible text on the wire.
    let rect = (0..10)
        .map(|i| {
            let offset = egui::vec2(
                8.0,
                (i / 2 + 1) as f32 * 18.0 * if i % 2 == 0 { -1.0 } else { 1.0 },
            );
            let clip = painter.clip_rect().shrink(3.0);
            let position = anchor + offset;
            Rect::from_min_size(
                egui::pos2(
                    position
                        .x
                        .clamp(clip.left(), (clip.right() - size.x).max(clip.left())),
                    position
                        .y
                        .clamp(clip.top(), (clip.bottom() - size.y).max(clip.top())),
                ),
                size,
            )
        })
        .find(|r| {
            painter.clip_rect().contains_rect(*r)
                && occupied.hud.is_none_or(|hud| !hud.intersects(*r))
                && occupied
                    .occupied
                    .iter()
                    .all(|o| !o.intersects(r.expand(2.0)))
        });
    if let Some(rect) = rect {
        let elbow = Pos2::new(rect.center().x, anchor.y);
        painter.add(egui::Shape::line(
            vec![anchor, elbow, rect.center()],
            Stroke::new(0.6, color.gamma_multiply(0.5)),
        ));
        painter.rect_filled(rect, 3.0, Color32::from_rgba_unmultiplied(15, 22, 32, 230));
        painter.text(
            rect.center(),
            Align2::CENTER_CENTER,
            text,
            FontId::proportional(10.0),
            color,
        );
        occupied.occupied.push(rect);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locate_bounds_include_the_detour_and_cell_pin_geometry() {
        use crate::timing_route::{Point, Stroke};

        let point = |x, y| Point { x, y, layer: 0 };
        let path = TimingPath {
            points: vec![Some([0, 0]), None, Some([80, 0])],
            stages: vec![
                Stage {
                    route: Some(Arc::new(Route {
                        strokes: vec![
                            Stroke {
                                a: point(0, 0),
                                b: point(0, 60),
                            },
                            Stroke {
                                a: point(0, 60),
                                b: point(80, 60),
                            },
                            Stroke {
                                a: point(80, 60),
                                b: point(80, 0),
                            },
                        ],
                        length: 200.0,
                    })),
                    cell: None,
                    delay: None,
                },
                Stage {
                    route: None,
                    cell: Some([75, -20, 100, 10]),
                    delay: None,
                },
            ],
            ..Default::default()
        };
        assert_eq!(path.locate_bounds(), Some([0, -20, 100, 60]));
        assert_eq!(path.layer_bounds()[&Some(0)], [0, 0, 80, 60]);
        assert_eq!(path.layer_bounds()[&None], [0, -20, 100, 10]);
        assert_eq!(TimingPath::default().locate_bounds(), None);
    }

    #[test]
    fn setup_and_hold_in_each_corner_share_one_six_second_clip() {
        let mut data:chipgeom_format::replay_analysis::Analysis=serde_json::from_value(serde_json::json!({"schema":"ecos.replay.analysis.v1","views":[
            {"label":"slow · hold","kind":"timing","basis":"final","summary":{"keep":"first"},
                "items":[{"label":"h","value":-5,"details":{"analysis_type":"hold"}}]},
            {"label":"Violations","kind":"drc","basis":"final","items":[{"label":"d"}]},
            {"label":"different display label","kind":"timing","basis":"final","summary":{"corner":"slow"},
                "items":[{"label":"missing","details":{"analysis_type":"setup"}},
                         {"label":"tie 1","value":1,"details":{"analysis_type":"setup"}},
                         {"label":"worst","details":{"analysis_type":"setup","slack_ns":-1}},
                         {"label":"tie 2","value":1,"details":{"analysis_type":"setup"}}]},
            {"label":"fast · setup","kind":"timing","basis":"final","items":[{"label":"f"}]},
            {"label":"unknown · other","kind":"timing","basis":"final","items":[]}]})).unwrap();
        chip_view_backend::timing_report::group_replay_timing(&mut data);
        assert_eq!(
            data.views
                .iter()
                .map(|v| (&*v.label, v.items.len()))
                .collect::<Vec<_>>(),
            vec![
                ("slow", 5),
                ("Violations", 1),
                ("fast", 1),
                ("unknown · other", 0)
            ]
        );
        let slow = &data.views[0];
        assert_eq!(slow.summary["keep"], "first");
        assert_eq!(slow.summary["reported_paths"], 5);
        assert_eq!(
            slow.items
                .iter()
                .map(|item| item.label.as_str())
                .collect::<Vec<_>>(),
            ["worst", "tie 1", "tie 2", "missing", "h"]
        );
        assert_eq!(CORNER_SECONDS, 6.0);
    }
    #[test]
    fn critical_paths_balance_types_and_skip_duplicate_endpoints() {
        let items: Vec<_> = [
            ("hold", "h4", -0.3), ("setup", "s3", 5.0), ("hold", "h1", -0.9),
            ("setup", "s1", 2.0), ("hold", "h2", -0.8), ("setup", "s2", 4.0),
            ("hold", "h3", -0.7), ("setup", "s1", 1.0), ("setup", "s4", 6.0),
        ].into_iter().map(|(kind, endpoint, slack)| Item {
            label: format!("{kind} {slack}"),
            value: Some(0.0),
            details: serde_json::json!({"analysis_type":kind, "end_point":endpoint, "slack_ns":slack}),
            ..Item::default()
        }).collect();
        let critical = critical_paths(&items);
        assert_eq!(critical, [7, 2, 5, 4, 1, 6]);
        assert_eq!(slack_paths(&items, &critical), [7, 2, 5, 4]);
        assert_eq!(wave_order(&items, &critical), [7, 2, 5, 4, 1, 6, 3, 0, 8]);
    }

    #[test]
    fn full_wave_starts_with_critical_paths_and_finishes_every_recorded_path() {
        assert_eq!(wave_progress(0.2, 0, 40), 0.2);
        assert_eq!(wave_progress(0.27, 39, 40), 0.0);
        assert_eq!(wave_progress(0.28, 39, 40), 0.0);
        assert!(wave_progress(0.281, 39, 40) > 0.0);
        for rank in 0..40 {
            assert!(wave_progress(0.83, rank, 40) >= DRAW_FRACTION);
            assert_eq!(wave_progress(1.0, rank, 40), 1.0);
        }
        assert_eq!(wave_progress(0.5, 0, 1), 0.5);
    }

    #[test]
    fn segment_tip_is_continuous_and_unknown_delay_is_not_zero() {
        assert!((segment_progress(0.21, 4, 0) - 0.84).abs() < 1e-6);
        assert!((segment_progress(0.22, 4, 0) - 0.88).abs() < 1e-6);
        assert_eq!(number(None, false), "N/A");
    }
}
