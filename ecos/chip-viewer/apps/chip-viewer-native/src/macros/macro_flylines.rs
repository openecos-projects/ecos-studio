use std::collections::{BTreeMap, BTreeSet, HashMap};

use chip_view_db::ChipViewDb;
use chipgeom_format::Rect32;

use crate::macro_orient::MacroOrientation;
use crate::macro_staging::instance_shape;

const FLYLINE_BUDGET: usize = 256;

pub(crate) type Position = [f64; 2];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Pose {
    pub rect: Rect32,
    pub orient: MacroOrientation,
}

impl Pose {
    pub fn project(self, local: Position) -> Position {
        let [x, y] = self.orient.orient_point(local);
        let [cx, cy] = center(self.rect);
        let [w, h] = extent(self.rect);
        [cx + x * w, cy + y * h]
    }

    pub fn local(self, point: Position) -> Position {
        let [cx, cy] = center(self.rect);
        let [w, h] = extent(self.rect);
        self.orient
            .inverse_point([(point[0] - cx) / w.max(1.0), (point[1] - cy) / h.max(1.0)])
    }

    pub fn map_rect(self, rect: Rect32, to: Self) -> Rect32 {
        let [x0, y0] = to.project(self.local([f64::from(rect.lx), f64::from(rect.ly)]));
        let [x1, y1] = to.project(self.local([f64::from(rect.hx), f64::from(rect.hy)]));
        Rect32 {
            lx: x0.min(x1).round() as i32,
            ly: y0.min(y1).round() as i32,
            hx: x0.max(x1).round() as i32,
            hy: y0.max(y1).round() as i32,
        }
    }
}

fn center(rect: Rect32) -> Position {
    [
        (f64::from(rect.lx) + f64::from(rect.hx)) * 0.5,
        (f64::from(rect.ly) + f64::from(rect.hy)) * 0.5,
    ]
}

fn extent(rect: Rect32) -> Position {
    [
        f64::from(rect.hx) - f64::from(rect.lx),
        f64::from(rect.hy) - f64::from(rect.ly),
    ]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum FlylineKind {
    Macro,
    Io,
}

#[derive(Debug, PartialEq)]
pub(crate) struct Flyline {
    pub from: Position,
    pub to: Position,
    pub kind: FlylineKind,
}

enum Endpoint {
    Macro { name: String, local: Position },
    Io(Position),
    Fixed(Position),
}

impl Endpoint {
    fn position(&self, placements: &BTreeMap<String, Pose>) -> Option<Position> {
        match self {
            Self::Macro { name, local } => Some(placements.get(name)?.project(*local)),
            Self::Io(point) | Self::Fixed(point) => Some(*point),
        }
    }
}

#[derive(Default)]
pub(crate) struct MacroNets(Vec<Vec<Endpoint>>);

#[derive(Default, PartialEq)]
pub(crate) struct FlylineReview {
    pub lines: Vec<Flyline>,
    pub hpwl: f64,
    pub delta: f64,
    pub measured_nets: usize,
}

impl MacroNets {
    pub fn load(
        db: &ChipViewDb,
        staged_names: &BTreeSet<String>,
        selection: &BTreeSet<String>,
        poses: &BTreeMap<String, Pose>,
    ) -> Self {
        let names = selection
            .iter()
            .flat_map(|name| db.connectivity_for_instance(name))
            .map(|endpoint| endpoint.net_name.as_str())
            .collect::<BTreeSet<_>>();
        let mut fixed_boxes = HashMap::new();
        Self(
            names
                .into_iter()
                .map(|net| {
                    db.connectivity_for_net(net)
                        .into_iter()
                        .filter_map(|endpoint| {
                            let name = endpoint.instance_name.as_str();
                            let io = endpoint.endpoint_type.eq_ignore_ascii_case("io")
                                || name.is_empty();
                            let endpoint_instance = if io { "" } else { name };
                            let pin = db
                                .resolve_endpoint_pins(&[(endpoint_instance, &endpoint.pin_name)])
                                .first()
                                .and_then(|geometry| geometry.pin_bbox)
                                .or_else(|| {
                                    db.query_endpoint_pin_name(
                                        endpoint_instance,
                                        &endpoint.pin_name,
                                    )
                                    .into_iter()
                                    .filter_map(|id| db.resolve_shape_id(id))
                                    .map(|shape| shape.bbox)
                                    .reduce(rect_union)
                                })
                                .map(center);
                            if io {
                                return pin.map(Endpoint::Io);
                            }
                            if let Some(pose) = poses.get(name) {
                                let local = if staged_names.contains(name) {
                                    [0.0; 2]
                                } else {
                                    pin.map_or([0.0; 2], |point| pose.local(point))
                                };
                                return Some(Endpoint::Macro {
                                    name: name.to_owned(),
                                    local,
                                });
                            }
                            let point = pin.or_else(|| {
                                *fixed_boxes.entry(name).or_insert_with(|| {
                                    instance_shape(db, name).map(|shape| center(shape.bbox))
                                })
                            })?;
                            Some(Endpoint::Fixed(point))
                        })
                        .collect()
                })
                .collect(),
        )
    }

    pub fn review(
        &self,
        selection: &BTreeSet<String>,
        placements: &BTreeMap<String, Pose>,
        baseline: &BTreeMap<String, Pose>,
    ) -> FlylineReview {
        let mut review = FlylineReview::default();
        for net in &self.0 {
            if let (Some(live), Some(base)) = (hpwl(net, placements), hpwl(net, baseline)) {
                review.hpwl += live;
                review.delta += live - base;
                review.measured_nets += 1;
            }
            if review.lines.len() == FLYLINE_BUDGET {
                continue;
            }
            let mut origins = BTreeSet::new();
            for endpoint in net {
                let Endpoint::Macro { name, .. } = endpoint else {
                    continue;
                };
                if !selection.contains(name) || !origins.insert(name) {
                    continue;
                }
                let Some(origin) = endpoint.position(placements) else {
                    continue;
                };
                for target in net {
                    let kind = match target {
                        Endpoint::Macro { name: to, .. }
                            if to != name && (!selection.contains(to) || !origins.contains(to)) =>
                        {
                            FlylineKind::Macro
                        }
                        Endpoint::Io(_) => FlylineKind::Io,
                        _ => continue,
                    };
                    if let Some(to) = target.position(placements).filter(|to| *to != origin) {
                        review.lines.push(Flyline {
                            from: origin,
                            to,
                            kind,
                        });
                    }
                    if review.lines.len() == FLYLINE_BUDGET {
                        break;
                    }
                }
                if review.lines.len() == FLYLINE_BUDGET {
                    break;
                }
            }
        }
        review
    }
}

fn hpwl(net: &[Endpoint], placements: &BTreeMap<String, Pose>) -> Option<f64> {
    let mut points = net
        .iter()
        .filter_map(|endpoint| endpoint.position(placements));
    let (first, second) = (points.next()?, points.next()?);
    let bounds = points.fold(
        [
            first[0].min(second[0]),
            first[1].min(second[1]),
            first[0].max(second[0]),
            first[1].max(second[1]),
        ],
        |bounds, [x, y]| {
            [
                bounds[0].min(x),
                bounds[1].min(y),
                bounds[2].max(x),
                bounds[3].max(y),
            ]
        },
    );
    Some((bounds[2] - bounds[0]) + (bounds[3] - bounds[1]))
}

fn rect_union(a: Rect32, b: Rect32) -> Rect32 {
    Rect32 {
        lx: a.lx.min(b.lx),
        ly: a.ly.min(b.ly),
        hx: a.hx.max(b.hx),
        hy: a.hy.max(b.hy),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pose(x: i32, orient: MacroOrientation) -> Pose {
        Pose {
            rect: Rect32 {
                lx: x,
                ly: 0,
                hx: x + 10,
                hy: 10,
            },
            orient,
        }
    }

    #[test]
    fn flylines_follow_transformed_macro_pins_and_hpwl_counts_each_net_once() {
        let nets = MacroNets(vec![vec![
            Endpoint::Macro {
                name: "A".into(),
                local: [-0.5, -0.5],
            },
            Endpoint::Macro {
                name: "B".into(),
                local: [0.0, 0.0],
            },
            Endpoint::Io([40.0, 20.0]),
            Endpoint::Fixed([25.0, 30.0]),
        ]]);
        let baseline = BTreeMap::from([
            ("A".into(), pose(0, MacroOrientation::R0)),
            ("B".into(), pose(20, MacroOrientation::R0)),
        ]);
        let mut live = baseline.clone();
        live.insert("A".into(), pose(2, MacroOrientation::My));
        let review = nets.review(&BTreeSet::from(["A".into(), "B".into()]), &live, &baseline);
        assert_eq!(
            (review.hpwl, review.delta, review.measured_nets),
            (58.0, -12.0, 1)
        );
        assert_eq!(
            review.lines,
            [
                Flyline {
                    from: [12.0, 0.0],
                    to: [25.0, 5.0],
                    kind: FlylineKind::Macro
                },
                Flyline {
                    from: [12.0, 0.0],
                    to: [40.0, 20.0],
                    kind: FlylineKind::Io
                },
                Flyline {
                    from: [25.0, 5.0],
                    to: [40.0, 20.0],
                    kind: FlylineKind::Io
                },
            ]
        );
    }

    #[test]
    fn flyline_budget_does_not_truncate_hpwl() {
        let nets = MacroNets(
            (0..=FLYLINE_BUDGET)
                .map(|_| {
                    vec![
                        Endpoint::Macro {
                            name: "A".into(),
                            local: [0.0, 0.0],
                        },
                        Endpoint::Io([15.0, 5.0]),
                    ]
                })
                .collect(),
        );
        let placements = BTreeMap::from([("A".into(), pose(0, MacroOrientation::R0))]);
        let review = nets.review(&BTreeSet::from(["A".into()]), &placements, &placements);
        assert_eq!(review.lines.len(), FLYLINE_BUDGET);
        assert_eq!(review.measured_nets, FLYLINE_BUDGET + 1);
        assert_eq!(review.hpwl, 10.0 * (FLYLINE_BUDGET + 1) as f64);
    }
}
