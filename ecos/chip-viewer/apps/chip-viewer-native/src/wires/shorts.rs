use super::*;
use chip_view_db::{ChipViewDb, ShapeGeometry};
use chipgeom_format::{OwnerType, Rect32};

type LayerFootprints<'a> = BTreeMap<&'a str, Vec<(&'a str, [i32; 4])>>;

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct LocalShort {
    pub layer: String,
    pub net: String,
    pub other_net: String,
    pub bbox: [i32; 4],
}

impl WireEditState {
    /// Sweep by left edge within each layer, caching the result until the next edit.
    pub fn local_shorts(&self, db: Option<&ChipViewDb>) -> &[LocalShort] {
        self.shorts.get_or_init(|| {
            let mut layers: LayerFootprints<'_> = BTreeMap::new();
            for wire in self.overlay_wires.values() {
                layers
                    .entry(&wire.layer)
                    .or_default()
                    .extend(wire.rects().map(|r| (wire.net.as_str(), r)));
            }
            for via in self.overlay_vias.values() {
                if let Some(db) = db {
                    let metals = db.snapshot().layer_metadata();
                    let order =
                        |name: &str| metals.iter().find(|l| l.name == name).map(|l| l.order);
                    if let (Some(bottom), Some(top)) =
                        (order(&via.from_layer), order(&via.to_layer))
                    {
                        let span = bottom.min(top)..=bottom.max(top);
                        for layer in metals.iter().filter(|l| {
                            span.contains(&l.order) && l.layer_type.eq_ignore_ascii_case("routing")
                        }) {
                            layers
                                .entry(&layer.name)
                                .or_default()
                                .push((&via.net, via.bbox()));
                        }
                        continue;
                    }
                }
                for layer in [&via.from_layer, &via.to_layer] {
                    if !layer.is_empty() {
                        layers
                            .entry(layer)
                            .or_default()
                            .push((&via.net, via.bbox()));
                    }
                }
            }
            let mut warnings = BTreeSet::new();
            for (layer, mut records) in layers {
                if let Some((db, metadata)) = db.and_then(|db| {
                    db.snapshot()
                        .layer_metadata()
                        .iter()
                        .find(|l| l.name == layer)
                        .map(|l| (db, l))
                }) {
                    self.snapshot_shorts(db, metadata.layer_id, layer, &records, &mut warnings);
                }
                records.sort_unstable_by_key(|(_, rect)| rect[0]);
                for (index, (a_net, a)) in records.iter().enumerate() {
                    for (b_net, b) in &records[index + 1..] {
                        if b[0] > a[2] {
                            break;
                        }
                        if a_net == b_net || a[1] > b[3] || b[1] > a[3] {
                            continue;
                        }
                        warnings.insert(overlap(layer, a_net, b_net, *a, *b));
                    }
                }
            }
            warnings.into_iter().collect()
        })
    }

    fn snapshot_shorts(
        &self,
        db: &ChipViewDb,
        id: u16,
        layer: &str,
        records: &[(&str, [i32; 4])],
        warnings: &mut BTreeSet<LocalShort>,
    ) {
        for &(net, rect) in records {
            let [lx, ly, hx, hy] = rect;
            for primitive in db.query_layer_primitives(
                id,
                Rect32 { lx, ly, hx, hy },
                chip_view_db::PrimitiveDetailMode::FullDetail,
            ) {
                if self.suppressed_shapes.contains(&primitive.shape_id) {
                    continue;
                }
                if !matches!(
                    primitive.owner_type,
                    OwnerType::NetWireSegment | OwnerType::SpecialWireSegment | OwnerType::Via
                ) {
                    continue;
                }
                let Some(other) = db
                    .owner_name(&primitive.owner_ref)
                    .filter(|v| !v.is_empty() && *v != net)
                else {
                    continue;
                };
                // A diagonal centerline's AABB overestimates its conductive area.
                // Leave those uncommon cases to the geometry engine during Verify.
                if matches!(primitive.geometry,ShapeGeometry::Line(l) if l.begin.x!=l.end.x && l.begin.y!=l.end.y)
                {
                    continue;
                }
                let b = primitive.bbox;
                warnings.insert(overlap(layer, net, other, rect, [b.lx, b.ly, b.hx, b.hy]));
            }
        }
    }
}
fn overlap(layer: &str, net: &str, other: &str, a: [i32; 4], b: [i32; 4]) -> LocalShort {
    LocalShort {
        layer: layer.to_owned(),
        net: net.min(other).to_owned(),
        other_net: net.max(other).to_owned(),
        bbox: [
            a[0].max(b[0]),
            a[1].max(b[1]),
            a[2].min(b[2]),
            a[3].min(b[3]),
        ],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_snapshot_via_parts_participate_in_short_detection() {
        crate::v2_fixture::pair(|_v1, db| {
            let mut state = WireEditState::default();
            state.add_wire(OverlayWire {
                domain: "net".into(),
                net: "other".into(),
                layer: "M1".into(),
                status: "routed".into(),
                width: 20,
                points: vec![[480, 400], [520, 400]],
            });
            let shorts = state.local_shorts(Some(&db));
            assert!(
                shorts.iter().any(|short| {
                    short.layer == "M1" && short.net == "data" && short.other_net == "other"
                }),
                "expanded v2 via enclosure must collide with an edited wire"
            );
        });
    }
}
