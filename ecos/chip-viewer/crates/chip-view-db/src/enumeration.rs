//! Whole-design visitors over compact tables and indexed net membership.
use std::collections::HashSet;

use chipgeom_format::{orient_name, InstanceRecord, LayerId, OwnerRef, OwnerType, ShapeState};

use crate::{instancing, primitives::instance_owner, ChipViewDb, PrimitiveRef, ResolvedPrimitive};

/// A count contribution for a single layer and classification. Template rows
/// represent many placements, so only their type, layer and count are meaningful.
#[derive(Clone, Copy, Debug)]
pub struct PrimitiveCountGroup<'a> {
    pub layer_id: LayerId,
    pub owner_type: OwnerType,
    pub count: usize,
    /// Absent for shared template rows and ownerless legacy shapes.
    pub owner_ref: Option<OwnerRef>,
    pub flat_owner_index: Option<u32>,
    pub instance_index: Option<u32>,
    pub master_name: Option<&'a str>,
}

/// Direct owner-name hits precede local links and connected endpoint pins.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetPrimitiveOrigin {
    Direct,
    Connected,
}

// Borrow fields instead of allocating an OwnerLocalInfo per placement. As in
// OwnerLocalInfo::parse, the last nonempty value for a key wins.
fn field<'a>(local: &'a str, key: &str) -> Option<&'a str> {
    local
        .split_whitespace()
        .rev()
        .filter_map(|token| token.split_once(':'))
        .find_map(|(k, value)| (k == key && !value.is_empty()).then_some(value))
}

fn local_master(local: &str) -> Option<&str> {
    field(local, "master").or_else(|| field(local, "macro"))
}

impl ChipViewDb {
    fn instance_master_name(&self, inst: &InstanceRecord) -> Option<&str> {
        let master = self
            .snapshot
            .master_geometries()
            .get(inst.master_id as usize)?;
        self.snapshot
            .name_by_id(master.name_id)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let local = self.snapshot.name_by_id(inst.local_name_id)?;
                local_master(local)
                    .or_else(|| (!local.is_empty() && !local.contains(':')).then_some(local))
            })
    }

    /// Prefer the v2 master table, falling back to placement or legacy owner metadata.
    pub fn primitive_master_name(&self, p: &ResolvedPrimitive) -> Option<&str> {
        match p.primitive {
            PrimitiveRef::InstanceBBox(i)
            | PrimitiveRef::InstanceHalo(i)
            | PrimitiveRef::InstanceDetail { inst_idx: i, .. } => {
                self.instance_master_name(self.snapshot.instances().get(i as usize)?)
            }
            _ => self.owner_local_name(&p.owner_ref).and_then(local_master),
        }
    }

    /// Snapshot orientation of an instanced cell or via. Legacy orientations
    /// are free-form local metadata rather than snapshot orientation codes.
    pub fn primitive_orient(&self, p: &ResolvedPrimitive) -> Option<&'static str> {
        let code = match p.primitive {
            PrimitiveRef::InstanceBBox(i)
            | PrimitiveRef::InstanceHalo(i)
            | PrimitiveRef::InstanceDetail { inst_idx: i, .. } => {
                self.snapshot.instances().get(i as usize)?.orient
            }
            PrimitiveRef::ViaPart { via_idx, .. } => {
                self.snapshot.via_instances().get(via_idx as usize)?.orient
            }
            PrimitiveRef::FlatShape(_)
            | PrimitiveRef::WireSegment(_)
            | PrimitiveRef::GridLine(_) => return None,
        };
        orient_name(code)
    }

    /// Visit live counts without expanding templates per placement or resolving payloads.
    pub fn for_each_primitive_count_group(&self, mut f: impl FnMut(PrimitiveCountGroup<'_>)) {
        let s = &self.snapshot;
        let group = |layer_id, owner_type| PrimitiveCountGroup {
            layer_id,
            owner_type,
            count: 1,
            owner_ref: None,
            flat_owner_index: None,
            instance_index: None,
            master_name: None,
        };
        for shape in s
            .shapes()
            .iter()
            .filter(|s| s.state == ShapeState::Alive as u8)
        {
            let owner = self.owner_for_shape(shape);
            let kind = owner
                .and_then(|o| OwnerType::from_raw(o.owner_type))
                .unwrap_or(OwnerType::None);
            let master_name = if kind == OwnerType::InstanceBBox {
                owner
                    .and_then(|o| self.owner_local_name(o))
                    .and_then(local_master)
            } else {
                None
            };
            f(PrimitiveCountGroup {
                owner_ref: owner.copied(),
                flat_owner_index: owner.map(|_| shape.owner_index),
                master_name,
                ..group(shape.layer_id, kind)
            });
        }
        let Some(v2) = &self.v2 else { return };
        for wire in s.wires() {
            f(PrimitiveCountGroup {
                owner_ref: Some(wire.owner()),
                ..group(wire.layer_id, wire.owner_type())
            });
        }
        let masters = instancing::master_usage(s, |i, inst| {
            let master_name = self.instance_master_name(inst);
            for (kind, _) in crate::owner_shapes::instance_shapes(inst) {
                f(PrimitiveCountGroup {
                    owner_ref: Some(instance_owner(inst, kind)),
                    instance_index: Some(i as u32),
                    master_name,
                    ..group(0, kind)
                });
            }
        });
        instancing::for_each_template_count(s, masters, |layer, kind, count| {
            if count != 0 {
                f(PrimitiveCountGroup {
                    count,
                    ..group(layer, kind)
                });
            }
        });
        for line in &v2.grids.lines {
            f(PrimitiveCountGroup {
                owner_ref: Some(line.owner()),
                ..group(line.layer_id, line.kind)
            });
        }
    }

    /// Visit selected types in logical order, skipping unrelated placement tables.
    pub fn for_each_owner_type_primitive(
        &self,
        types: &[OwnerType],
        mut f: impl FnMut(ResolvedPrimitive),
    ) {
        let flat = self
            .snapshot
            .shapes()
            .iter()
            .enumerate()
            .filter_map(|(i, shape)| {
                let kind = self
                    .owner_for_shape(shape)
                    .and_then(|o| OwnerType::from_raw(o.owner_type))
                    .unwrap_or(OwnerType::None);
                types.contains(&kind).then_some(PrimitiveRef::FlatShape(i))
            });
        for r in flat.chain(self.instanced_refs_for_types(Some(types))) {
            if let Some(p) = self.resolve_primitive(r) {
                f(p);
            }
        }
    }

    /// Stream a net once per drawable part, even when aliases, local metadata
    /// and multiple endpoints describe the same primitive.
    pub fn for_each_net_primitive(
        &self,
        net: &str,
        mut f: impl FnMut(NetPrimitiveOrigin, ResolvedPrimitive),
    ) {
        use NetPrimitiveOrigin::{Connected, Direct};
        if net.is_empty() {
            return;
        }
        let mut seen = HashSet::new();
        let mut emit = |origin, p: ResolvedPrimitive| {
            if seen.insert(p.primitive) {
                f(origin, p);
            }
        };
        let net_type = |kind| {
            matches!(
                kind,
                OwnerType::NetWireSegment
                    | OwnerType::SpecialWireSegment
                    | OwnerType::Via
                    | OwnerType::PinPortShape
                    | OwnerType::InstancePinPortShape
                    | OwnerType::IoPinPortShape
            )
        };
        // Borrow the indexed row rather than cloning query_owner_name's entire ID vector.
        let s = &self.snapshot;
        let lookup = self.indexed_names().owner_shapes(s.shapes(), s.owners());
        for &id in lookup.by_name.get(net).unwrap_or_default() {
            for p in self.shape_parts(id).filter(|p| net_type(p.owner_type)) {
                emit(Direct, p);
            }
        }
        let linked = |id| {
            s.name_by_id(id).is_some_and(|local| {
                local.contains(net)
                    && (field(local, "net") == Some(net)
                        || field(local, "connectivity") == Some(net))
            })
        };
        for (i, shape) in s.shapes().iter().enumerate() {
            let Some(owner) = self.owner_for_shape(shape) else {
                continue;
            };
            if OwnerType::from_raw(owner.owner_type).is_some_and(net_type) && linked(owner.name_id)
            {
                if let Some(p) = self.resolve_primitive(PrimitiveRef::FlatShape(i)) {
                    emit(Connected, p);
                }
            }
        }
        // Compact wire records have no local name. Test placement metadata
        // before expanding any local parts of a via or instance.
        for (i, via) in s.via_instances().iter().enumerate() {
            let master = &s.via_geometries()[via.via_master_id as usize];
            if linked(crate::primitives::via_owner(via, master).name_id) {
                for p in self.shape_parts(s.via_base_shape_id() + i as u64) {
                    emit(Connected, p);
                }
            }
        }
        for (i, inst) in s.instances().iter().enumerate() {
            if !linked(inst.local_name_id) {
                continue;
            }
            let master = &s.master_geometries()[inst.master_id as usize];
            for (offset, row) in instancing::master_rects(s, master).iter().enumerate() {
                if row.kind == 0 {
                    if let Some(p) = self.resolve_primitive(PrimitiveRef::InstanceDetail {
                        inst_idx: i as u32,
                        local_rect_idx: offset as u32,
                    }) {
                        emit(Connected, p);
                    }
                }
            }
        }
        let endpoints = self.connectivity_metadata();
        for &i in self
            .connectivity_index()
            .by_net_name
            .get(net)
            .into_iter()
            .flatten()
        {
            let endpoint = &endpoints[i];
            for p in self.query_endpoint_pin_primitives(&endpoint.instance_name, &endpoint.pin_name)
            {
                emit(Connected, p);
            }
        }
    }
}
