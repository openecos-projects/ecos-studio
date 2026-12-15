use super::{open_app, recorded_views_app, stage_app, Fixture, PlaybackMode, ReplayApp};
use egui::{Event, FullOutput, Key, Modifiers, Pos2, RawInput, Rect, Shape};
use serde_json::json;

fn input(width: f32) -> RawInput {
    RawInput {
        screen_rect: Some(Rect::from_min_size(Pos2::ZERO, egui::vec2(width, 960.0))),
        ..Default::default()
    }
}

fn labels(output: &FullOutput) -> impl Iterator<Item = &str> {
    output.shapes.iter().filter_map(|shape| match &shape.shape {
        Shape::Text(text) => Some(text.galley.text()),
        _ => None,
    })
}

fn caption(app: &ReplayApp, width: f32) -> (Rect, FullOutput) {
    let ctx = egui::Context::default();
    let mut bounds = Rect::NOTHING;
    let output = ctx.run(input(width), |ctx| {
        egui::CentralPanel::default().show(ctx, |ui| {
            bounds = app.paint_caption(ui, ctx.screen_rect());
        });
    });
    (bounds, output)
}

#[test]
fn panel_shortcut_restores_full_caption_results() {
    let fixture = Fixture::new();
    let mut app = stage_app(&fixture, "sta");
    app.select(0, app.total, true);
    app.finish_loading_for_test();
    app.completion_results.metrics = vec![
        json!({"id":"sta_setup_wns", "display_name":"Setup WNS", "value":-0.25, "unit":"ns"}),
        json!({"id":"sta_corner_count", "display_name":"STA Corner Count", "value":5}),
    ];
    assert!(app.complete && app.drawer_open);
    let (compact, output) = caption(&app, 1200.0);
    assert!(
        !labels(&output).any(|text| matches!(text, "sta / RESULT" | "STEP RESULTS" | "Setup WNS"))
    );
    let (narrow, _) = caption(&app, 140.0);
    assert_eq!(narrow.width(), 108.0);

    let ctx = egui::Context::default();
    let mut raw = input(1200.0);
    raw.events.push(Event::Key {
        key: Key::P,
        physical_key: Some(Key::P),
        pressed: true,
        repeat: false,
        modifiers: Modifiers::NONE,
    });
    let _ = ctx.run(raw, |ctx| app.keyboard_shortcuts(ctx));
    assert!(!app.drawer_open);
    let (full, output) = caption(&app, 1200.0);
    assert!(compact.width() < full.width() && compact.height() < full.height());
    assert!(compact.area() < full.area() * 0.25);
    for text in [
        "sta / RESULT",
        "STEP RESULTS",
        "Setup WNS",
        "STA Corner Count",
    ] {
        assert!(labels(&output).any(|label| label == text), "{text}");
    }
}

#[test]
fn compact_caption_keeps_recorded_routing_and_signoff_badges() {
    let routing = Fixture::new();
    let mut app = stage_app(&routing, "routing");
    let record = app.recording.as_mut().unwrap();
    let frame = &mut record.manifest.frames[record.scene.revision.unwrap()];
    frame.phase = "detailed_route_iteration".into();
    frame.metrics.insert("iteration".into(), 1.into());
    frame.metrics.insert("violations".into(), 192.into());
    let (_, output) = caption(&app, 1200.0);
    assert!(labels(&output).any(|text| text == "DR Iter 1 · 192 violations"));

    for (stage, kind, badge) in [
        ("drc", "drc", "DRC CLEAN · 0 Violations"),
        ("lvs", "lvs", "LVS CLEAN · 0 Errors"),
        ("antenna_check", "antenna", "ANTENNA CLEAN · 0 Violations"),
    ] {
        let fixture = Fixture::new();
        let mut app = recorded_views_app(&fixture, stage, &[(kind, "Clean")]);
        app.set_playback_mode(PlaybackMode::Cinema);
        let plan = &app.plans[0];
        let offset = plan
            .cinema
            .as_ref()
            .unwrap()
            .view_offset(kind, "Clean")
            .unwrap();
        app.select(0, plan.process_seconds + plan.result_hold() + offset, false);
        app.finish_loading_for_test();
        assert!(app.drawer_open && app.complete);
        let (_, output) = caption(&app, 1200.0);
        assert!(labels(&output).any(|text| text == badge), "{badge}");
    }
}

#[test]
fn drawer_renders_stage_results_before_deduplicated_flow_kpis() {
    let fixture = Fixture::new();
    std::fs::create_dir(fixture.0.join("home")).unwrap();
    fixture.write(
        "home/flow.json",
        json!({"steps":[{"name":"synthesis","state":"Success"},{"name":"sta","state":"Success"}]}),
    );
    fixture.write(
        "catalog.json",
        json!({
            "schema":"ecos.replay.catalog.v1", "workspace":fixture.0,
            "steps":[
            {"name":"synthesis", "seconds":1.0, "reason":"", "nodes":[], "metrics":[
                    {"id":"synthesis_cell_count", "value":42},
                    {"id":"sta_setup_wns", "value":-0.5}
                ]},
            {"name":"sta", "seconds":1.0, "manifest":fixture.0.join("attempts/a/manifest.json"),
             "reason":"", "nodes":[], "metrics":[{"id":"instance_count", "value":99}]}
            ]
        }),
    );
    let mut app = open_app(&fixture);
    app.select(1, app.total, true);
    app.finish_loading_for_test();
    assert!(app.complete && app.error.is_empty(), "{}", app.error);
    let wns = json!({"id":"sta_setup_wns", "display_name":"Setup WNS", "value":-0.25});
    app.completion_results.metrics = vec![
        wns.clone(),
        json!({"id":"sta_corner_count", "display_name":"STA Corner Count", "value":5}),
        wns,
    ];
    let ctx = egui::Context::default();
    let output = ctx.run(input(1600.0), |ctx| app.telemetry_drawer(ctx));
    let names = [
        "CURRENT STAGE",
        "Setup WNS",
        "STA Corner Count",
        "FLOW CUMULATIVE",
        "Cells",
    ];
    assert_eq!(
        labels(&output)
            .filter(|label| names.contains(label))
            .collect::<Vec<_>>(),
        names
    );
    assert!(labels(&output).any(|label| label == "42"));
    assert!(!labels(&output).any(|label| matches!(label, "-0.500" | "99" | "Completed result")));

    let mut stale = crate::replay::dashboard::Dashboard::default();
    stale.stale = true;
    app.dashboard = Some(stale);
    let output = ctx.run(input(1600.0), |ctx| app.telemetry_drawer(ctx));
    assert!(!labels(&output).any(|label| names.contains(&label)));
    assert!(labels(&output).any(|label| label == "Awaiting recorded stage results"));
}

#[test]
fn harden_signoff_hides_2d_caption_and_disables_panel_controls() {
    let fixture = Fixture::new();
    let mut app = stage_app(&fixture, "harden");
    app.select(0, app.total, true);
    app.finish_loading_for_test();
    app.dashboard = Some(Default::default());
    assert!(app.show_harden_signoff());
    let initial = app.drawer_open;
    let ctx = egui::Context::default();
    let mut draw = |raw| {
        ctx.run(raw, |ctx| {
            app.keyboard_shortcuts(ctx);
            app.command_header(ctx);
            egui::CentralPanel::default().show(ctx, |ui| app.main_views(ui));
        })
    };
    let output = draw(input(1280.0));
    assert!(!labels(&output).any(|label| matches!(label, "harden / RESULT" | "Completed result")));
    let pos = output
        .shapes
        .iter()
        .find_map(|shape| match &shape.shape {
            Shape::Text(text) if text.galley.text() == "Panel" => {
                Some(text.pos + text.galley.rect.center().to_vec2())
            }
            _ => None,
        })
        .expect("Panel button");
    let mut raw = input(1280.0);
    raw.events.extend([
        Event::PointerMoved(pos),
        Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed: true,
            modifiers: Modifiers::NONE,
        },
        Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed: false,
            modifiers: Modifiers::NONE,
        },
    ]);
    let _ = draw(raw);
    assert_eq!(app.drawer_open, initial);
    let mut raw = input(1280.0);
    raw.events.push(Event::Key {
        key: Key::P,
        physical_key: Some(Key::P),
        pressed: true,
        repeat: false,
        modifiers: Modifiers::NONE,
    });
    let _ = ctx.run(raw, |ctx| app.keyboard_shortcuts(ctx));
    assert_eq!(app.drawer_open, initial);
}

#[test]
fn selected_object_card_shows_geometry_and_identity_with_the_drawer_open_or_closed() {
    let fixture = Fixture::new();
    let mut app = super::app(&fixture);
    app.selected_objects.insert("inst:a".to_owned());
    for open in [true, false] {
        app.drawer_open = open;
        let ctx = egui::Context::default();
        let paint = |ctx: &egui::Context| app.telemetry_drawer(ctx);
        let mut paint = paint;
        let _ = ctx.run(input(1400.), &mut paint);
        let output = ctx.run(input(1400.), paint);
        let text = labels(&output).collect::<Vec<_>>();
        assert!(
            text.contains(&"inst:a") && text.contains(&"Clear"),
            "{text:?}"
        );
        assert!(text
            .iter()
            .any(|label| label.ends_with("DBU") || label.ends_with("µm")));
    }
}

#[test]
fn retained_lod_notice_stacks_above_gpu_limit() {
    let fixture = Fixture::new();
    fixture.write("attempts/a/frames/0.json",json!({"sequence":0,"base_revision":-1,"checkpoint":true,"upsert":{"die":{"kind":"die","bbox":[0,0,100,100]}},"remove":[]}));
    let mut app = stage_app(&fixture, "place");
    app.sampling.record_dropped("via");
    app.sampling.record_kept();
    let summary = app.sampling;
    app.retain_display();
    app.sampling = Default::default();
    assert_eq!(app.displayed_sampling(), summary);
    app.canvas_cache.static_truncated = true;
    let ctx = egui::Context::default();
    let output = ctx.run(input(1200.0), |ctx| {
        egui::CentralPanel::default().show(ctx, |ui| app.canvas(ui, None));
    });
    let bounds = |prefix: &str| {
        output
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Text(t) if t.galley.text().starts_with(prefix) => {
                    Some(t.visual_bounding_rect())
                }
                _ => None,
            })
            .unwrap()
    };
    assert!(bounds("Large-layout LOD").bottom() < bounds("Geometry sampled").top());
    app.clear_animation();
    assert!(!app.displayed_sampling().is_active());
}
