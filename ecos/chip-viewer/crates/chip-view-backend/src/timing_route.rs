#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct TimingRouteNode {
        bounds: [i32; 4],
        layer: u64,
        via_id: u64,
        legacy_via: bool,
    }

    struct TimingRoutePoint {
        x: i64,
        y: i64,
        layer: u64,
    }

    struct TimingRouteStroke {
        start: TimingRoutePoint,
        end: TimingRoutePoint,
    }

    unsafe extern "C++" {
        include!("timing_route.h");
        type TimingRouteGraph;
        fn make_timing_route_graph(nodes: Vec<TimingRouteNode>) -> UniquePtr<TimingRouteGraph>;
        fn chain(self: &TimingRouteGraph, starts: &[usize], ends: &[usize]) -> Vec<usize>;
        fn chain_for_ports(
            self: &TimingRouteGraph,
            source: &[TimingRouteNode],
            sink: &[TimingRouteNode],
        ) -> Vec<usize>;
        fn strokes(
            self: &TimingRouteGraph,
            source: &[TimingRouteNode],
            sink: &[TimingRouteNode],
        ) -> Vec<TimingRouteStroke>;
    }
}

pub use ffi::{make_timing_route_graph, TimingRouteNode, TimingRoutePoint};
pub type TimingRouteGraph = cxx::UniquePtr<ffi::TimingRouteGraph>;

// Geometry and adjacency are populated by the constructor and remain immutable.
unsafe impl Send for ffi::TimingRouteGraph {}
unsafe impl Sync for ffi::TimingRouteGraph {}
