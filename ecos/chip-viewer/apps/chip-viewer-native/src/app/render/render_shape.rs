//! Static dispatch keeps mapped v1 records borrowed and v2 references compact until paint.
use super::*;

impl GpuLabelRecord {
    // A template port shares the placement ID. Selecting the body must not
    // promote all of its pin labels, which have independent IDs in v1.
    pub(super) fn is_template_pin(&self, db: &ChipViewDb) -> bool {
        db.snapshot().is_instanced()
            && self.kind == ShapeLabelKind::Pin
            && self.label_index != u32::MAX
    }

    pub(super) fn info(&self, db: &ChipViewDb) -> Option<GpuCachedLabel> {
        let geometry = ShapeGeometry::Rect(self.rect);
        // Keep tile records at the v1 size. Only eligible labels pay for v2
        // resolution. Exceptional flat pin ports have their own physical ID.
        if !db.snapshot().is_instanced() {
            let owner = db.snapshot().owners().get(self.label_index as usize)?;
            return shape_label_info(&geometry, Some(owner), db.owner_name(owner), self.shape_id);
        }
        let mut p = db.resolve_shape_id(self.shape_id)?;
        if self.is_template_pin(db) {
            let PrimitiveRef::InstanceBBox(inst_idx) = p.primitive else {
                return None;
            };
            p = db.resolve_primitive(PrimitiveRef::InstanceDetail {
                inst_idx,
                local_rect_idx: self.label_index,
            })?;
        }
        shape_label_info(
            &geometry,
            Some(&p.owner_ref),
            db.primitive_name(&p),
            self.shape_id,
        )
    }
}

/// A drawable value. Never use a physical ID to recover an individual pin or via part.
pub(super) trait RenderShape: Copy {
    fn id(self) -> ShapeId;
    fn label_index(self) -> u32;
    fn layer(self) -> LayerId;
    fn bbox(self) -> Rect32;
    fn flags(self) -> u16;
    fn owner<'a>(&'a self, db: &'a ChipViewDb) -> Option<&'a OwnerRef>;
    fn geometry(self, db: &ChipViewDb) -> ShapeGeometry;
    fn name(self, db: &ChipViewDb) -> Option<&str>;
    fn drawable(self, db: &ChipViewDb, paths: &SpecialInstancePaths) -> bool;
    fn replaces_body(self) -> bool {
        true
    }
    fn uses_layer(self, kind: Option<OwnerType>) -> bool {
        self.layer() != LAYOUT_GEOMETRY_LAYER && owner_uses_layer_visibility(kind)
    }
}

impl RenderShape for &ShapeRecord {
    fn uses_layer(self, kind: Option<OwnerType>) -> bool {
        shape_uses_layer_visibility(self, kind)
    }
    fn id(self) -> ShapeId {
        self.id
    }
    fn label_index(self) -> u32 {
        self.owner_index
    }
    fn layer(self) -> LayerId {
        self.layer_id
    }
    fn bbox(self) -> Rect32 {
        self.bbox
    }
    fn flags(self) -> u16 {
        self.flags
    }
    fn owner<'a>(&'a self, db: &'a ChipViewDb) -> Option<&'a OwnerRef> {
        db.owner_for_shape(self)
    }
    fn geometry(self, db: &ChipViewDb) -> ShapeGeometry {
        db.shape_geometry(self)
    }
    fn name(self, db: &ChipViewDb) -> Option<&str> {
        db.owner_name(db.owner_for_shape(self)?)
    }
    fn drawable(self, db: &ChipViewDb, paths: &SpecialInstancePaths) -> bool {
        is_renderable_shape(self) && !paths.suppressed(db, self)
    }
}

impl RenderShape for ResolvedPrimitive {
    fn replaces_body(self) -> bool {
        !matches!(self.primitive, PrimitiveRef::InstanceDetail { .. })
    }
    fn id(self) -> ShapeId {
        self.shape_id
    }
    fn label_index(self) -> u32 {
        match self.primitive {
            PrimitiveRef::InstanceDetail { local_rect_idx, .. } => local_rect_idx,
            // A master has at most u32::MAX rectangles, so this is never an offset.
            _ => u32::MAX,
        }
    }
    fn layer(self) -> LayerId {
        self.layer_id
    }
    fn bbox(self) -> Rect32 {
        self.bbox
    }
    fn flags(self) -> u16 {
        self.flags
    }
    fn owner<'a>(&'a self, _: &'a ChipViewDb) -> Option<&'a OwnerRef> {
        Some(&self.owner_ref)
    }
    fn geometry(self, _: &ChipViewDb) -> ShapeGeometry {
        self.geometry
    }
    fn name(self, db: &ChipViewDb) -> Option<&str> {
        db.primitive_name(&self)
    }
    fn drawable(self, db: &ChipViewDb, paths: &SpecialInstancePaths) -> bool {
        renderable(db, &self) && !paths.suppressed_primitive(&self)
    }
}

pub(super) fn renderable(db: &ChipViewDb, p: &ResolvedPrimitive) -> bool {
    match p.primitive {
        PrimitiveRef::FlatShape(i) => is_renderable_shape(&db.snapshot().shapes()[i]),
        _ => true,
    }
}

/// One entry in an ordered layer query, resolved only in the consuming chunk.
pub(super) trait LayerItem: Copy + Send + Sync + 'static {
    type Shape<'a>: RenderShape;
    fn query(
        db: &ChipViewDb,
        paths: &SpecialInstancePaths,
        layer: LayerId,
        bbox: Rect32,
    ) -> Arc<[Self]>;
    fn resolve(self, db: &ChipViewDb) -> Option<Self::Shape<'_>>;
}

impl LayerItem for usize {
    type Shape<'a> = &'a ShapeRecord;
    fn query(
        db: &ChipViewDb,
        paths: &SpecialInstancePaths,
        layer: LayerId,
        bbox: Rect32,
    ) -> Arc<[Self]> {
        paths.ordered_layer_indices(db, layer, bbox)
    }
    fn resolve(self, db: &ChipViewDb) -> Option<&ShapeRecord> {
        db.snapshot().shapes().get(self)
    }
}

impl LayerItem for PrimitiveRef {
    type Shape<'a> = ResolvedPrimitive;
    fn query(
        db: &ChipViewDb,
        paths: &SpecialInstancePaths,
        layer: LayerId,
        bbox: Rect32,
    ) -> Arc<[Self]> {
        paths.ordered_layer_primitives(db, layer, bbox, PrimitiveDetailMode::FullDetail)
    }
    fn resolve(self, db: &ChipViewDb) -> Option<ResolvedPrimitive> {
        db.resolve_primitive(self)
    }
}
