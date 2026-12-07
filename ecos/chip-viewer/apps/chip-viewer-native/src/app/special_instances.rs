use super::*;
use crate::cell_style::{is_io_master_type, is_macro_master_type, CellKind};
use std::collections::HashMap;

#[derive(Debug, Default)]
pub(super) struct SpecialInstancePaths {
    by_path: HashMap<u32, (CellKind, Rect32)>,
}

impl SpecialInstancePaths {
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
        let indices = db.query_cached_layer_record_indices(layer, bbox);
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
                let local = chip_view_db::OwnerLocalInfo::parse(db.owner_local_name(owner)?)?;
                Some((
                    owner.path0,
                    (*masters.get(local.field("master")?)?, shape.bbox),
                ))
            })
            .collect();
        Self { by_path }
    }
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
