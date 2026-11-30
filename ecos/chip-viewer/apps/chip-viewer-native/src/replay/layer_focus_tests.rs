use super::*;

#[test]
fn semantic_policy_separates_power_and_signal_on_the_same_layer() {
    let place = for_phase("place", "optimization", None);
    assert_eq!(
        [
            place.coverage(1, 600.0),
            place.coverage(2, 600.0),
            place.coverage(3, 600.0)
        ],
        [1.0, 0.0, 0.0]
    );
    let route = for_phase("route", "detail_route", Some([400.0, 800.0]));
    assert_eq!(
        [
            route.coverage(2, 200.0),
            route.coverage(2, 600.0),
            route.coverage(3, 600.0),
            route.coverage(2, 1000.0)
        ],
        [0.52, 1.0, 0.0, 0.0]
    );
    for step in ["sta", "rcx", "power", "antenna", "custom_checker"] {
        assert_eq!(for_phase(step, "analysis", None), Style::default());
    }
}

#[test]
fn result_overlays_dim_routing_while_plain_results_remain_opaque() {
    for (kind, map, clock, classes) in [
        (Some("ir"), false, false, [0.45, 0.24, 0.04, 0.14]),
        (Some("power"), false, false, [0.50, 0.72, 0.04, 0.06]),
        (Some("timing"), false, false, [0.55, 0.34, 0.14, 0.08]),
        (Some("rcx"), false, false, [0.50, 0.25, 0.14, 0.08]),
        (None, true, false, [0.60, 0.55, 0.04, 0.08]),
        (None, false, true, [0.50, 0.36, 0.14, 0.08]),
    ] {
        let style = for_result_overlay(kind, map, clock);
        assert_eq!(
            [0, 1, 2, 3].map(|class| style.coverage(class, 900.0)),
            classes
        );
    }
    assert_eq!(for_result_overlay(None, false, false), Style::default());
    assert_eq!(
        for_result_overlay(Some("drc"), false, false),
        Style::default()
    );
}

#[test]
fn result_hold_and_late_overlay_share_a_continuous_fade() {
    let target = for_phase("routing", "detailed_route", Some([400.0, 800.0]));
    let opaque = Style::default();
    let ir = for_result_overlay(Some("ir"), false, false);
    let sample = |kind, elapsed| result_transition(target, kind, false, false, elapsed, 1.4);
    assert_eq!(sample(None, 0.0), Transition::between(target, opaque, 0.0));
    assert_eq!(sample(None, 1.39), Transition::between(target, opaque, 1.0));
    assert_eq!(
        sample(Some("ir"), 1.4),
        Transition::between(opaque, ir, 0.0)
    );
    assert_eq!(
        sample(Some("ir"), 1.625),
        Transition::between(opaque, ir, 0.5)
    );
    assert_eq!(
        sample(Some("ir"), 2.0),
        Transition::between(opaque, ir, 1.0)
    );
}

#[test]
fn routing_labels_use_the_recorded_layer_band_regardless_of_kind_case() {
    let layer = (7, LayerRole::from_layer_name("MET2"), 0);
    let metadata = Metadata {
        layers: [("MET2".to_owned(), layer)].into(),
        stack: chip_display::heuristic_layer_stack([layer]),
        origin: [0, 0],
        divisor: 1.0,
        units: None,
    };
    let band = metadata.stack.band(7).unwrap();
    let expected = Some([band.z0 + 300.0, band.z1 + 300.0]);
    for kind in ["Wire", "Via", "Guide", "route_patch", "PDN", "RoUtE"] {
        assert_eq!(
            band_for_label(&metadata, &format!("{kind} · MET2")),
            expected
        );
    }
    assert_eq!(band_for_label(&metadata, "guide · 7"), expected);
    assert_eq!(band_for_label(&metadata, "Cells · MET2"), None);
    assert_eq!(band_for_label(&metadata, "Guide · MET9"), None);
}

#[test]
fn power_creation_focuses_the_current_band_without_moving_geometry() {
    let power = for_phase("floorplan", "stripes", Some([1000.0, 1100.0]));
    assert_eq!(
        [
            power.coverage(3, 500.0),
            power.coverage(3, 1050.0),
            power.coverage(3, 1600.0)
        ],
        [0.25, 1.0, 0.0]
    );
    let mut instance = GpuShapeInstance3d::zeroed();
    instance.z0 = 1000.0;
    instance.z1 = 1100.0;
    instance._pad[1] = 3;
    for t in [0.0, 0.2, 0.8, 1.0, 0.2] {
        let transition =
            Transition::between(for_phase("place", "placement", None), Style::default(), t);
        assert_eq!(transition.coverage(&instance), smooth(t));
        assert_eq!([instance.z0, instance.z1], [1000.0, 1100.0]);
    }
}

use bytemuck::Zeroable;
