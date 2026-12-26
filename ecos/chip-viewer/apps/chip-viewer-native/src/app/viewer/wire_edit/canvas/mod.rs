use crate::app::viewer::*;
use crate::wires::{OverlayVia, OverlayWire, Target};

mod geometry;
mod gestures;
mod preview;
#[cfg(test)]
mod snapshot_tests;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum WireTool {
    #[default]
    Select,
    Draw,
    Via,
    Move,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WirePick {
    Snapshot(u64),
    Wire(u64),
    Via(u64),
}

#[derive(Clone)]
pub(crate) enum WireObject {
    Wire(OverlayWire),
    Via(OverlayVia),
}

pub(crate) struct WireTools {
    pub tool: WireTool,
    pub layer: String,
    pub net: String,
    pub status: String,
    pub width: i32,
    pub via_master: String,
    pub to_layer: String,
    pub rows: u32,
    pub cols: u32,
    pub snap_track: bool,
    pub filter: String,
    // Avoid rescanning every net each frame when this scope has no matches.
    pub(super) empty_net_scope: Option<(u64, String)>,
    pub selected: Option<WirePick>,
    pub points: Vec<[i32; 2]>,
    via_cache: std::cell::RefCell<ViaPartsCache>,
    secondary_selection: Vec<WirePick>,
    last_pick: Option<egui::Pos2>,
    drag: Option<Drag>,
    last_vertex_click: Option<egui::Pos2>,
    placement_drag: Option<(egui::Pos2, [i32; 2])>,
    hover: Option<[i32; 2]>,
}

type ViaPath = (u64, u32, u32, u32);
type ViaParts = (Rect32, Arc<[ShapeId]>);

#[derive(Default)]
struct ViaPartsCache {
    epoch: u64,
    // Owner id identifies the net. The three path offsets identify the physical via.
    entries: BTreeMap<ViaPath, ViaParts>,
}

#[derive(Clone)]
struct Drag {
    origin: [i32; 2],
    handle: Option<usize>,
    object: WireObject,
}

impl WireTools {
    pub(crate) fn is_dragging(&self) -> bool {
        self.drag.is_some()
    }
}

impl Default for WireTools {
    fn default() -> Self {
        Self {
            tool: WireTool::Select,
            layer: String::new(),
            net: String::new(),
            status: "fixed".into(),
            width: 1,
            via_master: String::new(),
            to_layer: String::new(),
            rows: 1,
            cols: 1,
            snap_track: true,
            filter: "All".into(),
            empty_net_scope: None,
            selected: None,
            points: Vec::new(),
            via_cache: Default::default(),
            secondary_selection: Vec::new(),
            last_pick: None,
            drag: None,
            last_vertex_click: None,
            placement_drag: None,
            hover: None,
        }
    }
}

impl LoadedViewer {
    pub(in crate::app::viewer) fn wire_can_mutate(&self) -> bool {
        self.edit_domain.is_wire()
            && !self.readonly_while_running
            && self.pending_reload.is_none()
            && self.pending_session_action.is_none()
    }

    pub(super) fn wire_changed(&mut self) {
        self.session_dirty =
            self.wires.is_dirty() || !self.wire_tools.points.is_empty() || self.draft.is_some();
    }

    pub(super) fn wire_selected_object(&self) -> Option<WireObject> {
        self.wire_object(self.wire_tools.selected?)
    }
    fn wire_object(&self, pick: WirePick) -> Option<WireObject> {
        match pick {
            WirePick::Wire(id) => self.wires.wire(id).cloned().map(WireObject::Wire),
            WirePick::Via(id) => self.wires.via(id).cloned().map(WireObject::Via),
            WirePick::Snapshot(id) => self.wire_snapshot_object(id),
        }
    }

    fn editable_wire_id(&mut self) -> Option<u64> {
        if !self.wire_can_mutate() {
            return None;
        }
        match self.wire_tools.selected? {
            WirePick::Wire(id) | WirePick::Via(id) => Some(id),
            WirePick::Snapshot(id) => {
                let object = self.wire_snapshot_object(id)?;
                let shape = self.db.resolve_shape_id(id)?;
                let bbox = shape.bbox;
                let target = Target {
                    shape_id: id,
                    net: self.db.primitive_name(&shape)?.into(),
                    layer: self
                        .layers
                        .iter()
                        .find(|l| l.layer_id == shape.layer_id)?
                        .name
                        .clone(),
                    bbox: [bbox.lx, bbox.ly, bbox.hx, bbox.hy],
                };
                let (id, pick) = match object {
                    WireObject::Wire(wire) => {
                        let id = self.wires.track_wire(target, wire);
                        (id, WirePick::Wire(id))
                    }
                    WireObject::Via(via) => {
                        let (_, parts) = self.via_parts(&shape);
                        let id = self.wires.track_via(target, via);
                        self.wires.register_via_parts(id, parts.iter().copied());
                        (id, WirePick::Via(id))
                    }
                };
                self.wire_tools.selected = Some(pick);
                self.select_shape(None);
                Some(id)
            }
        }
    }

    pub(super) fn wire_apply_object(&mut self, object: WireObject) {
        let Some(id) = self.editable_wire_id() else {
            return;
        };
        match object {
            WireObject::Wire(w) => {
                self.wires.edit_wire(id, w);
            }
            WireObject::Via(mut v) => {
                if self.wires.via(id).is_some_and(|old| {
                    old.rows != v.rows
                        || old.cols != v.cols
                        || old.via_master != v.via_master
                        || old.from_layer != v.from_layer
                        || old.to_layer != v.to_layer
                }) {
                    self.normalize_via(&mut v);
                }
                self.wires.edit_via(id, v);
            }
        }
        self.wire_changed();
    }
    pub(super) fn wire_delete(&mut self) {
        if !self.wire_can_mutate() {
            return;
        }
        let selected = self.wire_tools.selected.take();
        for pick in std::mem::take(&mut self.wire_tools.secondary_selection)
            .into_iter()
            .chain(selected)
        {
            self.wire_tools.selected = Some(pick);
            if let Some(id) = self.editable_wire_id() {
                self.wires.remove(id);
            }
        }
        self.wire_tools.selected = None;
        self.select_shape(None);
        self.wire_changed();
    }
    pub(super) fn wire_toggle_fixed(&mut self) {
        if !self.wire_can_mutate() {
            return;
        }
        let selected = self.wire_tools.selected;
        let mut group = std::mem::take(&mut self.wire_tools.secondary_selection);
        for pick in &mut group {
            self.wire_tools.selected = Some(*pick);
            self.toggle_one_status();
            if let Some(updated) = self.wire_tools.selected {
                *pick = updated;
            }
        }
        self.wire_tools.secondary_selection = group;
        self.wire_tools.selected = selected;
        self.toggle_one_status();
    }
    fn toggle_one_status(&mut self) {
        if let Some(mut obj) = self.wire_selected_object() {
            let status = match &mut obj {
                WireObject::Wire(w) => &mut w.status,
                WireObject::Via(v) => &mut v.status,
            };
            *status = if status == "fixed" { "routed" } else { "fixed" }.into();
            self.wire_apply_object(obj);
        }
    }

    fn via_parts(&self, shape: &ResolvedPrimitive) -> ViaParts {
        let owner = &shape.owner_ref;
        let key = (owner.owner_id, owner.path0, owner.path1, owner.path2);
        let mut cache = self.wire_tools.via_cache.borrow_mut();
        if cache.epoch != self.snapshot_epoch {
            cache.entries.clear();
            cache.epoch = self.snapshot_epoch;
        }
        cache
            .entries
            .entry(key)
            .or_insert_with(|| {
                if self.db.snapshot().is_instanced() {
                    let bounds = self
                        .db
                        .shape_parts(shape.shape_id)
                        .fold(shape.bbox, |bounds, part| union_rect(bounds, part.bbox));
                    return (bounds, Arc::from([shape.shape_id]));
                }
                // V1 allocates one ID per rectangle. The owner identifies the net,
                // not the via; path3 distinguishes parts of the same via.
                let mut bounds = shape.bbox;
                let mut parts = self.db.query_owner_shapes(OwnerType::Via, owner.owner_id);
                parts.retain(|&id| {
                    let Some(part) = self.db.resolve_shape_id(id) else {
                        return false;
                    };
                    let o = part.owner_ref;
                    if (o.path0, o.path1, o.path2) != (owner.path0, owner.path1, owner.path2) {
                        return false;
                    }
                    bounds = union_rect(bounds, part.bbox);
                    true
                });
                (bounds, parts.into())
            })
            .clone()
    }

    fn wire_snapshot_object(&self, id: u64) -> Option<WireObject> {
        let s = self.db.resolve_shape_id(id)?;
        let owner = &s.owner_ref;
        let kind = s.owner_type;
        let net = self.db.primitive_name(&s)?.to_owned();
        let parent = if kind == OwnerType::Via {
            OwnerType::from_raw((owner.owner_id >> 56) as u8)?
        } else {
            kind
        };
        let pdn = match parent {
            OwnerType::SpecialWireSegment => true,
            OwnerType::NetWireSegment => false,
            _ => return None,
        };
        if self.edit_domain == crate::EditDomain::Pdn && !pdn {
            return None;
        }
        let domain = if pdn { "pdn" } else { "net" }.to_owned();
        let layer = self
            .layers
            .iter()
            .find(|l| l.layer_id == s.layer_id)?
            .name
            .clone();
        let status = match chipgeom_format::RouteStatus::from_flags(s.flags) {
            chipgeom_format::RouteStatus::Fixed => "fixed",
            chipgeom_format::RouteStatus::Cover => "cover",
            _ => "routed",
        }
        .to_owned();
        let b = if kind == OwnerType::Via {
            self.via_parts(&s).0
        } else {
            s.bbox
        };
        // Align odd-width shapes with the lower half-width used by rects().
        let midpoint = |lo: i32, hi: i32| ((i64::from(lo) + i64::from(hi)).div_euclid(2)) as i32;
        let center = [midpoint(b.lx, b.hx), midpoint(b.ly, b.hy)];
        let size = [
            b.hx.saturating_sub(b.lx).max(1),
            b.hy.saturating_sub(b.ly).max(1),
        ];
        match kind {
            OwnerType::NetWireSegment | OwnerType::SpecialWireSegment => {
                let (mut points, width) = match s.geometry {
                    ShapeGeometry::Line(line) => (
                        vec![[line.begin.x, line.begin.y], [line.end.x, line.end.y]],
                        line.width.max(1),
                    ),
                    ShapeGeometry::Rect(_) if size[0] >= size[1] => {
                        (vec![[b.lx, center[1]], [b.hx, center[1]]], size[1])
                    }
                    ShapeGeometry::Rect(_) => (vec![[center[0], b.ly], [center[0], b.hy]], size[0]),
                    _ => return None,
                };
                if !pdn && matches!(s.geometry, ShapeGeometry::Rect(_)) {
                    let axis = usize::from(size[1] > size[0]);
                    let mid = points[0][axis].midpoint(points[1][axis]);
                    points[0][axis] = points[0][axis].saturating_add(width / 2).min(mid);
                    points[1][axis] = points[1][axis].saturating_sub(width / 2).max(mid);
                }
                Some(WireObject::Wire(OverlayWire {
                    domain,
                    net,
                    layer,
                    status,
                    width,
                    points,
                }))
            }
            OwnerType::Via => {
                let info = self
                    .db
                    .owner_local_name(owner)
                    .and_then(OwnerLocalInfo::parse);
                let via_master = info
                    .as_ref()
                    .and_then(|i| i.field("master").or_else(|| i.field("via")))
                    .unwrap_or("")
                    .to_owned();
                let master = self
                    .db
                    .via_metadata()
                    .iter()
                    .find(|v| v.name == via_master || v.master_name == via_master);
                Some(WireObject::Via(OverlayVia {
                    domain,
                    net,
                    at: center,
                    from_layer: info
                        .as_ref()
                        .and_then(|i| i.field("bottom"))
                        .map(str::to_owned)
                        .unwrap_or_else(|| master.map_or(layer, |v| v.bottom_layer.clone())),
                    to_layer: info
                        .as_ref()
                        .and_then(|i| i.field("top"))
                        .map(str::to_owned)
                        .or_else(|| master.map(|v| v.top_layer.clone()))
                        .unwrap_or_default(),
                    rows: master.map_or(1, |v| v.rows.max(1) as u32),
                    cols: master.map_or(1, |v| v.cols.max(1) as u32),
                    via_master,
                    status,
                    size,
                }))
            }
            _ => None,
        }
    }
}
