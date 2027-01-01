#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct FindingRow {
        kind: String,
        layer: String,
        bounds: [i32; 4],
        has_required_size: bool,
        required_size: i64,
        nets: Vec<String>,
        instances: Vec<String>,
    }

    struct FindingLayerCount {
        layer: String,
        count: u64,
    }

    struct FindingTypeCount {
        kind: String,
        total: u64,
        layers: Vec<FindingLayerCount>,
    }

    struct FindingData {
        rows: Vec<FindingRow>,
        counts: Vec<FindingTypeCount>,
        error: String,
        index: UniquePtr<FindingIndex>,
    }

    struct ReplayFinding {
        finding: FindingRow,
        details_json: String,
    }

    unsafe extern "C++" {
        include!("findings.h");

        fn load_findings(
            antenna: bool,
            data: &str,
            fallback_data: &str,
            stats: &str,
            embedded: Vec<FindingRow>,
        ) -> Result<FindingData>;
        fn intersecting(self: &FindingIndex, bounds: &[i32; 4]) -> Vec<usize>;
        fn visible_count(self: &FindingIndex, types: &[String], hidden_layers: &[String]) -> usize;
        fn read_replay_findings(path: &str, antenna: bool) -> Result<Vec<ReplayFinding>>;
        type FindingIndex;
    }
}

pub use ffi::{load_findings, read_replay_findings, FindingData, FindingIndex, FindingRow};
pub type FindingIndexHandle = cxx::UniquePtr<FindingIndex>;

// The packed tree is immutable after construction. Queries use only local state.
unsafe impl Send for FindingIndex {}
unsafe impl Sync for FindingIndex {}
