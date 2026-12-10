//! Exercise the actual toolbar, canvas and file bridge in the same egui session.
use super::canvas::{WirePick, WireTool};
use crate::app::viewer::*;
use crate::ipc::{client::Client, protocol::ViewerEvent};
use eframe::App;
use egui::{Event, Key, Modifiers, Pos2};
use serde_json::Value;

fn label(output: &egui::FullOutput, name: &str) -> Pos2 {
    output
        .shapes
        .iter()
        .find_map(|shape| match &shape.shape {
            egui::Shape::Text(text) if text.galley.text() == name => {
                Some(text.visual_bounding_rect().center())
            }
            _ => None,
        })
        .unwrap_or_else(|| panic!("missing visible control {name}"))
}

struct Harness {
    app: ChipViewerApp,
    ctx: egui::Context,
    frame: eframe::Frame,
}

impl Harness {
    fn tick(&mut self, events: Vec<Event>) -> egui::FullOutput {
        let input = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(
                Pos2::ZERO,
                egui::vec2(1600., 960.),
            )),
            events,
            ..Default::default()
        };
        self.ctx
            .run(input, |ctx| self.app.update(ctx, &mut self.frame))
    }

    fn click(&mut self, pos: Pos2) -> egui::FullOutput {
        let click = |pressed| Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: Modifiers::NONE,
        };
        self.tick(vec![Event::PointerMoved(pos), click(true)]);
        self.tick(vec![click(false)])
    }

    fn key(&mut self, key: Key) {
        let event = |pressed| Event::Key {
            key,
            physical_key: None,
            pressed,
            repeat: false,
            modifiers: Modifiers::NONE,
        };
        self.tick(vec![event(true), event(false)]);
    }

    fn viewer(&mut self) -> &mut LoadedViewer {
        let ViewerState::Loaded(viewer) = &mut self.app.state else {
            panic!("viewer failed to load")
        };
        viewer
    }
}

#[test]
fn wire_ui_draw_select_verify_and_readonly() {
    let (dir, viewer) = render_tests::stacked_rect_viewer();
    drop(viewer);
    let manifest = dir.join("geometry.manifest");
    fs::write(
        &manifest,
        format!(
            "{}layers=geometry.layers.txt\nnets=geometry.nets.txt\n",
            fs::read_to_string(&manifest).unwrap()
        ),
    )
    .unwrap();
    fs::write(dir.join("geometry.layers.txt"), "layer_id\torder\ttype\tdirection\twidth\tpitch_x\tpitch_y\tname\n1\t1\trouting\thorizontal\t4\t10\t10\tM1\n2\t2\trouting\tvertical\t4\t10\t10\tM2\n").unwrap();
    fs::write(
        dir.join("geometry.nets.txt"),
        "name\tkind\nVDD\tpower\nsig\tsignal\n",
    )
    .unwrap();
    let mut app = ChipViewerApp::open(
        manifest,
        crate::EditDomain::Pdn,
        true,
        Some(dir.clone()),
        Some(dir.clone()),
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
    );
    let deadline = Instant::now() + Duration::from_secs(10);
    while matches!(app.state, ViewerState::Loading(_)) {
        app.poll_loading();
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(1));
    }
    let mut h = Harness {
        app,
        ctx: Default::default(),
        frame: eframe::Frame::_new_kittest(),
    };
    h.tick(vec![]);
    let output = h.tick(vec![]);
    label(&output, "Flow running (read-only)");
    let draw = label(&output, "Draw Wire (W)");
    h.click(draw);
    assert_eq!(h.viewer().wire_tools.tool, WireTool::Select);
    assert!(!h.viewer().has_unsaved_edits());
    h.viewer().readonly_while_running = false;
    let draw = label(&h.tick(vec![]), "Draw Wire (W)");
    h.click(draw);
    assert_eq!(h.viewer().wire_tools.tool, WireTool::Draw);
    assert_eq!(h.viewer().wire_tools.net, "VDD");
    let start = egui::pos2(650., 400.);
    let end = egui::pos2(850., 400.);
    h.click(start);
    assert!(h.viewer().session_dirty);
    h.click(end);
    h.key(Key::Enter);
    let viewer = h.viewer();
    let (&id, wire) = viewer.wires.overlay_wires.first_key_value().unwrap();
    assert_eq!((wire.net.as_str(), wire.layer.as_str()), ("VDD", "M1"));
    assert_eq!(wire.points.len(), 2);
    assert_eq!(wire.points[0][1], wire.points[1][1]);
    assert!(viewer.wire_tools.points.is_empty());
    let select = label(&h.tick(vec![]), "Select (S)");
    h.click(select);
    h.click(start.lerp(end, 0.5));
    assert_eq!(h.viewer().wire_tools.selected, Some(WirePick::Wire(id)));
    let verify = label(&h.tick(vec![]), "Verify");
    h.click(verify);
    let pending = h
        .viewer()
        .pending_session_action
        .as_ref()
        .expect("Verify submits a file bridge request");
    let result_path = pending.result_path.clone().unwrap();
    let command_path = dir.join(format!("control-verify-{}.json", pending.command_id));
    let request: Value = serde_json::from_slice(&fs::read(command_path).unwrap()).unwrap();
    assert_eq!(request["edit_kind"], "wire");
    assert_eq!(request["patch"]["ops"][0]["op"], "add_wire");
    fs::write(
        result_path,
        serde_json::to_vec(&serde_json::json!({
            "command_id":request["command_id"],"action":"verify","accepted":true,
            "diagnostics":[{"code":"local_short","message":"test overlap","bbox":[0,0,5,5]}]
        }))
        .unwrap(),
    )
    .unwrap();
    h.tick(vec![]);
    assert_eq!(h.viewer().wire_diagnostics[0]["code"], "local_short");
    assert!(h.viewer().has_unsaved_edits());
    // Negotiate the IPC transport for the same pending edits. Both transports
    // must send the same patch and correlate each response with its original request.
    let (client, _commands, outbound) = Client::test_channels();
    let viewer = h.viewer();
    viewer.edit_transport.sender = Some(client.sender());
    viewer.request_session_action(SessionActionKind::Verify, false);
    let ViewerEvent::EditControl {
        request: ipc_request,
    } = outbound.recv_timeout(Duration::from_secs(2)).unwrap()
    else {
        panic!("expected edit_control")
    };
    assert_eq!(request["patch"], ipc_request["patch"]);
    assert_ne!(request["command_id"], ipc_request["command_id"]);
    let response = serde_json::json!({
        "action":"verify", "command_id":ipc_request["command_id"], "accepted":true,
        "diagnostics":[{"code":"local_spacing","bbox":[5,5,10,10]}]
    });
    viewer.edit_transport.receive(true, response).unwrap();
    assert!(!viewer.poll_session_action_result());
    assert!(viewer.has_unsaved_edits());
    assert_eq!(viewer.wire_diagnostics[0]["code"], "local_spacing");
    drop(h);
    fs::remove_dir_all(dir).unwrap();
}
