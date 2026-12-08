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
            if pill(ui, "Stage camera", if auto { cyan() } else { muted() }, auto)
                .on_hover_text("Follow the current stage's camera and schematic layer heights")
                .clicked()
            {
                self.sync_2d_3d_camera = false;
                self.view3d.automatic = true;
                self.view3d.auto_spin = true;
                self.view3d.z_scale_manual = false;
            }
            for (name, pitch, yaw) in [
                ("Iso", 38.0_f32, 45.0_f32),
                ("Top", 88.0, -90.0),
                ("Front", 12.0, -90.0),
            ] {
                if pill(ui, name, text(), false).clicked() {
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
            locate = pill(ui, "2D region", text(), false)
                .on_hover_text("Frame the visible 2D region in the 3D viewport")
                .clicked();
            let sync = self.sync_2d_3d_camera;
            if pill(ui, "Sync 2D↔3D", if sync { cyan() } else { muted() }, sync)
                .on_hover_text("Link both cameras in Split view").clicked() {
                self.sync_2d_3d_camera = !sync;
                self.camera_sync.invalidate();
            }
            let auto = self.view3d.auto_layers;
            if pill(ui, "Auto layers", if auto { cyan() } else { muted() }, auto)
                .on_hover_text("Follow the stage's layer selection")
                .clicked()
            {
                self.view3d.auto_layers = !auto;
                self.view3d.epoch = self.view3d.epoch.wrapping_add(1);
            }
            ui.menu_button("Layers", |ui| {
                let mut full_layers=self.view3d.io_macro_always_all_layers;
                if ui.checkbox(&mut full_layers, "IO & Macros: always all layers")
                    .on_hover_text("Keep IO cells and hard macros visible across all layers during stage focus and layer cuts")
                    .changed() {
                    self.view3d.set_full_layers(full_layers);
                }
                ui.separator();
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
                                    if scene.layer_slots.get(id)==Some(&128) {self.view3d.filtered=None;self.view3d.epoch=self.view3d.epoch.wrapping_add(1);}
                                }
                            }
                        });
                }
                ui.separator();
                ui.small("Cell types");
                egui::Grid::new("replay_cell_legend").num_columns(2).show(ui, |ui| {
                    for (i, kind) in super::cell_style::CellKind::LEGEND.iter().enumerate() {
                        ui.horizontal(|ui| {
                            let (rect, _) = ui.allocate_exact_size(egui::vec2(8.0, 8.0), egui::Sense::hover());
                            ui.painter().rect_filled(rect, 2.0, kind.color_2d());
                            ui.small(kind.label());
                        });
                        if i % 2 == 1 {
                            ui.end_row();
                        }
                    }
                });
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

#[cfg(test)]
#[test]
fn changing_full_layer_policy_invalidates_cached_geometry() {
    let mut view = super::view3d::View3d::default();
    assert!(view.io_macro_always_all_layers);
    for enabled in [false, true] {
        let previous = view.epoch;
        view.filtered = Some(Default::default());
        view.set_full_layers(enabled);
        assert!(view.filtered.is_none());
        assert_eq!(view.epoch, previous.wrapping_add(1));
        assert_eq!(view.io_macro_always_all_layers, enabled);
    }
}
