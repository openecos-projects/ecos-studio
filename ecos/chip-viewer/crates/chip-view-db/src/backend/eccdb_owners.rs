use chip_model::{GeometryNameRecord, OwnerRef, OwnerType};
use eccdb_format::RenderOwnerPod;
use eccdb_reader::{EccdbFile, PodTableView};

use super::eccdb_catalog;

#[derive(Default)]
pub(super) struct Owners {
    pub(super) records: Vec<OwnerRef>,
    pub(super) names: Vec<GeometryNameRecord>,
    pub(super) strings: Vec<u8>,
}

pub(super) fn project_owners(file: &EccdbFile, table: PodTableView<'_, RenderOwnerPod>) -> Owners {
    let netlist = file.netlist().ok();
    let instances = file.instances().ok();
    let floorplan = file.floorplan().ok();
    let routing = file.routing().ok();
    let symbols = file.symbols().expect("validated symbols");
    let mut projected = Owners {
        records: Vec::with_capacity(table.len() * 3),
        ..Default::default()
    };
    for variant in 0..3 {
        for row in table.iter() {
            let index = row.object_index as usize;
            let net = match row.r#type {
                1 => routing
                    .and_then(|routing| routing.wires.get(index))
                    .and_then(|wire| {
                        netlist.and_then(|view| view.nets.get(wire.net_index as usize))
                    }),
                2 => netlist.and_then(|view| view.nets.get(index)),
                _ => None,
            };
            let term = netlist.and_then(|view| {
                view.block_pins
                    .get(index)
                    .and_then(|pin| view.block_terms.get(pin.term_index as usize))
            });
            let owner_type = match (variant, row.r#type) {
                (1, _) | (_, 4 | 6) => OwnerType::Via,
                (2, 7) => OwnerType::InstanceHalo,
                (_, 1 | 2) if net.is_some_and(|net| net.special != 0) => {
                    OwnerType::SpecialWireSegment
                }
                (_, 1 | 2) => OwnerType::NetWireSegment,
                (_, 3) => OwnerType::Obs,
                (_, 5) => OwnerType::IoPinPortShape,
                (_, 7) => OwnerType::InstanceBBox,
                (_, 8 | 13) => OwnerType::Region,
                (_, 9) => OwnerType::Blockage,
                (_, 10) => OwnerType::Fill,
                (_, 11) => OwnerType::Die,
                (_, 12) => OwnerType::Core,
                (_, 14) => OwnerType::TrackGrid,
                (_, 15) => OwnerType::Row,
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
            let mut owner = OwnerRef {
                owner_type: owner_type as u8,
                owner_id: row.entity_id,
                path0: row.object_index,
                ..Default::default()
            };
            if let Some(sym) = sym {
                let name = eccdb_catalog::name(symbols, sym);
                if let Some(id) = u32::try_from(projected.names.len() + 1)
                    .ok()
                    .filter(|_| !name.is_empty())
                {
                    owner.name_id = id;
                    projected.names.push(GeometryNameRecord {
                        owner_type: owner.owner_type,
                        owner_id: owner.owner_id,
                        name_offset: projected.strings.len() as u64,
                        name_size: name.len() as u32,
                        ..Default::default()
                    });
                    projected.strings.extend_from_slice(name.as_bytes());
                }
            }
            projected.records.push(owner);
        }
    }
    projected
}
