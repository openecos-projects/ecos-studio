use super::*;
use crate::ipc::{
    client::Client,
    protocol::{StudioCommand, ViewerEvent, ViewerMode},
};
use crate::wires::OverlayWire;
use serde_json::{json, Value};

fn wire_viewer() -> (PathBuf, LoadedViewer) {
    let (dir, mut viewer) = super::super::render_tests::stacked_rect_viewer();
    viewer.edit_domain = crate::EditDomain::Routing;
    viewer.edit_command_dir = Some(dir.clone());
    viewer.edit_result_dir = Some(dir.clone());
    viewer.wires.add_wire(OverlayWire {
        net: "VDD".into(),
        layer: "M2".into(),
        domain: "pdn".into(),
        points: vec![[0, 0], [20, 0]],
        width: 4,
        status: "fixed".into(),
    });
    viewer.session_dirty = true;
    (dir, viewer)
}

#[test]
fn wire_verify_preserves_edits_and_returns_diagnostics_from_studio() {
    let (dir, mut viewer) = wire_viewer();
    use std::io::{BufRead, BufReader, Write};
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let (wake, woken) = mpsc::channel();
    let client = Client::start(
        listener.local_addr().unwrap().port(),
        ViewerEvent::hello("wire-session".into(), ViewerMode::Edit, UiTheme::Dark),
        Arc::new(move || {
            let _ = wake.send(());
        }),
    )
    .unwrap();
    let (mut peer, _) = listener.accept().unwrap();
    peer.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let mut lines = BufReader::new(peer.try_clone().unwrap()).lines();
    let mut event =
        || serde_json::from_str::<ViewerEvent>(&lines.next().unwrap().unwrap()).unwrap();
    assert!(matches!(event(), ViewerEvent::Hello { .. }));
    viewer.edit_transport.sender = Some(client.sender());
    viewer.request_session_action(SessionActionKind::Verify, false);
    let ViewerEvent::EditControl { request } = event() else {
        panic!("expected a wire control")
    };
    assert_eq!(request["edit_kind"], "wire");
    assert_eq!(request["patch"]["schema_version"], 1);
    assert_eq!(request["patch"]["units"], "dbu");
    assert_eq!(request["patch"]["dbu_per_micron"], 2000);
    assert_eq!(request["patch"]["ops"][0]["op"], "add_wire");
    assert!(request["command_id"]
        .as_str()
        .unwrap()
        .starts_with("wire-verify-"));
    let diagnostics = json!([{"code":"local_short","bbox":[0,0,4,4]}]);
    let response = json!({"command_id":request["command_id"],"action":"verify","accepted":true,"diagnostics":diagnostics,"summary":{"wires_added":1},"workspace_revision":12});
    writeln!(
        peer,
        "{}",
        json!({"type":"edit_control_result", "result":response})
    )
    .unwrap();
    woken.recv_timeout(Duration::from_secs(5)).unwrap();
    let StudioCommand::EditControlResult { result } = client.try_command().unwrap().action else {
        panic!("expected a wire control result")
    };
    viewer.edit_transport.receive(true, result).unwrap();
    assert!(!viewer.poll_session_action_result());
    assert!(viewer.wires.is_dirty() && viewer.session_dirty && viewer.pending_reload.is_none());
    assert_eq!(json!(viewer.wire_diagnostics), diagnostics);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn file_wire_save_reloads_only_after_matching_acceptance() {
    let (dir, mut viewer) = wire_viewer();
    viewer.request_session_action(SessionActionKind::Save, false);
    let pending = viewer.pending_session_action.as_ref().unwrap();
    let command = dir.join(format!("control-save-{}.json", pending.command_id));
    let result = pending.result_path.as_ref().unwrap().clone();
    let request: Value = serde_json::from_slice(&fs::read(command).unwrap()).unwrap();
    assert_eq!(request["edit_kind"], "wire");
    assert!(viewer.wires.is_dirty());
    let response = json!({"action":"save","command_id":request["command_id"],"accepted":true,"geometry_manifest_path":dir.join("geometry.manifest"),"workspace_revision":13});
    write_bridge_json(&result, &response).unwrap();
    assert!(!viewer.poll_session_action_result());
    assert!(viewer.pending_reload.is_some());
    assert!(!viewer.session_dirty && !viewer.wires.is_dirty());
    let deadline = Instant::now() + Duration::from_secs(10);
    while viewer.pending_reload.is_some() {
        assert!(Instant::now() < deadline);
        viewer.poll_reload();
        std::thread::yield_now();
    }
    assert_eq!(
        viewer.session_action_progress.unwrap().phase,
        SessionActionProgressPhase::Completed
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn rejected_wire_save_preserves_patch_until_discard() {
    let (dir, mut viewer) = wire_viewer();
    let (client, _incoming, out) = Client::test_channels();
    viewer.edit_transport.sender = Some(client.sender());
    let diagnostics = json!([{"code": "target_not_found", "severity": "error"}]);
    for action in [SessionActionKind::Save, SessionActionKind::Discard] {
        viewer.request_session_action(action, false);
        let ViewerEvent::EditControl { request } =
            out.recv_timeout(Duration::from_secs(1)).unwrap()
        else {
            panic!("expected an edit control");
        };
        let accepted = action == SessionActionKind::Discard;
        let result = json!({"action":action,"command_id":request["command_id"],"accepted":accepted,"diagnostics":if accepted {json!([])} else {diagnostics.clone()}});
        viewer.edit_transport.receive(true, result).unwrap();
        assert!(!viewer.poll_session_action_result());
        assert_eq!(viewer.session_dirty, !accepted);
        assert_eq!(viewer.wires.is_dirty(), !accepted);
        assert!(viewer.pending_reload.is_none());
        if !accepted {
            assert_eq!(json!(viewer.wire_diagnostics), diagnostics);
        }
    }
    fs::remove_dir_all(dir).unwrap();
}
