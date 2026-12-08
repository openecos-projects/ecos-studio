use super::*;

impl LoadedViewer {
    pub(super) fn slice_bounds_3d(&self, world: Rect32) -> crate::slice3d::SliceBounds {
        self.slice_3d.bounds(
            self.stats.die_bbox.unwrap_or(world),
            self.layer_stack.height() * self.camera_ctrl_3d.current.z_scale,
        )
    }

    pub(super) fn pick_shape_at_3d(
        &self,
        pos: egui::Pos2,
        canvas: egui::Rect,
        world: Rect32,
        query_layer_ids: &[LayerId],
    ) -> Option<ShapeId> {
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
        let mut best: Option<(f32, usize, ShapeId)> = None;
        for (order, shape) in query_layer_ids.iter().enumerate().flat_map(|(order, &id)| {
            self.db
                .query_layer_intersect_bounded(id, viewport, usize::MAX)
                .map(move |shape| (order, shape))
        }) {
            let owner = self.db.owner_for_shape(shape);
            if !is_renderable_shape(shape)
                || !shape_is_visible_fast(
                    shape,
                    owner.and_then(|o| OwnerType::from_raw(o.owner_type)),
                    owner.and_then(|o| cache.get(self.geometry_epoch, &self.db, o)),
                    &layers,
                    &self.object_visibility,
                )
            {
                continue;
            }
            let Some(([lx, ly, hx, hy], _)) =
                crate::canvas_gpu3d::geometry_to_instance(self.db.shape_geometry(shape))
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
            let min = crate::camera3d::Vec3::new(lx as f32, ly as f32, band.z0 * scale);
            let max = crate::camera3d::Vec3::new(
                hx as f32,
                hy as f32,
                band.z1.max(band.z0 + 1.0) * scale,
            );
            let Some((min, max)) = slice.clip_box(min, max) else {
                continue;
            };
            if let Some(t) = ray
                .intersect_aabb(min, max)
                .filter(|&t| best.is_none_or(|prev| (t, order, shape.id) < prev))
            {
                best = Some((t, order, shape.id));
            }
        }
        best.map(|(_, _, shape_id)| shape_id)
    }
}
