use std::collections::BTreeMap;

use super::*;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum LayerKey {
    Name(String),
    Index(LayerId),
}

impl LayerKey {
    pub(super) fn new(id: LayerId, name: &str) -> Self {
        let name = name.trim();
        if name.is_empty() {
            Self::Index(id)
        } else {
            Self::Name(name.to_ascii_lowercase())
        }
    }

    pub(super) fn label(&self) -> String {
        match self {
            Self::Name(name) => name.clone(),
            Self::Index(id) => format!("Layer {id}"),
        }
    }
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
struct GeometryKey {
    kind: u8,
    coordinates: [i32; 5],
}

impl GeometryKey {
    fn new(kind: u8, geometry: ShapeGeometry) -> Self {
        let coordinates = match geometry {
            ShapeGeometry::Rect(rect) => {
                let rect = normalize_rect(rect);
                [rect.lx, rect.ly, rect.hx, rect.hy, 0]
            }
            ShapeGeometry::Line(line) => {
                let a = (line.begin.x, line.begin.y);
                let b = (line.end.x, line.end.y);
                let (begin, end) = (a.min(b), a.max(b));
                [begin.0, begin.1, end.0, end.1, line.width]
            }
            ShapeGeometry::Point(point) => [point.point.x, point.point.y, 0, 0, 0],
        };
        Self { kind, coordinates }
    }
}

pub(super) fn normalize_rect(rect: Rect32) -> Rect32 {
    Rect32 {
        lx: rect.lx.min(rect.hx),
        ly: rect.ly.min(rect.hy),
        hx: rect.lx.max(rect.hx),
        hy: rect.ly.max(rect.hy),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Change {
    Added,
    Removed,
    Unchanged,
}

#[derive(Clone, Copy)]
pub(super) struct DiffShape {
    pub(super) bbox: Rect32,
    pub(super) geometry: ShapeGeometry,
    pub(super) change: Change,
}

#[derive(Default)]
pub(super) struct Counts {
    pub(super) added: usize,
    pub(super) removed: usize,
    pub(super) unchanged: usize,
}

impl Counts {
    fn add(&mut self, change: Change, count: usize) {
        match change {
            Change::Added => self.added += count,
            Change::Removed => self.removed += count,
            Change::Unchanged => self.unchanged += count,
        }
    }
}

#[derive(Default)]
pub(super) struct DiffResult {
    pub(super) layers: BTreeMap<LayerKey, Counts>,
    pub(super) totals: Counts,
    pub(super) shapes: Vec<DiffShape>,
    pub(super) truncated: bool,
}

impl DiffResult {
    fn push(&mut self, layer: &LayerKey, record: &Bucket, change: Change, count: usize) {
        if count == 0 {
            return;
        }
        self.totals.add(change, count);
        self.layers
            .entry(layer.clone())
            .or_default()
            .add(change, count);
        self.shapes.push(DiffShape {
            bbox: record.bbox,
            geometry: record.geometry,
            change,
        });
    }
}

struct Bucket {
    bbox: Rect32,
    geometry: ShapeGeometry,
    count: usize,
}

type Side = BTreeMap<(LayerKey, GeometryKey), Bucket>;

pub(super) type QueryLayers = Vec<(LayerKey, LayerId)>;

fn collect(db: &ChipViewDb, layers: &QueryLayers, viewport: Rect32, limit: usize) -> (Side, bool) {
    let mut side = Side::new();
    let mut remaining = limit;
    for (layer, id) in layers {
        for shape in db.query_layer_intersect_bounded(*id, viewport, remaining + 1) {
            if remaining == 0 {
                return (side, true);
            }
            remaining -= 1;
            let geometry = match db.shape_geometry(shape) {
                ShapeGeometry::Rect(rect) => ShapeGeometry::Rect(normalize_rect(rect)),
                other => other,
            };
            let key = GeometryKey::new(shape.kind, geometry);
            side.entry((layer.clone(), key))
                .or_insert(Bucket {
                    bbox: normalize_rect(shape.bbox),
                    geometry,
                    count: 0,
                })
                .count += 1;
        }
    }
    (side, false)
}

fn compare_sides(
    (current, current_truncated): (Side, bool),
    (mut baseline, baseline_truncated): (Side, bool),
) -> DiffResult {
    let mut result = DiffResult {
        truncated: current_truncated || baseline_truncated,
        ..Default::default()
    };
    for ((layer, key), added) in current {
        let entry = (layer, key);
        let removed = baseline.remove(&entry);
        let common = removed.as_ref().map_or(0, |old| old.count.min(added.count));
        result.push(&entry.0, &added, Change::Unchanged, common);
        // An unseen record could still match this key on the truncated side.
        if !baseline_truncated {
            result.push(&entry.0, &added, Change::Added, added.count - common);
        }
        if let Some(removed) = removed.filter(|_| !current_truncated) {
            result.push(&entry.0, &removed, Change::Removed, removed.count - common);
        }
    }
    if !current_truncated {
        for ((layer, _), removed) in baseline {
            result.push(&layer, &removed, Change::Removed, removed.count);
        }
    }
    result
}

/// Computes a canonical primitive multiset diff in the viewport. Each
/// canonical layer name (or layer ID when unnamed) groups normalized
/// rectangles, points, and direction-invariant lines with their widths.
/// Duplicate primitives contribute to the counts independently.
pub(super) fn compare(
    current: &ChipViewDb,
    baseline: &ChipViewDb,
    current_layers: &QueryLayers,
    baseline_layers: &QueryLayers,
    viewport: Rect32,
) -> DiffResult {
    const MAX_SHAPES_PER_SIDE: usize = 20_000;
    compare_sides(
        collect(current, current_layers, viewport, MAX_SHAPES_PER_SIDE),
        collect(baseline, baseline_layers, viewport, MAX_SHAPES_PER_SIDE),
    )
}

#[cfg(test)]
#[path = "geometry_tests.rs"]
mod tests;

pub(super) fn match_layers(
    mut current: QueryLayers,
    baseline: &QueryLayers,
    visible: &[LayerId],
    solo: Option<&LayerKey>,
) -> (QueryLayers, QueryLayers) {
    let indexed: BTreeMap<_, _> = current.iter().map(|(key, id)| (*id, key.clone())).collect();
    let named: BTreeMap<_, _> = current.iter().map(|(key, id)| (key.clone(), *id)).collect();
    let mut baseline_matches = Vec::new();
    for (key, id) in baseline {
        let canonical = if let Some(current_id) = named.get(key) {
            (key.clone(), Some(*current_id))
        } else if let Some(current_key) = indexed.get(id).filter(|current_key| {
            matches!(key, LayerKey::Index(_)) || matches!(current_key, LayerKey::Index(_))
        }) {
            // A missing name may use the matching index, unless the named
            // layer has already been paired via its name on a different ID.
            let named_match = baseline
                .iter()
                .any(|(baseline_key, _)| baseline_key == current_key);
            if named_match {
                (key.clone(), None)
            } else {
                (current_key.clone(), Some(*id))
            }
        } else {
            (key.clone(), None)
        };
        if solo.is_none_or(|value| *value == canonical.0)
            && canonical.1.is_none_or(|id| visible.contains(&id))
        {
            baseline_matches.push((canonical.0, *id));
        }
    }
    current.retain(|(key, id)| visible.contains(id) && solo.is_none_or(|value| value == key));
    (current, baseline_matches)
}
