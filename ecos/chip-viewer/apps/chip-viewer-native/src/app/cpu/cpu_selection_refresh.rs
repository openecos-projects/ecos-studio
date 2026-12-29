use super::*;
use chip_render::geometry2d::{PaintCommand, PaintSink};

struct LabelsOnly;

impl PaintSink for LabelsOnly {
    fn paint(&mut self, _: PaintCommand) {}
}

impl SceneSink for LabelsOnly {
    fn capture_priority(&self) -> bool {
        false
    }
}

pub(in crate::app::cpu_scene) fn promoted(request: &SceneRequest) -> ShapeLabelCollector {
    let mut result = ShapeLabelCollector::default();
    let mut ids: Vec<_> = request
        .key
        .selected
        .into_iter()
        .chain(request.key.highlighted.iter().copied())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    ids.sort_by_key(|id| {
        let rank = request
            .db
            .resolve_shape_id(*id)
            .and_then(|shape| {
                request
                    .layer_ids
                    .iter()
                    .position(|layer| *layer == shape.layer_id)
            })
            .unwrap_or(usize::MAX);
        (rank, *id)
    });
    let pass = chip_render::geometry2d::GeometryPass::new(
        request.key.world,
        request.key.canvas,
        request.key.zoom,
        request.key.pan,
    );
    let mut categories = OwnerCategoryCache::new(
        Arc::clone(&request.clock_drivers),
        Arc::clone(&request.special_paths),
    );
    let mut sink = LabelsOnly;
    for id in ids {
        let Some(shape) = request.db.resolve_shape_id(id) else {
            continue;
        };
        if !shape.drawable(&request.db, &request.special_paths)
            || !shape.bbox.intersects(request.key.viewport)
            || !request.layer_ids.contains(&shape.layer_id)
        {
            continue;
        }
        let owner = Some(&shape.owner_ref);
        let kind = Some(shape.owner_type);
        let category = categories.get(request.key.epoch, &request.db, &shape.owner_ref);
        if (special_detail_pin(kind, category).is_none()
            && !request.zoom_rules.is_drawn_at_zoom(kind, request.key.zoom))
            || !shape_is_visible_fast(
                shape,
                kind,
                category,
                &request.layers,
                &request.key.visibility,
            )
        {
            continue;
        }
        let Some(style) =
            visible_style_for_shape_fast(shape, owner, kind, category, &request.layers)
        else {
            continue;
        };
        let geometry = shape.geometry;
        if pass.draw(geometry, &style, &mut sink) == 0 {
            continue;
        }
        if let Some(label) = shape_label_candidate(
            geometry,
            owner,
            request.db.primitive_name(&shape),
            request.key.selected == Some(id),
            request.key.highlighted.contains(&id),
            request.key.world,
            request.key.canvas,
            request.key.zoom,
            request.key.pan,
        ) {
            result.insert(label);
        }
    }
    result
}

pub(in crate::app::cpu_scene) fn refresh_labels(
    request: &SceneRequest,
    previous: &CpuScene,
    resolver: &mut labels::LabelResolver,
    is_current: &(impl Fn() -> bool + Sync),
) -> Option<CpuScene> {
    if !previous.key.same_geometry(&request.key) || !is_current() {
        return None;
    }
    let started = Instant::now();
    let rebuild = previous.labels.needs_rebuild() || previous.labels.reusable().is_none();
    let candidates = if !rebuild {
        previous.labels.reusable()?
    } else {
        collect_labels(request, is_current)?
    };
    let resolved = resolver.resolve(request, &candidates, is_current)?;
    if rebuild && is_current() {
        previous
            .labels
            .install_rebuilt(&candidates, request.key.canvas);
    }
    drop(candidates);
    // A prior label job may have been cancelled before compacting its source.
    // Retire that raw source on this worker before publishing full readiness.
    drop(previous.labels.retire(request.key.canvas));
    let mut scene = empty_scene(&request.key, Arc::clone(&request.pattern_textures));
    scene.meshes = previous.meshes.clone();
    scene.fallback_meshes = previous.fallback_meshes.clone();
    scene.bitmap = previous.bitmap.as_ref().map(Arc::clone);
    scene.labels = previous.labels.clone();
    scene.retained = previous.retained.as_ref().map(Arc::clone);
    scene.priority = previous
        .priority
        .as_ref()
        .filter(|cache| cache.compatible(request))
        .map(Arc::clone);
    scene.drawn = previous.drawn;
    scene.primitives = previous.primitives;
    scene.world_source = previous.world_source.as_ref().map(Arc::clone);
    scene.overlay_drawn = previous.overlay_drawn;
    let _ = scene
        .completed_labels
        .set((Arc::new(resolved), started.elapsed()));
    is_current().then_some(scene)
}

pub(in crate::app::cpu_scene) fn collect_labels(
    request: &SceneRequest,
    is_current: &(impl Fn() -> bool + Sync),
) -> Option<Arc<ShapeLabelCollector>> {
    if request.db.snapshot().is_instanced() {
        // Do not materialize all expanded references just to refresh labels.
        let mut chunks = Vec::new();
        stream::run_records(
            &request.layer_ids,
            worker_count(),
            is_current,
            |layer| {
                PrimitiveRef::query(
                    &request.db,
                    &request.special_paths,
                    layer,
                    request.key.viewport,
                )
            },
            |items, range| collect_chunk(request, &items[range], is_current),
            |chunk| {
                chunks.push(chunk);
                is_current()
            },
        )?;
        return is_current().then(|| Arc::new(ShapeLabelCollector::merge_compact_sources(chunks)));
    }
    let mut ids = Vec::new();
    for &layer in &request.layer_ids {
        if !is_current() {
            return None;
        }
        ids.extend_from_slice(
            &request
                .db
                .query_cached_layer_record_indices(layer, request.key.viewport),
        );
    }
    let chunks = thread::scope(|scope| {
        let tasks: Vec<_> = ids
            .chunks(ids.len().div_ceil(worker_count()).max(1))
            .map(|ids| scope.spawn(move || collect_chunk(request, ids, is_current)))
            .collect();
        tasks
            .into_iter()
            .map(|task| task.join().expect("selection label worker panicked"))
            .collect::<Option<Vec<_>>>()
    })?;
    is_current().then(|| Arc::new(ShapeLabelCollector::merge_compact_sources(chunks)))
}

fn collect_chunk(
    request: &SceneRequest,
    ids: &[impl LayerItem],
    current: &(impl Fn() -> bool + Sync),
) -> Option<ShapeLabelCollector> {
    let mut collector = super::label_collection::Collector::for_compact();
    let mut categories = OwnerCategoryCache::new(
        Arc::clone(&request.clock_drivers),
        Arc::clone(&request.special_paths),
    );
    for (index, id) in ids.iter().enumerate() {
        if index % 1024 == 0 && !current() {
            return None;
        }
        let Some(shape) = id.resolve(&request.db) else {
            continue;
        };
        if !shape.drawable(&request.db, &request.special_paths) {
            continue;
        }
        let geometry = shape.geometry(&request.db);
        if !matches!(geometry, chip_view_db::ShapeGeometry::Rect(_)) {
            continue;
        }
        let owner = shape.owner(&request.db);
        let kind = owner.and_then(|owner| OwnerType::from_raw(owner.owner_type));
        if owner
            .zip(kind)
            .and_then(|(o, k)| shape_label_kind(k, o))
            .is_none()
        {
            continue;
        }
        let category =
            owner.and_then(|owner| categories.get(request.key.epoch, &request.db, owner));
        if (special_detail_pin(kind, category).is_none()
            && !request.zoom_rules.is_drawn_at_zoom(kind, request.key.zoom))
            || !shape_is_visible_fast(
                shape,
                kind,
                category,
                &request.layers,
                &request.key.visibility,
            )
            || visible_style_for_shape_fast(shape, owner, kind, category, &request.layers).is_none()
        {
            continue;
        }
        collector.observe(geometry, owner, shape.name(&request.db), &request.key);
    }
    collector.compact(request.key.canvas, &|| current())
}
