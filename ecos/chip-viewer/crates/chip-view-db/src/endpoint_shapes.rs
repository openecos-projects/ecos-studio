//! Endpoint rectangles and routed overlay queries share a single path-sorted
//! pin index. Ordinals address the mapped geometry and retain shape-table order.
use super::{
    instance_pins::PlacedPins, instancing::master_rects, lookup_name_variants, union_rect,
    ChipViewDb, EndpointPinGeometry, OwnerNameIndex, PrimitiveRef, ResolvedPrimitive,
};
use chipgeom_format::{OwnerRef, OwnerType, Rect32, ShapeId, ShapeRecord, ShapeState};
use std::{collections::HashMap, sync::Arc};

#[derive(Default)]
struct Symbols(HashMap<String, u32>);

impl Symbols {
    fn intern(&mut self, name: &str) -> u32 {
        if let Some(&id) = self.0.get(name) {
            return id;
        }
        let id = self.0.len() as u32;
        self.0.insert(name.to_owned(), id);
        id
    }
}

#[derive(Default)]
struct PinNames {
    exact: Symbols,
    folded: Symbols,
    variants: Vec<Vec<(u32, Option<u32>)>>,
}

impl PinNames {
    fn intern(&mut self, name: &str) -> u32 {
        let id = self.exact.intern(name);
        if id as usize == self.variants.len() {
            let variants = lookup_name_variants(name)
                .map(|variant| {
                    let lower = variant.to_ascii_lowercase();
                    let base = lower
                        .split_once('[')
                        .map(|(base, _)| self.folded.intern(base));
                    (self.folded.intern(&lower), base)
                })
                .collect();
            self.variants.push(variants);
        }
        id
    }
}

struct Pin {
    path: u32,
    symbol: u32,
    ordinal: usize,
}

#[derive(Default)]
pub(super) struct EndpointShapes {
    instances: Vec<(Arc<str>, u32)>,
    pins: Vec<Pin>,
    names: PinNames,
    ports: HashMap<String, Vec<usize>>,
    timing_ports: HashMap<String, Rect32>,
}

// The cursor always points to the first alias for the current owner.
fn canonical_name(names: &OwnerNameIndex, owner: &OwnerRef, cursor: &mut usize) -> Option<u32> {
    let entries = names.name_by_type.get(owner.owner_type as usize)?;
    let target = owner.owner_id;
    if entries.get(*cursor).is_some_and(|e| e.0 < target) {
        *cursor += 1;
    }
    if entries.get(*cursor).is_none_or(|e| e.0 != target) {
        *cursor = entries.partition_point(|e| e.0 < target);
    }
    let &(id, name) = entries.get(*cursor)?;
    (id == target).then_some(name)
}

fn pin_variants<'a>(qualified: &'a str, pin: &'a str) -> Vec<&'a str> {
    lookup_name_variants(qualified)
        .chain(lookup_name_variants(pin))
        .collect()
}

impl ChipViewDb {
    /// Return individual world-space pin rectangles, including template and flat ports.
    pub fn query_endpoint_pin_primitives(
        &self,
        instance_name: &str,
        pin_name: &str,
    ) -> Vec<ResolvedPrimitive> {
        let ids = self.query_endpoint_pin_name(instance_name, pin_name);
        let mut result = Vec::with_capacity(ids.len());
        for id in ids {
            let Some(p) = self.resolve_shape_id(id) else {
                continue;
            };
            let PrimitiveRef::InstanceBBox(inst_idx) = p.primitive else {
                result.push(p);
                continue;
            };
            // A template pin shares its placement ID, not its layer or extent.
            let inst = &self.snapshot.instances()[inst_idx as usize];
            let master = &self.snapshot.master_geometries()[inst.master_id as usize];
            let qualified = format!("{instance_name}/{pin_name}");
            let variants = pin_variants(&qualified, pin_name);
            for (i, local) in master_rects(&self.snapshot, master).iter().enumerate() {
                if local.kind == 0
                    && self
                        .snapshot
                        .name_by_id(local.pin_name_id)
                        .is_some_and(|name| variants.contains(&name.trim()))
                {
                    result.extend(self.resolve_primitive(PrimitiveRef::InstanceDetail {
                        inst_idx,
                        local_rect_idx: i as u32,
                    }));
                }
            }
        }
        result
    }
}

impl EndpointShapes {
    pub(super) fn new(shapes: &[ShapeRecord], owners: &[OwnerRef], names: &OwnerNameIndex) -> Self {
        let mut index = Self::default();
        // Advance linearly over the usual owner-ordered export. Restart the
        // search on backwards jumps, keeping the first alias canonical.
        let mut cursors = [0usize; 256];
        let mut symbols = vec![None; names.names.len()];
        for (ordinal, shape) in shapes.iter().enumerate() {
            if shape.state != ShapeState::Alive as u8 {
                continue;
            }
            let Some(owner) = owners.get(shape.owner_index as usize) else {
                continue;
            };
            let Some(
                kind @ (OwnerType::InstanceBBox
                | OwnerType::InstanceHalo
                | OwnerType::InstancePinPortShape
                | OwnerType::IoPinPortShape
                | OwnerType::PinPortShape),
            ) = OwnerType::from_raw(owner.owner_type)
            else {
                continue;
            };
            let Some(name_id) =
                canonical_name(names, owner, &mut cursors[owner.owner_type as usize])
            else {
                continue;
            };
            let raw = &names.names[name_id as usize];
            let name = raw.trim();
            match kind {
                OwnerType::InstanceBBox | OwnerType::InstanceHalo => {
                    index.instances.push((Arc::clone(raw), owner.path0));
                }
                OwnerType::InstancePinPortShape => {
                    let symbol =
                        *symbols[name_id as usize].get_or_insert_with(|| index.names.intern(name));
                    index.pins.push(Pin {
                        path: owner.path0,
                        symbol,
                        ordinal,
                    });
                }
                OwnerType::PinPortShape if owner.path0 != 0 => {}
                OwnerType::IoPinPortShape | OwnerType::PinPortShape => {
                    if owner.path0 == 0 {
                        index
                            .timing_ports
                            .entry(name.to_owned())
                            .and_modify(|r| r.include(shape.bbox))
                            .or_insert(shape.bbox);
                    }
                    index
                        .ports
                        .entry(name.to_owned())
                        .or_default()
                        .push(ordinal);
                }
                _ => unreachable!(),
            }
        }
        index
            .instances
            .sort_unstable_by(|a, b| a.0.trim().cmp(b.0.trim()));
        index.pins.sort_unstable_by_key(|p| (p.path, p.ordinal));
        index.pins.shrink_to_fit();
        index
    }

    pub(super) fn top_port_bbox(&self, name: &str) -> Option<Rect32> {
        self.timing_ports.get(name).copied()
    }

    fn pins_for(&self, path: u32) -> impl Iterator<Item = &Pin> {
        let first = self.pins.partition_point(|p| p.path < path);
        self.pins[first..]
            .iter()
            .take_while(move |p| p.path == path)
    }

    pub(super) fn pin_bbox(&self, shapes: &[ShapeRecord], path: u32, pin: &str) -> Option<Rect32> {
        let mut result = None;
        for name in lookup_name_variants(pin) {
            let lower = name.to_ascii_lowercase();
            let symbols = &self.names.folded.0;
            let exact = symbols.get(&lower).copied();
            let base = lower
                .split_once('[')
                .and_then(|(base, _)| symbols.get(base))
                .copied();
            // Include in record order per key, preserving Rect32's empty
            // rectangle handling before taking the union across keys.
            let mut bounds = [None::<Rect32>; 3];
            for p in self.pins_for(path) {
                for &(id, indexed) in &self.names.variants[p.symbol as usize] {
                    let matches = [
                        Some(id) == exact,
                        indexed.is_some() && indexed == exact,
                        Some(id) == base,
                    ];
                    for (slot, matched) in bounds.iter_mut().zip(matches) {
                        if matched {
                            slot.get_or_insert_default().include(shapes[p.ordinal].bbox);
                        }
                    }
                }
            }
            for r in bounds.into_iter().flatten() {
                result = Some(result.map_or(r, |old| super::union_rect(old, r)));
            }
        }
        result
    }

    pub(super) fn resolve_placed(
        &self,
        records: &[ShapeRecord],
        placed: PlacedPins<'_>,
        instance: &str,
        pin: &str,
    ) -> EndpointPinGeometry {
        let mut result = EndpointPinGeometry::default();
        let instance = instance.trim();
        if instance.is_empty() {
            if !pin.trim().is_empty() {
                result.pin_bbox = self.top_port_bbox(pin.trim());
            }
            return result;
        }
        for inst in placed.named(instance) {
            let bbox = if inst.has_halo != 0 {
                union_rect(inst.bbox, inst.halo_bbox)
            } else {
                inst.bbox
            };
            result.instance_bbox = Some(result.instance_bbox.map_or(bbox, |r| union_rect(r, bbox)));
            result.pin_bbox = [
                result.pin_bbox,
                placed.timing_bbox(inst, pin),
                self.pin_bbox(records, inst.path0, pin),
            ]
            .into_iter()
            .flatten()
            .reduce(union_rect);
        }
        result
    }

    #[cfg(test)]
    pub(super) fn query(&self, records: &[ShapeRecord], instance: &str, pin: &str) -> Vec<ShapeId> {
        self.query_with_placements(records, None, instance, pin)
    }

    pub(super) fn query_with_placements(
        &self,
        records: &[ShapeRecord],
        placed: Option<PlacedPins<'_>>,
        instance: &str,
        pin: &str,
    ) -> Vec<ShapeId> {
        let mut shapes = Vec::new();
        let mut placements = Vec::new();
        if instance.is_empty() {
            for name in lookup_name_variants(pin) {
                if let Some(found) = self.ports.get(name) {
                    shapes.extend_from_slice(found);
                }
            }
        } else {
            let qualified = format!("{instance}/{pin}");
            let variants = pin_variants(&qualified, pin);
            let symbols: Vec<_> = variants
                .iter()
                .filter_map(|&name| self.names.exact.0.get(name).copied())
                .collect();
            let mut collect_path = |path| {
                shapes.extend(
                    self.pins_for(path)
                        .filter(|p| symbols.contains(&p.symbol))
                        .map(|p| p.ordinal),
                );
            };
            for instance in lookup_name_variants(instance) {
                let first = self
                    .instances
                    .partition_point(|(name, _)| name.trim() < instance);
                for (_, path) in self.instances[first..]
                    .iter()
                    .take_while(|(name, _)| name.trim() == instance)
                {
                    collect_path(*path);
                }
                if let Some(placed) = placed {
                    for inst in placed.named(instance) {
                        collect_path(inst.path0);
                        if variants
                            .iter()
                            .any(|name| placed.exact_bbox(inst, name).is_some())
                        {
                            placements.push(inst.shape_id);
                        }
                    }
                }
            }
        }
        shapes.sort_unstable();
        shapes.dedup();
        placements.sort_unstable();
        placements.dedup();
        shapes
            .into_iter()
            .map(|i| records[i].id)
            .chain(placements)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_pin_port_requires_the_top_level_path() {
        let owners = [
            (OwnerType::PinPortShape, 0),
            (OwnerType::PinPortShape, 9),
            (OwnerType::IoPinPortShape, 0),
        ]
        .into_iter()
        .enumerate()
        .map(|(i, (kind, path0))| OwnerRef {
            owner_type: kind as u8,
            owner_id: (i + 1) as u64,
            path0,
            ..Default::default()
        })
        .collect::<Vec<_>>();
        let names = OwnerNameIndex::from_names(
            owners
                .iter()
                .map(|owner| (owner.owner_type, owner.owner_id, "OUT")),
        );
        let shapes = owners
            .iter()
            .enumerate()
            .map(|(i, owner)| ShapeRecord {
                id: owner.owner_id,
                owner_index: i as u32,
                state: ShapeState::Alive as u8,
                ..Default::default()
            })
            .collect::<Vec<_>>();
        assert_eq!(
            EndpointShapes::new(&shapes, &owners, &names).query(&shapes, "", "OUT"),
            [1, 3]
        );
    }

    #[test]
    fn exact_lookup_preserves_ordinals_and_folded_bus_queries_do_not_merge_siblings() {
        let data = [
            (OwnerType::InstanceBBox, 20, " u "),
            (OwnerType::InstanceHalo, 21, "u"),
            (OwnerType::InstancePinPortShape, 90, "u/D[0]"),
            (OwnerType::InstancePinPortShape, 11, "D[1]"),
            (OwnerType::InstancePinPortShape, 10, "d"),
            (OwnerType::InstancePinPortShape, 35, "D[0]"),
        ];
        let names = OwnerNameIndex::from_names(data.map(|(kind, id, name)| (kind as u8, id, name)));
        let owners = data.map(|(kind, id, _)| OwnerRef {
            owner_type: kind as u8,
            owner_id: id,
            path0: u32::MAX,
            ..Default::default()
        });
        let bbox = |lx, hx| Rect32 {
            lx,
            hx,
            ly: 2,
            hy: 4,
        };
        let shapes = [
            (0, 1, 0),
            (1, 2, 1),
            (2, 99, 10),
            (3, 44, 90),
            (4, 77, 30),
            (5, 3, 20),
            (2, 99, 12),
        ]
        .map(|(owner_index, id, x)| ShapeRecord {
            owner_index,
            id,
            bbox: bbox(x, x + 1),
            state: ShapeState::Alive as u8,
            ..Default::default()
        });
        let index = EndpointShapes::new(&shapes, &owners, &names);
        assert_eq!(index.query(&shapes, "u", "D[0]"), [99, 3, 99]);
        assert!(index.query(&shapes, "u", "d[0]").is_empty());
        assert_eq!(
            index.pin_bbox(&shapes, u32::MAX, "top/d[0]"),
            Some(bbox(10, 31))
        );
        assert_eq!(
            index.pin_bbox(&shapes, u32::MAX, "D[8]"),
            Some(bbox(30, 31))
        );
        assert_eq!(index.pin_bbox(&shapes, u32::MAX, "D"), Some(bbox(10, 91)));
        assert_eq!(index.pin_bbox(&shapes, u32::MAX, "unknown"), None);
    }
}
