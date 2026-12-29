pub mod config;
pub mod http;
pub mod query;
pub mod raster;
pub mod snapshot_pool;
pub mod tile_engine;
pub mod visibility;

mod cache;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ApiError {
    pub status: u16,
    pub message: &'static str,
}

impl ApiError {
    pub const fn new(status: u16, message: &'static str) -> Self {
        Self { status, message }
    }

    pub const fn bad(message: &'static str) -> Self {
        Self::new(400, message)
    }

    pub const fn internal() -> Self {
        Self::new(500, "snapshot or tile could not be processed")
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message)
    }
}

impl std::error::Error for ApiError {}
