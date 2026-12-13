#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct LvsConnectivity {
        name: String,
        total: usize,
        open: usize,
        open_percentage: f64,
        short_count: usize,
        short_percentage: f64,
    }

    struct LvsEntity {
        entity: String,
        def_count: i64,
        netlist_count: i64,
        difference: i64,
    }

    struct LvsRect {
        bounds: [i32; 4],
    }

    struct LvsFault {
        violation_type: String,
        net: String,
        component_count: usize,
        component_examples: Vec<usize>,
        terminal_count: usize,
        shape_count: usize,
        has_bbox: bool,
        bbox: [i32; 4],
        terminal_examples: Vec<String>,
    }

    struct LvsReport {
        has_run_state: bool,
        run_state: String,
        connectivity: Vec<LvsConnectivity>,
        entities: Vec<LvsEntity>,
        groups: Vec<LvsFault>,
        has_bbox: bool,
        bbox: [i32; 4],
        geometry: UniquePtr<LvsGeometry>,
    }

    struct ReplayLvsRect {
        bounds: [i64; 4],
    }

    struct ReplayLvsFault {
        label: String,
        nets: Vec<String>,
        instances: Vec<String>,
        bboxes: Vec<ReplayLvsRect>,
        details_json: String,
    }

    unsafe extern "C++" {
        include!("lvs.h");
        type LvsGeometry;
        fn load_lvs(path: &str) -> Result<LvsReport>;
        fn read_replay_lvs(path: &str) -> Result<Vec<ReplayLvsFault>>;
        fn intersecting(self: &LvsGeometry, bounds: &[i32; 4], group: usize) -> Vec<LvsRect>;
    }
}

pub use ffi::{load_lvs, read_replay_lvs, LvsReport};
pub type LvsGeometryHandle = cxx::UniquePtr<ffi::LvsGeometry>;

// The packed geometry and its index are immutable after loading.
unsafe impl Send for ffi::LvsGeometry {}
unsafe impl Sync for ffi::LvsGeometry {}
