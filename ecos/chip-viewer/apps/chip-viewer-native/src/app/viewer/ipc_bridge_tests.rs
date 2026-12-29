use super::*;
use crate::app::tests::{temp_snapshot_dir, write_empty_geometry_file, write_empty_snapshot};
use crate::ipc::client::Outbound;
use serde_json::json;

fn open(manifest: PathBuf) -> ChipViewerApp {
    ChipViewerApp::open(
        manifest,
        crate::EditDomain::None,
        false,
        None,
        None,
        false,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
        None,
    )
}

fn wait_for(mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < deadline, "viewer operation timed out");
        thread::sleep(Duration::from_millis(5));
    }
}

fn receive_until(
    events: &Outbound,
    mut done: impl FnMut(&ViewerEvent) -> bool,
) -> Vec<ViewerEvent> {
    let mut received = Vec::new();
    loop {
        let event = events.recv_timeout(Duration::from_secs(2)).unwrap();
        let finished = done(&event);
        received.push(event);
        if finished {
            return received;
        }
    }
}

#[test]
fn dispatches_theme_focus_banner_comparison_and_reload() {
    let ctx = egui::Context::default();
    let (directory, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    let manifest = directory.join("geometry.manifest");
    let other = temp_snapshot_dir("ipc-reload");
    write_empty_snapshot(&other, false);
    let other_manifest = other.join("geometry.manifest");
    viewer.view_mode = ViewMode::ThreeD;
    let mut app = open(manifest.clone());
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    app.state = ViewerState::Loaded(viewer);
    app.publish_studio_events();
    receive_until(
        &outgoing,
        |event| matches!(event, ViewerEvent::StateChanged(state) if state.snapshot_epoch == 1),
    );
    let send = |event| {
        commands
            .send(serde_json::from_value(event).unwrap())
            .unwrap()
    };

    send(json!({"type":"set_theme","request_id":"theme","theme":"light"}));
    send(json!({"type":"notify_snapshot_updating","request_id":"banner","step":"route"}));
    send(
        json!({"type":"focus_target","request_id":"focus","kind":"timing_path","id":"3","bbox":[40,30,20,10],"raise_window":false}),
    );
    app.poll_studio_commands(&ctx);
    app.publish_studio_events();
    let events = receive_until(
        &outgoing,
        |event| matches!(event, ViewerEvent::StateChanged(state) if state.theme == UiTheme::Light),
    );
    assert!(events.contains(&ViewerEvent::ack("theme".into(), Ok(()))));
    assert!(events.contains(&ViewerEvent::ack("banner".into(), Ok(()))));
    assert!(events.contains(&ViewerEvent::ack("focus".into(), Ok(()))));
    let ViewerState::Loaded(viewer) = &mut app.state else {
        unreachable!()
    };
    assert_eq!(viewer.view_mode, ViewMode::ThreeD);
    assert!(viewer.view3d_fitted);
    assert!(viewer.pending_focus.is_none());
    assert_eq!(app.ui_theme, UiTheme::Light);
    assert_eq!(
        app.ipc.as_ref().unwrap().updating.as_deref(),
        Some("Updating layout snapshot (route)…")
    );
    viewer.selected = Some(1);
    app.publish_studio_events();
    app.publish_studio_events();
    let selected = ViewerEvent::SelectionChanged(Selection {
        shape_id: Some(1),
        layer_id: Some(1),
        layer_name: Some("L1".into()),
        bbox: Some([0, 0, 100, 100]),
        ..Selection::default()
    });
    let events = receive_until(&outgoing, |event| {
        matches!(event, ViewerEvent::SelectionChanged(_))
    });
    assert_eq!(events, [selected]);

    send(
        json!({"type":"reload_snapshot","request_id":"reload","manifest":other_manifest,"drc_statis":"studio-stats.csv"}),
    );
    wait_for(|| {
        app.poll_studio_commands(&ctx);
        poll_operations(&mut app, &ctx);
        let ViewerState::Loaded(viewer) = &app.state else {
            unreachable!()
        };
        viewer.snapshot_epoch == 2
    });
    app.publish_studio_events();
    let mut selected = false;
    let mut reloaded = false;
    let events = receive_until(&outgoing, |event| {
        selected |= *event == ViewerEvent::SelectionChanged(Selection::default());
        reloaded |= matches!(event, ViewerEvent::StateChanged(state) if !state.snapshot_updating && state.snapshot_epoch == 2);
        selected && reloaded
    });
    assert!(events.contains(&ViewerEvent::ack("reload".into(), Ok(()))));
    assert!(events.iter().any(|event| matches!(event, ViewerEvent::StateChanged(state) if !state.snapshot_updating && state.snapshot_epoch == 2)));
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event, ViewerEvent::SelectionChanged(_)))
            .count(),
        1
    );
    let ViewerState::Loaded(viewer) = &app.state else {
        unreachable!()
    };
    assert_eq!(viewer.db.snapshot().manifest().path, other_manifest);
    assert_eq!(
        viewer.analysis_paths.drc_stats.as_deref(),
        Some(Path::new("studio-stats.csv"))
    );

    app.close_studio_ipc();
    receive_until(&outgoing, |event| *event == ViewerEvent::Closing);
    drop(app);
    fs::remove_dir_all(directory).unwrap();
    fs::remove_dir_all(other).unwrap();
}

#[test]
fn clears_snapshot_updating_without_reloading() {
    let ctx = egui::Context::default();
    let (directory, viewer) = crate::app::tests::close_test_loaded_viewer("ipc-clear-banner");
    let db = Arc::clone(&viewer.db);
    let epoch = viewer.snapshot_epoch;
    let mut app = open(directory.join("geometry.manifest"));
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    app.state = ViewerState::Loaded(viewer);

    commands
        .send(
            serde_json::from_value(json!({"type":"notify_snapshot_updating","step":"route"}))
                .unwrap(),
        )
        .unwrap();
    app.poll_studio_commands(&ctx);
    assert!(app.snapshot_updating_message().is_some());
    receive_until(
        &outgoing,
        |event| matches!(event, ViewerEvent::StateChanged(state) if state.snapshot_updating && state.snapshot_epoch == epoch),
    );

    commands
        .send(
            serde_json::from_value(json!({"type":"clear_snapshot_updating","request_id":"clear"}))
                .unwrap(),
        )
        .unwrap();
    app.poll_studio_commands(&ctx);
    let events = receive_until(
        &outgoing,
        |event| matches!(event, ViewerEvent::StateChanged(state) if !state.snapshot_updating && state.snapshot_epoch == epoch),
    );
    assert!(events.contains(&ViewerEvent::ack("clear".into(), Ok(()))));
    assert_eq!(app.snapshot_updating_message(), None);
    let viewer = loaded_viewer(&mut app);
    assert_eq!(viewer.snapshot_epoch, epoch);
    assert!(viewer.pending_reload.is_none());
    assert!(Arc::ptr_eq(&viewer.db, &db));

    drop(app);
    drop(db);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn standalone_never_allocates_a_bridge() {
    let root = temp_snapshot_dir("no-ipc");
    write_empty_snapshot(&root, false);
    let ctx = egui::Context::default();
    let mut app =
        open(root.join("geometry.manifest")).with_studio_ipc(None, Some("unused".into()), &ctx);
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    assert!(app.ipc.is_none());
    drop(app);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn focuses_loaded_violations_and_normalizes_fallback_bounds() {
    let (directory, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    let drc = directory.join("drc.json");
    let antenna = directory.join("antenna.json");
    let bounds = json!({"llx":10,"lly":20,"urx":30,"ury":40});
    fs::write(
        &drc,
        json!({"drc":{"distribution":{"spacing":{"layers":{"l1":{"list":[bounds,bounds]}}}}}})
            .to_string(),
    )
    .unwrap();
    fs::write(&antenna, json!({"violations":[{"type":"ratio","layer":"l1","llx":40,"lly":30,"urx":60,"ury":50,"net":"clk"}]}).to_string()).unwrap();
    viewer.drc_overlay = DrcOverlay::load(Some(drc), None);
    viewer.antenna_overlay = AntennaOverlay::load(Some(antenna), None);
    viewer.layers[0].visible = false;
    let target = |json| serde_json::from_value(json).unwrap();
    assert_eq!(
        viewer.focus_studio_target(target(json!({"kind":"drc","id":"0"}))),
        Ok(())
    );
    assert_eq!(viewer.analysis_tab, AnalysisTab::Drc);
    assert_eq!(viewer.selected_drc, Some(0));
    for expected in [1, 0] {
        viewer
            .focus_studio_target(target(json!({"kind":"drc","name":"spacing","layer":"L1"})))
            .unwrap();
        assert_eq!(viewer.selected_drc, Some(expected));
    }
    assert!(viewer.layers[0].visible);
    viewer.layers[0].visible = false;
    assert_eq!(
        viewer.focus_studio_target(target(json!({"kind":"antenna","name":"clk"}))),
        Ok(())
    );
    assert_eq!(viewer.analysis_tab, AnalysisTab::Antenna);
    assert_eq!(viewer.selected_antenna, Some(0));
    assert!(viewer.layers[0].visible);
    assert_eq!(
        viewer.pending_focus.map(|focus| bbox_array(focus.bbox)),
        Some([40, 30, 60, 50])
    );
    assert_eq!(
        viewer.focus_studio_target(target(
            json!({"kind":"instance","name":"absent","bbox":[3,4,1,2]})
        )),
        Ok(())
    );
    assert_eq!(
        viewer.pending_focus.map(|focus| bbox_array(focus.bbox)),
        Some([1, 2, 3, 4])
    );
    assert!(viewer
        .focus_studio_target(target(json!({"kind":"net","name":"absent"})))
        .is_err());

    let ctx = egui::Context::default();
    let output = ctx.run(Default::default(), raise_window);
    let commands = &output.viewport_output[&egui::ViewportId::ROOT].commands;
    assert!(commands
        .iter()
        .any(|command| matches!(command, egui::ViewportCommand::Minimized(false))));
    assert!(commands
        .iter()
        .any(|command| matches!(command, egui::ViewportCommand::Focus)));
    drop(viewer);
    fs::remove_dir_all(directory).unwrap();
}

fn poll_operations(app: &mut ChipViewerApp, _ctx: &egui::Context) -> bool {
    let ViewerState::Loaded(viewer) = &mut app.state else {
        unreachable!()
    };
    let reload = viewer.poll_reload().refresh;
    let completed = reload.is_some();
    app.complete_studio_operations(reload);
    completed
}

fn loaded_viewer(app: &mut ChipViewerApp) -> &mut LoadedViewer {
    let ViewerState::Loaded(viewer) = &mut app.state else {
        unreachable!()
    };
    viewer
}

fn reload_snapshot(
    app: &mut ChipViewerApp,
    ctx: &egui::Context,
    commands: &mpsc::SyncSender<Command>,
    outgoing: &Outbound,
    paths: SnapshotPaths,
) {
    commands
        .send(Command {
            request_id: Some("reload".into()),
            action: StudioCommand::ReloadSnapshot(paths),
        })
        .unwrap();
    app.poll_studio_commands(ctx);
    assert!(loaded_viewer(app).pending_reload.is_some());
    wait_for(|| poll_operations(app, ctx));
    let events = receive_until(outgoing, |event| {
        matches!(event, ViewerEvent::CommandAck { .. })
    });
    assert_eq!(
        events.last(),
        Some(&ViewerEvent::ack("reload".into(), Ok(())))
    );
}

#[test]
fn edit_reload_rejects_replacement_and_accepts_the_active_manifest() {
    let ctx = egui::Context::default();
    let (directory, viewer) = crate::app::tests::close_test_loaded_viewer("ipc-edit-reload");
    let manifest = directory.join("geometry.manifest");
    let other = temp_snapshot_dir("ipc-edit-replacement");
    write_empty_snapshot(&other, false);
    let mut app = open(manifest.clone());
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::Edit)));
    let original = Arc::clone(&viewer.db);
    app.state = ViewerState::Loaded(viewer);

    let send = |id, manifest: Option<PathBuf>| {
        commands
            .send(Command {
                request_id: Some(id),
                action: StudioCommand::ReloadSnapshot(SnapshotPaths {
                    manifest,
                    ..Default::default()
                }),
            })
            .unwrap();
    };
    let wait_for_ack =
        |id: &str| {
            receive_until(&outgoing, |event| {
            matches!(event, ViewerEvent::CommandAck { request_id, .. } if request_id == id)
        }).pop().unwrap()
        };
    send("different".into(), Some(other.join("geometry.manifest")));
    app.poll_studio_commands(&ctx);
    assert_eq!(
        wait_for_ack("different"),
        ViewerEvent::ack(
            "different".into(),
            Err("Cannot replace manifest path during an active edit session".into()),
        )
    );
    let ViewerState::Loaded(viewer) = &app.state else {
        unreachable!()
    };
    assert!(viewer.pending_reload.is_none());
    assert!(Arc::ptr_eq(&original, &viewer.db));

    let published = other.join("geometry.manifest");
    let result_path = directory.join("edit-result.json");
    let result = GeometryEditResult {
        command_id: 1,
        shape_id: 7,
        new_version: 1,
        source_version: None,
        staging_revision: None,
        status: GeometryEditStatus::Accepted,
        committed_bbox: Rect32::default(),
        message: None,
        geometry_manifest_path: Some(published.to_str().unwrap().into()),
    };
    fs::write(&result_path, serde_json::to_vec(&result).unwrap()).unwrap();
    let viewer = loaded_viewer(&mut app);
    viewer.pending_edit = Some(PendingEdit {
        result_path: Some(result_path),
        staged_macro: None,
    });
    viewer.poll_edit_result();
    assert!(viewer.pending_reload.is_some());
    wait_for(|| {
        viewer.poll_reload();
        viewer.pending_edit.is_none()
    });
    assert_eq!(viewer.db.snapshot().manifest().path, published);

    for path in [
        published.clone(),
        other
            .join("..")
            .join(other.file_name().unwrap())
            .join("geometry.manifest"),
    ] {
        reload_snapshot(
            &mut app,
            &ctx,
            &commands,
            &outgoing,
            SnapshotPaths {
                manifest: Some(path),
                ..Default::default()
            },
        );
        assert_eq!(
            loaded_viewer(&mut app).db.snapshot().manifest().path,
            published
        );
    }

    let active = Arc::clone(&loaded_viewer(&mut app).db);
    send("previous".into(), Some(manifest));
    app.poll_studio_commands(&ctx);
    assert_eq!(
        wait_for_ack("previous"),
        ViewerEvent::ack(
            "previous".into(),
            Err("Cannot replace manifest path during an active edit session".into()),
        )
    );
    let viewer = loaded_viewer(&mut app);
    assert!(viewer.pending_reload.is_none());
    assert!(Arc::ptr_eq(&active, &viewer.db));

    reload_snapshot(
        &mut app,
        &ctx,
        &commands,
        &outgoing,
        SnapshotPaths::default(),
    );
    assert_eq!(
        loaded_viewer(&mut app).db.snapshot().manifest().path,
        published
    );
    drop((app, original, active));
    fs::remove_dir_all(directory).unwrap();
    fs::remove_dir_all(other).unwrap();
}

#[test]
fn partial_reload_keeps_manifest_drc_data_and_failed_reload_keeps_overrides() {
    let ctx = egui::Context::default();
    let root = temp_snapshot_dir("ipc-sidecar-precedence");
    write_empty_snapshot(&root, false);
    let manifest = root.join("geometry.manifest");
    let original = fs::read_to_string(&manifest).unwrap();
    fs::write(
        &manifest,
        format!(
            "{original}drc=manifest-drc.json
"
        ),
    )
    .unwrap();
    let drc = root.join("manifest-drc.json");
    fs::write(&drc, r#"{"drc":{"number":0,"distribution":{}}}"#).unwrap();
    let stats = root.join("new-stats.csv");
    fs::write(&stats, "").unwrap();

    let mut app = open(manifest);
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    let ViewerState::Loaded(viewer) = &mut app.state else {
        unreachable!()
    };
    let stale_drc = root.join("stale-drc.json");
    viewer.analysis_paths.drc_data = Some(stale_drc.clone());
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    let send = |command| {
        commands
            .send(serde_json::from_value(command).unwrap())
            .unwrap();
    };
    send(json!({"type":"reload_snapshot","request_id":"partial","drc_statis":stats}));
    app.poll_studio_commands(&ctx);
    wait_for(|| poll_operations(&mut app, &ctx));
    assert_eq!(
        receive_until(&outgoing, |event| matches!(
            event,
            ViewerEvent::CommandAck { .. }
        ))
        .pop(),
        Some(ViewerEvent::ack("partial".into(), Ok(()))),
    );
    let ViewerState::Loaded(viewer) = &mut app.state else {
        unreachable!()
    };
    wait_for(|| {
        viewer.poll_analysis(&ctx);
        viewer.analysis_loader.is_none()
    });
    let overlay = viewer.drc_overlay.as_ref().unwrap();
    assert_eq!(
        (
            &overlay.data_path,
            &overlay.statis_path,
            &overlay.load_error
        ),
        (&Some(drc), &Some(stats.clone()), &None)
    );
    let original_db = Arc::clone(&viewer.db);

    send(
        json!({"type":"reload_snapshot","request_id":"failed","manifest":root.join("missing.manifest"),"drc_data":root.join("replacement.json")}),
    );
    app.poll_studio_commands(&ctx);
    wait_for(|| poll_operations(&mut app, &ctx));
    assert!(matches!(
        receive_until(&outgoing, |event| matches!(event, ViewerEvent::CommandAck { .. })).pop(),
        Some(ViewerEvent::CommandAck { request_id, ok: false, error: Some(_) }) if request_id == "failed"
    ));
    let ViewerState::Loaded(viewer) = &app.state else {
        unreachable!()
    };
    assert!(Arc::ptr_eq(&original_db, &viewer.db));
    assert_eq!(
        (
            &viewer.analysis_paths.drc_data,
            &viewer.analysis_paths.drc_stats
        ),
        (&Some(stale_drc), &Some(stats))
    );
    drop((app, original_db));
    fs::remove_dir_all(root).unwrap();
}

fn write_timing_paths(directory: &Path) {
    fs::write(
        directory.join("timing_paths.json"),
        json!({
            "schema_version": 1,
            "corner": "typical",
            "paths": [{
                "path_id": "clock-path",
                "analysis_type": "setup",
                "path_group": "clk",
                "start_point": "in",
                "end_point": "out",
                "launch_clock": "clk",
                "capture_clock": "clk",
                "check_type": "setup",
                "slack_ns": 0.0,
                "stages": []
            }]
        })
        .to_string(),
    )
    .unwrap();
}

#[test]
fn focuses_a_timing_path_by_string_id_without_a_name_or_bbox() {
    let (directory, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    write_timing_paths(&directory);
    viewer.timing = Some(timing::TimingPanelState::load(&directory, &viewer.db));
    assert!(viewer.timing.as_ref().unwrap().has_paths());
    assert_eq!(
        viewer.focus_studio_target(
            serde_json::from_value(json!({"kind":"timing_path","id":"clock-path"})).unwrap()
        ),
        Ok(()),
    );
    assert_eq!(viewer.analysis_tab, AnalysisTab::Timing);
    assert!(viewer.analysis_tab_user_selected);
    drop(viewer);
    fs::remove_dir_all(directory).unwrap();
}

fn poll_snapshot_analysis(viewer: &mut LoadedViewer, ctx: &egui::Context) {
    wait_for(|| {
        viewer.poll_analysis(ctx);
        viewer.poll_timing(ctx);
        viewer.analysis_loader.is_none() && viewer.timing_loading.is_none()
    });
}

#[test]
fn switching_manifests_clears_pending_camera_focus() {
    let source = temp_snapshot_dir("ipc-focus-source");
    let replacement = temp_snapshot_dir("ipc-focus-replacement");
    write_empty_snapshot(&source, false);
    write_empty_snapshot(&replacement, false);
    let replacement_manifest = replacement.join("geometry.manifest");
    let ctx = egui::Context::default();
    let mut app = open(source.join("geometry.manifest"));
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));

    let viewer = loaded_viewer(&mut app);
    viewer
        .focus_studio_target(
            serde_json::from_value(json!({"kind":"timing_path","id":"old","bbox":[10,20,30,40]}))
                .unwrap(),
        )
        .unwrap();
    assert!(viewer.pending_focus.is_some());
    let pan = egui::vec2(12.0, 20.0);
    (viewer.zoom, viewer.pan) = (2.0, pan);
    viewer.focus_animation = Some(FocusAnimation::new(0.0, 2.0, pan, 4.0, egui::Vec2::ZERO));
    viewer.queue_fit_view();

    reload_snapshot(
        &mut app,
        &ctx,
        &commands,
        &outgoing,
        SnapshotPaths {
            manifest: Some(replacement_manifest.clone()),
            ..Default::default()
        },
    );
    let viewer = loaded_viewer(&mut app);
    assert_eq!(viewer.db.snapshot().manifest().path, replacement_manifest);
    assert_eq!(viewer.pending_focus, None);
    assert_eq!(viewer.focus_animation, None);

    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let _ = ctx.run(Default::default(), |ctx| {
        egui::CentralPanel::default().show(ctx, |ui| {
            let canvas = ui.max_rect();
            viewer.navigation_frame(ui, world, canvas);
            viewer.focus_pending_shape(ctx, world, canvas);
        });
    });
    assert_eq!(viewer.focus_animation, None);
    assert_eq!((viewer.zoom, viewer.pan), (2.0, pan));
    drop(app);
    fs::remove_dir_all(source).unwrap();
    fs::remove_dir_all(replacement).unwrap();
}

#[test]
fn reloading_the_same_manifest_remaps_report_selections_by_identity() {
    let directory = temp_snapshot_dir("ipc-report-selection");
    write_empty_snapshot(&directory, false);
    let manifest = directory.join("geometry.manifest");
    let drc = directory.join("drc.json");
    let antenna = directory.join("antenna.json");
    let lvs = directory.join("lvs.json");
    let write_reports = |lvs: &Path, nets: &[&str]| {
        let drc_rows: Vec<_> = nets
            .iter()
            .map(|net| json!({"llx":10,"lly":20,"urx":30,"ury":40,"net":[net]}))
            .collect();
        let antenna_rows: Vec<_> = nets
            .iter()
            .map(|net| json!({"type":"ratio","layer":"l1","llx":40,"lly":30,"urx":60,"ury":50,"net":[net]}))
            .collect();
        let lvs_rows: Vec<_> = nets
            .iter()
            .map(|net| json!({"type":"Open","net":net,"shapes":[{"rect":[10,20,30,40]}]}))
            .collect();
        fs::write(
            &drc,
            json!({"drc":{"distribution":{"spacing":{"layers":{"l1":{"list":drc_rows}}}}}})
                .to_string(),
        )
        .unwrap();
        fs::write(&antenna, json!({"violations":antenna_rows}).to_string()).unwrap();
        fs::write(lvs, json!({"violations":lvs_rows}).to_string()).unwrap();
    };
    write_reports(&lvs, &["clk"]);

    let ctx = egui::Context::default();
    let mut app = open(manifest);
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    let reload = |app: &mut ChipViewerApp, paths| {
        reload_snapshot(app, &ctx, &commands, &outgoing, paths);
    };
    reload(
        &mut app,
        SnapshotPaths {
            drc_data: Some(drc.clone()),
            antenna_data: Some(antenna.clone()),
            lvs_data: Some(lvs.clone()),
            ..Default::default()
        },
    );
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    let selected = (Some(0), Some(0), Some(0));
    let selections = |viewer: &LoadedViewer| {
        (
            viewer.selected_drc,
            viewer.selected_antenna,
            viewer.selected_lvs_group,
        )
    };
    (
        viewer.selected_drc,
        viewer.selected_antenna,
        viewer.selected_lvs_group,
    ) = selected;

    reload(&mut app, SnapshotPaths::default());
    let viewer = loaded_viewer(&mut app);
    // Drawing while the reports are still loading must leave the selections intact.
    let _ = ctx.run(Default::default(), |ctx| {
        egui::CentralPanel::default().show(ctx, |ui| {
            let canvas = ui.max_rect();
            viewer.drc_detail_overlay(ui, canvas);
            viewer.antenna_detail_overlay(ui, canvas);
        });
    });
    assert_eq!(selections(viewer), selected);
    poll_snapshot_analysis(viewer, &ctx);
    assert_eq!(selections(viewer), selected);

    let replacement = directory.join("replacement-lvs.json");
    fs::copy(&lvs, &replacement).unwrap();
    reload(&mut app, SnapshotPaths::default());
    reload(
        &mut app,
        SnapshotPaths {
            drc_data: Some(drc.clone()),
            antenna_data: Some(antenna.clone()),
            lvs_data: Some(replacement.clone()),
            ..Default::default()
        },
    );
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    assert_eq!(selections(viewer), (Some(0), Some(0), None));

    viewer.selected_lvs_group = Some(0);
    write_reports(&replacement, &["reset"]);
    reload(&mut app, SnapshotPaths::default());
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    assert_eq!(selections(viewer), (None, None, None));
    assert_eq!(viewer.drc_overlay.as_ref().unwrap().violations.len(), 1);
    assert_eq!(viewer.antenna_overlay.as_ref().unwrap().violations.len(), 1);
    assert!(viewer
        .lvs_analysis
        .as_ref()
        .unwrap()
        .selected_shape_rects(Some(0))
        .is_some());

    (
        viewer.selected_drc,
        viewer.selected_antenna,
        viewer.selected_lvs_group,
    ) = selected;
    write_reports(&replacement, &["clk", "reset"]);
    reload(&mut app, SnapshotPaths::default());
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    assert_eq!(selections(viewer), (Some(1), Some(1), Some(1)));

    drop(app);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn overlapping_refresh_preserves_selection_when_explicit_drc_matches_discovered_path() {
    let directory = temp_snapshot_dir("ipc-overlapping-report-reload");
    write_empty_snapshot(&directory, false);
    let manifest = directory.join("geometry.manifest");
    let original = fs::read_to_string(&manifest).unwrap();
    fs::write(&manifest, format!("{original}\ndrc=drc.json\n")).unwrap();
    let drc = directory.join("drc.json");
    let write_drc = |rows| {
        fs::write(
            &drc,
            json!({"drc":{"distribution":{"spacing":{"layers":{"l1":{"list":rows}}}}}}).to_string(),
        )
        .unwrap();
    };
    let selected = json!({"llx":10,"lly":20,"urx":30,"ury":40});
    write_drc(json!([selected]));

    let ctx = egui::Context::default();
    let mut app = open(manifest);
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    assert_eq!(viewer.drc_overlay.as_ref().unwrap().violations.len(), 1);
    viewer.selected_drc = Some(0);

    write_drc(json!([{"llx":50,"lly":60,"urx":70,"ury":80}, selected]));
    reload_snapshot(
        &mut app,
        &ctx,
        &commands,
        &outgoing,
        SnapshotPaths::default(),
    );
    let viewer = loaded_viewer(&mut app);
    assert!(viewer.analysis_loader.is_some() && viewer.drc_overlay.is_none());
    reload_snapshot(
        &mut app,
        &ctx,
        &commands,
        &outgoing,
        SnapshotPaths {
            drc_data: Some(drc),
            ..Default::default()
        },
    );
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    assert_eq!(viewer.selected_drc, Some(1));

    drop(app);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn switching_manifests_clears_selection_when_lvs_group_index_is_reused() {
    let source = temp_snapshot_dir("ipc-lvs-source");
    let replacement = temp_snapshot_dir("ipc-lvs-replacement");
    write_empty_snapshot(&source, false);
    write_empty_snapshot(&replacement, false);
    let lvs_path = source.join("lvs.json");

    let ctx = egui::Context::default();
    let mut app = open(source.join("geometry.manifest"));
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    for (directory, net, expected_rect) in [
        (&source, "source_net", [10, 20, 30, 40]),
        (&replacement, "replacement_net", [60, 70, 80, 90]),
    ] {
        let manifest = directory.join("geometry.manifest");
        fs::write(
            &lvs_path,
            json!({"violations": [{"type":"Open","net":net,"shapes":[{"rect":expected_rect}]}]})
                .to_string(),
        )
        .unwrap();
        reload_snapshot(
            &mut app,
            &ctx,
            &commands,
            &outgoing,
            SnapshotPaths {
                manifest: Some(manifest.clone()),
                lvs_data: (directory == &source).then(|| lvs_path.clone()),
                ..Default::default()
            },
        );
        let viewer = loaded_viewer(&mut app);
        poll_snapshot_analysis(viewer, &ctx);
        assert_eq!(viewer.db.snapshot().manifest().path, manifest);
        let lvs = viewer.lvs_analysis.as_ref().unwrap();
        assert_eq!(
            lvs.selected_shape_rects(Some(0))
                .unwrap()
                .iter()
                .copied()
                .map(bbox_array)
                .collect::<Vec<_>>(),
            [expected_rect]
        );
        assert_eq!(viewer.selected_lvs_group, None);
        if directory == &source {
            viewer.selected_lvs_group = Some(0);
        }
    }
    drop(app);
    fs::remove_dir_all(source).unwrap();
    fs::remove_dir_all(replacement).unwrap();
}

#[test]
fn switching_manifests_rediscover_snapshot_sidecars() {
    let directory = temp_snapshot_dir("ipc-sidecars-source");
    let other = temp_snapshot_dir("ipc-sidecars-replacement");
    write_empty_snapshot(&directory, false);
    write_empty_snapshot(&other, false);
    let manifest = directory.join("geometry.manifest");
    let other_manifest = other.join("geometry.manifest");
    write_timing_paths(&directory);
    fs::write(
        directory.join("drc.json"),
        r#"{"drc":{"number":0,"distribution":{}}}"#,
    )
    .unwrap();
    let mut text = fs::read_to_string(&manifest).unwrap();
    text.push_str("drc=drc.json\ndbu_per_micron=1000\n");
    for kind in ["lvs", "antenna"] {
        analysis_loader::write_native_sidecar(&directory, kind);
        text.push_str(&format!("display.{kind}={kind}.gdisplay\n"));
    }
    fs::write(&manifest, text).unwrap();
    let map = directory.join("power/power_map");
    fs::create_dir_all(&map).unwrap();
    fs::write(
        map.join("layout.csv"),
        "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,10,20,50,30\n",
    )
    .unwrap();
    fs::write(map.join("total_power_w.csv"), "0.1\n").unwrap();
    fs::write(map.join("internal_power_w.csv"), "0.05\n").unwrap();

    let ctx = egui::Context::default();
    let mut app = open(manifest);
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    assert!(viewer
        .timing
        .as_ref()
        .is_some_and(|timing| timing.has_paths()));
    assert!(viewer.drc_overlay.is_some());
    assert!(viewer.antenna_overlay.is_some());
    assert!(viewer.lvs_analysis.is_some());
    let category = &viewer.map_catalog.as_ref().unwrap().categories[0];
    let internal_power = category.items[0].clone();
    let layout = category.layout_path.clone();
    viewer.activate_map_item(&internal_power, layout.as_deref());
    assert!(viewer.previous_map_item.is_some());
    wait_for(|| {
        viewer.poll_map(&ctx);
        viewer.map_loading.is_none()
    });
    assert!(viewer.active_heatmap.is_some());

    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    reload_snapshot(
        &mut app,
        &ctx,
        &commands,
        &outgoing,
        SnapshotPaths {
            manifest: Some(other_manifest.clone()),
            ..Default::default()
        },
    );
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    assert_eq!(viewer.db.snapshot().manifest().path, other_manifest);
    assert!(viewer.timing.is_none());
    assert!(viewer.drc_overlay.is_none());
    assert!(viewer.antenna_overlay.is_none());
    assert!(viewer.lvs_analysis.is_none());
    assert!(viewer.map_catalog.is_none());
    viewer.toggle_previous_map_item();
    assert!(viewer.map_loading.is_none());
    assert!(viewer.active_heatmap.is_none());

    reload_snapshot(
        &mut app,
        &ctx,
        &commands,
        &outgoing,
        SnapshotPaths {
            sta_feature_dir: Some(directory.clone()),
            ..Default::default()
        },
    );
    reload_snapshot(
        &mut app,
        &ctx,
        &commands,
        &outgoing,
        SnapshotPaths::default(),
    );
    let viewer = loaded_viewer(&mut app);
    poll_snapshot_analysis(viewer, &ctx);
    assert!(viewer
        .timing
        .as_ref()
        .is_some_and(|timing| timing.has_paths()));
    drop(app);
    fs::remove_dir_all(directory).unwrap();
    fs::remove_dir_all(other).unwrap();
}

fn write_clock_tree_snapshot(directory: &Path) -> PathBuf {
    use chipgeom_format::{
        ClockEdgeRecord, ClockNodeRecord, ClockTimingRecord, ClockTreeMetaRecord, GeometryFileKind,
        CLOCK_TREE_SCHEMA_VERSION,
    };

    write_empty_snapshot(directory, false);
    let manifest = directory.join("geometry.manifest");
    let mut text = fs::read_to_string(&manifest).unwrap();
    text.push_str(&format!(
        "clock_tree_schema_version={CLOCK_TREE_SCHEMA_VERSION}\n"
    ));
    let meta = ClockTreeMetaRecord {
        schema_version: CLOCK_TREE_SCHEMA_VERSION,
        ..Default::default()
    };
    for (name, kind, size, bytes) in [
        (
            "meta",
            GeometryFileKind::ClockTreeMeta,
            size_of::<ClockTreeMetaRecord>(),
            bytemuck::bytes_of(&meta),
        ),
        (
            "nodes",
            GeometryFileKind::ClockTreeNodes,
            size_of::<ClockNodeRecord>(),
            &[][..],
        ),
        (
            "edges",
            GeometryFileKind::ClockTreeEdges,
            size_of::<ClockEdgeRecord>(),
            &[][..],
        ),
        (
            "timing",
            GeometryFileKind::ClockTreeTiming,
            size_of::<ClockTimingRecord>(),
            &[][..],
        ),
        ("strings", GeometryFileKind::ClockTreeStrings, 1, &[][..]),
    ] {
        let file = format!("geometry.clock_tree.{name}.bin");
        write_empty_geometry_file(&directory.join(&file), kind, size as u32, bytes);
        text.push_str(&format!("clock_tree_{name}={file}\n"));
    }
    fs::write(&manifest, text).unwrap();
    manifest
}

#[test]
fn snapshot_reload_rebinds_and_removes_the_clock_tree_panel() {
    let directory = temp_snapshot_dir("ipc-tree-source");
    let other = temp_snapshot_dir("ipc-tree-replacement");
    let without = temp_snapshot_dir("ipc-no-tree");
    let original = write_clock_tree_snapshot(&directory);
    let replacement = write_clock_tree_snapshot(&other);
    write_empty_snapshot(&without, false);
    let empty = without.join("geometry.manifest");
    let ctx = egui::Context::default();
    let mut app = open(original.clone());
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    let viewer = loaded_viewer(&mut app);
    assert!(viewer.db.clock_tree().unwrap().is_some());
    viewer.clock_tree.as_mut().unwrap().open_graph();
    viewer.analysis_tab = AnalysisTab::ClockTree;
    viewer.analysis_tab_user_selected = true;

    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    for (manifest, graph_open) in [
        (replacement, Some(true)),
        (empty, None),
        (original, Some(false)),
    ] {
        let old_db = Arc::clone(&loaded_viewer(&mut app).db);
        reload_snapshot(
            &mut app,
            &ctx,
            &commands,
            &outgoing,
            SnapshotPaths {
                manifest: Some(manifest.clone()),
                ..Default::default()
            },
        );
        let viewer = loaded_viewer(&mut app);
        assert_eq!(viewer.db.snapshot().manifest().path, manifest);
        assert_eq!(
            viewer.clock_tree.as_ref().map(|tree| tree.is_open()),
            graph_open
        );
        if let Some(tree) = &viewer.clock_tree {
            assert!(tree.uses_database(&viewer.db));
            assert!(!tree.uses_database(&old_db));
        } else {
            assert_eq!(viewer.analysis_tab, AnalysisTab::Map);
            assert!(!viewer.analysis_tab_user_selected);
        }
    }
    drop(app);
    for path in [directory, other, without] {
        fs::remove_dir_all(path).unwrap();
    }
}

fn write_shared_pin_snapshot(directory: &Path) -> PathBuf {
    use chipgeom_format::{
        GeometryFileKind, GeometryMetaRecord, GeometryNameRecord, GeometrySidMapRecord,
        GeometryViewTileRecord,
    };

    write_empty_snapshot(directory, false);
    let manifest = directory.join("geometry.manifest");
    let named_owners = [
        (OwnerType::InstanceBBox, 3, 0, 2),
        (OwnerType::InstanceBBox, 7, 2, 2),
        (OwnerType::InstancePinPortShape, 3, 4, 1),
        (OwnerType::InstancePinPortShape, 7, 4, 1),
        (OwnerType::InstancePinPortShape, 9, 4, 1),
    ];
    let names = b"U1U2A";
    let mut owners = Vec::new();
    let mut name_index = Vec::new();
    let mut shapes = Vec::new();
    let mut sidmap = Vec::new();
    for (index, (kind, path0, name_offset, name_size)) in named_owners.into_iter().enumerate() {
        let id = (index + 1) as u64;
        let owner = OwnerRef {
            owner_id: id,
            owner_type: kind as u8,
            path0,
            ..Default::default()
        };
        owners.push(owner);
        name_index.push(GeometryNameRecord {
            owner_type: owner.owner_type,
            owner_id: id,
            name_offset,
            name_size,
            ..Default::default()
        });
        let lx = (path0 * 10) as i32;
        shapes.push(ShapeRecord {
            id,
            owner_index: index as u32,
            layer_id: 1,
            kind: ShapeKind::Rect as u8,
            state: ShapeState::Alive as u8,
            bbox: Rect32 {
                lx,
                ly: 0,
                hx: lx + 5,
                hy: 5,
            },
            ..Default::default()
        });
        sidmap.push(GeometrySidMapRecord {
            shape_id: id,
            owner,
        });
    }
    let count = shapes.len() as u64;
    let text = fs::read_to_string(&manifest)
        .unwrap()
        .replace("shape_count=0", &format!("shape_count={count}"))
        .replace("owner_count=0", &format!("owner_count={count}"));
    fs::write(&manifest, text).unwrap();
    fs::write(
        directory.join("geometry.connectivity.txt"),
        "net_1\tsignal\tinstance\tU1\tA\tBUF\nnet_2\tsignal\tinstance\tU2\tA\tBUF\n",
    )
    .unwrap();

    let meta = GeometryMetaRecord {
        shape_count: count,
        owner_count: count,
        next_shape_id: count + 1,
        name_record_count: count,
        name_payload_size: names.len() as u64,
        ..Default::default()
    };
    let tile = GeometryViewTileRecord {
        layer_id: 1,
        shape_count: shapes.len() as u32,
        bbox: Rect32 {
            lx: 30,
            ly: 0,
            hx: 95,
            hy: 5,
        },
        ..Default::default()
    };
    for (name, kind, size, bytes) in [
        (
            "shapes",
            GeometryFileKind::Shapes,
            size_of::<ShapeRecord>(),
            bytemuck::cast_slice(&shapes),
        ),
        (
            "owners",
            GeometryFileKind::Owners,
            size_of::<OwnerRef>(),
            bytemuck::cast_slice(&owners),
        ),
        ("names", GeometryFileKind::Names, 1, &names[..]),
        (
            "name_index",
            GeometryFileKind::NameIndex,
            size_of::<GeometryNameRecord>(),
            bytemuck::cast_slice(&name_index),
        ),
        (
            "sidmap",
            GeometryFileKind::SidMap,
            size_of::<GeometrySidMapRecord>(),
            bytemuck::cast_slice(&sidmap),
        ),
        (
            "meta",
            GeometryFileKind::Meta,
            size_of::<GeometryMetaRecord>(),
            bytemuck::bytes_of(&meta),
        ),
        (
            "view",
            GeometryFileKind::View,
            size_of::<GeometryViewTileRecord>(),
            bytemuck::bytes_of(&tile),
        ),
    ] {
        write_empty_geometry_file(
            &directory.join(format!("geometry.{name}.bin")),
            kind,
            size as u32,
            bytes,
        );
    }
    manifest
}

#[test]
fn v2_picks_report_pin_obs_and_individual_via_parts() {
    use crate::v2_fixture::{pair, WORLD};
    pair(|_, db| {
        let mut v = picking::fixture_viewer(db);
        let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::Vec2::splat(1000.0));
        let pos = |x, y| world_to_screen_point(Point32 { x, y }, WORLD, canvas, v.zoom, v.pan);
        let pin = pos(350, 325);
        let via = pos(500, 400);
        let pick = |v: &mut LoadedViewer, pos, layers: &[LayerId]| {
            v.pick_shape_at(pos, WORLD, canvas, layers, 1.0)
        };
        assert_eq!(pick(&mut v, pin, &[1]), Some(4));
        assert_eq!(v.studio_selection().owner_type.as_deref(), Some("Obs"));
        assert_eq!(pick(&mut v, pin, &[1]), Some(4));
        assert_eq!(
            v.selected_primitive,
            Some(PrimitiveRef::InstanceDetail {
                inst_idx: 0,
                local_rect_idx: 0
            })
        );
        let detail = v.selection_info().unwrap();
        assert_eq!(detail.owner_name.as_deref(), Some("U1/A"));
        let s = v.studio_selection();
        assert_eq!(s.pin_name.as_deref(), Some("A"));
        assert_eq!(s.instance_name.as_deref(), Some("U1"));
        assert_eq!(s.net_name.as_deref(), Some("data"));
        assert_eq!((s.layer_id, s.bbox), (Some(1), Some([250, 300, 500, 450])));
        for (idx, layer, bbox) in [(2, 3, [450, 330, 550, 470]), (1, 2, [475, 375, 525, 425])] {
            assert_eq!(pick(&mut v, via, &[2, 3]), Some(3));
            assert_eq!(
                v.selected_primitive,
                Some(PrimitiveRef::ViaPart {
                    via_idx: 0,
                    local_rect_idx: idx
                })
            );
            let shape = v.selection_info().unwrap().shape;
            assert_eq!((shape.layer_id, bbox_array(shape.bbox)), (layer, bbox));
            let s = v.studio_selection();
            assert_eq!(
                (s.layer_id, s.mask, s.bbox),
                (Some(layer), Some(i32::from(layer)), Some(bbox))
            );
        }
        v.object_visibility
            .set_category_visible(DrawingCategory::InstanceMacro, false);
        assert_eq!(pick(&mut v, pin, &[1]), None);
        v.object_visibility.vias = false;
        assert_eq!(pick(&mut v, via, &[2, 3]), None);
        v.object_visibility.vias = true;
        v.layers
            .iter_mut()
            .find(|l| l.layer_id == 3)
            .unwrap()
            .visible = false;
        assert_eq!(pick(&mut v, via, &[3]), None);
        assert_eq!(pick(&mut v, via, &[2]), Some(3));
    });
}

#[test]
fn v2_ray_cycle_publishes_each_part_and_reload_clears_the_colliding_id() {
    use crate::v2_fixture::{pair, WORLD};
    pair(|v1, v2| {
        let mut app = open(v2.snapshot().manifest().path.clone());
        wait_for(|| {
            app.poll_loading();
            matches!(app.state, ViewerState::Loaded(_))
        });
        let (client, commands, outgoing) = Client::test_channels();
        app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
        let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::Vec2::splat(400.0));
        let v = loaded_viewer(&mut app);
        v.rebuild_layer_stack();
        v.camera_ctrl_3d.target.target = crate::camera3d::Vec3::new(500.0, 400.0, 150.0);
        v.camera_ctrl_3d.target.z_scale = 0.1;
        v.camera_ctrl_3d.target.distance = 1000.0;
        v.camera_ctrl_3d.set_top();
        v.camera_ctrl_3d.snap_to_target();
        for layer in [3, 2] {
            let v = loaded_viewer(&mut app);
            assert_eq!(
                v.pick_shape_at_3d(canvas.center(), canvas, WORLD, &[2, 3]),
                Some(3)
            );
            app.publish_studio_events();
            let events =
                receive_until(&outgoing, |e| matches!(e, ViewerEvent::SelectionChanged(_)));
            assert!(
                matches!(events.last(), Some(ViewerEvent::SelectionChanged(s)) if s.layer_id == Some(layer))
            );
        }
        reload_snapshot(
            &mut app,
            &egui::Context::default(),
            &commands,
            &outgoing,
            SnapshotPaths {
                manifest: Some(v1.snapshot().manifest().path.clone()),
                ..Default::default()
            },
        );
        app.publish_studio_events();
        receive_until(&outgoing, |e| {
            *e == ViewerEvent::SelectionChanged(Selection::default())
        });
    });
}

#[test]
fn pin_selection_matches_the_selected_instance_path() {
    let directory = temp_snapshot_dir("ipc-shared-pin");
    let mut app = open(write_shared_pin_snapshot(&directory));
    wait_for(|| {
        app.poll_loading();
        matches!(app.state, ViewerState::Loaded(_))
    });
    let (client, _commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::View)));
    for (shape_id, bbox, instance_name, net_name) in [
        (4, [70, 0, 75, 5], Some("U2"), Some("net_2")),
        (5, [90, 0, 95, 5], None, None),
    ] {
        loaded_viewer(&mut app).selected = Some(shape_id);
        app.publish_studio_events();
        let events = receive_until(&outgoing, |event| {
            matches!(event, ViewerEvent::SelectionChanged(_))
        });
        assert_eq!(
            events.last(),
            Some(&ViewerEvent::SelectionChanged(Selection {
                shape_id: Some(shape_id),
                layer_id: Some(1),
                mask: None,
                layer_name: None,
                bbox: Some(bbox),
                instance_name: instance_name.map(str::to_owned),
                net_name: net_name.map(str::to_owned),
                pin_name: Some("A".into()),
                owner_type: Some("InstancePinPortShape".into()),
                master_name: instance_name.map(|_| "BUF".into()),
                cell_kind: instance_name.map(|_| "Buffer / Delay".into()),
            }))
        );
    }
    drop(app);
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn negotiated_edit_reply_and_disconnect_file_replay() {
    let ctx = egui::Context::default();
    let (dir, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    viewer.edit_enabled = true;
    let mut app = open(dir.join("geometry.manifest"));
    let (client, commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::Edit)));
    app.state = ViewerState::Loaded(viewer);
    let command = |action| Command {
        request_id: None,
        action,
    };
    commands
        .send(command(StudioCommand::EnableEditIpc))
        .unwrap();
    app.poll_studio_commands(&ctx);
    let viewer = loaded_viewer(&mut app);
    let bbox = Rect32 {
        lx: 1,
        ly: 2,
        hx: 11,
        hy: 22,
    };
    let edit = GeometryEditCommand {
        command_id: 7,
        shape_id: 1,
        expected_version: 0,
        op: GeometryEditOp::MoveShape,
        requested_bbox: bbox,
    };
    let path = dir.join("command-7.json");
    viewer
        .edit_transport
        .send_geometry(Some(&path), &edit, Some("ram"), Some("R0"), None)
        .unwrap();
    viewer.pending_edit = Some(PendingEdit {
        result_path: None,
        staged_macro: None,
    });
    assert!(!path.exists());
    receive_until(
        &outgoing,
        |v| matches!(v,ViewerEvent::EditCommand{command} if command["instance_name"]=="ram"),
    );
    commands.send(command(StudioCommand::EditResult{result:json!({"command_id":7,"shape_id":1,"new_version":0,"status":"accepted","committed_bbox":bbox,"staging_revision":1})})).unwrap();
    app.poll_studio_commands(&ctx);
    let viewer = loaded_viewer(&mut app);
    viewer.poll_edit_result();
    assert!(viewer.session_dirty && viewer.pending_edit.is_none());
    viewer.edit_command_dir = Some(dir.clone());
    viewer.edit_result_dir = Some(dir.clone());
    viewer.request_session_action(SessionActionKind::Discard, false);
    let messages = receive_until(&outgoing, |v| matches!(v, ViewerEvent::EditControl { .. }));
    let ViewerEvent::EditControl { request } = messages.last().unwrap() else {
        unreachable!()
    };
    let file = dir.join(format!("control-discard-{}.json", request["command_id"]));
    assert!(!file.exists());
    drop(commands);
    app.poll_studio_commands(&ctx);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&fs::read(file).unwrap()).unwrap(),
        *request
    );
    drop(app);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn save_and_resume_flow_emits_resume_flow_event() {
    let (dir, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    viewer.edit_enabled = true;
    let manifest = dir.join("staged.json");
    fs::write(
        &manifest,
        r#"{"schema":1,"dieArea":{"lx":0,"ly":0,"hx":500,"hy":500},"macros":[{"name":"ram","widthDbu":40,"heightDbu":20}]}"#,
    )
    .unwrap();
    let mut staging = MacroStagingState::load(&manifest, &viewer.db).unwrap();
    staging.core_rect = Some(Rect32 {
        lx: 0,
        ly: 0,
        hx: 500,
        hy: 500,
    });
    // Place macro inside core so macro_save_blocker passes.
    staging.staged[0].rect = Rect32 {
        lx: 10,
        ly: 10,
        hx: 50,
        hy: 30,
    };
    staging.set_status("ram", PlacementStatus::Fixed);
    viewer.macro_staging = Some(staging);
    viewer.session_dirty = false;

    let mut app = open(dir.join("geometry.manifest"));
    let (client, _commands, outgoing) = Client::test_channels();
    app.ipc = Some(Box::new(IpcBridge::new(client, ViewerMode::Edit)));
    app.state = ViewerState::Loaded(viewer);
    loaded_viewer(&mut app).request_save_and_resume_flow();
    app.publish_studio_events();
    let messages = receive_until(&outgoing, |v| matches!(v, ViewerEvent::ResumeFlow { .. }));
    assert!(matches!(
        messages.last(),
        Some(ViewerEvent::ResumeFlow { .. })
    ));
    drop(app);
    fs::remove_dir_all(dir).unwrap();
}

#[path = "analysis_dock_tests.rs"]
mod analysis_dock_tests;
