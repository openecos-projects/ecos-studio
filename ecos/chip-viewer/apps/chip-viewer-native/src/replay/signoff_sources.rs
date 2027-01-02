//! Additional CLI inputs: configured STA corners and the existing iPW report.
use super::metrics::{array, lookup, number, Sources};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn safe_segment(value: &str) -> bool {
    !value.is_empty() && !matches!(value, "." | "..") && !value.contains(['/', '\\', '\0'])
}

/// Mirror ECC `read_sta_published_corners`: distinguish an authoritative empty
/// manifest (`Some(vec![])`) from missing, symlinked, or invalid metadata (`None`).
fn read_published_corners(source: &mut Sources<'_>, sta: &str) -> Option<Vec<String>> {
    let manifest = source.json_nofollow(&format!("{sta}/feature/sta_published_corners.json"))?;
    let version_ok = manifest
        .get("schema_version")
        .and_then(|v| {
            v.as_i64()
                .map(|n| n == 1)
                .or_else(|| v.as_f64().map(|n| n == 1.0))
        })
        .unwrap_or(false);
    let entries = manifest.get("corners").and_then(Value::as_array)?;
    if !version_ok {
        return None;
    }
    let mut unique = BTreeSet::new();
    for raw in entries {
        let Some(label) = raw.as_str() else {
            continue;
        };
        let Some((corner, rc)) = label.split_once('/') else {
            continue;
        };
        if safe_segment(corner) && safe_segment(rc) {
            unique.insert(format!("{corner}/{rc}"));
        }
    }
    Some(unique.into_iter().collect())
}

pub(super) fn corners(source: &mut Sources<'_>) -> BTreeMap<String, Value> {
    let mut corners = BTreeMap::new();
    let sta = source.directory("STA", "sta_ecc");
    let synth = source.directory("Synth", "Synthesis_yosys");
    if source.step_has_current_results("STA") {
        let published = read_published_corners(source, &sta);
        let labels = if let Some(published_labels) = published {
            if let Some(values) = source
                .stages
                .get("STA")
                .and_then(|v| v["corners"].as_object())
            {
                for label in &published_labels {
                    if let Some(payload) = values.get(label) {
                        merge_corner(&mut corners, label.clone(), payload);
                    }
                }
            }
            published_labels
        } else {
            if let Some(values) = source
                .stages
                .get("STA")
                .and_then(|v| v["corners"].as_object())
            {
                for (label, payload) in values {
                    merge_corner(&mut corners, label.clone(), payload);
                }
            }
            let config = source.json("config/sta_ecc.json").unwrap_or_default();
            let mut discovered = vec![];
            for group in array(&config["signoff"]) {
                for (name, rcs) in group.as_object().into_iter().flatten() {
                    let Some(liberty) = array(&config["liberty"])
                        .iter()
                        .find(|lib| lib["corner"] == *name)
                    else {
                        continue;
                    };
                    let temperature = number(&liberty["temperature"])
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| {
                            liberty["temperature"]
                                .as_str()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .unwrap_or("unknown")
                                .to_owned()
                        })
                        .replace('-', "m")
                        .replace('.', "p");
                    let rcs = rcs
                        .as_str()
                        .map(|s| vec![s])
                        .unwrap_or_else(|| array(rcs).iter().filter_map(Value::as_str).collect());
                    for rc in rcs {
                        discovered.push(format!(
                            "{}_{}/{}",
                            safe(name),
                            safe(&temperature),
                            safe(rc)
                        ));
                    }
                }
            }
            // Older snapshots record the configured matrix in the STA step artifact.
            if discovered.is_empty() {
                if let Some(sta_stage) = source.stages.get("STA") {
                    discovered.extend(
                        array(&sta_stage["sta"]["signoff_metrics"]["corners"])
                            .iter()
                            .filter_map(|c| c["sta_corner"].as_str().map(str::to_owned)),
                    );
                }
            }
            discovered
        };
        for label in labels {
            if label
                .split('/')
                .any(|p| p.is_empty() || matches!(p, "." | "..") || p.contains('\\'))
            {
                continue;
            }
            let mut payload = source
                .json(&format!("{sta}/feature/{label}/qor_summary.json"))
                .unwrap_or_else(|| json!({}));
            if let Some(text) = source.text(&format!("{sta}/report/{label}/qor_summary.rpt")) {
                add_timing_report(&mut payload, &text);
            }
            if payload.as_object().is_some_and(|v| !v.is_empty()) {
                merge_corner(&mut corners, label, &payload);
            }
        }
    }
    if corners.is_empty() && source.step_has_current_results("Synth") {
        if let Some(values) = source
            .stages
            .get("Synth")
            .and_then(|v| v["corners"].as_object())
        {
            for (label, payload) in values {
                merge_corner(&mut corners, label.clone(), payload);
            }
        }
        if corners.is_empty() {
            let mut payload = source
                .json(&format!("{synth}/feature/post_synthesis/qor_summary.json"))
                .unwrap_or_else(|| json!({}));
            if let Some(text) = source
                .text(&format!("{synth}/report/post_synthesis/qor_summary.rpt"))
                .or_else(|| source.text(&format!("{synth}/report/qor_summary.rpt")))
            {
                add_timing_report(&mut payload, &text);
            }
            if payload.as_object().is_some_and(|v| !v.is_empty()) {
                corners.insert("POST_SYNTHESIS".into(), payload);
            }
        }
    }
    corners
}
fn merge_corner(corners: &mut BTreeMap<String, Value>, label: String, payload: &Value) {
    if let Some(fields) = payload.as_object() {
        let entry = corners.entry(label).or_insert_with(|| json!({}));
        if let Some(existing) = entry.as_object_mut() {
            merge_fields(existing, fields);
        }
    }
}
fn merge_fields(
    existing: &mut serde_json::Map<String, Value>,
    fields: &serde_json::Map<String, Value>,
) {
    for (key, value) in fields {
        if let (Some(old), Some(new)) = (
            existing.get_mut(key).and_then(Value::as_object_mut),
            value.as_object(),
        ) {
            merge_fields(old, new);
        } else {
            existing.insert(key.clone(), value.clone());
        }
    }
}
fn safe(s: &str) -> String {
    s.trim()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect()
}
struct QorSummaryRow {
    wns: f64,
    tns: f64,
    nvp: f64,
    freq: Option<f64>,
    hold_wns: f64,
    hold_tns: f64,
    hold_nvp: f64,
}

fn parse_qor_summary_line(parts: &[&str]) -> Option<QorSummaryRow> {
    let wns = parts[1].parse::<f64>().ok().filter(|n| n.is_finite())?;
    let tns = parts[2].parse::<f64>().ok().filter(|n| n.is_finite())?;
    let nvp = parts[3].parse::<f64>().ok().filter(|n| n.is_finite())?;
    let freq = if parts[4] == "~" {
        None
    } else {
        let lower = parts[4].to_ascii_lowercase();
        let trimmed = lower.strip_suffix("mhz").unwrap_or(&lower);
        let value = trimmed
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite() && *n > 0.0)?;
        Some(value)
    };
    let hold_wns = parts[5].parse::<f64>().ok().filter(|n| n.is_finite())?;
    let hold_tns = parts[6].parse::<f64>().ok().filter(|n| n.is_finite())?;
    let hold_nvp = parts[7].parse::<f64>().ok().filter(|n| n.is_finite())?;
    Some(QorSummaryRow {
        wns,
        tns,
        nvp,
        freq,
        hold_wns,
        hold_tns,
        hold_nvp,
    })
}

fn add_timing_report(payload: &mut Value, text: &str) {
    let Some(object) = payload.as_object_mut() else {
        return;
    };
    let mut first_clk = None;
    let mut saw_summary = false;
    let mut chosen = None;
    for line in text.lines() {
        if line.trim_start().starts_with("Summary") {
            saw_summary = true;
        }
        let parts: Vec<_> = line.split_whitespace().collect();
        if parts.len() < 8 || (parts[0] != "Summary" && !parts[0].starts_with("clk")) {
            continue;
        }
        let Some(parsed) = parse_qor_summary_line(&parts) else {
            continue;
        };
        if parts[0] == "Summary" {
            chosen = Some(parsed);
            break;
        }
        if first_clk.is_none() {
            first_clk = Some(parsed);
        }
    }
    let Some(row) = chosen.or_else(|| (!saw_summary).then_some(first_clk).flatten()) else {
        return;
    };
    for (name, value) in [
        ("setup_wns", Some(row.wns)),
        ("setup_tns", Some(row.tns)),
        ("violating_endpoints_setup", Some(row.nvp)),
        ("frequency_mhz", row.freq),
        ("hold_wns", Some(row.hold_wns)),
        ("hold_tns", Some(row.hold_tns)),
        ("violating_endpoints_hold", Some(row.hold_nvp)),
    ] {
        if let Some(v) = value {
            object.entry(name).or_insert(json!(v));
        }
    }
}
pub(super) fn corner_value(corner: &Value, kind: &str, metric: &str) -> Option<f64> {
    let direct = if metric == "nvp" {
        format!("violating_endpoints_{kind}")
    } else {
        format!("{kind}_{metric}")
    };
    let nested = format!("{kind}.{metric}");
    let summary = format!("summary.{kind}.{metric}");
    lookup(corner, &[&direct, &nested, &summary]).or_else(|| {
        if kind == "setup" {
            corner.get(metric).and_then(number)
        } else {
            None
        }
    })
}
pub(super) fn power(source: &mut Sources<'_>) {
    let power = source.directory("Power", "powerAnalysis_ecc");
    let synth = source.directory("Synth", "Synthesis_yosys");
    let text = if source.step_has_current_results("Power") {
        source
            .text(&format!("{power}/report/power_analysis.rpt"))
            .or_else(|| source.text(&format!("{power}/report/powerAnalysis.rpt")))
            .or_else(|| source.text(&format!("{power}/data/pw/power_reporter/power.rpt")))
    } else {
        None
    }
    .or_else(|| {
        source
            .step_has_current_results("Synth")
            .then(|| source.text(&format!("{synth}/report/power.rpt")))
            .flatten()
    });
    let Some(text) = text else {
        return;
    };
    let values = power_values(&text);
    if values.is_empty() {
        return;
    }
    source
        .stages
        .entry("Power".into())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .unwrap()
        .extend(values);
}

fn power_values(text: &str) -> serde_json::Map<String, Value> {
    let mut values = serde_json::Map::new();
    for (name, pattern) in [
        (
            "dynamic_power_mw",
            r"Total Dynamic Power\s*=\s*([\d.e+-]+)\s*([unpµμm]?W)",
        ),
        (
            "leakage_power_mw",
            r"Cell Leakage Power\s*=\s*([\d.e+-]+)\s*([unpµμm]?W)",
        ),
        (
            "total_power_mw",
            r"Total\s+[\d.e+-]+\s*[unpµμm]?W\s+[\d.e+-]+\s*[unpµμm]?W\s+[\d.e+-]+\s*[unpµμm]?W\s+([\d.e+-]+)\s*([unpµμm]?W)",
        ),
    ] {
        let pattern = regex::Regex::new(&format!("(?i){pattern}")).expect("power pattern");
        if let Some(c) = pattern.captures(text) {
            if let Ok(n) = c[1].parse::<f64>() {
                let scale = match c[2].to_lowercase().as_str() {
                    "w" => 1000.0,
                    "uw" | "µw" | "μw" => 0.001,
                    "nw" => 1e-6,
                    "pw" => 1e-9,
                    _ => 1.0,
                };
                if n.is_finite() {
                    values.insert(name.into(), json!(n * scale));
                }
            }
        }
    }
    // Same rounded fallback as the signoff CLI's power report parser.
    if !values.contains_key("total_power_mw") && !values.is_empty() {
        let total = values.values().filter_map(number).sum::<f64>();
        values.insert(
            "total_power_mw".into(),
            json!((total * 10000.0).round() / 10000.0),
        );
    }
    values
}

#[cfg(test)]
#[test]
fn power_reports_normalize_unicode_micro_watt_units_to_milliwatts() {
    for unit in ["μW", "ΜW", "µW", "uW"] {
        let report = format!(
            "Total Dynamic Power = 42 {unit}\nCell Leakage Power = 2 mW\nTotal 1 W 2 mW 3 nW 42 {unit}"
        );
        let values = power_values(&report);
        assert_eq!(values["dynamic_power_mw"], json!(0.042));
        assert_eq!(values["leakage_power_mw"], json!(2.0));
        assert_eq!(values["total_power_mw"], json!(0.042));
    }
}
