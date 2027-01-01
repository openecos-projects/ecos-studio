use super::*;
use crate::ipc::client::Outbound;
use serde_json::{json, Value};

struct Session {
    app: ChipViewerApp,
    commands: mpsc::SyncSender<Command>,
    outgoing: Arc<Outbound>,
    ctx: egui::Context,
}

fn snapshot(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/analysis")
        .join(name)
}

impl Session {
    fn new(mode: ViewerMode) -> Self {
        let edit = mode == ViewerMode::Edit;
        let prepared = PreparedViewer::from_native(
            manifest_source::resolve_saved(&snapshot("spacing.edb"), None).unwrap(),
            None,
        )
        .unwrap();
        let viewer = LoadedViewer::new(
            chip_display::ColorTheme::Vivid,
            prepared,
            EditOptions {
                edit_enabled: edit,
                ..Default::default()
            },
            analysis_loader::AnalysisPaths {
                step: Some("drc".into()),
                ..Default::default()
            },
            wgpu::TextureFormat::Bgra8UnormSrgb,
            crate::RenderMode::EguiOnly,
        );
        let (client, commands, outgoing) = Client::test_channels();
        let app = ChipViewerApp {
            state: ViewerState::Loaded(Box::new(viewer)),
            theme: UiTheme::Dark,
            studio: Some(Box::new(Bridge {
                client,
                domain: Some(if edit { "macro" } else { "none" }.into()),
                step: Some("drc".into()),
                last_state: None,
                last_selection: Selection::default(),
                reload: None,
            })),
            theme_initialized: false,
            startup_focus_requested: false,
            benchmark_started_at: Instant::now(),
        };
        Self {
            app,
            commands,
            outgoing,
            ctx: egui::Context::default(),
        }
    }

    fn viewer(&mut self) -> &mut LoadedViewer {
        let ViewerState::Loaded(viewer) = &mut self.app.state else {
            unreachable!()
        };
        viewer
    }

    fn send(&mut self, mut value: Value) {
        value["request_id"] = json!("a");
        self.commands
            .send(serde_json::from_value(value).unwrap())
            .unwrap();
        self.app.poll_studio(&self.ctx);
    }

    fn ack(&mut self) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            assert!(Instant::now() < deadline, "no command reply");
            if let ViewerState::Loaded(viewer) = &mut self.app.state {
                self.app
                    .studio
                    .as_mut()
                    .unwrap()
                    .finish_reload(viewer, self.app.theme);
            }
            self.app.publish_studio();
            if let Ok(ViewerEvent::CommandAck { ok, request_id, .. }) =
                self.outgoing.recv_timeout(Duration::from_millis(2))
            {
                assert_eq!(request_id, "a");
                return ok;
            }
        }
    }
}

#[test]
fn failed_switch_preserves_authority_and_freeze_until_successful_swap() {
    let mut session = Session::new(ViewerMode::View);
    session.send(json!({"type":"notify_snapshot_updating"}));
    assert!(session.ack());
    let switch =
        |name: &str| json!({"type":"switch_step","step":"filler","manifest_path":snapshot(name)});
    session.send(switch("missing.edb"));
    assert!(session.viewer().studio_reloading);
    assert!(!session.ack());
    assert_eq!(session.viewer().source_path, snapshot("spacing.edb"));
    assert_eq!(session.viewer().snapshot_epoch, 1);
    assert!(session.viewer().studio_updating);
    session.send(switch("top.edb"));
    assert!(session.ack());
    assert_eq!(session.viewer().source_path, snapshot("top.edb"));
    assert_eq!(session.viewer().snapshot_epoch, 2);
    assert!(!session.viewer().studio_updating);
    assert_eq!(
        session.viewer().analysis_paths.step.as_deref(),
        Some("filler")
    );
    session.send(json!({"type":"reload_snapshot"}));
    assert!(session.ack());
    assert_eq!(session.viewer().snapshot_epoch, 3);
}

#[test]
fn flow_rejects_drag_save_and_dirty_layout_and_disconnect_keeps_freeze() {
    let mut session = Session::new(ViewerMode::Edit);
    let freeze = json!({"type":"notify_snapshot_updating"});
    session.viewer().session_dirty = true;
    session.send(freeze.clone());
    assert!(!session.ack());
    session.send(json!({"type":"reload_snapshot"}));
    assert!(!session.ack());
    session.viewer().session_dirty = false;
    session.viewer().pan_drag.start(CanvasDragMode::RouteMove {
        source: 0,
        revision: 0,
    });
    session.send(freeze.clone());
    assert!(!session.ack());
    session.viewer().pan_drag.reset();
    let (_tx, rx) = mpsc::channel();
    session.viewer().pending_native_save = Some(rx);
    session.send(freeze.clone());
    assert!(!session.ack());
    session.viewer().pending_native_save = None;
    session.send(json!({"type":"switch_step","step":"other","manifest_path":snapshot("top.edb")}));
    assert!(!session.ack());
    session.send(freeze);
    assert!(session.ack());
    assert!(session.viewer().layout_operation_pending());
    drop(session.commands);
    session.app.poll_studio(&session.ctx);
    assert!(session.app.studio.is_none());
    assert!(matches!(&session.app.state,ViewerState::Loaded(viewer) if viewer.studio_updating));
}

#[test]
fn view_mode_does_not_promote_itself_or_accept_legacy_edit_ipc() {
    let mut session = Session::new(ViewerMode::View);
    session.send(json!({"type":"discard_edits","expected_version":0,"expected_epoch":1}));
    assert!(!session.ack());
    assert!(!session.viewer().edit_enabled);
    assert!(serde_json::from_value::<Command>(json!({"type":"enable_edit_ipc"})).is_err());
    session.send(json!({"type":"set_theme","theme":"light"}));
    assert!(session.ack());
    assert!(!session.ctx.style().visuals.dark_mode);
    session.send(json!({"type":"set_theme","theme":"dark"}));
    assert!(session.ack());
    assert!(session.ctx.style().visuals.dark_mode);
}

#[test]
fn same_path_reload_drops_missing_companion_and_preserves_authority() {
    let root = super::super::tests::temp_snapshot_dir("studio-companion");
    let manifest = root.join("geometry.manifest");
    fs::write(&manifest, "dbu_per_micron=1000\n").unwrap();
    let mut session = Session::new(ViewerMode::View);
    let reload = json!({"type":"reload_snapshot","geometry_companion":manifest});
    session.send(reload.clone());
    assert!(session.ack());
    assert_eq!(session.viewer().source_path, manifest);
    let state = session
        .app
        .studio
        .as_ref()
        .unwrap()
        .last_state
        .as_ref()
        .unwrap();
    assert_eq!(state.manifest_path.as_ref(), Some(&snapshot("spacing.edb")));
    let epoch = state.snapshot_epoch;
    fs::remove_file(&manifest).unwrap();
    session.send(reload);
    assert!(!session.ack());
    assert_eq!(session.viewer().snapshot_epoch, epoch);
    session.send(json!({"type":"reload_snapshot"}));
    assert!(session.ack());
    assert_eq!(session.viewer().snapshot_epoch, epoch + 1);
    assert_eq!(session.viewer().source_path, snapshot("spacing.edb"));
    assert!(session.viewer().timing_feature_manifest.is_none());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn focusing_a_macro_replaces_the_old_group_in_both_native_selections() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let source = NativeCanvasSource::LefDef {
        def: root.join("drag_macros.def"),
        lefs: vec![root.join("drag_macros.lef")],
    };
    let mut session = Session::new(ViewerMode::Edit);
    let prepared = PreparedViewer::prepare_native(source, None, true, None).unwrap();
    session.viewer().replace_db(prepared);
    let target = MacroTarget::Placed("U0".into());
    session
        .viewer()
        .macro_staging
        .as_mut()
        .unwrap()
        .selection
        .replace([target.clone(), MacroTarget::Placed("U1".into())]);
    session.send(json!({"type":"focus_target","kind":"instance","name":"U0","raise_window":false}));
    assert!(session.ack());
    let selected = session.viewer().studio_selection();
    assert_eq!(selected.instance_name.as_deref(), Some("U0"));
    assert!(selected
        .shape_id
        .is_some_and(|id| id <= MAX_JAVASCRIPT_SAFE_INTEGER));
    assert_eq!(selected.bbox, Some([3000, 4000, 5000, 5000]));
    assert_eq!(
        session
            .viewer()
            .macro_staging
            .as_ref()
            .unwrap()
            .selection
            .iter()
            .collect::<Vec<_>>(),
        vec![&target]
    );
    session
        .send(json!({"type":"focus_target","kind":"bbox","bbox":[1,2,3,4],"raise_window":false}));
    assert!(session.ack());
    assert!(session
        .viewer()
        .macro_staging
        .as_ref()
        .unwrap()
        .selection
        .is_empty());
    assert_eq!(session.viewer().studio_selection(), Selection::default());
}

#[test]
fn a_late_dirty_transition_preserves_the_live_editor_and_running_freeze() {
    let mut session = Session::new(ViewerMode::Edit);
    session.send(json!({"type":"notify_snapshot_updating"}));
    assert!(session.ack());
    let original = session
        .viewer()
        .native_canvas
        .as_ref()
        .unwrap()
        .session()
        .clone();
    session.send(json!({"type":"reload_snapshot"}));
    assert!(session.viewer().studio_reloading);
    session.viewer().session_dirty = true;
    assert!(!session.ack());
    let viewer = session.viewer();
    assert!(!viewer.studio_reloading);
    assert!(viewer.studio_updating && viewer.session_dirty);
    assert_eq!(viewer.snapshot_epoch, 1);
    assert!(Arc::ptr_eq(
        &original,
        viewer.native_canvas.as_ref().unwrap().session()
    ));
    viewer.session_dirty = false;
    session.send(json!({"type":"reload_snapshot"}));
    assert!(session.ack());
    assert_eq!(session.viewer().snapshot_epoch, 2);
    assert!(!session.viewer().studio_updating);
}
