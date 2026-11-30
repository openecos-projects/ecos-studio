use super::*;

#[path = "cpu_label_collection.rs"]
mod label_collection;

#[path = "cpu_scene_stream.rs"]
mod stream;

#[path = "cpu_selection_refresh.rs"]
mod selection;
pub(super) use selection::collect_labels;
pub(super) use selection::promoted;
pub(super) use selection::refresh_labels;

#[cfg(target_os = "linux")]
#[path = "cpu_initial_progress.rs"]
mod initial;
#[cfg(all(test, target_os = "linux"))]
pub(super) use initial::build_initial_scene_with_budget;
#[cfg(target_os = "linux")]
pub(super) use initial::{build_initial_scene, build_ui_initial_scene};

pub(super) use stream::build_raster_stream;
#[cfg(test)]
pub(super) use stream::build_streaming;
#[cfg(target_os = "linux")]
pub(super) use stream::{build_command_stream, PaintPacket};

/// Receives shape boundaries around the ordered paint commands from one record.
/// Sinks that retain inputs must also retain records producing no commands.
pub(super) trait SceneSink: chip_render::geometry2d::PaintSink {
    fn collect_labels(&self) -> bool {
        true
    }

    fn capture_priority(&self) -> bool {
        self.collect_labels()
    }

    fn begin_shape(
        &mut self,
        _bbox: Rect32,
        _geometry: chip_view_db::ShapeGeometry,
        _style: chip_display::LayerStyle,
    ) {
    }

    fn end_shape(&mut self) {}
}

impl SceneSink for geometry::GeometryMeshSink {}

#[cfg(any(test, not(target_os = "linux")))]
pub(in crate::app) fn build_scene(
    request: &SceneRequest,
    is_current: impl Fn() -> bool + Sync,
) -> Option<CpuScene> {
    let workers = worker_count();
    build_with_workers(request, &is_current, workers)
}

pub(super) fn worker_count() -> usize {
    thread::available_parallelism()
        .map_or(1, usize::from)
        .div_ceil(2)
        .clamp(1, 8)
}

pub(super) fn build_with_workers(
    request: &SceneRequest,
    is_current: &(impl Fn() -> bool + Sync),
    workers: usize,
) -> Option<CpuScene> {
    let started = Instant::now();
    let mut ids = Vec::new();
    for &layer in &request.layer_ids {
        ids.extend_from_slice(&request.special_paths.ordered_layer_indices(
            &request.db,
            layer,
            request.key.viewport,
        ));
    }
    let query_duration = started.elapsed();
    if !is_current() {
        return None;
    }
    let chunk_size = ids.len().div_ceil(workers).max(1);
    let chunks = thread::scope(|scope| {
        let tasks: Vec<_> = ids
            .chunks(chunk_size)
            .map(|ids| {
                scope.spawn(move || {
                    build_chunk_indices(
                        request,
                        ids,
                        is_current,
                        geometry::GeometryOutput::Reference,
                    )
                })
            })
            .collect();
        tasks
            .into_iter()
            .map(|task| task.join().expect("exact geometry worker panicked"))
            .collect::<Option<Vec<_>>>()
    })?;
    let mut scene = empty_scene(&request.key, Arc::clone(&request.pattern_textures));
    for mut chunk in chunks {
        merge_priority(&mut scene, &mut chunk, is_current)?;
        scene.meshes.extend(chunk.meshes);
        scene.labels.append(chunk.labels);
        scene.drawn += chunk.drawn;
        scene.primitives += chunk.primitives;
        scene.filter_duration = scene.filter_duration.max(chunk.filter_duration);
    }
    scene.query_duration = query_duration;
    if request.key.cache_overlays {
        let (meshes, drawn) = overlays::build(request, is_current)?;
        scene.meshes.extend(meshes);
        scene.overlay_drawn = drawn;
    }
    if !request.glow {
        scene.prepare_fallback();
    }
    scene.build_duration = started.elapsed();
    scene.pipeline_duration = scene.build_duration;
    finish_priority(request, &mut scene, is_current);
    is_current().then_some(scene)
}

pub(super) fn empty_scene(key: &SceneKey, pattern_textures: Arc<PatternTextureSet>) -> CpuScene {
    CpuScene {
        key: key.clone(),
        pattern_textures,
        generation: 0,
        meshes: Vec::new(),
        fallback_meshes: OnceLock::new(),
        labels: Default::default(),
        drawn: 0,
        primitives: 0,
        build_duration: Duration::ZERO,
        pipeline_duration: Duration::ZERO,
        query_duration: Duration::ZERO,
        filter_duration: Duration::ZERO,
        bitmap: None,
        retained: None,
        raster_duration: Duration::ZERO,
        completed_labels: Arc::default(),
        overlay_drawn: 0,
        initial_records: None,
        priority: None,
        priority_collector: None,
        world_source: None,
    }
}

fn build_chunk(
    request: &SceneRequest,
    ids: &[ShapeId],
    is_current: &(impl Fn() -> bool + Sync),
    output: geometry::GeometryOutput,
) -> Option<CpuScene> {
    let shapes = request.db.shape_records_by_id(ids);
    build_chunk_from_shapes(request, shapes, is_current, output)
}

pub(super) fn build_chunk_indices(
    request: &SceneRequest,
    indices: &[usize],
    is_current: &(impl Fn() -> bool + Sync),
    output: geometry::GeometryOutput,
) -> Option<CpuScene> {
    let shapes = request.db.shape_records_at(indices);
    build_chunk_from_shapes(request, shapes, is_current, output)
}

fn build_chunk_from_shapes<'a>(
    request: &SceneRequest,
    shapes: impl Iterator<Item = &'a ShapeRecord>,
    is_current: &(impl Fn() -> bool + Sync),
    output: geometry::GeometryOutput,
) -> Option<CpuScene> {
    let key = &request.key;
    let sink = match output {
        geometry::GeometryOutput::Reference => geometry::GeometryMeshSink::new_with_patterns(
            request.tessellator.clone(),
            key.canvas,
            key.tessellation,
            Arc::clone(&request.pattern_textures),
        ),
        geometry::GeometryOutput::ExactRaster => {
            geometry::GeometryMeshSink::for_raster_with_patterns(
                request.tessellator.clone(),
                key.canvas,
                key.tessellation,
                key.pixels_per_point,
                Arc::clone(&request.pattern_textures),
            )
        }
    };
    let (mut scene, sink) = build_chunk_sink_records(request, shapes, is_current, sink)?;
    scene.meshes = prepare_meshes(sink.finish());
    is_current().then_some(scene)
}

fn build_chunk_sink<Sink: SceneSink>(
    request: &SceneRequest,
    ids: &[ShapeId],
    is_current: &(impl Fn() -> bool + Sync),
    sink: Sink,
) -> Option<(CpuScene, Sink)> {
    let shapes = request.db.shape_records_by_id(ids);
    build_chunk_sink_records(request, shapes, is_current, sink)
}

pub(super) fn build_chunk_sink_indices<Sink: SceneSink>(
    request: &SceneRequest,
    indices: &[usize],
    is_current: &(impl Fn() -> bool + Sync),
    sink: Sink,
) -> Option<(CpuScene, Sink)> {
    let shapes = request.db.shape_records_at(indices);
    build_chunk_sink_records(request, shapes, is_current, sink)
}

fn build_chunk_sink_records<'a, Sink: SceneSink>(
    request: &SceneRequest,
    records: impl Iterator<Item = &'a ShapeRecord>,
    is_current: &(impl Fn() -> bool + Sync),
    mut sink: Sink,
) -> Option<(CpuScene, Sink)> {
    let key = &request.key;
    let filter_started = Instant::now();
    let all_visible = key.visibility.is_all_visible();
    let mut owner_cache = OwnerCategoryCache::new(
        Arc::clone(&request.clock_drivers),
        Arc::clone(&request.special_paths),
    );
    let mut shapes = Vec::new();
    let owners = request.db.shape_owners();
    let geometry_view = request.db.shape_geometry_view();
    for (index, shape) in records.enumerate() {
        if index % 1024 == 0 && !is_current() {
            return None;
        }
        if request.special_paths.suppressed(&request.db, shape) || !is_renderable_shape(shape) {
            continue;
        }
        let owner = owners.for_shape(shape);
        let owner_type = owner.and_then(|owner| OwnerType::from_raw(owner.owner_type));
        let special_detail = owner.is_some_and(|o| request.special_paths.contains_detail(o));
        if !special_detail && !request.zoom_rules.is_drawn_at_zoom(owner_type, key.zoom) {
            continue;
        }
        let category =
            if all_visible && owner_type != Some(OwnerType::InstanceBBox) && !special_detail {
                None
            } else {
                owner.and_then(|owner| owner_cache.get(key.epoch, &request.db, owner))
            };
        if !shape_is_visible_fast(
            shape,
            owner_type,
            category,
            &request.layers,
            &key.visibility,
        ) {
            continue;
        }
        let Some(style) =
            visible_style_for_shape_fast(shape, owner, owner_type, category, &request.layers)
        else {
            continue;
        };
        shapes.push((shape, owner, geometry_view.geometry(shape), style));
    }
    let mut scene = empty_scene(key, Arc::clone(&request.pattern_textures));
    if sink.capture_priority() {
        scene.priority_collector = PriorityBuilder::new(request);
    }
    scene.filter_duration = filter_started.elapsed();
    let pass = chip_render::geometry2d::GeometryPass::new(key.world, key.canvas, key.zoom, key.pan);
    let mut label_candidates = label_collection::Collector::default();
    for (index, (shape, owner, geometry, style)) in shapes.iter().enumerate() {
        if index % 1024 == 0 && !is_current() {
            return None;
        }
        if let Some(priority) = &mut scene.priority_collector {
            priority.observe(shape.id, shape.bbox, *style);
        }
        sink.begin_shape(shape.bbox, geometry.clone(), *style);
        let primitives = pass.draw(geometry.clone(), style, &mut sink);
        sink.end_shape();
        if primitives == 0 {
            continue;
        }
        scene.drawn += 1;
        scene.primitives += primitives;
        if !sink.collect_labels() {
            continue;
        }
        label_candidates.observe_visible(geometry.clone(), *owner, &request.db, key);
    }
    if !is_current() {
        return None;
    }
    label_candidates.publish(key.canvas, is_current, &mut scene.labels)?;
    drop(shapes);
    is_current().then_some((scene, sink))
}

pub(super) fn merge_priority(
    scene: &mut CpuScene,
    chunk: &mut CpuScene,
    is_current: &impl Fn() -> bool,
) -> Option<()> {
    if let Some(local) = chunk.priority_collector.take() {
        if let Some(global) = &mut scene.priority_collector {
            global.merge(local, is_current)?;
        } else {
            scene.priority_collector = Some(local);
        }
    }
    is_current().then_some(())
}

pub(super) fn finish_priority(
    request: &SceneRequest,
    scene: &mut CpuScene,
    is_current: &impl Fn() -> bool,
) {
    scene.priority = scene
        .priority_collector
        .take()
        .and_then(|collector| collector.finish(is_current))
        .or_else(|| {
            request
                .priority
                .as_ref()
                .filter(|cache| cache.compatible(request))
                .map(Arc::clone)
        });
}

pub(super) fn prepare_meshes(
    primitives: Vec<egui::ClippedPrimitive>,
) -> Vec<egui::ClippedPrimitive> {
    primitives
        .into_iter()
        .flat_map(|primitive| {
            let clip_rect = primitive.clip_rect;
            match primitive.primitive {
                egui::epaint::Primitive::Mesh(mesh) => split_batches(mesh)
                    .into_iter()
                    .map(|mesh| egui::ClippedPrimitive {
                        clip_rect,
                        primitive: egui::epaint::Primitive::Mesh(mesh),
                    })
                    .collect::<Vec<_>>(),
                egui::epaint::Primitive::Callback(_) => {
                    unreachable!("CPU geometry contains no callbacks")
                }
            }
        })
        .collect()
}

pub(super) fn split_batches(mesh: egui::Mesh) -> Vec<egui::Mesh> {
    const MAX_INDICES: usize = geometry::MAX_MESH_INDICES;
    if mesh.indices.len() <= MAX_INDICES {
        return vec![mesh];
    }
    let mut batches = Vec::with_capacity(mesh.indices.len().div_ceil(MAX_INDICES));
    let mut remap = vec![u32::MAX; mesh.vertices.len()];
    let mut used = Vec::with_capacity(MAX_INDICES);
    for indices in mesh.indices.chunks(MAX_INDICES) {
        let mut batch = egui::Mesh::with_texture(mesh.texture_id);
        batch.indices.reserve(indices.len());
        for &index in indices {
            let index = index as usize;
            if remap[index] == u32::MAX {
                remap[index] = batch.vertices.len() as u32;
                batch.vertices.push(mesh.vertices[index]);
                used.push(index);
            }
            batch.indices.push(remap[index]);
        }
        for index in used.drain(..) {
            remap[index] = u32::MAX;
        }
        batches.push(batch);
    }
    batches
}

#[cfg(test)]
#[test]
fn bounded_batches_preserve_every_triangle_vertex_and_texture() {
    let mesh = egui::Mesh {
        indices: (0..30_000).map(|index| index % 257).collect(),
        vertices: (0..257)
            .map(|index| egui::epaint::Vertex {
                pos: egui::pos2(index as f32, index as f32 * 0.5),
                uv: egui::pos2(index as f32 * 0.001, 0.5),
                color: egui::Color32::from_rgb(index as u8, 51, 203),
            })
            .collect(),
        texture_id: egui::TextureId::User(42),
    };
    let expected: Vec<_> = mesh
        .indices
        .iter()
        .map(|index| mesh.vertices[*index as usize])
        .collect();
    let batches = split_batches(mesh);
    assert_eq!(batches.len(), 3);
    assert!(batches.iter().all(|batch| batch.is_valid()
        && batch.indices.len() <= 12_288
        && batch.texture_id == egui::TextureId::User(42)));
    let actual: Vec<_> = batches
        .iter()
        .flat_map(|batch| {
            batch
                .indices
                .iter()
                .map(|index| batch.vertices[*index as usize])
        })
        .collect();
    assert_eq!(actual, expected);
}
