use crate::bridge::ReplaySceneObject;
use chipgeom_format::replay::{Object, Orientation};
use serde_json::json;
use std::{collections::BTreeMap, sync::Arc};

pub type ReplaySceneObjects = Arc<BTreeMap<String, Arc<Object>>>;

pub(crate) fn into_objects(records: Vec<ReplaySceneObject>) -> ReplaySceneObjects {
    Arc::new(
        records
            .into_iter()
            .map(|record| {
                let mut attributes = BTreeMap::new();
                if record.attribute_mask & 1 != 0 {
                    attributes.insert("placed".into(), record.placed.into());
                }
                if record.attribute_mask & 2 != 0 {
                    attributes.insert("fixed".into(), record.fixed.into());
                }
                if record.attribute_mask & 4 != 0 {
                    attributes.insert("net_kind".into(), record.net_kind.into());
                }
                if record.attribute_mask & 8 != 0 {
                    let pins = record
                        .pins
                        .into_iter()
                        .map(|pin| (pin.name, json!({"net": pin.net, "position": pin.position})))
                        .collect::<serde_json::Map<_, _>>();
                    attributes.insert("pins".into(), pins.into());
                }
                if record.attribute_mask & 16 != 0 {
                    attributes.insert(
                        "segment".into(),
                        json!({
                            "begin": record.segment_begin,
                            "end": record.segment_end,
                            "width": record.segment_width,
                        }),
                    );
                }
                if !record.polygon.is_empty() {
                    let points: Vec<_> = record.polygon.into_iter().map(|point| point.xy).collect();
                    attributes.insert("polygon".into(), json!(points));
                }
                (
                    record.key,
                    Arc::new(Object {
                        kind: record.kind,
                        bbox: record.bbox,
                        name: record.name,
                        layer: record.layer,
                        master: record.master,
                        orient: record
                            .has_orientation
                            .then_some(Orientation::Code(record.orientation)),
                        attributes,
                    }),
                )
            })
            .collect(),
    )
}
