//! Two-level v2 spatial indexes. Placements stay in the mapped tables; layer
//! directories share master-local geometry and build spatial trees on demand.
use std::collections::BTreeMap;
use std::sync::OnceLock;

use chipgeom_format::{
    GeometryViewTileRecord, InstanceRecord, LayerId, MasterGeomRecord, MasterLocalRectRecord,
    OwnerType, Rect32, ViaLocalRectRecord, ViaMasterGeomRecord,
};
use chipgeom_reader::GeometrySnapshot;
use rstar::RTree;

use crate::shape_lookup::V2ShapeIdIndex;
use crate::{
    rect_envelope, union_rect, ChipViewIndexMemoryStats, LayerSpatialEntry, PrimitiveDetailMode,
    PrimitiveRef, SnapshotStats, SynthesizedGrids, ViewTileIndex,
};

mod placements;
mod wires;
use placements::{InstanceSpatialIndex, ViaSpatialIndex};
use wires::WireLayerIndex;

type Tree = RTree<LayerSpatialEntry>;

pub(crate) fn master_rects<'a>(
    s: &'a GeometrySnapshot,
    master: &MasterGeomRecord,
) -> &'a [MasterLocalRectRecord] {
    let first = master.rect_first as usize;
    &s.master_rects()[first..first + master.rect_count as usize]
}

pub(crate) fn via_rects<'a>(
    s: &'a GeometrySnapshot,
    master: &ViaMasterGeomRecord,
) -> &'a [ViaLocalRectRecord] {
    let first = master.rect_first as usize;
    &s.via_rects()[first..first + master.rect_count as usize]
}

fn entry(index: usize, rect: Rect32) -> LayerSpatialEntry {
    LayerSpatialEntry {
        index,
        envelope: rect_envelope(rect),
    }
}

#[derive(Default)]
struct LogicalCounts {
    layers: BTreeMap<LayerId, usize>,
    owners: BTreeMap<u8, usize>,
}

impl LogicalCounts {
    fn add(&mut self, layer: LayerId, kind: OwnerType, n: usize) {
        if n == 0 {
            return;
        }
        *self.layers.entry(layer).or_default() += n;
        *self.owners.entry(kind as u8).or_default() += n;
    }

    fn new(s: &GeometrySnapshot, grids: &SynthesizedGrids) -> Self {
        let mut result = Self::default();
        let mut halos = 0;
        let masters = master_usage(s, |_, inst| halos += usize::from(inst.has_halo != 0));
        result.add(0, OwnerType::InstanceBBox, s.instances().len());
        result.add(0, OwnerType::InstanceHalo, halos);
        for_each_template_count(s, masters, |layer, kind, n| result.add(layer, kind, n));
        for line in &grids.lines {
            result.add(line.layer_id, line.kind, 1);
        }
        result
    }
}

// Collect multiplicities in the same pass as per-placement classification.
pub(crate) fn master_usage(
    s: &GeometrySnapshot,
    mut visit: impl FnMut(usize, &InstanceRecord),
) -> Vec<usize> {
    let mut masters = vec![0; s.master_geometries().len()];
    for (i, inst) in s.instances().iter().enumerate() {
        masters[inst.master_id as usize] += 1;
        visit(i, inst);
    }
    masters
}

// Count each template rectangle once, weighted by placement multiplicity.
pub(crate) fn for_each_template_count(
    s: &GeometrySnapshot,
    masters: Vec<usize>,
    mut add: impl FnMut(LayerId, OwnerType, usize),
) {
    for (master, n) in s.master_geometries().iter().zip(masters) {
        for local in master_rects(s, master) {
            let kind = if local.kind == 0 {
                OwnerType::InstancePinPortShape
            } else {
                OwnerType::Obs
            };
            add(local.layer_id, kind, n);
        }
    }
    let mut vias = vec![0; s.via_geometries().len()];
    for via in s.via_instances() {
        vias[via.via_master_id as usize] += 1;
    }
    for (master, n) in s.via_geometries().iter().zip(vias) {
        for local in via_rects(s, master) {
            add(local.layer_id, OwnerType::Via, n);
        }
    }
}

pub(crate) struct Instancing {
    instances: InstanceSpatialIndex,
    vias: ViaSpatialIndex,
    pub(crate) wires: WireLayerIndex,
    pub grids: SynthesizedGrids,
    pub ids: V2ShapeIdIndex,
    pub pins: OnceLock<crate::instance_pins::InstancePinIndex>,
    counts: LogicalCounts,
    spatial_bytes: OnceLock<usize>,
    pub synthesized_view_tiles: OnceLock<(Vec<GeometryViewTileRecord>, ViewTileIndex)>,
}

impl Instancing {
    pub fn new(s: &GeometrySnapshot) -> Self {
        let (instances, vias, wires, grids, ids) = std::thread::scope(|scope| {
            let wires = scope.spawn(|| WireLayerIndex::new(s.wires()));
            let instances = scope.spawn(|| InstanceSpatialIndex::new(s));
            let vias = scope.spawn(|| ViaSpatialIndex::new(s));
            let grids = SynthesizedGrids::from_snapshot(s);
            let ids = V2ShapeIdIndex::new(s);
            (
                instances.join().expect("instance index worker panicked"),
                vias.join().expect("via index worker panicked"),
                wires.join().expect("wire index worker panicked"),
                grids,
                ids,
            )
        });
        let mut counts = LogicalCounts::new(s, &grids);
        wires.add_counts(&mut counts);
        Self {
            wires,
            instances,
            vias,
            grids,
            ids,
            counts,
            pins: OnceLock::new(),
            spatial_bytes: OnceLock::new(),
            synthesized_view_tiles: OnceLock::new(),
        }
    }

    pub fn placement_refs<'a>(
        &'a self,
        s: &'a GeometrySnapshot,
        layer: LayerId,
        viewport: Rect32,
        mode: PrimitiveDetailMode,
        limit: usize,
    ) -> impl Iterator<Item = PrimitiveRef> + 'a {
        // Keep only one traversal on the stack, even in debug builds.
        enum Refs<E, P> {
            Exact(E),
            Preview(P),
        }
        let query = self.placements(s, layer, viewport, mode);
        let mut refs = if limit == usize::MAX {
            Refs::Exact(query.candidates(usize::MAX).flatten())
        } else {
            Refs::Preview(query.sample([limit; 3]))
        };
        std::iter::from_fn(move || match &mut refs {
            Refs::Exact(it) => it.next(),
            Refs::Preview(it) => it.next(),
        })
    }

    pub fn layer_counts(&self) -> &BTreeMap<LayerId, usize> {
        &self.counts.layers
    }

    pub fn add_stats(&self, stats: &mut SnapshotStats) {
        for (&kind, &count) in &self.counts.owners {
            *stats.owner_type_counts.entry(kind).or_default() += count;
            stats.shape_count += count;
        }
        let mut include =
            |bbox| stats.bbox = Some(stats.bbox.map_or(bbox, |r| union_rect(r, bbox)));
        for bounds in self.wires.bounds().chain(self.placement_bounds()) {
            include(bounds);
        }
        for line in &self.grids.lines {
            include(line.bbox());
        }
    }

    fn spatial_bytes(&self) -> usize {
        size_of::<Self>()
            + self.static_placement_bytes()
            + self.grids.bytes()
            + self.counts.layers.len() * size_of::<(LayerId, usize)>()
            + self.counts.owners.len() * size_of::<(u8, usize)>()
    }

    pub fn add_memory(&self, stats: &mut ChipViewIndexMemoryStats) {
        let spatial = *self.spatial_bytes.get_or_init(|| self.spatial_bytes())
            + self.wires.bytes()
            + self.placement_layer_bytes();
        let views = self
            .synthesized_view_tiles
            .get()
            .map_or(0, |(tiles, index)| {
                tiles.capacity() * size_of::<GeometryViewTileRecord>()
                    + index.estimated_heap_bytes()
                    - size_of::<ViewTileIndex>()
            });
        let pins = self.pins.get().map_or(0, |index| index.estimated_bytes);
        stats.name_index_bytes += pins;
        stats.layer_index_bytes += spatial;
        stats.view_index_bytes += views;
        stats.total_bytes += spatial + views + pins;
    }
}
