use super::*;

impl LoadedViewer {
    pub(super) fn pick_shape_stack_at(
        &self,
        pos: egui::Pos2,
        world: Rect32,
        canvas: egui::Rect,
        query_layer_ids: &[LayerId],
        slop_dbu: i32,
    ) -> Vec<ShapeId> {
        let point = screen_to_world_point(pos, world, canvas, self.zoom, self.pan);
        self.db
            .pick_shapes_where(query_layer_ids, point, f64::from(slop_dbu), |shape| {
                !self.special_paths.suppressed(&self.db, shape)
                    && self.shape_is_visible(shape)
                    && self.shape_is_drawn_at_current_zoom(shape)
            })
    }

    pub(super) fn pick_shape_at(
        &mut self,
        pos: egui::Pos2,
        world: Rect32,
        canvas: egui::Rect,
        query_layer_ids: &[LayerId],
        pixels_per_point: f32,
    ) -> Option<ShapeId> {
        if self.edit_domain == crate::edit_domain::EditDomain::Macro {
            let point = screen_to_world_point(pos, world, canvas, self.zoom, self.pan);
            let tolerance = edit_pick_tolerance_dbu(world, canvas, self.zoom);
            if let Some(id) = self.pick_editable_instance_bbox_at(point, tolerance) {
                return Some(id);
            }
        }
        let scale = world_to_screen_scale(world, canvas, self.zoom) * pixels_per_point;
        let stack = self.pick_shape_stack_at(
            pos,
            world,
            canvas,
            query_layer_ids,
            (6.0 / scale).ceil() as i32,
        );
        let pixel = [
            (pos.x * pixels_per_point).round() as i32,
            (pos.y * pixels_per_point).round() as i32,
        ];
        let repeated = self.pick_pixel.replace(pixel) == Some(pixel);
        next_hit(&stack, self.selected.filter(|_| repeated))
    }
}

fn next_hit(stack: &[ShapeId], previous: Option<ShapeId>) -> Option<ShapeId> {
    match previous.and_then(|id| stack.iter().position(|hit| *hit == id)) {
        Some(i) => Some(stack[(i + 1) % stack.len()]),
        None => stack.first().copied(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stacked_hits_cycle_and_wrap() {
        let stack = [37, 21, 6];
        assert_eq!(next_hit(&stack, None), Some(37));
        assert_eq!(next_hit(&stack, Some(37)), Some(21));
        assert_eq!(next_hit(&stack, Some(6)), Some(37));
        assert_eq!(next_hit(&[], Some(37)), None);
    }
}
