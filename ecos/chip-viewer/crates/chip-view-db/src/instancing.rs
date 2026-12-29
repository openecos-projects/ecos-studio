//! Two-level v2 spatial indexes. Placements stay in the mapped tables; only
//! one envelope per placement and one local tree per large master are retained.
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

use chipgeom_format::{
    transform_instance_rect, GeometryViewTileRecord, InstanceRecord, LayerId, MasterGeomRecord,
    MasterLocalRectRecord, OwnerType, Rect32, ViaLocalRectRecord, ViaMasterGeomRecord,
};
use chipgeom_reader::GeometrySnapshot;
use rstar::RTree;

use crate::shape_lookup::V2ShapeIdIndex;
use crate::{
    normalize_rect, rect_envelope, union_rect, ChipViewIndexMemoryStats, LayerSpatialEntry,
    PrimitiveDetailMode, PrimitiveRef, SnapshotStats, SynthesizedGrids, ViewTileIndex,
};

mod wires;
use wires::WireLayerIndex;

const LINEAR_RECT_LIMIT: u32 = 200;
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

fn matches_mask(layer: LayerId, low: u64, high: u64, overflow: bool) -> bool {
    match layer {
        0..=63 => low & (1 << layer) != 0,
        64..=127 => high & (1 << (layer - 64)) != 0,
        _ => overflow,
    }
}

fn entry(index: usize, rect: Rect32) -> LayerSpatialEntry {
    LayerSpatialEntry {
        index,
        envelope: rect_envelope(rect),
    }
}

struct MasterIndexEntry {
    detail_local_bbox: Option<Rect32>,
    by_layer: BTreeMap<LayerId, Tree>,
}

impl MasterIndexEntry {
    fn new(snapshot: &GeometrySnapshot, master: &MasterGeomRecord) -> Self {
        let mut groups = BTreeMap::<_, Vec<_>>::new();
        let mut detail_local_bbox = None;
        for (i, local) in master_rects(snapshot, master).iter().enumerate() {
            let bbox = normalize_rect(local.local_rect);
            detail_local_bbox = Some(detail_local_bbox.map_or(bbox, |r| union_rect(r, bbox)));
            if master.rect_count > LINEAR_RECT_LIMIT {
                groups
                    .entry(local.layer_id)
                    .or_default()
                    .push(entry(i, bbox));
            }
        }
        Self {
            detail_local_bbox,
            by_layer: groups
                .into_iter()
                .map(|(layer, rows)| (layer, Tree::bulk_load(rows)))
                .collect(),
        }
    }

    fn world_bbox(&self, master: &MasterGeomRecord, inst: &InstanceRecord) -> Rect32 {
        let mut bbox = normalize_rect(inst.bbox);
        if inst.has_halo != 0 {
            bbox = union_rect(bbox, normalize_rect(inst.halo_bbox));
        }
        if let Some(local) = self.detail_local_bbox {
            bbox = union_rect(
                bbox,
                transform_instance_rect(
                    local,
                    inst.x,
                    inst.y,
                    master.width,
                    master.height,
                    inst.orient,
                ),
            );
        }
        bbox
    }
}

// Invert the signed axis permutation in i64: translating an unbounded viewport
// back to local coordinates can exceed i32 even for a small, valid master.
fn local_viewport(bbox: Rect32, inst: &InstanceRecord, master: &MasterGeomRecord) -> Rect32 {
    let inverse = |x: i32, y: i32| {
        let x = i64::from(x) - i64::from(inst.x);
        let y = i64::from(y) - i64::from(inst.y);
        let (w, h) = (i64::from(master.width), i64::from(master.height));
        let (x, y) = match inst.orient {
            1 => (y, h - x),
            2 => (w - x, h - y),
            3 => (w - y, x),
            4 => (x, h - y),
            5 => (w - x, y),
            6 => (y, x),
            7 => (w - y, h - x),
            _ => (x, y),
        };
        let narrow = |v: i64| v.clamp(i32::MIN.into(), i32::MAX.into()) as i32;
        (narrow(x), narrow(y))
    };
    let (lx, ly) = inverse(bbox.lx, bbox.ly);
    let (hx, hy) = inverse(bbox.hx, bbox.hy);
    normalize_rect(Rect32 { lx, ly, hx, hy })
}

struct InstanceSpatialIndex {
    masters: Vec<MasterIndexEntry>,
    tree: Tree,
}

impl InstanceSpatialIndex {
    fn new(s: &GeometrySnapshot) -> Self {
        let masters: Vec<_> = s
            .master_geometries()
            .iter()
            .map(|m| MasterIndexEntry::new(s, m))
            .collect();
        let tree = Tree::bulk_load(
            s.instances()
                .iter()
                .enumerate()
                .map(|(i, inst)| {
                    let id = inst.master_id as usize;
                    entry(i, masters[id].world_bbox(&s.master_geometries()[id], inst))
                })
                .collect(),
        );
        Self { masters, tree }
    }

    fn query<'a>(
        &'a self,
        s: &'a GeometrySnapshot,
        layer: LayerId,
        viewport: Rect32,
        mode: PrimitiveDetailMode,
        limit: usize,
    ) -> impl Iterator<Item = Option<PrimitiveRef>> + 'a {
        self.tree
            .locate_in_envelope_intersecting(rect_envelope(viewport))
            .take(limit)
            .flat_map(move |hit| {
                let inst_idx = hit.index as u32;
                let inst = &s.instances()[hit.index];
                let body = (layer == 0).then_some(PrimitiveRef::InstanceBBox(inst_idx));
                let halo = (layer == 0 && inst.has_halo != 0)
                    .then_some(PrimitiveRef::InstanceHalo(inst_idx));
                let id = inst.master_id as usize;
                let master = &s.master_geometries()[id];
                let details = mode == PrimitiveDetailMode::FullDetail
                    && matches_mask(
                        layer,
                        master.layer_mask_low,
                        master.layer_mask_high,
                        master.has_high_layers != 0,
                    );
                let linear = (details && master.rect_count <= LINEAR_RECT_LIMIT)
                    .then(|| master_rects(s, master))
                    .into_iter()
                    .flat_map(|rows| rows.iter().enumerate())
                    .map(move |(i, local)| (local.layer_id == layer).then_some(i));
                let indexed = (details && master.rect_count > LINEAR_RECT_LIMIT)
                    .then(|| self.masters[id].by_layer.get(&layer))
                    .flatten()
                    .into_iter()
                    .flat_map(move |tree| {
                        tree.locate_in_envelope_intersecting(rect_envelope(local_viewport(
                            viewport, inst, master,
                        )))
                    })
                    .map(|local| Some(local.index));
                let parts = linear.chain(indexed).map(move |offset| {
                    offset.map(|i| PrimitiveRef::InstanceDetail {
                        inst_idx,
                        local_rect_idx: i as u32,
                    })
                });
                // The placement itself costs one probe, even if no part matches.
                std::iter::once(None)
                    .chain(body.into_iter().chain(halo).map(Some))
                    .chain(parts)
            })
    }
}

struct ViaSpatialIndex(Tree);

impl ViaSpatialIndex {
    fn new(s: &GeometrySnapshot) -> Self {
        Self(Tree::bulk_load(
            s.via_instances()
                .iter()
                .enumerate()
                .map(|(i, via)| {
                    let master = &s.via_geometries()[via.via_master_id as usize];
                    entry(i, via.world_bbox(master))
                })
                .collect(),
        ))
    }

    fn query<'a>(
        &'a self,
        s: &'a GeometrySnapshot,
        layer: LayerId,
        viewport: Rect32,
        limit: usize,
    ) -> impl Iterator<Item = Option<PrimitiveRef>> + 'a {
        self.0
            .locate_in_envelope_intersecting(rect_envelope(viewport))
            .take(limit)
            .flat_map(move |hit| {
                let via = s.via_instances().get(hit.index).expect("indexed via");
                let m = &s.via_geometries()[via.via_master_id as usize];
                let overflow = m.layer_mask_low == u64::MAX && m.layer_mask_high == u64::MAX;
                let rows = if matches_mask(layer, m.layer_mask_low, m.layer_mask_high, overflow) {
                    via_rects(s, m)
                } else {
                    &[]
                };
                std::iter::once(None).chain(rows.iter().enumerate().map(move |(i, local)| {
                    (local.layer_id == layer).then_some(PrimitiveRef::ViaPart {
                        via_idx: hit.index as u32,
                        local_rect_idx: i as u32,
                    })
                }))
            })
    }
}

#[derive(Default)]
struct LogicalCounts {
    layers: BTreeMap<LayerId, usize>,
    instance_layers: BTreeSet<LayerId>,
    via_layers: BTreeSet<LayerId>,
    owners: BTreeMap<u8, usize>,
}

impl LogicalCounts {
    fn add(&mut self, layer: LayerId, kind: OwnerType, n: usize) {
        if n == 0 {
            return;
        }
        match kind {
            OwnerType::Via => {
                self.via_layers.insert(layer);
            }
            OwnerType::InstanceBBox
            | OwnerType::InstanceHalo
            | OwnerType::InstancePinPortShape
            | OwnerType::Obs => {
                self.instance_layers.insert(layer);
            }
            _ => {}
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

    // Avoid visiting every placement on a full-chip query for a flat-only
    // layer, or every via when asking for layout geometry on layer zero.
    // None represents work with no drawable reference: a placement probe or
    // a linear scan of an off-layer row. Bounded callers charge both.
    pub(crate) fn placement_candidates<'a>(
        &'a self,
        s: &'a GeometrySnapshot,
        layer: LayerId,
        viewport: Rect32,
        mode: PrimitiveDetailMode,
        limit: usize,
    ) -> (
        impl Iterator<Item = Option<PrimitiveRef>> + 'a,
        impl Iterator<Item = Option<PrimitiveRef>> + 'a,
    ) {
        let cells = self.counts.instance_layers.contains(&layer)
            && (layer == 0 || mode == PrimitiveDetailMode::FullDetail);
        let vias = self.counts.via_layers.contains(&layer);
        let instances = cells
            .then(|| self.instances.query(s, layer, viewport, mode, limit))
            .into_iter()
            .flatten();
        let vias = vias
            .then(|| self.vias.query(s, layer, viewport, limit))
            .into_iter()
            .flatten();
        (instances, vias)
    }

    pub fn placement_refs<'a>(
        &'a self,
        s: &'a GeometrySnapshot,
        layer: LayerId,
        viewport: Rect32,
        mode: PrimitiveDetailMode,
        limit: usize,
    ) -> impl Iterator<Item = PrimitiveRef> + 'a {
        let (instances, vias) = self.placement_candidates(s, layer, viewport, mode, limit);
        self.wires
            .query(s.wires(), layer, viewport)
            .take(limit)
            .chain(instances.flatten().take(limit))
            .chain(vias.flatten().take(limit))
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
        for bounds in self.wires.bounds() {
            include(bounds);
        }
        for tree in [&self.instances.tree, &self.vias.0] {
            if tree.size() != 0 {
                let e = tree.root().envelope();
                let [lx, ly] = e.lower();
                let [hx, hy] = e.upper();
                include(Rect32 { lx, ly, hx, hy });
            }
        }
        for line in &self.grids.lines {
            include(line.bbox());
        }
    }

    fn spatial_bytes(&self) -> usize {
        let tree_bytes = |t: &Tree| crate::tree_storage_bytes(t.root());
        let mut spatial = size_of::<Self>()
            + tree_bytes(&self.instances.tree)
            + tree_bytes(&self.vias.0)
            + self.instances.masters.capacity() * size_of::<MasterIndexEntry>()
            + self.grids.bytes()
            + (self.counts.instance_layers.len() + self.counts.via_layers.len())
                * size_of::<LayerId>()
            + self.counts.layers.len() * size_of::<(LayerId, usize)>()
            + self.counts.owners.len() * size_of::<(u8, usize)>();
        for m in &self.instances.masters {
            spatial += m.by_layer.len() * size_of::<(LayerId, Tree)>()
                + m.by_layer.values().map(tree_bytes).sum::<usize>();
        }
        spatial
    }

    pub fn add_memory(&self, stats: &mut ChipViewIndexMemoryStats) {
        let spatial = *self.spatial_bytes.get_or_init(|| self.spatial_bytes()) + self.wires.bytes();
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
