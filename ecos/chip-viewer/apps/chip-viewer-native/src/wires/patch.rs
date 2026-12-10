//! Derive canonical operations from differences against the opened snapshot.
use super::*;
use serde_json::{json, Value};

impl OverlayWire {
    fn add_op(&self) -> Value {
        let mut op = json!({"op":"add_wire","domain":self.domain,"net":self.net,"layer":self.layer,"points":self.points,"status":self.status});
        if self.domain == "pdn" {
            op["width"] = json!(self.width);
        }
        op
    }
    fn bbox(&self) -> [i32; 4] {
        self.rects()
            .reduce(|a, b| {
                [
                    a[0].min(b[0]),
                    a[1].min(b[1]),
                    a[2].max(b[2]),
                    a[3].max(b[3]),
                ]
            })
            .unwrap_or_default()
    }
}
impl OverlayVia {
    fn add_op(&self) -> Value {
        let mut op = json!({"op":"add_via","domain":self.domain,"net":self.net,"at":self.at,"rows":self.rows,"cols":self.cols,"status":self.status});
        if self.via_master.is_empty() {
            op["from_layer"] = json!(self.from_layer);
            op["to_layer"] = json!(self.to_layer);
        } else {
            op["via_master"] = json!(self.via_master);
        }
        op
    }
}

fn status(
    ops: &mut Vec<(Value, [i32; 4])>,
    domain: &str,
    target: &Target,
    before: &str,
    after: &str,
) {
    if before != after {
        ops.push((
            json!({"op":"set_status","domain":domain,"target":target,"status":after}),
            target.bbox,
        ));
    }
}

fn diff_wire(
    ops: &mut Vec<(Value, [i32; 4])>,
    target: &Target,
    before: &OverlayWire,
    after: Option<&OverlayWire>,
) {
    let remove = json!({"op":"remove_wire","domain":before.domain,"target":target});
    let Some(after) = after else {
        ops.push((remove, target.bbox));
        return;
    };
    if before.domain != after.domain
        || before.net != after.net
        || before.layer != after.layer
        || after.points.len() != 2
    {
        ops.push((remove, target.bbox));
        ops.push((after.add_op(), after.bbox()));
        return;
    }
    status(ops, &before.domain, target, &before.status, &after.status);
    if before.width == after.width && before.points == after.points {
        return;
    }
    let translation = before
        .points
        .first()
        .zip(after.points.first())
        .map(|(a, b)| {
            [
                i64::from(b[0]) - i64::from(a[0]),
                i64::from(b[1]) - i64::from(a[1]),
            ]
        });
    let op = if let Some([dx, dy]) = translation.filter(|delta| {
        before.width == after.width
            && before.points.len() == after.points.len()
            && before.points.iter().zip(&after.points).all(|(a, b)| {
                i64::from(a[0]) + delta[0] == i64::from(b[0])
                    && i64::from(a[1]) + delta[1] == i64::from(b[1])
            })
    }) {
        json!({"op":"move_wire","domain":before.domain,"target":target,"dx":dx,"dy":dy})
    } else {
        let mut op = json!({"op":"resize_wire","domain":before.domain,"target":target,"new_points":after.points});
        if before.width != after.width && after.domain == "pdn" {
            op["new_width"] = json!(after.width);
        }
        op
    };
    ops.push((op, after.bbox()));
}
fn diff_via(
    ops: &mut Vec<(Value, [i32; 4])>,
    target: &Target,
    before: &OverlayVia,
    after: Option<&OverlayVia>,
) {
    let remove = json!({"op":"remove_via","domain":before.domain,"target":target});
    let Some(after) = after else {
        ops.push((remove, target.bbox));
        return;
    };
    if before.domain != after.domain
        || before.net != after.net
        || before.via_master != after.via_master
        || before.from_layer != after.from_layer
        || before.to_layer != after.to_layer
        || before.rows != after.rows
        || before.cols != after.cols
    {
        ops.push((remove, target.bbox));
        ops.push((after.add_op(), after.bbox()));
        return;
    }
    status(ops, &before.domain, target, &before.status, &after.status);
    if before.at != after.at {
        ops.push((
            json!({"op":"move_via","domain":before.domain,"target":target,"at":after.at}),
            after.bbox(),
        ));
    }
}

impl WireEditState {
    fn operations(&self) -> Vec<(Value, [i32; 4])> {
        let mut ops = Vec::new();
        for (&id, (target, item)) in &self.originals {
            if !self.suppressed_shapes.contains(&target.shape_id) {
                continue;
            }
            match item {
                Item::Wire(w) => diff_wire(&mut ops, target, w, self.overlay_wires.get(&id)),
                Item::Via(v) => diff_via(&mut ops, target, v, self.overlay_vias.get(&id)),
            }
        }
        for (id, w) in &self.overlay_wires {
            if !self.originals.contains_key(id) {
                ops.push((w.add_op(), w.bbox()));
            }
        }
        for (id, v) in &self.overlay_vias {
            if !self.originals.contains_key(id) {
                ops.push((v.add_op(), v.bbox()));
            }
        }
        ops
    }
    pub fn build_patch(&self, step: &str, dbu_per_micron: u32) -> Value {
        let mut patch = json!({"schema_version":1,"units":"dbu","ops":self.operations().into_iter().map(|(op,_)|op).collect::<Vec<_>>()});
        if !step.is_empty() {
            patch["step"] = json!(step);
        }
        if dbu_per_micron != 0 {
            patch["dbu_per_micron"] = json!(dbu_per_micron);
        }
        patch
    }
    pub fn preview_bounds(&self) -> Vec<[i32; 4]> {
        self.operations()
            .into_iter()
            .map(|(_, bbox)| bbox)
            .collect()
    }
    pub fn render_preview_script(&self, step: &str) -> String {
        self.operations()
            .into_iter()
            .map(|(op, _)| {
                let mut words = vec![
                    "exec".to_string(),
                    "ecc".to_string(),
                    "edit".into(),
                    op["domain"].as_str().unwrap().into(),
                    op["op"].as_str().unwrap().replace('_', "-"),
                ];
                if !step.is_empty() {
                    words.extend(["--step".into(), tcl_word(step)]);
                }
                words.extend(["--units".into(), "dbu".into()]);
                let mut fields = BTreeMap::new();
                for (key, value) in op.as_object().unwrap() {
                    match key.as_str() {
                        "op" | "domain" => {}
                        "target" => fields.extend(value.as_object().unwrap()),
                        _ => {
                            fields.insert(key, value);
                        }
                    }
                }
                for (key, value) in fields {
                    push_flag(&mut words, key, value);
                }
                words.join(" ")
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
}
fn push_flag(words: &mut Vec<String>, key: &str, value: &Value) {
    words.push(format!("--{}", key.replace('_', "-")));
    let text = match value {
        Value::String(s) => s.to_owned(),
        Value::Array(items) if matches!(key, "points" | "new_points") => items
            .iter()
            .map(|p| {
                p.as_array()
                    .unwrap()
                    .iter()
                    .map(Value::to_string)
                    .collect::<Vec<_>>()
                    .join(",")
            })
            .collect::<Vec<_>>()
            .join(" "),
        Value::Array(items) => items
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join(","),
        _ => value.to_string(),
    };
    words.push(tcl_word(&text));
}
fn tcl_word(input: &str) -> String {
    if !input.is_empty()
        && input
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || "_.,+:/-".contains(ch))
    {
        return input.to_owned();
    }
    let mut word = String::from("\"");
    for ch in input.chars() {
        match ch {
            '\n' => word.push_str("\\n"),
            '\r' => word.push_str("\\r"),
            '\\' | '$' | '"' | '[' | ']' => {
                word.push('\\');
                word.push(ch);
            }
            _ => word.push(ch),
        }
    }
    word.push('"');
    word
}
