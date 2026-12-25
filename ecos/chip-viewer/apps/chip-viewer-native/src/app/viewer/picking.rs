use super::*;

impl LoadedViewer {
    pub(in crate::app) fn select_shape(&mut self, id: Option<ShapeId>) {
        self.selected = id;
        self.selected_primitive = None;
        self.pick_pixel = None;
    }

    pub(super) fn selected_geometry(&self) -> Option<ResolvedPrimitive> {
        let id = self.selected?;
        self.selected_primitive
            .and_then(|reference| self.db.resolve_primitive(reference))
            .filter(|p| p.shape_id == id)
            .or_else(|| self.db.resolve_shape_id(id))
    }

    pub(super) fn selection_info(&self) -> Option<chip_view_db::ShapeDetail> {
        let id = self.selected?;
        self.selected_primitive
            .and_then(|reference| self.db.primitive_detail(reference))
            .filter(|detail| detail.shape.id == id)
            .or_else(|| self.db.shape_detail(id))
    }

    pub(super) fn selected_via_mask(&self) -> Option<i32> {
        let reference @ PrimitiveRef::ViaPart { .. } = self.selected_primitive? else {
            return None;
        };
        self.db
            .resolve_primitive(reference)
            .filter(|p| Some(p.shape_id) == self.selected)
            .map(|p| p.mask)
    }

    pub(super) fn primitive_is_visible(&self, prim: &ResolvedPrimitive) -> bool {
        // RenderShape for ResolvedPrimitive reads the embedded owner, never owners.bin.
        !self.special_paths.suppressed_primitive(prim) && self.shape_is_visible(*prim)
    }

    pub(super) fn pick_shape_stack_at(
        &self,
        pos: egui::Pos2,
        world: Rect32,
        canvas: egui::Rect,
        query_layer_ids: &[LayerId],
        slop_dbu: i32,
    ) -> Vec<ResolvedPrimitive> {
        let point = screen_to_world_point(pos, world, canvas, self.zoom, self.pan);
        self.db
            .pick_primitives_where(query_layer_ids, point, f64::from(slop_dbu), |prim| {
                self.primitive_is_visible(prim) && self.shape_is_drawn_at_current_zoom(*prim)
            })
    }

    pub(super) fn cycle_pick(
        &mut self,
        pixel: [i32; 2],
        hits: &[(ShapeId, PrimitiveRef)],
    ) -> Option<ShapeId> {
        let repeated = self.pick_pixel.replace(pixel) == Some(pixel);
        let previous = self
            .selected
            .zip(self.selected_primitive)
            .filter(|_| repeated);
        (self.selected, self.selected_primitive) = next_hit(hits, previous).unzip();
        self.selected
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
                self.select_shape(Some(id));
                self.selected_primitive = self.db.resolve_shape_id(id).map(|p| p.primitive);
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
        let hits: Vec<_> = stack
            .into_iter()
            .map(|p| (p.shape_id, p.primitive))
            .collect();
        self.cycle_pick(pixel, &hits)
    }
}

fn next_hit<T: Copy + Eq>(stack: &[T], previous: Option<T>) -> Option<T> {
    match previous.and_then(|id| stack.iter().position(|hit| *hit == id)) {
        Some(i) => Some(stack[(i + 1) % stack.len()]),
        None => stack.first().copied(),
    }
}

#[cfg(test)]
pub(super) fn fixture_viewer(db: ChipViewDb) -> LoadedViewer {
    LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        db,
        false,
        false,
        None,
        None,
        None,
        Default::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    )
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
