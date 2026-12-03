//! Shared 3D scale and stack-cut controls.
use egui::{Slider, Ui};

fn step(value: &mut f32, factor: f32, delta: f32, range: std::ops::RangeInclusive<f32>) {
    *value = (*value * factor + delta).clamp(*range.start(), *range.end());
}

pub fn scale(ui: &mut Ui, value: &mut f32) {
    ui.horizontal(|ui| {
        ui.spacing_mut().slider_width = (ui.available_width() - 145.0).clamp(35.0, 100.0);
        ui.spacing_mut().item_spacing.x = 2.0;
        if ui
            .small_button("-")
            .on_hover_text("Decrease Z-scale")
            .clicked()
        {
            step(value, 1.0 / 1.2, 0.0, 0.05..=6.0);
        }
        ui.add(
            Slider::new(value, 0.05..=6.0)
                .logarithmic(true)
                .show_value(false),
        )
        .on_hover_text(
            "Vertical elevation scale (0.05 = flat, 1.0 = standard depth, 6.0 = exaggerated)",
        );
        if ui
            .small_button("+")
            .on_hover_text("Increase Z-scale")
            .clicked()
        {
            step(value, 1.2, 0.0, 0.05..=6.0);
        }
        ui.label("Z-scale");
        ui.add(egui::DragValue::new(value).speed(0.01).range(0.05..=6.0));
    });
}

pub fn z_cut(ui: &mut Ui, value: &mut f32) {
    ui.horizontal(|ui| {
        ui.spacing_mut().slider_width = (ui.available_width() - 145.0).clamp(35.0, 100.0);
        ui.spacing_mut().item_spacing.x = 2.0;
        if ui
            .small_button("-")
            .on_hover_text("Decrease Z-cut to show more layers")
            .clicked()
        {
            step(value, 1.0, -0.05, 0.0..=1.0);
        }
        ui.add(Slider::new(value, 0.0..=1.0).show_value(false))
            .on_hover_text("Adjust the visible layer stack");
        if ui
            .small_button("+")
            .on_hover_text("Increase Z-cut to show fewer layers")
            .clicked()
        {
            step(value, 1.0, 0.05, 0.0..=1.0);
        }
        ui.label("Z-Cut");
        let mut percent = *value * 100.0;
        if ui
            .add(
                egui::DragValue::new(&mut percent)
                    .speed(1.0)
                    .range(0.0..=100.0)
                    .suffix("%"),
            )
            .changed()
        {
            *value = percent / 100.0;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn z_cut_buttons_decrease_on_the_left_and_increase_on_the_right() {
        let ctx = egui::Context::default();
        let mut value = 0.5;
        let mut draw = |events| {
            ctx.run(
                egui::RawInput {
                    events,
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default().show(ctx, |ui| z_cut(ui, &mut value));
                },
            )
        };
        let output = draw(Vec::new());
        let button = |label| {
            output
                .shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    egui::Shape::Text(text) if text.galley.text() == label => {
                        Some(text.pos + text.galley.rect.center().to_vec2())
                    }
                    _ => None,
                })
                .unwrap()
        };
        let minus = button("-");
        let plus = button("+");
        assert!(minus.x < plus.x);
        for pos in [minus, plus] {
            let _ = draw(vec![
                egui::Event::PointerMoved(pos),
                egui::Event::PointerButton {
                    pos,
                    button: egui::PointerButton::Primary,
                    pressed: true,
                    modifiers: egui::Modifiers::NONE,
                },
                egui::Event::PointerButton {
                    pos,
                    button: egui::PointerButton::Primary,
                    pressed: false,
                    modifiers: egui::Modifiers::NONE,
                },
            ]);
            let expected = if pos == minus { "45%" } else { "50%" };
            let output = draw(Vec::new());
            assert!(output.shapes.iter().any(|shape| matches!(
                &shape.shape, egui::Shape::Text(text) if text.galley.text().trim() == expected
            )));
        }
        assert!((value - 0.5).abs() < 1e-6);
    }

    #[test]
    fn steps_respect_limits() {
        let mut scale = 6.0;
        step(&mut scale, 1.2, 0.0, 0.05..=6.0);
        assert_eq!(scale, 6.0);
        let mut layers = 0.0;
        step(&mut layers, 1.0, -0.05, 0.0..=1.0);
        assert_eq!(layers, 0.0);
    }
}
