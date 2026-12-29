use std::collections::HashMap;

use anyhow::{Context, Result};
use chipgeom_format::{
    LayerId, LinePayload, OwnerRef, OwnerType, Point32, Rect32, ShapeId, ShapeKind, ShapeRecord,
    ShapeState,
};

use crate::transform::normalize_rect;
use crate::{GridMetadata, LayerMetadata};

const LINE_PAYLOAD_SIZE: u32 = core::mem::size_of::<LinePayload>() as u32;

fn is_non_empty_rect(r: Rect32) -> bool {
    let r = normalize_rect(r);
    r.lx < r.hx && r.ly < r.hy
}

/// Reference bounds for grid line expansion: normalized die rectangle, falling
/// back to a valid core rectangle.
pub(crate) fn grid_reference_bounds(
    flat_shapes: &[ShapeRecord],
    flat_owners: &[OwnerRef],
) -> Option<Rect32> {
    let mut core_fallback = None;
    for shape in flat_shapes {
        if shape.state != ShapeState::Alive as u8 {
            continue;
        }
        let Some(owner) = flat_owners.get(shape.owner_index as usize) else {
            continue;
        };
        if owner.owner_type == OwnerType::Die as u8 && is_non_empty_rect(shape.bbox) {
            return Some(normalize_rect(shape.bbox));
        }
        if core_fallback.is_none()
            && owner.owner_type == OwnerType::Core as u8
            && is_non_empty_rect(shape.bbox)
        {
            core_fallback = Some(normalize_rect(shape.bbox));
        }
    }
    core_fallback
}

fn grid_direction_code(direction: &str) -> Option<u32> {
    if direction.eq_ignore_ascii_case("x") {
        Some(1)
    } else if direction.eq_ignore_ascii_case("y") {
        Some(2)
    } else {
        None
    }
}

fn layer_name_map(layers: &[LayerMetadata]) -> HashMap<&str, LayerId> {
    let mut map = HashMap::with_capacity(layers.len());
    for layer in layers {
        map.entry(layer.name.as_str()).or_insert(layer.layer_id);
    }
    map
}

fn clamp_i64_to_i32(value: i64) -> i32 {
    value.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

fn line_bbox(begin: Point32, end: Point32, width: i32) -> Rect32 {
    let half = (i64::from(width) + 1) / 2;
    let min_x = i64::from(begin.x.min(end.x));
    let min_y = i64::from(begin.y.min(end.y));
    let max_x = i64::from(begin.x.max(end.x));
    let max_y = i64::from(begin.y.max(end.y));
    Rect32 {
        lx: clamp_i64_to_i32(min_x - half),
        ly: clamp_i64_to_i32(min_y - half),
        hx: clamp_i64_to_i32(max_x + half),
        hy: clamp_i64_to_i32(max_y + half),
    }
}

/// Count exact number of grid lines that will be emitted by `append_grid_lines`.
pub(crate) fn count_expanded_grid_lines(
    grids: &[GridMetadata],
    reference_bounds: Option<Rect32>,
) -> Result<usize> {
    let Some(_) = reference_bounds else {
        return Ok(0);
    };

    let mut total: usize = 0;
    for grid in grids {
        if grid.count == 0 || grid.step <= 0 {
            continue;
        }
        if grid_direction_code(&grid.direction).is_none() {
            continue;
        }
        let is_track = grid.grid_type.eq_ignore_ascii_case("track");
        let is_gcell = grid.grid_type.eq_ignore_ascii_case("gcell");
        if !is_track && !is_gcell {
            continue;
        }

        let layer_multiplier = if is_track {
            grid.layer_names.len().max(1)
        } else {
            1
        };

        let mut valid_positions: usize = 0;
        for index in 0..grid.count {
            let Some(coord_i64) = i64::from(index)
                .checked_mul(grid.step)
                .and_then(|delta| grid.start.checked_add(delta))
            else {
                continue;
            };
            if i32::try_from(coord_i64).is_ok() {
                valid_positions += 1;
            }
        }
        let emitted = valid_positions
            .checked_mul(layer_multiplier)
            .context("grid line count overflow")?;
        total = total
            .checked_add(emitted)
            .context("total grid line count overflow")?;
    }
    Ok(total)
}

/// Synthesize `TrackGrid` and `GCellGrid` `LinePayload` shapes from `grid_metadata`.
pub(crate) fn append_grid_lines(
    grids: &[GridMetadata],
    layers: &[LayerMetadata],
    reference_bounds: Option<Rect32>,
    next_shape_id: &mut ShapeId,
    shapes: &mut Vec<ShapeRecord>,
    owners: &mut Vec<OwnerRef>,
    payload: &mut Vec<u8>,
) -> Result<()> {
    let Some(bounds) = reference_bounds else {
        return Ok(());
    };
    let layer_by_name = layer_name_map(layers);
    let mut resolved_layers = Vec::<LayerId>::new();

    for grid in grids {
        if grid.count == 0 || grid.step <= 0 {
            continue;
        }
        let Some(dir_code) = grid_direction_code(&grid.direction) else {
            continue;
        };

        if grid.grid_type.eq_ignore_ascii_case("track") {
            resolved_layers.clear();
            if grid.layer_names.is_empty() {
                resolved_layers.push(0);
            } else {
                for name in &grid.layer_names {
                    resolved_layers.push(layer_by_name.get(name.as_str()).copied().unwrap_or(0));
                }
            }
            let width = grid.width.max(1);
            for (layer_ordinal, &layer_id) in resolved_layers.iter().enumerate() {
                let path0 = u32::try_from(layer_ordinal).context("grid layer ordinal overflow")?;
                for line_ordinal in 0..grid.count {
                    let Some(coord_i64) = i64::from(line_ordinal)
                        .checked_mul(grid.step)
                        .and_then(|delta| grid.start.checked_add(delta))
                    else {
                        continue;
                    };
                    let Ok(coord) = i32::try_from(coord_i64) else {
                        continue;
                    };
                    let (begin, end) = if dir_code == 1 {
                        (
                            Point32 {
                                x: coord,
                                y: bounds.ly,
                            },
                            Point32 {
                                x: coord,
                                y: bounds.hy,
                            },
                        )
                    } else {
                        (
                            Point32 {
                                x: bounds.lx,
                                y: coord,
                            },
                            Point32 {
                                x: bounds.hx,
                                y: coord,
                            },
                        )
                    };
                    let line = LinePayload {
                        begin,
                        end,
                        width,
                        flags: 0,
                    };
                    let owner_index =
                        u32::try_from(owners.len()).context("grid owner_index overflow")?;
                    owners.push(OwnerRef {
                        owner_type: OwnerType::TrackGrid as u8,
                        owner_id: u64::from(grid.index),
                        path0,
                        path1: line_ordinal,
                        path2: dir_code,
                        path3: 0,
                        ..OwnerRef::default()
                    });
                    let id = *next_shape_id;
                    *next_shape_id = next_shape_id
                        .checked_add(1)
                        .context("grid synthetic shape_id overflow")?;
                    let payload_offset = payload.len() as u64;
                    payload.extend_from_slice(bytemuck::bytes_of(&line));
                    shapes.push(ShapeRecord {
                        id,
                        version: 1,
                        layer_id,
                        kind: ShapeKind::Line as u8,
                        state: ShapeState::Alive as u8,
                        flags: 0,
                        reserved_padding0: 0,
                        owner_index,
                        payload_offset,
                        payload_size: LINE_PAYLOAD_SIZE,
                        style_class: 0,
                        bbox: line_bbox(begin, end, width),
                    });
                }
            }
        } else if grid.grid_type.eq_ignore_ascii_case("gcell") {
            let width = 1;
            for line_ordinal in 0..grid.count {
                let Some(coord_i64) = i64::from(line_ordinal)
                    .checked_mul(grid.step)
                    .and_then(|delta| grid.start.checked_add(delta))
                else {
                    continue;
                };
                let Ok(coord) = i32::try_from(coord_i64) else {
                    continue;
                };
                let (begin, end) = if dir_code == 1 {
                    (
                        Point32 {
                            x: coord,
                            y: bounds.ly,
                        },
                        Point32 {
                            x: coord,
                            y: bounds.hy,
                        },
                    )
                } else {
                    (
                        Point32 {
                            x: bounds.lx,
                            y: coord,
                        },
                        Point32 {
                            x: bounds.hx,
                            y: coord,
                        },
                    )
                };
                let line = LinePayload {
                    begin,
                    end,
                    width,
                    flags: 0,
                };
                let owner_index =
                    u32::try_from(owners.len()).context("grid owner_index overflow")?;
                owners.push(OwnerRef {
                    owner_type: OwnerType::GCellGrid as u8,
                    owner_id: u64::from(grid.index),
                    path0: line_ordinal,
                    path1: dir_code,
                    path2: 0,
                    path3: 0,
                    ..OwnerRef::default()
                });
                let id = *next_shape_id;
                *next_shape_id = next_shape_id
                    .checked_add(1)
                    .context("grid synthetic shape_id overflow")?;
                let payload_offset = payload.len() as u64;
                payload.extend_from_slice(bytemuck::bytes_of(&line));
                shapes.push(ShapeRecord {
                    id,
                    version: 1,
                    layer_id: 0,
                    kind: ShapeKind::Line as u8,
                    state: ShapeState::Alive as u8,
                    flags: 0,
                    reserved_padding0: 0,
                    owner_index,
                    payload_offset,
                    payload_size: LINE_PAYLOAD_SIZE,
                    style_class: 0,
                    bbox: line_bbox(begin, end, width),
                });
            }
        }
    }

    Ok(())
}
