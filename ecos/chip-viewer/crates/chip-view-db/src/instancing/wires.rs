//! Compact wire directory. Full-layer visits need no second copy of the rectangles.
use super::{entry, Tree};
use crate::{
    index_worker_count, rect_envelope, tree_storage_bytes, union_rect, PrimitiveRef,
    PARALLEL_SCAN_MIN_SHAPES,
};
use chipgeom_format::{LayerId, Rect32, WireSegmentRecord};
use std::{collections::BTreeMap, sync::OnceLock};

struct Layer {
    indices: Vec<u32>,
    bounds: Rect32,
    special: usize,
    tree: OnceLock<Tree>,
}

impl Layer {
    fn spatial_tree(&self, wires: &[WireSegmentRecord]) -> &Tree {
        self.tree.get_or_init(|| {
            Tree::bulk_load(
                self.indices
                    .iter()
                    .map(|&i| entry(i as usize, wires[i as usize].rect))
                    .collect(),
            )
        })
    }
}

#[derive(Default)]
pub(crate) struct WireLayerIndex(BTreeMap<LayerId, Layer>);

impl WireLayerIndex {
    fn scan(wires: &[WireSegmentRecord], offset: usize) -> Self {
        let mut layers = Self::default();
        for (i, w) in wires.iter().enumerate() {
            let layer = layers.0.entry(w.layer_id).or_insert_with(|| Layer {
                indices: Vec::new(),
                bounds: w.rect,
                special: 0,
                tree: OnceLock::new(),
            });
            layer.indices.push((offset + i) as u32);
            layer.bounds = union_rect(layer.bounds, w.rect);
            layer.special += usize::from(w.is_special != 0);
        }
        layers
    }

    pub(super) fn new(wires: &[WireSegmentRecord]) -> Self {
        let workers = index_worker_count().min(wires.len().div_ceil(PARALLEL_SCAN_MIN_SHAPES));
        if workers <= 1 {
            return Self::scan(wires, 0);
        }
        let size = wires.len().div_ceil(workers);
        std::thread::scope(|scope| {
            let scans: Vec<_> = wires
                .chunks(size)
                .enumerate()
                .map(|(i, chunk)| scope.spawn(move || Self::scan(chunk, i * size)))
                .collect();
            let mut layers = Self::default();
            for scan in scans {
                for (id, part) in scan.join().expect("wire scan worker panicked").0 {
                    if let Some(layer) = layers.0.get_mut(&id) {
                        layer.bounds = union_rect(layer.bounds, part.bounds);
                        layer.indices.extend(part.indices);
                        layer.special += part.special;
                    } else {
                        layers.0.insert(id, part);
                    }
                }
            }
            layers
        })
    }

    pub(super) fn add_counts(&self, counts: &mut super::LogicalCounts) {
        use chipgeom_format::OwnerType;
        for (&id, layer) in &self.0 {
            counts.add(
                id,
                OwnerType::NetWireSegment,
                layer.indices.len() - layer.special,
            );
            counts.add(id, OwnerType::SpecialWireSegment, layer.special);
        }
    }

    pub(super) fn bounds(&self) -> impl Iterator<Item = Rect32> + '_ {
        self.0.values().map(|layer| layer.bounds)
    }

    pub(super) fn bytes(&self) -> usize {
        self.0
            .values()
            .map(|layer| {
                size_of::<Layer>()
                    + layer.indices.capacity() * size_of::<u32>()
                    + layer
                        .tree
                        .get()
                        .map_or(0, |tree| tree_storage_bytes(tree.root()))
            })
            .sum()
    }

    pub(crate) fn is_ready(&self, layer: LayerId) -> bool {
        self.0.get(&layer).is_none_or(|l| l.tree.get().is_some())
    }

    pub(crate) fn prewarm(&self, wires: &[WireSegmentRecord], layer: LayerId) {
        if let Some(l) = self.0.get(&layer) {
            l.spatial_tree(wires);
        }
    }

    pub(super) fn sample_count(&self, layer: LayerId, bbox: Rect32) -> usize {
        self.0
            .get(&layer)
            .filter(|l| l.bounds.intersects(bbox))
            .map_or(0, |l| l.indices.len())
    }

    pub(super) fn sample(
        &self,
        layer: LayerId,
        bbox: Rect32,
        limit: usize,
    ) -> impl Iterator<Item = PrimitiveRef> + '_ {
        self.0
            .get(&layer)
            .filter(move |l| l.bounds.intersects(bbox))
            .into_iter()
            .flat_map(move |l| {
                let tree = l.tree.get().filter(|_| union_rect(bbox, l.bounds) != bbox);
                crate::primitives::spatial_sample(tree, bbox, l.indices.len(), limit, |i| {
                    l.indices[i] as usize
                })
                .map(|i| PrimitiveRef::WireSegment(i as u32))
            })
    }

    pub(super) fn query<'a>(
        &'a self,
        wires: &'a [WireSegmentRecord],
        layer: LayerId,
        viewport: Rect32,
    ) -> impl Iterator<Item = PrimitiveRef> + 'a {
        self.0
            .get(&layer)
            .filter(move |l| l.bounds.intersects(viewport))
            .into_iter()
            .flat_map(move |l| {
                let full = union_rect(viewport, l.bounds) == viewport;
                let direct = full.then_some(&l.indices).into_iter().flatten().copied();
                let spatial = (!full)
                    .then(|| l.spatial_tree(wires))
                    .into_iter()
                    .flat_map(move |tree| {
                        tree.locate_in_envelope_intersecting(rect_envelope(viewport))
                    })
                    .map(|hit| hit.index as u32);
                direct.chain(spatial).map(PrimitiveRef::WireSegment)
            })
    }
}
