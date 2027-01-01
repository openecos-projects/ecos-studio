//! Read-only counterpart of ECC signoff/report_extract.py's metric store.
use crate::replay::data::within;
use anyhow::{ensure, Context, Result};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fmt::Write as _,
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
};

const PROJECTION_RESULT_FIELDS: &[&str] = &[
    "state",
    "runtime",
    "peak memory (mb)",
    "checklist",
    "checklist_status",
    "resource_observation",
    "checklist_waiver",
    "skip_reason",
    "skipped_at",
    "failure",
    "notices",
    "active_generation_id",
    "manifest_sha256",
];
const PROJECTION_RUN_MARKERS: &[&str] = &["execution", "runtime_operation"];

fn is_valid_step_dir_name(name: &str) -> bool {
    !name.is_empty() && !matches!(name, "." | "..") && !name.contains(['/', '\\', ':', '\0'])
}

fn is_valid_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn validate_generation_pointer(stored: &Map<String, Value>) -> bool {
    let has_gen = stored.contains_key("active_generation_id");
    let has_sha = stored.contains_key("manifest_sha256");
    if !has_gen && !has_sha {
        return true;
    }
    if has_gen != has_sha {
        return false;
    }
    let valid_gen = stored
        .get("active_generation_id")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let valid_sha = stored
        .get("manifest_sha256")
        .and_then(Value::as_str)
        .is_some_and(is_valid_sha256_hex);
    valid_gen && valid_sha
}

fn write_py_json_string(out: &mut String, text: &str) {
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 || ((c as u32) >= 0x7f && (c as u32) <= 0xffff) => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c if (c as u32) > 0xffff => {
                let mut units = [0u16; 2];
                for unit in c.encode_utf16(&mut units) {
                    let _ = write!(out, "\\u{:04x}", unit);
                }
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn big_mul_add(limbs: &mut Vec<u32>, mul: u32, add: u32) {
    let mut carry = add as u64;
    for limb in limbs.iter_mut() {
        let cur = (*limb as u64) * (mul as u64) + carry;
        *limb = (cur % 1_000_000_000) as u32;
        carry = cur / 1_000_000_000;
    }
    while carry > 0 {
        limbs.push((carry % 1_000_000_000) as u32);
        carry /= 1_000_000_000;
    }
}

fn big_mul_pow(limbs: &mut Vec<u32>, base: u32, mut exp: u32) {
    let max_step = if base == 2 { 29 } else { 9 };
    while exp > 0 {
        let step = exp.min(max_step);
        big_mul_add(limbs, base.pow(step), 0);
        exp -= step;
    }
}

fn big_cmp(a: &[u32], b: &[u32]) -> std::cmp::Ordering {
    let a = &a[..a.iter().rposition(|&x| x != 0).map_or(0, |i| i + 1)];
    let b = &b[..b.iter().rposition(|&x| x != 0).map_or(0, |i| i + 1)];
    a.len()
        .cmp(&b.len())
        .then_with(|| a.iter().rev().cmp(b.iter().rev()))
}

fn cmp_f64_to_dec(x: f64, digits: &str, dec_exp: i32) -> std::cmp::Ordering {
    let bits = x.to_bits();
    let exp_bits = ((bits >> 52) & 0x7ff) as i32;
    let frac = bits & ((1u64 << 52) - 1);
    let (m, e2) = if exp_bits == 0 {
        (frac, -1074)
    } else {
        (frac | (1u64 << 52), exp_bits - 1075)
    };
    let mut lhs = vec![(m % 1_000_000_000) as u32, (m / 1_000_000_000) as u32];
    let mut rhs = vec![0u32];
    for b in digits.bytes() {
        big_mul_add(&mut rhs, 10, (b - b'0') as u32);
    }
    let p2 = e2 - dec_exp;
    if p2 >= 0 {
        big_mul_pow(&mut lhs, 2, p2 as u32);
    } else {
        big_mul_pow(&mut rhs, 2, (-p2) as u32);
    }
    if dec_exp >= 0 {
        big_mul_pow(&mut rhs, 5, dec_exp as u32);
    } else {
        big_mul_pow(&mut lhs, 5, (-dec_exp) as u32);
    }
    big_cmp(&lhs, &rhs)
}

fn format_py_float(n: f64) -> String {
    if n == 0.0 {
        return if n.is_sign_negative() {
            "-0.0".into()
        } else {
            "0.0".into()
        };
    }
    let sign = if n.is_sign_negative() { "-" } else { "" };
    let abs = n.abs();
    let sci = format!("{abs:e}");
    let (mantissa, exp_part) = sci.split_once('e').unwrap_or((&sci, "0"));
    let mut exp: i32 = exp_part.parse().unwrap_or(0);
    let mut digits = mantissa.replace('.', "");
    while digits.len() > 1 && digits.ends_with('0') {
        digits.pop();
    }
    // Python uses IEEE round-half-to-even for shortest repr; Rust flt2dec can round half up.
    if let Some(&last) = digits.as_bytes().last() {
        if (last - b'0') % 2 == 1 {
            let lsb_exp = exp - (digits.len() as i32 - 1);
            let try_delta: Option<i8> = match cmp_f64_to_dec(abs, &digits, lsb_exp) {
                std::cmp::Ordering::Less => Some(-1),
                std::cmp::Ordering::Greater => Some(1),
                std::cmp::Ordering::Equal => None,
            };
            if let Some(delta) = try_delta {
                let mut cand = digits.clone().into_bytes();
                let last_idx = cand.len() - 1;
                let can_step = if delta < 0 {
                    cand[last_idx] > b'0'
                } else {
                    cand[last_idx] < b'9'
                };
                if can_step {
                    cand[last_idx] = (cand[last_idx] as i8 + delta) as u8;
                    if let Ok(cand_str) = String::from_utf8(cand) {
                        let cand_sci = if cand_str.len() > 1 {
                            format!("{}.{}e{exp}", &cand_str[..1], &cand_str[1..])
                        } else {
                            format!("{cand_str}e{exp}")
                        };
                        if cand_sci.parse::<f64>().ok() == Some(abs) {
                            let mid = if delta < 0 {
                                format!("{cand_str}5")
                            } else {
                                format!("{digits}5")
                            };
                            let mid_ord = cmp_f64_to_dec(abs, &mid, lsb_exp - 1);
                            let prefer_cand = match delta {
                                -1 => !matches!(mid_ord, std::cmp::Ordering::Greater),
                                1 => !matches!(mid_ord, std::cmp::Ordering::Less),
                                _ => false,
                            };
                            if prefer_cand {
                                digits = cand_str;
                                while digits.len() > 1 && digits.ends_with('0') {
                                    digits.pop();
                                }
                                if digits == "0" {
                                    exp = 0;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if !(-4..16).contains(&exp) {
        let mant = if digits.len() > 1 {
            format!("{}.{}", &digits[..1], &digits[1..])
        } else {
            digits
        };
        let exp_sign = if exp >= 0 { '+' } else { '-' };
        return format!("{sign}{mant}e{exp_sign}{:02}", exp.unsigned_abs());
    }
    if exp < 0 {
        let zeros = "0".repeat((-exp - 1) as usize);
        return format!("{sign}0.{zeros}{digits}");
    }
    let int_digits = (exp + 1) as usize;
    if digits.len() <= int_digits {
        let zeros = "0".repeat(int_digits - digits.len());
        return format!("{sign}{digits}{zeros}.0");
    }
    format!("{sign}{}.{}", &digits[..int_digits], &digits[int_digits..])
}

fn write_py_json(out: &mut String, value: &Value) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                let _ = write!(out, "{i}");
            } else if let Some(u) = n.as_u64() {
                let _ = write!(out, "{u}");
            } else if let Some(f) = n.as_f64() {
                out.push_str(&format_py_float(f));
            } else {
                out.push_str(&n.to_string());
            }
        }
        Value::String(s) => write_py_json_string(out, s),
        Value::Array(items) => {
            out.push('[');
            for (idx, item) in items.iter().enumerate() {
                if idx > 0 {
                    out.push_str(", ");
                }
                write_py_json(out, item);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            let mut entries: Vec<_> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.cmp(b));
            for (idx, (k, v)) in entries.into_iter().enumerate() {
                if idx > 0 {
                    out.push_str(", ");
                }
                write_py_json_string(out, k);
                out.push_str(": ");
                write_py_json(out, v);
            }
            out.push('}');
        }
    }
}

pub(super) fn step_results_digest(steps: &[Value]) -> String {
    let mut payload = Vec::new();
    for step in steps {
        let Some(record) = step.as_object() else {
            continue;
        };
        let mut results = Map::new();
        for &field in PROJECTION_RESULT_FIELDS {
            if let Some(val) = record.get(field) {
                results.insert(field.to_owned(), val.clone());
            }
        }
        if let Some(info) = record.get("info").and_then(Value::as_object) {
            let mut markers = Map::new();
            for &marker in PROJECTION_RUN_MARKERS {
                if let Some(val) = info.get(marker) {
                    markers.insert(marker.to_owned(), val.clone());
                }
            }
            if !markers.is_empty() {
                results.insert("run_markers".to_owned(), Value::Object(markers));
            }
        }
        let dir = record
            .get("directory")
            .and_then(Value::as_str)
            .filter(|d| is_valid_step_dir_name(d))
            .map(|d| Value::String(d.to_owned()))
            .unwrap_or(Value::Null);
        payload.push(Value::Array(vec![
            record.get("name").cloned().unwrap_or(Value::Null),
            record.get("tool").cloned().unwrap_or(Value::Null),
            dir,
            Value::Object(results),
        ]));
    }
    let mut serialized = String::new();
    write_py_json(&mut serialized, &Value::Array(payload));
    let digest = Sha256::digest(serialized.as_bytes());
    let mut hex = String::with_capacity(7 + digest.len() * 2);
    hex.push_str("sha256:");
    for byte in digest {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

fn matches_step_projection(record: &Map<String, Value>, stored: &Map<String, Value>) -> bool {
    let version_ok = stored
        .get("schema_version")
        .and_then(Value::as_i64)
        .is_some_and(|v| v == 1);
    if !version_ok
        || stored.get("step") != record.get("name")
        || stored.get("tool") != record.get("tool")
    {
        return false;
    }
    if !validate_generation_pointer(stored) {
        return false;
    }
    if stored.get("state").and_then(Value::as_str) != Some("Success") {
        return true;
    }
    matches!(
        record.get("state").and_then(Value::as_str),
        Some("Ongoing") | Some("Success")
    )
}

fn replace_step_results(record: &mut Map<String, Value>, stored: &Map<String, Value>) {
    for &field in PROJECTION_RESULT_FIELDS {
        if matches!(field, "active_generation_id" | "manifest_sha256") {
            continue;
        }
        if let Some(val) = stored.get(field) {
            record.insert(field.to_owned(), val.clone());
        } else {
            record.remove(field);
        }
    }
    let stored_gen = stored
        .get("active_generation_id")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty());
    let stored_sha = stored
        .get("manifest_sha256")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty());
    if let (Some(gen_id), Some(sha)) = (stored_gen, stored_sha) {
        record.insert(
            "active_generation_id".to_owned(),
            Value::String(gen_id.to_owned()),
        );
        record.insert("manifest_sha256".to_owned(), Value::String(sha.to_owned()));
    } else {
        record.remove("active_generation_id");
        record.remove("manifest_sha256");
    }
    let present = stored.get("run_markers").and_then(Value::as_object);
    if !record.get("info").is_some_and(Value::is_object) {
        if present.is_none_or(Map::is_empty) {
            return;
        }
        record.insert("info".to_owned(), Value::Object(Map::new()));
    }
    if let Some(info) = record.get_mut("info").and_then(Value::as_object_mut) {
        for &marker in PROJECTION_RUN_MARKERS {
            if let Some(val) = present.and_then(|p| p.get(marker)) {
                info.insert(marker.to_owned(), val.clone());
            } else {
                info.remove(marker);
            }
        }
    }
}

fn read_json_nofollow(root: &Path, relative: &str) -> Option<Value> {
    let mut cur = root.to_path_buf();
    for component in Path::new(relative).components() {
        cur.push(component);
        let Ok(meta) = std::fs::symlink_metadata(&cur) else {
            return None;
        };
        if meta.file_type().is_symlink() {
            return None;
        }
    }
    let path = within(root, &cur).ok()?;
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(16 * 1024 * 1024 + 1)
        .read_to_string(&mut text)
        .ok()?;
    if text.len() > 16 * 1024 * 1024 {
        return None;
    }
    serde_json::from_str(&text).ok()
}

/// Mirror ECC `apply_step_results`: reconcile per-step `state.json` projections
/// onto a cloned flow document when `step_results_digest` matches.
pub(super) fn reconcile_flow(root: &Path, flow: &Value) -> (Value, Vec<PathBuf>) {
    let mut paths = Vec::new();
    let Some(steps) = flow.get("steps").and_then(Value::as_array) else {
        return (flow.clone(), paths);
    };
    let digest_matches = flow
        .get("step_results_digest")
        .and_then(Value::as_str)
        .is_some_and(|recorded| recorded == step_results_digest(steps));
    if !digest_matches {
        return (flow.clone(), paths);
    }
    let mut reconciled = flow.clone();
    if let Some(out_steps) = reconciled.get_mut("steps").and_then(Value::as_array_mut) {
        for step in out_steps {
            let Some(record) = step.as_object_mut() else {
                continue;
            };
            let Some(dir) = record
                .get("directory")
                .and_then(Value::as_str)
                .filter(|d| is_valid_step_dir_name(d))
                .map(str::to_owned)
            else {
                continue;
            };
            let rel = format!("{dir}/state.json");
            paths.push(root.join(&rel));
            let Some(Value::Object(stored)) = read_json_nofollow(root, &rel) else {
                continue;
            };
            if matches_step_projection(record, &stored) {
                replace_step_results(record, &stored);
            }
        }
    }
    (reconciled, paths)
}

static RULES: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("signoff_metric_rules.json"))
        .expect("static signoff metric rules")
});
pub(super) fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
pub(super) fn number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str()?.replace(',', "").trim().parse().ok())
        .or_else(|| v.as_object().and_then(|o| o.get("value")).and_then(number))
        .filter(|n| n.is_finite())
}
fn normalized(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '_' | '-'))
        .flat_map(char::to_lowercase)
        .collect()
}
pub(super) fn nested<'a>(v: &'a Value, path: &str) -> Option<&'a Value> {
    path.split('.').try_fold(v, |v, key| {
        v.get(key).filter(|v| !v.is_null()).or_else(|| {
            v.as_object()?
                .iter()
                .find(|(k, _)| normalized(k) == normalized(key))
                .map(|(_, v)| v)
        })
    })
}
pub(super) fn lookup(v: &Value, aliases: &[&str]) -> Option<f64> {
    lookup_alias(v, aliases).map(|(_, n)| n)
}
fn lookup_alias<'a>(v: &'a Value, aliases: &[&'a str]) -> Option<(&'a str, f64)> {
    aliases.iter().find_map(|&alias| {
        let key = normalized(alias);
        if let Some(metric) = array(&v["metrics"]).iter().find_map(|metric| {
            let id = metric["id"].as_str();
            let matched = [id, metric["display_name"].as_str()]
                .into_iter()
                .flatten()
                .any(|name| normalized(name) == key);
            if !matched {
                return None;
            }
            // A display name can be unitless while the metric ID carries units.
            let unit_key = id
                .filter(|name| name.ends_with("_ps") || name.ends_with("_ns"))
                .unwrap_or(alias);
            Some((unit_key, number(&metric["value"])?))
        }) {
            return Some(metric);
        }
        let n = v
            .get(alias)
            .and_then(number)
            .or_else(|| nested(v, alias).and_then(number))
            .or_else(|| {
                v.as_object()?
                    .values()
                    .find_map(|o| o.get(alias).and_then(number))
            })?;
        Some((alias, n))
    })
}
pub(super) fn stage(name: &str) -> String {
    match crate::replay::step_kind(name).as_str() {
        "synthesis" | "synth" => "Synth",
        "legalization" | "legal" => "Legal",
        "timingoptimization" | "sizer" => "Sizer",
        "macroplacement" => "MacroPlacement",
        "placement" | "place" => "Place",
        "routing" | "route" => "Route",
        "postfloorplan" => "PostFloorplan",
        "poweranalysis" | "power" => "Power",
        "sta" => "STA",
        "cts" => "CTS",
        "drc" => "DRC",
        "lvs" => "LVS",
        "harden" => "Harden",
        _ => name,
    }
    .into()
}
fn merge_metrics(merged: &mut Map<String, Value>, mut payload: Map<String, Value>) {
    if merged.get("metrics").is_some_and(Value::is_array) {
        payload.remove("metrics");
    }
    merged.extend(payload);
}

pub(super) struct Sources<'a> {
    root: &'a Path,
    directories: BTreeMap<String, String>,
    step_states: BTreeMap<String, String>,
    pub paths: Vec<PathBuf>,
    pub errors: Vec<String>,
    pub stages: BTreeMap<String, Value>,
    pub parameters: Value,
}
impl<'a> Sources<'a> {
    pub fn new(root: &'a Path, parameters: Value) -> Self {
        Self {
            root,
            directories: BTreeMap::new(),
            step_states: BTreeMap::new(),
            paths: vec![],
            errors: vec![],
            stages: BTreeMap::new(),
            parameters,
        }
    }
    pub fn step_has_current_results(&self, stage: &str) -> bool {
        // Inherited steps and workspaces without a ledger have no recorded state.
        self.step_states
            .get(stage)
            .is_none_or(|state| state.eq_ignore_ascii_case("success"))
    }
    pub fn text(&mut self, relative: &str) -> Option<String> {
        let path = self.root.join(relative);
        self.paths.push(path.clone());
        if !path.exists() {
            return None;
        }
        let result = (|| -> Result<String> {
            let path = within(self.root, &path)?;
            let mut text = String::new();
            std::fs::File::open(path)?
                .take(16 * 1024 * 1024 + 1)
                .read_to_string(&mut text)?;
            ensure!(
                text.len() <= 16 * 1024 * 1024,
                "Signoff input exceeds 16 MiB"
            );
            Ok(text)
        })();
        match result {
            Ok(text) => Some(text),
            Err(e) => {
                self.errors.push(format!("{relative}: {e}"));
                None
            }
        }
    }
    pub fn json(&mut self, relative: &str) -> Option<Value> {
        let text = self.text(relative)?;
        match serde_json::from_str(&text).context("Invalid signoff JSON") {
            Ok(v) => Some(v),
            Err(e) => {
                self.errors.push(format!("{relative}: {e}"));
                None
            }
        }
    }
    /// Read a workspace JSON file only when no path component beneath `root` is a symlink.
    pub fn json_nofollow(&mut self, relative: &str) -> Option<Value> {
        let mut cur = self.root.to_path_buf();
        for component in Path::new(relative).components() {
            cur.push(component);
            let Ok(meta) = std::fs::symlink_metadata(&cur) else {
                return None;
            };
            if meta.file_type().is_symlink() {
                return None;
            }
        }
        self.json(relative)
    }
    pub fn directory(&self, stage: &str, legacy: &str) -> String {
        self.directories
            .get(stage)
            .cloned()
            .unwrap_or_else(|| legacy.to_owned())
    }

    pub fn collect(&mut self, flow: &Value) {
        if self.parameters.is_null() {
            self.parameters = self.json("home/parameters.json").unwrap_or_default();
        }
        let steps = array(&flow["steps"]);
        for step in steps {
            let (Some(name), Some(tool)) = (step["name"].as_str(), step["tool"].as_str()) else {
                continue;
            };
            if [name, tool]
                .iter()
                .any(|s| s.is_empty() || s.contains(['/', '\\']) || matches!(*s, "." | ".."))
            {
                continue;
            }
            let directory = match step.get("directory") {
                None | Some(Value::Null) => format!("{name}_{tool}"),
                Some(Value::String(dir)) if is_valid_step_dir_name(dir) => dir.clone(),
                _ => continue,
            };
            let stage_name = stage(name);
            self.directories
                .insert(stage_name.clone(), directory.clone());
            if let Some(state) = step.get("state").and_then(Value::as_str) {
                self.step_states
                    .insert(stage_name.clone(), state.to_owned());
            } else if flow.get("step_results_digest").is_some() {
                self.step_states.insert(stage_name.clone(), String::new());
            }
            if !self.step_has_current_results(&stage_name) {
                continue;
            }
            let mut merged = Map::new();
            for file in ["qor_metrics.json", "qor_summary.json"] {
                if let Some(Value::Object(payload)) =
                    self.json(&format!("{directory}/analysis/{file}"))
                {
                    merge_metrics(&mut merged, payload);
                }
            }
            let feature = self.root.join(&directory).join("feature");
            self.paths.push(feature.clone());
            if within(self.root, &feature).is_ok() {
                if let Ok(entries) = std::fs::read_dir(&feature) {
                    let mut paths: Vec<_> = entries
                        .flatten()
                        .map(|e| e.path())
                        .filter(|p| {
                            p.extension().is_some_and(|e| e == "json")
                                && p.file_name()
                                    .is_none_or(|n| n != "sta_published_corners.json")
                        })
                        .collect();
                    paths.sort();
                    for path in paths {
                        if let Ok(relative) = path.strip_prefix(self.root) {
                            if let Some(Value::Object(payload)) =
                                self.json(&relative.to_string_lossy())
                            {
                                merge_metrics(&mut merged, payload);
                            }
                        }
                    }
                }
            }
            if !merged.is_empty() {
                self.stages.insert(stage_name, Value::Object(merged));
            }
        }
    }
    pub fn query(&self, label: &str) -> Option<f64> {
        self.query_alias(label).map(|(_, n)| n)
    }
    pub fn query_stage(&self, stage: &str, label: &str) -> Option<f64> {
        let rule = &RULES[label];
        let aliases: Vec<_> = array(&rule["aliases"])
            .iter()
            .filter_map(Value::as_str)
            .collect();
        self.stages
            .get(stage)
            .and_then(|v| lookup_alias(v, &aliases))
            .map(|(_, n)| n)
    }
    pub fn query_alias(&self, label: &str) -> Option<(&str, f64)> {
        let rule = &RULES[label];
        let aliases: Vec<_> = array(&rule["aliases"])
            .iter()
            .filter_map(Value::as_str)
            .collect();
        array(&rule["stages"])
            .iter()
            .filter_map(Value::as_str)
            .find_map(|s| self.stages.get(s).and_then(|v| lookup_alias(v, &aliases)))
            .or_else(|| lookup_alias(&self.parameters, &aliases))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn resolves_placeopt_overflow_and_timing_aliases_without_overriding_sta() {
        let mut sources = Sources::new(Path::new("."), Value::Null);
        sources.stages.insert(
            "Route".into(),
            json!({
                "metrics": [
                    {"id": "placeopt_gr_overflow", "value": 7.0},
                    {"id": "placeopt_pre_dr_setup_wns_ns", "value": -0.22},
                    {"id": "placeopt_pre_dr_setup_tns_ns", "value": -1.8},
                    {"id": "placeopt_pre_dr_hold_wns_ns", "value": 0.03},
                    {"id": "placeopt_pre_dr_hold_tns_ns", "value": 0.0}
                ]
            }),
        );
        assert_eq!(sources.query("Global Overflow Total"), Some(7.0));
        assert_eq!(
            sources.query_alias("Setup WNS"),
            Some(("placeopt_pre_dr_setup_wns_ns", -0.22))
        );
        assert_eq!(
            sources.query_alias("Setup TNS"),
            Some(("placeopt_pre_dr_setup_tns_ns", -1.8))
        );
        assert_eq!(
            sources.query_alias("Hold WNS"),
            Some(("placeopt_pre_dr_hold_wns_ns", 0.03))
        );
        assert_eq!(
            sources.query_alias("Hold TNS"),
            Some(("placeopt_pre_dr_hold_tns_ns", 0.0))
        );

        sources.stages.insert(
            "Place".into(),
            json!({
                "metrics": [
                    {"id": "placeopt_setup_wns_ns", "value": -0.45},
                    {"id": "placeopt_setup_tns_ns", "value": -3.1},
                    {"id": "placeopt_hold_wns_ns", "value": -0.01},
                    {"id": "placeopt_hold_tns_ns", "value": -0.05}
                ]
            }),
        );
        // Route outranks Place in stage order.
        assert_eq!(sources.query("Setup WNS"), Some(-0.22));
        // Signoff STA always outranks PlaceOpt estimates when present.
        sources.stages.insert(
            "STA".into(),
            json!({
                "metrics": [
                    {"id": "sta_setup_wns", "value": 0.12},
                    {"id": "sta_setup_tns", "value": 0.0},
                    {"id": "sta_hold_wns", "value": 0.08},
                    {"id": "sta_hold_tns", "value": 0.0}
                ]
            }),
        );
        assert_eq!(
            sources.query_alias("Setup WNS"),
            Some(("sta_setup_wns", 0.12))
        );
        assert_eq!(
            sources.query_alias("Hold WNS"),
            Some(("sta_hold_wns", 0.08))
        );
    }
}
