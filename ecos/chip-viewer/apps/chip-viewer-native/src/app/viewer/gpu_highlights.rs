use super::*;

#[cfg(test)]
#[test]
fn gpu_highlights_expand_vias_and_resolve_placed_body_and_halo() {
    crate::v2_fixture::pair(|_, db| {
        let mut viewer = LoadedViewer::new(
            chip_display::ColorTheme::Vivid,
            db,
            false,
            false,
            None,
            None,
            None,
            analysis_loader::AnalysisPaths::default(),
            wgpu::TextureFormat::Bgra8Unorm,
            crate::RenderMode::Gpu,
        );
        viewer.gpu_canvas = Some(crate::canvas_gpu::GpuCanvasState {
            enabled: true,
            failed: false,
            target_format: wgpu::TextureFormat::Bgra8Unorm,
        });
        viewer.search_highlighted = [3, 4, 5].into();
        viewer.rebuild_highlights();
        let ctx = egui::Context::default();
        let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(400., 300.));
        let _ = ctx.run(Default::default(), |ctx| {
            viewer.paint_gpu_highlights(
                &ctx.layer_painter(egui::LayerId::background()),
                canvas,
                crate::v2_fixture::WORLD,
            );
        });
        let data = &viewer.net_selection.instances.as_ref().unwrap().1;
        assert_eq!(
            data.iter().map(|p| p.rect_dbu).collect::<Vec<_>>(),
            [
                [420, 355, 580, 445],
                [475, 375, 525, 425],
                [450, 330, 550, 470],
                [100, 100, 700, 700],
                [80, 70, 730, 740],
            ]
        );
    });
}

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
                .flat_map(|&id| self.db.shape_parts(id))
                .filter_map(|shape| {
                    let id = shape.shape_id;
                    if self.wires.suppressed_shapes.contains(&id)
                        || !render_shape::renderable(&self.db, &shape)
                    {
                        return None;
                    }
                    let geometry = edits
                        .get(&id)
                        .copied()
                        .map(ShapeGeometry::Rect)
                        .unwrap_or(shape.geometry);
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
