//! Verified snapshot detail, stored independently of the Replay object table.
use super::cell_style::{is_io_master_type, is_macro_master_type};
use crate::macro_orient::MacroOrientation as D4;
use anyhow::{ensure, Result};
use chip_view_db::{ChipViewDb, OwnerLocalInfo, PrimitiveRef};
use chipgeom_format::{
    replay::{Object, Orientation},
    OwnerType, ShapeState,
};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::Arc,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpecialKind {
    Macro,
    IoCell,
}
#[derive(Clone, Debug)]
pub struct SpecialDetailShape {
    /// DBU bounds relative to the lower-left corner of the snapshot instance.
    pub rel_bbox: [i64; 4],
    pub layer_id: u16,
    pub layer_name: String,
    /// Pin port geometry when true, obstruction geometry otherwise.
    pub is_pin: bool,
    pub area: u64,
}
#[derive(Clone, Debug)]
pub struct SpecialInstanceGeometry {
    pub kind: SpecialKind,
    pub master: String,
    pub snapshot_bbox: [i64; 4],
    pub snapshot_orient: Option<String>,
    pub shapes: Vec<SpecialDetailShape>,
}
#[derive(Clone, Debug, Default)]
pub struct MacroIoCatalog {
    pub dbu_per_micron: Option<u32>,
    pub macro_masters: Arc<HashSet<String>>,
    pub io_masters: Arc<HashSet<String>>,
    /// Snapshot placement keyed by the unprefixed instance name.
    pub instances: HashMap<String, SpecialInstanceGeometry>,
    /// One deterministic placement per master, preferring R0.
    pub templates: HashMap<String, SpecialInstanceGeometry>,
}
pub fn orientation(value: &Orientation) -> &str {
    match value {
        Orientation::Name(s) => s,
        // Numeric IdbOrient values used by ReplayCapture.
        Orientation::Code(code) => match code {
            1 => "R0",
            2 => "R90",
            3 => "R180",
            4 => "R270",
            5 => "MY",
            6 => "MY90",
            7 => "MX",
            8 => "MX90",
            _ => "unknown",
        },
    }
}
impl MacroIoCatalog {
    pub fn from_db(
        db: &ChipViewDb,
        final_orients: &HashMap<String, String>,
        alive: &impl Fn() -> bool,
    ) -> Result<Self> {
        let mut cat = Self {
            dbu_per_micron: db.snapshot().manifest().dbu_per_micron,
            ..Self::default()
        };
        for m in db.master_metadata() {
            if is_macro_master_type(&m.master_type) {
                Arc::make_mut(&mut cat.macro_masters).insert(m.name.clone());
            } else if is_io_master_type(&m.master_type) {
                Arc::make_mut(&mut cat.io_masters).insert(m.name.clone());
            }
        }
        if cat.io_masters.is_empty() && cat.macro_masters.is_empty() {
            return Ok(cat);
        }
        let snap = db.snapshot();
        let layers: HashMap<_, _> = snap
            .layer_metadata()
            .iter()
            .map(|l| (l.layer_id, &l.name))
            .collect();
        let names: HashMap<_, _> = snap
            .name_records()
            .iter()
            .filter(|n| n.owner_type == OwnerType::InstanceBBox as u8)
            .filter_map(|n| Some((n.owner_id, snap.owner_name(n)?)))
            .collect();
        let mut by_path = BTreeMap::new();
        for details in [false, true] {
            let flat = (0..snap.shapes().len()).map(PrimitiveRef::FlatShape);
            let cells = snap.instances().iter().enumerate().flat_map(|(i, inst)| {
                let inst_idx = i as u32;
                let count = if details {
                    snap.master_geometries()[inst.master_id as usize].rect_count
                } else {
                    0
                };
                (!details)
                    .then_some(PrimitiveRef::InstanceBBox(inst_idx))
                    .into_iter()
                    .chain(
                        (0..count).map(move |local_rect_idx| PrimitiveRef::InstanceDetail {
                            inst_idx,
                            local_rect_idx,
                        }),
                    )
            });
            for (i, reference) in flat.chain(cells).enumerate() {
                if i % 16384 == 0 {
                    ensure!(alive(), "Seek superseded");
                }
                let resolved;
                let (owner, b, layer_id, placement) = match reference {
                    PrimitiveRef::FlatShape(index) => {
                        let s = &snap.shapes()[index];
                        if s.state != ShapeState::Alive as u8 {
                            continue;
                        }
                        let Some(owner) = db.owner_for_shape(s) else {
                            continue;
                        };
                        (owner, s.bbox, s.layer_id, None)
                    }
                    PrimitiveRef::InstanceBBox(idx)
                    | PrimitiveRef::InstanceDetail { inst_idx: idx, .. } => {
                        let inst = &snap.instances()[idx as usize];
                        if details && !by_path.contains_key(&inst.path0) {
                            continue;
                        }
                        let Some(p) = db.resolve_primitive(reference) else {
                            continue;
                        };
                        resolved = p;
                        (
                            &resolved.owner_ref,
                            resolved.bbox,
                            resolved.layer_id,
                            Some(inst),
                        )
                    }
                    _ => continue,
                };
                let bbox = [b.lx, b.ly, b.hx, b.hy].map(i64::from);
                if !details && owner.owner_type == OwnerType::InstanceBBox as u8 {
                    let info = db.owner_local_name(owner).and_then(OwnerLocalInfo::parse);
                    let Some(master) = placement
                        .and_then(|inst| {
                            snap.name_by_id(
                                snap.master_geometries()[inst.master_id as usize].name_id,
                            )
                        })
                        .or_else(|| info.as_ref()?.field("master"))
                    else {
                        continue;
                    };
                    let kind = if cat.macro_masters.contains(master) {
                        SpecialKind::Macro
                    } else if cat.io_masters.contains(master) {
                        SpecialKind::IoCell
                    } else {
                        continue;
                    };
                    let Some(name) = placement
                        .and_then(|inst| snap.name_by_id(inst.name_id))
                        .or_else(|| names.get(&owner.owner_id).copied())
                    else {
                        continue;
                    };
                    by_path.insert(
                        owner.path0,
                        (
                            name,
                            SpecialInstanceGeometry {
                                kind,
                                master: master.into(),
                                snapshot_bbox: bbox,
                                snapshot_orient: placement
                                    .and_then(|inst| {
                                        ["R0", "R90", "R180", "R270", "MX", "MY", "MX90", "MY90"]
                                            .get(inst.orient as usize)
                                            .map(|s| s.to_string())
                                    })
                                    .or_else(|| final_orients.get(name).cloned()),
                                shapes: Vec::new(),
                            },
                        ),
                    );
                } else if details
                    && matches!(
                        OwnerType::from_raw(owner.owner_type),
                        Some(OwnerType::Obs | OwnerType::InstancePinPortShape)
                    )
                    && layer_id != 0
                    && b.hx > b.lx
                    && b.hy > b.ly
                {
                    let Some((_, g)) = by_path.get_mut(&owner.path0) else {
                        continue;
                    };
                    let Some(layer) = layers.get(&layer_id) else {
                        continue;
                    };
                    let rel_bbox = std::array::from_fn(|i| bbox[i] - g.snapshot_bbox[i % 2]);
                    g.shapes.push(SpecialDetailShape {
                        rel_bbox,
                        layer_id,
                        layer_name: (*layer).clone(),
                        is_pin: owner.owner_type == OwnerType::InstancePinPortShape as u8,
                        area: (bbox[2] - bbox[0]) as u64 * (bbox[3] - bbox[1]) as u64,
                    });
                }
            }
        }
        for (_, (name, mut g)) in by_path {
            // In the 2D mesh draw obstruction bodies first, then their visible ports.
            g.shapes.sort_by_key(|s| (s.is_pin, s.layer_id));
            if cat.templates.get(&g.master).is_none_or(|old| {
                !old.snapshot_orient
                    .as_deref()
                    .is_some_and(|s| s.eq_ignore_ascii_case("R0"))
                    && g.snapshot_orient
                        .as_deref()
                        .is_some_and(|s| s.eq_ignore_ascii_case("R0"))
            }) {
                cat.templates.insert(g.master.clone(), g.clone());
            }
            cat.instances.insert(name.into(), g);
        }
        Ok(cat)
    }
    pub fn resolve_shapes<'a>(
        &'a self,
        object: &Object,
    ) -> Option<impl Iterator<Item = ([i64; 4], &'a SpecialDetailShape)> + 'a> {
        let g = self
            .instances
            .get(&object.name)
            .filter(|g| g.master == object.master)
            .or_else(|| self.templates.get(&object.master))?;
        // An explicit macro classification takes precedence over an old pad template.
        if g.kind == SpecialKind::IoCell && object.kind == "macro" {
            return None;
        }
        let [x, y, hx, hy] = object.bbox;
        let cur = (hx.checked_sub(x)?, hy.checked_sub(y)?);
        let [sx, sy, shx, shy] = g.snapshot_bbox;
        let snap = (shx - sx, shy - sy);
        let from = g.snapshot_orient.as_deref();
        let to = object.orient.as_ref().map(orientation);
        let transform =
            if cur == snap && (from.is_none() || to.is_none() || from?.eq_ignore_ascii_case(to?)) {
                None
            } else {
                let parse = |s: &str| {
                    D4::ALL
                        .into_iter()
                        .find(|d| d.as_str().eq_ignore_ascii_case(s))
                };
                let from = parse(from?)?;
                let to = parse(to?)?;
                let (w, h) = from.bbox_size(snap.0, snap.1);
                if to.bbox_size(w, h) != cur {
                    return None;
                }
                Some((from, to))
            };
        Some(g.shapes.iter().filter_map(move |s| {
            let mut b = s.rel_bbox;
            if let Some((from, to)) = transform {
                // Center on the snapshot bbox before composing inverse and forward D4.
                // Snapshot coordinates are i32, so half-DBU centers are exact in f64.
                let point = |x: i64, y: i64| {
                    let p = to.orient_point(from.inverse_point([
                        x as f64 - snap.0 as f64 * 0.5,
                        y as f64 - snap.1 as f64 * 0.5,
                    ]));
                    [
                        (p[0] + cur.0 as f64 * 0.5) as i64,
                        (p[1] + cur.1 as f64 * 0.5) as i64,
                    ]
                };
                let a = point(b[0], b[1]);
                let c = point(b[2], b[3]);
                b = [
                    a[0].min(c[0]),
                    a[1].min(c[1]),
                    a[0].max(c[0]),
                    a[1].max(c[1]),
                ];
            }
            Some((
                [
                    x.checked_add(b[0])?,
                    y.checked_add(b[1])?,
                    x.checked_add(b[2])?,
                    y.checked_add(b[3])?,
                ],
                s,
            ))
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn placed_detail_uses_snapshot_inverse_then_current_orientation() {
        let mut catalog = MacroIoCatalog::default();
        let g = SpecialInstanceGeometry {
            kind: SpecialKind::Macro,
            master: "RAM".into(),
            snapshot_bbox: [10, 20, 30, 30],
            snapshot_orient: Some("r0".into()),
            shapes: vec![SpecialDetailShape {
                layer_id: 1,
                layer_name: "M1".into(),
                area: 12,
                is_pin: false,
                rel_bbox: [2, 1, 6, 4],
            }],
        };
        catalog.instances.insert("U".into(), g.clone());
        catalog.templates.insert("RAM".into(), g);
        let object = |name: &str,
                      master: &str,
                      w: i64,
                      h: i64,
                      orient: serde_json::Value|
         -> Object {
            serde_json::from_value(json!({"kind":"macro","name":name,"master":master,"bbox":[100,200,100+w,200+h],"orient":orient})).unwrap()
        };
        for name in ["U", "new"] {
            for (orient, w, h, expected) in [
                ("R0", 20, 10, [102, 201, 106, 204]),
                ("r90", 10, 20, [106, 202, 109, 206]),
                ("R180", 20, 10, [114, 206, 118, 209]),
                ("R270", 10, 20, [101, 214, 104, 218]),
                ("MX", 20, 10, [102, 206, 106, 209]),
                ("MY", 20, 10, [114, 201, 118, 204]),
                ("MX90", 10, 20, [101, 202, 104, 206]),
                ("MY90", 10, 20, [106, 214, 109, 218]),
            ] {
                let o = object(name, "RAM", w, h, json!(orient));
                assert_eq!(
                    catalog.resolve_shapes(&o).unwrap().next().unwrap().0,
                    expected
                );
            }
        }
        for o in [
            object("U", "RAM", 21, 10, json!("R0")),
            object("U", "RAM", 10, 20, json!(null)),
            object("U", "RAM", 20, 10, json!("mystery")),
            object("U", "OTHER", 20, 10, json!("R0")),
        ] {
            assert!(catalog.resolve_shapes(&o).is_none());
        }
        let g = catalog.instances.get_mut("U").unwrap();
        g.snapshot_bbox = [0, 0, 10, 20];
        g.snapshot_orient = Some("R90".into());
        g.shapes[0].rel_bbox = [6, 2, 9, 6];
        assert_eq!(
            catalog
                .resolve_shapes(&object("U", "RAM", 20, 10, json!(1)))
                .unwrap()
                .next()
                .unwrap()
                .0,
            [102, 201, 106, 204]
        );
    }
}
