use crate::{
    snapshot_pool::{SnapshotEntry, SnapshotPool},
    tile_engine::{layer_style, WorldBounds, LARGE_LAYER, LAYOUT_GEOMETRY_LAYER, TILE_SIZE},
    visibility::{detail_mode, DEFAULT_VIS_MASK},
    ApiError,
};
use chip_display::{ColorTheme, LayerRole};
use chip_view_db::{ChipViewDb, OwnerLocalInfo, QueryPrefixLimits, ResolvedPrimitive};
use chipgeom_format::{
    ClockNodeKind, ClockTreeAnalysisSource, OwnerType, Rect32, CLOCK_NODE_POSITION_VALID,
    CLOCK_NODE_ROOT, CLOCK_NODE_SINK, CLOCK_TIMING_ARRIVAL_VALID, CLOCK_TIMING_SLEW_VALID,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs::File,
    io::Read,
    sync::Arc,
    time::{Duration, Instant},
};

const OVERLAY_LIMIT: usize = 5_000;
const MAX_DRC_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_TOLERANCE: i32 = 1_000_000;
pub const MAX_HIT_LAYERS: usize = 32;
pub const MAX_ENDPOINTS: usize = 256;

fn bbox(rect: Rect32) -> Value {
    json!({"lx": rect.lx, "ly": rect.ly, "hx": rect.hx, "hy": rect.hy})
}

pub fn meta(entry: &SnapshotEntry, theme: ColorTheme) -> Value {
    let manifest = entry.db.snapshot().manifest();
    let world = WorldBounds::from_snapshot(entry);
    let layers: Vec<_> = entry.layers.iter().enumerate().map(|(position, layer)| {
        let style = layer_style(position, layer, theme);
        let mut name = layer.name.as_str();
        let mut role = LayerRole::from_metadata(name, &layer.layer_type).label();
        if layer.layer_id == LAYOUT_GEOMETRY_LAYER && (name == "L0" || name.is_empty()) {
            name = "Layout (Die / Cells)";
            if role == "unknown" {
                role = "layout";
            }
        }
        json!({
            "layerId": layer.layer_id, "name": name, "layerType": layer.layer_type,
            "role": role,
            "order": layer.order, "shapeCount": layer.shape_count, "rgba": style.rgba,
            "frameRgba": style.frame_rgba, "fillPattern": format!("{:?}", style.fill_pattern),
            "defaultVisible": style.visible, "spatialReady": entry.is_layer_spatial_ready(layer.layer_id)
        })
    }).collect();
    json!({
        "dieBbox": entry.stats.die_bbox.or(entry.stats.bbox).map(bbox), "worldBbox": world,
        "dbuPerMicron": manifest.dbu_per_micron, "designName": manifest.design_name,
        "shapeCount": entry.stats.shape_count, "ownerCount": manifest.owner_count,
        "tileSize": TILE_SIZE, "minZoom": 0, "maxZoom": world.max_zoom(),
        "hasClockTree": entry.db.has_clock_tree_manifest(), "hasDrc": manifest.drc.is_some(),
        "layers": layers, "defaultVisibilityMask": DEFAULT_VIS_MASK,
        "categories": entry.visibility.metadata()
    })
}

pub fn hit_test(
    pool: &SnapshotPool,
    entry: &Arc<SnapshotEntry>,
    x: i32,
    y: i32,
    tolerance: i32,
    layers: &[u16],
) -> Result<Value, ApiError> {
    hit_test_with_visibility(pool, entry, x, y, tolerance, layers, DEFAULT_VIS_MASK)
}

pub fn hit_test_with_visibility(
    pool: &SnapshotPool,
    entry: &Arc<SnapshotEntry>,
    x: i32,
    y: i32,
    tolerance: i32,
    layers: &[u16],
    visibility_mask: u32,
) -> Result<Value, ApiError> {
    if !(0..=MAX_TOLERANCE).contains(&tolerance)
        || layers.is_empty()
        || layers.len() > MAX_HIT_LAYERS
    {
        return Err(ApiError::bad("invalid tolerance or layer count"));
    }
    if layers.iter().any(|&layer| entry.layer(layer).is_none()) {
        return Err(ApiError::new(404, "layer not found"));
    }
    let bounds = Rect32 {
        lx: x.saturating_sub(tolerance),
        ly: y.saturating_sub(tolerance),
        hx: x.saturating_add(tolerance),
        hy: y.saturating_add(tolerance),
    };
    let db = &entry.db;
    let mode = detail_mode(Some(visibility_mask));
    let visible = |p: &ResolvedPrimitive| {
        p.shape_id != 0 && entry.visibility.allows_primitive(db, p, visibility_mask)
    };
    let mut best = HashMap::new();
    let mut seen = HashSet::new();
    let mut truncated = false;
    for &layer in layers {
        if !seen.insert(layer) || !entry.visibility.has_visible_shapes(layer, visibility_mask) {
            continue;
        }
        let (_, summary) = entry.layer(layer).unwrap();
        if !entry.is_layer_spatial_ready(layer) {
            if summary.shape_count <= LARGE_LAYER {
                db.prewarm_layer_spatial_index(layer);
            } else {
                pool.trigger_layer_spatial_prewarm(entry, layer);
            }
        }
        let hits = db
            .try_query_layer_primitives_prefix(
                layer,
                bounds,
                mode,
                QueryPrefixLimits {
                    max_candidates: 4_096,
                    max_results: 1_024,
                },
                visible,
            )
            .unwrap_or_else(|| {
                truncated = true;
                let mut sample = db.query_layer_primitives_sample(layer, bounds, mode, 1_024);
                sample.retain(visible);
                sample
            });
        for p in hits {
            let rect = p.bbox;
            let dx = axis_distance(x, rect.lx, rect.hx);
            let dy = axis_distance(y, rect.ly, rect.hy);
            let distance = dx * dx + dy * dy;
            if distance <= i128::from(tolerance).pow(2) {
                // The UI keys by physical ID; keep the actual closest part, not its placement.
                let rank = (distance, rect_area(rect), p.shape_id);
                let current = best.entry(p.shape_id).or_insert((rank, p));
                if rank < current.0 {
                    *current = (rank, p);
                }
            }
        }
    }
    let mut candidates: Vec<_> = best.into_values().collect();
    candidates.sort_unstable_by_key(|(rank, _)| *rank);
    let candidates: Vec<_> = candidates
        .into_iter()
        .take(10)
        .map(|(_, p)| hit_json(entry, p))
        .collect();
    Ok(json!({"hit": candidates.first(), "candidates": candidates, "truncated": truncated}))
}

fn hit_json(entry: &SnapshotEntry, p: ResolvedPrimitive) -> Value {
    let detail = entry.db.primitive_detail(p.primitive);
    let local_name = detail.as_ref().and_then(|d| d.owner_local_name.as_deref());
    let local_info = local_name
        .and_then(OwnerLocalInfo::parse)
        .map(|info| json!({"kind": info.kind, "fields": info.fields}));
    json!({
        "shapeId": p.shape_id, "layerId": p.layer_id,
        "layerName": entry.layer(p.layer_id).map(|(_, layer)| &layer.name),
        "ownerType": detail.as_ref().map(|d| ChipViewDb::owner_type_label(d.owner.owner_type)),
        "ownerName": detail.as_ref().and_then(|d| d.owner_name.as_deref()),
        "ownerLocalName": local_name, "localInfo": local_info,
        "bbox": bbox(p.bbox)
    })
}

pub fn net_shapes(entry: &SnapshotEntry, net: &str, limit: usize) -> Value {
    let mut shapes = Vec::new();
    let mut bounds: Option<Rect32> = None;
    let mut total = 0;
    // The DB deduplicates by PrimitiveRef and visits direct members first.
    // Keep visiting past the response limit for the full net extent.
    entry.db.for_each_net_primitive(net, |_, p| {
        let rect = p.bbox;
        bounds = Some(bounds.map_or(rect, |old| Rect32 {
            lx: old.lx.min(rect.lx),
            ly: old.ly.min(rect.ly),
            hx: old.hx.max(rect.hx),
            hy: old.hy.max(rect.hy),
        }));
        total += 1;
        if shapes.len() < limit {
            shapes.push(json!({
                "shapeId": p.shape_id, "layerId": p.layer_id, "bbox": bbox(rect),
                "ownerType": ChipViewDb::owner_type_label(p.owner_type as u8)
            }));
        }
    });
    json!({"net": net, "bbox": bounds.map(bbox), "shapes": shapes, "truncated": total > limit})
}

fn axis_distance(point: i32, a: i32, b: i32) -> i128 {
    let closest = point.clamp(a.min(b), a.max(b));
    (i128::from(point) - i128::from(closest)).abs()
}

fn rect_area(rect: Rect32) -> u64 {
    (i64::from(rect.hx) - i64::from(rect.lx)).unsigned_abs()
        * (i64::from(rect.hy) - i64::from(rect.ly)).unsigned_abs()
}

const SEARCHABLE: &[OwnerType] = &[
    OwnerType::InstanceBBox,
    OwnerType::NetWireSegment,
    OwnerType::SpecialWireSegment,
    OwnerType::Via,
    OwnerType::PinPortShape,
    OwnerType::InstancePinPortShape,
    OwnerType::IoPinPortShape,
];

pub(crate) fn validate_search(query: &str, limit: usize) -> Result<(), ApiError> {
    if query.trim().is_empty()
        || query.len() > 256
        || query.chars().any(char::is_control)
        || !(1..=100).contains(&limit)
    {
        return Err(ApiError::bad("invalid search query or limit"));
    }
    Ok(())
}

pub fn search(entry: &SnapshotEntry, query: &str, limit: usize) -> Result<Value, ApiError> {
    validate_search(query, limit)?;
    let start = Instant::now();
    let current = || start.elapsed() < Duration::from_millis(150);
    let Some(result) = entry
        .db
        .query_primitives_bounded(query, Some(SEARCHABLE), limit, current)
    else {
        return Ok(json!({"items": [], "truncated": true}));
    };
    let items: Vec<_> = result
        .hits
        .into_iter()
        .map(|hit| {
            let p = hit.primitive;
            json!({
                "name": hit.name, "ownerType": ChipViewDb::owner_type_label(p.owner_type as u8),
                "shapeId": p.shape_id, "layerId": p.layer_id, "bbox": bbox(p.bbox)
            })
        })
        .collect();
    Ok(json!({"items": items, "truncated": result.truncated}))
}

#[derive(Clone, Copy)]
pub enum OverlayKind {
    Drc,
    Macros,
    ClockTree,
}

pub fn overlays(entry: &SnapshotEntry, kind: OverlayKind) -> Result<Value, ApiError> {
    match kind {
        OverlayKind::Drc => drc(entry),
        OverlayKind::Macros => Ok(macros(entry)),
        OverlayKind::ClockTree => clock_tree(entry),
    }
}

fn drc(entry: &SnapshotEntry) -> Result<Value, ApiError> {
    let mut items = Vec::new();
    let mut truncated = false;
    if let Some(path) = &entry.db.snapshot().manifest().drc {
        let path = entry.check_sidecar(path)?;
        let mut bytes = Vec::new();
        File::open(path)
            .and_then(|file| file.take(MAX_DRC_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|_| ApiError::internal())?;
        if bytes.len() as u64 > MAX_DRC_BYTES {
            return Err(ApiError::new(422, "DRC sidecar exceeds size limit"));
        }
        let data: Value = serde_json::from_slice(&bytes).map_err(|_| ApiError::internal())?;
        let distribution = data["drc"]["distribution"]
            .as_object()
            .ok_or_else(ApiError::internal)?;
        'rules: for (rule, rule_data) in distribution {
            let Some(layers) = rule_data["layers"].as_object() else {
                continue;
            };
            for (layer, layer_data) in layers {
                let Some(list) = layer_data["list"].as_array() else {
                    continue;
                };
                for item in list {
                    let Some(rect) = drc_bbox(item) else {
                        continue;
                    };
                    if items.len() == OVERLAY_LIMIT {
                        truncated = true;
                        break 'rules;
                    }
                    let message = item["message"].as_str().unwrap_or(rule);
                    items.push(json!({"rule": rule, "layer": layer, "message": message, "bbox": bbox(rect)}));
                }
            }
        }
    }
    Ok(json!({"kind": "drc", "items": items, "truncated": truncated}))
}

fn drc_bbox(item: &Value) -> Option<Rect32> {
    let coord = |key: &str| {
        let value = &item[key];
        value
            .as_i64()
            .and_then(|value| i32::try_from(value).ok())
            .or_else(|| value.as_str()?.parse().ok())
    };
    let (x0, y0, x1, y1) = (coord("llx")?, coord("lly")?, coord("urx")?, coord("ury")?);
    Some(Rect32 {
        lx: x0.min(x1),
        ly: y0.min(y1),
        hx: x0.max(x1),
        hy: y0.max(y1),
    })
}

fn macros(entry: &SnapshotEntry) -> Value {
    let db = &entry.db;
    let unit = u64::from(
        db.snapshot()
            .manifest()
            .dbu_per_micron
            .unwrap_or(1000)
            .max(1),
    );
    let blocks: HashSet<_> = db
        .master_metadata()
        .iter()
        .filter(|master| master.master_type.to_ascii_uppercase().contains("BLOCK"))
        .map(|master| master.name.as_str())
        .collect();
    let mut items = Vec::new();
    let mut truncated = false;
    db.for_each_owner_type_primitive(&[OwnerType::InstanceBBox, OwnerType::Blockage], |shape| {
        if truncated {
            return;
        }
        let blockage = shape.owner_type == OwnerType::Blockage;
        let local = db.owner_local_name(&shape.owner_ref).unwrap_or_default();
        let master = db.primitive_master_name(&shape);
        let macro_master = master.is_some_and(|name| blocks.contains(name));
        let macro_local = local.split_whitespace().any(|token| {
            let key = token.split_once(':').map_or(token, |(key, _)| key);
            key.eq_ignore_ascii_case("macro")
                || key.eq_ignore_ascii_case("block")
                || token.eq_ignore_ascii_case("type:block")
                || token.eq_ignore_ascii_case("type:macro")
        });
        let width = (i64::from(shape.bbox.hx) - i64::from(shape.bbox.lx)).unsigned_abs();
        let height = (i64::from(shape.bbox.hy) - i64::from(shape.bbox.ly)).unsigned_abs();
        let large = width.min(height) >= unit * 10;
        if !(blockage || macro_master || macro_local || large) {
            return;
        }
        if items.len() == OVERLAY_LIMIT {
            truncated = true;
            return;
        }
        let info = OwnerLocalInfo::parse(local);
        let field = |name: &str| info.as_ref().and_then(|info| info.field(name));
        items.push(json!({
            "name": db.primitive_name(&shape).or_else(|| field("instance")),
            "master": master.or_else(|| field("master")).or_else(|| field("macro")),
            "orient": db.primitive_orient(&shape).or_else(|| field("orient")),
            "bbox": bbox(shape.bbox),
            "status": field("status").unwrap_or(if blockage { "blockage" } else { "placed" })
        }));
    });
    json!({"kind": "macros", "items": items, "truncated": truncated})
}

fn clock_tree(entry: &SnapshotEntry) -> Result<Value, ApiError> {
    let manifest = entry.db.snapshot().manifest();
    for path in manifest.clock_tree_side_files() {
        entry.check_sidecar(path)?;
    }
    let Some(tree) = entry.db.clock_tree().map_err(|_| ApiError::internal())? else {
        return Ok(
            json!({"kind": "clock_tree", "nodes": [], "edges": [], "clocks": [], "summary": null, "truncated": false}),
        );
    };
    let topology = clock_topology(tree);
    let mut slews = HashMap::new();
    let mut clock_stats = HashMap::<u32, ClockStats>::new();
    let sinks: HashMap<_, _> = tree
        .nodes
        .iter()
        .filter(|node| node.flags & CLOCK_NODE_SINK != 0)
        .map(|node| (node.node_id, node.clock_id))
        .collect();
    // Color each node by its latest arrival. Compare sinks within the same clock,
    // timing scenario and source transition when calculating skew.
    let mut arrivals = HashMap::<u32, f64>::new();
    let mut sink_ranges = HashMap::<_, (f64, f64, u32, bool)>::new();
    for timing in &tree.timing {
        if timing.flags & CLOCK_TIMING_SLEW_VALID != 0 && timing.slew_ns.is_finite() {
            slews.insert(timing.node_id, timing.slew_ns);
        }
        let arrival = timing.arrival_ns;
        if timing.flags & CLOCK_TIMING_ARRIVAL_VALID == 0 || !arrival.is_finite() {
            continue;
        }
        arrivals
            .entry(timing.node_id)
            .and_modify(|max| *max = max.max(arrival))
            .or_insert(arrival);
        if let Some(clock_id) = sinks.get(&timing.node_id) {
            let scenario = tree.string(timing.scenario_offset, timing.scenario_size);
            let (min, max, first_sink, multiple_sinks) = sink_ranges
                .entry((*clock_id, scenario, timing.source_edge))
                .or_insert((arrival, arrival, timing.node_id, false));
            *min = min.min(arrival);
            *max = max.max(arrival);
            *multiple_sinks |= *first_sink != timing.node_id;
        }
    }
    let max_arrival = arrivals.values().copied().reduce(f64::max);
    for ((clock_id, _, _), (min, max, _, multiple_sinks)) in sink_ranges {
        if multiple_sinks {
            let stats = clock_stats.entry(clock_id).or_default();
            stats.skew = Some(stats.skew.map_or(max - min, |skew| skew.max(max - min)));
        }
    }
    let skew = clock_stats
        .values()
        .filter_map(|stats| stats.skew)
        .reduce(f64::max);
    for node in &tree.nodes {
        let stats = clock_stats.entry(node.clock_id).or_default();
        stats.nodes += 1;
        if sinks.contains_key(&node.node_id) {
            stats.sinks += 1;
            if let Some(&arrival) = arrivals.get(&node.node_id) {
                stats.valid_sinks += 1;
                stats.min_arrival = Some(stats.min_arrival.map_or(arrival, |min| min.min(arrival)));
                stats.max_arrival = Some(stats.max_arrival.map_or(arrival, |max| max.max(arrival)));
            }
            if let Some((_, _, buffers)) = topology.get(&node.node_id) {
                stats.min_buffers =
                    Some(stats.min_buffers.map_or(*buffers, |min| min.min(*buffers)));
                stats.max_buffers = stats.max_buffers.max(*buffers);
            }
        }
    }
    let min_buffers = clock_stats
        .values()
        .filter_map(|stats| stats.min_buffers)
        .min()
        .unwrap_or(0);
    let max_buffers = clock_stats
        .values()
        .map(|stats| stats.max_buffers)
        .max()
        .unwrap_or(0);
    let clocks: Vec<_> = tree.clocks.iter().map(|clock| {
        let stats = clock_stats.remove(&clock.clock_id).unwrap_or_default();
        json!({
            "id": clock.clock_id, "name": tree.clock_name(clock),
            "nodeCount": stats.nodes, "sinkCount": stats.sinks, "validSinkCount": stats.valid_sinks,
            "minArrivalNs": stats.min_arrival, "maxArrivalNs": stats.max_arrival, "skewNs": stats.skew,
            "minBuffers": stats.min_buffers.unwrap_or(0), "maxBuffers": stats.max_buffers
        })
    }).collect();
    let mut node_ids = HashSet::new();
    let nodes: Vec<_> = tree.nodes.iter().take(OVERLAY_LIMIT).map(|node| {
        node_ids.insert(node.node_id);
        let position = topology.get(&node.node_id);
        let instance = tree.node_instance(node).filter(|name| !name.is_empty());
        let pin = tree.node_pin(node).filter(|name| !name.is_empty());
        let name = match (instance, pin) {
            (Some(instance), Some(pin)) => format!("{instance}/{pin}"),
            _ => instance.or(pin).unwrap_or_default().to_owned(),
        };
        json!({
            "nodeId": node.node_id, "clockId": node.clock_id, "kind": node.kind,
            "instance": tree.node_instance(node), "pin": tree.node_pin(node), "master": tree.node_master(node),
            "arrivalNs": arrivals.get(&node.node_id), "slewNs": slews.get(&node.node_id),
            "name": name, "depth": position.map(|(depth, _, _)| depth),
            "parentId": position.and_then(|(_, parent, _)| *parent),
            "position": (node.flags & CLOCK_NODE_POSITION_VALID != 0).then(|| json!({"x": node.x, "y": node.y}))
        })
    }).collect();
    let edges: Vec<_> = tree
        .edges
        .iter()
        .filter(|edge| node_ids.contains(&edge.from_node) && node_ids.contains(&edge.to_node))
        .take(OVERLAY_LIMIT * 2)
        .map(|edge| {
            json!({
                "edgeId": edge.edge_id, "fromNode": edge.from_node, "toNode": edge.to_node,
                "kind": edge.kind, "net": tree.string(edge.net_offset, edge.net_size),
                "cell": tree.string(edge.cell_offset, edge.cell_size)
            })
        })
        .collect();
    Ok(json!({
        "kind": "clock_tree", "truncated": nodes.len() < tree.nodes.len() || edges.len() < tree.edges.len(),
        "nodes": nodes, "edges": edges, "clocks": clocks, "summary": {
            "stage": tree.stage().map(|stage| format!("{stage:?}")),
            "status": tree.status().map(|status| format!("{status:?}")),
            "clockCount": tree.clocks.len(), "nodeCount": tree.nodes.len(), "edgeCount": tree.edges.len(),
            "maxArrivalNs": max_arrival, "skewNs": skew,
            "minBuffers": min_buffers, "maxBuffers": max_buffers,
            "analysisSource": tree.analysis_source().filter(|source| *source != ClockTreeAnalysisSource::None)
                .map(|source| format!("{source:?}"))
        }
    }))
}

#[derive(Default)]
struct ClockStats {
    nodes: usize,
    sinks: usize,
    valid_sinks: usize,
    min_arrival: Option<f64>,
    max_arrival: Option<f64>,
    skew: Option<f64>,
    min_buffers: Option<usize>,
    max_buffers: usize,
}

/// Visits each node once from the declared clock roots. For fan-in, the first
/// shortest path supplies the parent and depth shown by the overlay.
fn clock_topology(
    tree: &chipgeom_reader::ClockTreeSnapshot,
) -> HashMap<u32, (usize, Option<u32>, usize)> {
    let mut children = HashMap::<u32, Vec<u32>>::new();
    let mut incoming = HashSet::new();
    for edge in &tree.edges {
        children
            .entry(edge.from_node)
            .or_default()
            .push(edge.to_node);
        incoming.insert(edge.to_node);
    }
    let buffer_outputs: HashSet<_> = tree
        .nodes
        .iter()
        .filter(|node| node.kind == ClockNodeKind::BufferOutput as u8)
        .map(|node| node.node_id)
        .collect();
    let mut queue: VecDeque<_> = tree
        .roots
        .iter()
        .copied()
        .chain(
            tree.nodes
                .iter()
                .filter(|node| {
                    node.flags & CLOCK_NODE_ROOT != 0 || !incoming.contains(&node.node_id)
                })
                .map(|node| node.node_id),
        )
        .map(|root| (root, 0, None, usize::from(buffer_outputs.contains(&root))))
        .collect();
    let mut topology = HashMap::new();
    while let Some((id, depth, parent, buffers)) = queue.pop_front() {
        if let std::collections::hash_map::Entry::Vacant(entry) = topology.entry(id) {
            entry.insert((depth, parent, buffers));
            for &child in children.get(&id).into_iter().flatten() {
                queue.push_back((
                    child,
                    depth + 1,
                    Some(id),
                    buffers + usize::from(buffer_outputs.contains(&child)),
                ));
            }
        }
    }
    topology
}

pub fn endpoint_parts(endpoints: &[String]) -> Result<Vec<(&str, &str)>, ApiError> {
    if endpoints.len() > MAX_ENDPOINTS {
        return Err(ApiError::bad("too many STA endpoints"));
    }
    endpoints
        .iter()
        .map(|endpoint| {
            let (instance, pin) = endpoint.rsplit_once('/').unwrap_or(("", endpoint));
            if endpoint.len() > 512
                || endpoint.chars().any(char::is_control)
                || endpoint.trim() != endpoint
                || pin.trim().is_empty()
                || endpoint.starts_with('/')
            {
                return Err(ApiError::bad("invalid STA endpoint"));
            }
            Ok((instance, pin))
        })
        .collect()
}

pub fn sta_endpoints(entry: &SnapshotEntry, endpoints: &[String], parts: &[(&str, &str)]) -> Value {
    let items: Vec<_> = endpoints
        .iter()
        .zip(entry.db.resolve_endpoint_pins(parts))
        .map(|(endpoint, geometry)| {
            json!({
                "endpoint": endpoint, "pinBbox": geometry.pin_bbox.map(bbox),
                "instanceBbox": geometry.instance_bbox.map(bbox)
            })
        })
        .collect();
    json!({"kind": "sta", "items": items})
}
