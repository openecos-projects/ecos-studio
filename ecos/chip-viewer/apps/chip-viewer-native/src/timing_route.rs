//! Resolve a timing net arc against the same native geometry used by the STA viewer.
//! No flylines: every XY stroke stays inside a selected wire/via rectangle.
use chip_view_backend::timing_route::{make_timing_route_graph, TimingRouteGraph, TimingRouteNode};
use chipgeom_format::Rect32;
use std::collections::BTreeMap;
use std::sync::Arc;

const MAX_NET_SHAPES: usize = 4096;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: i64,
    pub y: i64,
    pub layer: u16,
}
#[derive(Clone, Copy, Debug)]
pub struct Stroke {
    pub a: Point,
    pub b: Point,
}
impl Stroke {
    pub fn length(&self) -> f64 {
        ((self.a.x - self.b.x).abs() + (self.a.y - self.b.y).abs()).max(1) as f64
    }
}
#[derive(Clone, Debug, Default)]
pub struct Route {
    pub strokes: Vec<Stroke>,
    pub length: f64,
}
#[derive(Clone, Debug)]
struct Shape {
    bbox: Rect32,
    layer: u16,
    // All layers/cuts of one real via share this native owner path.
    via: Option<ViaIdentity>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ViaIdentity(u64);
impl From<&Shape> for TimingRouteNode {
    fn from(shape: &Shape) -> Self {
        let bounds = shape.bbox;
        Self {
            bounds: [bounds.lx, bounds.ly, bounds.hx, bounds.hy],
            layer: u64::from(shape.layer),
            via_id: shape.via.map_or(u64::MAX, |via| via.0),
            legacy_via: false,
        }
    }
}
#[derive(Clone, Default)]
pub struct Pin {
    pub center: Option<[i64; 2]>,
    pub bbox: Option<[i64; 4]>,
    net: Option<String>,
    shapes: Vec<Shape>,
}

enum Layout {
    Captured(Arc<chip_view_backend::LegacyReplaySession>),
    Native(Arc<chip_view_backend::BackendSession>),
}

pub struct Resolver {
    layout: Layout,
    pins: BTreeMap<String, Pin>,
    nets: BTreeMap<String, Graph>,
    routes: BTreeMap<(String, String), Option<Arc<Route>>>,
}
impl Resolver {
    pub fn captured(session: Arc<chip_view_backend::LegacyReplaySession>) -> Self {
        Self::from_layout(Layout::Captured(session))
    }

    pub fn native(session: Arc<chip_view_backend::BackendSession>) -> Self {
        Self::from_layout(Layout::Native(session))
    }

    fn from_layout(layout: Layout) -> Self {
        Self {
            layout,
            pins: BTreeMap::new(),
            nets: BTreeMap::new(),
            routes: BTreeMap::new(),
        }
    }
    pub fn pin(&mut self, full: &str, instance: &str) -> Pin {
        if let Some(pin) = self.pins.get(full) {
            return pin.clone();
        }
        let local = if instance.is_empty() {
            full
        } else {
            full.strip_prefix(instance)
                .and_then(|s| s.strip_prefix(':').or_else(|| s.strip_prefix('/')))
                .unwrap_or(full)
        };
        let (net, shapes) = match &self.layout {
            Layout::Native(session) => session.timing_endpoint(instance, local).map_or_else(
                |_| (None, Vec::new()),
                |endpoint| {
                    let shapes = endpoint
                        .shapes
                        .into_iter()
                        .filter_map(|shape| {
                            let bounds = shape.bounds;
                            Some(Shape {
                                bbox: Rect32 {
                                    lx: bounds.ll_x,
                                    ly: bounds.ll_y,
                                    hx: bounds.ur_x,
                                    hy: bounds.ur_y,
                                },
                                layer: shape.layer.try_into().ok()?,
                                via: None,
                            })
                        })
                        .collect();
                    ((!endpoint.net.is_empty()).then_some(endpoint.net), shapes)
                },
            ),
            Layout::Captured(session) => session.endpoint(instance, local).map_or_else(
                |_| (None, Vec::new()),
                |endpoint| {
                    let shapes = endpoint
                        .shapes
                        .into_iter()
                        .map(|shape| Shape {
                            bbox: Rect32 {
                                lx: shape.bounds[0],
                                ly: shape.bounds[1],
                                hx: shape.bounds[2],
                                hy: shape.bounds[3],
                            },
                            layer: shape.layer,
                            via: None,
                        })
                        .collect();
                    ((!endpoint.net.is_empty()).then_some(endpoint.net), shapes)
                },
            ),
        };
        let bbox = shapes.iter().map(|s| s.bbox).reduce(|a, b| Rect32 {
            lx: a.lx.min(b.lx),
            ly: a.ly.min(b.ly),
            hx: a.hx.max(b.hx),
            hy: a.hy.max(b.hy),
        });
        let pin = Pin {
            center: bbox.map(center),
            bbox: bbox.map(|b| [b.lx.into(), b.ly.into(), b.hx.into(), b.hy.into()]),
            net,
            shapes,
        };
        self.pins.insert(full.to_owned(), pin.clone());
        pin
    }
    pub fn route(&mut self, source: (&str, &str), sink: (&str, &str)) -> Option<Arc<Route>> {
        let key = (source.0.to_owned(), sink.0.to_owned());
        if let Some(route) = self.routes.get(&key) {
            return route.clone();
        }
        let a = self.pin(source.0, source.1);
        let b = self.pin(sink.0, sink.1);
        let result = self.connect(&a, &b).map(Arc::new);
        self.routes.insert(key, result.clone());
        result
    }
    fn connect(&mut self, a: &Pin, b: &Pin) -> Option<Route> {
        let net = a.net.as_ref().filter(|net| Some(*net) == b.net.as_ref())?;
        if !self.nets.contains_key(net) {
            let shapes = match &self.layout {
                Layout::Native(session) => {
                    let geometry = session.timing_net_geometry(net, MAX_NET_SHAPES).ok()?;
                    // Incomplete geometry cannot serve as a connectivity graph.
                    if geometry.truncated {
                        return None;
                    }
                    geometry
                        .shapes
                        .into_iter()
                        .filter_map(|shape| {
                            let bounds = shape.bounds;
                            Some(Shape {
                                bbox: Rect32 {
                                    lx: bounds.ll_x,
                                    ly: bounds.ll_y,
                                    hx: bounds.ur_x,
                                    hy: bounds.ur_y,
                                },
                                layer: shape.layer.try_into().ok()?,
                                via: (shape.via_id != u64::MAX)
                                    .then_some(ViaIdentity(shape.via_id)),
                            })
                        })
                        .collect()
                }
                Layout::Captured(session) => {
                    let geometry = session.net_geometry(net, MAX_NET_SHAPES).ok()?;
                    if geometry.truncated {
                        return None;
                    }
                    geometry
                        .shapes
                        .into_iter()
                        .map(|shape| Shape {
                            bbox: Rect32 {
                                lx: shape.bounds[0],
                                ly: shape.bounds[1],
                                hx: shape.bounds[2],
                                hy: shape.bounds[3],
                            },
                            layer: shape.layer,
                            via: (shape.via_id != u64::MAX).then_some(ViaIdentity(shape.via_id)),
                        })
                        .collect()
                }
            };
            self.nets.insert(net.clone(), Graph::new(shapes));
        }
        self.nets.get(net)?.route(&a.shapes, &b.shapes)
    }
}

struct Graph(TimingRouteGraph);

impl Graph {
    fn new(shapes: Vec<Shape>) -> Self {
        Self(make_timing_route_graph(
            shapes.iter().map(TimingRouteNode::from).collect(),
        ))
    }

    fn route(&self, sources: &[Shape], sinks: &[Shape]) -> Option<Route> {
        let source = sources
            .iter()
            .map(TimingRouteNode::from)
            .collect::<Vec<_>>();
        let sink = sinks.iter().map(TimingRouteNode::from).collect::<Vec<_>>();
        let strokes = self.0.strokes(&source, &sink);
        if strokes.is_empty() {
            return None;
        }
        let point = |pt: chip_view_backend::timing_route::TimingRoutePoint| Point {
            x: pt.x,
            y: pt.y,
            layer: pt.layer as u16,
        };
        let strokes = strokes
            .into_iter()
            .map(|stroke| Stroke {
                a: point(stroke.start),
                b: point(stroke.end),
            })
            .collect::<Vec<_>>();
        Some(Route {
            length: strokes.iter().map(Stroke::length).sum(),
            strokes,
        })
    }
}

fn center(b: Rect32) -> [i64; 2] {
    [
        (i64::from(b.lx) + i64::from(b.hx)) / 2,
        (i64::from(b.ly) + i64::from(b.hy)) / 2,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    fn shape(b: [i32; 4], layer: u16) -> Shape {
        Shape {
            bbox: Rect32 {
                lx: b[0],
                ly: b[1],
                hx: b[2],
                hy: b[3],
            },
            layer,
            via: None,
        }
    }
    #[test]
    fn follows_real_dogleg_and_excludes_dead_end_without_diagonals() {
        let graph = Graph::new(vec![
            shape([0, 0, 50, 4], 1),
            shape([46, 0, 50, 60], 1),
            shape([46, 56, 100, 60], 1),
            shape([20, -40, 24, 0], 1),
        ]);
        let route = graph
            .route(&[shape([0, 0, 4, 4], 1)], &[shape([96, 56, 100, 60], 1)])
            .unwrap();
        assert!(route.strokes.iter().any(|s| s.a.y == 58 && s.b.y == 58));
        for stroke in route.strokes {
            assert!(stroke.a.x == stroke.b.x || stroke.a.y == stroke.b.y);
            assert!(stroke.a.y >= 0 && stroke.b.y >= 0);
        }
    }
    #[test]
    fn only_a_real_via_crosses_layers_and_missing_route_stays_missing() {
        let source = shape([0, 0, 10, 4], 1);
        let sink = shape([10, 0, 20, 4], 3);
        assert!(Graph::new(vec![source.clone(), sink.clone()])
            .route(std::slice::from_ref(&source), std::slice::from_ref(&sink))
            .is_none());
        let mut lower = shape([8, 0, 12, 4], 1);
        lower.via = Some(ViaIdentity(7));
        let mut upper = shape([8, 0, 12, 4], 3);
        upper.via = lower.via;
        let graph = Graph::new(vec![
            source.clone(),
            lower.clone(),
            upper.clone(),
            sink.clone(),
        ]);
        let route = graph
            .route(std::slice::from_ref(&source), std::slice::from_ref(&sink))
            .unwrap();
        assert!(route
            .strokes
            .iter()
            .any(|s| s.a.layer != s.b.layer && s.a.x == s.b.x && s.a.y == s.b.y));
        upper.via = Some(ViaIdentity(8));
        assert!(Graph::new(vec![source.clone(), lower, upper, sink.clone()])
            .route(&[source], &[sink])
            .is_none());
    }
}
