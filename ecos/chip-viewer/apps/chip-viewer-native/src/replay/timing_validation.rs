//! Read-only validation against a real STA recording, including physical route coverage.
use super::*;
use crate::replay::data::read;

#[test]
#[ignore = "set ECOS_REPLAY_TEST_CATALOG to newly generated Power Replay data"]
fn real_power_values_reuse_final_instance_geometry() {
    let file = std::env::var("ECOS_REPLAY_TEST_CATALOG").unwrap();
    let catalog: crate::replay::data::Catalog = read(std::path::Path::new(&file)).unwrap();
    let step = catalog
        .steps
        .iter()
        .find(|s| super::super::step_kind(&s.name) == "poweranalysis")
        .unwrap();
    let mut record = Recording::open(&catalog.workspace, step.manifest.as_ref().unwrap()).unwrap();
    record.seek_frame(record.manifest.frames.len() - 1).unwrap();
    let mut analysis = ReplayAnalysis::open(&record);
    assert!(analysis.error.is_empty(), "{}", analysis.error);
    assert_eq!(analysis.data.schema, "ecos.replay.analysis.v2");
    assert_eq!(analysis.len(), 4);
    // Native display cells supply bounds during loading. Check for duplicated
    // geometry in the saved overlay index before those cells are materialized.
    let index = record
        .asset(record.manifest.analysis.as_ref().unwrap())
        .unwrap();
    let saved: Analysis = read(&index).unwrap();
    assert!(saved
        .views
        .iter()
        .flat_map(|v| &v.items)
        .all(|i| i.bboxes.is_empty() && i.positions.is_empty() && i.segments.is_empty()));
    analysis.resolve(&record.scene);
    assert_eq!(analysis.geometry.len(), analysis.len());
    for (view, geometry) in analysis.data.views.iter().zip(&analysis.geometry) {
        assert_eq!(
            geometry.iter().map(|g| g.missing).sum::<usize>(),
            0,
            "{}",
            view.label
        );
        assert!(geometry.iter().all(|g| g.boxes.len() == 1));
        assert_eq!(view.kind, "power");
        assert!(!view.items.is_empty());
        assert_eq!(geometry.len(), view.items.len());
        for (item, resolved) in view.items.iter().zip(geometry) {
            let id = format!("inst:{}", item.label);
            let instance = record
                .scene
                .objects
                .get(&id)
                .unwrap_or_else(|| panic!("missing {id}"));
            assert!(matches!(instance.kind.as_str(), "instance" | "macro"));
            assert_eq!(resolved.boxes[0], instance.bbox, "{}: {id}", view.label);
        }
    }
    println!(
        "Power: 4 components, {} instances per view, boxes match final scene instances",
        analysis.geometry[0].len()
    );
}

#[test]
#[ignore = "set ECOS_REPLAY_TEST_CATALOG to a real STA recording"]
fn real_sta_corner_routes_follow_frozen_native_geometry() {
    let file = std::env::var("ECOS_REPLAY_TEST_CATALOG").unwrap();
    let catalog: crate::replay::data::Catalog = read(std::path::Path::new(&file)).unwrap();
    let step = catalog.steps.iter().find(|s| s.name == "sta").unwrap();
    let mut recording =
        Recording::open(&catalog.workspace, step.manifest.as_ref().unwrap()).unwrap();
    recording
        .seek_frame(recording.manifest.frames.len() - 1)
        .unwrap();
    let mut analysis = ReplayAnalysis::open(&recording);
    analysis.resolve(&recording.scene);
    analysis.resolve_routes(&recording);
    assert!(analysis.error.is_empty(), "{}", analysis.error);
    let mut total = 0;
    let mut unresolved = 0;
    let mut clocks = 0;
    for (view, geometry) in analysis.data.views.iter().zip(&analysis.geometry) {
        if view.kind != "timing" {
            continue;
        }
        let routed: usize = geometry
            .iter()
            .filter_map(|g| g.timing.as_ref())
            .map(|p| p.routed)
            .sum();
        let missing: usize = geometry.iter().map(|g| g.missing).sum();
        println!(
            "{}: {} paths, {routed} routed net arcs, {missing} unresolved",
            view.label,
            view.items.len()
        );
        assert!(view
            .items
            .iter()
            .any(|i| i.details["analysis_type"] == "setup"));
        assert!(view
            .items
            .iter()
            .any(|i| i.details["analysis_type"] == "hold"));
        for path in geometry.iter().filter_map(|g| g.timing.as_ref()) {
            clocks += path.clock_routes();
            for stroke in path.routed_strokes() {
                if stroke.a.layer == stroke.b.layer {
                    assert!(
                        stroke.a.x == stroke.b.x || stroke.a.y == stroke.b.y,
                        "Diagonal routing stroke"
                    );
                } else {
                    assert_eq!(
                        (stroke.a.x, stroke.a.y),
                        (stroke.b.x, stroke.b.y),
                        "Via must only change Z"
                    );
                }
            }
        }
        total += routed;
        unresolved += missing;
    }
    assert!(total > 0);
    assert_eq!(
        unresolved, 0,
        "Real STA data should resolve every recorded net arc"
    );
    assert!(
        analysis.duration() <= 60.0,
        "Corner playback must not scale with path count"
    );
    if analysis.data.views.iter().flat_map(|v| &v.items).any(|i| {
        ["launch_clock_path", "capture_clock_path"].iter().any(|k| {
            i.details[k]
                .as_array()
                .is_some_and(|stages| stages.len() > 1)
        })
    }) {
        assert!(
            clocks > 0,
            "Recorded clocks should resolve against routed geometry"
        );
    }
    println!(
        "Total duration: {} s, {clocks} resolved clock arcs",
        analysis.duration()
    );
}
