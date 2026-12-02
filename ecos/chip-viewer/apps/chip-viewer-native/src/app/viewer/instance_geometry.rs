use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    ops::ControlFlow,
};

use chip_display::{LayerRole, MaterialKind};

use super::*;
use crate::canvas_gpu::{
    pack_gpu_instance, CanvasGpuCallback, GpuBufferKey, GpuShapeInstance,
    DEFAULT_INSTANCE_BUFFER_LIMIT,
};

const INSTANCE_GEOMETRY_TIER: u8 = 3;
const MAX_CACHED_SPAN_RATIO: u64 = 4;

fn expanded_region(viewport: Rect32, world: Rect32) -> Rect32 {
    // Clip the padding to the world while keeping the full viewport queryable.
    let expand_axis = |lo: i32, hi: i32, world_lo: i32, world_hi: i32| {
        let pad = (lo.abs_diff(hi) / 2) as i32;
        (
            lo.saturating_sub(pad).max(world_lo.min(lo)),
            hi.saturating_add(pad).min(world_hi.max(hi)),
        )
    };
    let (lx, hx) = expand_axis(viewport.lx, viewport.hx, world.lx, world.hx);
    let (ly, hy) = expand_axis(viewport.ly, viewport.hy, world.ly, world.hy);
    Rect32 { lx, ly, hx, hy }
}

impl GpuInstanceGeometryCache {
    fn build(
        viewport: Rect32,
        world: Rect32,
        byte_limit: usize,
        geometry_epoch: u64,
        layer_visibility_hash: u64,
        mut visit_region: impl FnMut(
            Rect32,
            &mut dyn FnMut(GpuShapeInstance) -> ControlFlow<()>,
        ) -> ControlFlow<()>,
    ) -> Self {
        let max_instances = byte_limit / size_of::<GpuShapeInstance>();
        let chunk_size = max_instances.max(1);
        let mut collect = |region, chunks: &mut Vec<_>| {
            let mut instances = Vec::new();
            let flow = visit_region(region, &mut |instance| {
                if region != viewport && instances.len() == max_instances {
                    return ControlFlow::Break(());
                }
                if instances.len() == chunk_size {
                    chunks.push(std::mem::take(&mut instances));
                }
                instances.push(instance);
                ControlFlow::Continue(())
            });
            if flow.is_continue() && !instances.is_empty() {
                chunks.push(instances);
            }
            flow
        };
        let mut region = expanded_region(viewport, world);
        let mut chunks = Vec::new();
        if collect(region, &mut chunks).is_break() && region != viewport {
            region = viewport;
            let _ = collect(region, &mut chunks);
        }

        let chunks = chunks
            .into_iter()
            .enumerate()
            .map(|(chunk_index, instances)| {
                let mut hasher = std::collections::hash_map::DefaultHasher::new();
                ([region.lx, region.ly, region.hx, region.hy], chunk_index).hash(&mut hasher);
                let region_hash = hasher.finish();
                let buffer_key = GpuBufferKey {
                    geometry_epoch,
                    tile_x: region_hash as i32,
                    tile_y: (region_hash >> 32) as i32,
                    zoom_tier: INSTANCE_GEOMETRY_TIER,
                    layer_visibility_hash,
                    object_visibility_bits: 0,
                };
                (buffer_key, Arc::new(instances))
            })
            .collect();
        Self {
            region,
            geometry_epoch,
            layer_visibility_hash,
            chunks,
            last_drawn: None,
        }
    }

    fn covers(&self, viewport: Rect32, geometry_epoch: u64, layer_visibility_hash: u64) -> bool {
        let region = self.region;
        let fits = |lo: i32, hi: i32, region_lo: i32, region_hi: i32| {
            region_lo <= lo
                && hi <= region_hi
                && u64::from(region_lo.abs_diff(region_hi))
                    <= MAX_CACHED_SPAN_RATIO * u64::from(lo.abs_diff(hi).max(1))
        };
        self.geometry_epoch == geometry_epoch
            && self.layer_visibility_hash == layer_visibility_hash
            && fits(viewport.lx, viewport.hx, region.lx, region.hx)
            && fits(viewport.ly, viewport.hy, region.ly, region.hy)
    }

    fn drawn_count(&mut self, viewport: Rect32, visibility_mask: u32) -> usize {
        if let Some((_, _, count)) = self.last_drawn.filter(|&(last_viewport, last_mask, _)| {
            (last_viewport, last_mask) == (viewport, visibility_mask)
        }) {
            return count;
        }
        let count = self
            .chunks
            .iter()
            .flat_map(|(_, instances)| instances.iter())
            .filter(|instance| {
                let [lx, ly, hx, hy] = instance.rect_dbu;
                visibility_mask & (1 << instance.drawing_category()) != 0
                    && viewport.intersects(Rect32 { lx, ly, hx, hy })
            })
            .count();
        self.last_drawn = Some((viewport, visibility_mask, count));
        count
    }
}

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
        let layer_visibility_hash = self.visibility_rules_cache.layer_visibility_hash;
        if self
            .gpu_instance_geometry_cache
            .as_ref()
            .is_none_or(|cache| !cache.covers(viewport, self.geometry_epoch, layer_visibility_hash))
        {
            let byte_limit = self
                .gpu_canvas
                .as_ref()
                .map_or(DEFAULT_INSTANCE_BUFFER_LIMIT, |gpu| {
                    gpu.instance_buffer_limit
                });
            self.gpu_instance_geometry_cache = Some(GpuInstanceGeometryCache::build(
                viewport,
                world,
                byte_limit,
                self.geometry_epoch,
                layer_visibility_hash,
                |region, visit| {
                    self.db
                        .try_visit_visible_instance_geometry(region, |layer, rect, owner| {
                            let Some(style) = layers.get(&layer) else {
                                return ControlFlow::Continue(());
                            };
                            visit(pack_gpu_instance(
                                chip_view_db::ShapeGeometry::Rect(rect),
                                *style,
                                category(owner) as u8,
                                false,
                            ))
                        })
                },
            ));
        }
        let uniform = self.gpu_canvas_uniform(
            world,
            canvas,
            painter.ctx().pixels_per_point(),
            is_interacting,
        );
        let cache = self.gpu_instance_geometry_cache.as_mut().unwrap();
        let drawn = cache.drawn_count(viewport, uniform.visibility_mask);
        if drawn > 0 {
            let target_format = self
                .gpu_canvas
                .as_ref()
                .map_or(wgpu::TextureFormat::Bgra8UnormSrgb, |gpu| gpu.target_format);
            for (buffer_key, instances) in &cache.chunks {
                painter.add(egui_wgpu::Callback::new_paint_callback(
                    canvas,
                    CanvasGpuCallback {
                        uniform,
                        instances: Arc::clone(instances),
                        buffer_key: *buffer_key,
                        frame_counter: self.gpu_frame_counter,
                        target_format,
                    },
                ));
            }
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
        let mut layer_materials = HashMap::with_capacity(self.layers.len());
        for layer in &self.layers {
            layer_materials.entry(layer.layer_id).or_insert_with(|| {
                let role = LayerRole::from_metadata(&layer.name, &layer.layer_type);
                (role, MaterialKind::from_role(role))
            });
        }
        let default_role = LayerRole::Metal { level: 1 };
        let default_material = (default_role, MaterialKind::from_role(default_role));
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
                let (role, material) = layer_materials
                    .get(&layer)
                    .copied()
                    .unwrap_or(default_material);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(lx: i32, ly: i32, hx: i32, hy: i32) -> Rect32 {
        Rect32 { lx, ly, hx, hy }
    }

    fn instance(bounds: Rect32, category: DrawingCategory) -> GpuShapeInstance {
        pack_gpu_instance(
            chip_view_db::ShapeGeometry::Rect(bounds),
            LayerStyle::default_for_layer(1, chip_display::ColorTheme::Vivid),
            category as u8,
            false,
        )
    }

    #[test]
    fn instance_geometry_cache_reuses_nearby_viewports() {
        let viewport = rect(100, 100, 200, 200);
        let cache = GpuInstanceGeometryCache {
            region: expanded_region(viewport, rect(0, 0, 300, 300)),
            geometry_epoch: 1,
            layer_visibility_hash: 2,
            chunks: Vec::new(),
            last_drawn: None,
        };
        assert_eq!(cache.region, rect(50, 50, 250, 250));
        assert!(cache.covers(viewport, 1, 2));
        assert!(cache.covers(rect(150, 50, 250, 150), 1, 2));
        assert!(!cache.covers(rect(151, 50, 251, 150), 1, 2));
        assert!(!cache.covers(viewport, 2, 2));
        assert!(!cache.covers(viewport, 1, 3));
        assert!(cache.covers(rect(125, 125, 175, 175), 1, 2));
        assert!(!cache.covers(rect(140, 140, 160, 160), 1, 2));
    }

    #[test]
    fn instance_geometry_cache_falls_back_only_when_padded_query_exceeds_binding_limit() {
        let viewport = rect(100, 100, 200, 200);
        let world = rect(0, 0, 300, 300);
        let region = expanded_region(viewport, world);
        let stride = size_of::<GpuShapeInstance>();
        let mut queries = Vec::new();
        let mut build = |byte_limit| {
            GpuInstanceGeometryCache::build(viewport, world, byte_limit, 1, 2, |region, visit| {
                let available = if region == viewport { 3 } else { 5 };
                let mut visited = 0;
                let result = (0..available).try_for_each(|_| {
                    visited += 1;
                    visit(instance(viewport, DrawingCategory::IoPins))
                });
                queries.push((region, visited));
                result
            })
        };

        let at_limit = build(5 * stride);
        let fallback = build(4 * stride - 1);
        let mut chunked = build(3 * stride - 1);
        assert_eq!(
            queries,
            [
                (region, 5),
                (region, 4),
                (viewport, 3),
                (region, 3),
                (viewport, 3)
            ]
        );
        let chunk_sizes = |cache: &GpuInstanceGeometryCache| {
            cache
                .chunks
                .iter()
                .map(|(_, instances)| instances.len())
                .collect::<Vec<_>>()
        };
        assert_eq!((at_limit.region, chunk_sizes(&at_limit)), (region, vec![5]));
        assert_eq!(
            (fallback.region, chunk_sizes(&fallback)),
            (viewport, vec![3])
        );
        assert_eq!(
            (chunked.region, chunk_sizes(&chunked)),
            (viewport, vec![2, 1])
        );
        assert_ne!(chunked.chunks[0].0, chunked.chunks[1].0);
        assert_eq!(
            chunked.drawn_count(viewport, 1 << DrawingCategory::IoPins as u8),
            3
        );
        let zoomed_in = rect(110, 110, 190, 190);
        assert!(fallback.covers(zoomed_in, 1, 2));
        assert!(chunked.covers(zoomed_in, 1, 2));
        assert!(chunked.covers(viewport, 1, 2));
    }

    #[test]
    fn instance_geometry_cache_counts_only_intersecting_visible_shapes() {
        use DrawingCategory::{IoPins, Obstructions};

        let viewport = rect(100, 100, 200, 200);
        let world = rect(0, 0, 300, 300);
        let shapes = [
            (rect(210, 105, 215, 110), IoPins),
            (rect(235, 130, 245, 140), IoPins),
            (rect(224, 150, 229, 155), Obstructions),
            (rect(242, 170, 248, 175), IoPins),
        ];
        let mut cache = GpuInstanceGeometryCache::build(
            viewport,
            world,
            DEFAULT_INSTANCE_BUFFER_LIMIT,
            1,
            2,
            |region, visit| {
                shapes
                    .iter()
                    .filter(|(bounds, _)| region.intersects(*bounds))
                    .try_for_each(|&(bounds, category)| visit(instance(bounds, category)))
            },
        );
        let pins = 1 << IoPins as u8;
        let obstructions = 1 << Obstructions as u8;
        assert_eq!(cache.chunks[0].1.len(), shapes.len());
        assert_eq!(cache.drawn_count(viewport, pins), 0);
        let panned = rect(140, 100, 240, 200);
        assert!(cache.covers(panned, 1, 2));
        assert_eq!(cache.drawn_count(panned, pins), 2);
        // A repeated count must come from the cache even without the instance buffers.
        let chunks = std::mem::take(&mut cache.chunks);
        assert_eq!(cache.drawn_count(panned, pins), 2);
        cache.chunks = chunks;
        assert_eq!(cache.drawn_count(panned, obstructions), 1);
        assert_eq!(cache.drawn_count(panned, pins | obstructions), 3);
    }

    #[test]
    fn instance_geometry_region_expansion_clips_without_overflow() {
        let world = rect(i32::MIN, i32::MIN, i32::MAX, i32::MAX);
        let viewport = rect(i32::MIN + 1, i32::MIN + 2, i32::MAX - 1, i32::MAX - 2);
        assert_eq!(expanded_region(viewport, world), world);
        assert_eq!(
            expanded_region(rect(0, 10, 30, 90), rect(5, 5, 100, 100)),
            rect(0, 5, 45, 100)
        );
    }
}
