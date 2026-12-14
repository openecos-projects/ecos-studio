//! Reconstruct the static Replay object table from the verified native snapshot.
use super::large_frame::{fnv_update, LargeFramePolicy, SamplingSummary, FNV_OFFSET};
use anyhow::{ensure, Context, Result};
use chip_view_db::{ChipViewDb, OwnerLocalInfo, ShapeGeometry};
use chipgeom_format::{replay::Object, OwnerType, Rect32, ShapeState};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

pub(super) type Objects = Arc<BTreeMap<String, Arc<Object>>>;

// IDB computes a pin's average from both corners of each port rectangle.
#[derive(Default)]
struct PinAverage {
    x: i64,
    y: i64,
    corners: i64,
}

impl PinAverage {
    fn include(&mut self, bbox: Rect32) {
        self.x += i64::from(bbox.lx) + i64::from(bbox.hx);
        self.y += i64::from(bbox.ly) + i64::from(bbox.hy);
        self.corners += 2;
    }

    fn position(&self) -> [i64; 2] {
        [self.x / self.corners, self.y / self.corners]
    }
}

#[cfg(test)]
pub(super) fn hydrate(db: &ChipViewDb) -> Result<Objects> {
    hydrate_with_policy(
        db,
        &LargeFramePolicy::for_shared_shapes(db.snapshot().shapes().len()),
        &|| true,
    )
    .map(|(objects, _)| objects)
}

pub(super) fn hydrate_with_policy(
    db: &ChipViewDb,
    policy: &LargeFramePolicy,
    alive: &impl Fn() -> bool,
) -> Result<(Objects, SamplingSummary)> {
    ensure!(alive(), "Seek superseded");
    let mut summary = SamplingSummary::default();
    let snapshot = db.snapshot();
    let layers: HashMap<_, _> = snapshot
        .layer_metadata()
        .iter()
        .map(|layer| (layer.layer_id, layer.name.as_str()))
        .collect();
    // ReplayCapture uses the last registered name for each owner, including aliases.
    let names: HashMap<_, _> = snapshot
        .name_records()
        .iter()
        .filter(|n| {
            !policy.strip_instance_pins()
                || !matches!(
                    OwnerType::from_raw(n.owner_type),
                    Some(OwnerType::InstancePinPortShape | OwnerType::Obs)
                )
        })
        .filter_map(|n| Some(((n.owner_type, n.owner_id), snapshot.owner_name(n)?)))
        .collect();
    let macros: HashSet<_> = db
        .master_metadata()
        .iter()
        .filter(|master| super::cell_style::is_macro_master_type(&master.master_type))
        .map(|master| master.name.as_str())
        .collect();
    let nets: HashMap<_, _> = if policy.strip_instance_pins() {
        HashMap::new()
    } else {
        db.connectivity_metadata()
            .iter()
            .map(|p| {
                (
                    (p.instance_name.as_str(), p.pin_name.as_str()),
                    p.net_name.as_str(),
                )
            })
            .collect()
    };
    let mut instances = HashMap::new();
    let mut pin_averages = HashMap::<(u32, &str), PinAverage>::new();
    let mut ordinals = HashMap::new();
    let mut objects = BTreeMap::new();

    for (index, shape) in snapshot.shapes().iter().enumerate() {
        if index % 65_536 == 0 {
            ensure!(alive(), "Seek superseded");
        }
        if shape.state != ShapeState::Alive as u8 {
            continue;
        }
        let owner = db
            .owner_for_shape(shape)
            .context("Missing shared geometry owner")?;
        let kind = match OwnerType::from_raw(owner.owner_type) {
            Some(OwnerType::InstancePinPortShape) => {
                if policy.strip_instance_pins() {
                    summary.stripped_pins();
                    continue;
                }
                let name = names
                    .get(&(owner.owner_type, owner.owner_id))
                    .copied()
                    .unwrap_or("");
                pin_averages
                    .entry((owner.path0, name))
                    .or_default()
                    .include(shape.bbox);
                continue;
            }
            Some(OwnerType::Obs) => continue,
            Some(OwnerType::None) => "none",
            None => "unknown",
            Some(OwnerType::InstanceBBox) => "instance",
            Some(OwnerType::InstanceHalo) => "halo",
            Some(OwnerType::IoPinPortShape | OwnerType::PinPortShape) => "pin",
            Some(OwnerType::NetWireSegment) => "wire",
            Some(OwnerType::SpecialWireSegment) => "pdn",
            _ => ChipViewDb::owner_type_label(owner.owner_type),
        };
        let b = shape.bbox;
        ensure!(
            b.lx <= b.hx && b.ly <= b.hy,
            "Invalid shared geometry bounds"
        );
        if policy.is_sampled() {
            let hash = match kind {
                "via" | "wire" | "route_patch" => {
                    let mut hash = fnv_update(FNV_OFFSET, &[owner.owner_type]);
                    hash = fnv_update(hash, &owner.owner_id.to_le_bytes());
                    hash = fnv_update(hash, &shape.layer_id.to_le_bytes());
                    for coord in [b.lx, b.ly, b.hx, b.hy] {
                        hash = fnv_update(hash, &coord.to_le_bytes());
                    }
                    hash
                }
                _ => 0,
            };
            if !policy.keep_shared_hash(kind, hash) {
                summary.record_dropped(kind);
                continue;
            }
        }
        let name = names
            .get(&(owner.owner_type, owner.owner_id))
            .copied()
            .unwrap_or("");
        let bbox = [b.lx, b.ly, b.hx, b.hy].map(i64::from);
        let mut object = Object {
            kind: kind.into(),
            name: name.into(),
            bbox,
            layer: String::new(),
            master: String::new(),
            orient: None,
            attributes: BTreeMap::new(),
        };
        let id = if kind == "instance" {
            let info = db.owner_local_name(owner).and_then(OwnerLocalInfo::parse);
            if let Some(master) = info.as_ref().and_then(|i| i.field("master")) {
                object.master = master.into();
                if macros.contains(master) {
                    object.kind = "macro".into();
                }
            }
            // The exporter only emits placed, fixed or cover instance bboxes.
            object.attributes.insert("placed".into(), true.into());

            let id = format!("inst:{name}");
            if !policy.strip_instance_pins() {
                object.attributes.insert("pins".into(), json!({}));
                instances.insert(owner.path0, id.clone());
            } else if object.kind == "macro" {
                object.attributes.insert("pins".into(), json!({}));
            } else {
                summary.stripped_pins();
            }
            id
        } else {
            object.layer = layers
                .get(&shape.layer_id)
                .map_or_else(|| shape.layer_id.to_string(), |s| s.to_string());
            if kind == "via" {
                let parent = OwnerType::from_raw((owner.owner_id >> 56) as u8);
                let net_kind = match parent {
                    Some(OwnerType::NetWireSegment) => "signal",
                    Some(OwnerType::SpecialWireSegment) => "power",
                    _ => "pin",
                };
                object.attributes.insert("net_kind".into(), net_kind.into());
            }
            if let ShapeGeometry::Line(line) = db.shape_geometry(shape) {
                object.attributes.insert("segment".into(), json!({
                    "begin":[line.begin.x,line.begin.y],"end":[line.end.x,line.end.y],"width":line.width
                }));
            }
            match kind {
                "die" | "core" => kind.into(),
                "halo" => format!("halo:{name}"),
                _ => shape_key(&object, &mut ordinals)?,
            }
        };
        summary.record_kept();
        objects.insert(id, Arc::new(object));
    }
    for ((instance, pin), average) in pin_averages {
        if let Some(object) = instances.get(&instance).and_then(|id| objects.get_mut(id)) {
            let object = Arc::make_mut(object);
            let net = nets
                .get(&(object.name.as_str(), pin))
                .copied()
                .unwrap_or("");
            object.attributes.get_mut("pins").unwrap()[pin] =
                json!({"net":net,"position":average.position()});
        }
    }
    Ok((Arc::new(objects), summary))
}

// Mirror ecc::replay::ShapeKeys (FNV-1a of sorted, compact JSON plus a duplicate ordinal).
#[derive(Clone, Copy)]
struct Fnv1a(u64);

impl std::io::Write for Fnv1a {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0 = fnv_update(self.0, bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn shape_key(object: &Object, ordinals: &mut HashMap<u64, usize>) -> Result<String> {
    #[derive(serde::Serialize)]
    struct CanonicalShape<'a> {
        bbox: [i64; 4],
        kind: &'a str,
        layer: &'a str,
        name: &'a str,
        #[serde(flatten)]
        attributes: &'a BTreeMap<String, serde_json::Value>,
    }
    // The optional net_kind and segment keys follow name in lexical order.
    let fields = CanonicalShape {
        bbox: object.bbox,
        kind: &object.kind,
        layer: &object.layer,
        name: &object.name,
        attributes: &object.attributes,
    };
    let mut writer = Fnv1a(FNV_OFFSET);
    serde_json::to_writer(&mut writer, &fields)?;
    let hash = writer.0;
    let ordinal = ordinals.entry(hash).or_default();
    let key = format!("g:{}:{hash:016x}:{ordinal}", object.kind);
    *ordinal += 1;
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn streamed_ids_match_canonical_json_bytes_and_duplicate_ordinals() {
        let fields = json!({"bbox":[-12,20,34,56],"kind":"wire","layer":"金属","name":"net\"α","net_kind":"signal","segment":{"end":[34,56],"begin":[-12,20],"width":4}});
        let object: Object = serde_json::from_value(fields.clone()).unwrap();
        let hash = serde_json::to_vec(&fields)
            .unwrap()
            .iter()
            .fold(14695981039346656037u64, |h, &b| {
                (h ^ u64::from(b)).wrapping_mul(1099511628211)
            });
        let mut ordinals = HashMap::new();
        for i in 0..2 {
            assert_eq!(
                shape_key(&object, &mut ordinals).unwrap(),
                format!("g:wire:{hash:016x}:{i}")
            );
        }
    }
}
