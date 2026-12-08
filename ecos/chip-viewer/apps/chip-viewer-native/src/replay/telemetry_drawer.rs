//! Stage telemetry and recorded analysis, docked beside the Replay viewport.
use super::{
    caption::metrics::value, console_style::*, flow_stepper::stage_name, widgets::CheckMark,
    ReplayApp,
};
use egui::{RichText, Ui};
use serde_json::Value;
use std::collections::HashSet;

#[derive(Default, PartialEq, Eq)]
// Views uses ReplayApp::analysis_open so Escape can return to the prior tab.
pub(super) enum DrawerTab {
    #[default]
    Live,
    Checks,
}

impl ReplayApp {
    fn inspector(&mut self, ui: &mut Ui) {
        let Some(id) = self.selected_objects.iter().next() else {
            return;
        };
        let Some(object) = self
            .displayed_scene()
            .and_then(|s| s.objects.get(id))
            .cloned()
        else {
            return;
        };
        let clear = card()
            .show(ui, |ui| {
                heading(ui, "SELECTED OBJECT");
                ui.strong(&object.name);
                ui.label(id);
                let class = if matches!(object.kind.as_str(), "instance" | "macro") {
                    super::cell_style::CellClassifier::new(
                        self.macro_io.macro_masters.clone(),
                        self.macro_io.io_masters.clone(),
                        self.clock_instances.clone(),
                    )
                    .classify(&object)
                    .label()
                } else {
                    &object.kind
                };
                ui.label(class);
                for (key, value) in [
                    ("Master", object.master.as_str()),
                    ("Layer", object.layer.as_str()),
                    (
                        "Net",
                        object
                            .attributes
                            .get("net")
                            .and_then(Value::as_str)
                            .unwrap_or_else(|| {
                                if object.kind == "wire" {
                                    &object.name
                                } else {
                                    ""
                                }
                            }),
                    ),
                ] {
                    if !value.is_empty() {
                        ui.label(format!("{key}  {value}"));
                    }
                }
                let (unit, scale) = self
                    .macro_io
                    .dbu_per_micron
                    .or_else(|| self.view3d.scene.as_ref()?.metadata.units)
                    .filter(|&u| u > 0)
                    .map_or(("DBU", 1.0), |u| ("µm", f64::from(u)));
                let [lx, ly, hx, hy] = object.bbox.map(|v| v as f64 / scale);
                ui.label(format!("({lx:.3}, {ly:.3}) – ({hx:.3}, {hy:.3}) {unit}"));
                ui.small_button("Clear").clicked()
            })
            .inner;
        if clear {
            self.selected_objects.clear();
        }
    }
    pub(super) fn telemetry_drawer(&mut self, ctx: &egui::Context) {
        if !self.drawer_open || self.show_harden_signoff() {
            if !self.selected_objects.is_empty() {
                egui::Area::new("replay_selection".into())
                    .anchor(egui::Align2::LEFT_BOTTOM, egui::vec2(12.0, -140.0))
                    .show(ctx, |ui| self.inspector(ui));
            }
            return;
        }
        let width = (ctx.screen_rect().width() * 0.20).clamp(260.0, 360.0);
        egui::SidePanel::right("replay_telemetry")
            .default_width(width)
            .width_range(260.0..=360.0)
            .resizable(true)
            .frame(panel().stroke(egui::Stroke::new(1.0, border())))
            .show(ctx, |ui| {
                style(ui);
                ui.add_space(5.0);
                self.inspector(ui);
                heading(ui, "LIVE TELEMETRY");
                ui.add_space(4.0);
                ui.horizontal(|ui| {
                    let live = !self.analysis_open && self.drawer_tab == DrawerTab::Live;
                    if pill(ui, "Live", if live { cyan() } else { muted() }, live).clicked() {
                        self.analysis_open = false;
                        self.drawer_tab = DrawerTab::Live;
                    }
                    let available = self.has_stage_views();
                    let views = self.analysis_open;
                    let response = pill(
                        ui,
                        if available { "Views ·" } else { "Views" },
                        if views || available { cyan() } else { muted() },
                        views,
                    );
                    if response.clicked() {
                        self.analysis_open = true;
                    }
                    let checks = !self.analysis_open && self.drawer_tab == DrawerTab::Checks;
                    if pill(ui, "Checks", if checks { cyan() } else { muted() }, checks).clicked() {
                        self.analysis_open = false;
                        self.drawer_tab = DrawerTab::Checks;
                    }
                });
                ui.add_space(5.0);
                egui::ScrollArea::vertical()
                    .id_salt(if self.analysis_open {
                        "telemetry_views"
                    } else if self.drawer_tab == DrawerTab::Live {
                        "telemetry_live"
                    } else {
                        "telemetry_checks"
                    })
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        if self.stage_complete()
                            && (self.analysis_open || self.drawer_tab == DrawerTab::Live)
                        {
                            self.clock_evolution_card(ui);
                        }
                        if self.analysis_open {
                            self.stage_views(ui);
                        } else if self.drawer_tab == DrawerTab::Live {
                            self.live_telemetry(ui);
                        } else {
                            self.checks(ui);
                        }
                    });
            });
    }

    fn stage_complete(&self) -> bool {
        self.complete && self.pending.is_none() && self.error.is_empty()
    }

    fn has_stage_views(&self) -> bool {
        self.stage_complete() && self.stage_view_count() > 0
    }

    fn stage_view_count(&self) -> usize {
        self.analysis.len() + self.maps.len() + usize::from(self.clock_tree.is_some())
    }

    fn stage_views(&mut self, ui: &mut Ui) {
        if self.stage_complete() {
            if self.clock_tree.is_some() || !self.clock_tree_error.is_empty() {
                heading(ui, "CLOCK TREE");
                ui.allocate_ui(egui::vec2(ui.available_width(), 310.0), |ui| {
                    self.clock_dock(ui)
                });
                ui.separator();
            }
            self.analysis_controls(ui);
            if let Some(summary) = self.analysis.ir_summary() {
                ui.label(summary);
            }
            if self.focus.is_some() && pill(ui, "Show full layout", cyan(), false).clicked() {
                self.fit_2d();
            }
            ui.collapsing("Performance metrics", |ui| self.result_metrics(ui));
        }
        ui.add_space(5.0);
        heading(ui, "PROCESS OBSERVATIONS");
        if self.pending.is_some() {
            muted_label(ui, "Preparing recorded view…");
            return;
        }
        if let Some(record) = &self.recording {
            if let Some(index) = record.scene.revision {
                super::events::show(ui, &record.manifest.frames[index].metrics);
            }
        }
        self.route_overlay.controls(ui);
    }

    fn live_telemetry(&mut self, ui: &mut Ui) {
        let step = &self.catalog.steps[self.step];
        let color = self.chapters[self.step].color();
        let has_views = self.has_stage_views();
        card().show(ui, |ui| {
            ui.set_width(ui.available_width());
            let (line, _) =
                ui.allocate_exact_size(egui::vec2(ui.available_width(), 2.0), egui::Sense::hover());
            ui.painter().rect_filled(line, 1, color);
            ui.add_space(3.0);
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new(format!(
                        "STAGE {:02} / {:02}",
                        self.step + 1,
                        self.catalog.steps.len()
                    ))
                    .size(11.0)
                    .strong()
                    .color(color),
                );
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.label(
                        RichText::new(format!("exec {:.1}s", step.seconds))
                            .monospace()
                            .size(11.0)
                            .color(muted()),
                    );
                });
            });
            ui.label(
                RichText::new(stage_name(&step.name))
                    .size(24.0)
                    .strong()
                    .color(text()),
            );
            if has_views {
                let count = self.stage_view_count();
                let noun = if count == 1 { "view" } else { "views" };
                ui.label(
                    RichText::new(format!("Completed · {count} recorded {noun}"))
                        .size(11.0)
                        .color(muted()),
                );
            }
        });
        ui.add_space(9.0);
        if self.stage_complete() && self.step + 1 == self.catalog.steps.len() {
            self.final_score(ui);
        }
        let mut shown = HashSet::new();
        let mut current = false;
        if self.stage_complete() && !self.dashboard.as_ref().is_some_and(|d| d.stale) {
            let summary = self.analysis.ir_summary();
            let metrics = &self.completion_results.metrics;
            current = summary.is_some() || !metrics.is_empty();
            if current {
                heading(ui, "CURRENT STAGE");
                ui.add_space(3.0);
                if let Some(summary) = summary {
                    badge(ui, &summary, cyan());
                    ui.add_space(4.0);
                }
                for metric in metrics {
                    if metric["id"].as_str().is_some_and(|id| !shown.insert(id)) {
                        continue;
                    }
                    self.metric_card(
                        ui,
                        metric["display_name"]
                            .as_str()
                            .or(metric["id"].as_str())
                            .unwrap_or("Metric"),
                        self.step,
                        metric,
                    );
                }
            }
        }
        if has_views && pill(ui, "Open recorded views", cyan(), false).clicked() {
            self.analysis_open = true;
        }

        let mut cumulative = false;
        for (label, ids) in KPIS {
            let Some((stage, metric)) = self.latest_metric(ids) else {
                continue;
            };
            let id = metric["id"].as_str();
            if id.is_some_and(|id| !shown.insert(id)) {
                continue;
            }
            if !cumulative {
                if current || has_views {
                    ui.add_space(7.0);
                }
                heading(ui, "FLOW CUMULATIVE");
                ui.add_space(3.0);
                cumulative = true;
            }
            let label = match id {
                Some("instance_count") => "Instances",
                Some("route_dr_total_violation_count") => "Route violations",
                _ => label,
            };
            self.metric_card(ui, label, stage, metric);
        }
        if !current && !cumulative {
            muted_label(ui, "Awaiting recorded stage results");
        }
    }

    fn latest_metric(&self, ids: &[&str]) -> Option<(usize, &Value)> {
        if !self.error.is_empty() || self.dashboard.as_ref().is_some_and(|d| d.stale) {
            return None;
        }
        self.catalog.steps[..self.step]
            .iter()
            .enumerate()
            .rev()
            .find_map(|(stage, step)| {
                ids.iter()
                    .find_map(|id| step.metrics.iter().find(|metric| metric["id"] == *id))
                    .map(|metric| (stage, metric))
            })
    }

    fn metric_card(&self, ui: &mut Ui, label: &str, stage: usize, metric: &Value) {
        let source = stage_name(&self.catalog.steps[stage].name);
        card()
            .inner_margin(egui::Margin::symmetric(9, 5))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal(|ui| {
                    ui.label(RichText::new(label).size(12.0).strong().color(muted()));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.add(
                            egui::Label::new(RichText::new(&source).size(10.0).color(muted()))
                                .truncate(),
                        );
                    });
                });
                ui.horizontal_wrapped(|ui| {
                    ui.label(
                        RichText::new(value(metric))
                            .monospace()
                            .size(16.0)
                            .color(text()),
                    );
                    if let Some((delta, baseline)) = super::metrics::comparison(metric) {
                        let response = ui.label(
                            RichText::new(format!("Δ {delta:+.3}"))
                                .size(11.0)
                                .color(cyan()),
                        );
                        response.on_hover_text(format!("Compared with {baseline}"));
                    }
                });
            })
            .response
            .on_hover_text(
                metric["display_name"]
                    .as_str()
                    .or(metric["id"].as_str())
                    .unwrap_or("Recorded metric"),
            );
    }

    fn final_score(&self, ui: &mut Ui) {
        if let Some(data) = self.dashboard.as_ref().filter(|d| !d.stale) {
            if let Some(score) = data.score {
                badge(ui, &format!("Final QoR: {score:.1}"), emerald());
            }
            if !data.score_status.is_empty() {
                ui.small(&data.score_status);
            }
        }
    }

    fn checks(&self, ui: &mut Ui) {
        self.final_score(ui);
        let Some(data) = &self.dashboard else {
            ui.spinner();
            muted_label(ui, "Loading recorded results…");
            return;
        };
        let complete = self.stage_complete();
        let last = self.step + 1 == self.catalog.steps.len();
        let ready =
            |group: &super::dashboard::Group| data.group_ready(group, self.step, complete, last);
        let total: usize = data.groups.iter().map(|g| g.items.len()).sum();
        let passed = data
            .groups
            .iter()
            .filter(|g| ready(g))
            .flat_map(|g| &g.items)
            .filter(|item| CheckMark::for_item(item, true) == CheckMark::Pass)
            .count();
        heading(ui, "SIGNOFF CHECKLIST");
        if data.stale {
            ui.colored_label(amber(), "Results changed. Reopen Replay.");
        }
        if total == 0 {
            muted_label(ui, "No checklist items recorded");
        } else {
            ui.add(
                egui::ProgressBar::new(passed as f32 / total as f32)
                    .fill(emerald().gamma_multiply(0.55))
                    .text(format!("{passed} / {total} passed")),
            );
        }
        let mut upcoming = 0;
        let mut range = None;
        for (i, group) in data.groups.iter().enumerate() {
            if group.step.is_some_and(|s| s > self.step)
                || group.step.is_none() && !(last && complete)
            {
                upcoming += group.items.len();
                if let Some(number) = group.step.map(|s| s + 1) {
                    let (first, last) = range.unwrap_or((number, number));
                    range = Some((first.min(number), last.max(number)));
                }
                continue;
            }
            let ready = ready(group);
            egui::CollapsingHeader::new(RichText::new(&group.name).color(
                if group.step == Some(self.step) {
                    cyan()
                } else {
                    text()
                },
            ))
            .id_salt(("check_module", i))
            .default_open(true)
            .show(ui, |ui| {
                if !ready {
                    muted_label(
                        ui,
                        if data.stale {
                            "Result no longer current"
                        } else if complete || group.step != Some(self.step) {
                            "Result unavailable"
                        } else {
                            "Awaiting completion"
                        },
                    );
                }
                for item in &group.items {
                    let mark = CheckMark::for_item(item, ready);
                    ui.horizontal_top(|ui| {
                        if mark == CheckMark::Advisory {
                            ui.colored_label(mark.color(), "!");
                        } else {
                            mark.paint(ui);
                        }
                        ui.label(&item.title);
                    })
                    .response
                    .on_hover_text(if ready {
                        format!("{} · {}", item.display_state(), item.summary)
                    } else {
                        item.title.clone()
                    });
                }
            });
        }
        if upcoming > 0 {
            let stages = range.map_or_else(String::new, |(first, last)| {
                if first == last {
                    format!(" (stage {first})")
                } else {
                    format!(" (stages {first}–{last})")
                }
            });
            muted_label(ui, format!("{upcoming} upcoming signoff gates{stages}"));
        }
        if !data.errors.is_empty() {
            ui.collapsing("Unavailable reports", |ui| {
                for error in &data.errors {
                    ui.small(error);
                }
            });
        }
    }
}

const KPIS: &[(&str, &[&str])] = &[
    (
        "Cells",
        &["std_cell_count", "instance_count", "synthesis_cell_count"],
    ),
    ("Core utilization", &["core_utilization"]),
    (
        "Wirelength / HPWL",
        &["route_dr_total_wirelength", "place_hpwl"],
    ),
    ("Setup WNS", &["sta_setup_wns"]),
    ("Setup TNS", &["sta_setup_tns"]),
    ("Fmax", &["sta_frequency_mhz"]),
    ("Total power", &["power_analysis_total_uw"]),
    ("Dynamic power", &["power_analysis_dynamic_uw"]),
    ("Leakage power", &["power_analysis_leakage_uw"]),
    ("DRC", &["drc_count", "route_dr_total_violation_count"]),
    ("LVS", &["lvs_count"]),
];
