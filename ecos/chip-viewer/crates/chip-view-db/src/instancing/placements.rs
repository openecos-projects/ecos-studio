//! Spatial directories retain only placement indices until a partial query needs a tree.
use std::collections::BTreeMap;
use std::sync::OnceLock;

use chipgeom_format::{transform_instance_rect, InstanceRecord, LayerId, MasterGeomRecord, Rect32};
use chipgeom_reader::GeometrySnapshot;
use rstar::Envelope;

use super::{entry, master_rects, via_rects, Instancing, Tree};
use crate::{
    normalize_rect, rect_envelope, tree_storage_bytes, union_rect, PrimitiveDetailMode,
    PrimitiveRef,
};

mod query;

const LINEAR_RECT_LIMIT: usize = 200;

type Layers = BTreeMap<LayerId, PlacementLayer>;

struct PlacementLayer {
    indices: Vec<u32>,
    bounds: Rect32,
    count: usize,
    tree: OnceLock<Tree>,
}

impl PlacementLayer {
    fn add(layers: &mut Layers, layer: LayerId, i: usize, bbox: Rect32, count: usize) {
        let group = layers.entry(layer).or_insert_with(|| Self {
            indices: Vec::new(),
            bounds: bbox,
            count: 0,
            tree: OnceLock::new(),
        });
        group.indices.push(i as u32);
        group.bounds = union_rect(group.bounds, bbox);
        group.count += count;
    }

    fn spatial_tree(&self, bounds: impl Fn(usize) -> Rect32) -> &Tree {
        self.tree.get_or_init(|| {
            Tree::bulk_load(
                self.indices
                    .iter()
                    .map(|&i| entry(i as usize, bounds(i as usize)))
                    .collect(),
            )
        })
    }
}

// Layer zero has an implicit dense directory; never duplicate its instance indices.
#[derive(Clone, Copy)]
enum Source<'a> {
    All(&'a Tree),
    Layer(&'a PlacementLayer),
}

impl<'a> Source<'a> {
    fn len(self) -> usize {
        match self {
            Self::All(tree) => tree.size(),
            Self::Layer(l) => l.indices.len(),
        }
    }

    fn index(self, i: usize) -> usize {
        match self {
            Self::All(_) => i,
            Self::Layer(l) => l.indices[i] as usize,
        }
    }

    fn bounds(self) -> Rect32 {
        match self {
            Self::All(tree) => {
                let e = tree.root().envelope();
                let [lx, ly] = e.lower();
                let [hx, hy] = e.upper();
                Rect32 { lx, ly, hx, hy }
            }
            Self::Layer(l) => l.bounds,
        }
    }

    fn query(
        self,
        bbox: Rect32,
        bounds: impl Fn(usize) -> Rect32,
    ) -> impl Iterator<Item = usize> + 'a {
        let full = union_rect(bbox, self.bounds()) == bbox;
        let tree = (!full).then(|| match self {
            Self::All(tree) => tree,
            Self::Layer(l) => l.spatial_tree(bounds),
        });
        let direct = if full { self.len() } else { 0 };
        (0..direct)
            .map(move |i| self.index(i))
            .chain(tree.into_iter().flat_map(move |tree| {
                tree.locate_in_envelope_intersecting(rect_envelope(bbox))
                    .map(|hit| hit.index)
            }))
    }
}

fn rotated_rows(rows: &[u32], offset: usize) -> impl Iterator<Item = u32> + '_ {
    let (head, tail) = rows.split_at(offset % rows.len().max(1));
    tail.iter().chain(head).copied()
}

enum MasterLayerRects {
    List(Vec<u32>),
    Tree { tree: Tree, rows: Box<[u32]> },
}

impl MasterLayerRects {
    fn len(&self) -> usize {
        match self {
            Self::List(rows) => rows.len(),
            Self::Tree { rows, .. } => rows.len(),
        }
    }

    fn query(
        &self,
        offset: usize,
        local: impl FnOnce() -> Rect32,
    ) -> impl Iterator<Item = u32> + '_ {
        let (rows, tree): (&[u32], _) = match self {
            Self::List(rows) => (rows, None),
            Self::Tree { tree, rows } => {
                let viewport = rect_envelope(local());
                // Keep exact and clipped queries on the tree; a fully visible
                // layer can start at any row without walking skipped hits.
                if offset != 0 && viewport.contains_envelope(&tree.root().envelope()) {
                    (rows, None)
                } else {
                    (&[], Some(tree.locate_in_envelope_intersecting(viewport)))
                }
            }
        };
        rotated_rows(rows, offset).chain(tree.into_iter().flatten().map(|hit| hit.index as u32))
    }
}

struct MasterIndexEntry {
    detail_local_bbox: Option<Rect32>,
    by_layer: BTreeMap<LayerId, MasterLayerRects>,
}

impl MasterIndexEntry {
    fn new(snapshot: &GeometrySnapshot, master: &MasterGeomRecord) -> Self {
        let rects = master_rects(snapshot, master);
        let mut groups = BTreeMap::<_, Vec<_>>::new();
        let mut detail_local_bbox = None;
        for (i, local) in rects.iter().enumerate() {
            let bbox = normalize_rect(local.local_rect);
            detail_local_bbox = Some(detail_local_bbox.map_or(bbox, |r| union_rect(r, bbox)));
            groups.entry(local.layer_id).or_default().push(i as u32);
        }
        let by_layer = groups
            .into_iter()
            .map(|(layer, rows)| {
                let group = if rows.len() <= LINEAR_RECT_LIMIT {
                    MasterLayerRects::List(rows)
                } else {
                    let tree = Tree::bulk_load(
                        rows.iter()
                            .map(|&i| entry(i as usize, rects[i as usize].local_rect))
                            .collect(),
                    );
                    MasterLayerRects::Tree {
                        tree,
                        rows: rows.into_boxed_slice(),
                    }
                };
                (layer, group)
            })
            .collect();
        Self {
            detail_local_bbox,
            by_layer,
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

pub(super) struct InstanceSpatialIndex {
    masters: Vec<MasterIndexEntry>,
    tree: Tree,
    by_layer: Layers,
    halos: Vec<u32>,
    zero_details: usize,
}

impl InstanceSpatialIndex {
    pub(super) fn new(s: &GeometrySnapshot) -> Self {
        let masters: Vec<_> = s
            .master_geometries()
            .iter()
            .map(|m| MasterIndexEntry::new(s, m))
            .collect();
        let mut by_layer = Layers::new();
        let mut halos = Vec::new();
        let mut zero_details = 0;
        let tree = Tree::bulk_load(
            s.instances()
                .iter()
                .enumerate()
                .map(|(i, inst)| {
                    let id = inst.master_id as usize;
                    let bounds = masters[id].world_bbox(&s.master_geometries()[id], inst);
                    if inst.has_halo != 0 {
                        halos.push(i as u32);
                    }
                    for (&layer, rows) in &masters[id].by_layer {
                        if layer == 0 {
                            zero_details += rows.len();
                        } else {
                            PlacementLayer::add(&mut by_layer, layer, i, bounds, rows.len());
                        }
                    }
                    entry(i, bounds)
                })
                .collect(),
        );
        Self {
            masters,
            tree,
            by_layer,
            halos,
            zero_details,
        }
    }

    fn bounds(&self, s: &GeometrySnapshot, i: usize) -> Rect32 {
        let inst = &s.instances()[i];
        let id = inst.master_id as usize;
        self.masters[id].world_bbox(&s.master_geometries()[id], inst)
    }

    fn source(&self, layer: LayerId, mode: PrimitiveDetailMode) -> Option<(Source<'_>, usize)> {
        if layer == 0 && self.tree.size() > 0 {
            let bodies_and_halos = self.tree.size() + self.halos.len();
            let count = match mode {
                PrimitiveDetailMode::OverviewOnly => bodies_and_halos,
                PrimitiveDetailMode::FullDetail => bodies_and_halos + self.zero_details,
            };
            Some((Source::All(&self.tree), count))
        } else if mode == PrimitiveDetailMode::FullDetail {
            self.by_layer
                .get(&layer)
                .map(|l| (Source::Layer(l), l.count))
        } else {
            None
        }
    }

    fn parts<'a>(
        &'a self,
        s: &'a GeometrySnapshot,
        layer: LayerId,
        bbox: Rect32,
        mode: PrimitiveDetailMode,
        (i, offset): (usize, usize),
        include_halo: bool,
    ) -> (usize, impl Iterator<Item = PrimitiveRef> + 'a) {
        let inst = &s.instances()[i];
        let inst_idx = i as u32;
        let body = (layer == 0).then_some(PrimitiveRef::InstanceBBox(inst_idx));
        let halo = (include_halo && layer == 0 && inst.has_halo != 0)
            .then_some(PrimitiveRef::InstanceHalo(inst_idx));
        let id = inst.master_id as usize;
        let rows = match mode {
            PrimitiveDetailMode::FullDetail => self.masters[id].by_layer.get(&layer),
            PrimitiveDetailMode::OverviewOnly => None,
        };
        let count = usize::from(body.is_some())
            + usize::from(halo.is_some())
            + rows.map_or(0, MasterLayerRects::len);
        let details = rows
            .into_iter()
            .flat_map(move |rows| {
                rows.query(offset, move || {
                    local_viewport(bbox, inst, &s.master_geometries()[id])
                })
            })
            .map(move |local_rect_idx| PrimitiveRef::InstanceDetail {
                inst_idx,
                local_rect_idx,
            });
        (count, body.into_iter().chain(halo).chain(details))
    }
}

type ViaLayers = BTreeMap<LayerId, Vec<u32>>;

pub(super) struct ViaSpatialIndex {
    masters: Vec<ViaLayers>,
    by_layer: Layers,
}

impl Instancing {
    pub(crate) fn is_ready(&self, layer: LayerId) -> bool {
        self.wires.is_ready(layer)
            && [&self.instances.by_layer, &self.vias.by_layer]
                .iter()
                .all(|layers| layers.get(&layer).is_none_or(|l| l.tree.get().is_some()))
    }

    pub(crate) fn prewarm(&self, s: &GeometrySnapshot, layer: LayerId) {
        self.wires.prewarm(s.wires(), layer);
        if let Some(l) = self.instances.by_layer.get(&layer) {
            l.spatial_tree(|i| self.instances.bounds(s, i));
        }
        if let Some(l) = self.vias.by_layer.get(&layer) {
            l.spatial_tree(|i| ViaSpatialIndex::bounds(s, i));
        }
    }

    pub(super) fn placement_bounds(&self) -> impl Iterator<Item = Rect32> + '_ {
        let all = Source::All(&self.instances.tree);
        (all.len() != 0)
            .then(|| all.bounds())
            .into_iter()
            .chain(self.vias.by_layer.values().map(|l| l.bounds))
    }

    pub(super) fn static_placement_bytes(&self) -> usize {
        let mut bytes = tree_storage_bytes(self.instances.tree.root())
            + self.instances.halos.capacity() * size_of::<u32>()
            + self.instances.masters.capacity() * size_of::<MasterIndexEntry>()
            + self.vias.masters.capacity() * size_of::<ViaLayers>();
        for m in &self.instances.masters {
            bytes += m.by_layer.len() * size_of::<(LayerId, MasterLayerRects)>();
            for rows in m.by_layer.values() {
                bytes += match rows {
                    MasterLayerRects::List(v) => v.capacity() * size_of::<u32>(),
                    MasterLayerRects::Tree { tree, rows } => {
                        tree_storage_bytes(tree.root()) + size_of_val(rows.as_ref())
                    }
                };
            }
        }
        for m in &self.vias.masters {
            bytes += m.len() * size_of::<(LayerId, Vec<u32>)>();
            bytes += m
                .values()
                .map(|v| v.capacity() * size_of::<u32>())
                .sum::<usize>();
        }
        bytes
    }

    pub(super) fn placement_layer_bytes(&self) -> usize {
        self.instances
            .by_layer
            .values()
            .chain(self.vias.by_layer.values())
            .map(|l| {
                size_of::<(LayerId, PlacementLayer)>()
                    + l.indices.capacity() * size_of::<u32>()
                    + l.tree.get().map_or(0, |t| tree_storage_bytes(t.root()))
            })
            .sum()
    }
}

impl ViaSpatialIndex {
    pub(super) fn new(s: &GeometrySnapshot) -> Self {
        let masters: Vec<_> = s
            .via_geometries()
            .iter()
            .map(|m| {
                let mut groups = ViaLayers::new();
                for (i, local) in via_rects(s, m).iter().enumerate() {
                    groups.entry(local.layer_id).or_default().push(i as u32);
                }
                groups
            })
            .collect();
        let mut by_layer = Layers::new();
        for (i, via) in s.via_instances().iter().enumerate() {
            let bounds = Self::bounds(s, i);
            for (&layer, rows) in &masters[via.via_master_id as usize] {
                PlacementLayer::add(&mut by_layer, layer, i, bounds, rows.len());
            }
        }
        Self { masters, by_layer }
    }

    fn bounds(s: &GeometrySnapshot, i: usize) -> Rect32 {
        let via = &s.via_instances()[i];
        via.world_bbox(&s.via_geometries()[via.via_master_id as usize])
    }

    fn parts(
        &self,
        s: &GeometrySnapshot,
        layer: LayerId,
        (i, offset): (usize, usize),
    ) -> (usize, impl Iterator<Item = PrimitiveRef> + '_) {
        let id = s.via_instances()[i].via_master_id as usize;
        let rows = &self.masters[id][&layer];
        let parts = rotated_rows(rows, offset).map(move |local_rect_idx| PrimitiveRef::ViaPart {
            via_idx: i as u32,
            local_rect_idx,
        });
        (rows.len(), parts)
    }
}
