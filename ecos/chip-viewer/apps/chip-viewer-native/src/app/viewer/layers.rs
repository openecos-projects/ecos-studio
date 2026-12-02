use super::*;
use chip_display::LayerRole;

#[derive(Clone, Copy)]
enum Preset {
    All,
    Metals,
    MetalVia,
    Cells,
}

impl Preset {
    fn includes(self, role: LayerRole) -> bool {
        let metal = matches!(
            role,
            LayerRole::Metal { .. }
                | LayerRole::Routing
                | LayerRole::TopMetal { .. }
                | LayerRole::Rdl
        );
        match self {
            Self::All => true,
            Self::Metals => metal,
            Self::MetalVia => {
                metal
                    || matches!(
                        role,
                        LayerRole::Via { .. }
                            | LayerRole::Cut
                            | LayerRole::TopVia { .. }
                            | LayerRole::RedistributionVia
                    )
            }
            Self::Cells => matches!(
                role,
                LayerRole::Overlap | LayerRole::Row | LayerRole::Implant | LayerRole::MasterSlice
            ),
        }
    }
}

#[derive(Default)]
pub(in crate::app) struct LayerPanel {
    filter: String,
    solo: Option<Solo>,
}

struct Solo {
    layer: LayerId,
    visibility: BTreeMap<LayerId, bool>,
}

fn matches_filter(name: &str, id: LayerId, filter: &str) -> bool {
    filter.is_empty() || name.to_lowercase().contains(filter) || id.to_string().contains(filter)
}

impl LayerPanel {
    fn toggle_solo(
        &mut self,
        id: LayerId,
        layers: impl IntoIterator<Item = (LayerId, bool)>,
    ) -> BTreeMap<LayerId, bool> {
        let layers: BTreeMap<_, _> = layers.into_iter().collect();
        let visibility = match self.solo.take() {
            Some(solo) if solo.layer == id => return solo.visibility,
            Some(solo) => solo.visibility,
            None => layers.clone(),
        };
        self.solo = Some(Solo {
            layer: id,
            visibility,
        });
        layers
            .into_keys()
            .map(|layer| (layer, layer == id))
            .collect()
    }
}

impl LoadedViewer {
    pub(super) fn physical_layer_rows(&mut self, ui: &mut egui::Ui, max_height: f32) {
        ui.add(egui::TextEdit::singleline(&mut self.layer_panel.filter).hint_text("Filter layers"));
        let filter = self.layer_panel.filter.trim().to_lowercase();
        ui.horizontal_wrapped(|ui| {
            for (label, preset) in [
                ("All", Preset::All),
                ("Metals", Preset::Metals),
                ("Metal + Via", Preset::MetalVia),
                ("Cells", Preset::Cells),
            ] {
                if ui.small_button(label).clicked() {
                    self.layer_panel.solo = None;
                    for layer in &mut self.layers {
                        layer.visible = preset
                            .includes(LayerRole::from_metadata(&layer.name, &layer.layer_type));
                    }
                    self.apply_object_visibility();
                }
            }
        });
        ui.horizontal(|ui| {
            if ui.small_button("None").clicked() {
                self.layer_panel.solo = None;
                set_layer_visibility(&mut self.layers, false);
                self.apply_object_visibility();
            }
            if ui.small_button("Invert").clicked() {
                self.layer_panel.solo = None;
                invert_layer_visibility(&mut self.layers);
                self.apply_object_visibility();
            }
            ui.small(format!(
                "{}/{}",
                visible_layer_count(&self.layers),
                self.layers.len()
            ));
        });
        let via_count = self.drawing_category_shape_count(DrawingCategory::Vias);
        if via_count > 0
            && !self.layers.iter().any(|layer| {
                let role = LayerRole::from_metadata(&layer.name, &layer.layer_type);
                Preset::MetalVia.includes(role) && !Preset::Metals.includes(role)
            })
        {
            ui.small(format!(
                "Drawing Data controls {via_count} vias without a cut layer"
            ));
        }
        let mut changed = false;
        let mut solo_layer = None;
        egui::ScrollArea::vertical()
            .max_height((max_height - 130.0).max(44.0))
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for layer in &mut self.layers {
                    if (self.hide_empty_layers && layer.shape_count == 0)
                        || !matches_filter(&layer.name, layer.layer_id, &filter)
                    {
                        continue;
                    }
                    ui.push_id(layer.layer_id, |ui| {
                        ui.horizontal(|ui| {
                            changed |= ui.checkbox(&mut layer.visible, "").changed();
                            let row = ui.horizontal(|ui| {
                                let [r, g, b, _] = layer.style.rgba;
                                let (rect, _) = ui.allocate_exact_size(
                                    egui::vec2(10.0, 10.0),
                                    egui::Sense::hover(),
                                );
                                ui.painter().rect(
                                    rect,
                                    1.0,
                                    egui::Color32::from_rgb(r, g, b),
                                    egui::Stroke::new(1.0, ecos_text_secondary()),
                                    egui::StrokeKind::Inside,
                                );
                                let soloed = self
                                    .layer_panel
                                    .solo
                                    .as_ref()
                                    .is_some_and(|solo| solo.layer == layer.layer_id);
                                let label = egui::RichText::new(&layer.name);
                                ui.label(if soloed {
                                    label.strong().color(ecos_accent())
                                } else {
                                    label
                                });
                                ui.with_layout(
                                    egui::Layout::right_to_left(egui::Align::Center),
                                    |ui| {
                                        ui.small(layer.shape_count.to_string());
                                    },
                                );
                            });
                            if ui
                                .interact(
                                    row.response.rect,
                                    ui.id().with("solo"),
                                    egui::Sense::click(),
                                )
                                .on_hover_text(format!(
                                    "{}\nDouble-click to solo or restore",
                                    layer_hover_text(layer)
                                ))
                                .double_clicked()
                            {
                                solo_layer = Some(layer.layer_id);
                            }
                        })
                    });
                }
            });
        if let Some(id) = solo_layer {
            let visibility = self.layer_panel.toggle_solo(
                id,
                self.layers
                    .iter()
                    .map(|layer| (layer.layer_id, layer.visible)),
            );
            for layer in &mut self.layers {
                if let Some(visible) = visibility.get(&layer.layer_id) {
                    layer.visible = *visible;
                }
            }
            changed = true;
        }
        if changed {
            self.apply_object_visibility();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layer_filter_matches_name_or_id() {
        assert!(matches_filter("MET1", 42, "met"));
        assert!(matches_filter("MET1", 42, "42"));
        assert!(!matches_filter("MET1", 42, "via"));
    }

    #[test]
    fn solo_can_change_target_and_restore_original_visibility() {
        let mut panel = LayerPanel::default();
        let original = BTreeMap::from([(1, true), (2, false), (3, true)]);
        let isolated = panel.toggle_solo(2, original.clone());
        assert_eq!(
            isolated,
            BTreeMap::from([(1, false), (2, true), (3, false)])
        );
        let isolated = panel.toggle_solo(3, isolated);
        assert_eq!(panel.toggle_solo(3, isolated), original);
    }

    #[test]
    fn presets_use_metadata_layer_roles() {
        let layers = [
            ("MET1", ""),
            ("V1", ""),
            ("OVERLAP", ""),
            ("LI", "ROUTING"),
            ("PO", ""),
            ("foo", ""),
        ];
        let visible = |preset: Preset| {
            layers
                .iter()
                .filter_map(|(name, kind)| {
                    preset
                        .includes(LayerRole::from_metadata(name, kind))
                        .then_some(*name)
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(visible(Preset::All).len(), 6);
        assert_eq!(visible(Preset::Metals), ["MET1", "LI"]);
        assert_eq!(visible(Preset::MetalVia), ["MET1", "V1", "LI"]);
        assert_eq!(visible(Preset::Cells), ["OVERLAP", "PO"]);
    }
}
