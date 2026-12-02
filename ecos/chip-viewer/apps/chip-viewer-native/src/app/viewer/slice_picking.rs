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
        let aspect = (canvas.width() / canvas.height().max(1.0)).max(0.2);
        let viewport =
            crate::canvas_gpu3d::query_rect_for_camera(self.camera_ctrl_3d.current, world, aspect);
        let slice = self.slice_bounds_3d(world);
        let scale = self.camera_ctrl_3d.current.z_scale;
        let mut best: Option<(f32, ShapeId)> = None;
        for shape_id in self.db.query_layers_intersect(query_layer_ids, viewport) {
            let Some(shape) = self.db.find_shape(shape_id) else {
                continue;
            };
            if !is_renderable_shape(shape) || !self.shape_is_visible(shape) {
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
                .filter(|t| best.is_none_or(|(best_t, _)| *t < best_t))
            {
                best = Some((t, shape_id));
            }
        }
        best.map(|(_, shape_id)| shape_id)
    }
}
