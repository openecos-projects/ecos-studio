use super::*;

impl LoadedViewer {
    pub(super) fn setup_panel(&mut self, ui: &mut egui::Ui) {
        let pdn = self.edit_domain == crate::EditDomain::Pdn;
        heading(ui, if pdn { "PDN SETUP" } else { "ROUTING SETUP" });
        settings_card(ui, |ui| {
            property_grid(ui, "wire_routing_setup_grid", |ui| {
                field(ui, "Scope");
                if pdn {
                    badge(ui, "Power / Ground", ecos_accent());
                } else if segments(
                    ui,
                    &mut self.wire_tools.filter,
                    [
                        ("Power".into(), "Power"),
                        ("Signal".into(), "Signal"),
                        ("All".into(), "All"),
                    ],
                ) {
                    self.ensure_wire_tool_defaults();
                }
                ui.end_row();
                let tools = &mut self.wire_tools;
                field(ui, "Snap");
                segments(
                    ui,
                    &mut tools.snap_track,
                    [(true, "Track"), (false, "Grid")],
                );
                ui.end_row();
                field(
                    ui,
                    if tools.tool == WireTool::Via && tools.via_master.is_empty() {
                        "From"
                    } else {
                        "Layer"
                    },
                );
                let changed = layer_picker(ui, "wire_setup_layer", &self.layers, &mut tools.layer);
                ui.end_row();
                field(ui, "Net");
                net_picker(ui, &self.db, &mut tools.net, &tools.filter);
                ui.end_row();
                let power_net = self
                    .db
                    .editable_net_kind_for_name(&tools.net)
                    .is_some_and(power);
                let minimum = self
                    .layers
                    .iter()
                    .find(|l| l.name == tools.layer)
                    .map_or(1, |l| l.width.max(1));
                if changed || !power_net {
                    tools.width = minimum;
                }
                field(ui, "Width");
                ui.add_enabled_ui(power_net, |ui| {
                    coordinate(
                        ui,
                        ui.spacing().combo_width,
                        &mut tools.width,
                        self.db.snapshot().manifest().dbu_per_micron,
                        minimum,
                    )
                })
                .response
                .on_disabled_hover_text("Signal net width is fixed to layer LEF minimum width");
                ui.end_row();
                field(ui, "Status");
                status_picker(ui, &mut tools.status);
                ui.end_row();
            });
            if self.wire_tools.tool == WireTool::Via {
                ui.separator();
                ui.label(
                    egui::RichText::new("VIA OPTIONS")
                        .strong()
                        .size(10.5)
                        .color(ecos_text_secondary()),
                );
                property_grid(ui, "wire_via_setup_grid", |ui| {
                    field(ui, "Master");
                    via_picker(ui, &self.db, &mut self.wire_tools.via_master);
                    ui.end_row();
                    if self.wire_tools.via_master.is_empty() {
                        self.ensure_wire_tool_defaults();
                        field(ui, "To");
                        layer_picker(
                            ui,
                            "wire_setup_to_layer",
                            &self.layers,
                            &mut self.wire_tools.to_layer,
                        );
                        ui.end_row();
                    }
                    field(ui, "Array");
                    cuts(ui, &mut self.wire_tools.rows, &mut self.wire_tools.cols);
                    ui.end_row();
                });
            }
        });
    }
}
