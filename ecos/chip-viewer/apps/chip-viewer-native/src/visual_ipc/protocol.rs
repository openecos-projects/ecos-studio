use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct VisualIpcRequest {
    pub(crate) id: String,
    pub(crate) command: VisualIpcCommand,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct VisualIpcResponse {
    pub(crate) id: String,
    pub(crate) ok: bool,
    pub(crate) data: Option<Value>,
    pub(crate) error: Option<VisualIpcError>,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct VisualIpcError {
    pub(crate) code: String,
    pub(crate) message: String,
}

impl VisualIpcError {
    pub(crate) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

impl VisualIpcResponse {
    pub(crate) fn from_result(id: String, result: Result<Value, VisualIpcError>) -> Self {
        match result {
            Ok(data) => Self {
                id,
                ok: true,
                data: Some(data),
                error: None,
            },
            Err(error) => Self {
                id,
                ok: false,
                data: None,
                error: Some(error),
            },
        }
    }
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub(crate) enum VisualIpcCommand {
    SetOverlay {
        kind: OverlayKind,
        #[serde(default)]
        layer: Option<String>,
        #[serde(default)]
        focus_peak: bool,
    },
    FocusTarget {
        kind: FocusTargetKind,
        #[serde(default)]
        target: String,
        #[serde(default)]
        zoom_padding: Option<f32>,
    },
    CaptureViewport {
        output_path: String,
        #[serde(default)]
        width: Option<u32>,
        #[serde(default)]
        height: Option<u32>,
        #[serde(default)]
        canvas_only: Option<bool>,
    },
    Ping,
    GetState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum OverlayKind {
    Congestion,
    Rudy,
    Density,
    Power,
    IrDrop,
    None,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum FocusTargetKind {
    Net,
    Instance,
    Pin,
    Shape,
    Bbox,
    Drc,
    Antenna,
    Timing,
    Lvs,
    ClockTree,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn round_trips_every_command_with_wire_names_and_defaults() {
        let cases = [
            (json!({"cmd":"ping"}), VisualIpcCommand::Ping),
            (json!({"cmd":"get_state"}), VisualIpcCommand::GetState),
            (
                json!({"cmd":"set_overlay","kind":"ir_drop"}),
                VisualIpcCommand::SetOverlay {
                    kind: OverlayKind::IrDrop,
                    layer: None,
                    focus_peak: false,
                },
            ),
            (
                json!({"cmd":"focus_target","kind":"clock_tree"}),
                VisualIpcCommand::FocusTarget {
                    kind: FocusTargetKind::ClockTree,
                    target: String::new(),
                    zoom_padding: None,
                },
            ),
            (
                json!({"cmd":"capture_viewport","output_path":"layout.png"}),
                VisualIpcCommand::CaptureViewport {
                    output_path: "layout.png".into(),
                    width: None,
                    height: None,
                    canvas_only: None,
                },
            ),
            (
                json!({"cmd":"capture_viewport","output_path":"layout.png","width":128,"height":256,"canvas_only":true}),
                VisualIpcCommand::CaptureViewport {
                    output_path: "layout.png".into(),
                    width: Some(128),
                    height: Some(256),
                    canvas_only: Some(true),
                },
            ),
        ];
        for (wire, command) in cases {
            let request = VisualIpcRequest {
                id: "request-1".into(),
                command,
            };
            let from_wire: VisualIpcRequest =
                serde_json::from_value(json!({"id":"request-1","command":wire})).unwrap();
            assert_eq!(from_wire, request);
            assert_eq!(
                serde_json::from_str::<VisualIpcRequest>(&serde_json::to_string(&request).unwrap())
                    .unwrap(),
                request,
            );
        }
    }

    #[test]
    fn rejects_unknown_command() {
        let error = serde_json::from_value::<VisualIpcRequest>(
            json!({"id":"test","command":{"cmd":"unknown"}}),
        )
        .unwrap_err();
        assert!(error.to_string().contains("unknown variant"));
    }
}
