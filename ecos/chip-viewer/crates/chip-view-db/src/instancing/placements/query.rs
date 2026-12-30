//! Expand only the parts of the selected layer. A placement with no local tree
//! hits must still be visible to a bounded visitor as one empty probe.
use chipgeom_format::{LayerId, Rect32};
use chipgeom_reader::GeometrySnapshot;

use super::{Instancing, Source, ViaSpatialIndex};
use crate::{
    primitives::{spatial_sample, stride},
    union_rect, PrimitiveDetailMode, PrimitiveRef,
};

fn probes(
    mut parts: impl Iterator<Item = PrimitiveRef>,
) -> impl Iterator<Item = Option<PrimitiveRef>> {
    std::iter::once(parts.next()).chain(parts.map(Some))
}

pub(crate) struct PlacementQuery<'a> {
    index: &'a Instancing,
    snapshot: &'a GeometrySnapshot,
    layer: LayerId,
    bbox: Rect32,
    mode: PrimitiveDetailMode,
    cells: Option<(Source<'a>, usize)>,
    vias: Option<(Source<'a>, usize)>,
}

impl Instancing {
    pub(crate) fn placements<'a>(
        &'a self,
        snapshot: &'a GeometrySnapshot,
        layer: LayerId,
        bbox: Rect32,
        mode: PrimitiveDetailMode,
    ) -> PlacementQuery<'a> {
        let active = |(source, _): &(Source<'_>, usize)| source.bounds().intersects(bbox);
        let cells = self.instances.source(layer, mode).filter(active);
        let vias = self
            .vias
            .by_layer
            .get(&layer)
            .map(|l| (Source::Layer(l), l.count))
            .filter(active);
        PlacementQuery {
            index: self,
            snapshot,
            layer,
            bbox,
            mode,
            cells,
            vias,
        }
    }
}

impl<'a> PlacementQuery<'a> {
    pub(crate) fn counts(&self) -> [usize; 3] {
        let wires = self.index.wires.sample_count(self.layer, self.bbox);
        let [cells, vias] =
            [self.cells, self.vias].map(|source| source.map_or(0, |(_, count)| count));
        [wires, cells, vias]
    }

    pub(crate) fn candidates(
        self,
        limit: usize,
    ) -> impl Iterator<Item = Option<PrimitiveRef>> + 'a {
        let Self {
            index,
            snapshot,
            layer,
            bbox,
            mode,
            cells,
            vias,
        } = self;
        let wires = index.wires.query(snapshot.wires(), layer, bbox).map(Some);
        let instances = cells
            .into_iter()
            .flat_map(move |(source, _)| {
                source.query(bbox, |i| index.instances.bounds(snapshot, i))
            })
            .flat_map(move |i| {
                let (_, parts) = index
                    .instances
                    .parts(snapshot, layer, bbox, mode, (i, 0), true);
                probes(parts)
            });
        let vias = vias
            .into_iter()
            .flat_map(move |(source, _)| {
                source.query(bbox, |i| ViaSpatialIndex::bounds(snapshot, i))
            })
            .flat_map(move |i| index.vias.parts(snapshot, layer, (i, 0)).1.map(Some));
        wires
            .take(limit)
            .chain(instances.take(limit))
            .chain(vias.take(limit))
    }

    pub(crate) fn sample(
        self,
        [wire_budget, cell_budget, via_budget]: [usize; 3],
    ) -> impl Iterator<Item = PrimitiveRef> + 'a {
        let Self {
            index,
            snapshot,
            layer,
            bbox,
            mode,
            cells,
            vias,
        } = self;
        let wires = index.wires.sample(layer, bbox, wire_budget);
        // A one-part quota always picks the body. Sample sparse halos separately
        // when we can spare a probe, excluding them from both cell counts and parts.
        let halos = &index.instances.halos;
        let (cells, halo_budget) = match cells {
            Some((source @ Source::All(_), count))
                if !halos.is_empty() && (2..count).contains(&cell_budget) =>
            {
                let share = cell_budget as u128 * halos.len() as u128 / count as u128;
                (
                    Some((source, count - halos.len())),
                    (share as usize).clamp(1, halos.len()),
                )
            }
            _ => (cells, 0),
        };
        let instances = sample(cells, bbox, cell_budget - halo_budget, move |placement| {
            index
                .instances
                .parts(snapshot, layer, bbox, mode, placement, halo_budget == 0)
        });
        let halos = stride(halos.len(), halo_budget).map(|i| PrimitiveRef::InstanceHalo(halos[i]));
        let vias = sample(vias, bbox, via_budget, move |placement| {
            index.vias.parts(snapshot, layer, placement)
        });
        wires.chain(instances).chain(halos).chain(vias)
    }
}

fn sample<'a, I: Iterator<Item = PrimitiveRef> + 'a>(
    source: Option<(Source<'a>, usize)>,
    bbox: Rect32,
    budget: usize,
    parts: impl Fn((usize, usize)) -> (usize, I) + 'a,
) -> impl Iterator<Item = PrimitiveRef> + 'a {
    source
        .map(move |(source, count)| {
            let tree = match source {
                Source::All(tree) => Some(tree),
                Source::Layer(l) => l.tree.get(),
            }
            .filter(|_| union_rect(bbox, source.bounds()) != bbox);
            let len = source.len();
            let mut remainder = 0_u128;
            spatial_sample(tree, bbox, len, budget, move |i| source.index(i))
                // Rotate by sample ordinal, not the strided index: a one-part
                // quota must not always select a template's leading pin.
                .enumerate()
                .map(move |(ordinal, i)| parts((i, ordinal)))
                .flat_map(move |(n, refs)| {
                    // On a directory walk reserve one part per selected placement.
                    // Spread the rest over the extra parts, carrying fractional shares
                    // forward so mixed-size masters use the full budget in one pass.
                    let quota = if tree.is_some() || budget >= count {
                        budget
                    } else if budget <= len {
                        1
                    } else {
                        let extras = (count - len) as u128;
                        remainder += (n - 1) as u128 * (budget - len) as u128;
                        let share = remainder / extras;
                        remainder %= extras;
                        1 + share as usize
                    };
                    probes(refs).take(quota)
                })
        })
        .into_iter()
        .flatten()
        .take(budget)
        .flatten()
}
