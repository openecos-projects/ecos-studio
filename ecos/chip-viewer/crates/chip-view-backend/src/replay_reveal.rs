//! Derives display transitions from two immutable captured scenes.
use super::replay_frames::{match_replay_routes, ReplayRouteShapeKey};
use chipgeom_format::replay::{Frame, Object, Scene};
use std::{collections::BTreeMap, sync::Arc};

#[derive(Clone, Copy)]
pub enum RevealPattern {
    ByType,
    FillerRows,
    Reroute,
}

pub fn is_reroute_pass(frame: &Frame) -> bool {
    frame.phase == "detailed_route_iteration"
        && frame
            .metrics
            .get("iteration")
            .and_then(serde_json::Value::as_u64)
            .is_some_and(|n| n >= 2)
}

pub fn reveal_pattern(
    before: &Scene,
    after: &Scene,
    frames: &[Frame],
    filler: bool,
) -> Option<RevealPattern> {
    let last = after.revision?;
    let first = match before.revision {
        Some(revision) => revision.checked_add(1)?,
        None => 0,
    };
    if filler {
        let batch = frames.get(first..=last).filter(|batch| !batch.is_empty())?;
        return batch
            .iter()
            .all(|frame| {
                frame.phase == "filler_row"
                    && frame.subflow == batch[0].subflow
                    && frame.state_domain != "native_input"
            })
            .then_some(RevealPattern::FillerRows);
    }
    let frame = frames.get(last)?;
    if first != last || frame.state_domain == "native_input" {
        return None;
    }
    Some(if is_reroute_pass(frame) {
        RevealPattern::Reroute
    } else {
        RevealPattern::ByType
    })
}

pub struct ReplayRevealPlan<'a> {
    pub groups: Vec<(String, Vec<&'a str>)>,
    pub ghosts: Vec<Arc<Object>>,
}

pub fn plan_replay_reveal<'a>(
    before: &Scene,
    after: &'a Scene,
    pattern: RevealPattern,
    current: &dyn Fn() -> bool,
) -> Option<ReplayRevealPlan<'a>> {
    let (matched_before, matched_after) = if matches!(pattern, RevealPattern::Reroute) {
        let old_routes = changed_routes(before, after, current)?;
        let new_routes = changed_routes(after, before, current)?;
        let matches = match_replay_routes(&old_routes, &new_routes);
        (matches.before, matches.after)
    } else {
        (Vec::new(), Vec::new())
    };
    let mut matched_before = matched_before.into_iter().peekable();
    let mut matched_after = matched_after.into_iter().peekable();
    let mut ghosts = Vec::new();
    for (slot, (id, old)) in before.objects.iter().enumerate() {
        if slot % 1024 == 0 && !current() {
            return None;
        }
        if !matches!(
            old.kind.as_str(),
            "route_congestion" | "route_violation" | "route_region"
        ) && after.objects.get(id) != Some(old)
            && matched_before.next_if_eq(&slot).is_none()
        {
            ghosts.push(old.clone());
        }
    }
    let mut groups: BTreeMap<(u8, u32, String), Vec<(&String, &Object)>> = BTreeMap::new();
    for (slot, (id, object)) in after.objects.iter().enumerate() {
        if slot % 1024 == 0 && !current() {
            return None;
        }
        if before.objects.get(id) == Some(object) || matched_after.next_if_eq(&slot).is_some() {
            continue;
        }
        let Some(mut key) = group(object) else {
            continue;
        };
        if matches!(pattern, RevealPattern::FillerRows)
            && matches!(object.kind.as_str(), "instance" | "macro")
        {
            key = (6, 0, "Filler cells".into());
        }
        groups.entry(key).or_default().push((id, object));
    }
    let mut ordered = Vec::with_capacity(groups.len());
    for ((_, _, name), mut objects) in groups {
        if !current() {
            return None;
        }
        objects.sort_by_key(|(id, object)| {
            let [x, y, ..] = object.bbox;
            match pattern {
                RevealPattern::ByType | RevealPattern::Reroute => (x, y, 0, *id),
                RevealPattern::FillerRows => (x.saturating_add(y), y, x, *id),
            }
        });
        ordered.push((
            name,
            objects.into_iter().map(|(id, _)| id.as_str()).collect(),
        ));
    }
    current().then_some(ReplayRevealPlan {
        groups: ordered,
        ghosts,
    })
}

fn changed_routes<'a>(
    scene: &'a Scene,
    other: &Scene,
    current: &dyn Fn() -> bool,
) -> Option<Vec<ReplayRouteShapeKey<'a>>> {
    let mut routes = Vec::new();
    for (slot, (id, object)) in scene.objects.iter().enumerate() {
        if slot % 1024 == 0 && !current() {
            return None;
        }
        if matches!(
            object.kind.as_str(),
            "wire" | "via" | "route" | "route_patch"
        ) && other.objects.get(id) != Some(object)
        {
            routes.push(ReplayRouteShapeKey {
                kind: &object.kind,
                layer: &object.layer,
                net: &object.name,
                bounds: object.bbox,
                slot,
            });
        }
    }
    current().then_some(routes)
}

pub fn group(object: &Object) -> Option<(u8, u32, String)> {
    if matches!(
        object.kind.as_str(),
        "route_congestion" | "route_violation" | "route_region"
    ) {
        return None;
    }
    let (rank, name) = match object.kind.as_str() {
        "die" => (0, "Die boundary".into()),
        "core" => (1, "Core boundary".into()),
        "row" => (2, "Placement rows".into()),
        "track_grid" => (3, "Routing tracks".into()),
        "pin" => (4, "IO pins".into()),
        "halo" => (5, "Macro halos".into()),
        "instance" | "macro" => (6, format!("Cells · {}", object.master)),
        "pdn" | "wire" | "via" | "route" | "route_patch" | "guide" => (
            7,
            if object.kind == "pdn" && object.layer.is_empty() {
                "PDN · connections".into()
            } else if object.kind == "pdn" {
                format!("PDN · {}", object.layer)
            } else {
                format!("{} · {}", object.kind, object.layer)
            },
        ),
        _ => (8, format!("{} · {}", object.kind, object.layer)),
    };
    let layer = if rank == 7 {
        numeric_layer(&object.layer)
    } else {
        0
    };
    Some((rank, layer, name))
}

fn numeric_layer(layer: &str) -> u32 {
    let suffix = layer
        .chars()
        .rev()
        .take_while(|character| character.is_ascii_digit())
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<String>();
    suffix.parse().unwrap_or(u32::MAX)
}
