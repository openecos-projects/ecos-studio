//! Sparse working copy of the wire and via records touched in this session.
mod patch;
mod shorts;

use chipgeom_format::ShapeId;
use serde::Serialize;
use std::cell::OnceCell;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};

pub(crate) use shorts::LocalShort;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Target {
    pub shape_id: ShapeId,
    pub net: String,
    pub layer: String,
    pub bbox: [i32; 4],
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub(crate) struct OverlayWire {
    pub domain: String,
    pub net: String,
    pub layer: String,
    pub status: String,
    pub width: i32,
    pub points: Vec<[i32; 2]>,
}

impl OverlayWire {
    pub fn rects(&self) -> impl Iterator<Item = [i32; 4]> + '_ {
        self.points.windows(2).map(|p| {
            let [x, y] = p[0];
            let [xx, yy] = p[1];
            let lo = self.width / 2;
            let hi = self.width - lo;
            // DEF regular wires extend a half-width past each route point.
            // Special wire segments use flush ends by default.
            let extension = if self.domain == "net" { lo } else { 0 };
            if y == yy {
                [
                    x.min(xx).saturating_sub(extension),
                    y.saturating_sub(lo),
                    x.max(xx).saturating_add(extension),
                    y.saturating_add(hi),
                ]
            } else {
                [
                    x.saturating_sub(lo),
                    y.min(yy).saturating_sub(extension),
                    x.saturating_add(hi),
                    y.max(yy).saturating_add(extension),
                ]
            }
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub(crate) struct OverlayVia {
    pub domain: String,
    pub net: String,
    pub from_layer: String,
    pub to_layer: String,
    pub via_master: String,
    pub status: String,
    pub at: [i32; 2],
    pub rows: u32,
    pub cols: u32,
    /// DBU footprint of the complete via array.
    pub size: [i32; 2],
}

impl OverlayVia {
    pub fn bbox(&self) -> [i32; 4] {
        let [x, y] = self.at;
        let [w, h] = self.size;
        [
            x.saturating_sub(w / 2),
            y.saturating_sub(h / 2),
            x.saturating_add(w - w / 2),
            y.saturating_add(h - h / 2),
        ]
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Item {
    Wire(OverlayWire),
    Via(OverlayVia),
}

#[derive(Clone, Debug)]
struct Change {
    id: u64,
    before: Option<Item>,
    after: Option<Item>,
}

#[derive(Default, Debug, PartialEq, Eq)]
pub(crate) struct EditSummary {
    pub wires_added: usize,
    pub wires_modified: usize,
    pub wires_removed: usize,
    pub vias_added: usize,
    pub vias_modified: usize,
    pub vias_removed: usize,
}

#[derive(Default, Debug)]
pub(crate) struct WireEditState {
    pub suppressed_shapes: BTreeSet<ShapeId>,
    pub overlay_wires: BTreeMap<u64, OverlayWire>,
    pub overlay_vias: BTreeMap<u64, OverlayVia>,
    originals: BTreeMap<u64, (Target, Item)>,
    snapshot_ids: BTreeMap<ShapeId, u64>,
    via_parts: BTreeMap<u64, BTreeSet<ShapeId>>,
    next_id: u64,
    undo: VecDeque<Change>,
    redo: Vec<Change>,
    revision: u64,
    shorts: OnceCell<Vec<LocalShort>>,
}

impl WireEditState {
    pub fn revision(&self) -> u64 {
        self.revision
    }
    pub fn is_dirty(&self) -> bool {
        !(self.suppressed_shapes.is_empty()
            && self.overlay_wires.is_empty()
            && self.overlay_vias.is_empty())
    }
    fn allocate(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id
    }
    fn track(&mut self, target: Target, original: Item) -> u64 {
        if let Some(id) = self.snapshot_ids.get(&target.shape_id) {
            return *id;
        }
        let id = self.allocate();
        self.snapshot_ids.insert(target.shape_id, id);
        self.originals.insert(id, (target, original));
        id
    }
    pub fn track_wire(&mut self, target: Target, original: OverlayWire) -> u64 {
        self.track(target, Item::Wire(original))
    }
    pub fn track_via(&mut self, target: Target, original: OverlayVia) -> u64 {
        self.track(target, Item::Via(original))
    }
    /// Bind every rendered enclosure and cut to its one physical via operation.
    pub fn register_via_parts(&mut self, id: u64, ids: impl IntoIterator<Item = ShapeId>) {
        let Some((target, Item::Via(_))) = self.originals.get(&id) else {
            return;
        };
        let suppressed = self.suppressed_shapes.contains(&target.shape_id);
        let mut changed = false;
        for shape_id in ids {
            self.snapshot_ids.insert(shape_id, id);
            self.via_parts.entry(id).or_default().insert(shape_id);
            if suppressed {
                changed |= self.suppressed_shapes.insert(shape_id);
            }
        }
        if changed {
            self.invalidate();
        }
    }

    fn visible_original(&self, id: u64) -> Option<&Item> {
        let (target, item) = self.originals.get(&id)?;
        (!self.suppressed_shapes.contains(&target.shape_id)).then_some(item)
    }
    pub fn wire(&self, id: u64) -> Option<&OverlayWire> {
        self.overlay_wires
            .get(&id)
            .or_else(|| match self.visible_original(id)? {
                Item::Wire(w) => Some(w),
                Item::Via(_) => None,
            })
    }
    pub fn via(&self, id: u64) -> Option<&OverlayVia> {
        self.overlay_vias
            .get(&id)
            .or_else(|| match self.visible_original(id)? {
                Item::Via(v) => Some(v),
                Item::Wire(_) => None,
            })
    }
    fn invalidate(&mut self) {
        static NEXT_REVISION: AtomicU64 = AtomicU64::new(1);
        self.revision = NEXT_REVISION.fetch_add(1, Ordering::Relaxed);
        self.shorts.take();
    }
    fn apply(&mut self, id: u64, item: Option<&Item>) {
        self.invalidate();
        self.overlay_wires.remove(&id);
        self.overlay_vias.remove(&id);
        if let Some((target, original)) = self.originals.get(&id) {
            let parts = self.via_parts.get(&id).into_iter().flatten();
            if Some(original) == item {
                for part in parts {
                    self.suppressed_shapes.remove(part);
                }
                self.suppressed_shapes.remove(&target.shape_id);
                return;
            }
            self.suppressed_shapes.extend(parts.copied());
            self.suppressed_shapes.insert(target.shape_id);
        }
        match item {
            Some(Item::Wire(w)) => {
                self.overlay_wires.insert(id, w.clone());
            }
            Some(Item::Via(v)) => {
                self.overlay_vias.insert(id, v.clone());
            }
            None => {}
        }
    }
    fn change(&mut self, id: u64, after: Option<Item>) -> bool {
        let before = self
            .wire(id)
            .cloned()
            .map(Item::Wire)
            .or_else(|| self.via(id).cloned().map(Item::Via));
        if before == after {
            return false;
        }
        self.apply(id, after.as_ref());
        self.undo.push_back(Change { id, before, after });
        if self.undo.len() > 256 {
            self.undo.pop_front();
        }
        self.redo.clear();
        true
    }
    pub fn add_wire(&mut self, wire: OverlayWire) -> u64 {
        let id = self.allocate();
        self.change(id, Some(Item::Wire(wire)));
        id
    }
    pub fn add_via(&mut self, via: OverlayVia) -> u64 {
        let id = self.allocate();
        self.change(id, Some(Item::Via(via)));
        id
    }
    pub fn edit_wire(&mut self, id: u64, wire: OverlayWire) -> bool {
        self.wire(id).is_some() && self.change(id, Some(Item::Wire(wire)))
    }
    pub fn edit_via(&mut self, id: u64, via: OverlayVia) -> bool {
        self.via(id).is_some() && self.change(id, Some(Item::Via(via)))
    }
    pub fn remove(&mut self, id: u64) -> bool {
        self.change(id, None)
    }
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        let Some(change) = self.undo.pop_back() else {
            return false;
        };
        self.apply(change.id, change.before.as_ref());
        self.redo.push(change);
        true
    }
    pub fn redo(&mut self) -> bool {
        let Some(change) = self.redo.pop() else {
            return false;
        };
        self.apply(change.id, change.after.as_ref());
        self.undo.push_back(change);
        true
    }
    pub fn summary(&self) -> EditSummary {
        let mut s = EditSummary::default();
        for id in self.overlay_wires.keys() {
            if self.originals.contains_key(id) {
                s.wires_modified += 1;
            } else {
                s.wires_added += 1;
            }
        }
        for id in self.overlay_vias.keys() {
            if self.originals.contains_key(id) {
                s.vias_modified += 1;
            } else {
                s.vias_added += 1;
            }
        }
        for (&id, (target, original)) in &self.originals {
            if !self.suppressed_shapes.contains(&target.shape_id) {
                continue;
            }
            match original {
                Item::Wire(_) if !self.overlay_wires.contains_key(&id) => s.wires_removed += 1,
                Item::Via(_) if !self.overlay_vias.contains_key(&id) => s.vias_removed += 1,
                _ => {}
            }
        }
        s
    }
}
#[cfg(test)]
mod tests;
