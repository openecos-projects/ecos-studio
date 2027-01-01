use chipgeom_format::replay::{Delta, Object, Orientation};
use serde_json::Value;

pub(super) fn delta_bytes(delta: &Delta) -> usize {
    let strings = delta
        .remove
        .iter()
        .chain(delta.touched_add.iter())
        .chain(delta.deleted_remove.iter())
        .chain(delta.restored_add.iter())
        .chain(delta.restored_remove.iter())
        .chain(delta.touched.iter())
        .chain(delta.restored.iter())
        .map(|s| s.capacity() + 96)
        .sum::<usize>();
    let objects = delta
        .upsert
        .iter()
        .map(|(key, object)| (key, object.as_ref()))
        .chain(delta.deleted.iter())
        .chain(delta.deleted_add.iter())
        .map(|(key, object)| key.capacity() + object_bytes(object) + 128)
        .sum::<usize>();
    std::mem::size_of::<Delta>()
        + strings
        + objects
        + delta
            .translate
            .keys()
            .map(|id| id.capacity() + 128)
            .sum::<usize>()
}

fn object_bytes(object: &Object) -> usize {
    std::mem::size_of::<Object>()
        + object.name.capacity()
        + object.kind.capacity()
        + object.layer.capacity()
        + object.master.capacity()
        + match &object.orient {
            Some(Orientation::Name(s)) => s.capacity(),
            _ => 0,
        }
        + object
            .attributes
            .iter()
            .map(|(k, v)| k.capacity() + value_bytes(v) + 128)
            .sum::<usize>()
}
fn value_bytes(value: &Value) -> usize {
    std::mem::size_of::<Value>()
        + match value {
            Value::String(s) => s.capacity(),
            Value::Array(v) => {
                v.capacity() * std::mem::size_of::<Value>()
                    + v.iter().map(value_bytes).sum::<usize>()
            }
            Value::Object(o) => o
                .iter()
                .map(|(k, v)| k.capacity() + value_bytes(v) + 128)
                .sum::<usize>(),
            _ => 0,
        }
}
