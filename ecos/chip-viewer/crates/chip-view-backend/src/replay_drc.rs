#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct ReplayDrcViolation {
        kind: String,
        layer: String,
        bounds: [i32; 4],
        nets: Vec<String>,
        required_size: i32,
    }

    struct ReplayDrcData {
        present: bool,
        violations: Vec<ReplayDrcViolation>,
    }

    unsafe extern "C++" {
        include!("replay_drc.h");

        fn read_replay_drc(path: &str) -> Result<ReplayDrcData>;
        // A missing pack is -1. An empty pack has a count of zero.
        fn replay_drc_count(path: &str) -> Result<i64>;
    }
}

pub use ffi::{read_replay_drc, ReplayDrcData, ReplayDrcViolation};

pub fn replay_drc_count(path: &str) -> Result<Option<u32>, cxx::Exception> {
    ffi::replay_drc_count(path).map(|value| u32::try_from(value).ok())
}
