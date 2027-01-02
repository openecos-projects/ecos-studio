use super::*;
use crate::replay::data::{read, tests::Fixture};
use crate::replay::plan::RESULT_SECONDS;
use crate::replay::PlaybackMode;
use serde_json::json;

#[path = "hud_tests.rs"]
mod hud_tests;

fn app(fixture: &Fixture) -> ReplayApp {
    stage_app(fixture, "place")
}

fn stage_app(fixture: &Fixture, step: &str) -> ReplayApp {
    std::fs::create_dir_all(fixture.0.join("home")).unwrap();
    fixture.write(
        "home/flow.json",
        json!({"steps":[{"name":step,"state":"Success"}]}),
    );
    fixture.write("catalog.json", json!({
        "schema":"ecos.replay.catalog.v1", "workspace":fixture.0,
        "steps":[{"name":step, "seconds":3600.0,
            "manifest":fixture.0.join("attempts/a/manifest.json"),"reason":"","metrics":[],"nodes":[]}]
    }));
    open_app(fixture)
}

fn open_app(fixture: &Fixture) -> ReplayApp {
    let mut app = ReplayApp::open_inspect_for_test(&fixture.0.join("catalog.json")).unwrap();
    let plans = app
        .preparation
        .take()
        .unwrap()
        .recv_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    for (start, plan) in app.starts.iter_mut().zip(&plans) {
        *start = app.total;
        app.total += plan.seconds;
    }
    app.plans = plans;
    app.select(0, 0.0, false);
    app.finish_loading_for_test();
    app
}

#[test]
fn transport_rows_fit_both_window_sizes_with_log_collapsed_and_expanded() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    for size in [egui::vec2(1600.0, 960.0), egui::vec2(1280.0, 720.0)] {
        for expanded in [false, true] {
            app.log_expanded = expanded;
            let ctx = egui::Context::default();
            let _ = ctx.run(
                egui::RawInput {
                    screen_rect: Some(egui::Rect::from_min_size(egui::Pos2::ZERO, size)),
                    ..Default::default()
                },
                |ctx| {
                    let screen = ctx.screen_rect();
                    let [strip, log, timeline, controls] = app.transport_panel(ctx);
                    for row in [strip, log, timeline, controls] {
                        assert!(screen.shrink(1.0).contains_rect(row), "{expanded}: {row:?}");
                    }
                    assert_eq!(log.height(), if expanded { 158.0 } else { 52.0 });
                    assert!(controls.bottom() <= screen.bottom() - 4.0, "{controls:?}");
                },
            );
        }
    }
}

fn recorded_views_app(fixture: &Fixture, step: &str, views: &[(&str, &str)]) -> ReplayApp {
    let path = "attempts/a/manifest.json";
    let mut manifest: serde_json::Value = read(&fixture.0.join(path)).unwrap();
    manifest["step"] = json!(step);
    manifest["analysis"] = json!("views.json");
    fixture.write(path, manifest);
    let views: Vec<_> = views
        .iter()
        .map(|(kind, label)| json!({"kind":kind, "label":label, "basis":"final", "items":[]}))
        .collect();
    fixture.write(
        "attempts/a/views.json",
        json!({"schema":"ecos.replay.analysis.v2", "views":views}),
    );
    stage_app(fixture, step)
}

#[test]
fn cinema_phase_counts_only_matching_views_in_playback_order() {
    for (step, kind, inputs, expected) in [
        ("sta", "timing", ["MIN", "TYP"], "Corner 2/2 · MIN"),
        ("rcx", "rcx", ["Cbest", "TYPICAL"], "Corner 2/2 · Cbest"),
        (
            "power_analysis",
            "power",
            ["total power", "internal power"],
            "View 2/2 · total power",
        ),
        (
            "emir",
            "ir",
            ["VSS · IR drop", "VDD · IR drop"],
            "Rail 2/2 · VSS · IR drop",
        ),
    ] {
        let fixture = Fixture::new();
        let mut app = recorded_views_app(
            &fixture,
            step,
            &[(kind, inputs[0]), (kind, inputs[1]), ("lvs", "Extra")],
        );
        app.set_playback_mode(PlaybackMode::Cinema);
        let plan = &app.plans[0];
        let filter = plan.cinema.as_ref().unwrap();
        let position =
            plan.process_seconds + filter.hold + filter.view_offset(kind, inputs[0]).unwrap();
        app.select(0, position, false);
        app.finish_loading_for_test();
        assert_eq!(app.current_phase(), expected);
    }
}

#[test]
fn clicking_result_views_replays_the_corner_with_the_current_mode_pacing() {
    let fixture = Fixture::new();
    let mut app = recorded_views_app(
        &fixture,
        "sta",
        &[
            ("timing", "MIN"),
            ("timing", "TYP"),
            ("power", "Internal power"),
            ("power", "Total power"),
        ],
    );
    for (mode, seconds, offset, phase) in [
        (PlaybackMode::Cinema, 3, 3.0, "Corner 2/2 · MIN"),
        (PlaybackMode::Inspect, 6, 0.0, "Corner 1/2 · MIN"),
    ] {
        app.set_playback_mode(mode);
        let plan = &app.plans[0];
        // Exercise seeks into a stage after earlier stages on the global clock.
        app.starts[0] = 32.0;
        app.total = app.starts[0] + plan.seconds;
        app.select(
            0,
            app.starts[0] + plan.process_seconds + plan.result_hold() + 0.1,
            false,
        );
        app.finish_loading_for_test();
        let ctx = egui::Context::default();
        let draw = |app: &mut ReplayApp, events| {
            ctx.run(
                egui::RawInput {
                    events,
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default().show(ctx, |ui| app.analysis_controls(ui));
                },
            )
        };
        let click = |app: &mut ReplayApp, label| {
            let output = draw(app, vec![]);
            let point = output
                .shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    egui::Shape::Text(text) if text.galley.text() == label => {
                        Some(text.pos + text.galley.size() / 2.0)
                    }
                    _ => None,
                })
                .expect(label);
            let button = |pressed| egui::Event::PointerButton {
                pos: point,
                button: egui::PointerButton::Primary,
                pressed,
                modifiers: egui::Modifiers::NONE,
            };
            draw(app, vec![egui::Event::PointerMoved(point), button(true)]);
            draw(app, vec![button(false)]);
        };
        click(&mut app, "MIN");
        app.finish_loading_for_test();
        let plan = &app.plans[0];
        assert_eq!(
            app.position,
            app.starts[0] + plan.process_seconds + plan.result_hold() + offset
        );
        assert!(app.playing && !app.camera_exact);
        assert_eq!(app.current_phase(), phase);
        let duration = format!("All paths in this corner · {seconds} s");
        assert!(draw(&mut app, vec![]).shapes.iter().any(|shape| {
            matches!(&shape.shape, egui::Shape::Text(text) if text.galley.text() == duration)
        }));
        if mode == PlaybackMode::Cinema {
            let position = app.position;
            click(&mut app, "Total power");
            assert_eq!(app.position, position);
            assert!(!app.playing);
            assert_eq!(app.current_phase(), "View 2/2 · Total power");
        }
    }
}

#[test]
fn manual_camera_fits_first_physical_scene_once() {
    let fixture = Fixture::new();
    let path = "attempts/a/frames/0.json";
    let mut frame: serde_json::Value = read(&fixture.0.join(path)).unwrap();
    frame["upsert"]["die"] = json!({"kind":"die", "bbox":[0,0,1000,800]});
    fixture.write(path, frame);
    let mut app = app(&fixture);
    let ctx = egui::Context::default();
    let render = |app: &mut ReplayApp| {
        let _ = ctx.run(Default::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| app.canvas3d(ui));
        });
    };
    app.view3d.automatic = false;
    app.view3d.auto_spin = false;
    app.view3d.camera.current.pitch = 12_f32.to_radians();
    app.view3d.camera.current.yaw = -90_f32.to_radians();
    render(&mut app);
    assert!(!app.view3d.camera_fitted);

    app.enable_renderer_3d();
    app.finish_loading_for_test();
    render(&mut app);
    let fitted = app.view3d.camera.current;
    assert!(fitted.distance > 100.0);
    assert_eq!((fitted.target.x, fitted.target.y), (500.0, 400.0));
    assert!((fitted.pitch.to_degrees() - 12.0).abs() < 0.001);
    assert_eq!(fitted.yaw.to_degrees(), -90.0);
    assert_eq!(app.view3d.camera.target, fitted);

    app.view3d.camera.current.distance *= 0.5;
    let zoomed = app.view3d.camera.current;
    render(&mut app);
    assert_eq!(app.view3d.camera.current, zoomed);
}

#[test]
fn report_only_dashboard_uses_the_full_stage_even_with_sync_3d() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    app.recording.as_mut().unwrap().manifest.geometry_detail = Some("report_only".into());
    app.logic = Some(Default::default());
    app.view3d.enabled = true;
    let ctx = egui::Context::default();
    let output = ctx.run(
        egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(
                egui::Pos2::ZERO,
                egui::vec2(1200.0, 800.0),
            )),
            ..Default::default()
        },
        |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| app.main_views(ui));
        },
    );
    let mut hero = None;
    for shape in &output.shapes {
        match &shape.shape {
            egui::Shape::Rect(rect) if rect.fill == egui::Color32::from_rgb(12, 29, 45) => {
                hero =
                    Some(hero.map_or(rect.rect.width(), |width: f32| width.max(rect.rect.width())));
            }
            egui::Shape::Text(text) => assert_ne!(text.galley.text(), "3D"),
            _ => {}
        }
    }
    assert!(hero.expect("report hero") > 1100.0);
}

#[test]
fn harden_signoff_follows_completion_seek_errors_and_report_freshness() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    app.dashboard = Some(Default::default());
    let end = app.plans[0].seconds;
    app.select(0, end, true);
    app.finish_loading_for_test();
    assert!(!app.show_harden_signoff(), "other steps keep their sidebar");
    app.catalog.steps[0].name = "Harden".into();
    assert!(app.show_harden_signoff());
    app.error = "Replay unavailable".into();
    assert!(!app.show_harden_signoff());
    app.error.clear();
    app.dashboard.as_mut().unwrap().stale = true;
    assert!(
        !app.show_harden_signoff(),
        "stale reports keep their warning"
    );
    app.dashboard.as_mut().unwrap().stale = false;
    app.select(0, 0.0, false);
    app.finish_loading_for_test();
    assert!(
        !app.show_harden_signoff(),
        "seeking back hides final results"
    );
}

#[test]
fn harden_without_process_clips_waits_until_its_result_hold_finishes() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    app.dashboard = Some(Default::default());
    app.catalog.steps[0].name = "Harden".into();
    app.plans[0].process_seconds = 0.0;
    app.plans[0].seconds = crate::replay::plan::RESULT_SECONDS;
    for time in [0.0, 0.1, app.plans[0].seconds - 0.01] {
        app.select(0, time, false);
        app.finish_loading_for_test();
        assert!(app.complete, "geometry is already in its result phase");
        assert!(!app.show_harden_signoff(), "must not show at {time}");
    }
    app.select(0, app.plans[0].seconds, false);
    app.finish_loading_for_test();
    assert!(app.show_harden_signoff());
    app.select(0, 0.0, false);
    app.finish_loading_for_test();
    assert!(!app.show_harden_signoff());
}

#[test]
fn filler_rows_play_as_one_fast_sweep_with_exact_seeks_and_complete_highlights() {
    let fixture = Fixture::new();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    let frames = manifest["frames"].as_array_mut().unwrap();
    frames.truncate(1);
    frames[0]["state_domain"] = json!("native_input");
    let mut touched = Vec::new();
    for i in 1..=42 {
        let row = i <= 41;
        frames.push(json!({
            "sequence":i,"elapsed_ns":i * 1_000_000_000u64,
            "phase":if row {"filler_row"} else {"committed_database"},
            "subflow":if row {"run filler"} else {"save results"},
            "state_domain":"native_committed","path":format!("frames/{i}.json"),
            "checkpoint":false
        }));
        let mut upsert = serde_json::Map::new();
        if row {
            let id = format!("inst:filler{i}");
            touched.push(id.clone());
            upsert.insert(
                id,
                json!({"kind":"instance","master":format!("FILL{}",i%3),
                "bbox":[0,i*10,5,i*10+5]}),
            );
        }
        fixture.write(
            &format!("attempts/a/frames/{i}.json"),
            json!({
                "sequence":i,"base_revision":i-1,"checkpoint":false,
                "upsert":upsert,"remove":[],"touched":touched
            }),
        );
    }
    manifest["duration_ns"] = json!(43_000_000_000u64);
    fixture.write("attempts/a/manifest.json", manifest);
    let mut app = app(&fixture);
    app.catalog.steps[0].nodes = serde_json::from_value(json!([
        {"seconds": 0.0, "label": "load data"},
        {"seconds": 41.0, "label": "run filler · 41.000s"},
        {"seconds": 42.0, "label": "save results · 1.000s"}
    ]))
    .unwrap();
    assert_eq!(app.plans[0].clips.len(), 3);
    let clip = &app.plans[0].clips[1];
    assert_eq!(clip.kind, Kind::Filler { first: 1 });
    assert_eq!(clip.frame, 41);
    assert!((clip.end - clip.start - 4.0).abs() < 1e-9);
    let start = clip.start;
    let middle = (clip.start + clip.end) / 2.0;
    app.navigate_subflow(crate::replay::navigation::Direction::Next);
    app.finish_loading_for_test();
    assert_eq!(app.position, start);
    assert!(app.reveal.active());
    assert_eq!(app.reveal.fraction("inst:filler41"), 0.0);
    app.playing = true;
    app.advance_playback((middle - start) / app.speed);
    app.finish_loading_for_test();
    assert!(app.reveal.fraction("inst:filler21") > 0.0);
    assert_eq!(app.reveal.fraction("inst:filler41"), 0.0);
    app.playing = false;
    app.select(0, start, false);
    app.finish_loading_for_test();
    for id in &touched {
        assert_eq!(app.reveal.fraction(id), 0.0);
    }
    assert!(!app.reveal.contains("inst:a"));
    app.select(0, middle, false);
    app.finish_loading_for_test();
    assert_eq!(app.reveal.fraction("inst:filler1"), 1.0);
    assert_eq!(app.reveal.fraction("inst:filler41"), 0.0);
    assert!(app.reveal.fraction("inst:filler21") > 0.0);
    assert!(app.reveal.fraction("inst:filler21") < 1.0);
    assert_eq!(app.recording.as_ref().unwrap().scene.touched.len(), 41);

    let node = app.plans[0].display_at_frame(20).unwrap();
    assert!(node > start && node < middle);
    app.select_node_frame(0, node, Some((20.0, Some(20))));
    app.finish_loading_for_test();
    assert!(!app.reveal.active());
    assert_eq!(app.recording.as_ref().unwrap().scene.revision, Some(20));
    assert_eq!(app.recording.as_ref().unwrap().scene.objects.len(), 21);
    app.select(0, middle, false);
    app.finish_loading_for_test();
    assert_eq!(app.reveal.fraction("inst:filler1"), 1.0);
    assert_eq!(app.reveal.fraction("inst:filler41"), 0.0);
    app.select_node(0, app.total, None);
    app.finish_loading_for_test();
    let mut expected = fixture.open();
    expected.seek_frame(42).unwrap();
    assert_eq!(app.recording.as_ref().unwrap().scene, expected.scene);
    assert!(app.complete);
    assert!(!app.reveal.active());
    assert!((app.plans[0].seconds - app.plans[0].process_seconds - 2.0).abs() < 1e-9);
}

#[test]
fn final_change_animates_before_results_and_reverse_seek_is_deterministic() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    let clip = app.plans[0].clips.last().unwrap();
    let midpoint = (clip.start + clip.end) / 2.0;
    app.select(0, midpoint, false);
    app.finish_loading_for_test();
    assert!(!app.complete);
    assert!(app.reveal.active());
    assert_eq!(app.recording.as_ref().unwrap().scene.revision, Some(2));
    let fraction = app.reveal.fraction("inst:a");
    assert!(fraction > 0.0 && fraction < 1.0);
    app.select(0, app.plans[0].process_seconds, false);
    app.finish_loading_for_test();
    assert!(app.complete);
    assert!(!app.reveal.active());
    app.select(0, midpoint, false);
    app.finish_loading_for_test();
    assert_eq!(app.reveal.fraction("inst:a"), fraction);
    app.select_node(0, app.total, None);
    app.finish_loading_for_test();
    assert!(app.complete);
    assert_eq!(
        app.recording.as_ref().unwrap().scene.objects["inst:a"].bbox,
        [20, 0, 25, 5]
    );
    assert!(!app.reveal.active());
}

#[test]
fn motion_pause_resume_speed_and_result_hold_share_the_display_clock() {
    let fixture = Fixture::new();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    for frame in manifest["frames"].as_array_mut().unwrap() {
        frame["phase"] = json!("pre_optimizer_step");
    }
    fixture.write("attempts/a/manifest.json", manifest);
    let mut app = app(&fixture);
    let clip = &app.plans[0].clips[1];
    assert_eq!(clip.kind, Kind::Motion);
    let midpoint = (clip.start + clip.end) / 2.0;
    app.select(0, midpoint, false);
    app.finish_loading_for_test();
    let position = app.position;
    let target = app.recording.as_ref().unwrap().scene.objects["inst:a"].bbox;
    let paused_bounds = app.motion.bounds("inst:a", target);
    assert_eq!(paused_bounds, [5, 0, 10, 5]);
    app.playing = false;
    // A paused UI tick never advances or resets the clip.
    app.advance_playback(0.5);
    app.finish_loading_for_test();
    assert_eq!(app.position, position);
    assert_eq!(app.motion.bounds("inst:a", target), paused_bounds);
    app.playing = true;
    app.speed = 2.0;
    app.advance_playback(0.025);
    app.finish_loading_for_test();
    assert!((app.position - position - 0.05).abs() < 1e-9);
    assert!(app.motion.bounds("inst:a", target)[0] > paused_bounds[0]);
    app.select(0, app.plans[0].process_seconds, false);
    app.finish_loading_for_test();
    let results = app.position;
    app.advance_playback(0.5);
    app.finish_loading_for_test();
    assert_eq!(app.position, results + 1.0);
    assert!(app.complete);
    app.advance_playback(0.5);
    app.finish_loading_for_test();
    assert_eq!(app.position, app.total);
    app.advance_playback(0.01);
    app.finish_loading_for_test();
    assert!(!app.playing);
}

#[test]
fn subflow_node_shows_its_exact_frame_instead_of_the_next_animation() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    let display = app.plans[0].display_at_source(1.0);
    let clip = &app.plans[0].clips[1];
    app.select(0, (clip.start + clip.end) / 2.0, false);
    app.finish_loading_for_test();
    assert!(app.reveal.active());
    app.select_node(0, display, Some(1.0));
    app.finish_loading_for_test();
    assert!(!app.complete);
    assert!(!app.reveal.active());
    assert_eq!(app.recording.as_ref().unwrap().scene.revision, Some(1));
    assert_eq!(
        app.recording.as_ref().unwrap().scene.objects["inst:a"].bbox,
        [10, 0, 15, 5]
    );
}

#[test]
fn navigation_visits_overlapping_subflows_and_ignores_route_milestones() {
    use crate::replay::navigation::Direction;
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    app.catalog.steps[0].nodes = serde_json::from_value(json!([
        {"seconds": 1.0, "label": "first"},
        {"seconds": 1.0, "label": "second"},
        {"seconds": 1.5, "label": "route milestone", "sequence": 2}
    ]))
    .unwrap();
    app.playing = true;
    app.navigate_subflow(Direction::Next);
    assert!(!app.playing);
    assert_eq!(app.navigation_node, Some((0, 0)));
    app.navigate_subflow(Direction::Next);
    assert_eq!(app.navigation_node, Some((0, 1)));
    app.navigate_subflow(Direction::Next);
    assert_eq!(app.navigation_node, Some((0, 1)));
    app.navigate_subflow(Direction::Previous);
    assert_eq!(app.navigation_node, Some((0, 0)));
    app.navigate_step(Direction::Previous);
    assert_eq!(
        (app.step, app.position, app.navigation_node),
        (0, 0.0, None)
    );
}

#[test]
fn step_navigation_moves_one_step_and_clamps_at_ends() {
    use crate::replay::navigation::Direction;
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    app.catalog.steps.push(
        serde_json::from_value(json!({
            "name": "next", "seconds": 0.0, "reason": "unavailable", "metrics": []
        }))
        .unwrap(),
    );
    app.starts.push(app.total);
    app.plans.push(crate::replay::plan::StepPlan::unavailable(
        "unavailable".into(),
    ));
    app.navigate_step(Direction::Next);
    assert_eq!((app.step, app.position), (1, app.starts[1]));
    app.navigate_step(Direction::Next);
    assert_eq!(app.step, 1);
    app.navigate_step(Direction::Previous);
    assert_eq!((app.step, app.position), (0, 0.0));
}

#[test]
#[ignore = "requires ECOS_FILLER_CATALOG with a real filler recording"]
fn real_filler_subflow_navigation_preserves_reveal() {
    use crate::replay::navigation::Direction;
    fn finish_real_loading(app: &mut ReplayApp) {
        let started = std::time::Instant::now();
        while app.pending.is_some() {
            app.poll_loader();
            assert!(
                started.elapsed().as_secs() < 120,
                "Real workspace seek timed out"
            );
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
    }
    let mut app = ReplayApp::open_inspect_for_test(std::path::Path::new(
        &std::env::var("ECOS_FILLER_CATALOG").unwrap(),
    ))
    .unwrap();
    let plans = app
        .preparation
        .take()
        .unwrap()
        .recv_timeout(std::time::Duration::from_secs(120))
        .unwrap();
    app.total = plans.iter().map(|plan| plan.seconds).sum();
    app.plans = plans;
    app.select(0, 0.0, false);
    finish_real_loading(&mut app);
    app.navigate_subflow(Direction::Next);
    finish_real_loading(&mut app);
    let clip = app.plans[0]
        .clips
        .iter()
        .find(|clip| matches!(clip.kind, Kind::Filler { .. }))
        .unwrap();
    assert!((clip.end - clip.start - 4.0).abs() < 1e-9);
    let record = app.recording.as_ref().unwrap();
    assert!(app.plans[0]
        .clips
        .iter()
        .all(|clip| record.manifest.frames[clip.frame].subflow != "run rcx"));
    assert!(crate::replay::analysis_data::load(record)
        .unwrap()
        .views
        .is_empty());
    assert_eq!(crate::replay::analysis_data::duration(record).unwrap(), 0.0);
    assert!(app.position <= clip.start);
    let middle = (clip.start + clip.end) / 2.0;
    app.select(0, middle, false);
    finish_real_loading(&mut app);
    let scene = &app.recording.as_ref().unwrap().scene;
    let fractions: Vec<_> = scene
        .objects
        .keys()
        .filter(|id| app.reveal.contains(id))
        .map(|id| app.reveal.fraction(id))
        .collect();
    assert!(fractions.len() > 100, "{} filler cells", fractions.len());
    assert!(fractions.contains(&0.0));
    assert!(fractions.contains(&1.0));
    println!(
        "Verified {} real filler cells reveal progressively",
        fractions.len()
    );
    let final_hold = app.plans[0].clips.last().unwrap();
    assert_eq!(final_hold.kind, Kind::Hold);
    app.select(0, final_hold.start, false);
    finish_real_loading(&mut app);

    let completing = std::time::Instant::now();
    app.select(0, app.total, true);
    finish_real_loading(&mut app);
    assert!(app.error.is_empty(), "{}", app.error);
    assert!(app.complete && app.clock_tree.is_some());
    assert_eq!(app.clock_overlay.len(), 0);
    assert!(app.clock_load.is_some());
    println!(
        "Filler completed in {:?}; clock overlay still pending",
        completing.elapsed()
    );

    let ctx = egui::Context::default();
    while app.clock_load.is_some() {
        app.poll_clock_overlay(&ctx);
        assert!(
            completing.elapsed().as_secs() < 120,
            "Clock routing timed out"
        );
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    assert!(
        app.clock_overlay.error.is_empty(),
        "{}",
        app.clock_overlay.error
    );
    assert!(app.clock_overlay.len() > 0);
    assert!(app.analysis.selected_description().is_none());
    assert_eq!(app.current_phase(), "Completed result");
    println!(
        "Filler final result: {} clock routes, {} analysis views, {:.2}s total",
        app.clock_overlay.len(),
        app.analysis.len(),
        app.total
    );
}

#[test]
fn rerun_rejects_prepared_plan_before_loading_another_clip() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    fixture.write(
        "manifest.json",
        json!({"status":"recording","attempt_id":"b"}),
    );
    app.select(0, app.plans[0].clips[1].start, false);
    app.finish_loading_for_test();
    assert!(app.error.contains("invalidated"));
    assert!(app.recording.is_none());
}

#[test]
fn maps_follow_completion_and_speed_without_leaking_into_process_seek() {
    let fixture = Fixture::new();
    let maps = fixture.0.join("attempts/a/maps/density_map");
    std::fs::create_dir_all(&maps).unwrap();
    std::fs::write(
        maps.join("layout.csv"),
        "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,10,10\n",
    )
    .unwrap();
    std::fs::write(maps.join("a.csv"), "0.1\n").unwrap();
    std::fs::write(maps.join("b.csv"), "0.8\n").unwrap();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    manifest["maps"] = json!("maps");
    fixture.write("attempts/a/manifest.json", manifest);
    let mut app = app(&fixture);
    let process = app.plans[0].process_seconds;
    assert_eq!(app.total, process + RESULT_SECONDS + 2.0 * MAP_SECONDS);
    app.select(0, process, false);
    app.finish_loading_for_test();
    assert!(app.complete);
    assert_eq!(app.maps.selected, None);
    app.playing = true;
    app.speed = 4.0;
    app.advance_playback(0.5);
    app.finish_loading_for_test();
    assert_eq!(app.maps.selected, Some(0));
    assert!(app.maps.error.is_empty());
    app.advance_playback(0.5);
    app.finish_loading_for_test();
    assert_eq!(app.maps.selected, Some(1));
    app.playing = false;
    app.advance_playback(0.5);
    app.finish_loading_for_test();
    assert_eq!(app.maps.selected, Some(1));
    app.select(0, process - 0.1, false);
    app.finish_loading_for_test();
    assert!(!app.complete);
    assert_eq!(app.maps.selected, None);
    app.select_node(0, app.total, None);
    app.finish_loading_for_test();
    assert!(app.complete);
    assert_eq!(app.maps.selected, None);
}

#[test]
fn frame_sequence_takes_priority_over_ambiguous_node_timestamp() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    let display = app.plans[0].display_at_frame(1).unwrap();
    // The timestamp would select a later state; the recorded frame ID wins.
    app.select_node_frame(0, display, Some((100.0, Some(1))));
    app.finish_loading_for_test();
    assert_eq!(app.recording.as_ref().unwrap().scene.revision, Some(1));
    assert!(!app.complete);
    assert!(!app.reveal.active());
}

#[test]
fn dual_view_loads_one_revision_and_pause_keeps_camera_and_geometry_progress() {
    let fixture = Fixture::new();
    let mut application = app(&fixture);
    application.view3d.enabled = true;
    application.view3d.needs_prepare = true;
    let clip = &application.plans[0].clips[1];
    let midpoint = (clip.start + clip.end) * 0.5;
    application.select(0, midpoint, false);
    application.finish_loading_for_test();
    assert!(application.view3d.error.is_empty());
    let visual = application.view3d.scene.as_ref().unwrap();
    assert_eq!(visual.ids, vec![Some("inst:a".into())]);
    let progress = application
        .reveal
        .progress()
        .unwrap_or_else(|| application.motion.progress());
    let expected = application.motion.bounds(
        "inst:a",
        application.reveal.bounds(
            "inst:a",
            &application.recording.as_ref().unwrap().scene.objects["inst:a"],
        ),
    );
    let actual = crate::replay::scene3d::bounds_at(&visual.instances[0], progress);
    assert!(actual
        .iter()
        .zip(expected)
        .all(|(a, b)| (*a - b as f32).abs() <= 1.0));
    let camera = application.camera_preset();
    application.playing = false;
    application.advance_playback(1.0);
    assert_eq!(application.camera_preset(), camera);
    assert_eq!(application.position, midpoint);
    application.select_node_frame(0, midpoint, Some((0.0, Some(0))));
    application.finish_loading_for_test();
    assert_eq!(
        application.recording.as_ref().unwrap().scene.revision,
        Some(0)
    );
    assert_eq!(
        application.view3d.scene.as_ref().unwrap().instances[0].animation,
        [0.0; 4]
    );
    application.view3d.automatic = false;
    let manual = application.view3d.camera.current;
    application.select(0, application.total, true);
    application.finish_loading_for_test();
    assert!(!application.view3d.automatic);
    assert_eq!(application.view3d.camera.current, manual);
    application.set_three_d(false);
    application.finish_loading_for_test();
    assert!(application.view3d.scene.is_none());
    assert!(application.complete);
}

#[test]
fn disabling_three_d_preserves_a_pending_exact_node() {
    let fixture = Fixture::new();
    let mut application = app(&fixture);
    application.view3d.enabled = true;
    application.view3d.needs_prepare = true;
    let clip = &application.plans[0].clips[1];
    let midpoint = (clip.start + clip.end) * 0.5;
    application.select_node_frame(0, midpoint, Some((0.0, Some(0))));
    application.set_three_d(false);
    application.finish_loading_for_test();
    assert_eq!(
        application.recording.as_ref().unwrap().scene.revision,
        Some(0)
    );
    assert!(application.camera_exact);
    assert!(!application.complete);
    assert!(application.view3d.scene.is_none());
}

#[test]
fn stage_camera_defaults_to_automatic_height() {
    let view = crate::replay::view3d::View3d::default();
    assert_eq!(view.z_scale, 1.0);
    assert!(view.automatic);
    assert!(!view.auto_spin);
    assert!(!view.z_scale_manual);
    assert!(!view.fit_requested);
}

#[test]
fn clock_reveal_is_completion_only_and_obeys_seek_pause_and_speed() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    let process = app.plans[0].process_seconds;
    let hold = app.plans[0].result_hold();
    assert_eq!(app.clock_progress(), None);
    app.select(0, process, false);
    app.finish_loading_for_test();
    assert_eq!(app.clock_progress(), Some(0.0));
    app.playing = true;
    app.speed = 2.0;
    app.advance_playback(hold / 4.0);
    app.finish_loading_for_test();
    assert!((app.clock_progress().unwrap() - 0.5).abs() < 1e-9);
    app.playing = false;
    app.advance_playback(0.5);
    assert!((app.clock_progress().unwrap() - 0.5).abs() < 1e-9);
    app.select(0, process, true);
    app.finish_loading_for_test();
    assert_eq!(app.clock_progress(), Some(1.0));
    app.select(0, process - 0.1, false);
    app.finish_loading_for_test();
    assert_eq!(app.clock_progress(), None);
    app.select(0, process + hold / 4.0, false);
    app.finish_loading_for_test();
    assert!((app.clock_progress().unwrap() - 0.25).abs() < 1e-9);
    app.error = "Replay attempt replaced".into();
    assert_eq!(app.clock_progress(), None);
}

#[test]
fn replay_starts_with_layout_inset_and_native_z_scale_defaults() {
    let fixture = Fixture::new();
    let app = app(&fixture);
    assert_eq!(app.zoom, 0.82);
    assert_eq!(app.view3d.z_scale, 1.0);
}

#[test]
fn empty_analysis_completion_node_stays_paused() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    for name in ["rcx", "sta", "poweranalysis"] {
        app.catalog.steps[0].name = name.into();
        app.select_node(0, 0.0, None);
        app.finish_loading_for_test();
        assert_eq!(app.position, app.starts[0] + app.plans[0].seconds);
        assert!(!app.playing);
    }
}

#[test]
fn automatic_rotation_obeys_playback_and_signoff_visibility() {
    let fixture = Fixture::new();
    let mut frame: serde_json::Value = read(&fixture.0.join("attempts/a/frames/0.json")).unwrap();
    frame["upsert"]["die"] = json!({"kind":"die","bbox":[0,0,1000,1000]});
    fixture.write("attempts/a/frames/0.json", frame);
    let mut app = app(&fixture);
    app.enable_renderer_3d();
    app.finish_loading_for_test();
    app.view3d.auto_spin = true;
    let ctx = egui::Context::default();
    let paint = |app: &mut ReplayApp| {
        let _ = ctx.run(Default::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| app.canvas3d(ui));
        });
        app.view3d.camera.current.yaw
    };
    app.playing = false;
    let initial = paint(&mut app);
    assert_eq!(app.view3d.yaw_drift, 0.0);
    app.playing = true;
    let advanced = paint(&mut app);
    assert!(advanced > initial && advanced - initial < 0.01);
    let drift = app.view3d.yaw_drift;
    app.catalog.steps[0].name = "Harden".into();
    app.complete = true;
    app.position = app.plans[0].seconds;
    app.dashboard = Some(Default::default());
    paint(&mut app);
    assert_eq!(app.view3d.yaw_drift, drift);
}

fn navigation_app(fixture: &Fixture) -> ReplayApp {
    std::fs::create_dir_all(fixture.0.join("home")).unwrap();
    fixture.write(
        "home/flow.json",
        json!({"steps":[{"name":"place","state":"Success"},{"name":"route","state":"Success"}]}),
    );
    let steps = ["place", "route"].map(|name| json!({
        "name":name, "seconds":3600.0,
        "manifest":fixture.0.join("attempts/a/manifest.json"), "reason":"", "metrics":[],
        "nodes":[{"seconds":3600.0,"label":"save results"},{"seconds":3600.0,"label":"export results"}]
    }));
    fixture.write(
        "catalog.json",
        json!({
            "schema":"ecos.replay.catalog.v1", "workspace":fixture.0, "steps":steps
        }),
    );
    open_app(fixture)
}

#[test]
fn completed_subflow_loads_preserve_the_cursor_in_both_directions() {
    use super::super::navigation::Direction::{Next, Previous};

    let fixture = Fixture::new();
    let mut app = navigation_app(&fixture);
    for (direction, expected, loads) in [
        (Next, (0, 0), true),
        (Next, (0, 1), false),
        (Next, (1, 0), true),
        (Next, (1, 1), false),
        (Previous, (1, 0), false),
        (Previous, (0, 1), true),
        (Previous, (0, 0), false),
    ] {
        app.navigate_subflow(direction);
        assert!(app.complete);
        assert_eq!(app.pending.is_some(), loads);
        app.finish_loading_for_test();
        assert_eq!(app.navigation_node, Some(expected));
    }
}

#[test]
fn replay_shortcuts_cover_playback_navigation_speed_fit_and_escape() {
    use egui::{Key, Modifiers};
    let fixture = Fixture::new();
    let mut app = navigation_app(&fixture);
    let ctx = egui::Context::default();
    let press = |app: &mut ReplayApp, key, modifiers, focused| {
        let _ = ctx.run(
            egui::RawInput {
                modifiers,
                events: [true, false]
                    .map(|pressed| egui::Event::Key {
                        key,
                        physical_key: None,
                        pressed,
                        repeat: false,
                        modifiers,
                    })
                    .into(),
                ..Default::default()
            },
            |ctx| {
                if focused {
                    ctx.memory_mut(|memory| memory.request_focus(egui::Id::new("editable")));
                }
                app.keyboard_shortcuts(ctx);
            },
        );
        ctx.memory_mut(|memory| memory.surrender_focus(egui::Id::new("editable")));
    };
    let key = |app: &mut ReplayApp, k| press(app, k, Modifiers::NONE, false);
    let shift = |app: &mut ReplayApp, k| press(app, k, Modifiers::SHIFT, false);
    key(&mut app, Key::Space);
    assert!(app.playing);
    key(&mut app, Key::Space);
    assert!(!app.playing);
    press(&mut app, Key::Space, Modifiers::NONE, true);
    assert!(!app.playing);

    key(&mut app, Key::ArrowRight);
    app.finish_loading_for_test();
    assert_eq!(app.navigation_node, Some((0, 0)));
    key(&mut app, Key::ArrowRight);
    assert_eq!(app.navigation_node, Some((0, 1)));
    key(&mut app, Key::ArrowLeft);
    assert_eq!(app.navigation_node, Some((0, 0)));

    app.pan_2d = [5.0, 7.0];
    shift(&mut app, Key::ArrowRight);
    assert_eq!(
        (app.step, app.position, app.pan_2d),
        (1, app.starts[1], [0.0; 2])
    );
    shift(&mut app, Key::ArrowLeft);
    assert_eq!((app.step, app.position), (0, 0.0));

    key(&mut app, Key::End);
    assert_eq!((app.step, app.position), (1, app.total));
    assert!(app.complete);
    key(&mut app, Key::Home);
    assert_eq!((app.step, app.position), (0, 0.0));
    key(&mut app, Key::End);
    key(&mut app, Key::Space);
    assert_eq!((app.step, app.position, app.playing), (0, 0.0, true));

    shift(&mut app, Key::Plus);
    assert_eq!(app.speed, 2.0);
    for speed in [4.0, 8.0, 32.0, 64.0, 64.0] {
        key(&mut app, Key::Equals);
        assert_eq!(app.speed, speed);
    }
    for speed in [32.0, 8.0, 4.0, 2.0, 1.0, 0.5, 0.25, 0.25] {
        key(&mut app, Key::Minus);
        assert_eq!(app.speed, speed);
    }

    let dirty_view = |app: &mut ReplayApp| {
        app.focus = Some([10, 20, 30, 40]);
        app.zoom = 3.0;
        app.pan_2d = [5.0, 7.0];
        app.selected_objects.insert("inst:a".into());
        app.view3d.fit_requested = false;
    };
    for keyboard in [false, true] {
        dirty_view(&mut app);
        if keyboard {
            key(&mut app, Key::F);
        } else {
            app.fit_views();
        }
        assert_eq!((app.focus, app.zoom, app.pan_2d), (None, 1.0, [0.0; 2]));
        assert!(app.selected_objects.is_empty() && app.view3d.fit_requested);
    }
    dirty_view(&mut app);
    app.focus_bounds([0, 0, 5, 5]);
    assert_eq!(app.pan_2d, [0.0; 2]);
    dirty_view(&mut app);
    app.analysis_open = true;
    key(&mut app, Key::Escape);
    assert!(!app.analysis_open && app.focus.is_some());
    assert!(!app.selected_objects.is_empty());
    key(&mut app, Key::Escape);
    assert_eq!((app.focus, app.zoom, app.pan_2d), (None, 3.0, [0.0; 2]));
    assert!(app.selected_objects.is_empty() && !app.view3d.fit_requested);

    assert!(app.drawer_open && !app.log_expanded);
    key(&mut app, Key::P);
    key(&mut app, Key::L);
    assert!(!app.drawer_open && app.log_expanded);
    key(&mut app, Key::P);
    key(&mut app, Key::L);
    assert!(app.drawer_open && !app.log_expanded);
    key(&mut app, Key::R);
    assert_eq!((app.step, app.position, app.playing), (0, 0.0, true));

    key(&mut app, Key::Num2);
    assert!(
        !app.view3d.enabled,
        "Split stays disabled without GPU support"
    );
    key(&mut app, Key::Num3);
    assert!(!app.view3d.enabled, "3D stays disabled without GPU support");
}

#[test]
fn completion_keeps_the_prepared_static_scene() {
    let fixture = Fixture::new();
    let manifest_path = "attempts/a/manifest.json";
    let mut manifest: serde_json::Value = read(&fixture.0.join(manifest_path)).unwrap();
    manifest["frames"][2]["phase"] = json!("committed_database");
    fixture.write(manifest_path, manifest);
    fixture.write(
        "attempts/a/frames/2.json",
        json!({"sequence":2,"base_revision":1,"checkpoint":false,"upsert":{},"remove":[]}),
    );
    let mut app = app(&fixture);
    app.enable_renderer_3d();
    app.finish_loading_for_test();
    let plan = &app.plans[0];
    let last_hold = plan.clips.last().unwrap();
    assert_eq!(last_hold.kind, Kind::Hold);
    assert!(last_hold.start < plan.process_seconds);
    app.select(0, last_hold.start, false);
    app.finish_loading_for_test();
    let epoch = app.view3d.epoch;
    let before = app.recording.as_ref().unwrap().scene.objects.clone();
    app.select(0, app.plans[0].process_seconds, false);
    assert!(app.complete && app.pending.is_some());
    app.finish_loading_for_test();
    assert!(app.clock_tree_attempted);
    assert_eq!(app.view3d.epoch, epoch);
    assert!(std::sync::Arc::ptr_eq(
        &before,
        &app.recording.as_ref().unwrap().scene.objects,
    ));
}

#[test]
fn cinema_switch_preserves_exact_source_nodes_and_restores_inspect_duration() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    let inspect = app.total;
    let time = app.plans[0].display_at_frame(1).unwrap();
    app.select_node_frame(0, time, Some((0.0, Some(1))));
    app.finish_loading_for_test();
    app.set_playback_mode(crate::replay::PlaybackMode::Cinema);
    app.finish_loading_for_test();
    assert!(app.total < inspect);
    assert!(app.camera_exact && !app.complete);
    assert_eq!(app.recording.as_ref().unwrap().scene.revision, Some(1));
    app.set_playback_mode(crate::replay::PlaybackMode::Inspect);
    app.finish_loading_for_test();
    assert_eq!(app.total, inspect);
    assert_eq!(app.recording.as_ref().unwrap().scene.revision, Some(1));
}

#[test]
fn cross_step_seek_retains_front_buffer_until_atomic_swap_and_clears_it_on_error() {
    let fixture = Fixture::new();
    fixture.write("attempts/a/frames/2.json", json!({
        "sequence":2,"base_revision":1,"checkpoint":false,"upsert":{"die":{"kind":"die","bbox":[0,0,100,100]}},
        "remove":[]
    }));
    let mut app = navigation_app(&fixture);
    let old = app.displayed_scene().unwrap().clone();
    app.enable_renderer_3d();
    app.finish_loading_for_test();
    app.recording.as_mut().unwrap().manifest.geometry_detail = Some("report_only".into());
    app.logic = Some(Default::default());
    let epoch = app.view3d.epoch;
    app.select(1, app.starts[1], false);
    assert!(app.pending.is_some() && app.is_step_transition_pending());
    app.finish_loading_for_test();
    assert!(app.pending.is_none() && app.is_step_transition_pending());
    assert_eq!(app.recording.as_ref().unwrap().scene.revision, Some(0));
    assert_eq!(app.displayed_scene(), Some(&old));
    assert!(app.is_report_only_display());
    assert!(app.logic.is_some() && app.view3d.scene.is_some());
    assert_eq!(app.view3d.epoch, epoch);
    app.select(1, app.starts[1] + app.plans[1].process_seconds, false);
    app.finish_loading_for_test();
    assert!(!app.is_step_transition_pending() && app.pending_since.is_none());
    assert_eq!(app.displayed_scene().unwrap().revision, Some(2));
    assert!(!app.is_report_only_display());
    assert_ne!(app.view3d.epoch, epoch);

    app.select(0, app.starts[0], false);
    assert_eq!(app.displayed_scene().unwrap().revision, Some(2));
    let error = "Replay invalidated by a rerun";
    app.fail_display(error.into());
    assert_eq!(app.error, error);
    assert!(app.retained.is_none() && app.displayed_scene().is_none());
    assert!(app.logic.is_none() && app.view3d.scene.is_none());
}

#[test]
fn log_clock_interpolates_hold_and_collapsed_cinema_during_playback_and_rewind() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    let start = 1_000_000_000;
    let end = 2_000_000_000;
    app.plans[0].clips = vec![super::super::plan::Clip {
        frame: 2,
        start: 0.0,
        end: 2.0,
        kind: Kind::Hold,
    }];
    app.plans[0].process_seconds = 2.0;
    app.plans[0].seconds = 4.0;
    app.playing = true;
    for (position, expected) in [
        (0.0, start),
        (0.5, 1_250_000_000),
        (1.0, 1_500_000_000),
        (0.0, start),
    ] {
        app.select(0, position, false);
        app.finish_loading_for_test();
        assert_eq!(app.log_time(), expected);
        assert!(app.log_time() < end);
    }

    app.playback_mode = super::super::PlaybackMode::Cinema;
    app.recording.as_mut().unwrap().manifest.geometry_detail = Some("shared_geometry".into());
    for (position, expected) in [
        (0.0, 0),
        (0.5, 750_000_000),
        (1.0, 1_500_000_000),
        (2.0, 3_000_000_000),
    ] {
        app.select(0, position, false);
        app.finish_loading_for_test();
        assert_eq!(app.log_time(), expected);
    }
}

#[test]
fn pending_frame_is_replaced_when_results_renderer_or_animation_change() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    let frame = 2;
    let clip = Some(app.plans[0].clips.len() - 1);
    app.request_frame(frame, clip, false).unwrap();
    let first = app.pending.unwrap();
    app.request_frame(frame, clip, false).unwrap();
    assert_eq!(app.pending.unwrap().token, first.token);

    app.complete = true;
    app.request_frame(frame, clip, false).unwrap();
    let results = app.pending.unwrap();
    assert!(results.results && results.token != first.token);

    app.enable_renderer_3d();
    let three_d = app.pending.unwrap();
    assert_eq!((three_d.frame, three_d.clip), (frame, clip));
    assert!(three_d.three_d.is_some() && three_d.token != results.token);

    app.view3d.needs_prepare = false;
    app.smooth = !app.smooth;
    app.request_frame(frame, clip, false).unwrap();
    let animated = app.pending.unwrap();
    assert_ne!(animated.animate, three_d.animate);
    assert_ne!(animated.token, three_d.token);
}

#[test]
fn changing_animation_keeps_the_completion_node_selected() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    app.select(0, app.total, true);
    let old = app.pending.unwrap().token;
    app.smooth = !app.smooth;
    app.refresh_animation_preference();
    assert!(app.complete && app.completion_node_selected && app.camera_exact);
    assert_ne!(app.pending.unwrap().token, old);
    assert!(app.prefetched_key.is_none());
}

#[test]
fn incoming_logical_scene_or_die_less_results_replace_retained_display() {
    for logical in [false, true] {
        let fixture = Fixture::new();
        if logical {
            let path = "attempts/a/manifest.json";
            let mut manifest: serde_json::Value = read(&fixture.0.join(path)).unwrap();
            manifest["frames"][0]["logical"] = json!("logic.json");
            fixture.write(path, manifest);
            fixture.write(
                "attempts/a/logic.json",
                json!({
                    "cell_count":1,"net_count":1,"cell_types":{},"connections":[]
                }),
            );
        }
        let mut app = navigation_app(&fixture);
        app.recording.as_mut().unwrap().manifest.geometry_detail = Some("report_only".into());
        let start = app.starts[1];
        let completion = start + app.plans[1].process_seconds;
        app.select(1, if logical { start } else { completion }, !logical);
        assert!(app.retained.is_some());
        assert!(!app.show_result_overlays());
        app.finish_loading_for_test();
        assert!(app.retained.is_none());
        assert_eq!(app.displayed_step(), 1);
        assert!(!app.displayed_scene().unwrap().objects.contains_key("die"));
        assert_eq!(app.logic.is_some(), logical);
        assert_eq!(app.clock_tree_attempted, !logical);
        assert_eq!(app.show_result_overlays(), !logical);
    }
}

#[test]
fn inspect_rewind_to_first_map_starts_without_a_previous_map() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    app.maps = crate::replay::maps::tests::maps_with_values(&[
        ("first", [0.0, 2.0]),
        ("second", [2.0, 0.0]),
    ]);
    let start = app.plans[0].process_seconds + app.plans[0].result_hold();
    app.position = start + MAP_SECONDS;
    app.refresh_complete_state();
    assert_eq!(app.maps.selected, Some(1));
    app.position = start;
    app.refresh_complete_state();
    assert_eq!(app.maps.selected, Some(0));
    assert_eq!(
        app.maps
            .morphed_cells()
            .map(|(_, value)| value)
            .collect::<Vec<_>>(),
        [0.0, 1.0]
    );
}

#[test]
fn focus_and_reveal_keep_extreme_boxes_in_range() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    let full = [i64::MIN, i64::MIN, i64::MAX, i64::MAX];
    app.focus_bounds(full);
    assert_eq!(app.focus, Some(full));
    for kind in ["macro", "wire"] {
        let object = serde_json::from_value(json!({"kind":kind,"bbox":full})).unwrap();
        let part = crate::replay::reveal::Reveal::bounds_at(&object, 0.5);
        assert!(part[0] < part[2] && part[1] < part[3]);
        assert_ne!(part, full);
    }
}

#[test]
fn playback_controls_stay_paused_after_failed_restart() {
    let fixture = Fixture::new();
    let mut app = app(&fixture);
    app.recording = None;
    app.plans[0].error = "Recording unavailable".into();
    app.position = app.total;
    app.toggle_playback();
    assert_eq!(app.error, "Recording unavailable");
    assert!(!app.playing);
    app.restart_step();
    assert_eq!(app.error, "Recording unavailable");
    assert!(!app.playing);
}

#[test]
fn paused_frame_steps_seek_by_identity_and_loop_restarts_the_workspace() {
    let fixture = Fixture::new();
    let mut replay = app(&fixture);
    replay.step_frame(-1);
    replay.finish_loading_for_test();
    let before = replay.recording.as_ref().unwrap().scene.revision.unwrap();
    replay.step_frame(1);
    replay.finish_loading_for_test();
    assert_eq!(
        replay.recording.as_ref().unwrap().scene.revision,
        Some(before + 1)
    );
    assert!(!replay.playing);
    replay.step_frame(-1);
    replay.finish_loading_for_test();
    assert_eq!(
        replay.recording.as_ref().unwrap().scene.revision,
        Some(before)
    );
    replay.position = replay.total;
    replay.looping = true;
    replay.playing = true;
    replay.advance_playback(0.1);
    assert_eq!(replay.position, 0.0);
    assert!(replay.playing);
}

#[test]
fn harden_replay_complete_normalizes_numbered_harden_step() {
    let fixture = Fixture::new();
    let mut harden = stage_app(&fixture, "17_harden_ecc");
    harden.complete = true;
    harden.position = harden.starts[harden.step] + harden.plans[harden.step].seconds;
    assert!(harden.harden_replay_complete());

    let fixture_route = Fixture::new();
    let mut route = stage_app(&fixture_route, "07_routing_placeopt");
    route.complete = true;
    route.position = route.starts[route.step] + route.plans[route.step].seconds;
    assert!(!route.harden_replay_complete());
}
