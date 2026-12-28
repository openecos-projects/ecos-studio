//! Read-only counterpart of ECC signoff/report_extract.py's metric store.
use crate::replay::data::within;
use anyhow::{ensure, Context, Result};
use serde_json::{Map, Value};
use std::{
    collections::BTreeMap,
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
};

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
            paths: vec![],
            errors: vec![],
            stages: BTreeMap::new(),
            parameters,
        }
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
        for step in array(&flow["steps"]) {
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
                Some(Value::String(dir))
                    if !dir.is_empty()
                        && !matches!(dir.as_str(), "." | "..")
                        && !dir.contains(['/', '\\', ':', '\0']) =>
                {
                    dir.clone()
                }
                _ => continue,
            };
            self.directories.insert(stage(name), directory.clone());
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
                        .filter(|p| p.extension().is_some_and(|e| e == "json"))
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
                self.stages.insert(stage(name), Value::Object(merged));
            }
        }
    }
    pub fn query(&self, label: &str) -> Option<f64> {
        self.query_alias(label).map(|(_, n)| n)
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
