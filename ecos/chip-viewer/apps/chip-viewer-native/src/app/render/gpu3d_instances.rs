use super::*;
use crate::canvas_gpu3d::{pack_gpu_instance_3d, GpuShapeInstance3d};

pub(super) struct BuildInput {
    db: Arc<ChipViewDb>,
    layers: Vec<LayerUiState>,
    layer_stack: chip_display::LayerStack,
    object_visibility: ObjectVisibility,
    selected: Option<ShapeId>,
    highlighted: BTreeSet<ShapeId>,
    clock_highlight: Option<clock_tree::ClockTreeHighlight>,
}

impl BuildInput {
    pub(super) fn new(viewer: &LoadedViewer) -> Self {
        Self {
            db: Arc::clone(&viewer.db),
            layers: viewer.layers.clone(),
            layer_stack: viewer.layer_stack.clone(),
            object_visibility: viewer.object_visibility,
            selected: viewer.selected,
            highlighted: viewer.highlighted.clone(),
            clock_highlight: viewer.clock_tree_overlay.highlight().cloned(),
        }
    }

    pub(super) fn build_3d_instances(
        &self,
        world: Rect32,
        viewport: Rect32,
        query_layer_ids: &[LayerId],
        overview_lod: Option<u8>,
        cancelled: &dyn Fn() -> bool,
    ) -> Option<Vec<GpuShapeInstance3d>> {
        if let Some(lod) = overview_lod.filter(|_| self.db.view_tile_count() > 0) {
            return self.build_3d_overview_instances(world, viewport, lod, cancelled);
        }

        let layer_index = &LayerRenderIndex::new(&self.layers);
        let total_budget = crate::canvas_gpu3d::MAX_3D_INSTANCES.saturating_sub(100);
        let mut instances = Vec::new();

        for shape_id in overlay_shape_ids(self.selected, &self.highlighted) {
            if instances.len() >= total_budget {
                break;
            }
            if cancelled() {
                return None;
            }
            let Some(shape) = self.db.find_shape(shape_id) else {
                continue;
            };
            let Some(mut style) = self.shape_style(shape, layer_index) else {
                continue;
            };
            let mut extra_flags = 0u32;
            if self.selected == Some(shape_id) {
                style.rgba = [76, 196, 255, 230];
                style.fill_alpha = 230;
                extra_flags |= crate::canvas_gpu3d::FLAG_SELECTED;
            } else if let Some(role) = self
                .clock_highlight
                .as_ref()
                .and_then(|highlight| highlight.role_for(shape_id))
            {
                style.rgba = match role {
                    clock_tree::ClockTreeHighlightRole::Parent => [74, 222, 128, 220],
                    clock_tree::ClockTreeHighlightRole::Child => [255, 166, 64, 220],
                };
                style.fill_alpha = 220;
                extra_flags |= match role {
                    clock_tree::ClockTreeHighlightRole::Parent => {
                        crate::canvas_gpu3d::FLAG_CLOCK_TREE_PARENT
                    }
                    clock_tree::ClockTreeHighlightRole::Child => {
                        crate::canvas_gpu3d::FLAG_CLOCK_TREE_CHILD
                    }
                };
            } else if self.highlighted.contains(&shape_id) {
                style.rgba = [255, 214, 90, 210];
                style.fill_alpha = 210;
                extra_flags |= crate::canvas_gpu3d::FLAG_HIGHLIGHTED;
            }
            let band =
                self.layer_stack
                    .band(shape.layer_id)
                    .unwrap_or(chip_display::LayerStackBand {
                        layer_id: shape.layer_id,
                        z0: 0.0,
                        z1: 400.0,
                    });
            let layer_info = self.layers.iter().find(|l| l.layer_id == shape.layer_id);
            let role = layer_info
                .map(|l| chip_display::LayerRole::from_metadata(&l.name, &l.layer_type))
                .unwrap_or(chip_display::LayerRole::Metal { level: 1 });
            instances.extend(pack_gpu_instance_3d(
                self.db.shape_geometry(shape),
                style,
                role,
                band.z0,
                band.z1,
                extra_flags,
            ));
        }

        let mut layers_with_bands: Vec<(LayerId, f32, f32)> = query_layer_ids
            .iter()
            .copied()
            .map(|layer_id| {
                let band =
                    self.layer_stack
                        .band(layer_id)
                        .unwrap_or(chip_display::LayerStackBand {
                            layer_id,
                            z0: 0.0,
                            z1: 400.0,
                        });
                (layer_id, band.z0, band.z1)
            })
            .collect();
        layers_with_bands.sort_by(|a, b| a.1.total_cmp(&b.1));

        let mut layer_queries: Vec<(LayerId, f32, f32, Vec<ShapeId>)> =
            Vec::with_capacity(layers_with_bands.len());
        let mut total_query_shapes = 0usize;
        for &(layer_id, z0, z1) in &layers_with_bands {
            if cancelled() {
                return None;
            }
            let shape_ids = self.db.query_layer_intersect(layer_id, viewport);
            total_query_shapes += shape_ids.len();
            layer_queries.push((layer_id, z0, z1, shape_ids));
        }

        let remaining_budget = total_budget.saturating_sub(instances.len());
        if remaining_budget == 0 {
            instances.push(crate::canvas_gpu3d::ground_grid_instance(world));
            return Some(instances);
        }
        let stride = total_query_shapes.div_ceil(remaining_budget).max(1);
        instances.reserve(remaining_budget.min(total_query_shapes));

        for (layer_id, z0, z1, shape_ids) in layer_queries {
            if instances.len() >= total_budget || shape_ids.is_empty() {
                continue;
            }

            let layer_info = self.layers.iter().find(|l| l.layer_id == layer_id);
            let role = layer_info
                .map(|l| chip_display::LayerRole::from_metadata(&l.name, &l.layer_type))
                .unwrap_or(chip_display::LayerRole::Metal { level: 1 });

            for &shape_id in shape_ids.iter().step_by(stride) {
                if instances.len() >= total_budget {
                    break;
                }
                if cancelled() {
                    return None;
                }
                let Some(shape) = self.db.find_shape(shape_id) else {
                    continue;
                };
                let Some(style) = self.shape_style(shape, layer_index) else {
                    continue;
                };

                instances.extend(pack_gpu_instance_3d(
                    self.db.shape_geometry(shape),
                    style,
                    role,
                    z0,
                    z1,
                    0,
                ));
            }
        }

        instances.push(crate::canvas_gpu3d::ground_grid_instance(world));
        Some(instances)
    }

    fn shape_style(&self, shape: &ShapeRecord, layers: &LayerRenderIndex) -> Option<LayerStyle> {
        let owner = self.db.owner_for_shape(shape);
        let owner_type = owner.and_then(|owner| OwnerType::from_raw(owner.owner_type));
        if !is_renderable_shape(shape)
            || matches!(
                owner_type,
                Some(
                    OwnerType::TrackGrid
                        | OwnerType::GCellGrid
                        | OwnerType::Die
                        | OwnerType::Core
                        | OwnerType::Row
                        | OwnerType::InstanceHalo
                        | OwnerType::Region
                        | OwnerType::Slot
                )
            )
        {
            return None;
        }
        let owner_category = owner.and_then(|owner| drawing_category_for_owner(&self.db, owner));
        if !shape_is_visible_fast(
            shape,
            owner_type,
            owner_category,
            layers,
            &self.object_visibility,
        ) {
            return None;
        }
        visible_style_for_shape_fast(shape, owner, owner_type, layers)
    }

    fn build_3d_overview_instances(
        &self,
        world: Rect32,
        viewport: Rect32,
        fallback_lod: u8,
        cancelled: &dyn Fn() -> bool,
    ) -> Option<Vec<GpuShapeInstance3d>> {
        let mut layers: Vec<(&LayerUiState, chip_display::LayerStackBand)> = self
            .layers
            .iter()
            .filter(|layer| layer.visible)
            .filter_map(|layer| {
                self.layer_stack
                    .band(layer.layer_id)
                    .map(|band| (layer, band))
            })
            .collect();
        layers.sort_by(|lhs, rhs| lhs.1.z0.total_cmp(&rhs.1.z0));
        let layer_ids: Vec<LayerId> = layers.iter().map(|(layer, _)| layer.layer_id).collect();
        let preferred_lod =
            select_overview_lod(&self.db, &layer_ids, viewport, world).unwrap_or(fallback_lod);

        let mut instances = Vec::new();
        instances.push(crate::canvas_gpu3d::ground_grid_instance(world));
        for layer in layers {
            if cancelled() {
                return None;
            }
            let role = chip_display::LayerRole::from_metadata(&layer.0.name, &layer.0.layer_type);
            for tile in
                overview_tiles_for_layer(&self.db, preferred_lod, layer.0.layer_id, viewport, world)
            {
                if cancelled() {
                    return None;
                }
                crate::canvas_gpu3d::push_overview_tile_instance(
                    &mut instances,
                    tile.bbox,
                    tile.shape_count,
                    layer.1.z0,
                    layer.1.z1,
                    &layer.0.style,
                    role,
                );
                if instances.len() >= crate::canvas_gpu3d::MAX_3D_INSTANCES {
                    return Some(instances);
                }
            }
        }
        Some(instances)
    }
}
