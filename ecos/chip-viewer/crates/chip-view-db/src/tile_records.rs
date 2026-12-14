//! Snapshot-local, lazy layer bins for repeated fixed-grid rectangle queries.
//! A tile needs only record ordinals. Building a full spatial tree with a
//! second copy of every envelope is expensive on dense layers.
use super::{ChipViewDb, LayerIndices, Rect32, ShapeRecord};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, OnceLock};

pub struct TileRecordIndex {
    db: Arc<ChipViewDb>,
    size: i32,
    layers: BTreeMap<u16, OnceLock<Bins>>,
}

#[derive(Default)]
struct Bins {
    tiles: HashMap<(i32, i32), Vec<u32>>,
    spanning: Vec<u32>,
}

impl TileRecordIndex {
    /// Each layer is indexed on its first tile query and shared across callers.
    pub fn new(db: Arc<ChipViewDb>, size: i32) -> Self {
        let layers = db
            .layer_index
            .by_layer
            .keys()
            .map(|&layer| (layer, OnceLock::new()))
            .collect();
        Self { db, size, layers }
    }

    /// Returns the same (ShapeId, record index) order as window queries.
    pub fn query(&self, layer: u16, bounds: Rect32) -> Arc<[usize]> {
        let Some(bins) = self.layers.get(&layer) else {
            return Arc::from([]);
        };
        let indices = &self.db.layer_index.by_layer[&layer];
        let size = self.size;
        if size <= 0
            || bounds.lx.rem_euclid(size) != 0
            || bounds.ly.rem_euclid(size) != 0
            || bounds.lx.checked_add(size) != Some(bounds.hx)
            || bounds.ly.checked_add(size) != Some(bounds.hy)
            || matches!(indices, LayerIndices::Wide(_))
        {
            return self.db.query_cached_layer_record_indices(layer, bounds);
        }
        let shapes = self.db.snapshot.shapes();
        let bins = bins.get_or_init(|| Bins::build(shapes, indices, size));
        bins.query(shapes, bounds, size)
    }
}

impl Bins {
    fn build(shapes: &[ShapeRecord], indices: &LayerIndices, size: i32) -> Self {
        let mut bins = Self::default();
        for i in indices.iter() {
            let b = shapes[i].bbox;
            // Rect32 intersections are inclusive on both sides of a seam.
            let x0 = b.lx.saturating_sub(1).div_euclid(size);
            let y0 = b.ly.saturating_sub(1).div_euclid(size);
            let x1 = b.hx.div_euclid(size);
            let y1 = b.hy.div_euclid(size);
            // Keep long wires and die-sized objects once, regardless of span.
            if x1 > x0.saturating_add(1) || y1 > y0.saturating_add(1) {
                bins.spanning.push(i as u32);
            } else {
                for x in x0..=x1 {
                    for y in y0..=y1 {
                        bins.tiles.entry((x, y)).or_default().push(i as u32);
                    }
                }
            }
        }
        for records in bins.tiles.values_mut() {
            records.shrink_to_fit();
        }
        bins
    }

    fn query(&self, shapes: &[ShapeRecord], bounds: Rect32, size: i32) -> Arc<[usize]> {
        let key = (bounds.lx / size, bounds.ly / size);
        let mut hits: Vec<_> = self
            .tiles
            .get(&key)
            .into_iter()
            .flatten()
            .chain(&self.spanning)
            .map(|&i| i as usize)
            .filter(|&i| shapes[i].bbox.intersects(bounds))
            .collect();
        hits.sort_unstable_by_key(|&i| (shapes[i].id, i));
        hits.into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{LayerShapeIndex, ShapeState};

    #[test]
    fn bins_match_window_order_on_seams_and_long_wires() {
        let shapes: Vec<_> = [(-50, 50), (-10, 0), (0, 10), (10, 10), (-1, 1), (2, 3)]
            .into_iter()
            .enumerate()
            .map(|(i, (lx, hx))| ShapeRecord {
                id: (5 - i as u64) / 2,
                bbox: Rect32 {
                    lx,
                    hx,
                    ly: 0,
                    hy: 10,
                },
                state: ShapeState::Alive as u8,
                ..Default::default()
            })
            .collect();
        let layers = LayerShapeIndex::from_shapes(&shapes);
        let bins = Bins::build(&shapes, &layers.by_layer[&0], 10);
        for lx in [-20, -10, 0, 10, 20] {
            for ly in [-10, 0, 10, 20] {
                let bounds = Rect32 {
                    lx,
                    ly,
                    hx: lx + 10,
                    hy: ly + 10,
                };
                let mut expected = layers.query_layer_intersect_indices(&shapes, 0, bounds);
                expected.sort_unstable_by_key(|&i| (shapes[i].id, i));
                assert_eq!(&*bins.query(&shapes, bounds, 10), expected);
            }
        }
    }
}
