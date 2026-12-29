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

pub(super) fn excluded_owner(kind: Option<OwnerType>) -> bool {
    matches!(
        kind,
        Some(
            OwnerType::TrackGrid
                | OwnerType::GCellGrid
                | OwnerType::Die
                | OwnerType::Core
                | OwnerType::Row
                | OwnerType::Region
                | OwnerType::Slot
        )
    )
}

// The picking ray must see the same inset as the visible obstruction.
pub(super) fn detail_geometry(
    geometry: ShapeGeometry,
    pin: bool,
    parent: Option<Rect32>,
) -> ShapeGeometry {
    let (false, ShapeGeometry::Rect(rect), Some(parent)) = (pin, geometry, parent) else {
        return geometry;
    };
    let coords = |r: Rect32| [r.lx, r.ly, r.hx, r.hy].map(i64::from);
    let [lx, ly, hx, hy] =
        crate::cell_style::inset_special_obs_rect(coords(rect), coords(parent)).map(|v| v as i32);
    ShapeGeometry::Rect(Rect32 { lx, ly, hx, hy })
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

    pub(super) fn base(viewer: &LoadedViewer) -> Self {
        let mut input = Self::new(viewer);
        input.selected = None;
        input.highlighted.clear();
        input.clock_highlight = None;
        for layer in input
            .layers
            .iter_mut()
            .filter(|l| l.layer_id != LAYOUT_GEOMETRY_LAYER)
            .take(128)
        {
            layer.visible = true;
        }
        input.object_visibility.set_all_visible(true);
        input
    }
    pub(super) fn overlay(viewer: &LoadedViewer) -> Vec<GpuShapeInstance3d> {
        let input = Self::new(viewer);
        let ids = overlay_shape_ids(input.selected, &input.highlighted);
        let mut result = Vec::with_capacity(ids.len().min(crate::canvas_gpu3d::MAX_3D_INSTANCES));
        let mut cache =
            OwnerCategoryCache::new(input.clock_drivers.clone(), input.special_paths.clone());
        input.append_overlay(
            &ids,
            &LayerRenderIndex::new(&input.layers),
            &mut cache,
            crate::canvas_gpu3d::MAX_3D_INSTANCES,
            &|| false,
            &mut result,
        );
        viewer.append_wire_overlay_3d(&mut result);
        // Overlay styling has already applied current object/layer visibility.
        for i in &mut result {
            i._pad = [128, 32];
        }
        result
    }
    pub(super) fn build_base_scene(
        &self,
        world: Rect32,
        viewport: Rect32,
        ids: &[LayerId],
        lod: Option<u8>,
        cancelled: &dyn Fn() -> bool,
    ) -> Option<Vec<GpuShapeInstance3d>> {
        if let Some(lod) = lod.filter(|_| self.db.view_tile_count() > 0) {
            let tiles = self.build_3d_overview_instances(world, viewport, lod, cancelled)?;
            if tiles.len() > 1 {
                // Tile counts aggregate object categories. Keep a bounded, maskable
                // sample alongside them for object filtering and exact highlights.
                let mut exact = self.build_exact_instances(
                    world,
                    viewport,
                    ids,
                    crate::canvas_gpu3d::OVERVIEW_INSTANCE_BUDGET,
                    cancelled,
                )?;
                for shape in &mut exact {
                    shape.flags |= crate::canvas_gpu3d::FLAG_OVERVIEW_SAMPLE;
                }
                exact.extend(tiles.into_iter().skip(1));
                return Some(exact);
            }
        }
        self.build_exact_instances(
            world,
            viewport,
            ids,
            crate::canvas_gpu3d::MAX_3D_INSTANCES.saturating_sub(100),
            cancelled,
        )
    }

    #[cfg(test)]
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
        if self.db.snapshot().is_instanced() {
            self.build_layers(world, query_layer_ids, total_budget, cancelled, |id| {
                self.db.physical_layer_primitives(id, viewport)
            })
        } else {
            self.build_layers(world, query_layer_ids, total_budget, cancelled, |id| {
                self.db
                    .query_layer_intersect_bounded(id, viewport, usize::MAX)
            })
        }
    }

    fn build_layers<S: RenderShape, I: Iterator<Item = S>>(
        &self,
        world: Rect32,
        query_layer_ids: &[LayerId],
        total_budget: usize,
        cancelled: &dyn Fn() -> bool,
        query: impl Fn(LayerId) -> I,
    ) -> Option<Vec<GpuShapeInstance3d>> {
        let layer_index = &LayerRenderIndex::new(&self.layers);
        let mut instances = Vec::new();

        let mut cache =
            OwnerCategoryCache::new(self.clock_drivers.clone(), self.special_paths.clone());
        let overlays = overlay_shape_ids(self.selected, &self.highlighted);
        self.append_overlay(
            &overlays,
            layer_index,
            &mut cache,
            total_budget,
            cancelled,
            &mut instances,
        )?;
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
            let count = query(layer_id).enumerate().try_fold(0, |_, (i, _)| {
                (i % 4096 != 0 || !cancelled()).then_some(i + 1)
            })?;
            total_query_shapes += count;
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
                layer_id,
                count,
            ));
        }

        let mut pack = |shape: S, layer: LayerAppearance| {
            if overlays.contains(&shape.id()) && shape.replaces_body() {
                return None;
            }
            let (style, geometry, role, z0, z1) = self.shape_style(
                &mut cache,
                shape,
                layer_index,
                layer.role,
                layer.z0,
                layer.z1,
                &layer.colors,
            )?;
            let mut inst = pack_gpu_instance_3d(geometry, style, role, z0, z1, 0)?;
            let owner = shape.owner(&self.db);
            inst._pad = [
                if shape.uses_layer(owner.and_then(|o| OwnerType::from_raw(o.owner_type))) {
                    layer_index.gpu_slot(shape.layer()) as u32
                } else {
                    128
                },
                owner
                    .and_then(|o| cache.get(0, &self.db, o))
                    .map_or(32, |c| c as u32),
            ];
            Some(inst)
        };
        instances.reserve(remaining_budget.min(total_query_shapes));

        let prioritize = total_query_shapes > remaining_budget && !self.special_paths.is_empty();
        let special_type = |shape: S| {
            shape.owner(&self.db).and_then(|owner| {
                let ty = OwnerType::from_raw(owner.owner_type)?;
                (matches!(ty, OwnerType::Obs | OwnerType::InstancePinPortShape)
                    || (ty == OwnerType::InstanceBBox && shape.layer() == LAYOUT_GEOMETRY_LAYER))
                    .then(|| self.special_paths.get(owner.path0).map(|_| ty))
                    .flatten()
            })
        };
        if prioritize {
            let mut details = Vec::new();
            for (layer, layer_id, count) in &mut layer_queries {
                let mut groups = [0usize; 2];
                let mut bulk = 0;
                for (index, shape) in query(*layer_id).enumerate() {
                    if index % 4096 == 0 && cancelled() {
                        return None;
                    }
                    let special = special_type(shape);
                    if let Some(ty) = special {
                        if let Some(instance) = pack(shape, *layer) {
                            if ty == OwnerType::InstanceBBox {
                                if instances.len() < total_budget {
                                    instances.push(instance);
                                }
                            } else {
                                groups[usize::from(ty == OwnerType::InstancePinPortShape)] += 1;
                            }
                        }
                    } else {
                        bulk += 1;
                    }
                }
                *count = bulk;
                for (ty, count) in [OwnerType::Obs, OwnerType::InstancePinPortShape]
                    .into_iter()
                    .zip(groups)
                {
                    if count > 0 {
                        details.push((*layer, *layer_id, ty, count));
                    }
                }
            }
            let footprints = instances.len() - overlay_count;
            let mut reserve = (remaining_budget / 3).saturating_sub(footprints);
            // Satisfy small groups first, then share spare slots equally among
            // the remaining layer/pin-kind groups. Sample across each whole group.
            details.sort_by_key(|(_, _, _, count)| *count);
            let group_count = details.len();
            for (index, (appearance, layer_id, ty, count)) in details.into_iter().enumerate() {
                let quota = reserve.div_ceil(group_count - index).min(count);
                if quota == 0 {
                    break;
                }
                let mut sampled = 0;
                let mut seen = 0;
                for (i, shape) in query(layer_id).enumerate() {
                    if i % 4096 == 0 && cancelled() {
                        return None;
                    }
                    if special_type(shape) != Some(ty) {
                        continue;
                    }
                    if let Some(instance) = pack(shape, appearance) {
                        if seen == (sampled as u128 * count as u128 / quota as u128) as usize {
                            instances.push(instance);
                            sampled += 1;
                            if sampled == quota {
                                break;
                            }
                        }
                        seen += 1;
                    }
                }
                reserve -= sampled;
            }
            total_query_shapes = layer_queries.iter().map(|(_, _, count)| count).sum();
        }
        let bulk_budget = total_budget - instances.len();
        if bulk_budget > 0 {
            let stride = total_query_shapes.div_ceil(bulk_budget).max(1);
            let mut offset = 0;
            for (layer, layer_id, count) in layer_queries {
                for shape in query(layer_id)
                    .filter(|s| !prioritize || special_type(*s).is_none())
                    .skip(offset)
                    .step_by(stride)
                {
                    if cancelled() {
                        return None;
                    }
                    if instances.len() == total_budget {
                        break;
                    }
                    instances.extend(pack(shape, layer));
                }
                if prioritize {
                    offset = (offset + stride - count % stride) % stride;
                }
            }
        }

        instances.push(crate::canvas_gpu3d::ground_grid_instance(world));
        Some(instances)
    }

    fn append_overlay(
        &self,
        overlays: &BTreeSet<ShapeId>,
        layer_index: &LayerRenderIndex,
        cache: &mut OwnerCategoryCache,
        total_budget: usize,
        cancelled: &dyn Fn() -> bool,
        instances: &mut Vec<GpuShapeInstance3d>,
    ) -> Option<()> {
        for shape in overlays.iter().flat_map(|&id| self.db.shape_parts(id)) {
            let shape_id = shape.shape_id;
            if instances.len() >= total_budget {
                break;
            }
            if cancelled() {
                return None;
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
            let name = layer_info.map_or("", |l| l.name.as_str());
            let colors = [false, true]
                .map(|pin| crate::cell_style::special_detail_rgba_3d(shape.layer_id, name, pin));
            let Some((mut style, geometry, role, z0, z1)) =
                self.shape_style(cache, shape, layer_index, role, band.z0, band.z1, &colors)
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

        Some(())
    }

    fn shape_style(
        &self,
        cache: &mut OwnerCategoryCache,
        shape: impl RenderShape,
        layers: &LayerRenderIndex,
        role: chip_display::LayerRole,
        z0: f32,
        z1: f32,
        colors: &[[u8; 4]; 2],
    ) -> Option<(LayerStyle, ShapeGeometry, chip_display::LayerRole, f32, f32)> {
        let owner = shape.owner(&self.db);
        let owner_type = owner.and_then(|owner| OwnerType::from_raw(owner.owner_type));
        if !shape.drawable(&self.db, &self.special_paths) || excluded_owner(owner_type) {
            return None;
        }
        let owner_category = owner.and_then(|owner| cache.get(0, &self.db, owner));
        if !shape_is_visible_fast(
            shape,
            owner_type,
            owner_category,
            layers,
            &self.object_visibility,
        ) {
            return None;
        }
        let geometry = shape.geometry(&self.db);
        if let Some(pin) = special_detail_pin(owner_type, owner_category) {
            let mut style = *layers.get_style(shape.layer())?;
            style.rgba = colors[usize::from(pin)];
            let style = solid_owner_texture_style(style, 255, 255, 1);
            let parent = owner
                .and_then(|o| self.special_paths.get(o.path0))
                .map(|(_, bbox)| bbox);
            let geometry = detail_geometry(geometry, pin, parent);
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
            let slot = gpu_layers::physical_layers(&self.layers)
                .find(|(_, l)| l.layer_id == layer.0.layer_id)
                .map_or(128, |(slot, _)| slot);
            for tile in
                overview_tiles_for_layer(&self.db, preferred_lod, layer.0.layer_id, viewport, world)
            {
                if cancelled() {
                    return None;
                }
                if crate::canvas_gpu3d::push_overview_tile_instance(
                    &mut instances,
                    tile.bbox,
                    tile.shape_count,
                    layer.1.z0,
                    layer.1.z1,
                    &layer.0.style,
                    role,
                ) {
                    instances.last_mut().unwrap()._pad = [u32::from(slot), 32];
                }
                if instances.len() >= crate::canvas_gpu3d::MAX_3D_INSTANCES {
                    return Some(instances);
                }
            }
        }
        Some(instances)
    }
}

#[cfg(test)]
#[test]
fn instanced_3d_highlights_all_via_parts_and_preserves_cell_details() {
    use crate::canvas_gpu3d::{FLAG_HIGHLIGHTED, FLAG_SELECTED};
    use crate::v2_fixture::WORLD;
    crate::v2_fixture::pair(|_, db| {
        let mut visibility = ObjectVisibility::default();
        visibility.set_all_visible(true);
        let input = BuildInput {
            clock_drivers: db_clock_drivers(&db),
            special_paths: Arc::new(SpecialInstancePaths::from_db(&db)),
            db: Arc::new(db),
            layers: (1..=3)
                .map(|i| crate::app::tests::layer_state(i, true))
                .collect(),
            layer_stack: chip_display::LayerStack { bands: vec![] },
            object_visibility: visibility,
            selected: Some(3),
            highlighted: [4, 5].into(),
            clock_highlight: None,
        };
        let result = input
            .build_exact_instances(WORLD, WORLD, &[0, 1, 2, 3], 100, &|| false)
            .unwrap();
        let selected: Vec<_> = result
            .iter()
            .filter(|i| i.flags & FLAG_SELECTED != 0)
            .map(|i| i.rect_dbu)
            .collect();
        assert_eq!(
            selected,
            [
                [420, 355, 580, 445],
                [475, 375, 525, 425],
                [450, 330, 550, 470]
            ]
        );
        assert_eq!(
            result
                .iter()
                .filter(|i| i.flags & FLAG_HIGHLIGHTED != 0)
                .count(),
            2
        );
        assert!(result.iter().any(|i| i.rect_dbu == [250, 300, 500, 450]));
    });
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
