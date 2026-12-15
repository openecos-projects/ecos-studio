//! Reference calculations for rendering, selection and metadata tests.
use super::*;

pub(super) fn style_for_shape(style: LayerStyle, owner: Option<&OwnerRef>) -> LayerStyle {
    let owner_type = owner.and_then(|owner| OwnerType::from_raw(owner.owner_type));
    style_for_owner_type(style, owner_type)
}

pub(super) fn shape_label_kind(owner_type: OwnerType, owner: &OwnerRef) -> Option<ShapeLabelKind> {
    Some(match owner_type {
        OwnerType::IoPinPortShape => ShapeLabelKind::IoPin,
        OwnerType::PinPortShape if owner.path0 == 0 => ShapeLabelKind::IoPin,
        OwnerType::PinPortShape | OwnerType::InstancePinPortShape => ShapeLabelKind::Pin,
        OwnerType::NetWireSegment => ShapeLabelKind::Net,
        OwnerType::SpecialWireSegment => ShapeLabelKind::Pdn,
        OwnerType::InstanceBBox => ShapeLabelKind::Instance,
        _ => return None,
    })
}

pub(super) fn shape_label_candidate(
    geometry: ShapeGeometry,
    owner: Option<&OwnerRef>,
    owner_name: Option<&str>,
    selected: bool,
    highlighted: bool,
    world: Rect32,
    canvas: egui::Rect,
    zoom: f32,
    pan: egui::Vec2,
) -> Option<ShapeLabelCandidate> {
    let ShapeGeometry::Rect(rect) = geometry else {
        return None;
    };
    let screen_rect = shape_screen_rect(rect, world, canvas, zoom, pan);
    let visible_rect = screen_rect.intersect(canvas);
    if !screen_rect.is_positive() || !visible_rect.is_positive() {
        return None;
    }

    let owner = owner?;
    let owner_type = OwnerType::from_raw(owner.owner_type)?;
    let owner_name = owner_name?.trim();
    let kind = shape_label_kind(owner_type, owner)?;
    let text = shape_label_text(kind, owner_type, owner, owner_name)?;
    let key = shape_label_key(kind, owner, owner_name);

    Some(ShapeLabelCandidate {
        key,
        anchor_rect: screen_rect,
        text,
        kind,
        rank_area: visible_rect.area(),
        selected,
        highlighted,
    })
}

pub(super) fn shape_label_text(
    kind: ShapeLabelKind,
    owner_type: OwnerType,
    owner: &OwnerRef,
    owner_name: &str,
) -> Option<String> {
    let text = match kind {
        ShapeLabelKind::Pin
            if matches!(
                owner_type,
                OwnerType::PinPortShape | OwnerType::InstancePinPortShape
            ) && owner.path0 != 0 =>
        {
            local_shape_label_name(owner_name)
        }
        _ => owner_name,
    }
    .trim();
    (!text.is_empty()).then(|| text.to_string())
}

pub(super) fn local_shape_label_name(name: &str) -> &str {
    name.rsplit_once('/')
        .map(|(_, local_name)| local_name)
        .unwrap_or(name)
}

pub(super) fn shape_label_key(
    kind: ShapeLabelKind,
    owner: &OwnerRef,
    owner_name: &str,
) -> ShapeLabelKey {
    match kind {
        ShapeLabelKind::IoPin | ShapeLabelKind::Net | ShapeLabelKind::Pdn => ShapeLabelKey::Named {
            kind,
            text: owner_name.trim().to_string(),
        },
        ShapeLabelKind::Pin | ShapeLabelKind::Instance => ShapeLabelKey::Owner {
            owner_type: owner.owner_type,
            owner_id: owner.owner_id,
        },
    }
}

pub(super) fn search_highlight_outer_stroke() -> egui::Stroke {
    egui::Stroke::new(4.0_f32, egui::Color32::from_rgb(255, 64, 192))
}

pub(super) fn search_highlight_inner_stroke() -> egui::Stroke {
    egui::Stroke::new(1.5_f32, egui::Color32::from_rgb(255, 248, 210))
}

pub(super) fn clock_tree_highlight_strokes(
    role: clock_tree::ClockTreeHighlightRole,
) -> (egui::Stroke, egui::Stroke) {
    match role {
        clock_tree::ClockTreeHighlightRole::Parent => (
            egui::Stroke::new(4.0_f32, egui::Color32::from_rgb(74, 222, 128)),
            egui::Stroke::new(1.5_f32, egui::Color32::from_rgb(226, 255, 238)),
        ),
        clock_tree::ClockTreeHighlightRole::Child => (
            egui::Stroke::new(4.0_f32, egui::Color32::from_rgb(255, 166, 64)),
            egui::Stroke::new(1.5_f32, egui::Color32::from_rgb(255, 244, 220)),
        ),
    }
}

/// Chebyshev distance from a point to a rectangle: 0 while inside, otherwise
/// the gap to the nearest horizontal or vertical edge.
pub(super) fn rect_edge_distance_dbu(rect: Rect32, point: Point32) -> i32 {
    rect.lx
        .saturating_sub(point.x)
        .max(point.x.saturating_sub(rect.hx))
        .max(rect.ly.saturating_sub(point.y))
        .max(point.y.saturating_sub(rect.hy))
}

pub(super) fn diagnostics_lines(
    memory: &ChipViewMemoryStats,
    delta: &DeltaStats,
    view_tile_count: usize,
    exact_cache: RenderCacheStats,
    tile_cache: RenderCacheStats,
) -> Vec<String> {
    let mut lines = vec![
        format!("mmap bytes: {}", memory.mapped_bytes.total()),
        format!("index bytes: {}", memory.index_bytes.total_bytes),
        format!("total memory: {}", memory.mapped_plus_index_bytes),
        format!("view tiles: {view_tile_count}"),
        cache_stats_line("exact cache", exact_cache),
        cache_stats_line("tile cache", tile_cache),
        format!("delta records: {}", delta.record_count),
    ];

    lines.push(match (
        delta.latest_sequence_id,
        delta.latest_command_id,
        delta.latest_shape_id,
        delta.latest_old_version,
        delta.latest_new_version,
    ) {
        (Some(sequence_id), Some(command_id), Some(shape_id), Some(old_version), Some(new_version)) => {
            format!("latest delta: seq {sequence_id} cmd {command_id} shape {shape_id} v{old_version}->{new_version}")
        }
        _ => "latest delta: none".to_string(),
    });

    lines
}

pub(super) fn design_metadata_lines(manifest: &chip_model::DesignMetadata) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(name) = manifest.design_name.as_deref() {
        lines.push(format!("design: {name}"));
    }
    if let Some(version) = manifest.design_version.as_deref() {
        lines.push(format!("design version: {version}"));
    }
    if let Some(dbu_per_micron) = manifest.dbu_per_micron {
        lines.push(format!("dbu per micron: {dbu_per_micron}"));
    }
    if let Some(manufacture_grid) = manifest.manufacture_grid {
        lines.push(format!("manufacture grid: {manufacture_grid}"));
    }
    if let Some(dirty_lod_tile_count) = manifest.dirty_lod_tile_count {
        lines.push(format!("dirty LOD tiles: {dirty_lod_tile_count}"));
    }
    if let Some(dirty_lod_rebuild_candidate_count) = manifest.dirty_lod_rebuild_candidate_count {
        lines.push(format!(
            "dirty LOD candidates: {dirty_lod_rebuild_candidate_count}"
        ));
    }
    if let Some(written_side_file_count) = manifest.written_side_file_count {
        lines.push(format!("written side files: {written_side_file_count}"));
    }
    if let Some(reused_side_file_count) = manifest.reused_side_file_count {
        lines.push(format!("reused side files: {reused_side_file_count}"));
    }
    lines
}

pub(super) fn semantic_metadata_lines(
    site_count: usize,
    master_count: usize,
    via_count: usize,
    grid_count: usize,
    connectivity_count: usize,
    net_count: usize,
    bus_count: usize,
    group_count: usize,
) -> Vec<String> {
    vec![
        format!("sites: {site_count}"),
        format!("masters: {master_count}"),
        format!("via definitions: {via_count}"),
        format!("grid definitions: {grid_count}"),
        format!("connectivity endpoints: {connectivity_count}"),
        format!("net definitions: {net_count}"),
        format!("buses: {bus_count}"),
        format!("groups: {group_count}"),
    ]
}

pub(super) fn cache_stats_line(label: &str, stats: RenderCacheStats) -> String {
    format!(
        "{label}: {} entries, {} hits, {} misses",
        stats.entries, stats.hits, stats.misses
    )
}

pub(super) fn instance_move_is_allowed(owner_type: u8) -> bool {
    OwnerType::from_raw(owner_type) == Some(OwnerType::InstanceBBox)
}

/// Picks the editable instance bbox under (or within `tolerance_dbu` of) the
/// point. Exact containment wins over near-misses; within each group the
/// later candidate in iteration order wins, preserving the previous
/// topmost-shape behavior. `tolerance_dbu` is 0 for an exact hit test.
pub(super) fn pick_top_editable_instance_bbox<'a>(
    candidates: impl IntoIterator<Item = (&'a ShapeRecord, &'a OwnerRef)>,
    point: Point32,
    tolerance_dbu: i32,
) -> Option<ShapeId> {
    let mut best: Option<(i64, std::cmp::Reverse<usize>, ShapeId)> = None;
    for (index, (shape, owner)) in candidates.into_iter().enumerate() {
        if !(shape.state == ShapeState::Alive as u8
            && shape.kind == ShapeKind::Rect as u8
            && OwnerType::from_raw(owner.owner_type) == Some(OwnerType::InstanceBBox))
        {
            continue;
        }
        let distance = i64::from(rect_edge_distance_dbu(shape.bbox, point));
        if distance > i64::from(tolerance_dbu) {
            continue;
        }
        let key = (distance, std::cmp::Reverse(index));
        if best
            .as_ref()
            .is_none_or(|(best_distance, best_index, _)| key < (*best_distance, *best_index))
        {
            best = Some((distance, std::cmp::Reverse(index), shape.id));
        }
    }
    best.map(|(_, _, shape_id)| shape_id)
}

pub(super) fn edit_capability_lines(
    shape: &ShapeRecord,
    owner: Option<&OwnerRef>,
    edit_enabled: bool,
) -> Vec<String> {
    if !edit_enabled {
        return vec!["edit: view-only session".to_string()];
    }
    if shape.state != ShapeState::Alive as u8 {
        return vec!["edit: read-only, shape is not alive".to_string()];
    }
    if shape.kind != ShapeKind::Rect as u8 {
        return vec!["edit: read-only, only rect shapes are editable".to_string()];
    }

    let Some(owner) = owner else {
        return vec!["edit: read-only, owner unavailable".to_string()];
    };

    if !instance_move_is_allowed(owner.owner_type) {
        return vec![format!(
            "edit: read-only, {} is not editable",
            OwnerType::label_from_raw(owner.owner_type)
        )];
    }

    vec![
        "edit: move".to_string(),
        "edit note: instance resize is rejected; move preserves master size".to_string(),
    ]
}

pub(super) fn is_context_owner_type(owner_type: u8) -> bool {
    matches!(
        OwnerType::from_raw(owner_type),
        Some(OwnerType::TrackGrid | OwnerType::GCellGrid | OwnerType::Obs)
    )
}

pub(super) fn owner_uses_layer_visibility(owner_type: Option<OwnerType>) -> bool {
    !matches!(
        owner_type,
        Some(
            OwnerType::Die
                | OwnerType::Core
                | OwnerType::Row
                | OwnerType::InstanceBBox
                | OwnerType::InstanceHalo
                | OwnerType::Region
        )
    )
}

pub(super) fn shape_uses_layer_visibility(
    shape: &ShapeRecord,
    owner_type: Option<OwnerType>,
) -> bool {
    shape.layer_id != LAYOUT_GEOMETRY_LAYER && owner_uses_layer_visibility(owner_type)
}

pub(super) fn is_renderable_shape_kind(kind: u8) -> bool {
    kind == ShapeKind::Rect as u8 || kind == ShapeKind::Line as u8 || kind == ShapeKind::Point as u8
}

pub(super) fn selection_detail_lines(
    shape: &ShapeRecord,
    owner: Option<&OwnerRef>,
    owner_name: Option<&str>,
    owner_local_name: Option<&str>,
) -> Vec<String> {
    let mut lines = vec![
        format!("shape: {}", shape.id),
        format!("kind: {}", shape_kind_label(shape.kind)),
        format!("state: {}", shape_state_label(shape.state)),
        format!("version: {}", shape.version),
        format!("layer: {}", shape.layer_id),
        format!("flags: 0x{:04x}", shape.flags),
        format!(
            "bbox: {} {} {} {}",
            shape.bbox.lx, shape.bbox.ly, shape.bbox.hx, shape.bbox.hy
        ),
    ];

    if let Some(owner) = owner {
        lines.push(format!(
            "owner: {} {}",
            OwnerType::label_from_raw(owner.owner_type),
            owner.owner_id
        ));
        lines.push(format!("owner flags: 0x{:04x}", owner.flags));
        if let Some(name) = owner_name {
            lines.push(format!("name: {name}"));
        }
        if let Some(local_name) = owner_local_name {
            lines.push(format!("local name: {local_name}"));
            if let Some(local_info) = OwnerLocalInfo::parse(local_name) {
                lines.extend(owner_local_info_lines(&local_info));
            }
        }
        lines.push(format!(
            "path: {} {} {} {}",
            owner.path0, owner.path1, owner.path2, owner.path3
        ));
    } else {
        lines.push("owner: unavailable".to_string());
    }

    lines
}

pub(super) fn owner_local_info_lines(local_info: &OwnerLocalInfo) -> Vec<String> {
    if local_info.kind == "via" {
        return via_local_info_lines(local_info);
    }

    let mut lines = Vec::new();
    if let Some(master) = local_info.field("master") {
        lines.push(format!("master: {master}"));
    }
    if let Some(site) = local_info.field("site") {
        lines.push(format!("site: {site}"));
    }
    lines
}

pub(super) fn via_local_info_lines(local_info: &OwnerLocalInfo) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(via) = local_info.field("via") {
        lines.push(format!("via: {via}"));
    }
    if let Some(master) = local_info.field("master") {
        lines.push(format!("via master: {master}"));
    }
    if let Some(via_type) = local_info.field("type") {
        lines.push(format!("via type: {via_type}"));
    }
    if let Some(rule) = local_info.field("rule") {
        lines.push(format!("via rule: {rule}"));
    }

    let bottom = local_info.field("bottom");
    let cut = local_info.field("cut");
    let top = local_info.field("top");
    if bottom.is_some() || cut.is_some() || top.is_some() {
        lines.push(format!(
            "via layers: {} / {} / {}",
            bottom.unwrap_or("?"),
            cut.unwrap_or("?"),
            top.unwrap_or("?")
        ));
    }

    let cut_size = local_info.field("cut_size");
    let cut_spacing = local_info.field("cut_spacing");
    if cut_size.is_some() || cut_spacing.is_some() {
        lines.push(format!(
            "via cut: size {} spacing {}",
            cut_size.unwrap_or("?"),
            cut_spacing.unwrap_or("?")
        ));
    }

    let enclosure_bottom = local_info.field("enclosure_bottom");
    let enclosure_top = local_info.field("enclosure_top");
    if enclosure_bottom.is_some() || enclosure_top.is_some() {
        lines.push(format!(
            "via enclosure: bottom {} top {}",
            enclosure_bottom.unwrap_or("?"),
            enclosure_top.unwrap_or("?")
        ));
    }

    if let Some(rowcol) = local_info.field("rowcol") {
        lines.push(format!("via row/col: {rowcol}"));
    }
    if local_info.field("default") == Some("true") {
        lines.push("via default: true".to_string());
    }
    lines
}

pub(super) fn selection_connectivity_lines(endpoints: &[&ConnectivityMetadata]) -> Vec<String> {
    let mut lines = selection_connectivity_header_lines(endpoints);
    for endpoint in endpoints.iter().take(MAX_SELECTION_ENDPOINT_LINES) {
        lines.push(selection_connectivity_endpoint_line(endpoint));
    }
    if let Some(line) = selection_connectivity_omitted_line(endpoints) {
        lines.push(line);
    }
    lines
}

pub(super) fn selection_connectivity_header_lines(
    endpoints: &[&ConnectivityMetadata],
) -> Vec<String> {
    if endpoints.is_empty() {
        return Vec::new();
    }

    vec![format!("connectivity endpoints: {}", endpoints.len())]
}

pub(super) fn selection_connectivity_endpoint_line(endpoint: &ConnectivityMetadata) -> String {
    format!(
        "endpoint: {} {} {} master:{}",
        empty_label(&endpoint.endpoint_type),
        empty_label(&endpoint.instance_name),
        empty_label(&endpoint.pin_name),
        empty_label(&endpoint.master_name)
    )
}

pub(super) fn selection_connectivity_omitted_line(
    endpoints: &[&ConnectivityMetadata],
) -> Option<String> {
    (endpoints.len() > MAX_SELECTION_ENDPOINT_LINES).then(|| {
        format!(
            "endpoints omitted: {}",
            endpoints.len() - MAX_SELECTION_ENDPOINT_LINES
        )
    })
}

pub(super) fn empty_label(value: &str) -> &str {
    if value.is_empty() {
        "-"
    } else {
        value
    }
}

pub(super) fn shape_kind_label(kind: u8) -> &'static str {
    match kind {
        value if value == ShapeKind::Point as u8 => "point",
        value if value == ShapeKind::Line as u8 => "line",
        value if value == ShapeKind::Rect as u8 => "rect",
        _ => "other",
    }
}

pub(super) fn shape_state_label(state: u8) -> &'static str {
    match state {
        value if value == ShapeState::Alive as u8 => "alive",
        value if value == ShapeState::Deleted as u8 => "deleted",
        _ => "other",
    }
}

pub(super) fn retain_existing_shape_id<F>(
    shape_id: Option<ShapeId>,
    mut exists: F,
) -> Option<ShapeId>
where
    F: FnMut(ShapeId) -> bool,
{
    shape_id.filter(|shape_id| exists(*shape_id))
}
