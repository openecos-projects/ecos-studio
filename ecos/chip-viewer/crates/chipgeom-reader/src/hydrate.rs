use std::collections::HashMap;
use std::mem::size_of;

use anyhow::{ensure, Context, Result};
use chipgeom_format::{
    GeometryMetaRecord, GeometryNameRecord, GeometrySidMapRecord, LayerId, LinePayload, OwnerId,
    OwnerRef, OwnerType, Rect32, RectPayload, ShapeId, ShapeKind, ShapeRecord, ShapeState,
    MASTER_LOCAL_RECT_PIN,
};

use crate::binary::{BinaryTable, Table};
use crate::compression::MAX_HYDRATED_BYTES;
use crate::hydrate_grids::{append_grid_lines, count_expanded_grid_lines, grid_reference_bounds};
use crate::hydrate_names::{
    owner_alias, resolve_instance_owner_ids, source_name_record, PinOwnerAllocator,
};
use crate::instanced::InstancedTables;
use crate::transform::{normalize_rect, transform_instance_rect, transform_via_rect};
use crate::{GeometryManifest, GridMetadata, LayerMetadata};

const RECT_PAYLOAD_SIZE: u32 = size_of::<RectPayload>() as u32;

pub(crate) struct HydratedTables {
    pub(crate) shapes: Table<ShapeRecord>,
    pub(crate) owners: Table<OwnerRef>,
    pub(crate) payload: Table<u8>,
    pub(crate) name_index: Table<GeometryNameRecord>,
}

/// Validate the flat v2 prefix before hydration.
#[allow(clippy::too_many_arguments)]
pub(crate) fn validate_v2_flat_prefix(
    manifest: &GeometryManifest,
    meta_records: &[GeometryMetaRecord],
    flat_shapes: &[ShapeRecord],
    flat_owners: &[OwnerRef],
    flat_payload: &[u8],
    name_bytes: &[u8],
    original_name_records: &[GeometryNameRecord],
    sidmap: &[GeometrySidMapRecord],
) -> Result<GeometryMetaRecord> {
    ensure!(
        manifest.shape_count == flat_shapes.len() as u64,
        "manifest shape_count does not match geometry.shapes.bin"
    );
    ensure!(
        manifest.owner_count == flat_owners.len() as u64,
        "manifest owner_count does not match geometry.owners.bin"
    );
    ensure!(
        manifest.payload_size == flat_payload.len() as u64,
        "manifest payload_size does not match geometry.payload.bin"
    );
    let [meta] = meta_records else {
        anyhow::bail!("geometry.meta.bin must contain exactly one record");
    };
    ensure!(
        meta.next_shape_id != 0,
        "geometry.meta.bin next_shape_id must be non-zero"
    );
    ensure!(
        meta.shape_count == flat_shapes.len() as u64
            && meta.owner_count == flat_owners.len() as u64
            && meta.payload_size == flat_payload.len() as u64
            && meta.name_record_count == original_name_records.len() as u64
            && meta.name_payload_size == name_bytes.len() as u64,
        "geometry.meta.bin counts do not match snapshot files"
    );
    ensure!(
        sidmap.len() == flat_shapes.len(),
        "geometry.sidmap.bin count does not match geometry.shapes.bin"
    );

    let owner_len = flat_owners.len();
    let payload_len = flat_payload.len() as u64;
    for (index, shape) in flat_shapes.iter().enumerate() {
        let expected_id = (index as u64)
            .checked_add(1)
            .context("flat shape id overflow")?;
        ensure!(
            shape.id == expected_id,
            "v2 flat shape[{index}] id {} does not match expected {expected_id}",
            shape.id
        );
        ensure!(
            sidmap[index].shape_id == shape.id,
            "sidmap[{index}] shape_id {} does not match flat shape id {}",
            sidmap[index].shape_id,
            shape.id
        );
        ensure!(
            (shape.owner_index as usize) < owner_len,
            "flat shape[{index}] owner_index {} out of bounds ({owner_len})",
            shape.owner_index
        );
        let payload_end = shape
            .payload_offset
            .checked_add(u64::from(shape.payload_size))
            .context("flat shape payload range overflow")?;
        ensure!(
            payload_end <= payload_len,
            "flat shape[{index}] payload range {}..{payload_end} exceeds payload len {payload_len}",
            shape.payload_offset
        );
    }

    let name_record_count = original_name_records.len();
    for (index, owner) in flat_owners.iter().enumerate() {
        if owner.name_id != 0 {
            ensure!(
                (owner.name_id as usize) <= name_record_count,
                "flat owner[{index}] name_id {} exceeds name_index len {name_record_count}",
                owner.name_id
            );
        }
    }

    let name_bytes_len = name_bytes.len() as u64;
    for (index, record) in original_name_records.iter().enumerate() {
        let end = record
            .name_offset
            .checked_add(u64::from(record.name_size))
            .context("name record range overflow")?;
        ensure!(
            end <= name_bytes_len,
            "name_index[{index}] byte range {}..{end} exceeds names len {name_bytes_len}",
            record.name_offset
        );
    }

    Ok(*meta)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn hydrate_v2(
    meta: GeometryMetaRecord,
    flat_shapes: BinaryTable<ShapeRecord>,
    flat_owners: BinaryTable<OwnerRef>,
    flat_payload: BinaryTable<u8>,
    flat_name_index: BinaryTable<GeometryNameRecord>,
    name_bytes: &[u8],
    instanced: &InstancedTables,
    layer_metadata: &[LayerMetadata],
    grid_metadata: &[GridMetadata],
) -> Result<HydratedTables> {
    let flat_shape_count = flat_shapes.as_slice().len();
    let flat_owner_count = flat_owners.as_slice().len();
    let flat_payload_len = flat_payload.as_slice().len();
    let original_name_count = flat_name_index.as_slice().len();

    let wires = instanced.wires();
    let masters = instanced.masters();
    let master_rects = instanced.master_rects();
    let vias = instanced.vias();
    let via_rects = instanced.via_rects();
    let instances = instanced.instances();
    let via_instances = instanced.via_instances();

    // Preflight sizing & budget calculation before allocating unified buffers.
    let mut halo_count: usize = 0;
    let mut master_rect_total: usize = 0;
    for inst in instances {
        if inst.has_halo != 0 {
            halo_count += 1;
        }
        let master = &masters[inst.master_id as usize];
        master_rect_total = master_rect_total
            .checked_add(master.rect_count as usize)
            .context("hydrated master rectangle count overflow")?;
    }

    let mut via_rect_total: usize = 0;
    for via in via_instances {
        let via_geom = &vias[via.via_master_id as usize];
        via_rect_total = via_rect_total
            .checked_add(via_geom.rect_count as usize)
            .context("hydrated via rectangle count overflow")?;
    }

    let reference_bounds = grid_reference_bounds(flat_shapes.as_slice(), flat_owners.as_slice());
    let grid_line_count = count_expanded_grid_lines(grid_metadata, reference_bounds)?;

    let added_rects = wires
        .len()
        .checked_add(instances.len())
        .and_then(|v| v.checked_add(halo_count))
        .and_then(|v| v.checked_add(via_rect_total))
        .and_then(|v| v.checked_add(master_rect_total))
        .context("hydrated rectangle count overflow")?;

    let added_shapes = added_rects
        .checked_add(grid_line_count)
        .context("hydrated shape count overflow")?;
    let total_shapes = flat_shape_count
        .checked_add(added_shapes)
        .context("total shape count overflow")?;
    let total_owners = flat_owner_count
        .checked_add(added_shapes)
        .context("total owner count overflow")?;
    ensure!(
        total_owners < u32::MAX as usize,
        "hydrated owner count {total_owners} exceeds u32 index limit"
    );

    let added_payload_bytes = added_rects
        .checked_mul(size_of::<RectPayload>())
        .and_then(|rect_bytes| {
            grid_line_count
                .checked_mul(size_of::<LinePayload>())
                .and_then(|line_bytes| rect_bytes.checked_add(line_bytes))
        })
        .context("hydrated payload byte size overflow")?;
    let total_payload_bytes = flat_payload_len
        .checked_add(added_payload_bytes)
        .context("total payload byte size overflow")?;

    let estimated_bytes = total_shapes
        .checked_mul(size_of::<ShapeRecord>())
        .and_then(|shape_bytes| {
            total_owners
                .checked_mul(size_of::<OwnerRef>())
                .and_then(|owner_bytes| shape_bytes.checked_add(owner_bytes))
        })
        .and_then(|record_bytes| record_bytes.checked_add(total_payload_bytes))
        .context("hydrated byte size overflow")?;
    ensure!(
        estimated_bytes <= MAX_HYDRATED_BYTES,
        "hydrated geometry size ({estimated_bytes} bytes) exceeds limit ({MAX_HYDRATED_BYTES} bytes)"
    );

    // Resolve collision-free instance owner IDs and reserve pin owner IDs
    // before mutating/moving flat buffers.
    let instance_owners = resolve_instance_owner_ids(
        instances,
        flat_owners.as_slice(),
        flat_name_index.as_slice(),
        name_bytes,
    )?;
    let mut pin_allocator =
        PinOwnerAllocator::new(flat_owners.as_slice(), flat_name_index.as_slice());

    // Move or copy flat prefixes into unified vectors.
    let mut shapes = flat_shapes.into_vec()?;
    let mut owners = flat_owners.into_vec()?;
    let mut payload = flat_payload.into_vec()?;
    let mut name_records = flat_name_index.into_vec()?;

    shapes
        .try_reserve_exact(added_shapes)
        .context("failed to reserve unified shapes")?;
    owners
        .try_reserve_exact(added_shapes)
        .context("failed to reserve unified owners")?;
    payload
        .try_reserve_exact(added_payload_bytes)
        .context("failed to reserve unified payload")?;

    // Preallocate InstanceBBox owners at [O, O + I) in instance table order so
    // ClockTreeCollector's owner_index = flat_owner_count + instance_index matches exactly.
    for (inst_idx, inst) in instances.iter().enumerate() {
        owners.push(OwnerRef {
            owner_type: OwnerType::InstanceBBox as u8,
            owner_id: instance_owners.owner_ids[inst_idx],
            path0: inst.path0,
            path1: 0,
            path2: 0,
            path3: 0,
            name_id: inst.local_name_id,
            ..OwnerRef::default()
        });
    }

    // Phase 2: Wire segments (wire_base_shape_id + wire_idx).
    let wire_base = instanced.wire_base_shape_id();
    for (wire_idx, wire) in wires.iter().enumerate() {
        let id = wire_base
            .checked_add(wire_idx as u64)
            .context("wire shape_id overflow")?;
        let owner_type = if wire.is_special != 0 {
            OwnerType::SpecialWireSegment as u8
        } else {
            OwnerType::NetWireSegment as u8
        };
        let owner_index = push_owner(
            &mut owners,
            OwnerRef {
                owner_type,
                owner_id: wire.owner_id,
                path0: wire.path0,
                path1: wire.path1,
                path2: u32::from(wire.path2),
                path3: 0,
                name_id: 0,
                reserved_padding1: u32::from(wire.mask),
                ..OwnerRef::default()
            },
        )?;
        push_rect_shape(
            &mut shapes,
            &mut payload,
            id,
            wire.layer_id,
            wire.flags,
            owner_index,
            normalize_rect(wire.rect),
        )?;
    }

    // Phase 3: First rectangle of each non-empty via placement (via_base_shape_id + via_idx).
    let via_base = instanced.via_base_shape_id();
    for (via_idx, via) in via_instances.iter().enumerate() {
        let via_geom = &vias[via.via_master_id as usize];
        if via_geom.rect_count == 0 {
            continue;
        }
        let rect0 = &via_rects[via_geom.rect_first as usize];
        let world_rect = transform_via_rect(rect0.local_rect, via.x, via.y, via.orient)?;
        let part = usize::from(rect0.part);
        let mask = u32::from([via.mask_bottom, via.mask_cut, via.mask_top][part]);
        let local_name_id = if via.local_name_id != 0 {
            via.local_name_id
        } else {
            via_geom.local_name_id
        };
        let owner_index = push_owner(
            &mut owners,
            OwnerRef {
                owner_type: OwnerType::Via as u8,
                owner_id: via.owner_id,
                path0: via.path0,
                path1: via.path1,
                path2: via.path2,
                path3: u32::from(rect0.part) << 30,
                name_id: local_name_id,
                reserved_padding1: mask,
                ..OwnerRef::default()
            },
        )?;
        let id = via_base
            .checked_add(via_idx as u64)
            .context("via shape_id overflow")?;
        push_rect_shape(
            &mut shapes,
            &mut payload,
            id,
            rect0.layer_id,
            via.flags,
            owner_index,
            world_rect,
        )?;
    }

    // Phase 4: Instance bboxes and halos (physical ShapeIds).
    for (inst_idx, inst) in instances.iter().enumerate() {
        let bbox_owner_index = u32::try_from(flat_owner_count + inst_idx)
            .context("instance bbox owner_index overflow")?;
        push_rect_shape(
            &mut shapes,
            &mut payload,
            inst.shape_id,
            0,
            0,
            bbox_owner_index,
            normalize_rect(inst.bbox),
        )?;
        if inst.has_halo != 0 {
            let halo_id = inst
                .shape_id
                .checked_add(u64::from(inst.halo_shape_id_off))
                .context("instance halo shape_id overflow")?;
            let halo_owner_index = push_owner(
                &mut owners,
                OwnerRef {
                    owner_type: OwnerType::InstanceHalo as u8,
                    owner_id: instance_owners.owner_ids[inst_idx],
                    path0: inst.path0,
                    path1: 0,
                    path2: 0,
                    path3: 0,
                    name_id: inst.local_name_id,
                    ..OwnerRef::default()
                },
            )?;
            push_rect_shape(
                &mut shapes,
                &mut payload,
                halo_id,
                0,
                0,
                halo_owner_index,
                normalize_rect(inst.halo_bbox),
            )?;
        }
    }

    // Phase 5: Extra via rectangles (rect_idx >= 1), synthetic IDs starting at meta.next_shape_id.
    let mut next_synthetic_id = meta.next_shape_id;
    for via in via_instances {
        let via_geom = &vias[via.via_master_id as usize];
        if via_geom.rect_count <= 1 {
            continue;
        }
        let start = via_geom.rect_first as usize;
        let end = start + via_geom.rect_count as usize;
        let slice = &via_rects[start..end];
        let mut part_counts = [0u32; 3];
        part_counts[usize::from(slice[0].part)] = 1;
        let local_name_id = if via.local_name_id != 0 {
            via.local_name_id
        } else {
            via_geom.local_name_id
        };
        for rect in &slice[1..] {
            let part = usize::from(rect.part);
            let ordinal = part_counts[part];
            ensure!(
                ordinal < (1u32 << 30),
                "via part rectangle ordinal overflow"
            );
            part_counts[part] = ordinal + 1;
            let world_rect = transform_via_rect(rect.local_rect, via.x, via.y, via.orient)?;
            let mask = u32::from([via.mask_bottom, via.mask_cut, via.mask_top][part]);
            let owner_index = push_owner(
                &mut owners,
                OwnerRef {
                    owner_type: OwnerType::Via as u8,
                    owner_id: via.owner_id,
                    path0: via.path0,
                    path1: via.path1,
                    path2: via.path2,
                    path3: (u32::from(rect.part) << 30) | ordinal,
                    name_id: local_name_id,
                    reserved_padding1: mask,
                    ..OwnerRef::default()
                },
            )?;
            let id = next_synthetic_id;
            next_synthetic_id = next_synthetic_id
                .checked_add(1)
                .context("synthetic via shape_id overflow")?;
            push_rect_shape(
                &mut shapes,
                &mut payload,
                id,
                rect.layer_id,
                via.flags,
                owner_index,
                world_rect,
            )?;
        }
    }

    // Phase 6: Master pin & obstruction rectangles + synthesized owner-name aliases.
    let mut inst_pin_owners = HashMap::<u16, (OwnerId, bool)>::new();
    for (inst_idx, inst) in instances.iter().enumerate() {
        let eff_owner_id = instance_owners.owner_ids[inst_idx];

        // Copy out source name record by value from original prefix before pushing.
        let inst_name_src =
            source_name_record(&name_records[..original_name_count], inst.name_id).copied();
        if let Some(src) = inst_name_src {
            name_records.push(owner_alias(&src, OwnerType::InstanceBBox, eff_owner_id));
            if inst.has_halo != 0 {
                name_records.push(owner_alias(&src, OwnerType::InstanceHalo, eff_owner_id));
            }
        }

        let master = &masters[inst.master_id as usize];
        if master.rect_count == 0 {
            continue;
        }
        let start = master.rect_first as usize;
        let end = start + master.rect_count as usize;
        inst_pin_owners.clear();
        let mut emitted_obs_alias = instance_owners
            .obs_name_already_present
            .contains(&eff_owner_id);

        for rect in &master_rects[start..end] {
            let world_rect = transform_instance_rect(
                rect.local_rect,
                inst.x,
                inst.y,
                master.width,
                master.height,
                inst.orient,
            )?;
            let (owner_type, owner_id) = if rect.kind == MASTER_LOCAL_RECT_PIN {
                let entry = match inst_pin_owners.entry(rect.path1) {
                    std::collections::hash_map::Entry::Occupied(occ) => occ.into_mut(),
                    std::collections::hash_map::Entry::Vacant(vac) => {
                        let pin_id = pin_allocator.alloc()?;
                        vac.insert((pin_id, false))
                    }
                };
                if !entry.1 {
                    if let Some(pin_src) =
                        source_name_record(&name_records[..original_name_count], rect.pin_name_id)
                            .copied()
                    {
                        name_records.push(owner_alias(
                            &pin_src,
                            OwnerType::InstancePinPortShape,
                            entry.0,
                        ));
                        entry.1 = true;
                    }
                }
                (OwnerType::InstancePinPortShape as u8, entry.0)
            } else {
                if !emitted_obs_alias {
                    if let Some(src) = inst_name_src {
                        name_records.push(owner_alias(&src, OwnerType::Obs, eff_owner_id));
                    }
                    emitted_obs_alias = true;
                }
                (OwnerType::Obs as u8, eff_owner_id)
            };

            let owner_index = push_owner(
                &mut owners,
                OwnerRef {
                    owner_type,
                    owner_id,
                    path0: inst.path0,
                    path1: u32::from(rect.path1),
                    path2: u32::from(rect.path2),
                    path3: u32::from(rect.path3),
                    name_id: inst.local_name_id,
                    ..OwnerRef::default()
                },
            )?;
            let id = next_synthetic_id;
            next_synthetic_id = next_synthetic_id
                .checked_add(1)
                .context("synthetic master rectangle shape_id overflow")?;
            push_rect_shape(
                &mut shapes,
                &mut payload,
                id,
                rect.layer_id,
                0,
                owner_index,
                world_rect,
            )?;
        }
    }

    // Phase 7: Synthesized TrackGrid and GCellGrid lines.
    append_grid_lines(
        grid_metadata,
        layer_metadata,
        reference_bounds,
        &mut next_synthetic_id,
        &mut shapes,
        &mut owners,
        &mut payload,
    )?;

    ensure!(
        u32::try_from(name_records.len()).is_ok(),
        "hydrated name_records count exceeds u32 NameId range"
    );

    Ok(HydratedTables {
        shapes: Table::from_vec(shapes),
        owners: Table::from_vec(owners),
        payload: Table::from_vec(payload),
        name_index: Table::from_vec(name_records),
    })
}

fn push_owner(owners: &mut Vec<OwnerRef>, owner: OwnerRef) -> Result<u32> {
    let idx = u32::try_from(owners.len()).context("hydrated owner_index overflow")?;
    owners.push(owner);
    Ok(idx)
}

fn push_rect_shape(
    shapes: &mut Vec<ShapeRecord>,
    payload: &mut Vec<u8>,
    id: ShapeId,
    layer_id: LayerId,
    flags: u16,
    owner_index: u32,
    rect: Rect32,
) -> Result<()> {
    let payload_offset = u64::try_from(payload.len()).context("payload offset overflow")?;
    payload.extend_from_slice(bytemuck::bytes_of(&RectPayload { rect }));
    shapes.push(ShapeRecord {
        id,
        version: 1,
        layer_id,
        kind: ShapeKind::Rect as u8,
        state: ShapeState::Alive as u8,
        flags,
        reserved_padding0: 0,
        owner_index,
        payload_offset,
        payload_size: RECT_PAYLOAD_SIZE,
        style_class: 0,
        bbox: rect,
    });
    Ok(())
}
