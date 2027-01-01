use super::*;

fn viewer() -> LoadedViewer {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let source = NativeCanvasSource::LefDef {
        def: root.join("tests/fixtures/wire_move.def"),
        lefs: vec![root.join("../../crates/chip-view-backend/tests/fixtures/placed_pin.lef")],
    };
    let prepared = PreparedViewer::prepare_native(source, None, true, None).unwrap();
    let mut viewer = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        EditOptions {
            edit_enabled: true,
            ..Default::default()
        },
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8UnormSrgb,
        crate::RenderMode::EguiOnly,
    );
    viewer.native_save_snapshot = Some(std::env::temp_dir().join(format!(
        "cv-wire-ui-{}-{}.eccdb", std::process::id(),
        SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos()
    )));
    viewer
}

fn select(viewer: &mut LoadedViewer, name: &str, kind: u8) -> u64 {
    let canvas = viewer.native_canvas.as_mut().unwrap();
    let source = canvas
        .session()
        .clock_net_shapes(name, 20)
        .unwrap()
        .into_iter()
        .find(|id| canvas.session().entity_detail(*id).kind == kind)
        .unwrap();
    canvas.select_entity(Some(source), None);
    source
}

fn bounds(viewer: &LoadedViewer, id: u64) -> [i32; 4] {
    let detail = viewer
        .native_canvas
        .as_ref()
        .unwrap()
        .session()
        .entity_detail(id);
    [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y]
}

#[test]
fn route_edit_preview_commit_and_native_save_reopen_use_selected_source() {
    let mut viewer = viewer();
    let id = select(&mut viewer, "signal", 1);
    let before = bounds(&viewer, id);
    let revision = viewer.native_canvas.as_ref().unwrap().session().revision();
    viewer.preview_route_move([1000, 0]).unwrap();
    assert_eq!(bounds(&viewer, id), before);
    assert!(!viewer.session_dirty);
    assert_eq!(
        viewer.native_canvas.as_ref().unwrap().session().revision(),
        revision
    );
    viewer.apply_route_move().unwrap();
    assert!(viewer.session_dirty);
    let moved = [before[0] + 1000, before[1], before[2] + 1000, before[3]];
    assert_eq!(bounds(&viewer, id), moved);
    let selected = viewer
        .native_canvas
        .as_ref()
        .unwrap()
        .selected_detail()
        .unwrap();
    assert_eq!(
        (selected.entity_id, selected.ll_x, selected.ll_y),
        (id, moved[0], moved[1])
    );
    let output = viewer.native_save_snapshot.clone().unwrap();
    viewer.request_session_action(SessionActionKind::Save, false);
    let deadline = Instant::now() + Duration::from_secs(5);
    while viewer.pending_native_save.is_some() {
        viewer.poll_native_save();
        assert!(Instant::now() < deadline);
        thread::yield_now();
    }
    assert!(!viewer.session_dirty, "{:?}", viewer.last_edit_result);
    let reopened = PreparedViewer::from_native(
        NativeCanvasSource::from_saved_path(output.clone(), None),
        None,
    )
    .unwrap();
    let detail = reopened
        .native_canvas
        .as_ref()
        .unwrap()
        .session()
        .entity_detail(id);
    assert_eq!([detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y], moved);
    fs::remove_dir_all(output).unwrap();
}

#[test]
fn route_edit_rejects_protected_and_stale_previews_and_discard_restores_source() {
    let mut viewer = viewer();
    let fixed = select(&mut viewer, "protected", 1);
    let before = bounds(&viewer, fixed);
    assert!(viewer
        .preview_route_move([1000, 0])
        .unwrap_err()
        .to_lowercase()
        .contains("fixed"));
    assert_eq!(bounds(&viewer, fixed), before);
    assert!(!viewer.session_dirty);
    let id = select(&mut viewer, "signal", 1);
    let original = bounds(&viewer, id);
    viewer.preview_route_move([1000, 0]).unwrap();
    let session = viewer.native_canvas.as_ref().unwrap().session().clone();
    session
        .apply_route_translation(session.revision(), id, 100, 0)
        .unwrap();
    let moved = bounds(&viewer, id);
    assert!(viewer.apply_route_move().is_err());
    assert_eq!(bounds(&viewer, id), moved);
    viewer.session_dirty = true;
    viewer.request_session_action(SessionActionKind::Discard, false);
    assert_eq!(bounds(&viewer, id), original);
    assert!(!viewer.session_dirty);
}

#[test]
fn route_edit_requires_a_save_path_that_persists_routing() {
    let mut viewer = viewer();
    let id = select(&mut viewer, "signal", 1);
    let before = bounds(&viewer, id);
    viewer.native_save_snapshot = None;
    assert!(viewer.preview_route_move([1000, 0]).is_err());
    assert_eq!(bounds(&viewer, id), before);
    assert!(!viewer.session_dirty);
}

#[test]
fn route_drag_requires_visible_selected_source_and_uses_release_position() {
    let mut viewer = viewer();
    let id = select(&mut viewer, "signal", 1);
    let session = viewer.native_canvas.as_ref().unwrap().session().clone();
    let layers = [session.entity_detail(id).layer as LayerId];
    let point = Point32 { x: 2000, y: 1000 };
    viewer.object_visibility.set_all_visible(false);
    assert!(viewer.begin_route_drag(point, 0, &layers).is_none());
    viewer.object_visibility.set_all_visible(true);
    assert!(viewer.begin_route_drag(point, 0, &[]).is_none());
    assert!(viewer
        .begin_route_drag(Point32 { x: 2000, y: 3000 }, 0, &layers)
        .is_none());
    let Some(CanvasDragMode::RouteMove { source, revision }) =
        viewer.begin_route_drag(point, 0, &layers)
    else {
        panic!("expected a drag on the selected segment");
    };
    assert_eq!(source, id);
    let before = bounds(&viewer, id);
    viewer.update_route_drag(id, revision, [100, 100], false);
    assert_eq!(bounds(&viewer, id), before);
    assert_eq!(session.revision(), revision);
    viewer.update_route_drag(id, revision, [200, 0], true);
    assert_eq!(
        bounds(&viewer, id),
        [before[0] + 200, before[1], before[2] + 200, before[3]]
    );
    assert_eq!(session.revision(), revision + 1);
}

#[test]
fn route_drag_cannot_overwrite_an_intervening_edit() {
    let mut viewer = viewer();
    let id = select(&mut viewer, "signal", 1);
    let session = viewer.native_canvas.as_ref().unwrap().session().clone();
    let revision = session.revision();
    viewer.update_route_drag(id, revision, [100, 100], false);
    session
        .apply_route_translation(revision, id, 50, 0)
        .unwrap();
    let moved = bounds(&viewer, id);
    viewer.update_route_drag(id, revision, [100, 100], true);
    assert_eq!(bounds(&viewer, id), moved);
    assert_eq!(session.revision(), revision + 1);
    assert!(!viewer.session_dirty);
}

#[test]
fn detached_wire_or_via_never_becomes_a_dirty_edit() {
    let mut viewer = viewer();
    for (net, kind, delta) in [
        ("signal", 1, [1056, 704]),
        ("signal", 2, [352, 1572]),
        ("VDD", 1, [-375, 1243]),
        ("VDD", 2, [493, 1923]),
    ] {
        let id = select(&mut viewer, net, kind);
        let before = bounds(&viewer, id);
        let revision = viewer.native_canvas.as_ref().unwrap().session().revision();
        viewer.update_route_drag(id, revision, delta, true);
        assert!(viewer
            .last_edit_result
            .as_deref()
            .unwrap()
            .contains("disconnect"));
        assert!(!viewer.session_dirty);
        assert_eq!(bounds(&viewer, id), before);
        assert_eq!(
            viewer.native_canvas.as_ref().unwrap().session().revision(),
            revision
        );
    }
}

#[test]
fn workspace_route_save_waits_for_ack_and_preserves_history_on_rejection() {
    let mut viewer = viewer();
    let dir = viewer.native_save_snapshot.take().unwrap();
    fs::create_dir(&dir).unwrap();
    viewer.edit_command_dir = Some(dir.clone());
    viewer.edit_result_dir = Some(dir.clone());
    viewer.route_edit = route_edit::NativeRouteEdit::for_step(Some("post_floorplan"));
    assert!(!viewer.can_sync_workspace());
    select(&mut viewer, "signal", 1);
    assert!(viewer.preview_route_move([30, 0]).is_err());
    let id = select(&mut viewer, "VDD", 1);
    let original = bounds(&viewer, id);
    viewer.preview_route_move([30, 0]).unwrap();
    viewer.apply_route_move().unwrap();
    let moved = bounds(&viewer, id);
    assert_ne!(moved, original);
    for accepted in [false, true] {
        viewer.request_session_action(SessionActionKind::Save, false);
        let deadline = Instant::now() + Duration::from_secs(5);
        while viewer.pending_native_save.is_some() {
            viewer.poll_native_save();
            assert!(Instant::now() < deadline);
            thread::yield_now();
        }
        assert!(viewer.session_dirty, "{:?}", viewer.last_edit_result);
        let pending = viewer.pending_session_action.as_ref().unwrap();
        let command_id = pending.command_id;
        let command: serde_json::Value = serde_json::from_slice(
            &fs::read(dir.join(format!("control-save-{command_id}.json"))).unwrap(),
        )
        .unwrap();
        assert_eq!(
            command,
            serde_json::json!({"command_id":command_id,"action":"save","native_routes":true})
        );
        assert!(dir.join(format!("routes-{command_id}.edb")).is_file());
        fs::write(
            &pending.result_path,
            serde_json::json!({
                "command_id":command_id, "action":"save", "accepted":accepted
            })
            .to_string(),
        )
        .unwrap();
        viewer.poll_session_action_result();
        assert_eq!(viewer.session_dirty, !accepted);
        viewer.step_native_placement_history(false);
        if !accepted {
            assert_eq!(bounds(&viewer, id), original);
            assert!(!viewer.session_dirty);
            viewer.step_native_placement_history(true);
            assert!(viewer.session_dirty);
        }
        assert_eq!(bounds(&viewer, id), moved);
    }
    fs::remove_dir_all(dir).unwrap();
}
