use super::*;
use crate::cell_style::{is_io_master_type, is_macro_master_type, CellKind};
use std::collections::HashMap;

#[derive(Clone, Debug, Default)]
pub(super) struct SpecialInstancePaths {
    by_path: Arc<HashMap<u32, (CellKind, Rect32)>>,
    suppressed: BTreeSet<ShapeId>,
    pub(super) wire_shapes: BTreeSet<ShapeId>,
    suppressed_paths: BTreeSet<u32>,
}

impl SpecialInstancePaths {
    pub(super) fn suppress_placed(&mut self, db: &ChipViewDb, id: ShapeId) -> bool {
        if let Some(p) = db.resolve_shape_id(id).filter(|p| {
            matches!(
                p.owner_type,
                OwnerType::InstanceBBox | OwnerType::InstanceHalo
            )
        }) {
            self.suppressed_paths.insert(p.owner_ref.path0);
        }
        self.suppressed.insert(id)
    }

    pub(super) fn suppressed(&self, db: &ChipViewDb, shape: &ShapeRecord) -> bool {
        self.wire_shapes.contains(&shape.id)
            || !self.suppressed.is_empty()
                && (self.suppressed.contains(&shape.id)
                    || db
                        .owner_for_shape(shape)
                        .is_some_and(|owner| self.suppressed_child(owner)))
    }

    fn suppressed_child(&self, owner: &OwnerRef) -> bool {
        let kind = OwnerType::from_raw(owner.owner_type);
        (matches!(
            kind,
            Some(OwnerType::InstancePinPortShape | OwnerType::Obs | OwnerType::InstanceHalo)
        ) || (kind == Some(OwnerType::Via)
            && via_parent(owner.owner_id) == Some(OwnerType::InstancePinPortShape)))
            && self.suppressed_paths.contains(&owner.path0)
    }

    pub(super) fn suppressed_primitive(&self, prim: &ResolvedPrimitive) -> bool {
        self.wire_shapes.contains(&prim.shape_id)
            || self.suppressed.contains(&prim.shape_id)
            || (!self.suppressed_paths.is_empty() && self.suppressed_child(&prim.owner_ref))
    }

    pub(super) fn is_detail_pin_primitive(&self, prim: &ResolvedPrimitive) -> bool {
        prim.owner_type == OwnerType::InstancePinPortShape
            && self.by_path.contains_key(&prim.owner_ref.path0)
    }

    pub(super) fn ordered_layer_primitives(
        &self,
        db: &ChipViewDb,
        layer: LayerId,
        bbox: Rect32,
        detail_mode: PrimitiveDetailMode,
    ) -> Arc<[PrimitiveRef]> {
        if !db.snapshot().is_instanced() {
            return self
                .ordered_layer_indices(db, layer, bbox)
                .iter()
                .copied()
                .map(PrimitiveRef::FlatShape)
                .collect();
        }
        let mut hits = Vec::new();
        db.for_each_layer_primitive(layer, bbox, detail_mode, |p| {
            // Synthesized grid lines always have a parameterized overlay, so
            // they must not consume tile space or participate in paint sorting.
            if !matches!(p.primitive, PrimitiveRef::GridLine(_)) {
                hits.push((self.paint_order(&p), p.primitive));
            }
        });
        hits.sort_unstable_by_key(|&(key, _)| key);
        hits.into_iter().map(|(_, reference)| reference).collect()
    }

    // GeometryBuilder emits each cell (body, halo, pin ports and their vias, OBS),
    // then IO ports, regular nets, special nets and remaining flat records. IDs in
    // v2 are allocated by table instead. Keep special pins last *before* chunking.
    pub(super) fn paint_order(&self, p: &ResolvedPrimitive) -> PaintOrder {
        let o = p.owner_ref;
        let via = p.owner_type == OwnerType::Via;
        let parent = if via {
            via_parent(o.owner_id).unwrap_or(OwnerType::Via)
        } else {
            p.owner_type
        };
        let path = u64::from(o.path0);
        match parent {
            OwnerType::Die | OwnerType::Core | OwnerType::Row => (0, p.shape_id, 0, 0, 0, 0, 0),
            OwnerType::InstanceBBox => (1, path, 0, 0, 0, 0, 0),
            OwnerType::InstanceHalo => (1, path, 1, 0, 0, 0, 0),
            OwnerType::InstancePinPortShape => (
                if self.is_detail_pin_primitive(p) {
                    8
                } else {
                    1
                },
                path,
                2,
                o.path1,
                via as u8,
                o.path2,
                o.path3,
            ),
            OwnerType::Obs => (1, path, 3, o.path1, 0, o.path2, o.path3),
            OwnerType::IoPinPortShape | OwnerType::PinPortShape => {
                (2, path, 0, o.path1, via as u8, o.path2, o.path3)
            }
            OwnerType::NetWireSegment | OwnerType::SpecialWireSegment => {
                let special = parent == OwnerType::SpecialWireSegment;
                // visit_special_wires emits vias before metal, including special
                // paths on a regular net. Regular segments emit metal first.
                let via_first = special || o.path0 & (1 << 31) != 0;
                (
                    3 + special as u8,
                    o.owner_id & 0x00ff_ffff_ffff_ffff,
                    o.path0,
                    o.path1,
                    (via != via_first) as u8,
                    o.path2,
                    o.path3,
                )
            }
            OwnerType::TrackGrid | OwnerType::GCellGrid => {
                (7, o.owner_id, o.path0, o.path1, 0, o.path2, o.path3)
            }
            _ => (5, p.shape_id, 0, 0, 0, 0, o.path3),
        }
    }

    pub(super) fn macro_bounds(&self) -> impl Iterator<Item = Rect32> + '_ {
        self.by_path.iter().filter_map(|(path, &(kind, bbox))| {
            (kind == CellKind::Macro && !self.suppressed_paths.contains(path)).then_some(bbox)
        })
    }

    pub(super) fn get(&self, path: u32) -> Option<(CellKind, Rect32)> {
        self.by_path.get(&path).copied()
    }

    pub(super) fn contains_detail(&self, owner: &OwnerRef) -> bool {
        matches!(
            OwnerType::from_raw(owner.owner_type),
            Some(OwnerType::Obs | OwnerType::InstancePinPortShape)
        ) && self.by_path.contains_key(&owner.path0)
    }

    pub(super) fn is_detail_pin(&self, db: &ChipViewDb, shape: &ShapeRecord) -> bool {
        !self.is_empty()
            && db.owner_for_shape(shape).is_some_and(|owner| {
                owner.owner_type == OwnerType::InstancePinPortShape as u8
                    && self.by_path.contains_key(&owner.path0)
            })
    }

    /// Stable partition before the renderer divides a physical layer into chunks.
    pub(super) fn ordered_layer_indices(
        &self,
        db: &ChipViewDb,
        layer: LayerId,
        bbox: Rect32,
    ) -> Arc<[usize]> {
        self.order_indices(db, db.query_cached_layer_record_indices(layer, bbox))
    }

    pub(super) fn order_indices(&self, db: &ChipViewDb, indices: Arc<[usize]>) -> Arc<[usize]> {
        if self.is_empty() {
            return indices;
        }
        let shapes = db.snapshot().shapes();
        let is_pin = |index: &usize| self.is_detail_pin(db, &shapes[*index]);
        let Some(first) = indices.iter().position(is_pin) else {
            return indices;
        };
        let mut ordered = Vec::with_capacity(indices.len());
        ordered.extend_from_slice(&indices[..first]);
        let mut pins = Vec::new();
        for index in &indices[first..] {
            if is_pin(index) {
                pins.push(*index);
            } else {
                ordered.push(*index);
            }
        }
        ordered.extend(pins);
        ordered.into()
    }

    pub(super) fn is_empty(&self) -> bool {
        self.by_path.is_empty()
    }

    pub(super) fn from_db(db: &ChipViewDb) -> Self {
        let masters: HashMap<_, _> = db
            .master_metadata()
            .iter()
            .filter_map(|m| {
                let kind = if is_macro_master_type(&m.master_type) {
                    CellKind::Macro
                } else if is_io_master_type(&m.master_type) {
                    CellKind::IoCell
                } else {
                    return None;
                };
                Some((m.name.as_str(), kind))
            })
            .collect();
        if masters.is_empty() {
            return Self::default();
        }
        let snapshot = db.snapshot();
        if snapshot.is_instanced() {
            let kinds: Vec<_> = snapshot
                .master_geometries()
                .iter()
                .map(|master| {
                    snapshot
                        .name_by_id(master.name_id)
                        .map(|name| masters.get(name).copied())
                })
                .collect();
            let by_path = snapshot
                .instances()
                .iter()
                .filter_map(|inst| {
                    let kind = match kinds[inst.master_id as usize] {
                        Some(kind) => kind?,
                        None => {
                            let local = snapshot.name_by_id(inst.local_name_id)?;
                            *masters.get(OwnerLocalInfo::parse(local)?.field("master")?)?
                        }
                    };
                    Some((inst.path0, (kind, inst.bbox)))
                })
                .collect();
            return Self {
                by_path: Arc::new(by_path),
                ..Default::default()
            };
        }
        let by_path = db
            .snapshot()
            .shapes()
            .iter()
            .filter_map(|shape| {
                if shape.state != chipgeom_format::ShapeState::Alive as u8 {
                    return None;
                }
                let owner = db.owner_for_shape(shape)?;
                if owner.owner_type != OwnerType::InstanceBBox as u8 {
                    return None;
                }
                let master = db
                    .owner_local_name(owner)?
                    .split_whitespace()
                    .rev()
                    .filter_map(|token| token.strip_prefix("master:"))
                    .find(|value| !value.is_empty())?;
                Some((owner.path0, (*masters.get(master)?, shape.bbox)))
            })
            .collect();
        Self {
            by_path: Arc::new(by_path),
            ..Default::default()
        }
    }
}

#[cfg(test)]
#[test]
fn v2_special_paths_order_and_suppress_only_the_placed_family() {
    crate::v2_fixture::pair(|_, db| {
        let mut paths = SpecialInstancePaths::from_db(&db);
        assert_eq!(paths.get(8).unwrap().0, CellKind::Macro);
        assert_eq!(paths.get(9).unwrap().0, CellKind::IoCell);
        let refs = paths.ordered_layer_primitives(
            &db,
            1,
            crate::v2_fixture::WORLD,
            PrimitiveDetailMode::FullDetail,
        );
        let hits: Vec<_> = refs
            .iter()
            .map(|&r| db.resolve_primitive(r).unwrap())
            .collect();
        assert_eq!(
            hits.last().unwrap().owner_type,
            OwnerType::InstancePinPortShape
        );
        assert_eq!(db.primitive_name(hits.last().unwrap()), Some("A"));
        assert_eq!(
            db.shape_parts(3).map(|p| p.mask).collect::<Vec<_>>(),
            [1, 2, 3]
        );
        paths.suppress_placed(&db, 4);
        for hit in &hits {
            assert_eq!(paths.suppressed_primitive(hit), hit.shape_id == 4);
        }
        assert!(paths.suppressed_primitive(&db.resolve_shape_id(5).unwrap()));
        assert!(!paths.suppressed_primitive(&db.resolve_shape_id(6).unwrap()));
        paths.suppress_placed(&db, 3);
        assert!(db.shape_parts(3).all(|p| paths.suppressed_primitive(&p)));
    });
}

type PaintOrder = (u8, u64, u32, u32, u8, u32, u32);

fn via_parent(id: u64) -> Option<OwnerType> {
    OwnerType::from_raw((id >> 56) as u8)
}

pub(super) fn special_detail_pin(
    owner_type: Option<OwnerType>,
    category: Option<DrawingCategory>,
) -> Option<bool> {
    if !matches!(
        category,
        Some(DrawingCategory::InstanceMacro | DrawingCategory::InstanceIo)
    ) {
        return None;
    }
    match owner_type {
        Some(OwnerType::Obs) => Some(false),
        Some(OwnerType::InstancePinPortShape) => Some(true),
        _ => None,
    }
}
