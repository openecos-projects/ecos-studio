//! Bounded v2 previews must retain part identities: a single ID can occur on
//! several physical layers and can have hundreds of distinct port rectangles.
use super::*;
use std::collections::HashSet;

pub(super) fn build(
    request: &SceneRequest,
    current: &(impl Fn() -> bool + Sync),
    within_budget: &impl Fn() -> bool,
    limit: usize,
) -> Option<CpuScene> {
    let started = Instant::now();
    let layers = active_layers(request)?;
    let mut seen = HashSet::new();
    let mut hits = Vec::new();
    let mut add = |rank, p: ResolvedPrimitive| {
        if seen.insert(p.primitive) {
            hits.push((rank, request.special_paths.paint_order(&p), p.primitive));
        }
    };
    // Preserve every UI contribution even if the flat spatial tree was built
    // between the two passes and therefore returns a different sample.
    if let Some(required) = request
        .initial_scene
        .as_ref()
        .and_then(|s| s.initial_primitives.as_ref())
    {
        for &r in required.iter() {
            let p = request.db.resolve_primitive(r)?;
            add(layers.iter().position(|&l| l == p.layer_id)?, p);
        }
    }
    let per_layer = limit / layers.len().max(1);
    let cells = per_layer.clamp(1, GRID * GRID);
    let quota = per_layer / cells;
    for i in 0..cells {
        if i > 0 && !within_budget() {
            break;
        }
        let cell = sample_cell_bounds(request.key.viewport, i * GRID * GRID / cells);
        for (rank, &layer) in layers.iter().enumerate() {
            if !current() {
                return None;
            }
            let mut placed = request.db.placement_primitives(layer, cell, quota);
            let flat = request.db.query_layer_intersect_sample(layer, cell, quota);
            let mut flat = flat
                .ids
                .into_iter()
                .filter_map(|id| request.db.resolve_shape_id(id));
            for j in 0..quota {
                let next = if (i + j) % 2 == 0 {
                    placed.next().or_else(|| flat.next())
                } else {
                    flat.next().or_else(|| placed.next())
                };
                let Some(p) = next else {
                    break;
                };
                add(rank, p);
            }
        }
    }
    hits.sort_unstable_by_key(|&(rank, order, _)| (rank, order));
    let sink = SeedSink(geometry::GeometryMeshSink::for_raster_with_patterns(
        request.tessellator.clone(),
        request.key.canvas,
        request.key.tessellation,
        request.key.pixels_per_point,
        Arc::clone(&request.pattern_textures),
    ));
    let records = hits
        .into_iter()
        .filter_map(|(_, _, r)| request.db.resolve_primitive(r));
    let (mut scene, sink) = build_chunk_sink_records(request, records, current, sink)?;
    scene.meshes = prepare_meshes(sink.0.finish());
    scene.initial_primitives = Some(Arc::new(seen));
    scene.build_duration = started.elapsed();
    scene.pipeline_duration = scene.build_duration;
    (scene.drawn > 0 && current()).then_some(scene)
}
