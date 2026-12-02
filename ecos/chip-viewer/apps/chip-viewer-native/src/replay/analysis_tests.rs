use super::overlay::power_fade;
use super::*;
use egui::Pos2;

#[test]
fn animated_overlays_reserve_a_proportional_settle_capped_at_one_second() {
    for (kind, seconds, reveal) in [
        ("rcx", 2.0, 1.5),
        ("power", 2.5, 1.875),
        ("ir", 3.5, 2.625),
        ("rcx", 4.0, 3.0),
    ] {
        assert_eq!(reveal_progress(kind, seconds, reveal / 2.0), 0.5);
        assert_eq!(reveal_progress(kind, seconds, reveal), 1.0);
        assert_eq!(reveal_progress(kind, seconds, seconds), 1.0);
    }
}

#[test]
fn active_cap_range_uses_selected_corner_values_only() {
    let data: Analysis = serde_json::from_value(serde_json::json!({
        "schema": "ecos.replay.analysis.v2",
        "views": [
            {"kind": "rcx", "label": "typical", "basis": "final", "unit": "fF",
             "items": [{"value": 0.3}, {"value": null}, {"value": 0.04}]},
            {"kind": "rcx", "label": "slow", "basis": "final", "unit": "fF",
             "items": [{"value": 0.5}]},
            {"kind": "power", "label": "Total", "basis": "final",
             "items": [{"value": 8.0}]}
        ]
    }))
    .unwrap();
    let mut analysis = ReplayAnalysis {
        cap_ranges: data
            .views
            .iter()
            .map(super::super::rcx::cap_range)
            .collect(),
        data,
        ..Default::default()
    };
    for (selection, range) in [
        (None, None),
        (Some(0), Some((0.04, 0.3))),
        (Some(1), Some((0.5, 0.5))),
        (Some(2), None),
    ] {
        analysis.selected = selection;
        assert_eq!(analysis.active_cap_range(), range);
    }
}

#[test]
fn power_peak_uses_the_largest_recorded_value_and_its_resolved_instance() {
    let items = [
        Item {
            value: Some(2e-6),
            instances: vec!["a".into()],
            ..Default::default()
        },
        Item {
            value: None,
            ..Default::default()
        },
        Item {
            value: Some(7e-6),
            instances: vec!["b".into()],
            ..Default::default()
        },
    ];
    let bbox = [100, 200, 130, 255];
    let instances = BTreeMap::from([("a", [0, 0, 10, 10]), ("b", bbox)]);
    let mut geometry: Vec<_> = items
        .iter()
        .map(|item| resolve(item, &instances, &BTreeMap::new(), &BTreeMap::new()))
        .collect();
    assert_eq!(
        power_peak(&items, &geometry),
        Some(PowerPeak {
            index: 2,
            value: 7e-6,
            bbox
        })
    );
    assert!(power_fade(0.5, 2, 3) <= 0.5);
    assert!(power_fade(0.85, 2, 3) > 0.5);
    geometry[2].boxes.clear();
    assert_eq!(power_peak(&items, &geometry), None);
}

#[test]
fn power_label_avoids_a_tall_completion_hud_in_both_projections() {
    let screen = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 600.0));
    let hud = Rect::from_min_max(Pos2::new(12.0, 12.0), Pos2::new(482.0, 260.0));
    let bbox = [190, 248, 210, 256];
    let analysis = ReplayAnalysis {
        data: serde_json::from_value(serde_json::json!({
            "schema": "ecos.replay.analysis.v1",
            "views": [{"label":"Total", "kind":"power", "basis":"final",
                "items":[{"label":"U1", "value":0.000007}]}]
        }))
        .unwrap(),
        geometry: vec![vec![Geometry {
            boxes: vec![bbox],
            ..Default::default()
        }]],
        power_peaks: vec![Some(PowerPeak {
            index: 0,
            value: 7e-6,
            bbox,
        })],
        selected: Some(0),
        progress: 1.0,
        ..Default::default()
    };
    for is_3d in [false, true] {
        let ctx = egui::Context::default();
        let output = ctx.run(
            egui::RawInput {
                screen_rect: Some(screen),
                ..Default::default()
            },
            |ctx| {
                let painter = ctx
                    .layer_painter(egui::LayerId::background())
                    .with_clip_rect(screen);
                let project = |x, y| Pos2::new(x as f32, y as f32);
                if is_3d {
                    analysis.paint_layers(&painter, Some(hud), |x, y, _| Some(project(x, y)));
                } else {
                    analysis.paint(&painter, Some(hud), project);
                }
            },
        );
        let label = output
            .shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                egui::Shape::Text(text) if text.galley.text().starts_with("Peak ") => {
                    Some(text.galley.rect.translate(text.pos.to_vec2()))
                }
                _ => None,
            })
            .expect("power peak label");
        assert!(
            screen.contains_rect(label) && !hud.intersects(label),
            "{label:?}"
        );
    }
}

#[test]
fn analysis_boxes_follow_all_four_projected_corners_in_2d_and_rotated_3d() {
    let screen = Rect::from_min_size(Pos2::ZERO, egui::vec2(800.0, 600.0));
    for kind in ["em", "sta"] {
        for yaw in [None, Some(45.0), Some(-30.0)] {
            let analysis = ReplayAnalysis {
                data: serde_json::from_value(serde_json::json!({
                    "schema": "ecos.replay.analysis.v1",
                    "views": [{"label": kind, "kind": kind, "basis": "final",
                        "items": [{"label": "region", "value": 1.0}]}]
                }))
                .unwrap(),
                geometry: vec![vec![Geometry {
                    boxes: vec![[100, 100, 400, 300]],
                    ..Default::default()
                }]],
                selected: Some(0),
                progress: 1.0,
                ..Default::default()
            };
            let matrix = yaw.map(|yaw| {
                crate::replay::camera_plan::Preset { pitch: 38.0, yaw }
                    .camera(
                        chipgeom_format::Rect32 {
                            lx: 0,
                            ly: 0,
                            hx: 1000,
                            hy: 1000,
                        },
                        200.0,
                        4.0 / 3.0,
                        1.0,
                    )
                    .view_proj(4.0 / 3.0)
            });
            let project = |x: i64, y: i64| {
                matrix.as_ref().map_or(Pos2::new(x as f32, y as f32), |m| {
                    let p = m.transform_point([x as f32, y as f32, 0.0, 1.0]);
                    Pos2::new(400.0 + 400.0 * p[0] / p[3], 300.0 - 300.0 * p[1] / p[3])
                })
            };
            let ctx = egui::Context::default();
            let output = ctx.run(
                egui::RawInput {
                    screen_rect: Some(screen),
                    ..Default::default()
                },
                |ctx| {
                    analysis.paint(
                        &ctx.layer_painter(egui::LayerId::background()),
                        None,
                        project,
                    )
                },
            );
            assert_eq!(output.shapes.len(), 1);
            let egui::Shape::Path(path) = &output.shapes[0].shape else {
                panic!("Analysis bounds must be a projected polygon, not a screen rectangle");
            };
            assert_eq!(
                path.points,
                vec![
                    project(100, 100),
                    project(400, 100),
                    project(400, 300),
                    project(100, 300)
                ]
            );
            assert!(path.closed);
            assert_ne!(path.fill, Color32::TRANSPARENT);
            if yaw.is_some() {
                assert!((path.points[0].y - path.points[1].y).abs() > 1.0);
                assert!((path.points[1].x - path.points[2].x).abs() > 1.0);
            }
        }
    }
}

#[test]
fn corner_clock_is_independent_of_path_count_and_seeking_is_deterministic() {
    let mut analysis=ReplayAnalysis {
        data:serde_json::from_value(serde_json::json!({"schema":"ecos.replay.analysis.v1","views":[
            {"label":"slow","kind":"timing","basis":"final","items":[{"label":"a"},{"label":"b"}]},
            {"label":"fast","kind":"timing","basis":"final","items":[{"label":"c"}]},
            {"label":"total","kind":"power","basis":"final","items":[{"label":"u"}]}
        ]})).unwrap(),..Default::default()
    };
    assert_eq!(analysis.duration(), 16.0);
    analysis.auto_select_time(3.0, 0.0);
    assert_eq!(
        (analysis.selected, analysis.item, analysis.progress),
        (Some(0), None, 0.5)
    );
    analysis.auto_select_time(6.0, 0.0);
    assert_eq!(
        (analysis.selected, analysis.item, analysis.progress),
        (Some(1), None, 0.0)
    );
    analysis.auto_select_time(13.5, 0.0);
    assert_eq!(
        (analysis.selected, analysis.item, analysis.progress),
        (Some(2), None, 0.5)
    );
    analysis.auto_select_time(3.0, 0.0);
    assert_eq!(
        (analysis.selected, analysis.item, analysis.progress),
        (Some(0), None, 0.5)
    );
}

#[test]
fn diagnostic_rectangles_stay_local_and_missing_objects_are_reported() {
    let item: Item = serde_json::from_value(serde_json::json!({"label":"short","bboxes":[[1,2,3,4]],"nets":["whole_net"],"instances":["missing"]})).unwrap();
    let geometry = resolve(
        &item,
        &BTreeMap::new(),
        &BTreeMap::from([("whole_net", vec![[0, 0, 100, 100]])]),
        &BTreeMap::new(),
    );
    assert_eq!(geometry.boxes, vec![[1, 2, 3, 4]]);
    assert_eq!(geometry.missing, 1);
    assert_eq!(bounds(&geometry), Some([1, 2, 3, 4]));
}
