use super::*;
use crate::camera3d::Ray3;
#[cfg(test)]
use crate::camera3d::Vec3;
use crate::canvas_gpu3d::{
    build_gpu_instances_3d_with_flags, ground_grid_instance, overview_lod_level,
    push_overview_tile_instance, GpuShapeInstance3d, FLAG_CLOCK_TREE_CHILD, FLAG_CLOCK_TREE_PARENT,
    FLAG_HIGHLIGHTED, FLAG_SELECTED, MAX_3D_INSTANCES,
};
use chip_model::{LinePayload, PointPayload};
use chip_view_backend::replay_lod::{pick_replay_3d, ReplayRayBox};
use chip_view_backend::{QueryRect, RenderBatch, RenderPrimitive};

const MAX_OVERVIEW_HIGHLIGHTS: usize = 4096;

fn layer_id(primitive: &RenderPrimitive) -> Option<LayerId> {
    primitive.layer.try_into().ok()
}

fn geometry(batch: &RenderBatch, primitive: &RenderPrimitive) -> Option<ShapeGeometry> {
    let first = primitive.first_vertex as usize;
    let points = batch
        .vertices
        .get(first..first + primitive.vertex_count as usize)?;
    let point = |p: &chip_view_backend::RenderVertex| Point32 { x: p.x, y: p.y };
    match (primitive.kind, points) {
        (1, [a, b]) => Some(ShapeGeometry::Line(LinePayload {
            begin: point(a),
            end: point(b),
            width: primitive.width,
            flags: primitive.flags,
        })),
        (2 | 3, [first, rest @ ..]) => {
            let mut bbox = Rect32 {
                lx: first.x,
                ly: first.y,
                hx: first.x,
                hy: first.y,
            };
            for p in rest {
                bbox.lx = bbox.lx.min(p.x);
                bbox.ly = bbox.ly.min(p.y);
                bbox.hx = bbox.hx.max(p.x);
                bbox.hy = bbox.hy.max(p.y);
            }
            Some(ShapeGeometry::Rect(bbox))
        }
        (4, [p]) => Some(ShapeGeometry::Point(PointPayload {
            point: point(p),
            ..Default::default()
        })),
        _ => None,
    }
}

fn includes_instance_details(viewport: Rect32, world: Rect32) -> bool {
    let close = |lo: i32, hi: i32, world_lo: i32, world_hi: i32| {
        u64::from(lo.abs_diff(hi)) * 4 < u64::from(world_lo.abs_diff(world_hi))
    };
    close(viewport.lx, viewport.hx, world.lx, world.hx)
        && close(viewport.ly, viewport.hy, world.ly, world.hy)
}

fn instance_details(
    native: &NativeCanvasScene,
    viewport: Rect32,
    layers: &[LayerId],
    categories: &[bool; 32],
    limit: usize,
) -> Option<RenderBatch> {
    if layers.is_empty() {
        return None;
    }
    let layers = layers.iter().copied().map(u64::from).collect::<Vec<_>>();
    let mask = (u32::from(categories[8]) << 8) | (u32::from(categories[12]) << 12);
    native.query_instance_details(viewport, &layers, mask, limit.min(48_000))
}

impl LoadedViewer {
    pub(super) fn build_native_3d_instances(
        &self,
        native: &NativeCanvasScene,
        world: Rect32,
        viewport: Rect32,
        layers: &[LayerId],
        use_overview: bool,
    ) -> Vec<GpuShapeInstance3d> {
        let categories = self.visible_category_mask();
        let selected = native.selected_detail().map(|detail| detail.entity_id);
        let area_selection = native
            .session()
            .canvas_selection()
            .area_ids
            .into_iter()
            .collect::<BTreeSet<_>>();
        let connected_net = native.highlighted_connected_net();
        let mut seen = BTreeSet::new();
        let priority = selected
            .into_iter()
            .chain(self.clock_tree_overlay.shape_ids().iter().copied())
            .chain(area_selection.iter().copied())
            .chain(self.highlighted.iter().copied())
            .filter(|id| seen.insert(*id))
            .collect::<Vec<_>>();
        let mut result = vec![ground_grid_instance(world)];
        if use_overview {
            let overview = native.query_3d_overview(
                viewport,
                overview_lod_level(self.camera_ctrl_3d.current, world),
                &categories,
            );
            for tile in overview.tiles {
                for coverage in tile.layers {
                    let Ok(id) = LayerId::try_from(coverage.layer) else {
                        continue;
                    };
                    let Some(layer) = self
                        .layers
                        .iter()
                        .find(|entry| entry.layer_id == id && entry.visible)
                    else {
                        continue;
                    };
                    let Some(band) = self.layer_stack.band(id) else {
                        continue;
                    };
                    push_overview_tile_instance(
                        &mut result,
                        Rect32 {
                            lx: coverage.ll_x,
                            ly: coverage.ll_y,
                            hx: coverage.ur_x,
                            hy: coverage.ur_y,
                        },
                        coverage.shape_count,
                        band.z0,
                        band.z1,
                        &layer.style,
                        LayerRole::from_metadata(&layer.name, &layer.layer_type),
                    );
                }
            }
        }
        let overview_ready = result.len() > 1;
        let remaining = MAX_3D_INSTANCES.saturating_sub(result.len());
        let batch = if overview_ready {
            let layers = layers.iter().copied().map(u64::from).collect::<Vec<_>>();
            let category_mask = categories
                .iter()
                .enumerate()
                .fold(0u32, |mask, (index, visible)| {
                    mask | (u32::from(*visible) << index)
                });
            let excluded = (1 << 3) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 13) | (1 << 15);
            native
                .session()
                .render_highlights(
                    &QueryRect {
                        ll_x: viewport.lx,
                        ll_y: viewport.ly,
                        ur_x: viewport.hx,
                        ur_y: viewport.hy,
                    },
                    &layers,
                    category_mask & !excluded,
                    &priority,
                    connected_net,
                    remaining.min(MAX_OVERVIEW_HIGHLIGHTS),
                )
                .map_err(|error| log::warn!("native 3D overview highlight query failed: {error}"))
                .ok()
        } else {
            native.query_3d(
                viewport,
                layers,
                &categories,
                &priority,
                connected_net,
                remaining,
            )
        };
        let Some(batch) = batch else {
            return result;
        };
        let details = (!overview_ready && includes_instance_details(viewport, world))
            .then(|| {
                instance_details(
                    native,
                    viewport,
                    layers,
                    &categories,
                    (MAX_3D_INSTANCES - 1).saturating_sub(batch.primitives.len()),
                )
            })
            .flatten();
        let priority_detail_ids = batch
            .primitives
            .iter()
            .filter_map(|primitive| {
                matches!(primitive.entity_id >> 60, 5 | 6).then_some(primitive.entity_id)
            })
            .collect::<BTreeSet<_>>();
        let detail_shapes = details.iter().flat_map(|details| {
            details
                .primitives
                .iter()
                .filter(|primitive| !priority_detail_ids.contains(&primitive.entity_id))
                .map(move |primitive| (details, primitive))
        });
        let shapes = batch
            .primitives
            .iter()
            .map(|primitive| (&batch, primitive))
            .chain(detail_shapes)
            .filter_map(|(batch, primitive)| {
                let layer_id = layer_id(primitive)?;
                let band = self.layer_stack.band(layer_id)?;
                let layer = self
                    .layers
                    .iter()
                    .find(|entry| entry.layer_id == layer_id && entry.visible);
                let (mut style, role) = if layer_id == LAYOUT_GEOMETRY_LAYER {
                    (layout_geometry_layer_style(), LayerRole::Overlap)
                } else {
                    let layer = layer?;
                    (
                        layer.style.clone(),
                        LayerRole::from_metadata(&layer.name, &layer.layer_type),
                    )
                };
                let id = primitive.entity_id;
                let mut flags = 0;
                if selected == Some(id) || area_selection.contains(&id) {
                    style.rgba = [76, 196, 255, 230];
                    flags |= FLAG_SELECTED;
                } else if let Some(role) = self
                    .clock_tree_overlay
                    .highlight()
                    .and_then(|entry| entry.role_for(id))
                {
                    let (rgba, flag) = match role {
                        clock_tree::ClockTreeHighlightRole::Parent => {
                            ([74, 222, 128, 220], FLAG_CLOCK_TREE_PARENT)
                        }
                        clock_tree::ClockTreeHighlightRole::Child => {
                            ([255, 166, 64, 220], FLAG_CLOCK_TREE_CHILD)
                        }
                    };
                    style.rgba = rgba;
                    flags |= flag;
                } else if self.highlighted.contains(&id) {
                    style.rgba = [255, 214, 90, 210];
                    flags |= FLAG_HIGHLIGHTED;
                } else if connected_net == Some(primitive.net) {
                    style.rgba = [255, 124, 212, 230];
                    flags |= FLAG_HIGHLIGHTED;
                }
                Some((
                    geometry(batch, primitive)?,
                    style,
                    role,
                    chip_display::MaterialKind::from_role(role),
                    band.z0,
                    band.z1,
                    flags,
                ))
            });
        let highlighted = build_gpu_instances_3d_with_flags(shapes);
        if overview_ready {
            // The scene uses a Less depth test. Submit exact accents before
            // tiles so coplanar tile faces preserve the highlighted surface.
            result.splice(1..1, highlighted);
        } else {
            result.extend(highlighted);
        }
        result
    }

    pub(super) fn pick_native_shape_at_3d(
        &self,
        native: &NativeCanvasScene,
        ray: Ray3,
        world: Rect32,
        layers: &[LayerId],
        detail_viewport: Rect32,
    ) -> Option<ShapeId> {
        let scale = self.camera_ctrl_3d.current.z_scale;
        let clip = if self.z_cut_ratio_3d > 0.001 {
            (self.layer_stack.height() * (1.0 - self.z_cut_ratio_3d)).max(1.0)
        } else {
            self.layer_stack.height()
        };
        let points = [
            ray.intersect_z_plane(0.0),
            ray.intersect_z_plane(clip * scale),
        ];
        let envelope = points
            .into_iter()
            .flatten()
            .map(|p| Rect32 {
                lx: p.x.floor() as i32,
                ly: p.y.floor() as i32,
                hx: p.x.ceil() as i32,
                hy: p.y.ceil() as i32,
            })
            .reduce(|mut a, b| {
                a.include(b);
                a
            })
            .unwrap_or(world);
        // Match the display widths of thin lines and point markers during hit testing.
        let envelope = Rect32 {
            lx: envelope.lx.saturating_sub(80),
            ly: envelope.ly.saturating_sub(80),
            hx: envelope.hx.saturating_add(80),
            hy: envelope.hy.saturating_add(80),
        };
        let categories = self.visible_category_mask();
        let batch = native.query_3d(envelope, layers, &categories, &[], None, 16_384)?;
        let details = includes_instance_details(detail_viewport, world)
            .then(|| instance_details(native, envelope, layers, &categories, 16_384))
            .flatten();
        let mut candidates = std::iter::once(&batch)
            .chain(details.as_ref())
            .flat_map(|batch| {
                batch
                    .primitives
                    .iter()
                    .map(move |primitive| (batch, primitive))
            })
            .filter_map(|(batch, primitive)| {
                let rect = shape_xy_rect(geometry(batch, primitive)?)?;
                let band = self.layer_stack.band(layer_id(primitive)?)?;
                let top = band.z1.max(band.z0 + 1.0).min(clip);
                if top < band.z0 {
                    return None;
                }
                Some((
                    primitive.entity_id,
                    ReplayRayBox {
                        slot: 0,
                        low: [rect.lx as f32, rect.ly as f32, band.z0 * scale],
                        high: [rect.hx as f32, rect.hy as f32, top * scale],
                    },
                ))
            })
            .collect::<Vec<_>>();
        // The CXX picker keeps the first candidate on a depth tie.
        candidates.sort_unstable_by_key(|&(id, _)| id);
        let boxes = candidates
            .iter()
            .enumerate()
            .map(|(slot, (_, bounds))| ReplayRayBox {
                slot,
                low: bounds.low,
                high: bounds.high,
            })
            .collect::<Vec<_>>();
        let slot = pick_replay_3d(
            &[ray.origin.x, ray.origin.y, ray.origin.z],
            &[ray.direction.x, ray.direction.y, ray.direction.z],
            &boxes,
        );
        candidates.get(slot).map(|&(id, _)| id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn viewer_from_fixture(def: &str) -> LoadedViewer {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../crates/chip-view-backend/tests/fixtures");
        let prepared = PreparedViewer::from_native(
            NativeCanvasSource::LefDef {
                def: fixtures.join(def),
                lefs: vec![fixtures.join("placed_pin.lef")],
            },
            None,
        )
        .unwrap();
        let mut viewer = LoadedViewer::new(
            chip_display::ColorTheme::Vivid,
            prepared,
            false,
            false,
            None,
            None,
            None,
            Default::default(),
            wgpu::TextureFormat::Bgra8Unorm,
            crate::RenderMode::EguiOnly,
        );
        viewer.rebuild_layer_stack();
        viewer
    }

    #[test]
    fn native_3d_overview_keeps_selected_search_and_clock_highlights() {
        let mut viewer = viewer_from_fixture("bus_search.def");
        let m1 = viewer
            .layers
            .iter()
            .find(|layer| layer.name == "M1")
            .unwrap()
            .layer_id;
        let native = viewer.native_canvas.as_mut().unwrap();
        native.select_at(Point32 { x: 1500, y: 1000 }, 0, &[m1], &[true; 32]);
        assert!(native.selected_detail().is_some());
        let signal_shapes = |name: &str| {
            native
                .clock_tree_net_shapes(name)
                .into_iter()
                .filter(|id| {
                    native.session().entity_detail(*id).drawing_category
                        == DrawingCategory::NetSignal as u8
                })
                .collect::<BTreeSet<_>>()
        };
        viewer.highlighted = signal_shapes("BUS[1]");
        let parent_shapes = signal_shapes("other");
        assert!(!viewer.highlighted.is_empty());
        assert!(!parent_shapes.is_empty());
        viewer.clock_tree_overlay.set(
            crate::clock_tree::ClockTreeSelection {
                clock: 0,
                node: Some(0),
            },
            Some(clock_tree::ClockTreeHighlight {
                parent_shapes: parent_shapes.clone(),
                ..Default::default()
            }),
            &parent_shapes,
        );
        let native = viewer.native_canvas.as_ref().unwrap();
        let world = native.bounds();
        let instances = viewer.build_native_3d_instances(native, world, world, &[m1], true);
        assert!(instances
            .iter()
            .any(|instance| instance.flags & crate::canvas_gpu3d::FLAG_OVERVIEW_TILE != 0));
        for flag in [FLAG_SELECTED, FLAG_HIGHLIGHTED, FLAG_CLOCK_TREE_PARENT] {
            assert!(
                instances.iter().any(|instance| instance.flags & flag != 0),
                "missing highlight flag {flag}"
            );
        }
        let first_tile = instances
            .iter()
            .position(|instance| instance.flags & crate::canvas_gpu3d::FLAG_OVERVIEW_TILE != 0)
            .unwrap();
        assert!(instances[1..first_tile]
            .iter()
            .any(|instance| instance.flags & FLAG_SELECTED != 0));
        let outside = Rect32 {
            lx: 4000,
            ly: 4000,
            hx: 6500,
            hy: 6500,
        };
        let highlights = FLAG_SELECTED | FLAG_HIGHLIGHTED | FLAG_CLOCK_TREE_PARENT;
        assert!(viewer
            .build_native_3d_instances(native, world, outside, &[m1], true)
            .iter()
            .all(|instance| instance.flags & highlights == 0));
        assert!(viewer
            .build_native_3d_instances(native, world, world, &[], true)
            .iter()
            .all(|instance| instance.flags & highlights == 0));
        viewer
            .object_visibility
            .set_category_visible(DrawingCategory::NetSignal, false);
        let native = viewer.native_canvas.as_ref().unwrap();
        assert!(viewer
            .build_native_3d_instances(native, world, world, &[m1], true)
            .iter()
            .all(|instance| instance.flags & highlights == 0));
    }

    #[test]
    fn native_3d_picker_selects_visible_instance_pin_via() {
        let mut viewer = viewer_from_fixture("placed_pin.def");
        let layer = |name: &str| {
            viewer
                .layers
                .iter()
                .find(|layer| layer.name == name)
                .unwrap()
                .layer_id
        };
        let (cut, bottom) = (layer("V1"), layer("M1"));
        let native = viewer.native_canvas.as_ref().unwrap();
        let ray = Ray3 {
            origin: Vec3::new(2250.0, 1700.0, 100_000.0),
            direction: Vec3::new(0.0, 0.0, -1.0),
        };
        let close = Rect32 {
            lx: 1700,
            ly: 1400,
            hx: 2800,
            hy: 2000,
        };
        let picked = viewer
            .pick_native_shape_at_3d(native, ray, native.bounds(), &[cut, bottom], close)
            .expect("the near view displays the pin via");
        let detail = native.session().entity_detail(picked);
        assert_eq!(detail.layer, u64::from(cut));
        assert_eq!(detail.owner_name, "U_N/A");
        assert_eq!(detail.vias[0].name, "V12");
        assert!(viewer
            .pick_native_shape_at_3d(native, ray, native.bounds(), &[cut], native.bounds())
            .is_none());
        assert!(viewer
            .pick_native_shape_at_3d(native, ray, native.bounds(), &[], close)
            .is_none());
        viewer.z_cut_ratio_3d = 1.0;
        let native = viewer.native_canvas.as_ref().unwrap();
        assert!(viewer
            .pick_native_shape_at_3d(native, ray, native.bounds(), &[cut], close)
            .is_none());
    }

    #[test]
    fn native_3d_exact_highlights_a_pin_outside_the_detail_zoom() {
        let mut viewer = viewer_from_fixture("placed_pin.def");
        let cut = viewer
            .layers
            .iter()
            .find(|layer| layer.name == "V1")
            .unwrap()
            .layer_id;
        let native = viewer.native_canvas.as_mut().unwrap();
        native.select_at(Point32 { x: 2250, y: 1700 }, 0, &[cut], &[true; 32]);
        assert_eq!(native.selected_detail().unwrap().owner_name, "U_N/A");
        let native = viewer.native_canvas.as_ref().unwrap();
        let world = native.bounds();
        assert!(viewer
            .build_native_3d_instances(native, world, world, &[cut], false)
            .iter()
            .any(|instance| instance.flags & FLAG_SELECTED != 0));
    }
}
