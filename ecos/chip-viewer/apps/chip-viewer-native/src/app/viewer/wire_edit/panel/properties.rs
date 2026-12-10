use super::*;

impl LoadedViewer {
    pub(super) fn wire_properties(&mut self, ui: &mut egui::Ui) {
        let Some(mut object) = self.wire_selected_object() else {
            ui.label("Select a wire or via to inspect its properties.");
            return;
        };
        let units = self.db.snapshot().manifest().dbu_per_micron;
        let mut changed = false;
        ui.push_id("wire_properties", |ui| {
            ui.add_enabled_ui(self.wire_can_mutate(), |ui| {
                match &mut object {
                    WireObject::Wire(wire) => {
                        ui.strong("Selected wire");
                        let filter = if wire.domain == "pdn" {
                            "Power"
                        } else {
                            "Signal"
                        };
                        changed |= net_picker(ui, &self.db, &mut wire.net, filter);
                        if layer_picker(ui, "Layer", &self.layers, &mut wire.layer) {
                            if let Some(layer) = self.layers.iter().find(|l| l.name == wire.layer) {
                                wire.width = if wire.domain == "net" {
                                    layer.width.max(1)
                                } else {
                                    wire.width.max(layer.width).max(1)
                                };
                            }
                            changed = true;
                        }
                        let minimum_width = self
                            .layers
                            .iter()
                            .find(|l| l.name == wire.layer)
                            .map_or(1, |l| l.width.max(1));
                        ui.add_enabled_ui(wire.domain == "pdn", |ui| {
                            ui.horizontal(|ui| {
                                changed |=
                                    coordinate(ui, "Width", &mut wire.width, units, minimum_width);
                            })
                        });
                        changed |= status_picker(ui, &mut wire.status);
                        for i in 0..wire.points.len() {
                            let before = wire.points[i];
                            ui.push_id(i, |ui| {
                                ui.label(format!("Point {}", i + 1));
                                for (axis, label) in ["X", "Y"].into_iter().enumerate() {
                                    ui.horizontal(|ui| {
                                        if coordinate(
                                            ui,
                                            label,
                                            &mut wire.points[i][axis],
                                            units,
                                            i32::MIN,
                                        ) {
                                            // Move the neighboring endpoint on each collinear run with the edited vertex.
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
                                    });
                                }
                            });
                        }
                    }
                    WireObject::Via(via) => {
                        ui.strong("Selected via");
                        let filter = if via.domain == "pdn" {
                            "Power"
                        } else {
                            "Signal"
                        };
                        changed |= net_picker(ui, &self.db, &mut via.net, filter);
                        changed |= via_picker(ui, &self.db, &mut via.via_master);
                        if via.via_master.is_empty() {
                            changed |=
                                layer_picker(ui, "From layer", &self.layers, &mut via.from_layer);
                            changed |=
                                layer_picker(ui, "To layer", &self.layers, &mut via.to_layer);
                        }
                        ui.horizontal_wrapped(|ui| {
                            changed |= cuts(ui, &mut via.rows, &mut via.cols);
                        });
                        for (axis, label) in ["X", "Y"].into_iter().enumerate() {
                            ui.horizontal(|ui| {
                                changed |=
                                    coordinate(ui, label, &mut via.at[axis], units, i32::MIN);
                            });
                        }
                        changed |= status_picker(ui, &mut via.status);
                    }
                }
            })
        });
        if changed {
            self.wire_apply_object(object);
        }
    }
}
