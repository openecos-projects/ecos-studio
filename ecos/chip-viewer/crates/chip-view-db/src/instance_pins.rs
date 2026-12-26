//! Placement lookup shared by timing endpoints and unrouted guides. Only master-local
//! pin bounds are cached; a placement never owns a copy of its master's pins.
use std::collections::BTreeMap;

use chipgeom_format::{transform_instance_rect, InstanceRecord, Rect32};
use chipgeom_reader::GeometrySnapshot;

use crate::{instancing::master_rects, normalize_rect, pin_name_matches, union_rect, ChipViewDb};

pub(super) struct InstancePinIndex {
    by_name: Vec<u32>,
    masters: Vec<BTreeMap<String, Rect32>>,
    pub(super) estimated_bytes: usize,
}

fn instance_name(snapshot: &GeometrySnapshot, idx: u32) -> &str {
    snapshot
        .name_by_id(snapshot.instances()[idx as usize].name_id)
        .unwrap_or_default()
        .trim()
}

impl InstancePinIndex {
    fn new(snapshot: &GeometrySnapshot) -> Self {
        let mut by_name: Vec<_> = (0..snapshot.instances().len())
            .map(|i| i as u32)
            .filter(|&i| !instance_name(snapshot, i).is_empty())
            .collect();
        by_name.sort_unstable_by_key(|&i| instance_name(snapshot, i));
        let masters: Vec<_> = snapshot
            .master_geometries()
            .iter()
            .map(|master| {
                let mut pins = BTreeMap::<String, Rect32>::new();
                for local in master_rects(snapshot, master)
                    .iter()
                    .filter(|r| r.kind == 0)
                {
                    let Some(name) = snapshot
                        .name_by_id(local.pin_name_id)
                        .map(str::trim)
                        .filter(|n| !n.is_empty())
                    else {
                        continue;
                    };
                    let bbox = normalize_rect(local.local_rect);
                    if let Some(r) = pins.get_mut(name) {
                        *r = union_rect(*r, bbox);
                    } else {
                        pins.insert(name.to_owned(), bbox);
                    }
                }
                pins
            })
            .collect();
        let estimated_bytes = by_name.capacity() * size_of::<u32>()
            + masters.capacity() * size_of::<BTreeMap<String, Rect32>>()
            + masters
                .iter()
                .flat_map(BTreeMap::keys)
                .map(|name| size_of::<(String, Rect32)>() + name.capacity())
                .sum::<usize>();
        Self {
            by_name,
            masters,
            estimated_bytes,
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct PlacedPins<'a> {
    snapshot: &'a GeometrySnapshot,
    index: &'a InstancePinIndex,
}

impl ChipViewDb {
    pub(super) fn placed_pins(&self) -> Option<PlacedPins<'_>> {
        let v2 = self.v2.as_ref()?;
        Some(PlacedPins {
            snapshot: &self.snapshot,
            index: v2
                .pins
                .get_or_init(|| InstancePinIndex::new(&self.snapshot)),
        })
    }
}

impl<'a> PlacedPins<'a> {
    pub(super) fn instances(self) -> impl Iterator<Item = (&'a str, &'a InstanceRecord)> {
        self.index.by_name.iter().map(move |&i| {
            (
                instance_name(self.snapshot, i),
                &self.snapshot.instances()[i as usize],
            )
        })
    }

    pub(super) fn named(self, name: &str) -> impl Iterator<Item = &'a InstanceRecord> + 'a {
        let indices = &self.index.by_name;
        let start = indices.partition_point(|&i| instance_name(self.snapshot, i) < name);
        let len = indices[start..].partition_point(|&i| instance_name(self.snapshot, i) == name);
        indices[start..start + len]
            .iter()
            .map(move |&i| &self.snapshot.instances()[i as usize])
    }

    pub(super) fn exact_bbox(self, inst: &InstanceRecord, pin: &str) -> Option<Rect32> {
        let local = *self.index.masters[inst.master_id as usize].get(pin)?;
        Some(self.place(inst, local))
    }

    pub(super) fn timing_bbox(self, inst: &InstanceRecord, pin: &str) -> Option<Rect32> {
        self.index.masters[inst.master_id as usize]
            .iter()
            .filter(|(name, _)| pin_name_matches(pin, name))
            .map(|(_, &r)| self.place(inst, r))
            .reduce(union_rect)
    }

    // All eight orientations are signed axis permutations. Transforming the
    // union of a pin's local rectangles gives exactly their world-space union.
    fn place(self, inst: &InstanceRecord, local: Rect32) -> Rect32 {
        let master = &self.snapshot.master_geometries()[inst.master_id as usize];
        transform_instance_rect(
            local,
            inst.x,
            inst.y,
            master.width,
            master.height,
            inst.orient,
        )
    }
}
