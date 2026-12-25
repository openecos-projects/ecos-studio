//! Snapshot-local logical geometry. Template offsets are relative to the owning master.
use chipgeom_format::{
    transform_instance_rect, transform_via_rect, InstanceRecord, LayerId, OwnerId, OwnerRef,
    OwnerType, Rect32, ShapeId, ShapeKind, ShapeRecord, ShapeState, ViaInstanceRecord,
    ViaMasterGeomRecord,
};
use chipgeom_reader::GeometrySnapshot;

use crate::{
    normalize_rect, shape_geometry_from_payload, ChipViewDb, ShapeDetail, ShapeGeometry,
    SynthesizedGrids,
};

/// Stable within one open snapshot, including individual parts sharing a physical ID.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PrimitiveRef {
    FlatShape(usize),
    InstanceBBox(u32),
    InstanceHalo(u32),
    InstanceDetail { inst_idx: u32, local_rect_idx: u32 },
    ViaPart { via_idx: u32, local_rect_idx: u32 },
    GridLine(u32),
}

impl PrimitiveRef {
    pub(super) fn logical_order(self) -> (u8, usize, u64) {
        match self {
            Self::FlatShape(i) => (0, i, 0),
            Self::InstanceBBox(i) => (1, i as usize, 0),
            Self::InstanceHalo(i) => (1, i as usize, 1),
            Self::InstanceDetail {
                inst_idx,
                local_rect_idx,
            } => (1, inst_idx as usize, 2 + u64::from(local_rect_idx)),
            Self::ViaPart {
                via_idx,
                local_rect_idx,
            } => (2, via_idx as usize, u64::from(local_rect_idx)),
            Self::GridLine(i) => (3, i as usize, 0),
        }
    }
}

/// Controls expansion of cell interiors. Routing, grids and flat shapes remain visible.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrimitiveDetailMode {
    OverviewOnly,
    FullDetail,
}

/// World-space value, with no references into transient query buffers.
#[derive(Clone, Copy, Debug)]
pub struct ResolvedPrimitive {
    pub primitive: PrimitiveRef,
    /// ID of the physical placement for a detail/part; grid lines have no ID (zero).
    pub shape_id: ShapeId,
    pub layer_id: LayerId,
    pub owner_type: OwnerType,
    pub owner_id: OwnerId,
    pub owner_ref: OwnerRef,
    pub bbox: Rect32,
    pub geometry: ShapeGeometry,
    pub flags: u16,
    pub mask: i32,
}

pub(crate) fn instance_owner(inst: &InstanceRecord, kind: OwnerType) -> OwnerRef {
    OwnerRef {
        owner_type: kind as u8,
        owner_id: inst.owner_id,
        path0: inst.path0,
        name_id: inst.local_name_id,
        ..Default::default()
    }
}

fn via_owner(via: &ViaInstanceRecord, master: &ViaMasterGeomRecord) -> OwnerRef {
    OwnerRef {
        owner_type: OwnerType::Via as u8,
        owner_id: via.owner_id,
        path0: via.path0,
        path1: via.path1,
        path2: via.path2,
        name_id: if via.local_name_id != 0 {
            via.local_name_id
        } else {
            master.local_name_id
        },
        ..Default::default()
    }
}

/// Resolve a reference without materializing other placements or copying the payload table.
pub fn resolve_primitive(
    snapshot: &GeometrySnapshot,
    grids: &SynthesizedGrids,
    primitive: PrimitiveRef,
) -> Option<ResolvedPrimitive> {
    let (shape_id, layer_id, owner_ref, bbox, flags) = match primitive {
        PrimitiveRef::FlatShape(i) => {
            let shape = snapshot.shapes().get(i)?;
            if shape.state != ShapeState::Alive as u8 {
                return None;
            }
            let owner = *snapshot.owners().get(shape.owner_index as usize)?;
            (shape.id, shape.layer_id, owner, shape.bbox, shape.flags)
        }
        PrimitiveRef::InstanceBBox(i) => {
            let inst = snapshot.instances().get(i as usize)?;
            (
                inst.shape_id,
                0,
                instance_owner(inst, OwnerType::InstanceBBox),
                inst.bbox,
                inst.flags,
            )
        }
        PrimitiveRef::InstanceHalo(i) => {
            let inst = snapshot.instances().get(i as usize)?;
            if inst.has_halo == 0 {
                return None;
            }
            (
                inst.shape_id
                    .checked_add(u64::from(inst.halo_shape_id_off))?,
                0,
                instance_owner(inst, OwnerType::InstanceHalo),
                inst.halo_bbox,
                inst.flags,
            )
        }
        PrimitiveRef::InstanceDetail {
            inst_idx,
            local_rect_idx,
        } => {
            let inst = snapshot.instances().get(inst_idx as usize)?;
            let master = snapshot.master_geometries().get(inst.master_id as usize)?;
            if local_rect_idx >= master.rect_count {
                return None;
            }
            let local = snapshot
                .master_rects()
                .get(master.rect_first as usize + local_rect_idx as usize)?;
            let kind = match local.kind {
                0 => OwnerType::InstancePinPortShape,
                1 => OwnerType::Obs,
                _ => return None,
            };
            let mut owner = OwnerRef {
                path1: local.path1.into(),
                path2: local.path2.into(),
                path3: local.path3.into(),
                ..instance_owner(inst, kind)
            };
            if kind == OwnerType::InstancePinPortShape {
                // No per-instance pin IDs in v2. Use GeometryBuilder's path identity.
                owner.owner_id = (u64::from(inst.path0) << 32) | u64::from(local.path1);
            }
            let bbox = transform_instance_rect(
                local.local_rect,
                inst.x,
                inst.y,
                master.width,
                master.height,
                inst.orient,
            );
            (inst.shape_id, local.layer_id, owner, bbox, inst.flags)
        }
        PrimitiveRef::ViaPart {
            via_idx,
            local_rect_idx,
        } => {
            let via = snapshot.via_instances().get(via_idx as usize)?;
            let master = snapshot.via_geometries().get(via.via_master_id as usize)?;
            if local_rect_idx >= master.rect_count {
                return None;
            }
            let start = master.rect_first as usize;
            let offset = local_rect_idx as usize;
            let local = snapshot.via_rects().get(start + offset)?;
            let mask = match local.part {
                0 => via.mask_bottom,
                1 => via.mask_cut,
                2 => via.mask_top,
                _ => return None,
            };
            // GeometrySnapshotV2 emits contiguous bottom/cut/top runs. V1 numbers
            // rectangles within each run and stores the part in the top two bits.
            let first = snapshot.via_rects()[start..start + offset]
                .partition_point(|r| r.part < local.part);
            let owner = OwnerRef {
                path3: (u32::from(local.part) << 30) | (offset - first) as u32,
                reserved_padding1: mask.into(),
                ..via_owner(via, master)
            };
            let bbox = transform_via_rect(local.local_rect, via.x, via.y, via.orient);
            (via.shape_id, local.layer_id, owner, bbox, via.flags)
        }
        PrimitiveRef::GridLine(i) => {
            let grid = grids.line(i)?;
            (0, grid.layer_id, grid.owner(), grid.bbox(), 0)
        }
    };
    let geometry = match primitive {
        PrimitiveRef::FlatShape(i) => {
            shape_geometry_from_payload(&snapshot.shapes()[i], snapshot.payload_bytes())
        }
        PrimitiveRef::GridLine(i) => ShapeGeometry::Line(grids.line(i)?.payload()),
        _ => ShapeGeometry::Rect(bbox),
    };
    Some(ResolvedPrimitive {
        primitive,
        shape_id,
        layer_id,
        owner_type: OwnerType::from_raw(owner_ref.owner_type)?,
        owner_id: owner_ref.owner_id,
        owner_ref,
        bbox,
        geometry,
        flags,
        mask: owner_ref.reserved_padding1 as i32,
    })
}

impl ChipViewDb {
    /// Resolve a previously returned reference against this database.
    pub fn resolve_primitive(&self, primitive: PrimitiveRef) -> Option<ResolvedPrimitive> {
        static EMPTY: SynthesizedGrids = SynthesizedGrids::empty();
        let grids = self.v2.as_ref().map_or(&EMPTY, |v2| &v2.grids);
        resolve_primitive(&self.snapshot, grids, primitive)
    }

    /// Visit intersecting primitives in spatial traversal order, without
    /// collecting or sorting the expanded geometry.
    pub fn for_each_layer_primitive(
        &self,
        layer_id: LayerId,
        bbox: Rect32,
        detail_mode: PrimitiveDetailMode,
        mut f: impl FnMut(ResolvedPrimitive),
    ) {
        let bbox = normalize_rect(bbox);
        let mut visit = |reference| {
            if let Some(p) = self
                .resolve_primitive(reference)
                .filter(|p| p.bbox.intersects(bbox))
            {
                f(p);
            }
        };
        self.for_each_physical_ref(layer_id, bbox, detail_mode, &mut visit);
        if let Some(v2) = &self.v2 {
            v2.grids.query(layer_id, bbox, visit);
        }
    }

    // Candidates, not exact hits: a placement envelope includes every part.
    // Picking uses this traversal to skip synthesized grid lines entirely.
    pub(super) fn for_each_physical_ref(
        &self,
        layer_id: LayerId,
        bbox: Rect32,
        detail_mode: PrimitiveDetailMode,
        mut visit: impl FnMut(PrimitiveRef),
    ) {
        if let Some(tree) = self
            .layer_index
            .spatial_tree(self.snapshot.shapes(), layer_id)
        {
            for entry in tree.locate_in_envelope_intersecting(crate::rect_envelope(bbox)) {
                visit(PrimitiveRef::FlatShape(entry.index));
            }
        }
        if let Some(v2) = &self.v2 {
            v2.query_placements(&self.snapshot, layer_id, bbox, detail_mode, visit);
        }
    }

    /// Return intersecting primitives in logical table and template order.
    pub fn query_layer_primitives(
        &self,
        layer_id: LayerId,
        bbox: Rect32,
        detail_mode: PrimitiveDetailMode,
    ) -> Vec<ResolvedPrimitive> {
        let mut hits = Vec::new();
        self.for_each_layer_primitive(layer_id, bbox, detail_mode, |p| hits.push(p));
        hits.sort_unstable_by_key(|p| p.primitive.logical_order());
        hits
    }

    /// Resolve the physical object. A via has one ID and world extent; its
    /// representative layer and mask come from the first template rectangle.
    pub fn resolve_shape_id(&self, shape_id: ShapeId) -> Option<ResolvedPrimitive> {
        if let Some(i) = self
            .shape_index
            .index(shape_id)
            .filter(|&i| i < self.snapshot.shapes().len())
        {
            return self.resolve_primitive(PrimitiveRef::FlatShape(i));
        }
        let reference = self.v2.as_ref()?.ids.find(&self.snapshot, shape_id)?;
        let PrimitiveRef::ViaPart { via_idx, .. } = reference else {
            return self.resolve_primitive(reference);
        };
        let via = &self.snapshot.via_instances()[via_idx as usize];
        let master = &self.snapshot.via_geometries()[via.via_master_id as usize];
        // The writer can retain a placement even when no nonempty part was
        // emitted. Keep it addressable by ID without inventing a drawable part.
        if master.rect_count == 0 {
            return Some(ResolvedPrimitive {
                primitive: reference,
                shape_id,
                layer_id: 0,
                owner_type: OwnerType::Via,
                owner_id: via.owner_id,
                owner_ref: via_owner(via, master),
                bbox: via.world_bbox,
                geometry: ShapeGeometry::Rect(via.world_bbox),
                flags: via.flags,
                mask: 0,
            });
        }
        let mut result = self.resolve_primitive(reference)?;
        result.bbox = via.world_bbox;
        result.geometry = ShapeGeometry::Rect(result.bbox);
        Some(result)
    }

    // Legacy predicates see the actual hit rectangle, not the physical object's
    // extent. Only flat records have an index into owners.bin.
    pub(super) fn primitive_record(&self, p: &ResolvedPrimitive) -> Option<ShapeRecord> {
        let owner_index = match p.primitive {
            PrimitiveRef::FlatShape(i) => return self.snapshot.shapes().get(i).copied(),
            PrimitiveRef::InstanceBBox(i)
            | PrimitiveRef::InstanceHalo(i)
            | PrimitiveRef::InstanceDetail { inst_idx: i, .. } => {
                u32::try_from(self.snapshot.owners().len())
                    .ok()?
                    .checked_add(i)?
            }
            PrimitiveRef::ViaPart { .. } => u32::MAX,
            PrimitiveRef::GridLine(_) => return None,
        };
        Some(ShapeRecord {
            id: p.shape_id,
            layer_id: p.layer_id,
            owner_index,
            version: 1,
            state: ShapeState::Alive as u8,
            kind: ShapeKind::Rect as u8,
            flags: p.flags,
            bbox: p.bbox,
            ..Default::default()
        })
    }

    pub(super) fn placement_detail(&self, shape_id: ShapeId) -> Option<ShapeDetail> {
        let p = self.resolve_shape_id(shape_id)?;
        let owner_name = match p.primitive {
            PrimitiveRef::InstanceBBox(i) | PrimitiveRef::InstanceHalo(i) => {
                let inst = &self.snapshot.instances()[i as usize];
                self.snapshot.name_by_id(inst.name_id)
            }
            PrimitiveRef::ViaPart { .. } => self.owner_name(&p.owner_ref),
            _ => return None,
        };
        Some(ShapeDetail {
            shape: self.primitive_record(&p)?,
            owner: p.owner_ref,
            owner_name: owner_name.map(str::to_owned),
            owner_local_name: self.owner_local_name(&p.owner_ref).map(str::to_owned),
        })
    }
}
