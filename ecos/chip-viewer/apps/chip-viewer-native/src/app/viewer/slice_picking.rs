use super::*;

impl LoadedViewer {
    pub(super) fn slice_bounds_3d(&self, world: Rect32) -> crate::slice3d::SliceBounds {
        self.slice_3d.bounds(
            self.stats.die_bbox.unwrap_or(world),
            self.layer_stack.height() * self.camera_ctrl_3d.current.z_scale,
        )
    }

    pub(super) fn pick_shape_at_3d(
        &mut self,
        pos: egui::Pos2,
        canvas: egui::Rect,
        world: Rect32,
        query_layer_ids: &[LayerId],
    ) -> Option<ShapeId> {
        let hits = self
            .ray_hits(pos, canvas, world, query_layer_ids)
            .unwrap_or_default();
        let pixel = [pos.x.round() as i32, pos.y.round() as i32];
        self.cycle_pick(pixel, &hits)
    }

    fn ray_hits(
        &self,
        pos: egui::Pos2,
        canvas: egui::Rect,
        world: Rect32,
        query_layer_ids: &[LayerId],
    ) -> Option<Vec<(ShapeId, PrimitiveRef)>> {
        let ray = self.camera_ctrl_3d.current.ray_from_screen(
            [pos.x, pos.y],
            [canvas.left(), canvas.top()],
            [canvas.width(), canvas.height()],
        )?;
        let slice = self.slice_bounds_3d(world);
        let scale = self.camera_ctrl_3d.current.z_scale;
        let zmax = self.layer_stack.height().max(400.0).max(
            crate::instance_visibility::InstanceClass::Macro
                .z_band_3d()
                .1,
        ) * scale;
        let [lx, ly, hx, hy] = ray
            .footprint(
                [
                    f64::from(world.lx).max(slice.min[0].into()),
                    f64::from(world.ly).max(slice.min[1].into()),
                    f64::from(slice.min[2].max(0.0)),
                ],
                [
                    f64::from(world.hx).min(slice.max[0].into()),
                    f64::from(world.hy).min(slice.max[1].into()),
                    f64::from(slice.max[2].min(zmax)),
                ],
            )?
            .map(|v| v as i32);
        let viewport = Rect32 { lx, ly, hx, hy };
        let layers = LayerRenderIndex::new(&self.layers);
        let mut cache =
            OwnerCategoryCache::new(self.clock_drivers.clone(), self.special_paths.clone());
        let cycle = self.db.snapshot().is_instanced();
        let mut hits = Vec::new();
        for (order, shape) in query_layer_ids.iter().enumerate().flat_map(|(order, &id)| {
            self.db
                .physical_layer_primitives(id, viewport)
                .map(move |shape| (order, shape))
        }) {
            let category = cache.get(self.geometry_epoch, &self.db, &shape.owner_ref);
            if gpu3d_instances::excluded_owner(Some(shape.owner_type))
                || !shape.drawable(&self.db, &self.special_paths)
                || !shape_is_visible_fast(
                    shape,
                    Some(shape.owner_type),
                    category,
                    &layers,
                    &self.object_visibility,
                )
            {
                continue;
            }
            let detail = special_detail_pin(Some(shape.owner_type), category);
            let geometry = detail.map_or(shape.geometry, |pin| {
                let parent = self
                    .special_paths
                    .get(shape.owner_ref.path0)
                    .map(|(_, bbox)| bbox);
                gpu3d_instances::detail_geometry(shape.geometry, pin, parent)
            });
            let Some(([lx, ly, hx, hy], _)) = crate::canvas_gpu3d::geometry_to_instance(geometry)
            else {
                continue;
            };
            let band =
                self.layer_stack
                    .band(shape.layer_id)
                    .unwrap_or(chip_display::LayerStackBand {
                        layer_id: shape.layer_id,
                        z0: 0.0,
                        z1: 400.0,
                    });
            let (z0, z1) = if let Some(pin) = detail {
                crate::cell_style::special_detail_z_band(band.z0, band.z1, pin)
            } else if shape.layer_id == LAYOUT_GEOMETRY_LAYER {
                category
                    .and_then(DrawingCategory::instance_class)
                    .map_or((band.z0, band.z1), |kind| kind.z_band_3d())
            } else {
                (band.z0, band.z1)
            };
            let min = crate::camera3d::Vec3::new(lx as f32, ly as f32, z0 * scale);
            let max = crate::camera3d::Vec3::new(hx as f32, hy as f32, z1.max(z0 + 1.0) * scale);
            let Some((min, max)) = slice.clip_box(min, max) else {
                continue;
            };
            if let Some(t) = ray.intersect_aabb(min, max) {
                let key = (t, order, shape.shape_id);
                if !cycle {
                    // V1 only needs the nearest intersection, even on dense layouts.
                    if hits.first().is_some_and(|&(best, _)| best <= key) {
                        continue;
                    }
                    hits.clear();
                }
                hits.push((key, shape.primitive));
            }
        }
        hits.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        Some(
            hits.into_iter()
                .map(|((_, _, id), prim)| (id, prim))
                .collect(),
        )
    }
}
