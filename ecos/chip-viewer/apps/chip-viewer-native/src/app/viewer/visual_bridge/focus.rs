use super::{bbox_coordinates, Reply, VisualIpcError};
use crate::app::{
    contextual_map_focus_bbox, focus_target_for_shape_ids, union_rect, AnalysisTab,
    FocusTransition, LoadedViewer, PendingFocus,
};
use crate::visual_ipc::protocol::FocusTargetKind;
use chipgeom_format::{OwnerType, Rect32, ShapeId};
use eframe::egui;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) struct FocusRequest {
    pub(super) kind: FocusTargetKind,
    pub(super) target: String,
    pub(super) zoom_padding: Option<f32>,
}

impl FocusRequest {
    pub(super) fn poll(&self, viewer: &mut LoadedViewer, ctx: &egui::Context) -> Option<Reply> {
        let query = self.target.trim();
        if self.zoom_padding.is_some_and(|p| !p.is_finite() || p < 0.0) {
            return Some(Err(VisualIpcError::new(
                "invalid_zoom_padding",
                "Zoom padding must be a finite nonnegative fraction",
            )));
        }

        let waits_for_analysis = matches!(
            self.kind,
            FocusTargetKind::Lvs
                | FocusTargetKind::Drc
                | FocusTargetKind::Antenna
                | FocusTargetKind::Timing
        );
        if (waits_for_analysis && viewer.analysis_loader.is_some())
            || (self.kind == FocusTargetKind::Timing && viewer.timing_loading.is_some())
        {
            return None;
        }

        let mut data = match self.kind {
            FocusTargetKind::Lvs => viewer.focus_ipc_lvs(query),
            FocusTargetKind::ClockTree => viewer.focus_ipc_clock_tree(query, ctx)?,
            FocusTargetKind::Drc => viewer.focus_ipc_drc(query),
            FocusTargetKind::Antenna => viewer.focus_ipc_antenna(query),
            FocusTargetKind::Timing => viewer.focus_ipc_timing(query),
            FocusTargetKind::Bbox => {
                let Some(bbox) = parse_bbox(query) else {
                    return Some(Err(VisualIpcError::new(
                        "invalid_bbox",
                        "Expected four ordered DBU coordinates (lx, ly, hx, hy)",
                    )));
                };
                viewer.focus_ipc_bbox(bbox)
            }
            FocusTargetKind::Net
            | FocusTargetKind::Instance
            | FocusTargetKind::Pin
            | FocusTargetKind::Shape => viewer.focus_ipc_geometry(self.kind, query),
        };

        if data["focused"] == true {
            if let (Some(padding), Some(focus)) = (self.zoom_padding, &mut viewer.pending_focus) {
                focus.bbox = pad_bbox(focus.bbox, padding);
            }
        }
        data["kind"] = json!(self.kind);
        data["target"] = json!(query);
        Some(Ok(data))
    }
}

impl LoadedViewer {
    fn select_ipc_tab(&mut self, tab: AnalysisTab) {
        self.analysis_tab = tab;
        self.analysis_tab_user_selected = true;
    }

    fn focus_ipc_lvs(&mut self, query: &str) -> Value {
        let (resolved, group_count) = self
            .lvs_analysis
            .as_ref()
            .map(|analysis| (analysis.resolve_ipc_target(query), analysis.group_count()))
            .unwrap_or((Err("lvs_data_unavailable"), 0));
        let target = match resolved {
            Ok(target) => target,
            Err(reason) => {
                return json!({"focused":false,"reason":reason,"group_count":group_count})
            }
        };
        self.select_ipc_tab(AnalysisTab::Lvs);
        self.selected_lvs_group = target.group_index;
        self.show_all_lvs = target.group_index.is_none();
        self.focus_ipc_bbox(contextual_map_focus_bbox(target.bbox));
        json!({"focused":true,"group_index":target.group_index,"group_count":group_count,"bbox":bbox_coordinates(target.bbox)})
    }

    fn focus_ipc_clock_tree(&mut self, query: &str, ctx: &egui::Context) -> Option<Value> {
        let Some(panel) = &mut self.clock_tree else {
            return Some(clock_tree_miss(
                "clock_tree_unavailable",
                "Clock-tree data is unavailable",
            ));
        };
        panel.poll(ctx);
        if panel.is_loading() {
            return None;
        }

        let target = match panel.resolve_ipc_target(query) {
            Ok(Some(target)) => target,
            Ok(None) => {
                return Some(clock_tree_miss(
                    "target_not_found",
                    "No root found for the requested clock",
                ))
            }
            Err(message) => return Some(clock_tree_miss("clock_tree_unavailable", &message)),
        };
        let selection = panel.selection_key();
        self.select_ipc_tab(AnalysisTab::ClockTree);
        let located = self.focus_clock_target(target, selection);
        Some(if located {
            json!({"focused":true,"clock_index":selection.clock,"node_index":selection.node})
        } else {
            clock_tree_miss(
                "target_not_found",
                "No layout geometry found for the requested clock target",
            )
        })
    }

    fn focus_ipc_drc(&mut self, query: &str) -> Value {
        let Some(overlay) = &mut self.drc_overlay else {
            return focus_miss("drc_data_unavailable");
        };
        let violation = overlay.violations.iter().find(|violation| {
            violation_matches(
                query,
                violation.id,
                &violation.drc_type,
                &violation.layer,
                &violation.nets,
                &violation.insts,
            )
        });
        let Some(violation) = violation else {
            return focus_miss("target_not_found");
        };
        let (id, bbox) = (violation.id, violation.bbox);
        if let Some(state) = overlay
            .type_states
            .iter_mut()
            .find(|state| state.name == violation.drc_type)
        {
            state.visible = true;
        }
        self.selected_drc = Some(id);
        self.select_ipc_tab(AnalysisTab::Drc);
        self.focus_ipc_bbox(bbox)
    }

    fn focus_ipc_antenna(&mut self, query: &str) -> Value {
        let Some(overlay) = &mut self.antenna_overlay else {
            return focus_miss("antenna_data_unavailable");
        };
        let violation = overlay.violations.iter().find(|violation| {
            violation_matches(
                query,
                violation.id,
                &violation.antenna_type,
                &violation.layer,
                &violation.nets,
                &violation.insts,
            )
        });
        let Some(violation) = violation else {
            return focus_miss("target_not_found");
        };
        let (id, bbox) = (violation.id, violation.bbox);
        if let Some(state) = overlay
            .type_states
            .iter_mut()
            .find(|state| state.name == violation.antenna_type)
        {
            state.visible = true;
        }
        self.selected_antenna = Some(id);
        self.select_ipc_tab(AnalysisTab::Antenna);
        self.focus_ipc_bbox(bbox)
    }

    fn focus_ipc_timing(&mut self, query: &str) -> Value {
        let Some(timing) = &mut self.timing else {
            return focus_miss("timing_data_unavailable");
        };
        let Some(bbox) = timing.select_ipc_path(query, &self.db) else {
            return focus_miss("target_not_found");
        };
        self.select_ipc_tab(AnalysisTab::Timing);
        self.focus_ipc_bbox(contextual_map_focus_bbox(bbox))
    }

    fn focus_ipc_geometry(&mut self, kind: FocusTargetKind, query: &str) -> Value {
        use FocusTargetKind::*;
        let mut pin_bounds = BTreeMap::new();
        let ids = match kind {
            Net => self.net_layout_shapes(query),
            Instance => self
                .db
                .query_owner_name_for_owner_types(query, &[OwnerType::InstanceBBox])
                .into_iter()
                .collect(),
            Pin => {
                // Template pin rectangles share the placement ID, but not its extent.
                if let Some((instance, pin)) = query.rsplit_once(['/', ':']) {
                    for part in self.db.query_endpoint_pin_primitives(instance, pin) {
                        pin_bounds
                            .entry(part.shape_id)
                            .and_modify(|bbox| *bbox = union_rect(*bbox, part.bbox))
                            .or_insert(part.bbox);
                    }
                }
                if pin_bounds.is_empty() {
                    self.db.query_pin_name(query).into_iter().collect()
                } else {
                    pin_bounds.keys().copied().collect()
                }
            }
            Shape => query.parse::<ShapeId>().into_iter().collect(),
            Bbox | Drc | Antenna | Timing | Lvs | ClockTree => {
                unreachable!("expected a geometry target")
            }
        };
        let Some(focus) = focus_target_for_shape_ids(&ids, |id| {
            pin_bounds
                .get(&id)
                .copied()
                .or_else(|| self.db.resolve_shape_id(id).map(|shape| shape.bbox))
        }) else {
            return focus_miss("target_not_found");
        };
        self.select_shape(focus.select_shape_id);
        self.pending_focus = Some(focus);
        self.search_highlighted = ids;
        self.rebuild_highlights();
        json!({"focused":true,"bbox":bbox_coordinates(focus.bbox),"shape_id":focus.select_shape_id})
    }

    fn focus_ipc_bbox(&mut self, bbox: Rect32) -> Value {
        self.pending_focus = Some(PendingFocus {
            bbox,
            select_shape_id: None,
            transition: FocusTransition::Animated,
        });
        json!({"focused":true,"bbox":bbox_coordinates(bbox)})
    }
}

fn focus_miss(reason: &str) -> Value {
    json!({"focused":false,"reason":reason})
}

fn clock_tree_miss(reason: &str, message: &str) -> Value {
    json!({"focused":false,"reason":reason,"message":message})
}

fn violation_matches(
    query: &str,
    id: usize,
    rule: &str,
    layer: &str,
    nets: &[String],
    instances: &[String],
) -> bool {
    if let Ok(index) = query.trim_start_matches('#').parse::<usize>() {
        return id == index;
    }
    let query = query.to_ascii_lowercase();
    [rule, layer]
        .into_iter()
        .chain(nets.iter().chain(instances).map(String::as_str))
        .any(|text| text.to_ascii_lowercase().contains(&query))
}

fn parse_bbox(query: &str) -> Option<Rect32> {
    let bbox: Rect32 = if query.starts_with('{') || query.starts_with('[') {
        serde_json::from_str(query).ok()?
    } else {
        let values = query
            .split(|c: char| c == ',' || c.is_ascii_whitespace())
            .filter(|value| !value.is_empty())
            .map(str::parse::<i32>)
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        let [lx, ly, hx, hy] = <[i32; 4]>::try_from(values).ok()?;
        Rect32 { lx, ly, hx, hy }
    };
    (bbox.lx <= bbox.hx && bbox.ly <= bbox.hy).then_some(bbox)
}

fn pad_bbox(bbox: Rect32, padding: f32) -> Rect32 {
    let margin = |lo, hi| {
        (((i64::from(hi) - i64::from(lo)).max(1) as f64 * f64::from(padding)).ceil())
            .clamp(0.0, f64::from(u32::MAX)) as i64
    };
    let x = margin(bbox.lx, bbox.hx);
    let y = margin(bbox.ly, bbox.hy);
    let clamp = crate::app::clamp_i64_to_i32;
    Rect32 {
        lx: clamp(i64::from(bbox.lx) - x),
        ly: clamp(i64::from(bbox.ly) - y),
        hx: clamp(i64::from(bbox.hx) + x),
        hy: clamp(i64::from(bbox.hy) + y),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::lvs::LvsAnalysis;
    use crate::clock_tree::ClockTreePanel;
    use crate::visual_ipc::test_support::TestDir;
    use chipgeom_format::{
        ClockNodeKind, ClockNodeRecord, ClockRecord, CLOCK_NODE_POSITION_VALID, CLOCK_NODE_ROOT,
    };
    use chipgeom_reader::ClockTreeSnapshot;
    use std::fs;

    #[test]
    fn focus_target_resolves_v2_geometry_and_clears_the_previous_pick() {
        use chip_view_db::PrimitiveRef;
        use FocusTargetKind::*;

        crate::v2_fixture::pair(|_, db| {
            let mut viewer = super::super::tests::viewer_with_db(db);
            let ctx = egui::Context::default();
            for (kind, target, id, bbox) in [
                (Net, "data", 2, [100, 100, 850, 700]),
                (Instance, "U1", 4, [100, 100, 700, 700]),
                (Pin, "U1/A", 4, [250, 300, 500, 450]),
                (Pin, "U1:A", 4, [250, 300, 500, 450]),
                (Shape, "3", 3, [420, 330, 580, 470]),
            ] {
                viewer.selected = Some(4);
                viewer.selected_primitive = Some(PrimitiveRef::InstanceDetail {
                    inst_idx: 0,
                    local_rect_idx: 1,
                });
                viewer.pick_pixel = Some([350, 325]);
                let request = FocusRequest {
                    kind,
                    target: target.into(),
                    zoom_padding: None,
                };
                let reply = request.poll(&mut viewer, &ctx).unwrap().unwrap();
                assert_eq!(
                    reply,
                    json!({"focused":true,"kind":kind,"target":target,"shape_id":id,"bbox":bbox})
                );
                assert_eq!(
                    bbox_coordinates(viewer.pending_focus.take().unwrap().bbox),
                    bbox
                );
                assert_eq!(viewer.selected, Some(id));
                assert_eq!(viewer.selected_primitive, None);
                assert_eq!(viewer.pick_pixel, None);
                if kind == Pin {
                    assert_eq!(viewer.search_highlighted, [id].into());
                }
            }
        });
    }

    #[test]
    fn focus_target_unions_both_rectangles_of_a_rotated_v2_pin() {
        crate::v2_fixture::calibration::standard_cell_pair(|_, db| {
            let mut viewer = super::super::tests::viewer_with_db(db);
            let reply = viewer.focus_ipc_geometry(FocusTargetKind::Pin, "W/A");
            // W rotates the split horizontal pin into a vertical strip on the right.
            assert_eq!(
                reply,
                json!({"focused":true,"shape_id":6,"bbox":[316,92,324,132]})
            );
            assert_eq!(viewer.search_highlighted, [6].into());
        });
    }

    #[test]
    fn lvs_focuses_all_index_net_and_type_and_handles_missing_reports() {
        let root = TestDir::new();
        let mut viewer = super::super::tests::empty_viewer(&root.0);
        let report = root.0.join("lvs.json");
        assert_eq!(
            viewer.focus_ipc_lvs("all"),
            json!({
                "focused":false,"reason":"lvs_data_unavailable","group_count":0
            })
        );

        fs::write(&report, "{}").unwrap();
        viewer.lvs_analysis = LvsAnalysis::load(Some(report.clone()));
        assert_eq!(
            viewer.focus_ipc_lvs("all"),
            json!({
                "focused":false,"reason":"no_lvs_anomalies","group_count":0
            })
        );
        fs::write(&report, "{").unwrap();
        viewer.lvs_analysis = LvsAnalysis::load(Some(report.clone()));
        assert_eq!(
            viewer.focus_ipc_lvs("all")["reason"],
            "lvs_data_unavailable"
        );

        fs::write(
            &report,
            json!({"violations":[
                {"type":"Open","net":"VDD","shapes":[{"rect":[10,20,30,40]}]},
                {"type":"Short","net":"data_bus","shapes":[{"rect":[50,60,70,80]}]}
            ]})
            .to_string(),
        )
        .unwrap();
        viewer.lvs_analysis = LvsAnalysis::load(Some(report));
        for query in ["", "ALL"] {
            let all = viewer.focus_ipc_lvs(query);
            assert_eq!(
                all,
                json!({
                    "focused":true,"group_index":null,"group_count":2,
                    "bbox":[10,20,70,80]
                })
            );
            assert!(viewer.show_all_lvs);
        }
        for (query, index) in [("0", 0), ("#1", 1), ("DATA", 1), ("oPeN", 0)] {
            let data = viewer.focus_ipc_lvs(query);
            assert_eq!(data["focused"], true);
            assert_eq!(data["group_index"], index);
            assert_eq!(viewer.selected_lvs_group, Some(index));
            assert!(!viewer.show_all_lvs);
        }
        for query in ["missing", "99"] {
            assert_eq!(
                viewer.focus_ipc_lvs(query),
                json!({
                    "focused":false,"reason":"target_not_found","group_count":2
                })
            );
        }
        assert_eq!(viewer.analysis_tab, AnalysisTab::Lvs);
        assert!(viewer.pending_focus.is_some());
    }

    #[test]
    fn clock_tree_resolves_root_clock_node_and_missing_targets() {
        let root = TestDir::new();
        let mut viewer = super::super::tests::empty_viewer(&root.0);
        let ctx = egui::Context::default();
        assert_eq!(
            viewer.focus_ipc_clock_tree("root", &ctx).unwrap()["reason"],
            "clock_tree_unavailable"
        );
        viewer.clock_tree =
            Some(ClockTreePanel::from_snapshot(&ClockTreeSnapshot::default()).unwrap());
        assert_eq!(
            viewer.focus_ipc_clock_tree("root", &ctx).unwrap()["reason"],
            "clock_tree_unavailable"
        );

        let snapshot = ClockTreeSnapshot {
            strings: b"sys_clkinu0CK".to_vec(),
            clocks: vec![ClockRecord {
                name_size: 7,
                node_count: 2,
                root_node_count: 1,
                ..Default::default()
            }],
            roots: vec![0],
            nodes: vec![
                ClockNodeRecord {
                    kind: ClockNodeKind::RootPort as u8,
                    flags: CLOCK_NODE_ROOT | CLOCK_NODE_POSITION_VALID,
                    pin_offset: 7,
                    pin_size: 2,
                    x: 80,
                    y: 30,
                    ..Default::default()
                },
                ClockNodeRecord {
                    node_id: 1,
                    kind: ClockNodeKind::Sink as u8,
                    flags: CLOCK_NODE_POSITION_VALID,
                    instance_offset: 9,
                    instance_size: 2,
                    pin_offset: 11,
                    pin_size: 2,
                    x: 210,
                    y: 100,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        viewer.clock_tree = Some(ClockTreePanel::from_snapshot(&snapshot).unwrap());
        for (query, node_index) in [
            ("", 0),
            ("root", 0),
            ("sys_clk", 0),
            ("u0/CK", 1),
            ("u0", 1),
        ] {
            let data = viewer.focus_ipc_clock_tree(query, &ctx).unwrap();
            assert_eq!(
                data,
                json!({"focused":true,"clock_index":0,"node_index":node_index})
            );
            assert!(viewer.pending_focus.take().is_some());
        }
        assert_eq!(viewer.analysis_tab, AnalysisTab::ClockTree);
        assert_eq!(
            viewer.focus_ipc_clock_tree("unmapped_net", &ctx).unwrap()["reason"],
            "target_not_found"
        );
        assert!(viewer.pending_focus.is_none());
    }

    #[test]
    fn bbox_targets_accept_ordered_coordinates_and_expand_with_padding() {
        let expected = Rect32 {
            lx: -5,
            ly: 10,
            hx: 15,
            hy: 50,
        };
        for input in [
            "-5 10 15 50",
            "[-5,10,15,50]",
            r#"{"lx":-5,"ly":10,"hx":15,"hy":50}"#,
        ] {
            assert_eq!(parse_bbox(input), Some(expected));
        }
        assert_eq!(parse_bbox("15 10 -5 50"), None);
        assert_eq!(
            pad_bbox(expected, 0.25),
            Rect32 {
                lx: -10,
                ly: 0,
                hx: 20,
                hy: 60
            }
        );
    }
}
