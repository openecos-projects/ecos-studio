pub struct ReplayPaintVisitor<'a> {
    pub visit: &'a mut dyn FnMut(&[ffi::ReplayPaintGeometry]),
}

impl ReplayPaintVisitor<'_> {
    fn paint(&mut self, batch: &[ffi::ReplayPaintGeometry]) {
        (self.visit)(batch);
    }
}

pub struct ReplayPick2d<'a> {
    pub bounds: &'a dyn Fn(usize) -> Option<([i64; 4], [i64; 4])>,
}

impl ReplayPick2d<'_> {
    fn visible_bounds(&self, slot: usize) -> ffi::ReplayVisibleBounds {
        let bounds = (self.bounds)(slot);
        let (displayed, captured) = bounds.unwrap_or_default();
        ffi::ReplayVisibleBounds {
            visible: bounds.is_some(),
            bounds: displayed,
            captured_width: captured[2].abs_diff(captured[0]),
            captured_height: captured[3].abs_diff(captured[1]),
        }
    }
}

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    #[repr(u8)]
    enum ReplayPaintPass {
        Floorplan,
        Placement,
        Constraints,
        Routing,
        PowerRouting,
        Markers,
    }

    #[derive(Clone, Copy, Default)]
    struct ReplayPaintGeometry {
        slot: usize,
        bbox: [i64; 4],
        segment: [i64; 4],
        width: f32,
        has_segment: bool,
    }

    struct ReplaySpatialBounds {
        envelope: [i64; 4],
        paint_pass: ReplayPaintPass,
        pickable: bool,
        routing_layer: String,
        has_routing_layer: bool,
        geometry: ReplayPaintGeometry,
        paintable: bool,
        track_grid: bool,
    }

    struct ReplayLayerHits {
        slots: Vec<usize>,
        truncated: bool,
    }

    struct ReplayLayerName {
        name: String,
        id: u16,
    }

    struct ReplayDrcBounds {
        rect: [i64; 4],
    }

    struct ReplayDrcItem {
        layer_name: String,
        layer_id: u32,
        bounds: Vec<ReplayDrcBounds>,
    }

    struct ReplayDrcMarker {
        bounds: [i64; 4],
        layer_id: u32,
    }

    struct ReplayDrcQuery {
        viewport: [i64; 4],
        clip_to_viewport: bool,
        selected_item: usize,
        active_layer: u32,
        show_unassigned: bool,
    }

    #[derive(Clone, Copy)]
    struct ReplayReportStroke {
        layer: u16,
        segment: [i64; 4],
    }

    struct ReplayVisibleBounds {
        bounds: [i64; 4],
        captured_width: u64,
        captured_height: u64,
        visible: bool,
    }

    extern "Rust" {
        type ReplayPaintVisitor<'a>;
        fn paint(self: &mut ReplayPaintVisitor<'_>, batch: &[ReplayPaintGeometry]);
        type ReplayPick2d<'a>;
        fn visible_bounds(self: &ReplayPick2d<'_>, slot: usize) -> ReplayVisibleBounds;
    }

    unsafe extern "C++" {
        include!("replay_spatial.h");
        type ReplayLayerCatalog;
        fn build_replay_layers(layers: &[ReplayLayerName]) -> UniquePtr<ReplayLayerCatalog>;
        fn layer_slot(self: &ReplayLayerCatalog, name: &str) -> usize;
        fn resolved_layer_id(self: &ReplayLayerCatalog, name: &str) -> u32;
        type ReplayDrcIndex;
        fn build_replay_drc_index(
            items: &[ReplayDrcItem],
            catalog: &ReplayLayerCatalog,
            routing_layers: &[u16],
        ) -> UniquePtr<ReplayDrcIndex>;
        fn markers(self: &ReplayDrcIndex, query: &ReplayDrcQuery) -> Vec<ReplayDrcMarker>;
        fn project_rcx_strokes(shapes: &[ReplayReportStroke]) -> Vec<ReplayReportStroke>;
        type ReplaySpatialIndex;
        fn build_replay_spatial(bounds: &[ReplaySpatialBounds]) -> UniquePtr<ReplaySpatialIndex>;
        fn visit_paint(
            self: &ReplaySpatialIndex,
            bounds: &[i64; 4],
            show_tracks: bool,
            visitor: &mut ReplayPaintVisitor<'_>,
        );
        fn intersecting(self: &ReplaySpatialIndex, bounds: &[i64; 4]) -> Vec<usize>;
        fn intersecting_layer(
            self: &ReplaySpatialIndex,
            bounds: &[i64; 4],
            layers: &ReplayLayerCatalog,
            id: u16,
            limit: usize,
        ) -> ReplayLayerHits;
        fn pick(
            self: &ReplaySpatialIndex,
            point: &[i64; 2],
            visibility: &ReplayPick2d<'_>,
        ) -> usize;
    }
}

pub use ffi::{
    build_replay_drc_index, build_replay_layers, build_replay_spatial, project_rcx_strokes,
    ReplayDrcBounds, ReplayDrcItem, ReplayDrcQuery, ReplayLayerName, ReplayPaintGeometry,
    ReplayPaintPass, ReplayReportStroke, ReplaySpatialBounds,
};
pub type ReplayLayerCatalog = cxx::UniquePtr<ffi::ReplayLayerCatalog>;
pub type ReplaySpatialIndex = cxx::UniquePtr<ffi::ReplaySpatialIndex>;
pub type ReplayDrcIndex = cxx::UniquePtr<ffi::ReplayDrcIndex>;

/// Immutable per-plane index for resolved report items in their display order.
#[derive(Default)]
pub struct ReplayReportIndex {
    planes: std::collections::BTreeMap<Option<u16>, (ReplaySpatialIndex, Vec<usize>)>,
}

impl ReplayReportIndex {
    pub fn new(items: impl IntoIterator<Item = (usize, Option<u16>, [i64; 4])>) -> Self {
        let mut planes = std::collections::BTreeMap::<_, Vec<_>>::new();
        for (slot, layer, bounds) in items {
            planes.entry(layer).or_default().push((slot, bounds));
        }
        Self {
            planes: planes
                .into_iter()
                .map(|(layer, items)| {
                    let (slots, bounds): (Vec<_>, Vec<_>) = items
                        .into_iter()
                        .map(|(slot, envelope)| {
                            (
                                slot,
                                ReplaySpatialBounds {
                                    envelope,
                                    paint_pass: ReplayPaintPass::Markers,
                                    pickable: false,
                                    routing_layer: String::new(),
                                    has_routing_layer: false,
                                    geometry: ReplayPaintGeometry::default(),
                                    paintable: false,
                                    track_grid: false,
                                },
                            )
                        })
                        .unzip();
                    (layer, (build_replay_spatial(&bounds), slots))
                })
                .collect(),
        }
    }

    pub fn visible(&self, mut viewport: impl FnMut(Option<u16>) -> Option<[i64; 4]>) -> Vec<usize> {
        let mut result = Vec::new();
        for (&layer, (tree, slots)) in &self.planes {
            if let Some((bounds, tree)) = viewport(layer).zip(tree.as_ref()) {
                result.extend(
                    tree.intersecting(&bounds)
                        .into_iter()
                        .map(|slot| slots[slot]),
                );
            } else {
                result.extend_from_slice(slots);
            }
        }
        result.sort_unstable();
        result
    }
}

// The Replay worker finishes construction before publishing the index. All
// queries use C++ const traversal with per-call state and caller-owned visitors.
unsafe impl Send for ffi::ReplaySpatialIndex {}
unsafe impl Sync for ffi::ReplaySpatialIndex {}
// The catalog owns its strings. It is immutable after construction.
unsafe impl Send for ffi::ReplayLayerCatalog {}
unsafe impl Sync for ffi::ReplayLayerCatalog {}
// Only immutable queries are made after the Replay worker publishes the index.
unsafe impl Send for ffi::ReplayDrcIndex {}
