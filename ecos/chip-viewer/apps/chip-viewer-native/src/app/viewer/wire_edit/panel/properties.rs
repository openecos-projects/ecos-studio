use super::*;

impl LoadedViewer {
    pub(super) fn wire_properties(&mut self, ui: &mut egui::Ui) {
        let Some(mut object) = self.wire_selected_object() else {
            field(
                ui,
                "Select a wire or via on the canvas to inspect or edit its geometry.",
            );
            return;
        };
        let (title, domain) = match &object {
            WireObject::Wire(w) => ("Selected Wire", &w.domain),
            WireObject::Via(v) => ("Selected Via", &v.domain),
        };
        let pdn = domain == "pdn";
        let filter = if pdn { "Power" } else { "Signal" };
        ui.horizontal(|ui| {
            ui.strong(title);
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if pdn {
                    badge(ui, "PDN", ecos_warning());
                } else {
                    badge(ui, "Signal", ecos_accent());
                }
            });
        });
        let units = self.db.snapshot().manifest().dbu_per_micron;
        let mut changed = false;
        ui.add_enabled_ui(self.wire_can_mutate(), |ui| {
            property_grid(ui, "wire_selected_props_grid", |ui| match &mut object {
                WireObject::Wire(wire) => {
                    field(ui, "Net");
                    changed |= net_picker(ui, &self.db, &mut wire.net, filter);
                    ui.end_row();
                    field(ui, "Layer");
                    let layer_changed =
                        layer_picker(ui, "selected_wire_layer", &self.layers, &mut wire.layer);
                    let minimum = self
                        .layers
                        .iter()
                        .find(|l| l.name == wire.layer)
                        .map_or(1, |l| l.width.max(1));
                    if layer_changed {
                        wire.width = if pdn {
                            wire.width.max(minimum)
                        } else {
                            minimum
                        };
                        changed = true;
                    }
                    ui.end_row();
                    field(ui, "Width");
                    changed |= ui
                        .add_enabled_ui(pdn, |ui| {
                            coordinate(
                                ui,
                                ui.spacing().combo_width,
                                &mut wire.width,
                                units,
                                minimum,
                            )
                        })
                        .inner;
                    ui.end_row();
                    field(ui, "Status");
                    changed |= status_picker(ui, &mut wire.status);
                    ui.end_row();
                    for i in 0..wire.points.len() {
                        field(ui, &format!("P{}", i + 1));
                        let before = wire.points[i];
                        let axes = point_fields(ui, &mut wire.points[i], units);
                        for (axis, edited) in axes.into_iter().enumerate() {
                            if edited {
                                // Propagate this coordinate along each adjoining collinear run.
                                let value = wire.points[i][axis];
                                for neighbor in wire.points[..i].iter_mut().rev() {
                                    if neighbor[axis] != before[axis] {
                                        break;
                                    }
                                    neighbor[axis] = value;
                                }
                                for neighbor in &mut wire.points[i + 1..] {
                                    if neighbor[axis] != before[axis] {
                                        break;
                                    }
                                    neighbor[axis] = value;
                                }
                                changed = true;
                            }
                        }
                        ui.end_row();
                    }
                }
                WireObject::Via(via) => {
                    field(ui, "Net");
                    changed |= net_picker(ui, &self.db, &mut via.net, filter);
                    ui.end_row();
                    field(ui, "Master");
                    changed |= via_picker(ui, &self.db, &mut via.via_master);
                    ui.end_row();
                    if via.via_master.is_empty() {
                        field(ui, "From");
                        changed |= layer_picker(
                            ui,
                            "selected_via_from",
                            &self.layers,
                            &mut via.from_layer,
                        );
                        ui.end_row();
                        field(ui, "To");
                        changed |=
                            layer_picker(ui, "selected_via_to", &self.layers, &mut via.to_layer);
                        ui.end_row();
                    }
                    field(ui, "Array");
                    changed |= cuts(ui, &mut via.rows, &mut via.cols);
                    ui.end_row();
                    field(ui, "Center");
                    changed |= point_fields(ui, &mut via.at, units).contains(&true);
                    ui.end_row();
                    field(ui, "Status");
                    changed |= status_picker(ui, &mut via.status);
                    ui.end_row();
                }
            });
        });
        if changed {
            self.wire_apply_object(object);
        }
    }
}

fn point_fields(ui: &mut egui::Ui, point: &mut [i32; 2], units: Option<u32>) -> [bool; 2] {
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 2.;
        let width = (ui.spacing().combo_width - 26.) / 2.;
        let [x, y] = point;
        [("X", x), ("Y", y)].map(|(label, value)| {
            field(ui, label);
            coordinate(ui, width, value, units, i32::MIN)
        })
    })
    .inner
}
