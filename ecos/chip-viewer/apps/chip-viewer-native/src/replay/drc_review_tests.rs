use super::*;

fn review() -> DrcReview {
    DrcReview {
        layers: vec![
            RoutingLayer {
                id: 12,
                name: "M1".into(),
                z0: 500.0,
                z1: 600.0,
            },
            RoutingLayer {
                id: 3,
                name: "M2".into(),
                z0: 900.0,
                z1: 1000.0,
            },
            RoutingLayer {
                id: 20,
                name: "M10".into(),
                z0: 1300.0,
                z1: 1400.0,
            },
        ],
        catalog: layer_focus::layer_catalog([("M1", 12), ("M2", 3), ("M10", 20)]),
        ..DrcReview::default()
    }
}

#[test]
fn review_follows_physical_order_and_seeks_deterministically() {
    let review = review();
    for (seconds, index) in [(0.4, 0), (1.3, 1), (2.2, 2), (1.3, 1)] {
        let progress = (seconds / duration(3)) as f32;
        let scan = review.scan(progress).unwrap();
        assert_eq!(scan.layer, index);
        assert_eq!(scan.transition.to.full_layers, 0.70);
        assert_eq!(scan.transition, review.scan(progress).unwrap().transition);
        assert_eq!(scan.transition.to.coverage(2, 1600.0), 0.0);
        assert_eq!(scan.transition.to.coverage(2, review.layers[index].z1), 1.0);
        if index > 0 {
            assert_eq!(scan.transition.to.coverage(2, 550.0), 0.12);
        }
    }
    let scan = review
        .scan(((duration(3) - 0.2) / duration(3)) as f32)
        .unwrap();
    assert!(scan.restoring);
    assert_eq!(
        (scan.transition.to, scan.transition.fraction),
        (Style::default(), 1.0)
    );
    assert!(review.scan(1.0).is_none());
    assert!(DrcReview::default().scan(0.5).is_none());
}

#[test]
fn markers_use_recorded_layers_and_do_not_invent_missing_associations() {
    let mut review = review();
    for (details, expected) in [
        (serde_json::json!({"layer": "M2"}), Some(1)),
        (serde_json::json!({"layer": "003"}), Some(1)),
        (serde_json::json!({"layer_id": 20}), Some(2)),
        (serde_json::json!({"layer_id": "20"}), Some(2)),
        (serde_json::json!({"layer": "+20"}), Some(2)),
        (serde_json::json!({"layer": "65556"}), None),
        (serde_json::json!({"layer": "M99"}), None),
        (serde_json::json!({}), None),
    ] {
        let item = Item {
            details,
            ..Item::default()
        };
        review.set_items(0, [(&item, [[0, 0, 10, 10]].as_slice())]);
        let markers = review.items[&0].as_ref().unwrap().markers(&ReplayDrcQuery {
            viewport: [0; 4],
            clip_to_viewport: false,
            selected_item: usize::MAX,
            active_layer: u32::MAX,
            show_unassigned: true,
        });
        assert_eq!(markers.len(), 1);
        assert_eq!(
            markers[0].layer_id,
            expected.map_or(u32::MAX, |slot: usize| u32::from(review.layers[slot].id))
        );
    }
}

#[test]
fn glare_reduction_fades_in_and_releases_with_the_scan() {
    let review = review();
    let scan_at = |t| {
        review
            .scan((t / duration(3)) as f32)
            .unwrap()
            .glare_reduction()
    };
    assert_eq!(scan_at(0.0), 0.0);
    assert_eq!(scan_at(0.4), 0.30);
    assert_eq!(scan_at(1.3), 0.30);
    assert!((0.0..0.30).contains(&scan_at(duration(3) - 0.75)));
    assert_eq!(scan_at(duration(3) - 0.2), 0.0);
}

#[test]
fn scan_keeps_unassigned_markers_only_in_2d() {
    let mut review = review();
    let items: Vec<_> = ["m1", "M2", "poly"]
        .into_iter()
        .map(|name| Item {
            details: serde_json::json!({"layer": name}),
            bboxes: vec![[0, 0, 10, 10]],
            ..Item::default()
        })
        .collect();
    review.set_items(0, items.iter().map(|item| (item, item.bboxes.as_slice())));
    let ctx = egui::Context::default();
    for (is_3d, expected) in [(false, 2), (true, 1)] {
        let output = ctx.run(egui::RawInput::default(), |ctx| {
            let mut unbounded = |_| None;
            review.paint_items(
                &ctx.layer_painter(egui::LayerId::background()),
                &|x, y, _| Some(egui::pos2(x as f32, y as f32)),
                0,
                0.1,
                None,
                if is_3d {
                    MarkerViewport::Planes(&mut unbounded)
                } else {
                    MarkerViewport::Layout([0, 0, 10, 10])
                },
            );
        });
        assert_eq!(output.shapes.len(), expected);
    }
}

#[test]
fn drc_overlay_projects_only_markers_intersecting_the_2d_viewport() {
    let mut review = review();
    let items = [
        Item {
            details: serde_json::json!({"layer": "M1"}),
            bboxes: vec![[0, 0, 10, 10], [100, 100, 110, 110]],
            ..Item::default()
        },
        Item {
            details: serde_json::json!({"layer": "unknown"}),
            bboxes: vec![[20, 20, 30, 30]],
            ..Item::default()
        },
    ];
    review.set_items(0, items.iter().map(|item| (item, item.bboxes.as_slice())));
    let context = egui::Context::default();
    let output = context.run(egui::RawInput::default(), |ctx| {
        review.paint_items(
            &ctx.layer_painter(egui::LayerId::background()),
            &|x, y, _| {
                assert!(x <= 30 && y <= 30);
                Some(egui::pos2(x as f32, y as f32))
            },
            0,
            1.0,
            None,
            MarkerViewport::Layout([10, 10, 30, 30]),
        );
    });
    assert_eq!(output.shapes.len(), 2);
}

#[test]
fn drc_overlay_queries_each_3d_layer_plane_and_keeps_horizon_fallback() {
    let mut review = review();
    let items = ["M1", "M2", "M10", "missing"].map(|layer| Item {
        details: serde_json::json!({"layer": layer}),
        bboxes: vec![[0, 0, 10, 10], [100, 100, 110, 110]],
        ..Default::default()
    });
    review.set_items(0, items.iter().map(|item| (item, item.bboxes.as_slice())));
    let projected = std::cell::RefCell::new(Vec::new());
    let ctx = egui::Context::default();
    let _ = ctx.run(Default::default(), |ctx| {
        review.paint_items(
            &ctx.layer_painter(egui::LayerId::background()),
            &|x, y, layer| {
                projected.borrow_mut().push((layer.unwrap(), x));
                Some(egui::pos2(x as f32, y as f32))
            },
            0,
            1.0,
            None,
            MarkerViewport::Planes(&mut |layer| match layer {
                Some(12) => Some([0, 0, 10, 10]),
                Some(3) => Some([100, 100, 110, 110]),
                _ => None,
            }),
        );
    });
    let projected = projected.into_inner();
    assert_eq!(projected.len(), 16);
    assert!(projected.iter().all(|&(layer, x)| match layer {
        12 => x <= 10,
        3 => x >= 100,
        20 => true,
        _ => false,
    }));
}
