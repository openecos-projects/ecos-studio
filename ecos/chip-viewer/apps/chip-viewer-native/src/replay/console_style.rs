//! Shared palette and controls for the Replay console.
use egui::{Button, Color32, Frame, Response, RichText, Stroke, Ui};

pub(super) const OBSIDIAN: Color32 = Color32::from_rgb(11, 17, 24);
pub(super) const GLASS: Color32 = Color32::from_rgb(15, 28, 43);
pub(super) const BORDER: Color32 = Color32::from_rgb(42, 68, 89);
pub(super) const CYAN: Color32 = Color32::from_rgb(74, 237, 244);
pub(super) const TEAL: Color32 = Color32::from_rgb(0, 168, 157);
pub(super) const AMBER: Color32 = Color32::from_rgb(255, 177, 92);
pub(super) const EMERALD: Color32 = Color32::from_rgb(61, 214, 140);
pub(super) const ROSE: Color32 = Color32::from_rgb(251, 114, 153);
pub(super) const TEXT: Color32 = Color32::from_rgb(224, 237, 247);
pub(super) const MUTED: Color32 = Color32::from_rgb(146, 170, 190);

pub(super) fn panel() -> Frame {
    Frame::NONE
        .fill(OBSIDIAN)
        .inner_margin(egui::Margin::symmetric(12, 5))
}

pub(super) fn card() -> Frame {
    Frame::NONE
        .fill(GLASS)
        .stroke(Stroke::new(1.0, BORDER))
        .corner_radius(9)
        .inner_margin(11)
}

pub(super) fn style(ui: &mut Ui) {
    let v = ui.visuals_mut();
    v.panel_fill = OBSIDIAN;
    v.window_fill = GLASS;
    v.window_stroke = Stroke::new(1.0, BORDER);
    v.extreme_bg_color = OBSIDIAN;
    v.override_text_color = Some(TEXT);
    v.selection.bg_fill = Color32::from_rgb(18, 69, 76);
    for (widget, fill, border) in [
        (&mut v.widgets.inactive, GLASS, BORDER),
        (&mut v.widgets.hovered, Color32::from_rgb(25, 49, 66), TEAL),
        (&mut v.widgets.active, Color32::from_rgb(18, 69, 76), CYAN),
        (&mut v.widgets.open, GLASS, TEAL),
    ] {
        widget.bg_fill = fill;
        widget.weak_bg_fill = fill;
        widget.bg_stroke = Stroke::new(1.0, border);
        widget.fg_stroke.color = TEXT;
        widget.expansion = 0.0;
    }
}

pub(super) fn pill(ui: &mut Ui, label: &str, accent: Color32, selected: bool) -> Response {
    ui.add(
        Button::new(RichText::new(label).size(12.0).strong().color(accent))
            .fill(if selected {
                GLASS.lerp_to_gamma(accent, 0.14)
            } else {
                GLASS
            })
            .stroke(Stroke::new(
                1.0,
                if selected {
                    accent.gamma_multiply(0.8)
                } else {
                    BORDER
                },
            ))
            .corner_radius(7)
            .min_size(egui::vec2(27.0, 22.0)),
    )
}

pub(super) fn badge(ui: &mut Ui, label: &str, accent: Color32) {
    Frame::NONE
        .fill(GLASS.lerp_to_gamma(accent, 0.09))
        .stroke(Stroke::new(1.0, accent.gamma_multiply(0.42)))
        .corner_radius(6)
        .inner_margin(egui::Margin::symmetric(7, 3))
        .show(ui, |ui| {
            ui.add(
                egui::Label::new(RichText::new(label).size(11.0).strong().color(accent)).truncate(),
            );
        });
}

pub(super) fn heading(ui: &mut Ui, text: &str) {
    ui.label(RichText::new(text).size(11.0).strong().color(CYAN));
}
