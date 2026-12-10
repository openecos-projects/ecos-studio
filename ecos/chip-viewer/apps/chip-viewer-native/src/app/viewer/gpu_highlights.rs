use super::*;

impl LoadedViewer {
    pub(super) fn paint_gpu_highlights(
        &mut self,
        painter: &egui::Painter,
        canvas: egui::Rect,
        world: Rect32,
    ) {
        use crate::canvas_gpu::*;
        if !self.is_gpu_active() || self.highlighted.is_empty() {
            return;
        }
        let epoch = self.geometry_epoch;
        if self
            .net_selection
            .instances
            .as_ref()
            .is_none_or(|(cached, _)| *cached != epoch)
        {
            let edits: BTreeMap<_, _> = self
                .macro_staging
                .iter()
                .flat_map(|stage| stage.placed_edits.values())
                .map(|edit| (edit.shape_id, edit.rect))
                .collect();
            let base_style = LayerStyle::default_for_layer(0, self.color_theme);
            let instances = self
                .highlighted
                .iter()
                .filter_map(|&id| {
                    if self.wires.suppressed_shapes.contains(&id) {
                        return None;
                    }
                    let shape = self
                        .db
                        .find_shape(id)
                        .filter(|shape| is_renderable_shape(shape))?;
                    let geometry = edits
                        .get(&id)
                        .copied()
                        .map(ShapeGeometry::Rect)
                        .unwrap_or_else(|| self.db.shape_geometry(shape));
                    let stroke = self
                        .clock_tree_overlay
                        .highlight()
                        .and_then(|h| h.role_for(id))
                        .map_or_else(search_highlight_outer_stroke, |role| {
                            clock_tree_highlight_strokes(role).0
                        });
                    let mut style = base_style;
                    style.frame_rgba = stroke.color.to_array();
                    style.rgba = style.frame_rgba;
                    style.fill_alpha = 85;
                    style.frame_alpha = 255;
                    style.fill_pattern = chip_display::FillPattern::Solid;
                    style.line_width_px = 3;
                    Some(pack_gpu_instance(
                        geometry,
                        style,
                        UNCATEGORIZED_DRAWING_CATEGORY,
                        false,
                        UNMASKED_LAYER_SLOT,
                    ))
                })
                .collect();
            self.net_selection.instances = Some((epoch, Arc::new(instances)));
        }
        let uniform = self
            .gpu_canvas_uniform(
                world,
                canvas,
                painter.ctx().pixels_per_point(),
                false,
                [0; 4],
            )
            .with_dim_factor(1.0);
        let callback = CanvasGpuCallback {
            highlight_pass: true,
            tile_bbox: None,
            uniform,
            instances: self.net_selection.instances.as_ref().unwrap().1.clone(),
            buffer_key: GpuBufferKey {
                geometry_epoch: self.net_selection.generation,
                tile_x: 0,
                tile_y: 0,
                zoom_tier: 0,
                layer_visibility_hash: epoch,
                object_visibility_bits: 0,
            },
            frame_counter: self.gpu_frame_counter,
            target_format: self.gpu_canvas.as_ref().unwrap().target_format,
        };
        painter.add(egui_wgpu::Callback::new_paint_callback(canvas, callback));
    }
}
