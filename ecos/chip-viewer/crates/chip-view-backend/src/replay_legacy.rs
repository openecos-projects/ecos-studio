//! Read-only adapters for historical geometry captures without a native design.

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct LegacyReplayLayer {
        id: u16,
        order: u32,
        name: String,
        layer_type: String,
    }

    struct LegacyReplayLayout {
        dbu_per_micron: u32,
        has_die: bool,
        die: [i32; 4],
        layers: Vec<LegacyReplayLayer>,
    }

    struct LegacyReplayShape {
        bounds: [i32; 4],
        layer: u16,
        via_id: u64,
    }

    struct LegacyReplayEndpoint {
        net: String,
        shapes: Vec<LegacyReplayShape>,
    }

    struct LegacyReplayNet {
        name: String,
        shapes: Vec<LegacyReplayShape>,
        truncated: bool,
        has_bounds: bool,
        bounds: [i32; 4],
    }

    unsafe extern "C++" {
        include!("chip-view-backend/src/bridge.rs.h");
        include!("replay_legacy.h");

        type ReplaySceneObject = crate::bridge::ReplaySceneObject;
        type LegacyReplaySession;
        fn read_legacy_replay_scene(path: &str) -> Result<String>;
        fn open_legacy_replay(path: &str) -> Result<UniquePtr<LegacyReplaySession>>;
        fn scene_json(self: &LegacyReplaySession) -> Result<String>;
        fn scene_objects(self: &LegacyReplaySession) -> Result<Vec<ReplaySceneObject>>;
        fn layout_metadata(self: &LegacyReplaySession) -> Result<LegacyReplayLayout>;
        fn endpoint(
            self: &LegacyReplaySession,
            instance: &str,
            pin: &str,
        ) -> Result<LegacyReplayEndpoint>;
        fn net_geometry(
            self: &LegacyReplaySession,
            name: &str,
            limit: usize,
        ) -> Result<LegacyReplayNet>;
    }
}

pub use ffi::read_legacy_replay_scene;
pub use ffi::{LegacyReplayEndpoint, LegacyReplayLayout, LegacyReplayNet, LegacyReplayShape};

/// Immutable historical geometry input. No editable/native-design capability is implied.
pub struct LegacyReplaySession {
    native: cxx::UniquePtr<ffi::LegacyReplaySession>,
}

// The C++ session owns its input buffers and immutable indices. Every exposed
// query is const and does not retain borrowed Rust arguments or callbacks.
unsafe impl Send for LegacyReplaySession {}
unsafe impl Sync for LegacyReplaySession {}

impl LegacyReplaySession {
    pub fn open(path: &str) -> Result<Self, cxx::Exception> {
        Ok(Self {
            native: ffi::open_legacy_replay(path)?,
        })
    }

    pub fn scene_json(&self) -> Result<String, cxx::Exception> {
        self.native.scene_json()
    }

    pub fn scene_objects(&self) -> Result<crate::ReplaySceneObjects, cxx::Exception> {
        self.native
            .scene_objects()
            .map(crate::replay_scene::into_objects)
    }

    pub fn layout_metadata(&self) -> Result<LegacyReplayLayout, cxx::Exception> {
        self.native.layout_metadata()
    }

    pub fn endpoint(
        &self,
        instance: &str,
        pin: &str,
    ) -> Result<LegacyReplayEndpoint, cxx::Exception> {
        self.native.endpoint(instance, pin)
    }

    pub fn net_geometry(
        &self,
        name: &str,
        limit: usize,
    ) -> Result<LegacyReplayNet, cxx::Exception> {
        self.native.net_geometry(name, limit)
    }
}
