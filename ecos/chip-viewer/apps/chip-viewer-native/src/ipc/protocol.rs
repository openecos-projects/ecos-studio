use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::app::UiTheme;

const CAPABILITIES: [&str; 13] = [
    "edit_ipc",
    "switch_step",
    "set_overlay",
    "focus_target",
    "set_theme",
    "notify_snapshot_updating",
    "clear_snapshot_updating",
    "reload_snapshot",
    "raise_window",
    "compare_manifest",
    "selection_events",
    "state_events",
    "resume_flow",
];

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ViewerMode {
    View,
    Edit,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Selection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub master_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell_kind: Option<String>,
    pub shape_id: Option<u64>,
    pub layer_id: Option<u16>,
    pub layer_name: Option<String>,
    pub instance_name: Option<String>,
    pub net_name: Option<String>,
    pub pin_name: Option<String>,
    pub bbox: Option<[i32; 4]>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct State {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manifest_path: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edit_domain: Option<String>,
    pub mode: ViewerMode,
    pub theme: UiTheme,
    pub dirty: bool,
    pub busy: bool,
    pub snapshot_updating: bool,
    pub compare_active: bool,
    pub snapshot_epoch: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ViewerEvent {
    Hello {
        protocol_version: u32,
        token: String,
        pid: u32,
        mode: ViewerMode,
        theme: UiTheme,
        capabilities: Vec<String>,
    },
    EditCommand {
        command: serde_json::Value,
    },
    EditControl {
        request: serde_json::Value,
    },
    SelectionChanged(Selection),
    StateChanged(State),
    CommandAck {
        request_id: String,
        ok: bool,
        error: Option<String>,
    },
    ResumeFlow {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        step: Option<String>,
    },
    Closing,
}

impl ViewerEvent {
    pub(crate) fn hello(token: String, mode: ViewerMode, theme: UiTheme) -> Self {
        Self::Hello {
            protocol_version: 1,
            token,
            pid: std::process::id(),
            mode,
            theme,
            capabilities: CAPABILITIES.map(str::to_owned).into(),
        }
    }

    pub(crate) fn ack(request_id: String, result: Result<(), String>) -> Self {
        Self::CommandAck {
            request_id,
            ok: result.is_ok(),
            error: result.err(),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum FocusTargetKind {
    Bbox,
    TimingPath,
    ClockTree,
    Drc,
    Antenna,
    Lvs,
    Net,
    Instance,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct FocusTarget {
    pub kind: FocusTargetKind,
    pub id: Option<String>,
    pub name: Option<String>,
    pub bbox: Option<[i32; 4]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<String>,
    pub highlight_net: Option<String>,
    pub raise_window: Option<bool>,
}

#[derive(Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct SnapshotPaths {
    pub manifest: Option<PathBuf>,
    pub drc_data: Option<PathBuf>,
    pub drc_statis: Option<PathBuf>,
    pub antenna_data: Option<PathBuf>,
    pub antenna_statis: Option<PathBuf>,
    pub lvs_data: Option<PathBuf>,
    pub sta_feature_dir: Option<PathBuf>,
    pub map_root: Option<PathBuf>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Command {
    pub request_id: Option<String>,
    #[serde(flatten)]
    pub action: StudioCommand,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum StudioCommand {
    EnableEditIpc,
    EditResult {
        result: serde_json::Value,
    },
    EditControlResult {
        result: serde_json::Value,
    },
    FocusTarget(FocusTarget),
    SwitchStep {
        step: String,
        manifest_path: PathBuf,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        edit_domain: Option<crate::EditDomain>,
        #[serde(default)]
        sidecars: SnapshotPaths,
    },
    SetOverlay {
        kind: String,
        #[serde(default)]
        name: Option<String>,
        enabled: bool,
    },
    SetTheme {
        theme: UiTheme,
    },
    NotifySnapshotUpdating {
        step: Option<String>,
        message: Option<String>,
    },
    ClearSnapshotUpdating,
    ReloadSnapshot(SnapshotPaths),
    SetCompareManifest {
        manifest: Option<PathBuf>,
    },
    RaiseWindow,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, to_value};

    #[test]
    fn events_use_flat_v1_fields_and_explicit_nulls() {
        let hello = ViewerEvent::hello(String::new(), ViewerMode::View, UiTheme::Dark);
        assert_eq!(
            to_value(hello).unwrap(),
            json!({
                "type":"hello", "protocol_version":1, "token":"", "pid":std::process::id(),
                "mode":"view", "theme":"dark", "capabilities": CAPABILITIES
            })
        );
        assert_eq!(
            to_value(ViewerEvent::SelectionChanged(Selection::default())).unwrap(),
            json!({
                "type":"selection_changed", "shape_id":null, "layer_id":null, "layer_name":null,
                "instance_name":null, "net_name":null, "pin_name":null, "bbox":null
            })
        );
        assert_eq!(
            to_value(ViewerEvent::StateChanged(State {
                edit_domain: None,
                step: None,
                manifest_path: None,
                mode: ViewerMode::Edit,
                theme: UiTheme::Light,
                dirty: true,
                busy: false,
                snapshot_updating: true,
                compare_active: false,
                snapshot_epoch: 1,
            }))
            .unwrap(),
            json!({
                "type":"state_changed", "mode":"edit", "theme":"light", "dirty":true,
                "busy":false, "snapshot_updating":true, "compare_active":false, "snapshot_epoch":1
            })
        );
        assert_eq!(
            to_value(ViewerEvent::ack("req".into(), Ok(()))).unwrap(),
            json!({"type":"command_ack","request_id":"req","ok":true,"error":null})
        );
        assert_eq!(
            to_value(ViewerEvent::ResumeFlow {
                step: Some("preFloorplan".into()),
            })
            .unwrap(),
            json!({"type":"resume_flow","step":"preFloorplan"})
        );
        assert_eq!(
            to_value(ViewerEvent::ResumeFlow { step: None }).unwrap(),
            json!({"type":"resume_flow"})
        );
        assert_eq!(
            to_value(ViewerEvent::Closing).unwrap(),
            json!({"type":"closing"})
        );
    }

    #[test]
    fn clear_snapshot_updating_uses_the_flat_command_format() {
        let wire = json!({"type":"clear_snapshot_updating","request_id":"clear"});
        let command = Command {
            request_id: Some("clear".into()),
            action: StudioCommand::ClearSnapshotUpdating,
        };
        assert_eq!(to_value(&command).unwrap(), wire);
        assert_eq!(serde_json::from_value::<Command>(wire).unwrap(), command);
        assert_eq!(
            serde_json::from_value::<Command>(json!({"type":"clear_snapshot_updating"})).unwrap(),
            Command {
                request_id: None,
                action: StudioCommand::ClearSnapshotUpdating,
            }
        );
    }

    #[test]
    fn reads_all_commands_with_missing_or_null_optional_fields() {
        for (value, expected) in [
            (
                json!({"type":"focus_target","kind":"timing_path","bbox":[1,2,3,4]}),
                StudioCommand::FocusTarget(FocusTarget {
                    kind: FocusTargetKind::TimingPath,
                    id: None,
                    name: None,
                    bbox: Some([1, 2, 3, 4]),
                    highlight_net: None,
                    layer: None,
                    raise_window: None,
                }),
            ),
            (
                json!({"type":"set_theme","theme":"light"}),
                StudioCommand::SetTheme {
                    theme: UiTheme::Light,
                },
            ),
            (
                json!({"type":"notify_snapshot_updating","step":"route"}),
                StudioCommand::NotifySnapshotUpdating {
                    step: Some("route".into()),
                    message: None,
                },
            ),
            (
                json!({"type":"reload_snapshot","manifest":null,"drc_statis":"stats.csv","sta_feature_dir":"sta"}),
                StudioCommand::ReloadSnapshot(SnapshotPaths {
                    drc_statis: Some("stats.csv".into()),
                    sta_feature_dir: Some("sta".into()),
                    ..Default::default()
                }),
            ),
            (
                json!({"type":"set_compare_manifest","manifest":null}),
                StudioCommand::SetCompareManifest { manifest: None },
            ),
            (
                json!({"type":"switch_step","step":"route","manifest_path":"manifest"}),
                StudioCommand::SwitchStep {
                    step: "route".into(),
                    manifest_path: "manifest".into(),
                    edit_domain: None,
                    sidecars: SnapshotPaths::default(),
                },
            ),
            (
                json!({"type":"set_overlay","kind":"density","enabled":true}),
                StudioCommand::SetOverlay {
                    kind: "density".into(),
                    name: None,
                    enabled: true,
                },
            ),
            (json!({"type":"raise_window"}), StudioCommand::RaiseWindow),
        ] {
            let mut requested = value.clone();
            requested["request_id"] = json!("req");
            assert_eq!(
                serde_json::from_value::<Command>(requested).unwrap(),
                Command {
                    request_id: Some("req".into()),
                    action: expected
                }
            );
            assert_eq!(
                serde_json::from_value::<Command>(value).unwrap().request_id,
                None
            );
        }
    }
}

#[cfg(test)]
#[test]
fn edit_events_and_replies_preserve_nested_payloads() {
    use serde_json::json;
    for event in [
        json!({"type":"edit_command","command":{"command_id":1,"requested_bbox":{"lx":-7},"orient":"MX"}}),
        json!({"type":"edit_control","request":{"command_id":2,"action":"save"}}),
    ] {
        assert_eq!(
            serde_json::to_value(serde_json::from_value::<ViewerEvent>(event.clone()).unwrap())
                .unwrap(),
            event
        );
    }
    for ty in ["edit_result", "edit_control_result"] {
        let reply = json!({"type":ty,"result":{"command_id":3,"message":null}});
        assert_eq!(
            serde_json::to_value(serde_json::from_value::<StudioCommand>(reply.clone()).unwrap())
                .unwrap(),
            reply
        );
    }
}
