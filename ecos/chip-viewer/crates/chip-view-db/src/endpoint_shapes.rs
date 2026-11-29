//! Exact endpoint port rectangles, indexed once per snapshot for routed overlays.
use super::{lookup_name_variants, OwnerNameIndex};
use chipgeom_format::{OwnerRef, OwnerType, ShapeId, ShapeRecord, ShapeState};
use std::collections::HashMap;

// The ordinal retains original shape-table order across names and instance paths.
// When a route touches multiple pin rectangles, the first match wins.
type NamedShapes = HashMap<String, Vec<(usize, ShapeId)>>;

#[derive(Default)]
pub(super) struct EndpointShapes {
    instances: HashMap<String, Vec<u32>>,
    pins: HashMap<u32, NamedShapes>,
    ports: NamedShapes,
}

impl EndpointShapes {
    pub(super) fn new(shapes: &[ShapeRecord], owners: &[OwnerRef], names: &OwnerNameIndex) -> Self {
        let mut index = Self::default();
        for (ordinal, shape) in shapes.iter().enumerate() {
            if shape.state != ShapeState::Alive as u8 {
                continue;
            }
            let Some(owner) = owners.get(shape.owner_index as usize) else {
                continue;
            };
            let kind = OwnerType::from_raw(owner.owner_type);
            if !matches!(
                kind,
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
            let Some(name) = names.name_for_owner(owner.owner_type, owner.owner_id) else {
                continue;
            };
            let name = name.trim();
            match kind {
                Some(OwnerType::InstanceBBox | OwnerType::InstanceHalo) => {
                    index
                        .instances
                        .entry(name.to_owned())
                        .or_default()
                        .push(owner.path0);
                }
                Some(OwnerType::InstancePinPortShape) => {
                    index
                        .pins
                        .entry(owner.path0)
                        .or_default()
                        .entry(name.to_owned())
                        .or_default()
                        .push((ordinal, shape.id));
                }
                Some(OwnerType::IoPinPortShape | OwnerType::PinPortShape) => {
                    index
                        .ports
                        .entry(name.to_owned())
                        .or_default()
                        .push((ordinal, shape.id));
                }
                _ => unreachable!(),
            }
        }
        index
    }

    pub(super) fn query(&self, instance: &str, pin: &str) -> Vec<ShapeId> {
        let mut shapes = Vec::new();
        let mut collect = |table: &NamedShapes, name: &str| {
            if let Some(found) = table.get(name) {
                shapes.extend_from_slice(found);
            }
        };
        if instance.is_empty() {
            for name in lookup_name_variants(pin) {
                collect(&self.ports, name);
            }
        } else {
            let qualified = format!("{instance}/{pin}");
            let names = lookup_name_variants(&qualified);
            let local_names = lookup_name_variants(pin);
            for path in lookup_name_variants(instance)
                .into_iter()
                .filter_map(|name| self.instances.get(name))
                .flatten()
            {
                if let Some(table) = self.pins.get(path) {
                    for name in names.iter().chain(&local_names) {
                        collect(table, name);
                    }
                }
            }
        }
        shapes.sort_unstable();
        shapes.dedup();
        shapes.into_iter().map(|(_, id)| id).collect()
    }
}
