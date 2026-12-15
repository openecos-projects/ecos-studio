//! Shared 3D scale and stack-cut controls.
use egui::{Slider, Ui};

pub const Z_SCALE_RANGE: std::ops::RangeInclusive<f32> = 0.05..=200.0;

pub fn z_scale_drag_speed(value: f32) -> f64 {
    f64::from((value.abs() * 0.02).clamp(0.02, 2.0))
}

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
            step(value, 1.0 / 1.2, 0.0, Z_SCALE_RANGE);
        }
        ui.add(
            Slider::new(value, Z_SCALE_RANGE)
                .logarithmic(true)
                .show_value(false),
        )
        .on_hover_text(
            "Vertical elevation scale (0.05 = flat, 1.0 = standard depth, up to 200× for large dies)",
        );
        if ui
            .small_button("+")
            .on_hover_text("Increase Z-scale")
            .clicked()
        {
            step(value, 1.2, 0.0, Z_SCALE_RANGE);
        }
        ui.label("Z-scale");
        let speed = z_scale_drag_speed(*value);
        ui.add(
            egui::DragValue::new(value)
                .speed(speed)
                .range(Z_SCALE_RANGE),
        );
    });
}

pub fn slice(ui: &mut Ui, slice: &mut crate::slice3d::Slice3d) {
    ui.horizontal(|ui| {
        ui.label("3D slice");
        if ui
            .small_button("Reset")
            .on_hover_text("Reset all slice bounds")
            .clicked()
        {
            *slice = Default::default();
        }
    });
    for (axis, range) in [
        ("Z", &mut slice.z),
        ("X", &mut slice.x),
        ("Y", &mut slice.y),
    ] {
        let [min, max] = range.ratios();
        let mut min_pct = min * 100.0;
        let mut max_pct = max * 100.0;
        ui.horizontal(|ui| {
            ui.label(axis);
            if ui
                .add(
                    egui::DragValue::new(&mut min_pct)
                        .speed(0.5)
                        .range(0.0..=max * 100.0)
                        .prefix("Min ")
                        .suffix("%"),
                )
                .on_hover_text("Lower slice bound")
                .changed()
            {
                range.set_min(min_pct / 100.0);
            }
            if ui
                .add(
                    egui::DragValue::new(&mut max_pct)
                        .speed(0.5)
                        .range(range.ratios()[0] * 100.0..=100.0)
                        .prefix("Max ")
                        .suffix("%"),
                )
                .on_hover_text("Upper slice bound")
                .changed()
            {
                range.set_max(max_pct / 100.0);
            }
        });
    }
}
