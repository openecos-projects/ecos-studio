use std::collections::HashMap;

use chip_model::{GeometryNameRecord, OwnerRef, OwnerType};
use eccdb_format::{RenderDrawingCategory, RenderOwnerPod, RenderShapePod};
use eccdb_reader::{EccdbFile, PodTableView};

#[derive(Default)]
pub(super) struct Owners {
    pub(super) records: Vec<OwnerRef>,
    pub(super) names: Vec<GeometryNameRecord>,
    pub(super) strings: Vec<u8>,
    variants: HashMap<(u32, OwnerVariant), u32>,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum OwnerVariant {
    Base = 1,
    Via = 2,
    Halo = 4,
}

impl OwnerVariant {
    pub(super) fn for_shape(shape: &RenderShapePod) -> Self {
        if shape.kind() == 4 && !matches!(shape.owner_type(), 4 | 6) {
            Self::Via
        } else if shape.owner_type() == 7
            && shape.category_index() == RenderDrawingCategory::Halo as u8
        {
            Self::Halo
        } else {
            Self::Base
        }
    }
}

impl Owners {
    pub(super) fn index(&self, index: u32, variant: OwnerVariant) -> u32 {
        self.variants
            .get(&(index, variant))
            .copied()
            .unwrap_or(index)
    }
}

pub(super) fn project_owners(
    file: &EccdbFile,
    table: PodTableView<'_, RenderOwnerPod>,
    shapes: PodTableView<'_, RenderShapePod>,
) -> Owners {
    use OwnerVariant::{Base, Halo, Via};

    let netlist = file.netlist().ok();
    let instances = file.instances().ok();
    let floorplan = file.floorplan().ok();
    let routing = file.routing().ok();
    let symbols = file.symbols().expect("validated symbols");
    let mut projected = Owners {
        records: vec![OwnerRef::default(); table.len()],
        ..Default::default()
    };
    let mut usage = vec![0u8; table.len()];
    for shape in shapes.iter() {
        if let Some(variants) = usage.get_mut(shape.owner_index as usize) {
            *variants |= OwnerVariant::for_shape(shape) as u8;
        }
    }

    for (owner_index, (row, used)) in table.iter().zip(usage).enumerate() {
        let index = row.object_index as usize;
        let net = match row.r#type {
            1 => routing
                .and_then(|routing| routing.wires.get(index))
                .and_then(|wire| netlist.and_then(|view| view.nets.get(wire.net_index as usize))),
            2 => netlist.and_then(|view| view.nets.get(index)),
            _ => None,
        };
        let term = netlist.and_then(|view| {
            view.block_pins
                .get(index)
                .and_then(|pin| view.block_terms.get(pin.term_index as usize))
        });
        let base_type = match row.r#type {
            4 | 6 => OwnerType::Via,
            1 | 2 if net.is_some_and(|net| net.special != 0) => OwnerType::SpecialWireSegment,
            1 | 2 => OwnerType::NetWireSegment,
            3 => OwnerType::Obs,
            5 => OwnerType::IoPinPortShape,
            7 => OwnerType::InstanceBBox,
            8 | 13 => OwnerType::Region,
            9 => OwnerType::Blockage,
            10 => OwnerType::Fill,
            11 => OwnerType::Die,
            12 => OwnerType::Core,
            14 => OwnerType::TrackGrid,
            15 => OwnerType::Row,
            _ => OwnerType::None,
        };
        let sym = match row.r#type {
            1 | 2 => net.map(|net| net.name_sym),
            5 => term.map(|term| term.name_sym),
            7 => instances
                .and_then(|view| view.records.get(index))
                .map(|inst| inst.name_sym),
            8..=15 => floorplan
                .and_then(|view| view.objects.get(index))
                .map(|object| object.name_sym),
            _ => None,
        };
        let name_offset = projected.strings.len();
        if let Some(bytes) = sym.and_then(|sym| symbols.get_bytes(sym).ok().flatten()) {
            if std::str::from_utf8(bytes).is_ok() {
                projected.strings.extend_from_slice(bytes);
            } else {
                projected
                    .strings
                    .extend_from_slice(String::from_utf8_lossy(bytes).as_bytes());
            }
        }
        let name_size = projected.strings.len() - name_offset;

        let mut variants = [
            (Base, base_type),
            (Via, OwnerType::Via),
            (Halo, OwnerType::InstanceHalo),
        ]
        .into_iter()
        .filter(|(variant, _)| used & (*variant as u8) != 0 || (used == 0 && *variant == Base));
        let (first, first_type) = variants
            .next()
            .expect("each render owner has a projected type");
        for (variant, owner_type) in std::iter::once((first, first_type)).chain(variants) {
            let mut owner = OwnerRef {
                owner_type: owner_type as u8,
                owner_id: row.entity_id,
                path0: row.object_index,
                ..Default::default()
            };
            if name_size != 0 {
                owner.name_id = u32::try_from(projected.names.len() + 1).unwrap_or(0);
                projected.names.push(GeometryNameRecord {
                    owner_type: owner.owner_type,
                    owner_id: owner.owner_id,
                    name_offset: name_offset as u64,
                    name_size: name_size as u32,
                    ..Default::default()
                });
            }
            if variant == first {
                projected.records[owner_index] = owner;
            } else if let Ok(index) = u32::try_from(projected.records.len()) {
                projected
                    .variants
                    .insert((owner_index as u32, variant), index);
                projected.records.push(owner);
            }
        }
    }
    projected
}
