//! Probe the same native session and spatial queries used by the canvas.

use super::{
    bbox_json, layer_display_role, parse_bbox_values, parse_point_values, percentile_nanos, Args,
};
use anyhow::{Context, Result};
use chip_model::{Point32, Rect32};
use chip_view_backend::clock_topology::{decode_clock_tables, read_companion_clock_tree};
use chip_view_backend::{resolve_design_authority, BackendSession, DesignAuthority, QueryRect};
use serde_json::{json, Value};
use std::io::{BufWriter, Read, Write};
use std::time::Instant;

fn rect(bbox: Rect32) -> QueryRect {
    QueryRect {
        ll_x: bbox.lx,
        ll_y: bbox.ly,
        ur_x: bbox.hx,
        ur_y: bbox.hy,
    }
}

fn query_ids(session: &BackendSession, bbox: Rect32, layers: &[u64]) -> (Vec<u64>, usize) {
    let batch = session.query_refs(&rect(bbox), layers);
    let mut ids = batch
        .records
        .into_iter()
        .map(|record| record.id)
        .collect::<Vec<_>>();
    ids.sort_unstable();
    ids.dedup();
    (ids, batch.spatial_candidates)
}

fn archive_schema(authority: &DesignAuthority) -> Result<(u32, Value)> {
    match authority {
        DesignAuthority::Snapshot(path) => {
            let mut prefix = [0; 12];
            std::fs::File::open(path)?.read_exact(&mut prefix)?;
            let major = u32::from(u16::from_le_bytes([prefix[8], prefix[9]]));
            let minor = u16::from_le_bytes([prefix[10], prefix[11]]);
            Ok((
                major,
                json!({"container_version": major, "minor_version": minor}),
            ))
        }
        DesignAuthority::Domains(paths) => {
            let mut schemas = serde_json::Map::new();
            let mut container_version = 0;
            let mut design_schema = 0;
            for (domain, path) in ["technology", "library", "design"].into_iter().zip(paths) {
                let mut prefix = [0; 24];
                std::fs::File::open(path)?.read_exact(&mut prefix)?;
                container_version = u32::from_le_bytes(prefix[8..12].try_into().unwrap());
                let schema = u32::from_le_bytes(prefix[20..24].try_into().unwrap());
                schemas.insert(domain.into(), json!(schema));
                if domain == "design" {
                    design_schema = schema;
                }
            }
            Ok((
                design_schema,
                json!({"container_version": container_version, "domains": schemas}),
            ))
        }
    }
}

fn point_bounds(point: Point32, radius: i32) -> Rect32 {
    Rect32 {
        lx: point.x.saturating_sub(radius),
        ly: point.y.saturating_sub(radius),
        hx: point.x.saturating_add(radius),
        hy: point.y.saturating_add(radius),
    }
}

fn measure(iterations: usize, mut query: impl FnMut() -> Result<usize>) -> Result<Value> {
    let iterations = iterations.max(1);
    let mut samples = Vec::with_capacity(iterations);
    let mut hits = 0;
    for _ in 0..iterations {
        let start = Instant::now();
        hits = query()?;
        samples.push(start.elapsed().as_nanos());
    }
    Ok(json!({
        "iterations": iterations,
        "hits": hits,
        "p50_ns": percentile_nanos(&samples, 50.0),
        "p95_ns": percentile_nanos(&samples, 95.0)
    }))
}

fn print_text(prefix: &str, value: &Value) {
    match value {
        Value::Object(fields) => {
            for (key, value) in fields {
                let path = if prefix.is_empty() {
                    key.clone()
                } else {
                    format!("{prefix}.{key}")
                };
                print_text(&path, value);
            }
        }
        Value::String(value) => println!("{prefix}={value}"),
        Value::Null => (),
        value => println!("{prefix}={value}"),
    }
}

pub(super) fn run(args: &Args) -> Result<()> {
    let path = args.eccdb.as_ref().or(args.manifest.as_ref()).unwrap();
    let start = Instant::now();
    let resolved = resolve_design_authority(path)?
        .context("No authoritative ECCDB design beside the input")?;
    let session = resolved.authority.open()?;
    let open_ms = start.elapsed().as_secs_f64() * 1000.0;
    let metadata = resolved
        .companion
        .as_deref()
        .map(chipgeom_reader::read_geometry_companion)
        .transpose()?;
    let companion_buses = metadata
        .as_ref()
        .and_then(|metadata| metadata.buses.as_ref());
    let saved_buses = if companion_buses.is_none() {
        chip_view_backend::find_saved_bus_metadata(resolved.authority.primary_path())?
    } else {
        None
    };
    if let Some(bus_path) = companion_buses.or(saved_buses.as_ref()) {
        session.load_bus_metadata(
            session.revision(),
            bus_path
                .to_str()
                .context("Bus metadata path is not UTF-8")?,
        )?;
    }
    let summary_started = Instant::now();
    let summary = session.summary();
    let summary_ms = summary_started.elapsed().as_secs_f64() * 1000.0;
    if let Some(units) = metadata
        .as_ref()
        .and_then(|metadata| metadata.dbu_per_micron)
    {
        anyhow::ensure!(
            units == summary.dbu_per_micron,
            "Geometry manifest and ECCDB design use different DBU"
        );
    }
    let diagnostics = session.design_diagnostics()?;
    let catalog = session.layer_catalog()?;
    let bounds = Rect32 {
        lx: summary.ll_x,
        ly: summary.ll_y,
        hx: summary.ur_x,
        hy: summary.ur_y,
    };
    let center = Point32 {
        x: bounds.lx.midpoint(bounds.hx),
        y: bounds.ly.midpoint(bounds.hy),
    };
    let bench_layer = catalog
        .iter()
        .filter(|layer| layer.shape_count > 0)
        .max_by_key(|layer| (layer.layer_type == "routing", layer.shape_count))
        .map(|layer| layer.id)
        .or_else(|| summary.has_bounds.then_some(0));
    let layer = args.layer.map(u64::from).or_else(|| {
        (args.bench_point || args.bench_viewport || args.bench_open)
            .then_some(bench_layer)
            .flatten()
    });
    let layers = layer.map(|id| vec![id]).unwrap_or_else(|| {
        std::iter::once(0)
            .chain(catalog.iter().map(|layer| layer.id))
            .collect()
    });
    let mut bbox = args.bbox.as_deref().map(parse_bbox_values).transpose()?;
    if args.bench_viewport && bbox.is_none() && summary.has_bounds {
        bbox = Some(Rect32 {
            lx: bounds.lx.midpoint(center.x),
            ly: bounds.ly.midpoint(center.y),
            hx: bounds.hx.midpoint(center.x),
            hy: bounds.hy.midpoint(center.y),
        });
    }
    let point = args
        .point
        .as_deref()
        .map(parse_point_values)
        .transpose()?
        .or_else(|| (args.bench_point && summary.has_bounds).then_some(center));
    let radius = args.radius.max(0);
    let cold_sample = if args.bench_open {
        let layer = layer.context("No layer available for the first spatial query")?;
        let sample_bbox = bbox.unwrap_or(bounds);
        let started = Instant::now();
        let sample = session.probe_layer_sample(&rect(sample_bbox), layer, 4096);
        let elapsed = started.elapsed().as_nanos();
        let spatial = session.probe_spatial_stats();
        Some(
            json!({"ns": elapsed, "hits": sample.ids.len(), "candidates": sample.candidates,
            "approximate": layer != 0,
            "layer": layer, "bbox": bbox_json(sample_bbox), "limit_reached": sample.limit_reached,
            "trees_built": spatial.built_layers}),
        )
    } else {
        None
    };
    let (schema_version, archive_schema) = archive_schema(&resolved.authority)?;
    let sites = session.site_catalog();
    let masters = session.master_catalog();
    let vias = session.via_catalog();
    let buses = session.bus_catalog()?;
    let grids = session.grid_catalog()?;
    let clock_tree = if session.has_clock_tree() {
        decode_clock_tables(session.clock_tables())?
    } else if let Some(metadata) = metadata.as_ref() {
        read_companion_clock_tree(metadata)?
    } else {
        None
    }
    .map(|tree| {
        json!({
            "clocks": tree.meta.clock_count,
            "nodes": tree.meta.node_count,
            "edges": tree.meta.edge_count,
        })
    });
    let mut report = json!({
        "backend": "cxx",
        "schema_version": schema_version,
        "archive_schema": archive_schema,
        "clock_tree": clock_tree,
        "site_count": sites.len(),
        "sites": sites.iter().map(|site| json!({
            "name": site.name, "class": site.site_class, "symmetry": site.symmetry,
            "width": site.width, "height": site.height, "is_overlap": site.is_overlap,
        })).collect::<Vec<_>>(),
        "master_count": masters.len(),
        "masters": masters.iter().map(|master| json!({
            "name": master.name, "type": master.master_type, "site": master.site,
            "symmetry": master.symmetry, "origin_x": master.origin_x, "origin_y": master.origin_y,
            "width": master.width, "height": master.height, "term_count": master.term_count,
            "obs_count": master.obs_count,
        })).collect::<Vec<_>>(),
        "via_count": vias.len(),
        "vias": vias.iter().map(|via| json!({
            "name": via.name, "master": via.master_name, "type": via.via_type,
            "from_design": via.detail.from_design,
            "is_default": via.detail.is_default,
            "generated": via.detail.generated,
            "rule": via.detail.rule, "layers": via.detail.layers, "bottom": via.detail.layers.first(),
            "cut": via.detail.layers.get(1), "top": via.detail.layers.get(2),
            "rows": via.detail.rows, "cols": via.detail.columns,
            "cut_size": via.detail.cut_size, "cut_spacing": via.detail.cut_spacing,
            "bottom_enclosure": via.detail.bottom_enclosure,
            "top_enclosure": via.detail.top_enclosure,
            "array_rows": via.detail.array_rows, "array_columns": via.detail.array_columns,
        })).collect::<Vec<_>>(),
        "bus_count": buses.len(),
        "buses": buses.iter().map(|bus| json!({
            "name": bus.name, "left": bus.left, "right": bus.right,
            "net_count": bus.net_names.len(), "pin_count": bus.pin_names.len(),
            "nets": bus.net_names, "pins": bus.pin_names,
        })).collect::<Vec<_>>(),
        "grids": grids.iter().enumerate().map(|(index, grid)| json!({
            "type": if grid.is_track { "track" } else { "gcell" },
            "index": index, "direction": if grid.is_x { "x" } else { "y" },
            "id": grid.id, "start": grid.start, "step": grid.step, "count": grid.count,
            "mask": grid.has_mask.then_some(grid.mask), "same_mask": grid.same_mask,
            "layer_ids": grid.layer_ids, "layers": grid.layer_names,
        })).collect::<Vec<_>>(),
        "snapshot_write": metadata.as_ref().map(|m| json!({
            "dirty_lod_tile_count": m.dirty_lod_tile_count,
            "dirty_lod_rebuild_candidate_count": m.dirty_lod_rebuild_candidate_count,
            "written_side_file_count": m.written_side_file_count,
            "reused_side_file_count": m.reused_side_file_count,
        })),
        "manifest": path,
        "authority": resolved.authority.primary_path(),
        "instance_count": summary.instance_count,
        "technology_layer_count": catalog.len(),
        "shape_count": summary.projection_count,
        "technology_via_count": summary.via_count,
        "design_via_count": summary.design_via_count,
        "grid_count": summary.track_grid_count + summary.gcell_grid_count,
        "connectivity_count": diagnostics.connectivity_endpoint_count,
        "net_count": summary.net_count,
        "group_count": diagnostics.group_count,
        "layer_count": catalog.len(),
        "bbox": summary.has_bounds.then(|| bbox_json(bounds)),
        "design": {"name": diagnostics.design_name, "schema_version": schema_version,
            "version": (!diagnostics.def_version.is_empty())
                .then_some(diagnostics.def_version.as_str())
                .or_else(|| metadata.as_ref().and_then(|m| m.design_version.as_deref())),
            "dbu_per_micron": summary.dbu_per_micron,
            "manufacture_grid": diagnostics.manufacturing_grid_dbu},
        "open_ms": args.bench_open.then_some(json!({"session_open": open_ms, "prepare_summary": summary_ms})),
        "cold_sample": cold_sample,
        "layers": catalog.iter().map(|layer| json!({
            "layer_id": layer.id, "order": layer.order, "name": layer.name,
            "type": layer.layer_type, "display_role": layer_display_role(&layer.name, &layer.layer_type),
            "direction": layer.direction, "width": layer.width,
            "pitch_x": layer.pitch_x, "pitch_y": layer.pitch_y,
            "min_spacing": layer.min_spacing, "min_area": layer.min_area,
            "min_step": layer.min_step, "enclosure_below": layer.enclosure_below,
            "enclosure_above": layer.enclosure_above, "lef58_rule_count": layer.lef58_rule_count,
            "shape_count": layer.shape_count,
        })).collect::<Vec<_>>(),
    });
    if let (Some(layer), Some(bbox)) = (layer, bbox) {
        let (ids, candidates) = query_ids(&session, bbox, &[layer]);
        report["layer_query"] = json!({"layer": layer, "bbox": bbox_json(bbox), "hits": ids.len(),
            "shape_ids": ids, "candidates": candidates});
        if args.bench_viewport {
            let mut bench = measure(args.iterations, || {
                Ok(query_ids(&session, bbox, &[layer]).0.len())
            })?;
            bench["layer"] = json!(layer);
            bench["bbox"] = bbox_json(bbox);
            bench["candidates"] = json!(candidates);
            report["bench_viewport"] = bench;
        }
    } else if args.bench_viewport {
        anyhow::bail!("--bench-viewport requires a layer and bounds");
    }
    if let Some(point) = point {
        let (ids, _) = query_ids(&session, point_bounds(point, radius), &layers);
        let nearest = || {
            session.nearest_shape_filtered(
                point.x,
                point.y,
                if radius > 0 { radius } else { -1 },
                &layers,
                u32::MAX,
            )
        };
        let nearest_json = || {
            nearest().map(|shape| json!({"shape_id": shape.entity_id, "distance_squared": shape.distance_squared}))
        };
        report["point_query"] = json!({"point": {"x": point.x, "y": point.y}, "radius": radius, "layers": layers,
            "hits": ids.len(), "shape_ids": ids, "nearest": args.nearest.then(nearest_json).flatten()});
        if args.bench_point {
            let mut bench = measure(args.iterations, || {
                Ok(if args.nearest {
                    usize::from(nearest().is_some())
                } else {
                    query_ids(&session, point_bounds(point, radius), &layers)
                        .0
                        .len()
                })
            })?;
            bench["mode"] = json!(if args.nearest { "nearest" } else { "point" });
            bench["point"] = json!({"x": point.x, "y": point.y});
            bench["radius"] = json!(radius);
            bench["layers"] = json!(layers);
            bench["nearest"] = json!(args.nearest.then(nearest_json).flatten());
            report["bench_point"] = bench;
        }
    } else if args.bench_point {
        anyhow::bail!("--bench-point requires a point");
    }
    let mut name_benchmarks = Vec::new();
    for (kind, name) in [
        ("name", &args.name),
        ("net", &args.net_name),
        ("instance", &args.instance_name),
        ("pin", &args.pin_name),
        ("bus", &args.bus_name),
        ("group", &args.group_name),
    ] {
        let Some(name) = name else { continue };
        let query = || {
            let matches = |candidate: &str| candidate == name;
            let current = || true;
            let result = match kind {
                "name" => session.search_all(usize::MAX, &matches, &current),
                "net" => session.search_nets(usize::MAX, &matches, &current),
                "instance" => session.search_instances(usize::MAX, &matches, &current),
                "pin" => session.search_pins(
                    usize::MAX,
                    &|instance, pin| pin == name || format!("{instance}/{pin}") == *name,
                    &current,
                ),
                "bus" => session.search_buses(usize::MAX, &matches, &current),
                "group" => session.search_groups(usize::MAX, &matches, &current),
                _ => unreachable!(),
            }?;
            Ok::<_, anyhow::Error>(result.0)
        };
        let ids = query()?;
        report[format!("{kind}_query")] =
            json!({"kind": kind, "name": name, "hits": ids.len(), "shape_ids": ids});
        use chip_view_backend::ConnectivityScope;
        let scope = match kind {
            "net" => Some(ConnectivityScope::Net),
            "instance" => Some(ConnectivityScope::Instance),
            "pin" => Some(ConnectivityScope::Pin),
            _ => None,
        };
        if let Some(scope) = scope {
            let mut result = session.named_connectivity(scope, name, usize::MAX)?;
            result.endpoints.sort_unstable_by(|a, b| {
                (
                    &a.net_name,
                    &a.instance_name,
                    &a.pin_name,
                    &a.master_name,
                    a.special_net,
                )
                    .cmp(&(
                        &b.net_name,
                        &b.instance_name,
                        &b.pin_name,
                        &b.master_name,
                        b.special_net,
                    ))
            });
            report[format!("{kind}_query")]["endpoints"] = json!(result
                .endpoints
                .into_iter()
                .map(|row| json!({
                    "net": row.net_name,
                    "kind": connectivity_net_use(row.net_use),
                    "special_net": row.special_net,
                    "type": if row.block_pin { "io" } else { "instance" },
                    "instance": row.instance_name,
                    "pin": row.pin_name,
                    "master": row.master_name,
                }))
                .collect::<Vec<_>>());
        }
        let mut bench = measure(args.iterations, || Ok(query()?.len()))?;
        bench["kind"] = json!(kind);
        bench["name"] = json!(name);
        if kind == "name" {
            report["bench_name"] = bench.clone();
        }
        name_benchmarks.push(bench);
    }
    report["bench_queries"] = json!(name_benchmarks);
    if let Some(owner_type) = &args.owner_type {
        let ids = session.probe_owner_shapes(owner_type, args.owner_id)?;
        report["owner_query"] = if let Some(owner_id) = args.owner_id {
            json!({"owner_type": owner_type, "owner_id": owner_id, "hits": ids.len(), "shape_ids": ids})
        } else {
            json!({"owner_type_query": owner_type, "hits": ids.len(),
                "first_shape_id": ids.first().copied()})
        };
    }
    if let Some(id) = args.shape_id {
        report["shape_query"] = shape_detail(&session, id)?;
    }
    let spatial = session.probe_spatial_stats();
    report["view_tile_count"] = json!(spatial.overview_tiles);
    report["spatial_index"] =
        json!({"indexed_shapes": spatial.indexed_shapes, "built_layers": spatial.built_layers});
    report["memory"] = memory_report(&session);
    let delta_path = resolved
        .companion
        .as_deref()
        .map(chipgeom_reader::companion_delta_path)
        .transpose()?
        .flatten();
    let (count, latest) = delta_path
        .as_deref()
        .map(chipgeom_reader::read_delta_summary)
        .transpose()?
        .unwrap_or_default();
    report["delta"] = json!({
        "count": count,
        "latest": latest.map(|record| json!({
            "sequence_id": record.sequence_id,
            "command_id": record.command_id,
            "shape_id": record.shape_id,
            "old_version": record.old_version,
            "new_version": record.new_version,
        })),
    });
    let history = session.placement_history_stats();
    report["native_placement_history"] = json!({
        "revision": history.revision,
        "geometry_epoch": history.geometry_epoch,
        "undo_transactions": history.undo_transactions,
        "redo_transactions": history.redo_transactions,
        "saved_instance_origins": history.saved_instance_origins,
        "staged_slots": history.staged_slots,
    });
    if args.connectivity {
        write_connectivity_report(&session, &report)?;
    } else if args.json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        print_text("", &report);
    }
    Ok(())
}

fn connectivity_net_use(value: u8) -> &'static str {
    [
        "none", "signal", "analog", "power", "ground", "clock", "tieoff", "scan", "reset",
    ]
    .get(usize::from(value))
    .copied()
    .unwrap_or("unknown")
}

fn write_connectivity_report(session: &BackendSession, report: &Value) -> Result<()> {
    let mut out = BufWriter::new(std::io::stdout().lock());
    out.write_all(b"{")?;
    let fields = report
        .as_object()
        .context("Probe report must be a JSON object")?;
    for (key, value) in fields {
        if key == "memory" {
            continue;
        }
        serde_json::to_writer(&mut out, key)?;
        out.write_all(b":")?;
        serde_json::to_writer(&mut out, value)?;
        out.write_all(b",")?;
    }
    out.write_all(b"\"connectivity\":[")?;
    let mut first = true;
    let mut error = None;
    let complete = session.stream_connectivity(&mut |rows| {
        let result = (|| -> Result<()> {
            for row in rows {
                if !first {
                    out.write_all(b",")?;
                }
                first = false;
                serde_json::to_writer(
                    &mut out,
                    &json!({
                        "net": row.net_name,
                        "kind": connectivity_net_use(row.net_use),
                        "special_net": row.special_net,
                        "endpoint_type": if row.block_pin { "io" } else { "instance" },
                        "instance": row.instance_name,
                        "pin": row.pin_name,
                        "master": row.master_name,
                    }),
                )?;
            }
            Ok(())
        })();
        error = result.err();
        error.is_none()
    })?;
    if let Some(error) = error {
        return Err(error);
    }
    anyhow::ensure!(
        complete,
        "Connectivity stream ended before all endpoints were written"
    );
    out.write_all(b"],\"memory\":")?;
    serde_json::to_writer(&mut out, &memory_report(session))?;
    out.write_all(b"}\n")?;
    out.flush()?;
    Ok(())
}

fn memory_report(session: &BackendSession) -> Value {
    let stats = session.probe_spatial_stats();
    json!({
        "peak_rss_bytes": peak_rss_bytes(),
        "revision": stats.revision,
        "geometry_epoch": stats.geometry_epoch,
        "spatial_index": {
            "record_capacity_bytes": stats.spatial_record_capacity_bytes,
            "lookup_value_bytes": stats.spatial_lookup_value_bytes,
            "tree_value_bytes": stats.spatial_tree_value_bytes,
        },
        "overview": {
            "tile_value_bytes": stats.overview_tile_value_bytes,
            "vector_capacity_bytes": stats.overview_vector_capacity_bytes,
            "coarse_payload_bytes": stats.coarse_overview_payload_bytes,
            "disk_hits": stats.disk_overview_hits,
            "disk_misses": stats.disk_overview_misses,
        },
        "viewport_cache": {
            "retained_windows": stats.viewport_retained_windows,
            "retained_candidates": stats.viewport_retained_candidates,
            "retained_candidate_bytes": stats.viewport_retained_candidate_bytes,
            "current": stats.viewport_cache_current,
            "full_queries": stats.viewport_full_queries,
            "strip_queries": stats.viewport_strip_queries,
            "reuses": stats.viewport_reuses,
        }
    })
}

fn peak_rss_bytes() -> Option<u64> {
    // Linux reports the process high-water RSS in KiB. Other platforms
    // leave this field unavailable until an equivalent source is provided.
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|line| line.starts_with("VmHWM:"))?;
    line.split_whitespace()
        .nth(1)?
        .parse::<u64>()
        .ok()?
        .checked_mul(1024)
}

fn shape_detail(session: &BackendSession, id: u64) -> Result<Value> {
    let detail = session.entity_detail(id);
    if !detail.found {
        return Ok(json!({"shape_id": id, "found": false, "missing": true}));
    }
    let bounds = Rect32 {
        lx: detail.ll_x,
        ly: detail.ll_y,
        hx: detail.ur_x,
        hy: detail.ur_y,
    };
    let batch = match id >> 60 {
        2..=4 => {
            session.render_highlights(&rect(bounds), &[0], u32::MAX, &[id], None, usize::MAX)?
        }
        5 => session.render_pin_highlights(&[id]),
        _ => session.render_entities(&[id])?,
    };
    let geometry = batch.primitives.iter().map(|primitive| {
        let first = primitive.first_vertex as usize;
        let end = first + primitive.vertex_count as usize;
        let vertices = batch.vertices[first..end].iter().map(|p| json!({"x": p.x, "y": p.y})).collect::<Vec<_>>();
        json!({"kind": match primitive.kind { 1 => "line", 2 => "rect", 3 => "polygon", 4 => "point", _ => "unknown" },
            "layer": primitive.layer, "vertices": vertices, "width": primitive.width, "flags": primitive.flags,
            "begin_cap": primitive.begin_cap, "end_cap": primitive.end_cap})
    }).collect::<Vec<_>>();
    let route = &detail.route;
    let route_json = (!route.status.is_empty()).then(|| {
        json!({
            "status": route.status,
            "shield_net": (!route.shield_net.is_empty()).then_some(route.shield_net.as_str()),
            "width": route.has_width.then_some(route.width),
            "mask": route.has_mask.then_some(route.mask),
            "taper": route.taper,
            "taper_rule": (!route.taper_rule.is_empty()).then_some(route.taper_rule.as_str()),
            "shape": (!route.shape.is_empty()).then_some(route.shape.as_str()),
            "style": route.has_style.then_some(route.style),
        })
    });
    let owner_info = (!detail.owner_type.is_empty()).then(|| {
        json!({
            "type": detail.owner_type, "id": detail.owner, "domain": detail.owner_domain,
            "name": (!detail.owner_name.is_empty()).then_some(detail.owner_name.as_str()),
            "local_name": (!detail.owner_local_name.is_empty()).then_some(detail.owner_local_name.as_str()),
            "aliases": detail.owner_aliases,
            "terminal_id": (detail.owner_terminal != u64::MAX).then_some(detail.owner_terminal),
            "port_id": (detail.owner_port != u64::MAX).then_some(detail.owner_port),
            "master": (!detail.master_name.is_empty()).then_some(detail.master_name.as_str()),
            "site": (!detail.site_name.is_empty()).then_some(detail.site_name.as_str()),
            "flags": detail.has_owner_flags.then_some(detail.owner_flags),
        })
    });
    Ok(json!({"shape_id": id, "found": true, "missing": false,
        "layer": detail.layer, "kind": detail.kind, "owner_domain": detail.owner_domain,
        "owner_id": detail.owner, "owner_name": detail.owner_name, "net": detail.net,
        "owner": owner_info,
        "wire": detail.wire, "source_path": detail.source_path, "flags": detail.flags,
        "state": "alive", "bbox": bbox_json(bounds), "geometry": geometry, "route": route_json,
        "vias": detail.vias.iter().map(|via| json!({"name": via.name, "layers": via.layers,
            "from_design": via.from_design, "is_default": via.is_default, "generated": via.generated,
            "rule": via.rule, "rows": via.rows, "columns": via.columns,
            "cut_size": via.cut_size, "cut_spacing": via.cut_spacing,
            "bottom_enclosure": via.bottom_enclosure, "top_enclosure": via.top_enclosure,
            "placement_orientation": via.placement_orientation, "placement_masks": via.placement_masks,
            "array_rows": via.array_rows, "array_columns": via.array_columns, "array_step": via.array_step})).collect::<Vec<_>>()
    }))
}
