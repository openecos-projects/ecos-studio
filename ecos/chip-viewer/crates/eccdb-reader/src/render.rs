// SPDX-License-Identifier: MulanPSL-2.0

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};

use eccdb_format::{
    BinaryV3ChunkType, PointPod, RectPod, RenderLayerDirectoryEntry, RenderLayerHeader,
    RenderOwnerPod, RenderShapePod,
};
use rstar::{Envelope, RTree, RTreeNode, RTreeObject, AABB};

use crate::{table::header, EccdbError, EccdbFile, PodTableView, Result};

type ShapeEnvelope = AABB<[i64; 2]>;
#[derive(Debug)]
struct IndexedShape {
    bbox: ShapeEnvelope,
    index: u32,
}

impl RTreeObject for IndexedShape {
    type Envelope = ShapeEnvelope;

    fn envelope(&self) -> ShapeEnvelope {
        self.bbox
    }
}

type ShapeTree = RTree<IndexedShape>;

const CANCEL_INTERVAL: usize = 4096;

/// Per-layer render data with slice-local indices and a lazily built spatial index.
#[derive(Debug)]
pub struct RenderLayer<'a> {
    pub directory: &'a RenderLayerDirectoryEntry,
    pub shapes: PodTableView<'a, RenderShapePod>,
    tree: OnceLock<ShapeTree>,
    build: Mutex<()>,
}

#[derive(Debug)]
pub struct RenderView<'a> {
    layers: Vec<RenderLayer<'a>>,
    pub points: PodTableView<'a, PointPod>,
    pub owners: PodTableView<'a, RenderOwnerPod>,
}

impl EccdbFile {
    /// First access verifies the render chunk CRC. Directory setup takes O(layers)
    /// and does not decode or inspect individual shapes.
    pub fn render(&self) -> Result<RenderView<'_>> {
        let bytes = self.raw_chunk(BinaryV3ChunkType::RenderLayerShapesPod)?;
        let head = header::<RenderLayerHeader>(bytes)?;
        let directory = PodTableView::<RenderLayerDirectoryEntry>::new(bytes, head.layers)?;
        let shapes = PodTableView::<RenderShapePod>::new(bytes, head.shapes)?;
        let mut layers = Vec::with_capacity(directory.len());
        let mut next = 0u32;
        let mut previous_id = None;
        for entry in directory.iter() {
            if entry.record_offset != u64::from(next) * shapes.stride() as u64
                || previous_id.is_some_and(|id| id >= entry.layer_id)
                || !valid(entry.layer_bbox)
            {
                return Err(EccdbError::MalformedTable("render layer directory"));
            }
            layers.push(RenderLayer {
                directory: entry,
                shapes: shapes.subrange(next, entry.shape_count)?,
                tree: OnceLock::new(),
                build: Mutex::new(()),
            });
            next = next
                .checked_add(entry.shape_count)
                .ok_or(EccdbError::MalformedTable("render shape count"))?;
            previous_id = Some(entry.layer_id);
        }
        if next as usize != shapes.len() {
            return Err(EccdbError::MalformedTable(
                "render layers do not cover shape table",
            ));
        }
        Ok(RenderView {
            layers,
            points: PodTableView::new(bytes, head.points)?,
            owners: PodTableView::new(bytes, head.owners)?,
        })
    }
}

impl<'a> RenderView<'a> {
    pub fn layers(&self) -> &[RenderLayer<'a>] {
        &self.layers
    }

    pub fn layer(&self, layer_id: u32) -> Option<&RenderLayer<'a>> {
        self.layers
            .binary_search_by_key(&layer_id, |layer| layer.directory.layer_id)
            .ok()
            .map(|index| &self.layers[index])
    }

    pub fn trees_built(&self) -> usize {
        self.layers
            .iter()
            .filter(|layer| layer.tree.get().is_some())
            .count()
    }

    /// Returns deterministic layer-local preview indices, testing at most
    /// `max_candidates` evenly spaced strata in the layer's Morton order.
    pub fn query_layer_sample(
        &self,
        layer_id: u32,
        rect: RectPod,
        max_candidates: usize,
    ) -> Vec<u32> {
        let Some(layer) = self.layer(layer_id) else {
            return Vec::new();
        };
        if !valid(rect) || !intersects(rect, layer.directory.layer_bbox) {
            return Vec::new();
        }
        let size = layer.shapes.len() as u64;
        let candidates = size.min(max_candidates as u64);
        (0..candidates)
            .filter_map(|i| {
                let first = i * size / candidates;
                let last = (i + 1) * size / candidates;
                let index = first + (last - first) / 2;
                let shape = layer
                    .shapes
                    .get(index as usize)
                    .expect("validated layer range");
                (valid(shape.bbox) && intersects(rect, shape.bbox)).then_some(index as u32)
            })
            .collect()
    }

    /// Returns up to `budget` intersecting layer-local shape indices.
    /// A cancelled query returns the prefix gathered so far. Cancellation is
    /// checked during index preparation and traversal. The bulk-load sort itself
    /// runs to completion once it starts.
    pub fn query_layer_prefix(
        &self,
        layer_id: u32,
        rect: RectPod,
        budget: usize,
        cancel: &AtomicBool,
    ) -> Vec<u32> {
        let Some(layer) = self.layer(layer_id) else {
            return Vec::new();
        };
        if budget == 0
            || cancel.load(Ordering::Relaxed)
            || !valid(rect)
            || !intersects(rect, layer.directory.layer_bbox)
        {
            return Vec::new();
        }
        let mut hits = Vec::new();
        if contains(rect, layer.directory.layer_bbox) {
            for i in 0..budget.min(layer.shapes.len()) {
                if cancelled_at(cancel, i) {
                    break;
                }
                hits.push(i as u32);
            }
        } else if let Some(tree) = layer.tree(cancel) {
            let mut query = TreeQuery {
                rect: envelope(rect),
                budget,
                cancel,
                visited: 0,
                hits: &mut hits,
            };
            query.visit(tree.root().children());
        }
        hits
    }

    /// Points for a line or polygon in the render projection.
    pub fn shape_points(
        &self,
        shape: &RenderShapePod,
    ) -> Result<Option<PodTableView<'a, PointPod>>> {
        if !matches!(shape.kind(), 1 | 3) {
            return Ok(None);
        }
        self.points
            .subrange(
                shape.payload_or_aux as u32,
                (shape.payload_or_aux >> 32) as u32,
            )
            .map(Some)
    }
}

impl RenderLayer<'_> {
    fn tree(&self, cancel: &AtomicBool) -> Option<&ShapeTree> {
        if let Some(tree) = self.tree.get() {
            return Some(tree);
        }
        let _build = self.build.lock().expect("R-tree build lock poisoned");
        if let Some(tree) = self.tree.get() {
            return Some(tree);
        }
        if cancel.load(Ordering::Relaxed) {
            return None;
        }
        let mut indexed = Vec::with_capacity(self.shapes.len());
        for (i, shape) in self.shapes.iter().enumerate() {
            if cancelled_at(cancel, i) {
                return None;
            }
            if valid(shape.bbox) {
                indexed.push(IndexedShape {
                    bbox: envelope(shape.bbox),
                    index: i as u32,
                });
            }
        }
        Some(self.tree.get_or_init(|| RTree::bulk_load(indexed)))
    }
}

struct TreeQuery<'a> {
    rect: ShapeEnvelope,
    budget: usize,
    cancel: &'a AtomicBool,
    visited: usize,
    hits: &'a mut Vec<u32>,
}

impl TreeQuery<'_> {
    fn visit(&mut self, nodes: &[RTreeNode<IndexedShape>]) -> bool {
        for node in nodes {
            if self.hits.len() == self.budget || cancelled_at(self.cancel, self.visited) {
                return false;
            }
            self.visited += 1;
            if node.envelope().intersects(&self.rect) {
                match node {
                    RTreeNode::Leaf(shape) => self.hits.push(shape.index),
                    RTreeNode::Parent(parent) if !self.visit(parent.children()) => return false,
                    RTreeNode::Parent(_) => {}
                }
            }
        }
        true
    }
}

fn cancelled_at(cancel: &AtomicBool, index: usize) -> bool {
    index.is_multiple_of(CANCEL_INTERVAL) && cancel.load(Ordering::Relaxed)
}

fn valid(rect: RectPod) -> bool {
    rect.xl <= rect.xh && rect.yl <= rect.yh
}

fn intersects(a: RectPod, b: RectPod) -> bool {
    a.xl <= b.xh && a.xh >= b.xl && a.yl <= b.yh && a.yh >= b.yl
}

fn contains(outer: RectPod, inner: RectPod) -> bool {
    outer.xl <= inner.xl && outer.yl <= inner.yl && outer.xh >= inner.xh && outer.yh >= inner.yh
}

fn envelope(rect: RectPod) -> ShapeEnvelope {
    // Bulk loading and envelope intersection are exact across the i32 DBU range.
    AABB::from_corners(
        [rect.xl.into(), rect.yl.into()],
        [rect.xh.into(), rect.yh.into()],
    )
}
