//! Resolve tree selections against this recording's exact object names.
use super::ReplayApp;
use crate::clock_tree::LayoutTarget;

use chip_view_backend::replay_analysis::{
    build_replay_clock_focus, ReplayAnalysisObjectKind as Kind, ReplayClockFocusIndex,
    ReplayClockFocusObject,
};
use chipgeom_format::replay::Scene;
use chipgeom_reader::ClockTreeSnapshot;
use std::collections::HashSet;

pub(super) struct ClockFocus {
    revision: usize,
    index: ReplayClockFocusIndex,
}

impl ClockFocus {
    pub(super) fn build(scene: &Scene, tree: &ClockTreeSnapshot) -> Option<Self> {
        let revision = scene.revision?;
        let mut instances = HashSet::new();
        let mut ports = HashSet::new();
        for node in &tree.nodes {
            if let Some(name) = tree.node_instance(node).filter(|s| !s.is_empty()) {
                instances.insert(name);
            } else if let Some(name) = tree.node_pin(node).filter(|s| !s.is_empty()) {
                ports.insert(name);
            }
        }
        let nets: HashSet<_> = tree
            .edges
            .iter()
            .filter_map(|edge| tree.string(edge.net_offset, edge.net_size))
            .filter(|s| !s.is_empty())
            .collect();

        let mut objects = Vec::new();
        for (id, object) in scene.objects.iter() {
            let mut add = |kind, name: &str| {
                objects.push(ReplayClockFocusObject {
                    kind,
                    id: id.clone(),
                    name: name.to_owned(),
                    bounds: object.bbox,
                });
            };
            match object.kind.as_str() {
                "instance" | "macro"
                    if object
                        .attributes
                        .get("placed")
                        .and_then(serde_json::Value::as_bool)
                        != Some(false) =>
                {
                    if instances.contains(object.name.as_str()) {
                        add(Kind::Instance, &object.name);
                    }
                    if let Some(name) = id.strip_prefix("inst:") {
                        if name != object.name && instances.contains(name) {
                            add(Kind::Instance, name);
                        }
                    }
                }
                "pin" if ports.contains(object.name.as_str()) => add(Kind::Pin, &object.name),
                "wire" | "via" | "route_patch" | "pdn" if nets.contains(object.name.as_str()) => {
                    add(Kind::NetShape, &object.name);
                }
                _ => {}
            }
        }
        Some(Self {
            revision,
            index: build_replay_clock_focus(&objects),
        })
    }
}

impl ReplayApp {
    pub(super) fn set_focus(&mut self, focus: Option<[i64; 4]>) {
        self.focus = focus;
        self.pan_2d = [0.0; 2];
    }

    pub(super) fn fit_2d(&mut self) {
        self.zoom = 1.0;
        self.set_focus(None);
        self.selected_objects.clear();
    }

    pub(super) fn fit_views(&mut self) {
        self.fit_2d();
        self.view3d.fit_requested = true;
        self.view3d.z_scale_manual = false;
    }

    pub(super) fn focus_bounds(&mut self, [lx, ly, hx, hy]: [i64; 4]) {
        let width = i128::from(hx) - i128::from(lx);
        let height = i128::from(hy) - i128::from(ly);
        let margin = (width.max(height) / 4).max(1000) as i64;
        self.set_focus(Some([
            lx.saturating_sub(margin),
            ly.saturating_sub(margin),
            hx.saturating_add(margin),
            hy.saturating_add(margin),
        ]));
        self.zoom = 1.0;
        self.playing = false;
    }

    pub(super) fn focus_clock_target(&mut self, target: LayoutTarget) {
        let Some(focus) = self.clock_focus.as_ref().filter(|focus| {
            self.recording
                .as_ref()
                .and_then(|record| record.scene.revision)
                == Some(focus.revision)
        }) else {
            return;
        };
        let (instance, port, nets, point) = match target {
            LayoutTarget::Node {
                node,
                parent_net_names,
                child_net_names,
                ..
            } => {
                let nets = parent_net_names
                    .into_iter()
                    .chain(child_net_names)
                    .collect::<Vec<_>>();
                let point = node
                    .position_valid
                    .then_some([i64::from(node.x_dbu), i64::from(node.y_dbu)]);
                let port = if node.instance_name.is_empty() {
                    node.pin_name
                } else {
                    String::new()
                };
                (node.instance_name, port, nets, point)
            }
            LayoutTarget::Net(net) => (String::new(), String::new(), vec![net], None),
        };
        let matches = focus.index.locate(&instance, &port, &nets);
        let bounds = (!matches.ids.is_empty()).then_some(matches.bounds);
        self.selected_objects = matches.ids.into_iter().collect();
        if let Some(bounds) = bounds.or_else(|| point.map(|[x, y]| [x, y, x, y])) {
            self.focus_bounds(bounds);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chipgeom_format::{ClockEdgeRecord, ClockNodeRecord};

    #[test]
    fn clock_focus_matches_captured_ports_instances_and_net_shapes_once() {
        let scene = Scene {
            revision: Some(3),
            objects: serde_json::from_value(serde_json::json!({
                "inst:BUF": {"kind":"macro","name":"logical_buf","bbox":[8,8,10,10]},
                "inst:unplaced": {"kind":"instance","name":"BUF","bbox":[-99,0,0,99],
                                  "placed":false},
                "pin:clk": {"kind":"pin","name":"clk","bbox":[0,0,2,2]},
                "track:clk": {"kind":"track_grid","name":"clk","bbox":[-9,-9,30,30]},
                "via:clk": {"kind":"via","name":"clk","bbox":[3,3,4,4]},
                "patch:clk": {"kind":"route_patch","name":"clk","bbox":[5,5,7,7]}
            }))
            .unwrap(),
            ..Default::default()
        };
        let tree = ClockTreeSnapshot {
            strings: b"BUFclk".to_vec(),
            nodes: vec![
                ClockNodeRecord {
                    instance_size: 3,
                    ..Default::default()
                },
                ClockNodeRecord {
                    pin_offset: 3,
                    pin_size: 3,
                    ..Default::default()
                },
            ],
            edges: vec![ClockEdgeRecord {
                net_offset: 3,
                net_size: 3,
                ..Default::default()
            }],
            ..Default::default()
        };
        let focus = ClockFocus::build(&scene, &tree).unwrap();
        assert_eq!(focus.revision, 3);
        let hits = focus
            .index
            .locate("BUF", "clk", &["clk".into(), "clk".into()]);
        assert_eq!(hits.ids, ["inst:BUF", "patch:clk", "pin:clk", "via:clk"]);
        assert_eq!(hits.bounds, [0, 0, 10, 10]);
        assert!(focus
            .index
            .locate("clk", "", &["missing".into()])
            .ids
            .is_empty());
    }
}
