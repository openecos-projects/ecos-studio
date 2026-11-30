use std::hash::{Hash, Hasher};

use super::*;

const INSTANCE_GEOMETRY_TIER: u8 = 3;

fn category(owner: OwnerType) -> DrawingCategory {
    match owner {
        OwnerType::Obs => DrawingCategory::Obstructions,
        _ => DrawingCategory::IoPins,
    }
}

impl LoadedViewer {
    /// Draw library geometry once individual pins resolve on screen. Query
    /// the current viewport so zoomed-out rendering stays bounded.
    pub(super) fn paint_instance_geometry(
        &mut self,
        painter: &egui::Painter,
        viewport: Rect32,
        world: Rect32,
        canvas: egui::Rect,
        layers: &BTreeMap<LayerId, LayerStyle>,
        is_interacting: bool,
    ) -> usize {
        let pixels_per_micron = world_to_screen_scale(world, canvas, self.zoom)
            * self.db.design_metadata().dbu_per_micron.unwrap_or(1000) as f32;
        if self.zoom < 4.0
            || pixels_per_micron < 8.0
            || self.db.precomputed_drawing_category_counts().is_none()
        {
            return 0;
        }
        if self.is_gpu_active() {
            return self.paint_gpu_instance_geometry(
                painter,
                viewport,
                world,
                canvas,
                layers,
                is_interacting,
            );
        }

        let mut drawn = 0;
        let mut mesh = egui::Mesh::default();
        self.db
            .visit_visible_instance_geometry(viewport, |layer, rect, owner| {
                let Some(style) = layers.get(&layer) else {
                    return;
                };
                if !self.object_visibility.is_category_visible(category(owner)) {
                    return;
                }
                let screen = world_to_screen_rect(rect, world, canvas, self.zoom, self.pan);
                if screen.is_positive() && screen.intersects(canvas) {
                    let [r, g, b, a] = style.rgba;
                    mesh.add_colored_rect(
                        screen,
                        egui::Color32::from_rgba_unmultiplied(r, g, b, a),
                    );
                    drawn += 1;
                }
            });
        if !mesh.is_empty() {
            painter.add(egui::Shape::mesh(Arc::new(mesh)));
        }
        drawn
    }

    fn paint_gpu_instance_geometry(
        &mut self,
        painter: &egui::Painter,
        viewport: Rect32,
        world: Rect32,
        canvas: egui::Rect,
        layers: &BTreeMap<LayerId, LayerStyle>,
        is_interacting: bool,
    ) -> usize {
        use crate::canvas_gpu::{build_gpu_instances, CanvasGpuCallback, GpuBufferKey};

        // TODO: Cache an expanded query region and reuse it while it contains
        // the viewport. Quantizing this key alone would omit newly visible instances.
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        [viewport.lx, viewport.ly, viewport.hx, viewport.hy].hash(&mut hasher);
        let viewport_hash = hasher.finish();
        let buffer_key = GpuBufferKey {
            geometry_epoch: self.geometry_epoch,
            tile_x: viewport_hash as i32,
            tile_y: (viewport_hash >> 32) as i32,
            zoom_tier: INSTANCE_GEOMETRY_TIER,
            layer_visibility_hash: layers_visibility_hash(&self.layers),
            object_visibility_bits: 0,
        };
        self.gpu_tile_instances
            .retain(|key, _| key.zoom_tier != INSTANCE_GEOMETRY_TIER || *key == buffer_key);
        if !self.gpu_tile_instances.contains_key(&buffer_key) {
            let mut shapes = Vec::new();
            let mut category_counts = [[0; 32]; 2];
            self.db
                .visit_visible_instance_geometry(viewport, |layer, rect, owner| {
                    if let Some(style) = layers.get(&layer) {
                        let category = category(owner) as u8;
                        shapes.push((
                            chip_view_db::ShapeGeometry::Rect(rect),
                            *style,
                            category,
                            false,
                        ));
                        category_counts[0][category as usize] += 1;
                    }
                });
            let instances = build_gpu_instances(shapes.into_iter());
            let byte_size = instances.len() * size_of::<crate::canvas_gpu::GpuShapeInstance>();
            self.gpu_tile_instances.insert(
                buffer_key,
                Arc::new(GpuTileData {
                    instances: Arc::new(instances),
                    labels: Vec::new(),
                    category_counts,
                    byte_size,
                }),
            );
        }
        let tile = &self.gpu_tile_instances[&buffer_key];
        let uniform = self.gpu_canvas_uniform(
            world,
            canvas,
            painter.ctx().pixels_per_point(),
            is_interacting,
        );
        let drawn = tile.visible_count(uniform.visibility_mask, true);
        if drawn > 0 {
            let target_format = self
                .gpu_canvas
                .as_ref()
                .map_or(wgpu::TextureFormat::Bgra8UnormSrgb, |gpu| gpu.target_format);
            painter.add(egui_wgpu::Callback::new_paint_callback(
                canvas,
                CanvasGpuCallback {
                    uniform,
                    instances: Arc::clone(&tile.instances),
                    buffer_key,
                    frame_counter: self.gpu_frame_counter,
                    target_format,
                },
            ));
        }
        drawn
    }

    pub(super) fn visit_3d_instance_geometry(
        &self,
        world: Rect32,
        viewport: Rect32,
        layers: &LayerRenderIndex,
        mut visit: impl FnMut(
            (
                chip_view_db::ShapeGeometry,
                LayerStyle,
                chip_display::LayerRole,
                chip_display::MaterialKind,
                f32,
                f32,
                u32,
            ),
        ),
    ) {
        let close = |lo: i32, hi: i32, world_lo: i32, world_hi: i32| {
            u64::from(lo.abs_diff(hi)) * 4 < u64::from(world_lo.abs_diff(world_hi))
        };
        if self.db.precomputed_drawing_category_counts().is_none()
            || !close(viewport.lx, viewport.hx, world.lx, world.hx)
            || !close(viewport.ly, viewport.hy, world.ly, world.hy)
        {
            return;
        }
        self.db
            .visit_visible_instance_geometry(viewport, |layer, rect, owner| {
                if !layers.is_layer_visible(layer)
                    || !self.object_visibility.is_category_visible(category(owner))
                {
                    return;
                }
                let Some((style, band)) = layers.get_style(layer).zip(self.layer_stack.band(layer))
                else {
                    return;
                };
                let role = self
                    .layers
                    .iter()
                    .find(|info| info.layer_id == layer)
                    .map(|info| {
                        chip_display::LayerRole::from_metadata(&info.name, &info.layer_type)
                    })
                    .unwrap_or(chip_display::LayerRole::Metal { level: 1 });
                let material = chip_display::MaterialKind::from_role(role);
                visit((
                    chip_view_db::ShapeGeometry::Rect(rect),
                    *style,
                    role,
                    material,
                    band.z0,
                    band.z1,
                    0,
                ));
            });
    }
}
