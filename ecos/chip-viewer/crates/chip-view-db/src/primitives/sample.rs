//! Non-blocking, source-balanced previews. Exact traversal never uses these caps.
use chipgeom_format::{LayerId, Rect32};
use rstar::Envelope;

use crate::{
    normalize_rect, rect_envelope, ChipViewDb, LayerSpatialEntry, PrimitiveDetailMode,
    PrimitiveRef, ResolvedPrimitive,
};

// Apportion smallest first so a minimum share cannot starve the larger sources.
// If even one per source cannot fit, keep the largest `budget` sources.
fn budgets(counts: [usize; 5], mut budget: usize) -> [usize; 5] {
    let mut order = [0, 1, 2, 3, 4];
    order.sort_unstable_by_key(|&i| counts[i]);
    let mut total: u128 = counts.iter().map(|&n| n as u128).sum();
    let mut shares = [0; 5];
    for (rank, i) in order.into_iter().enumerate() {
        let n = counts[i] as u128;
        if n > 0 && budget >= counts.len() - rank {
            let share = (budget as u128 * n + total / 2) / total;
            shares[i] = (share as usize).clamp(1, counts[i]);
            budget -= shares[i];
        }
        total -= n;
    }
    shares
}

// Include both ends of a directory even at very small preview budgets.
pub(crate) fn stride(len: usize, limit: usize) -> impl Iterator<Item = usize> {
    let probes = len.min(limit);
    (0..probes).map(move |i| {
        if probes == len || probes == 1 {
            i
        } else {
            (i as u128 * (len - 1) as u128 / (probes - 1) as u128) as usize
        }
    })
}

pub(crate) fn spatial_sample<'a>(
    tree: Option<&'a rstar::RTree<LayerSpatialEntry>>,
    bbox: Rect32,
    len: usize,
    limit: usize,
    index: impl Fn(usize) -> usize + 'a,
) -> impl Iterator<Item = usize> + 'a {
    let direct = if tree.is_none() { len } else { 0 };
    tree.into_iter()
        .flat_map(move |tree| tree.locate_in_envelope_intersecting(rect_envelope(bbox)))
        .map(|entry| entry.index)
        .take(limit)
        .chain(stride(direct, limit).map(index))
}

impl ChipViewDb {
    /// Sample intersecting primitives without building or waiting for any lazy tree.
    /// Whole-source views always stride in directory order, even after prewarming.
    pub fn query_layer_primitives_sample(
        &self,
        layer_id: LayerId,
        bbox: Rect32,
        detail_mode: PrimitiveDetailMode,
        max_candidates: usize,
    ) -> Vec<ResolvedPrimitive> {
        let bbox = normalize_rect(bbox);
        let viewport = rect_envelope(bbox);
        let flat = self
            .layer_index
            .by_layer
            .get(&layer_id)
            .and_then(|indices| {
                let bounds = self
                    .layer_index
                    .layer_bboxes
                    .locate_in_envelope_intersecting(viewport)
                    .find(|entry| entry.layer_id == layer_id)?;
                let tree = self.layer_index.spatial_by_layer[&layer_id]
                    .get()
                    .filter(|_| !viewport.contains_envelope(&bounds.envelope));
                Some((indices, tree))
            });
        let v2 = self.v2.as_ref();
        let placements = v2.map(|v| v.placements(&self.snapshot, layer_id, bbox, detail_mode));
        let [wires, cells, vias] = placements.as_ref().map_or([0; 3], |p| p.counts());
        let [x, y] = v2.map_or([0..0, 0..0], |v| v.grids.candidate_ranges(layer_id, bbox));
        let counts = [
            flat.map_or(0, |(indices, _)| indices.len()),
            wires,
            cells,
            vias,
            x.len() + y.len(),
        ];
        let [flat_budget, wire_budget, cell_budget, via_budget, grid_budget] =
            budgets(counts, max_candidates);
        let mut hits = Vec::new();
        let mut visit = |r| {
            if let Some(p) = self
                .resolve_primitive(r)
                .filter(|p| p.bbox.intersects(bbox))
            {
                hits.push(p);
            }
        };
        if let Some((indices, tree)) = flat {
            spatial_sample(tree, bbox, indices.len(), flat_budget, |i| indices.get(i))
                .map(PrimitiveRef::FlatShape)
                .for_each(&mut visit);
        }
        if let Some(placements) = placements {
            placements
                .sample([wire_budget, cell_budget, via_budget])
                .for_each(&mut visit);
        }
        for i in stride(x.len() + y.len(), grid_budget) {
            let index = if i < x.len() {
                x.start + i
            } else {
                y.start + (i - x.len())
            };
            visit(PrimitiveRef::GridLine(index as u32));
        }
        hits.sort_unstable_by_key(|p| p.primitive.logical_order());
        hits
    }
}
