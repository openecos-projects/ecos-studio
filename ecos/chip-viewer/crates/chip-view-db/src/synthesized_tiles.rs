//! Streaming equivalent of GeometryTilePyramid::build_summaries_only. No
//! persistent list of expanded shapes or shape-to-tile memberships is needed.
use std::collections::{BTreeMap, HashMap};

use chipgeom_format::{
    transform_instance_rect, transform_via_rect, GeometryViewTileRecord as Tile, LayerId, Rect32,
    ShapeState,
};
use chipgeom_reader::GeometrySnapshot;

use crate::instancing::{master_rects, via_rects, Instancing};
use crate::{normalize_rect, union_rect, ViewTileIndex};

const BASE_TILE_SIZE: i32 = 4096;
const LOD_LEVEL_COUNT: u8 = 4;
const MAX_TILE_REFS_PER_SHAPE: i64 = 64;

type Key = (u8, LayerId, i32, i32);

#[derive(Default)]
struct Pyramid {
    normal: HashMap<Key, Tile>,
    large: Vec<Tile>,
}

fn single_tile(b: Rect32) -> bool {
    b.lx.div_euclid(BASE_TILE_SIZE) == b.hx.div_euclid(BASE_TILE_SIZE)
        && b.ly.div_euclid(BASE_TILE_SIZE) == b.hy.div_euclid(BASE_TILE_SIZE)
}

impl Pyramid {
    fn add(&mut self, layer_id: LayerId, bbox: Rect32, count: u32) {
        let bbox = normalize_rect(bbox);
        for lod_level in 0..LOD_LEVEL_COUNT {
            let size = BASE_TILE_SIZE << lod_level;
            let (x0, y0) = (bbox.lx.div_euclid(size), bbox.ly.div_euclid(size));
            let (x1, y1) = (bbox.hx.div_euclid(size), bbox.hy.div_euclid(size));
            let span = i64::from(x1 - x0 + 1) * i64::from(y1 - y0 + 1);
            let tile = Tile {
                lod_level,
                layer_id,
                tile_x: x0,
                tile_y: y0,
                bbox,
                shape_count: count,
                ..Default::default()
            };
            if span > MAX_TILE_REFS_PER_SHAPE {
                // Large shapes never merge, even with an identical lower-left key.
                self.large.push(tile);
                continue;
            }
            for tile_x in x0..=x1 {
                for tile_y in y0..=y1 {
                    self.normal
                        .entry((lod_level, layer_id, tile_x, tile_y))
                        .and_modify(|t| {
                            t.bbox = union_rect(t.bbox, bbox);
                            t.shape_count = t.shape_count.wrapping_add(count);
                        })
                        .or_insert(Tile {
                            tile_x,
                            tile_y,
                            ..tile
                        });
                }
            }
        }
    }

    fn finish(self) -> Vec<Tile> {
        let mut tiles = Vec::with_capacity(self.normal.len() + self.large.len());
        tiles.extend(self.normal.into_values());
        tiles.extend(self.large);
        tiles.sort_unstable_by_key(|t| {
            (
                t.lod_level,
                t.layer_id,
                t.tile_x,
                t.tile_y,
                t.bbox.lx,
                t.bbox.ly,
                t.bbox.hx,
                t.bbox.hy,
                t.shape_count,
            )
        });
        tiles
    }
}

/// Per-layer union and offsets, shared across all placements of a template.
struct LayerGroup {
    layer: LayerId,
    bbox: Rect32,
    offsets: Vec<usize>,
}

fn groups(rects: impl Iterator<Item = (LayerId, Rect32)>) -> Vec<LayerGroup> {
    let mut groups = BTreeMap::new();
    for (i, (layer, rect)) in rects.enumerate() {
        let bbox = normalize_rect(rect);
        let g = groups.entry(layer).or_insert_with(|| LayerGroup {
            layer,
            bbox,
            offsets: Vec::new(),
        });
        g.bbox = union_rect(g.bbox, bbox);
        g.offsets.push(i);
    }
    groups.into_values().collect()
}

impl Instancing {
    pub fn view_tiles(&self, s: &GeometrySnapshot) -> &(Vec<Tile>, ViewTileIndex) {
        self.synthesized_view_tiles.get_or_init(|| {
            let tiles = self.build_tiles(s);
            let index = ViewTileIndex::from_tiles(&tiles);
            (tiles, index)
        })
    }

    fn build_tiles(&self, s: &GeometrySnapshot) -> Vec<Tile> {
        let mut pyramid = Pyramid::default();
        for shape in s.shapes() {
            if shape.id != 0 && shape.state == ShapeState::Alive as u8 {
                pyramid.add(shape.layer_id, shape.bbox, 1);
            }
        }
        for wire in s.wires() {
            pyramid.add(wire.layer_id, wire.rect, 1);
        }
        let masters: Vec<_> = s
            .master_geometries()
            .iter()
            .map(|m| {
                groups(
                    master_rects(s, m)
                        .iter()
                        .map(|r| (r.layer_id, r.local_rect)),
                )
            })
            .collect();
        for inst in s.instances() {
            pyramid.add(0, inst.bbox, 1);
            if inst.has_halo != 0 {
                pyramid.add(0, inst.halo_bbox, 1);
            }
            let id = inst.master_id as usize;
            let m = &s.master_geometries()[id];
            let place = |rect| {
                transform_instance_rect(rect, inst.x, inst.y, m.width, m.height, inst.orient)
            };
            for group in &masters[id] {
                let bbox = place(group.bbox);
                // One base tile implies one tile at every coarser LOD. Otherwise
                // even a small cell can straddle a boundary; count exact rects.
                if group.offsets.len() == 1 || single_tile(bbox) {
                    pyramid.add(group.layer, bbox, group.offsets.len() as u32);
                } else {
                    let rects = master_rects(s, m);
                    for &i in &group.offsets {
                        pyramid.add(group.layer, place(rects[i].local_rect), 1);
                    }
                }
            }
        }
        let vias: Vec<_> = s
            .via_geometries()
            .iter()
            .map(|m| groups(via_rects(s, m).iter().map(|r| (r.layer_id, r.local_rect))))
            .collect();
        for via in s.via_instances() {
            let id = via.via_master_id as usize;
            let master = &s.via_geometries()[id];
            let world_bbox = via.world_bbox(master);
            let fits = single_tile(world_bbox);
            let place = |rect| transform_via_rect(rect, via.x, via.y, via.orient);
            for group in &vias[id] {
                // world_bbox bounds all parts. Keep the actual per-layer extent
                // so a narrow cut never inherits the metal enclosure's coverage.
                let bbox = if group.bbox == master.local_bbox {
                    world_bbox
                } else {
                    place(group.bbox)
                };
                if fits || group.offsets.len() == 1 || single_tile(bbox) {
                    pyramid.add(group.layer, bbox, group.offsets.len() as u32);
                } else {
                    let rects = via_rects(s, master);
                    for &i in &group.offsets {
                        pyramid.add(group.layer, place(rects[i].local_rect), 1);
                    }
                }
            }
        }
        for line in &self.grids.lines {
            pyramid.add(line.layer_id, line.bbox(), 1);
        }
        pyramid.finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inclusive_floor_span_switches_to_independent_large_records_above_64() {
        let mut pyramid = Pyramid::default();
        let normal = Rect32 {
            lx: -1,
            ly: 0,
            hx: 62 * 4096,
            hy: 1,
        };
        let large = Rect32 {
            hx: 63 * 4096,
            ..normal
        };
        for _ in 0..2 {
            pyramid.add(1, normal, 1);
            pyramid.add(1, large, 1);
        }
        let tiles = pyramid.finish();
        let base: Vec<_> = tiles
            .iter()
            .filter(|t| t.lod_level == 0)
            .map(|t| (t.tile_x, t.bbox, t.shape_count))
            .collect();
        assert_eq!(base.len(), 66);
        assert_eq!(
            &base[..3],
            &[(-1, normal, 2), (-1, large, 1), (-1, large, 1)]
        );
        assert_eq!(base.last(), Some(&(62, normal, 2)));
        assert!(tiles
            .iter()
            .filter(|t| t.lod_level > 0)
            .all(|t| t.shape_count == 4 && t.bbox == large));
    }
}
