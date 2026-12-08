//! Full-width presentation of logical snapshots and frozen report summaries.
use super::ReplayApp;
use crate::replay::console_style as palette;
use egui::{Color32, Frame, Margin, RichText, Stroke, Ui};
use serde_json::Value;

pub(super) const AMBER: Color32 = Color32::from_rgb(255, 177, 92);
pub(super) const EMERALD: Color32 = Color32::from_rgb(111, 223, 175);

pub(super) fn panel(ui: &mut Ui, content: impl FnOnce(&mut Ui)) {
    Frame::new()
        .fill(palette::report_surface())
        .stroke(Stroke::new(1.0, palette::report_border()))
        .corner_radius(10)
        .inner_margin(Margin::same(16))
        .show(ui, |ui| {
            ui.set_min_width(ui.available_width());
            content(ui);
        });
}

pub(super) fn pill(ui: &mut Ui, text: &str, color: Color32) {
    Frame::new()
        .fill(color.gamma_multiply(0.12))
        .stroke(Stroke::new(1.0, color.gamma_multiply(0.68)))
        .corner_radius(10)
        .inner_margin(Margin::symmetric(10, 4))
        .show(ui, |ui| ui.label(RichText::new(text).strong().color(color)));
}

impl ReplayApp {
    pub(super) fn report_stage(&self, ui: &mut Ui) {
        let Some(record) = self.displayed_recording() else {
            return;
        };
        let plan = &self.plans[self.step];
        let local = self.position - self.starts[self.step];
        let exact = self.camera_exact || self.retained_display().is_some();
        let progress = if self.displayed_complete() || exact || !self.playing {
            1.0
        } else {
            self.active_clip
                .and_then(|i| plan.clips.get(i))
                .map_or(1.0, |clip| {
                    ((local - clip.start) / (clip.end - clip.start)).clamp(0.0, 1.0) as f32
                })
        };
        let hold_progress = if exact {
            1.0
        } else {
            ((local - plan.process_seconds) / plan.result_hold().max(0.001)).clamp(0.0, 1.0) as f32
        };
        if self.playing && (progress < 1.0 || hold_progress < 1.0) {
            ui.ctx().request_repaint();
        }
        egui::ScrollArea::vertical()
            .id_salt("report_stage")
            .show(ui, |ui| {
                if let Some(logic) = &self.logic {
                    let frame = record.scene.revision.map(|i| &record.manifest.frames[i]);
                    let results =
                        if record.manifest.results_frozen && !record.manifest.diagnostic_only {
                            record.manifest.result_metrics.as_slice()
                        } else {
                            &[]
                        };
                    logic.show(ui, frame, results, progress);
                } else if let Some(formal) = self
                    .analysis
                    .report_views()
                    .iter()
                    .find(|view| view.kind == "formal")
                {
                    formal_dashboard(ui, &formal.summary, hold_progress);
                } else {
                    panel(ui, |ui| {
                        let title = if super::step_kind(&record.manifest.step) == "postroutelec" {
                            "Formal Equivalence Verification"
                        } else {
                            &record.manifest.step
                        };
                        ui.heading(title);
                        if !self.analysis.error.is_empty() {
                            ui.colored_label(palette::amber(), &self.analysis.error);
                        } else if !self.displayed_complete()
                            || (self.pending.is_some() && !self.is_step_transition_pending())
                        {
                            palette::muted_label(ui, "Loading recorded report progress…");
                        } else if self.analysis.report_views().is_empty() {
                            palette::muted_label(ui, "Recorded report unavailable");
                        }
                        for view in self.analysis.report_views() {
                            ui.strong(&view.label);
                            raw_json(ui, &view.summary);
                        }
                    });
                }
            });
    }
}

fn formal_dashboard(ui: &mut Ui, summary: &Value, hold_progress: f32) {
    let status = summary["status"].as_str();
    let (verdict, color, mark) = match status {
        Some("proven") => (
            "EQUIVALENCE PROVEN".to_owned(),
            palette::report_success(),
            Some(true),
        ),
        Some("not_equivalent" | "disproven" | "inequivalent") => (
            "NOT EQUIVALENT".to_owned(),
            palette::themed(Color32::LIGHT_RED, palette::rose()),
            Some(false),
        ),
        Some(text) => (super::caption::title_case(text), palette::amber(), None),
        None => ("Verdict unavailable".into(), palette::amber(), None),
    };
    panel(ui, |ui| {
        ui.label(
            RichText::new("Formal Equivalence Verification")
                .size(24.0)
                .strong(),
        );
        ui.add_space(12.0);
        ui.horizontal(|ui| {
            ui.label(RichText::new(verdict).size(35.0).strong().color(color));
            if let Some(passed) = mark {
                let (bounds, _) =
                    ui.allocate_exact_size(egui::Vec2::splat(25.0), egui::Sense::hover());
                if passed {
                    let glow = 0.5 + 0.5 * (std::f32::consts::PI * hold_progress).sin();
                    for radius in (10..=24).rev().step_by(2) {
                        ui.painter().circle_filled(
                            bounds.center(),
                            radius as f32,
                            color.gamma_multiply(0.015 * glow),
                        );
                    }
                    paint_check(ui.painter(), bounds, color);
                } else {
                    let stroke = Stroke::new(2.5, color);
                    ui.painter()
                        .line_segment([bounds.left_top(), bounds.right_bottom()], stroke);
                    ui.painter()
                        .line_segment([bounds.left_bottom(), bounds.right_top()], stroke);
                }
            }
        });
        if mark == Some(true) {
            ui.add_space(6.0);
            let (track, _) =
                ui.allocate_exact_size(egui::vec2(ui.available_width(), 3.0), egui::Sense::hover());
            ui.painter()
                .rect_filled(track, 2.0, color.gamma_multiply(0.16));
            if hold_progress > 0.0 {
                let mut fill = track;
                fill.max.x = egui::lerp(track.left()..=track.right(), hold_progress);
                ui.painter()
                    .rect_filled(fill.expand(1.0), 2.0, color.gamma_multiply(0.20));
                ui.painter().rect_filled(fill, 2.0, color);
            }
        }
        if let Some(report) = basename(&summary["status_report"]) {
            ui.add_space(4.0);
            ui.label(format!("Status report · {report}"));
        }
        if let Some(report) = basename(&summary["equiv_status"]) {
            ui.label(format!("Equivalence status · {report}"));
        }
    });
    ui.add_space(12.0);
    ui.columns(2, |columns| {
        netlist(
            &mut columns[0],
            summary,
            "Golden Reference Netlist",
            "golden",
        );
        netlist(&mut columns[1], summary, "Post-Route Gate Netlist", "gate");
    });
    ui.add_space(12.0);
    raw_json(ui, summary);
}

pub(super) fn paint_check(painter: &egui::Painter, bounds: egui::Rect, color: Color32) {
    let points = vec![
        bounds.lerp_inside(egui::vec2(0.12, 0.53)),
        bounds.lerp_inside(egui::vec2(0.41, 0.81)),
        bounds.lerp_inside(egui::vec2(0.88, 0.20)),
    ];
    painter.add(egui::Shape::line(
        points.clone(),
        Stroke::new(5.5, color.gamma_multiply(0.22)),
    ));
    painter.add(egui::Shape::line(points, Stroke::new(2.0, color)));
}

fn netlist(ui: &mut Ui, summary: &Value, title: &str, prefix: &str) {
    panel(ui, |ui| {
        ui.label(
            RichText::new(title)
                .size(18.0)
                .strong()
                .color(palette::cyan()),
        );
        ui.add_space(8.0);
        if let Some(filename) = basename(&summary[format!("{prefix}_verilog")]) {
            ui.label(RichText::new(filename).monospace());
        }
        if let Some(bytes) = summary[format!("{prefix}_size_bytes")].as_u64() {
            let formatted = if bytes >= 1_048_576 {
                format!("{:.2} MiB", bytes as f64 / 1_048_576.0)
            } else {
                format!("{:.2} KiB", bytes as f64 / 1024.0)
            };
            ui.label(formatted).on_hover_text(format!("{bytes} bytes"));
        }
        if let Some(hash) = summary[format!("{prefix}_sha256")]
            .as_str()
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            ui.add_space(8.0);
            ui.scope(|ui| pill(ui, &format!("SHA-256 · {}", &hash[..12]), palette::cyan()))
                .response
                .on_hover_text(hash);
        }
    });
}

fn basename(value: &Value) -> Option<&str> {
    value
        .as_str()?
        .rsplit(['/', '\\'])
        .find(|part| !part.is_empty())
}

fn raw_json(ui: &mut Ui, value: &Value) {
    egui::CollapsingHeader::new("Raw JSON payload").show(ui, |ui| {
        egui::ScrollArea::horizontal().show(ui, |ui| {
            ui.add(
                egui::Label::new(
                    RichText::new(serde_json::to_string_pretty(value).unwrap_or_default())
                        .monospace(),
                )
                .extend(),
            );
        });
    });
}
