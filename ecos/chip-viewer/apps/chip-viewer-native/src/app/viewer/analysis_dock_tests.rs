use super::*;
use eframe::App;

#[test]
fn cts_handoff_opens_clock_and_survives_analysis_loading() {
    let (dir, mut viewer) = crate::app::viewer::render_tests::stacked_rect_viewer();
    let cts = temp_snapshot_dir("cts-dock");
    let manifest = write_clock_tree_snapshot(&cts);
    viewer.replace_step(
        ChipViewDb::open(&manifest).unwrap().into(),
        "10_cts_ecc",
        Default::default(),
    );
    let ctx = egui::Context::default();
    poll_snapshot_analysis(&mut viewer, &ctx);
    assert_eq!(
        (viewer.left_dock_tab, viewer.analysis_tab),
        (Some(LeftDockTab::Clock), AnalysisTab::ClockTree)
    );
    assert!(viewer.reveal_left_dock);
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
    fs::remove_dir_all(cts).unwrap();
}

fn clock() -> crate::clock_tree::ClockTreePanel {
    use chipgeom_format::{ClockNodeKind, ClockNodeRecord, ClockRecord, CLOCK_NODE_ROOT};
    let mut snapshot = chipgeom_reader::ClockTreeSnapshot::default();
    snapshot.clocks.push(ClockRecord {
        node_count: 1,
        root_node_count: 1,
        ..Default::default()
    });
    snapshot.nodes.push(ClockNodeRecord {
        kind: ClockNodeKind::RootPort as u8,
        flags: CLOCK_NODE_ROOT,
        ..Default::default()
    });
    snapshot.roots.push(0);
    crate::clock_tree::ClockTreePanel::from_snapshot(&snapshot).unwrap()
}

#[test]
fn analysis_dock_ipc_reveals_clock_and_timing_at_both_widths() {
    let (dir, mut viewer) = crate::app::viewer::render_tests::stacked_rect_viewer();
    let mut app = open(dir.join("geometry.manifest"));
    viewer.clock_tree = Some(clock());
    write_timing_paths(&dir);
    let path = dir.join("timing_paths.json");
    let mut timing: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    timing["paths"][0]["stages"] = json!([
        {"pin":"u0:A","instance":"u0","cell":"BUF","incremental_delay_ns":0.01},
        {"pin":"u1:B","instance":"u1","cell":"BUF","incremental_delay_ns":0.02}
    ]);
    fs::write(path, timing.to_string()).unwrap();
    viewer.timing = Some(timing::TimingPanelState::load(&dir, &viewer.db));
    app.state = ViewerState::Loaded(viewer);
    let ctx = egui::Context::default();
    let mut frame = eframe::Frame::_new_kittest();
    let panel =
        |id| egui::containers::panel::PanelState::load(&ctx, egui::Id::new(id)).map(|s| s.rect);
    let mut draw = |app: &mut ChipViewerApp, events| {
        ctx.run(
            egui::RawInput {
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(1280.0, 860.0),
                )),
                events,
                ..Default::default()
            },
            |ctx| app.update(ctx, &mut frame),
        )
    };
    for (kind, tab, labels) in [
        (
            "clock_tree",
            LeftDockTab::Clock,
            ["CLOCK TREE", "Unit", "Attention", "Selected Node"],
        ),
        (
            "timing_path",
            LeftDockTab::Timing,
            ["TIMING PATH", "WNS", "TNS*", "Stage delay"],
        ),
    ] {
        app.panels.left_collapsed = true;
        let viewer = loaded_viewer(&mut app);
        viewer
            .focus_studio_target(serde_json::from_value(json!({"kind":kind,"id":"0"})).unwrap())
            .unwrap();
        assert_eq!(viewer.left_dock_tab, Some(tab));
        viewer.requested_dock_width = Some(276.0);
        for width in [276.0, 460.0] {
            draw(&mut app, vec![]);
            let output = draw(&mut app, vec![]);
            assert!(!app.panels.left_collapsed);
            let left = panel("chip_viewer_left_dock").unwrap();
            assert_eq!(left.width(), width);
            assert!(panel("chip_viewer_header").unwrap().height() <= 36.0);
            for old in ["clock_tree_graph", "chip_viewer_timing_timeline"] {
                assert!(panel(old).is_none());
            }
            let texts: Vec<_> = output
                .shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    egui::Shape::Text(t) if left.contains(t.visual_bounding_rect().center()) => {
                        Some((t.galley.text(), t.visual_bounding_rect()))
                    }
                    _ => None,
                })
                .collect();
            for label in labels {
                assert!(
                    texts
                        .iter()
                        .any(|(text, rect)| text.contains(label) && left.contains_rect(*rect)),
                    "missing or clipped {label} in {left:?} {texts:?}"
                );
            }
            if width == 276.0 {
                let pos = texts.iter().find(|(t, _)| *t == "»").unwrap().1.center();
                for pressed in [true, false] {
                    draw(
                        &mut app,
                        vec![
                            egui::Event::PointerMoved(pos),
                            egui::Event::PointerButton {
                                pos,
                                button: egui::PointerButton::Primary,
                                pressed,
                                modifiers: egui::Modifiers::NONE,
                            },
                        ],
                    );
                }
            }
        }
    }
    drop(app);
    fs::remove_dir_all(dir).unwrap();
}
