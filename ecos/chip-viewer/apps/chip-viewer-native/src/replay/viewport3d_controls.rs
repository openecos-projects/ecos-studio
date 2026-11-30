//! Compact controls for the synchronized and full-width 3D viewports.
use super::{console_style::*, ReplayApp};

impl ReplayApp {
    pub(super) fn viewport3d_controls(&mut self, ui: &mut egui::Ui) -> bool {
        let mut locate = false;
        ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().interact_size.y = 22.0;
            ui.spacing_mut().item_spacing.x = 4.0;
            heading(ui, "3D");
            let auto = self.view3d.automatic || self.view3d.auto_spin;
            if pill(ui, "Stage camera", if auto { CYAN } else { MUTED }, auto)
                .on_hover_text("Follow the current stage's camera and schematic layer heights")
                .clicked()
            {
                self.view3d.automatic = true;
                self.view3d.auto_spin = true;
                self.view3d.z_scale_manual = false;
            }
            for (name, pitch, yaw) in [
                ("Iso", 38.0_f32, 45.0_f32),
                ("Top", 88.0, -90.0),
                ("Front", 12.0, -90.0),
            ] {
                if pill(ui, name, TEXT, false).clicked() {
                    self.view3d.automatic = false;
                    self.view3d.auto_spin = false;
                    self.view3d.stage_pose = None;
                    self.view3d.yaw_drift = 0.0;
                    self.view3d.fit_requested |= !self.view3d.camera_fitted;
                    self.view3d.camera.current.pitch = pitch.to_radians();
                    self.view3d.camera.current.yaw = yaw.to_radians();
                    self.view3d.camera.target = self.view3d.camera.current;
                }
            }
            locate = pill(ui, "2D region", TEXT, false)
                .on_hover_text("Frame the visible 2D region in the 3D viewport")
                .clicked();
            let auto = self.view3d.auto_layers;
            if pill(ui, "Auto layers", if auto { CYAN } else { MUTED }, auto)
                .on_hover_text("Follow the stage's layer selection")
                .clicked()
            {
                self.view3d.auto_layers = !auto;
                self.view3d.epoch = self.view3d.epoch.wrapping_add(1);
            }
            ui.menu_button("Layers", |ui| {
                if let Some(scene) = &self.view3d.scene {
                    egui::ScrollArea::vertical()
                        .max_height(320.0)
                        .show(ui, |ui| {
                            for (name, (id, _, _)) in &scene.metadata.layers {
                                let mut visible = !self.view3d.hidden_layers.contains(id);
                                if ui.checkbox(&mut visible, name).changed() {
                                    self.view3d.auto_layers = false;
                                    if visible {
                                        self.view3d.hidden_layers.remove(id);
                                    } else {
                                        self.view3d.hidden_layers.insert(*id);
                                    }
                                    self.view3d.filtered = None;
                                    self.view3d.epoch = self.view3d.epoch.wrapping_add(1);
                                }
                            }
                        });
                }
            });
            if ui
                .add(
                    egui::DragValue::new(&mut self.view3d.z_scale)
                        .speed(0.01)
                        .range(0.05..=6.0)
                        .fixed_decimals(1)
                        .prefix("Z ")
                        .suffix("×"),
                )
                .on_hover_text("Z-scale · drag or click to enter a value (0.05–6×)")
                .changed()
            {
                self.view3d.z_scale_manual = true;
            }
            let mut cut = self.view3d.z_cut * 100.0;
            if ui
                .add(
                    egui::DragValue::new(&mut cut)
                        .speed(0.5)
                        .range(0.0..=100.0)
                        .fixed_decimals(0)
                        .prefix("Cut ")
                        .suffix("%"),
                )
                .on_hover_text("Z-cut · adjust the visible layer stack")
                .changed()
            {
                self.view3d.z_cut = cut / 100.0;
                self.view3d.auto_layers = false;
                if !self.view3d.hidden_layers.is_empty() {
                    self.view3d.epoch = self.view3d.epoch.wrapping_add(1);
                }
            }
        });
        locate
    }
}

#[cfg(test)]
#[test]
fn stage_camera_button_and_fit_restore_automatic_z_scale() {
    use super::data::tests::Fixture;
    let fixture = Fixture::new();
    fixture.write(
        "catalog.json",
        serde_json::json!({
            "schema":"ecos.replay.catalog.v1", "workspace":fixture.0,
            "steps":[{"name":"routing", "seconds":1.0, "reason":"", "metrics":[]}]
        }),
    );
    let mut app = ReplayApp::open(&fixture.0.join("catalog.json")).unwrap();
    app.view3d.z_scale_manual = true;
    let ctx = egui::Context::default();
    let mut draw = |events| {
        ctx.run(
            egui::RawInput {
                events,
                ..Default::default()
            },
            |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| app.viewport3d_controls(ui));
            },
        )
    };
    let output = draw(Vec::new());
    let pos = output
        .shapes
        .iter()
        .find_map(|shape| match &shape.shape {
            egui::Shape::Text(text) if text.galley.text() == "Stage camera" => {
                Some(text.pos + text.galley.rect.center().to_vec2())
            }
            _ => None,
        })
        .expect("Stage camera button");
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
    assert!(app.view3d.automatic && app.view3d.auto_spin);
    assert!(!app.view3d.z_scale_manual);

    app.view3d.z_scale_manual = true;
    app.fit_views();
    assert!(app.view3d.fit_requested && !app.view3d.z_scale_manual);
}
