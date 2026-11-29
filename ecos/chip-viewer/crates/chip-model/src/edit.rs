use serde::{Deserialize, Serialize};

use crate::{Rect32, ShapeId, ShapeVersion};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GeometryEditOp {
    MoveShape,
    ResizeRect,
    ReplaceLine,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GeometryEditStatus {
    Accepted,
    AdjustedAccepted,
    Rejected,
    Conflict,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeometryEditCommand {
    pub command_id: u64,
    pub shape_id: ShapeId,
    pub expected_version: ShapeVersion,
    pub op: GeometryEditOp,
    pub requested_bbox: Rect32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GeometryEditResult {
    pub command_id: u64,
    pub shape_id: ShapeId,
    pub new_version: ShapeVersion,
    pub status: GeometryEditStatus,
    pub committed_bbox: Rect32,
    /// Source geometry version used by this command. This can remain unchanged
    /// while an edit is only staged locally.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_version: Option<ShapeVersion>,
    /// Monotonic revision of uncommitted local staging commands in one session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub staging_revision: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// A session-scoped snapshot exported by ECC after an accepted edit. The
    /// formal output manifest is only returned after Save.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub geometry_manifest_path: Option<String>,
}
