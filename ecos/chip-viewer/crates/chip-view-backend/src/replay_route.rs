#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    enum ReplayRouteKind {
        Region,
        Congestion,
        Violation,
    }

    struct ReplayRouteEntry {
        kind: ReplayRouteKind,
        layer: String,
        bounds: [i64; 4],
        values: [f64; 3],
        flagged: bool,
    }

    struct ReplayRouteSample {
        slot: usize,
        levels: [f32; 3],
        blocked: bool,
    }

    struct ReplayRouteLayer {
        name: String,
        samples: Vec<ReplayRouteSample>,
    }

    struct ReplayRouteRegion {
        slot: usize,
        active: bool,
    }

    struct ReplayRouteViolations {
        count: usize,
        hotspots: Vec<ReplayRouteHotspot>,
        layers: Vec<String>,
    }

    struct ReplayRouteHotspot {
        slot: usize,
        ordinal: usize,
    }

    struct ReplayRoutePlane {
        bounds: [i64; 4],
        bounded: bool,
    }

    struct ReplayRouteProjection {
        layers: Vec<ReplayRouteLayer>,
        regions: Vec<ReplayRouteRegion>,
        active_regions: usize,
        violations: ReplayRouteViolations,
        default_layer: usize,
        default_metric: usize,
    }

    unsafe extern "C++" {
        include!("replay_route.h");
        fn project_replay_route(entries: &[ReplayRouteEntry]) -> ReplayRouteProjection;
        type ReplayRouteIndex;
        fn build_replay_route_index(
            entries: &[ReplayRouteEntry],
            projection: &ReplayRouteProjection,
        ) -> UniquePtr<ReplayRouteIndex>;
        fn regions(self: &ReplayRouteIndex, bounds: &[i64; 4]) -> Vec<usize>;
        fn samples(self: &ReplayRouteIndex, bounds: &[i64; 4], layer: &str) -> Vec<usize>;
        fn hotspots(self: &ReplayRouteIndex, bounds: &[i64; 4]) -> Vec<usize>;
        fn hotspots_in_planes(self: &ReplayRouteIndex, planes: &[ReplayRoutePlane]) -> Vec<usize>;
    }
}

pub use ffi::{
    build_replay_route_index, project_replay_route, ReplayRouteEntry, ReplayRouteHotspot,
    ReplayRouteKind, ReplayRoutePlane, ReplayRouteProjection, ReplayRouteRegion, ReplayRouteSample,
    ReplayRouteViolations,
};

pub type ReplayRouteIndex = cxx::UniquePtr<ffi::ReplayRouteIndex>;

// The Replay worker constructs the trees before publishing the frame.
unsafe impl Send for ffi::ReplayRouteIndex {}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(kind: ReplayRouteKind, layer: &str, bounds: [i64; 4]) -> ReplayRouteEntry {
        ReplayRouteEntry {
            kind,
            layer: layer.into(),
            bounds,
            values: [1.0; 3],
            flagged: false,
        }
    }

    #[test]
    fn viewport_queries_keep_layer_and_source_order_with_boundary_intersections() {
        let entries = [
            entry(ReplayRouteKind::Region, "", [-20, -20, 20, 20]),
            entry(ReplayRouteKind::Region, "", [100, 100, 200, 200]),
            entry(ReplayRouteKind::Congestion, "M1", [10, 5, 20, 6]),
            entry(ReplayRouteKind::Congestion, "M1", [0, 0, 2, 2]),
            entry(ReplayRouteKind::Congestion, "M1", [100, 100, 110, 110]),
            entry(ReplayRouteKind::Congestion, "M2", [0, 0, 2, 2]),
            entry(ReplayRouteKind::Violation, "M1", [-100, -100, 200, 200]),
            entry(ReplayRouteKind::Violation, "M2", [8, 8, 9, 9]),
        ];
        let projection = project_replay_route(&entries);
        let index = build_replay_route_index(&entries, &projection);
        let viewport = [0, 0, 10, 10];
        assert_eq!(index.regions(&viewport), [0]);
        assert_eq!(index.samples(&viewport, "M1"), [0, 1]);
        assert_eq!(index.samples(&viewport, "M2"), [0]);
        assert!(index.samples(&viewport, "unknown").is_empty());
        assert_eq!(index.hotspots(&viewport), [1]);
        assert_eq!(projection.violations.count, 2);
        assert_eq!(projection.layers[0].samples.len(), 3);
    }

    #[test]
    fn viewport_hotspots_preserve_the_frame_wide_sampling_and_animation_ordinal() {
        let entries: Vec<_> = (0..600)
            .map(|x| entry(ReplayRouteKind::Violation, "M1", [x, 0, x, 0]))
            .collect();
        let projection = project_replay_route(&entries);
        let index = build_replay_route_index(&entries, &projection);
        assert_eq!(projection.violations.count, 600);
        assert_eq!(projection.violations.hotspots.len(), 512);
        assert!(index.hotspots(&[599, 0, 599, 0]).is_empty());
        let hits = index.hotspots(&[598, 0, 598, 0]);
        assert_eq!(hits, [511]);
        assert_eq!(projection.violations.hotspots[hits[0]].ordinal, 598);
    }

    #[test]
    fn hotspot_planes_clip_independently_and_merge_in_source_order() {
        let entries = [
            entry(ReplayRouteKind::Violation, "V1", [-20, -2, -19, -1]),
            entry(ReplayRouteKind::Violation, "M1", [50, 0, 60, 8]),
            entry(ReplayRouteKind::Violation, "V1", [0, 0, 4, 4]),
            entry(ReplayRouteKind::Violation, "", [400, 1, 402, 3]),
            entry(ReplayRouteKind::Violation, "M1", [90, 2, 92, 4]),
        ];
        let projection = project_replay_route(&entries);
        let index = build_replay_route_index(&entries, &projection);
        assert_eq!(projection.violations.layers, ["", "M1", "V1"]);
        assert_eq!(index.hotspots(&[-19, -1, -19, -1]), [0]);
        let planes = [
            ReplayRoutePlane {
                bounds: [0; 4],
                bounded: false,
            },
            ReplayRoutePlane {
                bounds: [50, 0, 60, 8],
                bounded: true,
            },
            ReplayRoutePlane {
                bounds: [-19, -1, -19, -1],
                bounded: true,
            },
        ];
        assert_eq!(index.hotspots_in_planes(&planes), [0, 1, 3]);
    }
}
