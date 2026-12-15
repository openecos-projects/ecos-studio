//! Shared palette and controls for the Replay console.
use egui::{Button, Color32, Frame, Response, RichText, Stroke, Ui};

thread_local! {static LIGHT: std::cell::Cell<bool> = const {std::cell::Cell::new(false)};}
pub(super) fn set_theme(theme: crate::app::UiTheme) {
    LIGHT.set(matches!(theme, crate::app::UiTheme::Light));
}
/// Select a console color while preserving a renderer's original dark appearance.
pub(super) fn themed(dark: Color32, light: Color32) -> Color32 {
    if LIGHT.get() {
        light
    } else {
        dark
    }
}

pub(super) fn violet() -> Color32 {
    themed(
        Color32::from_rgb(172, 138, 224),
        Color32::from_rgb(90, 59, 139),
    )
}

pub(super) fn report_success() -> Color32 {
    themed(Color32::from_rgb(111, 223, 175), emerald())
}

pub(super) fn report_surface() -> Color32 {
    themed(Color32::from_rgb(12, 29, 45), glass())
}

pub(super) fn report_border() -> Color32 {
    themed(Color32::from_rgb(75, 116, 137), border())
}

pub(super) fn obsidian() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(240, 245, 249)
    } else {
        Color32::from_rgb(11, 17, 24)
    }
}
pub(super) fn glass() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(255, 255, 255)
    } else {
        Color32::from_rgb(15, 28, 43)
    }
}
pub(super) fn border() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(169, 187, 201)
    } else {
        Color32::from_rgb(42, 68, 89)
    }
}
pub(super) fn cyan() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(0, 95, 112)
    } else {
        Color32::from_rgb(74, 237, 244)
    }
}
pub(super) fn teal() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(0, 105, 98)
    } else {
        Color32::from_rgb(0, 168, 157)
    }
}
pub(super) fn amber() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(143, 80, 8)
    } else {
        Color32::from_rgb(255, 177, 92)
    }
}
pub(super) fn emerald() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(15, 112, 65)
    } else {
        Color32::from_rgb(61, 214, 140)
    }
}
pub(super) fn rose() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(162, 52, 91)
    } else {
        Color32::from_rgb(251, 114, 153)
    }
}
pub(super) fn text() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(27, 45, 60)
    } else {
        Color32::from_rgb(224, 237, 247)
    }
}
pub(super) fn muted() -> Color32 {
    if LIGHT.get() {
        Color32::from_rgb(75, 97, 116)
    } else {
        Color32::from_rgb(146, 170, 190)
    }
}

pub(super) fn muted_label(ui: &mut Ui, label: impl Into<RichText>) -> Response {
    let ink = themed(ui.visuals().weak_text_color(), muted());
    ui.label(label.into().color(ink))
}

pub(super) fn panel() -> Frame {
    Frame::NONE
        .fill(obsidian())
        .inner_margin(egui::Margin::symmetric(12, 5))
}

pub(super) fn card() -> Frame {
    Frame::NONE
        .fill(glass())
        .stroke(Stroke::new(1.0, border()))
        .corner_radius(9)
        .inner_margin(11)
}

pub(super) fn style(ui: &mut Ui) {
    let v = ui.visuals_mut();
    v.panel_fill = obsidian();
    v.window_fill = glass();
    v.window_stroke = Stroke::new(1.0, border());
    v.extreme_bg_color = obsidian();
    v.override_text_color = Some(text());
    let active = if LIGHT.get() {
        Color32::from_rgb(192, 226, 230)
    } else {
        Color32::from_rgb(18, 69, 76)
    };
    let hover = if LIGHT.get() {
        Color32::from_rgb(223, 236, 244)
    } else {
        Color32::from_rgb(25, 49, 66)
    };
    v.selection.bg_fill = active;
    for (widget, fill, border) in [
        (&mut v.widgets.inactive, glass(), border()),
        (&mut v.widgets.hovered, hover, teal()),
        (&mut v.widgets.active, active, cyan()),
        (&mut v.widgets.open, glass(), teal()),
    ] {
        widget.bg_fill = fill;
        widget.weak_bg_fill = fill;
        widget.bg_stroke = Stroke::new(1.0, border);
        widget.fg_stroke.color = text();
        widget.expansion = 0.0;
    }
}

pub(super) fn pill(ui: &mut Ui, label: &str, accent: Color32, selected: bool) -> Response {
    ui.add(
        Button::new(RichText::new(label).size(12.0).strong().color(accent))
            .fill(if selected {
                glass().lerp_to_gamma(accent, 0.14)
            } else {
                glass()
            })
            .stroke(Stroke::new(
                1.0,
                if selected {
                    accent.gamma_multiply(0.8)
                } else {
                    border()
                },
            ))
            .corner_radius(7)
            .min_size(egui::vec2(27.0, 22.0)),
    )
}

pub(super) fn badge(ui: &mut Ui, label: &str, accent: Color32) {
    Frame::NONE
        .fill(glass().lerp_to_gamma(accent, 0.09))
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
    ui.label(RichText::new(text).size(11.0).strong().color(cyan()));
}

#[test]
fn light_card_text_meets_aa_on_surfaces_and_selected_pills() {
    fn luminance(color: Color32) -> f32 {
        let linear = egui::Rgba::from(color);
        0.2126 * linear.r() + 0.7152 * linear.g() + 0.0722 * linear.b()
    }

    set_theme(crate::app::UiTheme::Light);
    for ink in [
        text(),
        muted(),
        teal(),
        cyan(),
        violet(),
        amber(),
        rose(),
        emerald(),
    ] {
        for surface in [
            report_surface(),
            obsidian(),
            glass().lerp_to_gamma(ink, 0.15),
        ] {
            let ratio = (luminance(surface) + 0.05) / (luminance(ink) + 0.05);
            assert!(ratio >= 4.5, "{ink:?} on {surface:?}: {ratio:.2}:1");
        }
    }
    set_theme(crate::app::UiTheme::Dark);
}

#[test]
fn light_and_dark_console_have_opposite_surface_and_text_contrast() {
    set_theme(crate::app::UiTheme::Light);
    assert!(glass().r() > text().r());
    set_theme(crate::app::UiTheme::Dark);
    assert_eq!(glass(), Color32::from_rgb(15, 28, 43));
    assert!(glass().r() < text().r());
}
