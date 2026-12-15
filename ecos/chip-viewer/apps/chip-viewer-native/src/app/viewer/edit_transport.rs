use super::*;
use crate::ipc::{client::Outbound, protocol::ViewerEvent};
use serde_json::Value;

#[derive(Default)]
pub(in crate::app) struct EditTransport {
    pub(super) sender: Option<Arc<Outbound>>,
    pub(super) pending: Option<(Option<PathBuf>, ViewerEvent)>,
    pub(super) edit_result: Option<GeometryEditResult>,
    pub(super) control_result: Option<SessionActionResult>,
}

impl EditTransport {
    pub(in crate::app) fn send_geometry(
        &mut self,
        path: Option<&Path>,
        command: &GeometryEditCommand,
        instance_name: Option<&str>,
        orient: Option<&str>,
        placement_status: Option<&str>,
    ) -> std::io::Result<()> {
        let command = serde_json::to_value(ViewerEditCommand {
            command,
            instance_name,
            orient,
            placement_status,
        })?;
        self.send(path, ViewerEvent::EditCommand { command })
    }

    pub(super) fn send_control(
        &mut self,
        path: Option<&Path>,
        command: &SessionActionCommand,
    ) -> std::io::Result<()> {
        self.send(
            path,
            ViewerEvent::EditControl {
                request: serde_json::to_value(command)?,
            },
        )
    }

    fn send(&mut self, path: Option<&Path>, event: ViewerEvent) -> std::io::Result<()> {
        if self
            .sender
            .as_ref()
            .is_some_and(|sender| sender.send(event.clone()))
        {
            self.pending = Some((path.map(Path::to_owned), event));
            Ok(())
        } else {
            write_fallback(path, &event)
        }
    }

    pub(super) fn receive(&mut self, control: bool, result: Value) -> Result<(), String> {
        let (_, event) = self.pending.as_ref().ok_or("No pending IPC edit")?;
        if control != matches!(event, ViewerEvent::EditControl { .. })
            || payload(event)["command_id"] != result["command_id"]
            || (control && payload(event)["action"] != result["action"])
        {
            return Err("Mismatched edit response".into());
        }
        if control {
            self.control_result = Some(serde_json::from_value(result).map_err(|e| e.to_string())?);
        } else {
            self.edit_result = Some(serde_json::from_value(result).map_err(|e| e.to_string())?);
        }
        Ok(())
    }
}

fn write_fallback(path: Option<&Path>, event: &ViewerEvent) -> std::io::Result<()> {
    let path = path.ok_or_else(|| std::io::Error::other("No file edit bridge configured"))?;
    write_bridge_json(path, payload(event))
}

fn payload(event: &ViewerEvent) -> &Value {
    match event {
        ViewerEvent::EditCommand { command } => command,
        ViewerEvent::EditControl { request } => request,
        _ => unreachable!("only edit events are queued here"),
    }
}

impl LoadedViewer {
    pub(in crate::app) fn waiting_for_file_reply(&self) -> bool {
        self.edit_transport.pending.is_none()
            && (self.pending_edit.is_some() || self.pending_session_action.is_some())
    }

    pub(in crate::app) fn edit_bridge_available(&self) -> bool {
        self.edit_transport.sender.is_some()
            || (self.edit_command_dir.is_some() && self.edit_result_dir.is_some())
    }
    pub(in crate::app) fn abandon_control_reply(&mut self) {
        self.edit_transport.pending = None;
        self.edit_transport.control_result = None;
    }
    pub(super) fn disconnect_edits(&mut self) {
        let transport = &mut self.edit_transport;
        transport.sender = None;
        if transport.edit_result.is_some() || transport.control_result.is_some() {
            return;
        }
        let Some((path, event)) = transport.pending.take() else {
            return;
        };
        if let Some(pending) = &mut self.pending_session_action {
            pending.queued_at = Instant::now();
        }
        if let Err(error) = write_fallback(path.as_deref(), &event) {
            let message = format!("Edit bridge disconnected and file fallback failed: {error}");
            self.pending_edit = None;
            self.pending_session_action = None;
            self.close_after_session_action = false;
            self.resume_flow_after_session_action = false;
            self.abort_macro_queue(message.clone());
            self.last_edit_result = Some(message);
        }
    }
}
