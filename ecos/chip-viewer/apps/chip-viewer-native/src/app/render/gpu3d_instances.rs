use super::*;
use crate::canvas_gpu3d::{pack_gpu_instance_3d, GpuShapeInstance3d};

pub(super) struct BuildInput {
    db: Arc<ChipViewDb>,
    clock_drivers: Arc<std::collections::HashSet<String>>,
    special_paths: Arc<SpecialInstancePaths>,
    layers: Vec<LayerUiState>,
    layer_stack: chip_display::LayerStack,
    object_visibility: ObjectVisibility,
    selected: Option<ShapeId>,
    highlighted: BTreeSet<ShapeId>,
    clock_highlight: Option<clock_tree::ClockTreeHighlight>,
}

#[derive(Clone, Copy)]
struct LayerAppearance {
    role: chip_display::LayerRole,
    z0: f32,
    z1: f32,
    colors: [[u8; 4]; 2],
}

impl BuildInput {
    pub(super) fn new(viewer: &LoadedViewer) -> Self {
        Self {
            db: Arc::clone(&viewer.db),
            clock_drivers: Arc::clone(&viewer.clock_drivers),
            special_paths: Arc::clone(&viewer.special_paths),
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

        self.build_exact_instances(
            world,
            viewport,
            query_layer_ids,
            crate::canvas_gpu3d::MAX_3D_INSTANCES.saturating_sub(100),
            cancelled,
        )
    }

    pub(super) fn build_exact_instances(
        &self,
        world: Rect32,
        viewport: Rect32,
        query_layer_ids: &[LayerId],
        total_budget: usize,
        cancelled: &dyn Fn() -> bool,
    ) -> Option<Vec<GpuShapeInstance3d>> {
        let layer_index = &LayerRenderIndex::new(&self.layers);
        let mut instances = Vec::new();

        let overlays = overlay_shape_ids(self.selected, &self.highlighted);
        for &shape_id in &overlays {
            if instances.len() >= total_budget {
                break;
            }
            if cancelled() {
                return None;
            }
            let Some(shape) = self.db.find_shape(shape_id) else {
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
            let layer_info = self.layers.iter().find(|l| l.layer_id == shape.layer_id);
            let role = layer_info
                .map(|l| chip_display::LayerRole::from_metadata(&l.name, &l.layer_type))
                .unwrap_or(chip_display::LayerRole::Metal { level: 1 });
            let name = layer_info.map_or("", |l| l.name.as_str());
            let colors = [false, true]
                .map(|pin| crate::cell_style::special_detail_rgba_3d(shape.layer_id, name, pin));
            let Some((mut style, geometry, role, z0, z1)) =
                self.shape_style(shape, layer_index, role, band.z0, band.z1, &colors)
            else {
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
            instances.extend(pack_gpu_instance_3d(
                geometry,
                style,
                role,
                z0,
                z1,
                extra_flags,
            ));
        }

        let overlay_count = instances.len();
        let remaining_budget = total_budget - overlay_count;
        if remaining_budget == 0 {
            instances.push(crate::canvas_gpu3d::ground_grid_instance(world));
            return Some(instances);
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

        let mut layer_queries: Vec<_> = Vec::with_capacity(layers_with_bands.len());
        let mut total_query_shapes = 0usize;
        for &(layer_id, z0, z1) in &layers_with_bands {
            if cancelled() {
                return None;
            }
            let shapes = self.db.query_layer_intersect_records(layer_id, viewport);
            total_query_shapes += shapes.len();
            let layer_info = self.layers.iter().find(|l| l.layer_id == layer_id);
            let role = layer_info
                .map(|l| chip_display::LayerRole::from_metadata(&l.name, &l.layer_type))
                .unwrap_or(chip_display::LayerRole::Metal { level: 1 });

            let name = layer_info.map_or("", |l| l.name.as_str());
            let colors = [false, true]
                .map(|pin| crate::cell_style::special_detail_rgba_3d(layer_id, name, pin));
            layer_queries.push((
                LayerAppearance {
                    role,
                    z0,
                    z1,
                    colors,
                },
                shapes,
            ));
        }

        let pack = |shape: &ShapeRecord, layer: LayerAppearance| {
            if overlays.contains(&shape.id) {
                return None;
            }
            let (style, geometry, role, z0, z1) = self.shape_style(
                shape,
                layer_index,
                layer.role,
                layer.z0,
                layer.z1,
                &layer.colors,
            )?;
            pack_gpu_instance_3d(geometry, style, role, z0, z1, 0)
        };
        instances.reserve(remaining_budget.min(total_query_shapes));

        let prioritize = total_query_shapes > remaining_budget && !self.special_paths.is_empty();
        if prioritize {
            let mut details = Vec::new();
            for (layer, shapes) in &mut layer_queries {
                let mut groups = [Vec::new(), Vec::new()];
                let mut bulk = 0;
                for index in 0..shapes.len() {
                    if index % 4096 == 0 && cancelled() {
                        return None;
                    }
                    let shape = shapes[index];
                    let special = self.db.owner_for_shape(shape).and_then(|owner| {
                        let ty = OwnerType::from_raw(owner.owner_type)?;
                        if matches!(ty, OwnerType::Obs | OwnerType::InstancePinPortShape)
                            || (ty == OwnerType::InstanceBBox
                                && shape.layer_id == LAYOUT_GEOMETRY_LAYER)
                        {
                            self.special_paths.get(owner.path0).map(|_| ty)
                        } else {
                            None
                        }
                    });
                    if let Some(ty) = special {
                        if let Some(instance) = pack(shape, *layer) {
                            if ty == OwnerType::InstanceBBox {
                                if instances.len() < total_budget {
                                    instances.push(instance);
                                }
                            } else {
                                groups[usize::from(ty == OwnerType::InstancePinPortShape)]
                                    .push(shape);
                            }
                        }
                    } else {
                        shapes[bulk] = shape;
                        bulk += 1;
                    }
                }
                shapes.truncate(bulk);
                for group in groups {
                    if !group.is_empty() {
                        details.push((*layer, group));
                    }
                }
            }
            let footprints = instances.len() - overlay_count;
            let mut reserve = (remaining_budget / 3).saturating_sub(footprints);
            // Satisfy small groups first, then share spare slots equally among
            // the remaining layer/pin-kind groups. Sample across each whole group.
            details.sort_by_key(|(_, group)| group.len());
            let group_count = details.len();
            for (index, (layer, group)) in details.into_iter().enumerate() {
                let quota = reserve.div_ceil(group_count - index).min(group.len());
                for sample in 0..quota {
                    if cancelled() {
                        return None;
                    }
                    instances.extend(pack(group[sample * group.len() / quota], layer));
                }
                reserve -= quota;
            }
            total_query_shapes = layer_queries.iter().map(|(_, shapes)| shapes.len()).sum();
        }
        let bulk_budget = total_budget - instances.len();
        if bulk_budget > 0 {
            let stride = total_query_shapes.div_ceil(bulk_budget).max(1);
            let mut offset = 0;
            for (layer, shapes) in layer_queries {
                for shape in shapes.iter().skip(offset).step_by(stride) {
                    if cancelled() {
                        return None;
                    }
                    if instances.len() == total_budget {
                        break;
                    }
                    instances.extend(pack(shape, layer));
                }
                if prioritize {
                    offset = (offset + stride - shapes.len() % stride) % stride;
                }
            }
        }

        instances.push(crate::canvas_gpu3d::ground_grid_instance(world));
        Some(instances)
    }

    fn shape_style(
        &self,
        shape: &ShapeRecord,
        layers: &LayerRenderIndex,
        role: chip_display::LayerRole,
        z0: f32,
        z1: f32,
        colors: &[[u8; 4]; 2],
    ) -> Option<(LayerStyle, ShapeGeometry, chip_display::LayerRole, f32, f32)> {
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
        let owner_category = owner.and_then(|owner| {
            drawing_category_for_owner_with_context(
                &self.db,
                owner,
                Some(&self.clock_drivers),
                &self.special_paths,
            )
        });
        if !shape_is_visible_fast(
            shape,
            owner_type,
            owner_category,
            layers,
            &self.object_visibility,
        ) {
            return None;
        }
        let mut geometry = self.db.shape_geometry(shape);
        if let Some(pin) = special_detail_pin(owner_type, owner_category) {
            let mut style = *layers.get_style(shape.layer_id)?;
            style.rgba = colors[usize::from(pin)];
            let style = solid_owner_texture_style(style, 255, 255, 1);
            if let (false, ShapeGeometry::Rect(rect), Some((_, parent))) = (
                pin,
                &mut geometry,
                owner.and_then(|o| self.special_paths.get(o.path0)),
            ) {
                let coords = |r: Rect32| [r.lx, r.ly, r.hx, r.hy].map(i64::from);
                let [lx, ly, hx, hy] =
                    crate::cell_style::inset_special_obs_rect(coords(*rect), coords(parent))
                        .map(|v| v as i32);
                *rect = Rect32 { lx, ly, hx, hy };
            }
            let (z0, z1) = crate::cell_style::special_detail_z_band(z0, z1, pin);
            return Some((style, geometry, role, z0, z1));
        }
        let style = visible_style_for_shape_fast(shape, owner, owner_type, owner_category, layers)?;
        let (style, band) = cell_style_and_band(style, owner_category);
        let (role, z0, z1) = band.unwrap_or((role, z0, z1));
        Some((style, geometry, role, z0, z1))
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

fn cell_style_and_band(
    style: LayerStyle,
    category: Option<DrawingCategory>,
) -> (LayerStyle, Option<(chip_display::LayerRole, f32, f32)>) {
    let Some(kind) = category.and_then(DrawingCategory::instance_class) else {
        return (style, None);
    };
    let band = (style.layer_id == LAYOUT_GEOMETRY_LAYER).then(|| {
        let (z0, z1) = kind.z_band_3d();
        (chip_display::LayerRole::Overlap, z0, z1)
    });
    (kind.viewer_style_3d(style), band)
}
