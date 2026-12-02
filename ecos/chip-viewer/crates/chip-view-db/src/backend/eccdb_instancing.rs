use std::collections::HashMap;

use chip_model::{EndpointPinGeometry, OwnerType, Rect32};
use eccdb_format::{PointPod, RectPod};
use eccdb_reader::{EccdbFile, Orientation, PlacedGeometry};
use rstar::{RTree, RTreeObject, AABB};

use super::eccdb::rect;

type Envelope = AABB<[i64; 2]>;

struct InstanceBounds {
    index: usize,
    envelope: Envelope,
}

impl RTreeObject for InstanceBounds {
    type Envelope = Envelope;

    fn envelope(&self) -> Envelope {
        self.envelope
    }
}

#[derive(Default)]
pub(super) struct InstanceIndex(RTree<InstanceBounds>);

impl InstanceIndex {
    pub(super) fn build(file: &EccdbFile) -> Self {
        let (Ok(instances), Ok(library)) = (file.instances(), file.lib_masters()) else {
            return Self::default();
        };
        let entries = instances
            .records
            .iter()
            .enumerate()
            .filter_map(|(index, instance)| {
                if instance.status == 0 {
                    return None;
                }
                let bounds = instance_bounds(library, instance)?;
                Some(InstanceBounds {
                    index,
                    envelope: crate::rect_envelope(bounds),
                })
            });
        Self(RTree::bulk_load(entries.collect()))
    }

    pub(super) fn visit(
        &self,
        file: &EccdbFile,
        bbox: Rect32,
        visit: &mut dyn FnMut(u16, Rect32, OwnerType),
    ) {
        let (Ok(instances), Ok(library)) = (file.instances(), file.lib_masters()) else {
            return;
        };
        for entry in self
            .0
            .locate_in_envelope_intersecting(crate::rect_envelope(bbox))
        {
            let Some(instance) = instances.records.get(entry.index) else {
                continue;
            };
            let Ok(geometry) = library.expand_instance(instance) else {
                continue;
            };
            let pins = geometry
                .pins
                .into_iter()
                .flat_map(|pin| pin.geometry)
                .map(|shape| (shape, OwnerType::InstancePinPortShape));
            let obs = geometry
                .obstructions
                .into_iter()
                .map(|shape| (shape, OwnerType::Obs));
            for (shape, owner) in pins.chain(obs) {
                let Some((id, bounds)) = placed_bounds(&shape) else {
                    continue;
                };
                if let Ok(layer) = u16::try_from(id) {
                    if bbox.intersects(bounds) {
                        visit(layer, bounds, owner);
                    }
                }
            }
        }
    }
}

fn instance_bounds(
    library: eccdb_reader::LibMastersView<'_>,
    instance: &eccdb_format::InstancePod,
) -> Option<Rect32> {
    if !matches!(instance.status, 1..=3) {
        return None;
    }
    let master = library.masters.get(instance.master_idx as usize)?;
    let width = master.bbox.xh.checked_sub(master.bbox.xl)?;
    let height = master.bbox.yh.checked_sub(master.bbox.yl)?;
    let bounds = library
        .transform_master_rect(
            instance,
            RectPod {
                xl: 0,
                yl: 0,
                xh: width,
                yh: height,
            },
        )
        .ok()?;
    Some(rect(bounds))
}

#[derive(Default)]
pub(super) struct EndpointIndex {
    instances: HashMap<String, usize>,
    block_pins: HashMap<String, Rect32>,
}

impl EndpointIndex {
    pub(super) fn build(file: &EccdbFile) -> Self {
        let Ok(symbols) = file.symbols() else {
            return Self::default();
        };
        let mut index = Self::default();
        if let Ok(instances) = file.instances() {
            index
                .instances
                .extend(
                    instances
                        .records
                        .iter()
                        .enumerate()
                        .filter_map(|(index, instance)| {
                            Some((symbols.get(instance.name_sym).ok()??.to_owned(), index))
                        }),
                );
        }
        if let Ok(netlist) = file.netlist() {
            for pin in netlist.block_pins.iter() {
                let Some(term) = netlist.block_terms.get(pin.term_index as usize) else {
                    continue;
                };
                let Ok(Some(name)) = symbols.get(term.name_sym) else {
                    continue;
                };
                let bbox = rect(pin.bbox);
                index
                    .block_pins
                    .entry(name.to_owned())
                    .and_modify(|bounds| *bounds = crate::union_rect(*bounds, bbox))
                    .or_insert(bbox);
            }
        }
        index
    }

    pub(super) fn pin_rects(
        &self,
        file: &EccdbFile,
        instance_name: &str,
        pin_name: &str,
    ) -> Option<Vec<(u16, Rect32)>> {
        let index = *self.instances.get(instance_name)?;
        let instances = file.instances().ok()?;
        let instance = instances.records.get(index)?;
        let library = file.lib_masters().ok()?;
        instance_bounds(library, instance)?;
        let symbols = file.symbols().ok()?;
        Some(
            instance_pin_geometry(library, instance, symbols, pin_name)
                .into_iter()
                .flatten()
                .filter_map(|shape| {
                    let (layer, bbox) = placed_bounds(&shape)?;
                    Some((layer.try_into().ok()?, bbox))
                })
                .collect(),
        )
    }

    pub(super) fn resolve(
        &self,
        file: &EccdbFile,
        requests: &[(&str, &str)],
    ) -> Vec<EndpointPinGeometry> {
        let library = file.lib_masters().ok();
        let instances = file.instances().ok();
        let symbols = file.symbols().ok();
        requests
            .iter()
            .map(|&(instance_name, pin_name)| {
                if instance_name.is_empty() {
                    return EndpointPinGeometry {
                        pin_bbox: self.block_pins.get(pin_name).copied(),
                        instance_bbox: None,
                    };
                }
                let placed = self
                    .instances
                    .get(instance_name)
                    .and_then(|&index| instances?.records.get(index));
                let Some((instance, library, symbols)) = placed
                    .zip(library)
                    .zip(symbols)
                    .map(|((instance, library), symbols)| (instance, library, symbols))
                else {
                    return EndpointPinGeometry::default();
                };
                let instance_bbox = instance_bounds(library, instance);
                if instance_bbox.is_none() {
                    return EndpointPinGeometry::default();
                }
                let pin_bbox = instance_pin_geometry(library, instance, symbols, pin_name)
                    .into_iter()
                    .flatten()
                    .filter_map(|shape| placed_bounds(&shape).map(|(_, bbox)| bbox))
                    .reduce(crate::union_rect);
                EndpointPinGeometry {
                    pin_bbox,
                    instance_bbox,
                }
            })
            .collect()
    }
}

fn instance_pin_geometry(
    library: eccdb_reader::LibMastersView<'_>,
    instance: &eccdb_format::InstancePod,
    symbols: eccdb_reader::SymbolTableView<'_>,
    pin_name: &str,
) -> Option<Vec<PlacedGeometry>> {
    let master = library.masters.get(instance.master_idx as usize)?;
    let terms = library
        .terms
        .subrange(master.term_first, master.term_count)
        .ok()?;
    let term = terms
        .iter()
        .position(|term| symbols.get(term.name_sym).ok().flatten() == Some(pin_name))?;
    let geometry = library.expand_instance(instance).ok()?;
    geometry.pins.into_iter().nth(term).map(|pin| pin.geometry)
}

fn placed_bounds(shape: &PlacedGeometry) -> Option<(u32, Rect32)> {
    match shape {
        PlacedGeometry::Rectangle(row) => Some((row.layer_id, rect(row.bbox))),
        PlacedGeometry::Polygon {
            layer_id, points, ..
        } => Some((*layer_id, rect(polygon_bounds(points)?))),
    }
}

fn polygon_bounds(points: &[PointPod]) -> Option<RectPod> {
    let first = points.first()?;
    Some(points[1..].iter().fold(
        RectPod {
            xl: first.x,
            yl: first.y,
            xh: first.x,
            yh: first.y,
        },
        |bounds, point| RectPod {
            xl: bounds.xl.min(point.x),
            yl: bounds.yl.min(point.y),
            xh: bounds.xh.max(point.x),
            yh: bounds.yh.max(point.y),
        },
    ))
}

pub(super) fn visit_tech_via(
    file: &EccdbFile,
    via_index: u32,
    origin: chip_model::Point32,
    orientation: u8,
    visit: &mut dyn FnMut(u16, Rect32),
) -> anyhow::Result<()> {
    let orient = Orientation::try_from(orientation)?;
    for shape in file.expand_tech_via(
        via_index,
        PointPod {
            x: origin.x,
            y: origin.y,
        },
        orient,
    )? {
        visit(shape.layer_id.try_into()?, rect(shape.bbox));
    }
    Ok(())
}
