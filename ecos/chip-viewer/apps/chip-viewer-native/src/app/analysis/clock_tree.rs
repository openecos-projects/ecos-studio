use std::collections::BTreeSet;

use super::{focus_target_for_shape_ids, LoadedViewer, PendingFocus};
use crate::clock_tree::view_model::ClockNode;
use crate::clock_tree::{ClockTreeSelection, LayoutTarget};
#[cfg(any(test, feature = "legacy-comparison"))]
use chip_model::OwnerType;
use chip_model::{ClockNodeKind, Point32, Rect32, ShapeId};

pub(super) fn clock_tree_for_scene(
    #[cfg(any(test, feature = "legacy-comparison"))] _db: Option<
        &std::sync::Arc<chip_view_db::ChipViewDb>,
    >,
    canvas: Option<&super::NativeCanvasScene>,
) -> Option<crate::clock_tree::ClockTreePanel> {
    use crate::clock_tree::ClockTreePanel;

    match canvas {
        Some(canvas) => match canvas.source() {
            super::NativeCanvasSource::Manifest { metadata, .. } => {
                ClockTreePanel::from_companion(metadata.clone())
                    .or_else(|| ClockTreePanel::from_session(canvas.session().clone()))
            }
            _ => ClockTreePanel::from_session(canvas.session().clone()),
        },
        #[cfg(any(test, feature = "legacy-comparison"))]
        None => ClockTreePanel::new(_db?.clone()),
        #[cfg(not(any(test, feature = "legacy-comparison")))]
        None => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ClockTreeHighlightRole {
    Parent,
    Child,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ClockTreeNodeMarkerKind {
    Parent,
    Child,
    Selected,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ClockTreeNodeMarker {
    pub(super) kind: ClockTreeNodeMarkerKind,
    pub(super) position: Point32,
    pub(super) apex_up: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct ClockTreeHighlight {
    pub(super) parent_shapes: BTreeSet<ShapeId>,
    pub(super) child_shapes: BTreeSet<ShapeId>,
    pub(super) markers: Vec<ClockTreeNodeMarker>,
}

impl ClockTreeHighlight {
    pub(super) fn role_for(&self, shape_id: ShapeId) -> Option<ClockTreeHighlightRole> {
        if self.parent_shapes.contains(&shape_id) {
            Some(ClockTreeHighlightRole::Parent)
        } else if self.child_shapes.contains(&shape_id) {
            Some(ClockTreeHighlightRole::Child)
        } else {
            None
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct ClockTreeOverlay {
    highlight: Option<ClockTreeHighlight>,
    shapes: BTreeSet<ShapeId>,
    source: Option<ClockTreeSelection>,
}

impl ClockTreeOverlay {
    pub(super) fn highlight(&self) -> Option<&ClockTreeHighlight> {
        self.highlight.as_ref()
    }

    pub(super) fn shape_ids(&self) -> &BTreeSet<ShapeId> {
        &self.shapes
    }

    pub(super) fn set(
        &mut self,
        source: ClockTreeSelection,
        highlight: Option<ClockTreeHighlight>,
        shapes: &BTreeSet<ShapeId>,
    ) {
        self.source = Some(source);
        self.highlight = highlight;
        self.shapes = shapes.clone();
    }

    pub(super) fn clear(&mut self) -> bool {
        let had_selection = self.source.take().is_some();
        self.highlight = None;
        self.shapes.clear();
        had_selection
    }

    fn clear_if_stale(&mut self, current: ClockTreeSelection) -> bool {
        if self.source.is_some() && self.source != Some(current) {
            self.clear()
        } else {
            false
        }
    }
}

fn marker_for_node(
    node: &ClockNode,
    kind: ClockTreeNodeMarkerKind,
    apex_up: bool,
) -> Option<ClockTreeNodeMarker> {
    node.position_valid.then_some(ClockTreeNodeMarker {
        kind,
        position: Point32 {
            x: node.x_dbu,
            y: node.y_dbu,
        },
        apex_up,
    })
}

impl LoadedViewer {
    pub(super) fn clock_tree_controls(&mut self, ui: &mut egui::Ui) {
        ui.add_space(4.0);
        let (selected, names) = if let Some(canvas) = &self.native_canvas {
            let detail = canvas.selected_detail();
            let mut names = detail
                .map(|detail| detail.owner_name.clone())
                .filter(|name| !name.is_empty())
                .into_iter()
                .collect::<Vec<_>>();
            if let Some(Ok(connections)) = canvas.selected_connectivity() {
                for endpoint in &connections.endpoints {
                    names.extend([
                        endpoint.instance_name.clone(),
                        endpoint.pin_name.clone(),
                        endpoint.net_name.clone(),
                    ]);
                    if !endpoint.instance_name.is_empty() {
                        names.push(format!("{}/{}", endpoint.instance_name, endpoint.pin_name));
                    }
                }
            }
            (detail.map(|detail| detail.entity_id), names)
        } else {
            #[cfg(any(test, feature = "legacy-comparison"))]
            let selection = if let Some(db) = self.comparison_db().map(|db| db.as_ref()) {
                let names = self
                    .selected
                    .and_then(|id| db.find_shape(id))
                    .map(|shape| {
                        let owner = db.owner_for_shape(shape);
                        let name = owner.and_then(|owner| db.owner_name(owner));
                        let mut names: Vec<String> = name.map(str::to_string).into_iter().collect();
                        for endpoint in super::selection_connectivity_endpoints(db, owner, name) {
                            names.push(endpoint.instance_name.clone());
                            names.push(endpoint.pin_name.clone());
                            names.push(endpoint.net_name.clone());
                            if !endpoint.instance_name.is_empty() {
                                names.push(format!(
                                    "{}/{}",
                                    endpoint.instance_name, endpoint.pin_name
                                ));
                            }
                        }
                        names
                    })
                    .unwrap_or_default();
                (self.selected, names)
            } else {
                (None, Vec::new())
            };
            #[cfg(not(any(test, feature = "legacy-comparison")))]
            let selection = (None, Vec::new());
            selection
        };
        let (action, selection, was_closed) = {
            let Some(panel) = &mut self.clock_tree else {
                return;
            };
            let was_open = panel.is_open();
            let action = panel.sidebar(ui);
            let was_closed = was_open && !panel.is_open();
            panel.sync_layout_selection(selected, &names);
            (action, panel.selection_key(), was_closed)
        };
        if if was_closed {
            self.clock_tree_overlay.clear()
        } else {
            self.clock_tree_overlay.clear_if_stale(selection)
        } {
            self.rebuild_highlights();
        }
        if let Some(target) = action {
            self.focus_clock_target(target, selection);
        }
    }

    pub(super) fn show_clock_tree_graph(&mut self, ctx: &egui::Context) {
        let open = self
            .clock_tree
            .as_ref()
            .is_some_and(|panel| panel.is_open());
        if !open {
            return;
        }
        let result = egui::TopBottomPanel::bottom("clock_tree_graph")
            .resizable(true)
            .default_height(420.0)
            .min_height(220.0)
            .show(ctx, |ui| {
                let panel = self.clock_tree.as_mut()?;
                let action = panel.graph_ui(ui);
                Some((action, panel.selection_key(), panel.is_open()))
            })
            .inner;
        if let Some((action, selection, still_open)) = result {
            if still_open {
                if let Some(target) = action {
                    self.focus_clock_target(target, selection);
                }
            } else if self.clock_tree_overlay.clear() {
                self.rebuild_highlights();
            }
        }
    }

    fn net_layout_shapes(&self, name: &str) -> BTreeSet<u64> {
        if let Some(canvas) = &self.native_canvas {
            return canvas.clock_tree_net_shapes(name);
        }
        #[cfg(any(test, feature = "legacy-comparison"))]
        {
            let Some(db) = self.comparison_db().map(|db| db.as_ref()) else {
                return BTreeSet::new();
            };
            let mut shapes = db
                .query_owner_name_for_owner_types(
                    name,
                    &[OwnerType::NetWireSegment, OwnerType::SpecialWireSegment],
                )
                .into_iter()
                .collect::<BTreeSet<_>>();
            for endpoint in db.connectivity_for_net(name) {
                shapes.extend(
                    db.query_endpoint_pin_name(&endpoint.instance_name, &endpoint.pin_name),
                );
            }
            shapes
        }
        #[cfg(not(any(test, feature = "legacy-comparison")))]
        BTreeSet::new()
    }

    fn endpoint_layout_shapes(&self, instance: &str, pin: &str) -> BTreeSet<u64> {
        if let Some(canvas) = &self.native_canvas {
            return canvas.clock_tree_endpoint_shapes(instance, pin);
        }
        #[cfg(any(test, feature = "legacy-comparison"))]
        {
            let Some(db) = self.comparison_db().map(|db| db.as_ref()) else {
                return BTreeSet::new();
            };
            db.query_endpoint_pin_name(instance, pin)
                .into_iter()
                .collect()
        }
        #[cfg(not(any(test, feature = "legacy-comparison")))]
        BTreeSet::new()
    }

    fn clock_node_marker(
        &self,
        node: &ClockNode,
        kind: ClockTreeNodeMarkerKind,
        apex_up: bool,
        shapes: &BTreeSet<u64>,
    ) -> Option<ClockTreeNodeMarker> {
        if let Some(bounds) = self
            .native_canvas
            .as_ref()
            .and_then(|canvas| canvas.bounds_for_native_entities(shapes))
        {
            let midpoint = |a: i32, b: i32| ((i64::from(a) + i64::from(b)) / 2) as i32;
            return Some(ClockTreeNodeMarker {
                kind,
                position: Point32 {
                    x: midpoint(bounds.lx, bounds.hx),
                    y: midpoint(bounds.ly, bounds.hy),
                },
                apex_up,
            });
        }
        marker_for_node(node, kind, apex_up)
    }

    fn focus_clock_target(&mut self, target: LayoutTarget, selection: ClockTreeSelection) {
        let (label, shapes, selected_shapes, parent_shapes, child_shapes, markers, fallback) =
            match target {
                LayoutTarget::Node {
                    node,
                    parent_net_names,
                    child_net_names,
                    parent_nodes,
                    child_nodes,
                } => {
                    let fallback = node.position_valid.then_some(Rect32 {
                        lx: node.x_dbu,
                        ly: node.y_dbu,
                        hx: node.x_dbu,
                        hy: node.y_dbu,
                    });
                    let selected_shapes =
                        self.endpoint_layout_shapes(&node.instance_name, &node.pin_name);
                    let mut parent_shapes = BTreeSet::new();
                    for net_name in parent_net_names {
                        parent_shapes.extend(self.net_layout_shapes(&net_name));
                    }
                    let mut child_shapes = BTreeSet::new();
                    for net_name in child_net_names {
                        child_shapes.extend(self.net_layout_shapes(&net_name));
                    }
                    parent_shapes.retain(|shape_id| !selected_shapes.contains(shape_id));
                    child_shapes.retain(|shape_id| {
                        !selected_shapes.contains(shape_id) && !parent_shapes.contains(shape_id)
                    });
                    let mut shapes = selected_shapes.clone();
                    shapes.extend(parent_shapes.iter().copied());
                    shapes.extend(child_shapes.iter().copied());
                    let mut markers = parent_nodes
                        .iter()
                        .filter_map(|node| {
                            self.clock_node_marker(
                                node,
                                ClockTreeNodeMarkerKind::Parent,
                                false,
                                &self.endpoint_layout_shapes(&node.instance_name, &node.pin_name),
                            )
                        })
                        .collect::<Vec<_>>();
                    markers.extend(child_nodes.iter().filter_map(|node| {
                        self.clock_node_marker(
                            node,
                            ClockTreeNodeMarkerKind::Child,
                            true,
                            &self.endpoint_layout_shapes(&node.instance_name, &node.pin_name),
                        )
                    }));
                    let selected_apex_up = node.sink || node.kind == ClockNodeKind::Sink;
                    markers.extend(self.clock_node_marker(
                        &node,
                        ClockTreeNodeMarkerKind::Selected,
                        selected_apex_up,
                        &selected_shapes,
                    ));
                    (
                        node.name.clone(),
                        shapes,
                        selected_shapes,
                        parent_shapes,
                        child_shapes,
                        markers,
                        fallback,
                    )
                }
                LayoutTarget::Net(name) => {
                    let shapes = self.net_layout_shapes(&name);
                    (
                        name,
                        shapes,
                        BTreeSet::new(),
                        BTreeSet::new(),
                        BTreeSet::new(),
                        Vec::new(),
                        None,
                    )
                }
            };
        let highlight =
            (!parent_shapes.is_empty() || !child_shapes.is_empty() || !markers.is_empty())
                .then_some(ClockTreeHighlight {
                    parent_shapes,
                    child_shapes,
                    markers,
                });
        self.clock_tree_overlay.set(selection, highlight, &shapes);
        self.rebuild_highlights();
        let native_bounds = self
            .native_canvas
            .as_ref()
            .and_then(|canvas| canvas.bounds_for_native_entities(&shapes));
        let focus = native_bounds
            .map(|bbox| PendingFocus {
                bbox,
                select_shape_id: selected_shapes.iter().next().copied(),
                transition: super::FocusTransition::Animated,
            })
            .or_else(|| focus_target_for_shape_ids(&shapes, |id| self.entity_bounds(id)))
            .map(|mut focus| {
                if focus.select_shape_id.is_none() {
                    if let Some(shape_id) = selected_shapes
                        .iter()
                        .copied()
                        .find(|shape_id| self.entity_bounds(*shape_id).is_some())
                    {
                        focus.select_shape_id = Some(shape_id);
                    }
                }
                focus
            });
        let located = focus.is_some() || fallback.is_some();
        if let Some(focus) = focus {
            let mut focus = focus;
            if let Some(canvas) = &mut self.native_canvas {
                canvas.select_entity(focus.select_shape_id.take(), None);
                self.selected = None;
            } else {
                self.selected = focus.select_shape_id;
            }
            self.pending_focus = Some(focus);
        } else if let Some(bbox) = fallback {
            let margin = self
                .canvas_dbu_per_micron()
                .unwrap_or(1000)
                .min(i32::MAX as u32) as i32;
            self.pending_focus = Some(PendingFocus {
                bbox: Rect32 {
                    lx: bbox.lx.saturating_sub(margin),
                    ly: bbox.ly.saturating_sub(margin),
                    hx: bbox.hx.saturating_add(margin),
                    hy: bbox.hy.saturating_add(margin),
                },
                select_shape_id: None,
                transition: super::FocusTransition::Animated,
            });
        }
        let layout_selection = self
            .native_canvas
            .as_ref()
            .and_then(|canvas| canvas.selected_detail())
            .map(|detail| detail.entity_id)
            .or(self.selected);
        if let Some(panel) = &mut self.clock_tree {
            panel.set_location_status((!located).then(|| {
                format!("No visible layout shape for {label}; the logical selection is retained.")
            }));
            panel.last_layout_selection = layout_selection;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_tree_highlight_prefers_parent_role_for_overlapping_shapes() {
        let highlight = ClockTreeHighlight {
            parent_shapes: BTreeSet::from([10, 20]),
            child_shapes: BTreeSet::from([20, 30]),
            markers: Vec::new(),
        };

        assert_eq!(highlight.role_for(10), Some(ClockTreeHighlightRole::Parent));
        assert_eq!(highlight.role_for(20), Some(ClockTreeHighlightRole::Parent));
        assert_eq!(highlight.role_for(30), Some(ClockTreeHighlightRole::Child));
        assert_eq!(highlight.role_for(40), None);
    }

    #[test]
    fn clock_tree_overlay_clears_when_clock_or_node_selection_changes() {
        let clock_zero = crate::clock_tree::ClockTreeSelection {
            clock: 0,
            node: Some(3),
        };
        let clock_one = crate::clock_tree::ClockTreeSelection {
            clock: 1,
            node: Some(3),
        };
        let node_four = crate::clock_tree::ClockTreeSelection {
            clock: 0,
            node: Some(4),
        };
        let highlight = ClockTreeHighlight {
            parent_shapes: BTreeSet::from([10]),
            child_shapes: BTreeSet::from([20]),
            markers: Vec::new(),
        };
        let shapes = BTreeSet::from([10, 20]);
        let mut overlay = ClockTreeOverlay::default();
        assert!(!overlay.clear_if_stale(clock_zero));
        overlay.set(clock_zero, Some(highlight.clone()), &shapes);

        assert!(overlay.highlight().is_some());
        assert!(!overlay.clear_if_stale(clock_zero));
        assert!(overlay.clear_if_stale(clock_one));
        assert!(overlay.shape_ids().is_empty());
        assert!(overlay.highlight().is_none());

        overlay.set(clock_zero, Some(highlight), &shapes);
        assert!(overlay.clear_if_stale(node_four));
        assert!(overlay.shape_ids().is_empty());
        assert!(overlay.highlight().is_none());
    }

    #[test]
    fn clock_tree_overlay_clears_roleless_net_highlights_when_selection_changes() {
        let clock_zero = crate::clock_tree::ClockTreeSelection {
            clock: 0,
            node: Some(3),
        };
        let clock_one = crate::clock_tree::ClockTreeSelection {
            clock: 1,
            node: Some(3),
        };
        let net_shapes = BTreeSet::from([40, 41]);
        let mut overlay = ClockTreeOverlay::default();
        overlay.set(clock_zero, None, &net_shapes);

        assert!(overlay.clear_if_stale(clock_one));
        assert!(overlay.shape_ids().is_empty());
        assert!(overlay.highlight().is_none());
    }
}
