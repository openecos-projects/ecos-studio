use chip_view_db::{
    ChipViewDb, PrimitiveCountGroup, PrimitiveDetailMode, PrimitiveRef, ResolvedPrimitive,
};
use chipgeom_format::{OwnerId, OwnerRef, OwnerType};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const ALL_VIS_MASK: u32 = 0x3ffff;
pub const DEFAULT_VIS_MASK: u32 = 0x187ff;
const UNCLASSIFIED: u32 = 1 << 18;

#[derive(Clone, Copy)]
#[repr(u8)]
enum Category {
    Macro,
    StdCell,
    Filler,
    Signal,
    Clock,
    OtherNet,
    Power,
    Ground,
    Halo,
    Via,
    Pins,
    Rows,
    Tracks,
    GCells,
    Obstructions,
    Boundaries,
    Fill,
    Regions,
}

const CATEGORIES: [(&str, &str, &str); 18] = [
    ("instance_macro", "instances", "Macro"),
    ("instance_stdcell", "instances", "StdCell"),
    ("instance_filler", "instances", "Filler"),
    ("net_signal", "nets", "Signal Nets"),
    ("net_clock", "nets", "Clock Nets"),
    ("net_other", "nets", "Other Nets"),
    ("pdn_power", "pdn", "Power"),
    ("pdn_ground", "pdn", "Ground"),
    ("halo", "other", "Halo"),
    ("vias", "other", "Vias"),
    ("io_pins", "other", "IO Pins"),
    ("rows", "other", "Rows"),
    ("tracks", "other", "Tracks"),
    ("gcells", "other", "GCells"),
    ("obstructions", "other", "Obstructions"),
    ("boundaries", "other", "Die / Core"),
    ("fill", "other", "Fill"),
    ("regions", "other", "Regions / Slots"),
];

pub(crate) fn detail_mode(vis: Option<u32>) -> PrimitiveDetailMode {
    let interiors = (1 << Category::Pins as u8) | (1 << Category::Obstructions as u8);
    if vis.is_some_and(|mask| mask & interiors == 0) {
        PrimitiveDetailMode::OverviewOnly
    } else {
        PrimitiveDetailMode::FullDetail
    }
}

#[derive(Default)]
pub(crate) struct ObjectVisibility {
    // A resolved flat primitive carries the owner fields, not an owners.bin offset.
    flat_instances: HashMap<(OwnerId, u32), Category>,
    instances: Vec<Option<Category>>,
    nets: HashMap<(OwnerType, OwnerId), Category>,
    counts: [usize; 18],
    layers: HashMap<u16, u32>,
}

impl ObjectVisibility {
    pub(crate) fn new(db: &ChipViewDb) -> Self {
        let block_masters: HashSet<_> = db
            .master_metadata()
            .iter()
            .filter(|master| {
                master
                    .master_type
                    .trim()
                    .to_ascii_uppercase()
                    .starts_with("BLOCK")
            })
            .map(|master| master.name.as_str())
            .collect();
        let mut visibility = Self::default();
        db.for_each_primitive_count_group(|group| {
            visibility.cache_owner(db, &group, &block_masters);
            let category = visibility.classify(
                group.owner_type,
                group.owner_ref.as_ref(),
                group.instance_index,
            );
            let bit = if let Some(category) = category {
                visibility.counts[category as usize] += group.count;
                1 << category as u8
            } else {
                UNCLASSIFIED
            };
            *visibility.layers.entry(group.layer_id).or_default() |= bit;
        });
        visibility
    }

    // Only bodies and wires need metadata. Resolve names once at open, never
    // on the render/hit-test path or for individual template rectangles.
    fn cache_owner(
        &mut self,
        db: &ChipViewDb,
        group: &PrimitiveCountGroup<'_>,
        blocks: &HashSet<&str>,
    ) {
        let Some(owner) = &group.owner_ref else {
            return;
        };
        match group.owner_type {
            OwnerType::NetWireSegment | OwnerType::SpecialWireSegment => {
                self.nets
                    .entry((group.owner_type, owner.owner_id))
                    .or_insert_with(|| classify_net(db, owner, group.owner_type));
            }
            OwnerType::InstanceBBox => {
                let classify = || {
                    let master = group.master_name;
                    let use_local = group.instance_index.is_none() || master.is_none();
                    if db.owner_name(owner).is_some_and(is_filler)
                        || master.is_some_and(is_filler)
                        || use_local && db.owner_local_name(owner).is_some_and(is_filler)
                    {
                        Category::Filler
                    } else if master.is_some_and(|name| blocks.contains(name)) {
                        Category::Macro
                    } else {
                        Category::StdCell
                    }
                };
                if let Some(index) = group.instance_index {
                    let index = index as usize;
                    if self.instances.len() <= index {
                        self.instances.resize(index + 1, None);
                    }
                    self.instances[index] = Some(classify());
                } else {
                    self.flat_instances
                        .entry((owner.owner_id, owner.name_id))
                        .or_insert_with(classify);
                }
            }
            _ => {}
        }
    }

    pub(crate) fn allows_primitive(
        &self,
        _db: &ChipViewDb,
        p: &ResolvedPrimitive,
        mask: u32,
    ) -> bool {
        let instance = match p.primitive {
            PrimitiveRef::InstanceBBox(index) => Some(index),
            _ => None,
        };
        self.classify(p.owner_type, Some(&p.owner_ref), instance)
            .map_or(mask != 0, |category| mask & (1 << category as u8) != 0)
    }

    pub(crate) fn allows_overview(&self, layer: u16, mask: u32) -> bool {
        mask == DEFAULT_VIS_MASK && self.layer_mask(layer) & !(mask | UNCLASSIFIED) == 0
    }

    pub(crate) fn has_visible_shapes(&self, layer: u16, mask: u32) -> bool {
        mask != 0 && self.layer_mask(layer) & (mask | UNCLASSIFIED) != 0
    }

    fn layer_mask(&self, layer: u16) -> u32 {
        self.layers.get(&layer).copied().unwrap_or(0)
    }

    pub(crate) fn metadata(&self) -> Vec<Value> {
        CATEGORIES
            .iter()
            .enumerate()
            .map(|(bit, (id, group, label))| {
                json!({
                    "id": id, "bit": bit, "group": group, "label": label,
                    "count": self.counts[bit], "defaultVisible": DEFAULT_VIS_MASK & (1 << bit) != 0
                })
            })
            .collect()
    }
}

fn is_filler(name: &str) -> bool {
    let name = name.trim().to_ascii_lowercase();
    [
        "fill", "decap", "tapcell", "welltap", "tapvpwr", "tapvgnd", "endcap", "__tap",
    ]
    .iter()
    .any(|needle| name.contains(needle))
        || (name.starts_with("tap") && name.contains('_'))
        || name.ends_with("_tap")
        || name.starts_with("phy_")
}

fn classify_net(db: &ChipViewDb, owner: &OwnerRef, kind: OwnerType) -> Category {
    use Category::*;
    let name = db.owner_name(owner);
    let net_kind = name.and_then(|name| db.net_kind_for_name(name));
    if kind == OwnerType::NetWireSegment {
        return match net_kind {
            Some(kind) if kind.eq_ignore_ascii_case("signal") => Signal,
            Some(kind) if kind.eq_ignore_ascii_case("clock") => Clock,
            _ => OtherNet,
        };
    }
    match net_kind {
        Some(kind) if kind.eq_ignore_ascii_case("ground") => Ground,
        Some(kind) if kind.eq_ignore_ascii_case("power") => Power,
        _ => {
            let name = name.unwrap_or_default().to_ascii_lowercase();
            if ["vss", "gnd", "ground"]
                .iter()
                .any(|needle| name.contains(needle))
            {
                Ground
            } else {
                Power
            }
        }
    }
}

impl ObjectVisibility {
    fn classify(
        &self,
        kind: OwnerType,
        owner: Option<&OwnerRef>,
        instance: Option<u32>,
    ) -> Option<Category> {
        use Category::*;
        Some(match kind {
            OwnerType::None => return None,
            OwnerType::InstanceBBox => match instance {
                Some(i) => (*self.instances.get(i as usize)?)?,
                None => {
                    let owner = owner?;
                    *self.flat_instances.get(&(owner.owner_id, owner.name_id))?
                }
            },
            OwnerType::NetWireSegment | OwnerType::SpecialWireSegment => {
                *self.nets.get(&(kind, owner?.owner_id))?
            }
            OwnerType::InstanceHalo => Halo,
            OwnerType::Via => Via,
            OwnerType::PinPortShape
            | OwnerType::InstancePinPortShape
            | OwnerType::IoPinPortShape => Pins,
            OwnerType::Row => Rows,
            OwnerType::TrackGrid => Tracks,
            OwnerType::GCellGrid => GCells,
            OwnerType::Blockage | OwnerType::Obs => Obstructions,
            OwnerType::Die | OwnerType::Core => Boundaries,
            OwnerType::Fill => Fill,
            OwnerType::Region | OwnerType::Slot => Regions,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filler_matching_preserves_native_name_patterns() {
        for name in [
            "FILL1",
            "master:DECAP",
            "welltap",
            "tapVPWR",
            "tapVGND",
            "ENDCAP",
            "tap_1",
            "tapFast_1",
            "u_tap",
            "u__tap1",
            "PHY_1",
            "filler42",
        ] {
            assert!(is_filler(name), "{name}");
        }
        for name in ["tapir", "u_tape", "MACRO", "DFF_X1"] {
            assert!(!is_filler(name), "{name}");
        }
    }
}
