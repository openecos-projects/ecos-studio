//! Reconstruct the static Replay object table from the verified native snapshot.
use super::large_frame::{fnv_update, LargeFramePolicy, SamplingSummary, FNV_OFFSET};
use anyhow::{ensure, Context, Result};
use chip_view_db::{ChipViewDb, OwnerLocalInfo, PrimitiveRef, ShapeGeometry};
use chipgeom_format::{
    replay::{Object, Orientation},
    OwnerType, Rect32, ShapeState,
};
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
        &LargeFramePolicy::for_shared_shapes(db.stats().shape_count),
        &|| true,
    )
    .map(|(objects, _)| objects)
}

pub(super) fn hydrate_with_policy(
    db: &ChipViewDb,
    policy: &LargeFramePolicy,
    alive: &impl Fn() -> bool,
) -> Result<(Objects, SamplingSummary)> {
    hydrate_snapshot(db, policy, SnapshotUse::Static, alive)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SnapshotUse {
    Static,
    Physical,
}

pub(super) fn hydrate_physical(
    db: &ChipViewDb,
    policy: &LargeFramePolicy,
    alive: &impl Fn() -> bool,
) -> Result<(Objects, SamplingSummary)> {
    hydrate_snapshot(db, policy, SnapshotUse::Physical, alive)
}

fn hydrate_snapshot(
    db: &ChipViewDb,
    policy: &LargeFramePolicy,
    usage: SnapshotUse,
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
    // A regular wire or via can belong to a protected clock or supply net.
    let mut protected_nets = HashMap::new();
    if usage == SnapshotUse::Physical {
        let endpoints = db
            .connectivity_metadata()
            .iter()
            .map(|p| (p.net_name.as_str(), p.net_kind.as_str()));
        let nets = db
            .net_metadata()
            .iter()
            .map(|n| (n.name.as_str(), n.kind.as_str()));
        for (name, kind) in endpoints.chain(nets) {
            if matches!(kind, "clock" | "power" | "ground" | "pin") {
                protected_nets.insert(name, kind);
            }
        }
    }
    let mut instances = HashMap::new();
    let mut pin_averages = HashMap::<(u32, &str), PinAverage>::new();
    let mut ordinals = HashMap::new();
    let mut objects = BTreeMap::new();

    let flat = (0..snapshot.shapes().len()).map(PrimitiveRef::FlatShape);
    for (index, reference) in flat.chain(db.instanced_refs()).enumerate() {
        if index % 65_536 == 0 {
            ensure!(alive(), "Seek superseded");
        }
        // Keep v1 alias order and defer payload decoding until after sampling.
        let resolved;
        let (owner, b, layer_id, local_name) = match reference {
            PrimitiveRef::FlatShape(i) => {
                let shape = &snapshot.shapes()[i];
                if shape.state != ShapeState::Alive as u8 {
                    continue;
                }
                (
                    db.owner_for_shape(shape)
                        .context("Missing shared geometry owner")?,
                    shape.bbox,
                    shape.layer_id,
                    None,
                )
            }
            _ => {
                resolved = db
                    .resolve_primitive(reference)
                    .context("Missing shared geometry primitive")?;
                let name = match reference {
                    PrimitiveRef::InstanceBBox(_)
                    | PrimitiveRef::InstanceHalo(_)
                    | PrimitiveRef::InstanceDetail { .. } => db.primitive_name(&resolved),
                    _ => None,
                };
                (&resolved.owner_ref, resolved.bbox, resolved.layer_id, name)
            }
        };
        let name = || {
            local_name
                .or_else(|| names.get(&(owner.owner_type, owner.owner_id)).copied())
                .unwrap_or("")
        };
        let kind = match OwnerType::from_raw(owner.owner_type) {
            Some(OwnerType::InstancePinPortShape) => {
                if policy.strip_instance_pins() {
                    summary.stripped_pins();
                    continue;
                }
                let name = name();
                pin_averages
                    .entry((owner.path0, name))
                    .or_default()
                    .include(b);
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
        ensure!(
            b.lx <= b.hx && b.ly <= b.hy,
            "Invalid shared geometry bounds"
        );
        // Static analysis can sample before payload decoding. Physical frames
        // must use the same canonical keys (including ordinals) as patch removals.
        if policy.is_sampled() && (usage == SnapshotUse::Static || kind == "track_grid") {
            let hash = match kind {
                "via" | "wire" | "route_patch" => {
                    let mut hash = fnv_update(FNV_OFFSET, &[owner.owner_type]);
                    hash = fnv_update(hash, &owner.owner_id.to_le_bytes());
                    hash = fnv_update(hash, &layer_id.to_le_bytes());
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
        let name = name();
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
            let master = match reference {
                PrimitiveRef::InstanceBBox(i) => {
                    let placement = &snapshot.instances()[i as usize];
                    // Snapshot codes are not numeric IdbOrient values.
                    object.orient = chipgeom_format::orient_name(placement.orient)
                        .map(|name| Orientation::Name(name.into()));
                    snapshot.name_by_id(
                        snapshot.master_geometries()[placement.master_id as usize].name_id,
                    )
                }
                _ => None,
            };
            if let Some(master) = master.or_else(|| info.as_ref().and_then(|i| i.field("master"))) {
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
                .get(&layer_id)
                .map_or_else(|| layer_id.to_string(), |s| s.to_string());
            if matches!(kind, "wire" | "via") {
                let parent = OwnerType::from_raw((owner.owner_id >> 56) as u8);
                let net_kind = match (kind, parent) {
                    ("wire", _) => protected_nets.get(name).copied(),
                    (_, Some(OwnerType::NetWireSegment)) => {
                        Some(protected_nets.get(name).copied().unwrap_or("signal"))
                    }
                    (_, Some(OwnerType::SpecialWireSegment)) => Some("power"),
                    _ => Some("pin"),
                };
                if let Some(net_kind) = net_kind {
                    object.attributes.insert("net_kind".into(), net_kind.into());
                }
            }
            if let Some(ShapeGeometry::Line(line)) = match reference {
                PrimitiveRef::FlatShape(i) => Some(db.shape_geometry(&snapshot.shapes()[i])),
                PrimitiveRef::GridLine(_) => db.resolve_primitive(reference).map(|p| p.geometry),
                _ => None,
            } {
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
        if usage == SnapshotUse::Physical && !policy.keep_key(kind, &id) {
            summary.record_dropped(kind);
            continue;
        }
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
    // Flat snapshots have no placement orientation. Check that this is the
    // only added field and that it agrees with the instanced placement table.
    fn assert_snapshot_parity(flat: &Objects, instanced: &Objects, db: &ChipViewDb) {
        assert_eq!(flat.len(), instanced.len());
        let snap = db.snapshot();
        let orientations: HashMap<_, _> = snap
            .instances()
            .iter()
            .map(|p| {
                (
                    snap.name_by_id(p.name_id).unwrap(),
                    chipgeom_format::orient_name(p.orient),
                )
            })
            .collect();
        for (key, original) in flat.iter() {
            let actual = &instanced[key];
            if matches!(original.kind.as_str(), "macro" | "instance") {
                let mut expected = original.as_ref().clone();
                expected.orient =
                    orientations[original.name.as_str()].map(|name| Orientation::Name(name.into()));
                assert_eq!(actual.as_ref(), &expected, "{key}");
            } else {
                assert_eq!(actual, original, "{key}");
            }
        }
    }

    #[test]
    fn v2_replay_reconstructs_cells_ports_halos_grids_and_individual_via_parts() {
        crate::v2_fixture::pair(|flat, instanced| {
            let a = hydrate(&flat).unwrap();
            let b = hydrate(&instanced).unwrap();
            assert_snapshot_parity(&a, &b, &instanced);
            assert_eq!(flat.stats().shape_count, instanced.stats().shape_count);
            assert_eq!(b["inst:U1"].kind, "macro");
            assert_eq!(
                b["inst:U1"].attributes["pins"]["A"],
                json!({"net":"data","position":[375,375]})
            );
            assert_eq!(b["halo:U1"].bbox, [80, 70, 730, 740]);
            assert_eq!(b.values().filter(|o| o.kind == "via").count(), 3);
            assert_eq!(
                b.values()
                    .filter(|o| o.attributes.contains_key("segment"))
                    .count(),
                6
            );
            let cat = crate::replay::macro_io::MacroIoCatalog::from_db(
                &instanced,
                &HashMap::new(),
                &|| true,
            )
            .unwrap();
            assert_eq!(
                cat.instances["IO1"].kind,
                crate::replay::macro_io::SpecialKind::IoCell
            );
            let shapes = &cat.instances["U1"].shapes;
            assert_eq!(shapes.len(), 2);
            assert_eq!(
                (shapes[1].is_pin, shapes[1].rel_bbox),
                (true, [150, 200, 400, 350])
            );
        });
    }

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

    #[test]
    #[ignore]
    fn real_replay_v1_vs_v2_parity() {
        let dir = std::env::var("ECOS_REAL_GOLDEN_DIR")
            .expect("Set ECOS_REAL_GOLDEN_DIR to golden_snapshots directory");
        let root = std::path::Path::new(&dir);
        for name in ["s35932", "croc_medium", "croc_clk", "ysyx210340"] {
            let m1 = root.join(format!("{name}_v1/geometry.manifest"));
            let m2 = root.join(format!("{name}_v2/geometry.manifest"));
            if !m1.is_file() || !m2.is_file() {
                continue;
            }
            let db1 = ChipViewDb::open(&m1).unwrap();
            let db2 = ChipViewDb::open(&m2).unwrap();
            let h1 = hydrate(&db1).unwrap();
            let h2 = hydrate(&db2).unwrap();
            assert_eq!(h1.len(), h2.len(), "{name} replay hydrate object count");
            assert_snapshot_parity(&h1, &h2, &db2);

            let cat1 =
                crate::replay::macro_io::MacroIoCatalog::from_db(&db1, &HashMap::new(), &|| true)
                    .unwrap();
            let cat2 =
                crate::replay::macro_io::MacroIoCatalog::from_db(&db2, &HashMap::new(), &|| true)
                    .unwrap();
            assert_eq!(
                cat1.instances.len(),
                cat2.instances.len(),
                "{name} replay MacroIoCatalog instance count"
            );
            for (k, v1) in &cat1.instances {
                let v2 = &cat2.instances[k];
                assert_eq!(v1.kind, v2.kind, "{name} macro_io {k} kind");
                assert_eq!(
                    v1.shapes.len(),
                    v2.shapes.len(),
                    "{name} macro_io {k} shapes len"
                );
            }

            let ct1 = db1.clock_tree().unwrap();
            let ct2 = db2.clock_tree().unwrap();
            if let (Some(t1), Some(t2)) = (ct1, ct2) {
                let o1 = crate::replay::clock::ClockOverlay::from_flylines(t1);
                let o2 = crate::replay::clock::ClockOverlay::from_flylines(t2);
                assert_eq!(o1.len(), o2.len(), "{name} replay ClockOverlay flylines");
                assert!(
                    o2.len() > 0,
                    "{name} expected non-empty replay clock flylines"
                );
                eprintln!(
                    "PASS [Replay {name}] hydrate={} objects (100% equal), macro_io={} instances, clock_flylines={}",
                    h2.len(),
                    cat2.instances.len(),
                    o2.len()
                );
            } else {
                eprintln!(
                    "PASS [Replay {name}] hydrate={} objects (100% equal), macro_io={} instances",
                    h2.len(),
                    cat2.instances.len()
                );
            }
        }
    }
}
