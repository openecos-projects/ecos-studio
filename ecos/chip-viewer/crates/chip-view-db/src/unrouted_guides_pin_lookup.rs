use std::collections::{BTreeMap, BTreeSet};

use chipgeom_format::{OwnerRef, OwnerType, Rect32, ShapeRecord, ShapeState};

use crate::{union_rect, OwnerNameIndex};

#[derive(Clone, Debug, Default)]
pub(super) struct EndpointPinLookup {
    instance_paths_by_name: BTreeMap<String, BTreeSet<u32>>,
    instance_names_by_alias: BTreeMap<String, BTreeSet<String>>,
    instance_names_by_path: BTreeMap<u32, Option<String>>,
    instance_pin_bboxes_by_path: BTreeMap<u32, BTreeMap<String, Rect32>>,
    qualified_pin_bboxes: BTreeMap<String, Rect32>,
    io_pin_bboxes_by_name: BTreeMap<String, Rect32>,
    io_pin_names_by_alias: BTreeMap<String, BTreeSet<String>>,
}

impl EndpointPinLookup {
    pub(super) fn from_parts(
        shapes: &[ShapeRecord],
        owners: &[OwnerRef],
        name_index: &OwnerNameIndex,
    ) -> Self {
        let mut lookup = Self::default();
        for shape in shapes {
            if shape.state != ShapeState::Alive as u8 {
                continue;
            }
            let Some(owner) = owners.get(shape.owner_index as usize) else {
                continue;
            };
            let owner_type = OwnerType::from_raw(owner.owner_type);
            if !matches!(
                owner_type,
                Some(
                    OwnerType::InstanceBBox
                        | OwnerType::InstanceHalo
                        | OwnerType::InstancePinPortShape
                        | OwnerType::IoPinPortShape
                        | OwnerType::PinPortShape
                )
            ) {
                continue;
            }
            let Some(owner_name) = name_index
                .name_for_owner(owner.owner_type, owner.owner_id)
                .map(str::trim)
                .filter(|name| !name.is_empty())
            else {
                continue;
            };

            match owner_type {
                Some(OwnerType::InstanceBBox | OwnerType::InstanceHalo) => {
                    lookup.record_instance(owner_name, owner.path0);
                }
                Some(OwnerType::InstancePinPortShape) => {
                    if let Some((instance, _)) = owner_name.rsplit_once('/') {
                        lookup.record_instance(instance, owner.path0);
                        merge_named_rect(&mut lookup.qualified_pin_bboxes, owner_name, shape.bbox);
                    } else {
                        merge_named_rect(
                            lookup
                                .instance_pin_bboxes_by_path
                                .entry(owner.path0)
                                .or_default(),
                            owner_name,
                            shape.bbox,
                        );
                    }
                }
                Some(OwnerType::IoPinPortShape | OwnerType::PinPortShape) => {
                    if owner_type == Some(OwnerType::IoPinPortShape) || owner.path0 == 0 {
                        merge_named_rect(&mut lookup.io_pin_bboxes_by_name, owner_name, shape.bbox);
                        if let Some((_, alias)) = owner_name.rsplit_once('/') {
                            lookup
                                .io_pin_names_by_alias
                                .entry(alias.trim().to_owned())
                                .or_default()
                                .insert(owner_name.to_owned());
                        }
                    }
                }
                _ => {}
            }
        }
        lookup
    }

    fn record_instance(&mut self, instance: &str, path: u32) {
        let paths = self
            .instance_paths_by_name
            .entry(instance.to_owned())
            .or_default();
        if paths.is_empty() {
            self.instance_names_by_alias
                .entry(local_name(instance).to_owned())
                .or_default()
                .insert(instance.to_owned());
        }
        if paths.insert(path) {
            self.instance_names_by_path
                .entry(path)
                .and_modify(|name| {
                    if name.as_deref() != Some(instance) {
                        *name = None;
                    }
                })
                .or_insert_with(|| Some(instance.to_owned()));
        }
    }

    pub(super) fn instance_pin_bbox(&self, instance: &str, pin: &str) -> Option<Rect32> {
        let instance = instance.trim();
        if self.instance_paths_by_name.contains_key(instance) {
            return self.exact_instance_pin_bbox(instance, pin);
        }
        if instance.contains('/') {
            return None;
        }
        let names = self.instance_names_by_alias.get(instance)?;
        if names.len() != 1 {
            return None;
        }
        self.exact_instance_pin_bbox(names.first()?, pin)
    }

    pub(super) fn exact_instance_pin_bbox(&self, instance: &str, pin: &str) -> Option<Rect32> {
        let instance = instance.trim();
        let pin = local_name(pin.trim());
        let qualified = format!("{instance}/{pin}");
        let local_bboxes = self
            .instance_paths_by_name
            .get(instance)
            .into_iter()
            .flatten()
            .filter(|path| {
                self.instance_names_by_path
                    .get(path)
                    .and_then(Option::as_deref)
                    == Some(instance)
            })
            .filter_map(|path| self.instance_pin_bboxes_by_path.get(path)?.get(pin));
        self.qualified_pin_bboxes
            .get(&qualified)
            .into_iter()
            .chain(local_bboxes)
            .copied()
            .reduce(union_rect)
    }

    pub(super) fn io_pin_bbox(&self, pin: &str) -> Option<Rect32> {
        let pin = pin.trim();
        if let Some(&bbox) = self.io_pin_bboxes_by_name.get(pin) {
            return Some(bbox);
        }
        if pin.is_empty() || pin.contains('/') {
            return None;
        }
        let names = self.io_pin_names_by_alias.get(pin)?;
        if names.len() != 1 {
            return None;
        }
        self.io_pin_bboxes_by_name.get(names.first()?).copied()
    }
}

fn local_name(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name).trim()
}

fn merge_named_rect(map: &mut BTreeMap<String, Rect32>, name: &str, bbox: Rect32) {
    map.entry(name.to_string())
        .and_modify(|current| *current = union_rect(*current, bbox))
        .or_insert(bbox);
}
