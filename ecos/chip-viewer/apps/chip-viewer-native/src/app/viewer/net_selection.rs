use super::*;

#[derive(Default)]
pub(in crate::app) struct NetSelection {
    pub(super) highlighted: BTreeSet<ShapeId>,
    flylines: BTreeMap<String, bool>,
    flyline_override_epoch: u64,
}

impl NetSelection {
    pub(in crate::app) fn flyline_overrides(&self) -> &BTreeMap<String, bool> {
        &self.flylines
    }

    pub(in crate::app) fn flyline_override_epoch(&self) -> u64 {
        self.flyline_override_epoch
    }

    pub(in crate::app) fn set_flyline_override(&mut self, net: &str, shown: bool) {
        if self.flylines.get(net) != Some(&shown) {
            self.flylines.insert(net.to_owned(), shown);
            self.flyline_override_epoch += 1;
        }
    }

    pub(in crate::app) fn clear(&mut self) {
        self.highlighted.clear();
        if !self.flylines.is_empty() {
            self.flylines.clear();
            self.flyline_override_epoch += 1;
        }
    }
}

impl LoadedViewer {
    pub(in crate::app) fn highlight_net(&mut self, net: &str) {
        self.net_selection.highlighted = self
            .db
            .query_owner_name_for_owner_types(
                net,
                &[
                    OwnerType::NetWireSegment,
                    OwnerType::SpecialWireSegment,
                    OwnerType::Via,
                ],
            )
            .into_iter()
            .collect();
        for endpoint in self.db.connectivity_for_net(net) {
            self.net_selection.highlighted.extend(
                self.db
                    .query_endpoint_pin_name(&endpoint.instance_name, &endpoint.pin_name),
            );
        }
        self.rebuild_highlights();
    }

    pub(super) fn selection_coordinates(&self, ui: &mut egui::Ui, shape: &ShapeRecord) {
        let id = shape.layer_id;
        if let Some(layer) = self.layers.iter().find(|layer| layer.layer_id == id) {
            let name = &layer.name;
            info_panel_label(ui, format!("Layer {name} ({id})"));
        } else {
            info_panel_label(ui, format!("Layer {id}"));
        }
        let scale = self.db.snapshot().manifest().dbu_per_micron;
        let unit = effective_coordinate_unit(self.coordinate_unit, scale);
        let bbox = shape.bbox;
        let [lx, ly, hx, hy] = [bbox.lx, bbox.ly, bbox.hx, bbox.hy].map(|value| match unit {
            CoordinateUnit::Dbu => value.to_string(),
            CoordinateUnit::Micron => format_micron(value, scale),
        });
        info_panel_label(
            ui,
            format!("BBox ({lx}, {ly}) – ({hx}, {hy}) {}", unit.label()),
        );
    }

    pub(super) fn selection_net_controls(&mut self, ui: &mut egui::Ui, nets: BTreeSet<String>) {
        let mut highlight = None;
        for net in nets.iter().take(1) {
            if nets.len() == 1 {
                highlight = self.net_controls(ui, net).then(|| net.clone());
            } else {
                ui.menu_button("Connected nets", |ui| {
                    egui::ScrollArea::vertical()
                        .max_height(220.0)
                        .show(ui, |ui| {
                            for net in &nets {
                                ui.push_id(net, |ui| {
                                    ui.label(net);
                                    if self.net_controls(ui, net) {
                                        highlight = Some(net.clone());
                                        ui.close_menu();
                                    }
                                });
                            }
                        });
                });
            }
        }
        if let Some(net) = highlight {
            self.highlight_net(&net);
        }
    }

    fn net_controls(&mut self, ui: &mut egui::Ui, net: &str) -> bool {
        let mut highlight = false;
        ui.horizontal_wrapped(|ui| {
            highlight = ui
                .small_button("Highlight Net")
                .on_hover_text(net)
                .clicked();
            if let Some(guide) = self
                .unrouted_net_guides
                .get()
                .and_then(|guides| guides.iter().find(|guide| guide.net_name == net))
            {
                let mut shown = self
                    .net_selection
                    .flylines
                    .get(net)
                    .copied()
                    .unwrap_or_else(|| {
                        self.object_visibility
                            .is_category_visible(net_kind_drawing_category(Some(&guide.net_kind)))
                    });
                if ui
                    .checkbox(&mut shown, "Toggle Flylines")
                    .on_hover_text(net)
                    .changed()
                {
                    self.net_selection.set_flyline_override(net, shown);
                }
            }
        });
        highlight
    }
}
