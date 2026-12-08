use super::*;
use serde_json::Value;
use std::io::Read;

#[derive(Default)]
pub(super) struct StepReport {
    checklist: Option<Value>,
    power: Option<Value>,
    lec: Option<Value>,
    metrics: Vec<Value>,
    expanded: bool,
}

fn read(root: &Path, path: &Path) -> Option<Value> {
    const LIMIT: u64 = 4 * 1024 * 1024;
    let path = path.canonicalize().ok()?;
    if !path.starts_with(root) {
        return None;
    }
    let metadata = path.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > LIMIT {
        return None;
    }
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .filter(Value::is_object)
}

fn status(item: &Value) -> &'static str {
    if item["blocked"] == true {
        "Failed"
    } else if item["state"] == "pass" {
        "Pass"
    } else {
        "Warning"
    }
}

fn field<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("—")
}

fn power_unit(value: f64) -> String {
    if value.abs() >= 1000.0 {
        format!("{:.3} mW", value / 1000.0)
    } else {
        format!("{value:.3} µW")
    }
}

fn kv_row(ui: &mut egui::Ui, label: &str, value: &str, hover: &str) {
    ui.allocate_ui_with_layout(
        egui::vec2(ui.available_width(), ui.spacing().interact_size.y),
        egui::Layout::right_to_left(egui::Align::Center),
        |ui| {
            ui.add(
                egui::Label::new(
                    egui::RichText::new(value)
                        .monospace()
                        .strong()
                        .color(ecos_text_primary()),
                )
                .truncate(),
            )
            .on_hover_text(hover);
            ui.with_layout(egui::Layout::left_to_right(egui::Align::Center), |ui| {
                ui.add(
                    egui::Label::new(egui::RichText::new(label).color(ecos_text_secondary()))
                        .truncate(),
                )
                .on_hover_text(hover);
            });
        },
    );
}

pub(super) fn step_directory(manifest: &Path) -> Option<&Path> {
    let geometry = manifest.parent()?;
    let output = geometry.parent()?;
    if !geometry.ends_with("geometry") || !output.ends_with("output") {
        return None;
    }
    output.parent().map(|step| {
        if step.as_os_str().is_empty() {
            Path::new(".")
        } else {
            step
        }
    })
}

impl StepReport {
    pub(super) fn load(step: &Path) -> Option<Self> {
        let step = step.canonicalize().ok()?;
        let output = step.join("output");
        let checklist = read(&step, &step.join("checklist.json"));
        let power = read(&step, &step.join("feature/power_summary.json"));
        let lec = fs::read_dir(output)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .ends_with("_post_route_lec_result.json")
            })
            .find_map(|entry| read(&step, &entry.path()));
        let qor = read(&step, &step.join("analysis/qor_metrics.json"));
        if checklist.is_none() && power.is_none() && lec.is_none() && qor.is_none() {
            return None;
        }
        let metrics = qor
            .as_ref()
            .and_then(|v| v["metrics"].as_array())
            .into_iter()
            .flatten()
            .filter(|v| !v["value"].is_null())
            .cloned()
            .collect();
        Some(Self {
            checklist,
            power,
            lec,
            metrics,
            expanded: false,
        })
    }

    pub(super) fn show(&mut self, ui: &mut egui::Ui) {
        egui::ScrollArea::vertical()
            .id_salt("step-report")
            .show(ui, |ui| {
                if let Some(v) = &self.checklist {
                    section_heading(ui, "SIGNOFF CHECKLIST");
                    if let Some(status) = v["status"].as_str() {
                        ui.strong(status);
                    }
                    ui.horizontal_wrapped(|ui| {
                        for key in ["passed", "blocked", "attention", "unavailable"] {
                            if let Some(n) = v["summary"][key].as_u64() {
                                ui.small(format!("{n} {key}"));
                            }
                        }
                    });
                    for item in v["checklist"].as_array().into_iter().flatten() {
                        let label = status(item);
                        let color = match label {
                            "Pass" => success_color(ui),
                            "Failed" => ui.visuals().error_fg_color,
                            _ => ecos_warning(),
                        };
                        ui.group(|ui| {
                            ui.set_width(ui.available_width());
                            ui.horizontal(|ui| {
                                ui.colored_label(color, label).on_hover_text(format!(
                                    "{} · {} · {} · {}",
                                    field(item, "id"),
                                    field(item, "step"),
                                    field(item, "category"),
                                    field(item, "policy")
                                ));
                                ui.add(
                                    egui::Label::new(
                                        egui::RichText::new(field(item, "title")).strong(),
                                    )
                                    .wrap(),
                                );
                            });
                            if let Some(summary) = item["summary"].as_str() {
                                ui.add(
                                    egui::Label::new(egui::RichText::new(summary).small()).wrap(),
                                );
                            }
                        });
                    }
                }
                if let Some(v) = &self.lec {
                    section_heading(ui, "EQUIVALENCE");
                    ui.strong(format!(
                        "{} · {}",
                        field(v, "status"),
                        field(v, "golden_kind")
                    ));
                    for (label, key) in [("Golden", "golden_verilog"), ("Gate", "gate_verilog")] {
                        if let Some(path) = v[key].as_str() {
                            let filename = path.rsplit(['/', '\\']).next().unwrap_or(path);
                            kv_row(ui, label, filename, path);
                        }
                    }
                }
                if let Some(v) = &self.power {
                    section_heading(ui, "POWER");
                    if let (Some(d), Some(l)) = (v["dynamic_uw"].as_f64(), v["leakage_uw"].as_f64())
                    {
                        kv_row(ui, "Total", &power_unit(d + l), "Total power");
                    }
                    for (name, key) in [
                        ("Dynamic", "dynamic_uw"),
                        ("Internal", "internal_uw"),
                        ("Switching", "switching_uw"),
                        ("Leakage", "leakage_uw"),
                    ] {
                        if let Some(value) = v[key].as_f64() {
                            kv_row(ui, name, &power_unit(value), name);
                        }
                    }
                }
                if !self.metrics.is_empty() {
                    section_heading(ui, "QOR METRICS");
                    for v in self
                        .metrics
                        .iter()
                        .take(if self.expanded { usize::MAX } else { 12 })
                    {
                        let label = field(v, "display_name");
                        let value = &v["value"];
                        let value = value
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| value.to_string());
                        let unit = v["unit"].as_str().unwrap_or("");
                        kv_row(
                            ui,
                            label,
                            format!("{value} {unit}").trim_end(),
                            &format!("{} · {label}", field(v, "category")),
                        );
                    }
                    if self.metrics.len() > 12
                        && ui
                            .small_button(if self.expanded {
                                "Show fewer"
                            } else {
                                "Show all metrics"
                            })
                            .clicked()
                    {
                        self.expanded = !self.expanded;
                    }
                }
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn checklist_severity_obeys_blocking_policy() {
        for (blocked, state, expected) in [
            (false, "fail", "Warning"),
            (false, "warning", "Warning"),
            (true, "pass", "Failed"),
            (false, "pass", "Pass"),
        ] {
            assert_eq!(status(&json!({"blocked":blocked,"state":state})), expected);
        }
    }
    #[test]
    fn independent_optional_step_artifacts() {
        let root = crate::app::tests::temp_snapshot_dir("step_report");
        let manifest = root.join("output/geometry/geometry.manifest");
        for dir in ["output/geometry", "feature", "analysis"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        fs::write(root.join("checklist.json"), "{").unwrap();
        assert!(StepReport::load(step_directory(&manifest).unwrap()).is_none());
        fs::write(
            root.join("feature/power_summary.json"),
            r#"{"dynamic_uw":1250}"#,
        )
        .unwrap();
        fs::write(
            root.join("output/test_post_route_lec_result.json"),
            r#"{"status":"proven","golden_verilog":"foo.v"}"#,
        )
        .unwrap();
        fs::write(
            root.join("analysis/qor_metrics.json"),
            r#"{"metrics":[{"value":null},{"display_name":"Slack","value":0}]}"#,
        )
        .unwrap();
        let report = StepReport::load(step_directory(&manifest).unwrap()).unwrap();
        assert_eq!(report.power.unwrap()["dynamic_uw"], 1250);
        assert_eq!(report.lec.unwrap()["golden_verilog"], "foo.v");
        assert_eq!(report.metrics.len(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
