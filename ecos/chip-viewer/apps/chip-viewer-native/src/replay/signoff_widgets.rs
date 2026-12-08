//! Shared typography and bounded rows for the signoff cards.
use crate::replay::console_style as palette;
use egui::{Color32, RichText};

pub(super) fn primary() -> Color32 {
    palette::themed(Color32::from_rgb(243, 248, 255), palette::text())
}
pub(super) fn secondary() -> Color32 {
    palette::themed(Color32::from_rgb(192, 212, 231), palette::muted())
}
pub(super) fn cyan() -> Color32 {
    palette::themed(Color32::from_rgb(160, 230, 255), palette::cyan())
}
pub(super) fn teal() -> Color32 {
    palette::themed(Color32::from_rgb(127, 245, 223), palette::teal())
}
pub(super) fn amber() -> Color32 {
    palette::themed(Color32::from_rgb(255, 206, 130), palette::amber())
}
pub(super) fn red() -> Color32 {
    palette::themed(Color32::from_rgb(255, 154, 171), palette::rose())
}

pub fn color(state: &str) -> Color32 {
    match state.to_ascii_lowercase().as_str() {
        "pass" | "passed" | "ready" | "success" | "green" | "high" => teal(),
        "attention" | "warning" | "warn" | "orange" | "watch" | "yellow" => amber(),
        "blocked" | "failed" | "fail" | "red" => red(),
        "opportunity" => palette::themed(Color32::from_rgb(140, 188, 255), palette::cyan()),
        _ => secondary(),
    }
}
pub fn value(s: &str) -> &str {
    if s.trim().is_empty() {
        "N/A"
    } else {
        s
    }
}
pub fn count(n: Option<usize>) -> String {
    n.map_or_else(|| "N/A".into(), |n| n.to_string())
}
pub fn text(ui: &mut egui::Ui, s: &str, size: f32, color: Color32) -> egui::Response {
    ui.add(egui::Label::new(RichText::new(value(s)).size(size).color(color)).wrap())
}
pub fn heading(ui: &mut egui::Ui, title: &str) {
    ui.add_space(16.0);
    ui.add(egui::Label::new(RichText::new(title).size(17.0).strong().color(cyan())).wrap());
    ui.separator();
    ui.add_space(4.0);
}
pub fn badge(ui: &mut egui::Ui, s: &str) {
    let color = color(s);
    egui::Frame::NONE
        .fill(color.gamma_multiply(0.12))
        .corner_radius(4)
        .inner_margin(5)
        .show(ui, |ui| {
            ui.add(
                egui::Label::new(
                    RichText::new(value(s).to_uppercase())
                        .size(14.0)
                        .strong()
                        .color(color),
                )
                .extend(),
            );
        });
}
pub fn row(ui: &mut egui::Ui, label: &str, value: &str, color: Color32) {
    let gap = 12.0;
    let width = ui.available_width();
    ui.horizontal_top(|ui| {
        ui.spacing_mut().item_spacing.x = gap;
        ui.allocate_ui_with_layout(
            egui::vec2((width - gap) * 0.49, 0.0),
            egui::Layout::top_down(egui::Align::Min),
            |ui| {
                ui.set_width((width - gap) * 0.49);
                text(ui, label, 16.0, secondary());
            },
        );
        ui.allocate_ui_with_layout(
            egui::vec2((width - gap) * 0.51, 0.0),
            egui::Layout::top_down(egui::Align::Max),
            |ui| {
                ui.set_width((width - gap) * 0.51);
                ui.add(
                    egui::Label::new(
                        RichText::new(super::widgets::value(value))
                            .size(if label == "Die Area" { 15.0 } else { 17.0 })
                            .strong()
                            .color(color),
                    )
                    .wrap_mode(if label == "Die Area" {
                        egui::TextWrapMode::Extend
                    } else {
                        egui::TextWrapMode::Wrap
                    }),
                );
            },
        );
    });
}
pub fn notice(ui: &mut egui::Ui, title: &str, description: &str, state: &str) {
    let accent = color(state);
    let frame = egui::Frame::NONE
        .fill(accent.gamma_multiply(0.09))
        .stroke(egui::Stroke::new(1.0, accent.gamma_multiply(0.4)))
        .corner_radius(6)
        .inner_margin(12);
    let width = ui.available_width() - frame.total_margin().sum().x;
    frame.show(ui, |ui| {
        ui.set_width(width);
        ui.horizontal_wrapped(|ui| {
            badge(ui, state);
            ui.add(
                egui::Label::new(RichText::new(title).size(17.0).strong().color(primary())).wrap(),
            );
        });
        text(ui, description, 16.0, primary());
    });
    ui.add_space(7.0);
}
