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

fn wire_harness(domain: crate::EditDomain, readonly: bool) -> (PathBuf, Harness) {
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
    fs::write(dir.join("geometry.nets.txt"), "name\tkind\nsig\tsignal\n").unwrap();
    use crate::app::tests::write_empty_geometry_file;
    use chipgeom_format::{GeometryFileKind, GeometryMetaRecord, GeometryNameRecord};
    let records = [0, 3].map(|offset| GeometryNameRecord {
        owner_type: OwnerType::SpecialWireSegment as u8,
        owner_id: offset + 1,
        name_offset: offset,
        name_size: 3,
        ..Default::default()
    });
    let meta = GeometryMetaRecord {
        shape_count: 2,
        next_shape_id: 3,
        name_record_count: 2,
        name_payload_size: 6,
        ..Default::default()
    };
    for (file, kind, size, bytes) in [
        (
            "meta",
            GeometryFileKind::Meta,
            size_of::<GeometryMetaRecord>(),
            bytemuck::bytes_of(&meta),
        ),
        ("names", GeometryFileKind::Names, 1, b"VSSVDD".as_slice()),
        (
            "name_index",
            GeometryFileKind::NameIndex,
            size_of::<GeometryNameRecord>(),
            bytemuck::cast_slice(&records),
        ),
    ] {
        write_empty_geometry_file(
            &dir.join(format!("geometry.{file}.bin")),
            kind,
            size as u32,
            bytes,
        );
    }
    let mut app = ChipViewerApp::open(
        manifest,
        domain,
        readonly,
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
        None,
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
    (dir, h)
}

#[test]
fn wire_ui_draw_select_verify_and_readonly() {
    let (dir, mut h) = wire_harness(crate::EditDomain::Pdn, true);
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
    let pan = h.viewer().pan;
    let hover = h.tick(vec![Event::PointerMoved(start)]);
    assert!(hover.shapes.iter().any(|shape| matches!(&shape.shape,
        egui::Shape::Circle(c) if c.radius == 3. && c.stroke.color == ecos_accent()
        && c.center.distance(start) < 8.
    )));
    let output = h.click(start);
    assert_eq!(
        output.platform_output.cursor_icon,
        egui::CursorIcon::Crosshair
    );
    assert_eq!(h.viewer().wire_tools.points.len(), 1);
    assert!(output.shapes.iter().any(|shape| matches!(&shape.shape,
        egui::Shape::Circle(c) if c.radius == 4. && c.fill == ecos_accent()
        && c.stroke == egui::Stroke::new(1.5, egui::Color32::WHITE) && c.center.distance(start) < 8.
    )));

    assert!(h.viewer().session_dirty);
    h.click(end);
    h.key(Key::Enter);
    let viewer = h.viewer();
    let (&id, wire) = viewer.wires.overlay_wires.first_key_value().unwrap();
    assert_eq!((wire.net.as_str(), wire.layer.as_str()), ("VDD", "M1"));
    assert_eq!(wire.domain, "pdn");
    assert_eq!(viewer.pan, pan);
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

fn button(pos: Pos2, button: egui::PointerButton, pressed: bool) -> Event {
    Event::PointerButton {
        pos,
        button,
        pressed,
        modifiers: Modifiers::NONE,
    }
}

#[test]
fn draw_drag_previews_then_commits_and_via_accepts_only_twitches() {
    use egui::PointerButton::{Primary, Secondary};
    let (dir, mut h) = wire_harness(crate::EditDomain::Pdn, false);
    h.ctx.options_mut(|o| o.input_options.max_click_dist = 1.);
    h.key(Key::W);
    let start = egui::pos2(650., 400.);
    let end = start + egui::vec2(200., 0.);
    let twitch = start + egui::vec2(3., 0.);
    let pan = h.viewer().pan;
    h.tick(vec![
        Event::PointerMoved(start),
        button(start, Primary, true),
    ]);
    h.tick(vec![Event::PointerMoved(twitch)]);
    h.tick(vec![button(twitch, Primary, false)]);
    assert_eq!(h.viewer().wire_tools.points.len(), 1);
    assert_eq!(h.viewer().pan, pan);
    h.key(Key::Escape);
    h.key(Key::W);
    h.tick(vec![
        Event::PointerMoved(start),
        button(start, Primary, true),
    ]);
    let preview = h.tick(vec![Event::PointerMoved(end)]);
    assert!(preview
        .shapes
        .iter()
        .any(|s| matches!(&s.shape, egui::Shape::Path(path)
        if path.points.len() == 2 && path.stroke.width == 2.
        && path.points[0].distance(start) < 8. && path.points[1].distance(end) < 8.)));
    assert!(h.viewer().wire_tools.points.is_empty());
    h.tick(vec![button(end, Primary, false)]);
    assert_eq!(h.viewer().wire_tools.points.len(), 2);
    h.tick(vec![button(end, Secondary, true)]);
    h.tick(vec![button(end, Secondary, false)]);
    assert_eq!(h.viewer().wires.overlay_wires.len(), 1);
    assert!(h.viewer().wire_tools.points.is_empty());
    h.key(Key::V);
    h.viewer().zoom = 0.05;
    let hover = h.tick(vec![Event::PointerMoved(start)]);
    assert!(hover.shapes.iter().any(|shape| matches!(&shape.shape,
        egui::Shape::Rect(r) if r.rect.size() == egui::Vec2::splat(8.) && r.stroke.color == ecos_accent()
        && r.rect.center().distance(start) < 8.
    )));
    for (to, count) in [(twitch, 1), (end, 1)] {
        h.tick(vec![
            Event::PointerMoved(start),
            button(start, Primary, true),
        ]);
        h.tick(vec![Event::PointerMoved(to)]);
        h.tick(vec![button(to, Primary, false)]);
        assert_eq!(h.viewer().wires.overlay_vias.len(), count);
    }
    assert_eq!(h.viewer().pan, pan);
    drop(h);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn routing_double_click_finishes_at_previous_vertex() {
    let (dir, mut h) = wire_harness(crate::EditDomain::Routing, false);
    h.key(Key::W);
    h.click(egui::pos2(650., 400.));
    // Let the first click expire before double-clicking the endpoint.
    for _ in 0..24 {
        h.tick(vec![]);
    }
    let end = egui::pos2(850., 400.);
    h.click(end);
    let expected = h.viewer().wire_tools.points.clone();
    h.click(end + egui::vec2(1., 0.));
    assert!(h.viewer().wire_tools.points.is_empty());
    let wire = h.viewer().wires.overlay_wires.values().next().unwrap();
    assert_eq!(
        (&wire.points, wire.domain.as_str(), wire.net.as_str()),
        (&expected, "net", "sig")
    );
    drop(h);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn wire_tool_cursors_reflect_mode_and_mutability() {
    use egui::CursorIcon;
    for (tool, dragging, icon) in [
        (WireTool::Select, false, CursorIcon::Default),
        (WireTool::Draw, false, CursorIcon::Crosshair),
        (WireTool::Via, false, CursorIcon::Crosshair),
        (WireTool::Move, false, CursorIcon::Move),
        (WireTool::Move, true, CursorIcon::Grabbing),
    ] {
        assert_eq!(wire_tool_cursor_icon(tool, dragging, true), icon);
        assert_eq!(
            wire_tool_cursor_icon(tool, dragging, false),
            CursorIcon::Default
        );
    }
}
