//! Spatial index of the current revision, including swept motion bounds.
use crate::replay::motion::Motion;
use chip_view_backend::replay_spatial::{
    build_replay_spatial, ReplayPaintGeometry, ReplayPaintPass, ReplayPaintVisitor, ReplayPick2d,
    ReplaySpatialBounds, ReplaySpatialIndex,
};
use chipgeom_format::replay::{Object, Scene};
use std::sync::Arc;

fn paint_pass(kind: &str) -> ReplayPaintPass {
    match kind {
        "row" | "track_grid" | "gcell_grid" => ReplayPaintPass::Floorplan,
        "instance" | "macro" => ReplayPaintPass::Placement,
        "wire" | "via" | "route" | "route_patch" | "guide" | "fill" => ReplayPaintPass::Routing,
        // Keep power straps visible where dense signal routing crosses them.
        "pdn" => ReplayPaintPass::PowerRouting,
        "die" | "core" | "pin" | "access_point" | "access_candidate" => ReplayPaintPass::Markers,
        _ => ReplayPaintPass::Constraints,
    }
}

pub(super) fn paint_geometry(object: &Object) -> ReplayPaintGeometry {
    let mut geometry = ReplayPaintGeometry {
        bbox: object.bbox,
        ..Default::default()
    };
    if let Some(segment) = object.attributes.get("segment") {
        let point = |key: &str| -> Option<[i64; 2]> {
            let values = segment.get(key)?.as_array()?;
            Some([values.first()?.as_i64()?, values.get(1)?.as_i64()?])
        };
        if let (Some([x1, y1]), Some([x2, y2])) = (point("begin"), point("end")) {
            geometry.segment = [x1, y1, x2, y2];
            geometry.width = segment["width"].as_f64().unwrap_or_default() as f32;
            geometry.has_segment = true;
        }
    }
    geometry
}

struct Entry {
    id: String,
    object: Arc<Object>,
}
pub struct SceneIndex {
    entries: Vec<Entry>,
    tree: ReplaySpatialIndex,
}

impl Default for SceneIndex {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
            tree: ReplaySpatialIndex::null(),
        }
    }
}

impl SceneIndex {
    pub fn build(scene: &Scene, motion: &Motion) -> Self {
        let mut entries = Vec::with_capacity(scene.objects.len());
        let bounds = scene
            .objects
            .iter()
            .filter_map(|(id, object)| {
                if object
                    .attributes
                    .get("placed")
                    .and_then(serde_json::Value::as_bool)
                    == Some(false)
                {
                    return None;
                }
                let a = object.bbox;
                let b = motion.start_bounds(id).unwrap_or(a);
                let slot = entries.len();
                let has_routing_layer = matches!(super::layer_focus::class(object), 2 | 3);
                entries.push(Entry {
                    id: id.clone(),
                    object: object.clone(),
                });
                Some(ReplaySpatialBounds {
                    envelope: [
                        a[0].min(b[0]),
                        a[1].min(b[1]),
                        a[2].max(b[2]),
                        a[3].max(b[3]),
                    ],
                    paint_pass: paint_pass(&object.kind),
                    routing_layer: if has_routing_layer {
                        object.layer.clone()
                    } else {
                        String::new()
                    },
                    has_routing_layer,
                    geometry: ReplayPaintGeometry {
                        slot,
                        ..paint_geometry(object)
                    },
                    paintable: !matches!(
                        object.kind.as_str(),
                        "route_congestion" | "route_violation" | "route_region"
                    ),
                    track_grid: object.kind == "track_grid",
                    pickable: matches!(
                        object.kind.as_str(),
                        "instance" | "macro" | "wire" | "via" | "pin"
                    ),
                })
            })
            .collect::<Vec<_>>();
        Self {
            entries,
            tree: build_replay_spatial(&bounds),
        }
    }
    pub fn pick(
        &self,
        point: [i64; 2],
        visible_bounds: &impl Fn(&str, &Object) -> Option<[i64; 4]>,
    ) -> Option<&str> {
        let slot = self.tree.as_ref()?.pick(
            &point,
            &ReplayPick2d {
                bounds: &|slot| {
                    let entry = &self.entries[slot];
                    visible_bounds(&entry.id, &entry.object)
                        .map(|bounds| (bounds, entry.object.bbox))
                },
            },
        );
        self.entries.get(slot).map(|entry| entry.id.as_str())
    }

    pub fn routing_layer_bounds(
        &self,
        bounds: [i64; 4],
        layers: &chip_view_backend::replay_spatial::ReplayLayerCatalog,
        numeric: u16,
        limit: usize,
    ) -> (impl Iterator<Item = [i64; 4]> + '_, bool) {
        let result = self
            .tree
            .as_ref()
            .zip(layers.as_ref())
            .map(|(tree, layers)| tree.intersecting_layer(&bounds, layers, numeric, limit));
        let truncated = result.as_ref().is_some_and(|hits| hits.truncated);
        (
            result
                .into_iter()
                .flat_map(|hits| hits.slots)
                .map(|slot| self.entries[slot].object.bbox),
            truncated,
        )
    }

    pub fn visit_paint(
        &self,
        bounds: [i64; 4],
        show_tracks: bool,
        mut visit: impl FnMut(&str, &Arc<Object>, &ReplayPaintGeometry),
    ) {
        if let Some(tree) = self.tree.as_ref() {
            tree.visit_paint(
                &bounds,
                show_tracks,
                &mut ReplayPaintVisitor {
                    visit: &mut |batch| {
                        for geometry in batch {
                            let entry = &self.entries[geometry.slot];
                            visit(&entry.id, &entry.object, geometry);
                        }
                    },
                },
            );
        }
    }

    #[cfg(test)]
    pub fn visible(&self, bounds: [i64; 4]) -> impl Iterator<Item = (&str, &Arc<Object>)> {
        self.tree
            .as_ref()
            .map(|tree| tree.intersecting(&bounds))
            .unwrap_or_default()
            .into_iter()
            .map(|slot| {
                let entry = &self.entries[slot];
                (entry.id.as_str(), &entry.object)
            })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn overlapping_geometry_uses_the_same_paint_order_in_wide_and_close_views() {
        let mut objects: std::collections::BTreeMap<String, Arc<Object>> =
            serde_json::from_value(json!({
                "a-wire": {"kind":"wire","bbox":[0,1,10,2]},
                "b-wire": {"kind":"wire","bbox":[0,1,10,2]},
                "c-blockage": {"kind":"blockage","bbox":[0,0,10,10]},
                "d-macro": {"kind":"macro","bbox":[0,0,10,10]},
                "e-row": {"kind":"row","bbox":[0,0,10,10]},
                "f-pin": {"kind":"pin","bbox":[0,1,10,2]},
                "g-pdn": {"kind":"pdn","bbox":[0,1,10,2]}
            }))
            .unwrap();
        for i in 0..128 {
            objects.insert(
                format!("offscreen:{i}"),
                Arc::new(
                    serde_json::from_value(json!({
                        "kind":"wire","bbox":[100 + 20 * i,0,105 + 20 * i,10]
                    }))
                    .unwrap(),
                ),
            );
        }
        let scene = Scene {
            objects: objects.into(),
            ..Default::default()
        };
        let index = SceneIndex::build(&scene, &Motion::default());
        for view in [[0, 1, 5, 2], [0, 0, 3000, 20]] {
            let order: Vec<_> = index
                .visible(view)
                .map(|(id, _)| id)
                .filter(|id| !id.starts_with("offscreen:"))
                .collect();
            assert_eq!(
                order,
                [
                    "e-row",
                    "d-macro",
                    "c-blockage",
                    "a-wire",
                    "b-wire",
                    "g-pdn",
                    "f-pin"
                ]
            );
        }
    }

    #[test]
    fn compact_slots_keep_objects_and_swept_bounds_after_tree_partitioning() {
        let mut objects = std::collections::BTreeMap::new();
        for i in 0..33 {
            let x = if i == 0 { 0 } else { 1000 + i * 50 };
            objects.insert(
                format!("cell:{i}"),
                serde_json::from_value(json!({
                    "kind":"instance","bbox":[x,0,x+10,10]
                }))
                .unwrap(),
            );
        }
        let before = Scene {
            objects: objects.into(),
            revision: Some(0),
            ..Default::default()
        };
        let mut after = before.clone();
        Arc::make_mut(Arc::make_mut(&mut after.objects).get_mut("cell:0").unwrap()).bbox =
            [100, 0, 110, 10];
        after.revision = Some(1);
        let frames = (0..2)
            .map(|i| {
                serde_json::from_value(json!({
                    "sequence":i,"elapsed_ns":i,"phase":"pre_optimizer_step","subflow":"place",
                    "state_domain":"algorithm_state","path":"f","checkpoint":false
                }))
                .unwrap()
            })
            .collect::<Vec<_>>();
        let mut motion = Motion::default();
        motion.begin(&before, &after, &frames);
        motion.set_progress(0.8);
        let index = SceneIndex::build(&after, &motion);
        assert_eq!(index.visible([0, 0, 10, 10]).count(), 1);
        assert_eq!(
            index
                .visible([50, 0, 60, 10])
                .map(|(id, _)| id)
                .collect::<Vec<_>>(),
            vec!["cell:0"]
        );
        for i in 1..33 {
            let x = 1000 + i * 50;
            let visible = index.visible([x, 0, x + 10, 10]).collect::<Vec<_>>();
            assert_eq!(visible.len(), 1);
            assert_eq!(visible[0].0, format!("cell:{i}"));
            assert!(Arc::ptr_eq(visible[0].1, &after.objects[visible[0].0]));
        }
    }

    #[test]
    fn spatial_queries_preserve_signed_coordinates_at_both_ends_of_dbu_range() {
        let scene = Scene {
            objects: serde_json::from_value(json!({
                "low":{"kind":"instance","bbox":[i64::MIN,0,i64::MIN + 3,10]},
                "high":{"kind":"instance","bbox":[i64::MAX - 3,0,i64::MAX,10]}
            }))
            .unwrap(),
            ..Default::default()
        };
        let index = SceneIndex::build(&scene, &Motion::default());
        assert_eq!(
            index.visible([i64::MIN, 0, i64::MIN, 10]).next().unwrap().0,
            "low"
        );
        assert_eq!(
            index.visible([i64::MAX, 0, i64::MAX, 10]).next().unwrap().0,
            "high"
        );
        assert_eq!(
            index.visible([i64::MAX - 4, 0, i64::MAX - 4, 10]).count(),
            0
        );
    }

    #[test]
    fn picking_rejects_hidden_and_excluded_objects_then_compares_exact_area() {
        let scene = Scene {
            objects: serde_json::from_value(json!({
                "die":{"kind":"die","bbox":[-10,-10,10,10]},
                "hidden":{"kind":"pin","bbox":[0,0,0,0]},
                "large":{"kind":"macro","bbox":[i64::MIN,i64::MIN,i64::MAX,i64::MAX]},
                "slightly-smaller":{"kind":"instance","bbox":[i64::MIN,i64::MIN,i64::MAX - 1,i64::MAX]},
                "unplaced":{"kind":"instance","bbox":[0,0,0,0],"placed":false}
            })).unwrap(),
            ..Default::default()
        };
        let index = SceneIndex::build(&scene, &Motion::default());
        let result = index.pick([0, 0], &|id, object| {
            (id != "hidden").then_some(object.bbox)
        });
        assert_eq!(result, Some("slightly-smaller"));
        assert_eq!(index.pick([0, 0], &|_, _| None), None);
        assert_eq!(
            index.pick([0, 0], &|id, object| {
                Some(if id == "slightly-smaller" {
                    [1, 1, 2, 2]
                } else {
                    object.bbox
                })
            }),
            Some("hidden")
        );
    }

    #[test]
    fn drc_projection_filters_routing_by_layer_before_enforcing_its_budget() {
        let scene = Scene {
            objects: serde_json::from_value(json!({
                "a-wire":{"kind":"wire","layer":"m1","bbox":[2,0,3,10]},
                "b-pdn":{"kind":"pdn","layer":"007","bbox":[3,0,4,10]},
                "c-via":{"kind":"via","layer":"M1","bbox":[4,0,5,10]},
                "d-wrong":{"kind":"wire","layer":"M2","bbox":[5,0,6,10]},
                "e-fill":{"kind":"fill","layer":"M1","bbox":[6,0,7,10]},
                "f-offscreen":{"kind":"wire","layer":"M1","bbox":[30,0,40,10]}
            }))
            .unwrap(),
            ..Default::default()
        };
        let index = SceneIndex::build(&scene, &Motion::default());
        let view = [0, 0, 10, 10];
        let layers = super::super::layer_focus::layer_catalog([("M1", 7), ("M2", 8)]);
        let query = |limit| {
            let (bounds, truncated) = index.routing_layer_bounds(view, &layers, 7, limit);
            (bounds.collect::<Vec<_>>(), truncated)
        };
        assert_eq!(query(2), (vec![[3, 0, 4, 10], [2, 0, 3, 10]], true));
        assert_eq!(
            query(3),
            (vec![[3, 0, 4, 10], [2, 0, 3, 10], [4, 0, 5, 10]], false)
        );
        assert_eq!(query(0), (vec![], true));
    }

    #[test]
    fn paint_batches_keep_viewport_order_and_filter_overlay_only_records() {
        let scene = Scene {
            objects: serde_json::from_value(json!({
                "a-wire":{"kind":"wire","layer":"M1","bbox":[0,0,12,4],
                    "segment":{"begin":[1,2],"end":[11,2],"width":2.5}},
                "b-pdn":{"kind":"pdn","layer":"M2","bbox":[0,0,8,8]},
                "c-track":{"kind":"track_grid","layer":"M1","bbox":[0,0,10,1]},
                "d-observation":{"kind":"route_violation","bbox":[0,0,1,1]},
                "e-offscreen":{"kind":"wire","layer":"M1","bbox":[25,25,40,40]},
                "f-pin":{"kind":"pin","bbox":[1,1,3,3]}
            }))
            .unwrap(),
            ..Scene::default()
        };
        let index = SceneIndex::build(&scene, &Motion::default());
        let mut keys = Vec::new();
        index.visit_paint([0, 0, 15, 15], false, |id, _, geometry| {
            keys.push(id.to_owned());
            if id == "a-wire" {
                assert!(geometry.has_segment);
                assert_eq!(geometry.segment, [1, 2, 11, 2]);
                assert_eq!(geometry.width, 2.5);
            }
        });
        assert_eq!(keys, ["a-wire", "b-pdn", "f-pin"]);

        keys.clear();
        index.visit_paint([0, 0, 100, 100], true, |id, _, _| keys.push(id.to_owned()));
        assert_eq!(keys, ["c-track", "a-wire", "e-offscreen", "b-pdn", "f-pin"]);
    }

    #[test]
    fn viewport_query_excludes_offscreen_and_unplaced_objects() {
        let scene = Scene {
            objects: serde_json::from_value(json!({
                "visible":{"kind":"instance","bbox":[0,0,10,10]},
                "offscreen":{"kind":"instance","bbox":[100,100,110,110]},
                "unplaced":{"kind":"instance","bbox":[0,0,10,10],"placed":false}
            }))
            .unwrap(),
            ..Default::default()
        };
        let index = SceneIndex::build(&scene, &Motion::default());
        assert_eq!(
            index
                .visible([2, 2, 8, 8])
                .map(|(id, _)| id)
                .collect::<Vec<_>>(),
            vec!["visible"]
        );
    }
}
