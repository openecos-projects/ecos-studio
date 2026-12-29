use std::collections::{HashMap, HashSet};

use anyhow::{bail, Context, Result};
use chipgeom_format::{GeometryNameRecord, InstanceRecord, NameId, OwnerId, OwnerRef, OwnerType};

pub(crate) struct InstanceOwnerResolution {
    pub(crate) owner_ids: Vec<OwnerId>,
    /// Instances whose effective owner_id already has an identical flat `Obs` name record.
    pub(crate) obs_name_already_present: HashSet<OwnerId>,
}

pub(crate) struct PinOwnerAllocator {
    reserved: HashSet<OwnerId>,
    cursor: OwnerId,
}

impl PinOwnerAllocator {
    pub(crate) fn new(
        flat_owners: &[OwnerRef],
        original_name_records: &[GeometryNameRecord],
    ) -> Self {
        let mut reserved = HashSet::new();
        for owner in flat_owners {
            if owner.owner_type == OwnerType::InstancePinPortShape as u8 {
                reserved.insert(owner.owner_id);
            }
        }
        for record in original_name_records {
            if record.owner_type == OwnerType::InstancePinPortShape as u8 {
                reserved.insert(record.owner_id);
            }
        }
        Self {
            reserved,
            cursor: 1,
        }
    }

    pub(crate) fn alloc(&mut self) -> Result<OwnerId> {
        loop {
            let candidate = self.cursor;
            self.cursor = self
                .cursor
                .checked_add(1)
                .context("synthesized pin owner_id overflow")?;
            if !self.reserved.contains(&candidate) {
                return Ok(candidate);
            }
        }
    }
}

pub(crate) fn source_name_record(
    original_name_records: &[GeometryNameRecord],
    name_id: NameId,
) -> Option<&GeometryNameRecord> {
    if name_id == 0 {
        return None;
    }
    let record = original_name_records.get((name_id - 1) as usize)?;
    (record.name_size > 0).then_some(record)
}

pub(crate) fn owner_alias(
    source: &GeometryNameRecord,
    kind: OwnerType,
    owner_id: OwnerId,
) -> GeometryNameRecord {
    GeometryNameRecord {
        owner_type: kind as u8,
        owner_id,
        name_offset: source.name_offset,
        name_size: source.name_size,
        ..GeometryNameRecord::default()
    }
}

fn name_slice<'a>(record: &GeometryNameRecord, name_bytes: &'a [u8]) -> Option<&'a [u8]> {
    if record.name_size == 0 {
        return None;
    }
    let begin = usize::try_from(record.name_offset).ok()?;
    let end = begin.checked_add(record.name_size as usize)?;
    name_bytes.get(begin..end)
}

#[derive(Clone, Copy)]
enum FlatObsPath {
    Single(u32),
    Ambiguous,
}

enum FlatObsName<'a> {
    Single(&'a [u8]),
    Ambiguous,
}

/// Resolves compatibility `OwnerId` values for every synthesized instance family
/// (`InstanceBBox`, `InstanceHalo`, `Obs`).
///
/// Normally each instance retains its raw `inst.owner_id` so flat overflow `Obs`
/// rectangles for the same instance remain linked. If two instances collide on
/// `inst.owner_id` or an ID conflicts with an unrelated flat owner/name entry,
/// a deterministic fresh compatibility ID is assigned while preserving raw IDs
/// in `InstanceRecord`.
pub(crate) fn resolve_instance_owner_ids(
    instances: &[InstanceRecord],
    flat_owners: &[OwnerRef],
    original_name_records: &[GeometryNameRecord],
    name_bytes: &[u8],
) -> Result<InstanceOwnerResolution> {
    let mut reserved_ids = HashSet::<OwnerId>::with_capacity(instances.len() + flat_owners.len());
    let mut flat_bbox_halo_ids = HashSet::<OwnerId>::new();
    let mut flat_obs_paths = HashMap::<OwnerId, FlatObsPath>::new();
    let mut flat_obs_names = HashMap::<OwnerId, FlatObsName<'_>>::new();

    for owner in flat_owners {
        match OwnerType::from_raw(owner.owner_type) {
            Some(OwnerType::InstanceBBox | OwnerType::InstanceHalo) => {
                reserved_ids.insert(owner.owner_id);
                flat_bbox_halo_ids.insert(owner.owner_id);
            }
            Some(OwnerType::Obs) => {
                reserved_ids.insert(owner.owner_id);
                flat_obs_paths
                    .entry(owner.owner_id)
                    .and_modify(|existing| {
                        if matches!(*existing, FlatObsPath::Single(p) if p != owner.path0) {
                            *existing = FlatObsPath::Ambiguous;
                        }
                    })
                    .or_insert(FlatObsPath::Single(owner.path0));
            }
            _ => {}
        }
    }

    for record in original_name_records {
        match OwnerType::from_raw(record.owner_type) {
            Some(OwnerType::InstanceBBox | OwnerType::InstanceHalo) => {
                reserved_ids.insert(record.owner_id);
                flat_bbox_halo_ids.insert(record.owner_id);
            }
            Some(OwnerType::Obs) => {
                reserved_ids.insert(record.owner_id);
                if let Some(slice) = name_slice(record, name_bytes) {
                    flat_obs_names
                        .entry(record.owner_id)
                        .and_modify(|existing| {
                            if matches!(*existing, FlatObsName::Single(prev) if prev != slice) {
                                *existing = FlatObsName::Ambiguous;
                            }
                        })
                        .or_insert(FlatObsName::Single(slice));
                }
            }
            _ => {}
        }
    }

    let mut inst_id_counts = HashMap::<OwnerId, usize>::with_capacity(instances.len());
    for inst in instances {
        reserved_ids.insert(inst.owner_id);
        *inst_id_counts.entry(inst.owner_id).or_insert(0) += 1;
    }

    // Reject ambiguous existing flat Obs mappings that share one owner_id across
    // multiple flat instance paths or conflicting flat canonical names.
    for (owner_id, state) in &flat_obs_paths {
        if matches!(state, FlatObsPath::Ambiguous) {
            bail!("ambiguous flat Obs owner_id {owner_id} maps to multiple instance paths");
        }
    }
    for (owner_id, state) in &flat_obs_names {
        if matches!(state, FlatObsName::Ambiguous) {
            bail!("ambiguous flat Obs owner_id {owner_id} maps to conflicting names");
        }
    }

    let mut owner_ids = Vec::new();
    owner_ids
        .try_reserve_exact(instances.len())
        .context("failed to allocate resolved instance owner_id table")?;
    let mut obs_name_already_present = HashSet::new();
    let mut fresh_cursor: OwnerId = 1;

    let alloc_fresh = |cursor: &mut OwnerId, reserved: &mut HashSet<OwnerId>| -> Result<OwnerId> {
        loop {
            let candidate = *cursor;
            *cursor = cursor
                .checked_add(1)
                .context("synthesized instance owner_id overflow")?;
            if reserved.insert(candidate) {
                return Ok(candidate);
            }
        }
    };

    for inst in instances {
        let raw_id = inst.owner_id;
        let inst_name = source_name_record(original_name_records, inst.name_id)
            .and_then(|rec| name_slice(rec, name_bytes));

        let unique_among_instances = inst_id_counts.get(&raw_id).copied().unwrap_or(0) == 1;
        let collides_with_flat_bbox_halo = flat_bbox_halo_ids.contains(&raw_id);
        let obs_path_compatible = match flat_obs_paths.get(&raw_id) {
            None => true,
            Some(FlatObsPath::Single(path0)) => *path0 == inst.path0,
            Some(FlatObsPath::Ambiguous) => false,
        };
        let obs_name_compatible = match flat_obs_names.get(&raw_id) {
            None => true,
            Some(FlatObsName::Single(flat_name)) => {
                inst_name.is_some_and(|name| name == *flat_name)
            }
            Some(FlatObsName::Ambiguous) => false,
        };

        if unique_among_instances
            && !collides_with_flat_bbox_halo
            && obs_path_compatible
            && obs_name_compatible
        {
            if flat_obs_names.contains_key(&raw_id) {
                obs_name_already_present.insert(raw_id);
            }
            owner_ids.push(raw_id);
        } else {
            let fresh_id = alloc_fresh(&mut fresh_cursor, &mut reserved_ids)?;
            owner_ids.push(fresh_id);
        }
    }

    Ok(InstanceOwnerResolution {
        owner_ids,
        obs_name_already_present,
    })
}
