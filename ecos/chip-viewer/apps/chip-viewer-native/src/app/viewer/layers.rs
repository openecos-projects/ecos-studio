use super::*;
use chip_display::LayerRole;

const PROFILE_LIMIT: usize = 12;

#[derive(Clone, Copy)]
enum Preset {
    All,
    Metals,
    MetalVia,
    Cells,
    PowerPins,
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
            Self::PowerPins => matches!(role, LayerRole::TopMetal { .. } | LayerRole::Rdl),
        }
    }

    fn includes_layer(self, name: &str, layer_type: &str) -> bool {
        self.includes(LayerRole::from_metadata(name, layer_type))
            || matches!(self, Self::PowerPins)
                && [name, layer_type].into_iter().any(is_power_or_pin_layer)
    }
}

fn is_power_or_pin_layer(value: &str) -> bool {
    let value = value.to_ascii_lowercase();
    let roles = [
        "power", "pg", "pin", "pins", "pad", "pads", "topmetal", "rdl",
    ];
    let matches_role =
        |token: &str| roles.contains(&token.trim_end_matches(|c: char| c.is_ascii_digit()));
    value
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(matches_role)
        || value
            .strip_prefix("top")
            .and_then(|rest| {
                rest.trim_start_matches(['-', '_', ' '])
                    .strip_prefix("metal")
            })
            .is_some_and(|suffix| suffix.chars().all(|c| c.is_ascii_digit()))
}

#[derive(Default)]
pub(in crate::app) struct LayerPanel {
    filter: String,
    pub(super) solo: Option<Solo>,
    path: Option<PathBuf>,
    profiles: BTreeMap<String, BTreeMap<LayerId, bool>>,
    profile_name: String,
    profile_error: Option<&'static str>,
}

pub(in crate::app) struct Solo {
    pub(super) layer: LayerId,
    visibility: BTreeMap<LayerId, bool>,
}

pub(super) fn compact_count(count: usize) -> String {
    if count >= 1_000_000 {
        format!("{:.1}M", count as f64 / 1e6)
    } else if count >= 1000 {
        format!("{:.1}k", count as f64 / 1e3)
    } else {
        count.to_string()
    }
}

fn matches_filter(name: &str, id: LayerId, filter: &str) -> bool {
    filter.is_empty() || name.to_lowercase().contains(filter) || id.to_string().contains(filter)
}

impl LayerPanel {
    pub(super) fn load(dir: Option<&Path>) -> Self {
        let path = dir.map(|d| d.join("layer_profiles.json"));
        let profiles = path
            .as_deref()
            .and_then(|p| preferences::read(p).ok())
            .unwrap_or_default();
        Self {
            path,
            profiles,
            ..Default::default()
        }
    }

    pub(super) fn sync_solo(&mut self, layers: &[LayerUiState]) {
        if self.solo.as_ref().is_some_and(|solo| {
            !layers.iter().any(|l| l.layer_id == solo.layer)
                || layers
                    .iter()
                    .any(|l| l.visible != (l.layer_id == solo.layer))
        }) {
            self.solo = None;
        }
    }

    pub(super) fn filter_ui(&mut self, ui: &mut egui::Ui) {
        if !self.filter.is_empty()
            && ui
                .small_button("×")
                .on_hover_text("Clear layer filter")
                .clicked()
        {
            self.filter.clear();
        }
        ui.add_sized(
            [ui.available_width(), 20.0],
            egui::TextEdit::singleline(&mut self.filter).hint_text("Filter layers"),
        );
    }
    fn save_profile(
        &mut self,
        name: &str,
        layers: impl IntoIterator<Item = (LayerId, bool)>,
    ) -> Result<(), &'static str> {
        let name = name.trim();
        if name.is_empty() {
            return Err("Enter a profile name");
        }
        if self.profiles.len() >= PROFILE_LIMIT && !self.profiles.contains_key(name) {
            return Err("Delete a profile before adding another (limit: 12)");
        }
        let visibility = layers.into_iter().collect();
        if let Some(path) = &self.path {
            preferences::update(path, name, Some(&visibility))
                .map_err(|_| "Could not save profile")?;
        }
        self.profiles.insert(name.to_owned(), visibility);
        Ok(())
    }

    fn apply_profile(&mut self, name: &str) -> Option<&BTreeMap<LayerId, bool>> {
        let visibility = self.profiles.get(name)?;
        self.solo = None;
        Some(visibility)
    }

    fn delete_profile(&mut self, name: &str) -> bool {
        if self
            .path
            .as_ref()
            .is_some_and(|p| preferences::update::<BTreeMap<LayerId, bool>>(p, name, None).is_err())
        {
            self.profile_error = Some("Could not delete profile");
            return false;
        }
        self.profiles.remove(name).is_some()
    }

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

pub(super) fn visibility_badge(
    ui: &mut egui::Ui,
    label: &str,
    restore: bool,
    restore_tooltip: &str,
) -> bool {
    if restore {
        egui::Frame::NONE
            .fill(ui.visuals().selection.bg_fill)
            .stroke(ui.visuals().selection.stroke)
            .corner_radius(4)
            .inner_margin(egui::Margin::symmetric(5, 2))
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let clicked = ui.small_button("Restore").clicked();
                        ui.with_layout(egui::Layout::left_to_right(egui::Align::Center), |ui| {
                            ui.add(
                                egui::Label::new(
                                    egui::RichText::new(label)
                                        .strong()
                                        .color(ecos_text_primary()),
                                )
                                .truncate(),
                            )
                            .on_hover_text(label);
                        });
                        clicked
                    })
                    .inner
                })
                .inner
            })
            .inner
    } else {
        ui.scope(|ui| {
            ui.set_max_width(150.0);
            ui.add(egui::Button::new(label).small().truncate().selected(true))
                .on_hover_text(restore_tooltip)
                .clicked()
        })
        .inner
    }
}
pub(super) fn row_controls(
    ui: &mut egui::Ui,
    count: usize,
    label: &str,
    soloed: bool,
    restore_tooltip: &str,
) -> bool {
    ui.add_sized(
        [42.0, 18.0],
        egui::Label::new(
            egui::RichText::new(compact_count(count))
                .size(11.0)
                .color(ecos_text_secondary()),
        ),
    )
    .on_hover_text(count.to_string());
    let mut button = egui::Button::new(egui::RichText::new("Only").size(11.0))
        .stroke(egui::Stroke::new(1.0, ecos_border()));
    if soloed {
        button = egui::Button::new(
            egui::RichText::new("Only")
                .size(11.0)
                .strong()
                .color(egui::Color32::BLACK),
        )
        .fill(ecos_accent());
    }
    ui.add_sized([34.0, 18.0], button)
        .on_hover_text(if soloed {
            restore_tooltip.into()
        } else {
            format!("Show only {label} (click again to restore)")
        })
        .clicked()
}
impl LoadedViewer {
    pub(super) fn solo_badge(&mut self, ui: &mut egui::Ui, restore: bool) {
        let Some(id) = self.layer_panel.solo.as_ref().map(|solo| solo.layer) else {
            return;
        };
        let Some(layer) = self.layers.iter().find(|l| l.layer_id == id) else {
            return;
        };
        let label = format!("Solo: {}", layer.name);
        let clicked = visibility_badge(ui, &label, restore, "Restore previous layer visibility");
        if clicked {
            self.toggle_layer_solo(id);
        }
    }

    pub(super) fn toggle_layer_solo(&mut self, id: LayerId) {
        let visibility = self
            .layer_panel
            .toggle_solo(id, self.layers.iter().map(|l| (l.layer_id, l.visible)));
        for layer in &mut self.layers {
            if let Some(value) = visibility.get(&layer.layer_id) {
                layer.visible = *value;
            }
        }
        self.apply_object_visibility();
    }

    pub(super) fn physical_layer_rows(&mut self, ui: &mut egui::Ui) {
        let filter = self.layer_panel.filter.trim().to_lowercase();
        ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing.x = 2.0;
            ui.style_mut()
                .text_styles
                .insert(egui::TextStyle::Button, egui::FontId::proportional(11.0));
            ui.spacing_mut().button_padding.x = 2.0;
            for (label, preset) in [
                ("All", Preset::All),
                ("Metals", Preset::Metals),
                ("M+Via", Preset::MetalVia),
                ("Cells", Preset::Cells),
                ("PG/Pin", Preset::PowerPins),
            ] {
                if ui.button(label).clicked() {
                    self.layer_panel.solo = None;
                    for layer in &mut self.layers {
                        layer.visible = preset.includes_layer(&layer.name, &layer.layer_type);
                    }
                    self.apply_object_visibility();
                }
            }
            if ui.button("None").clicked() {
                self.layer_panel.solo = None;
                set_layer_visibility(&mut self.layers, false);
                self.apply_object_visibility();
            }
            if ui.button("Invert").clicked() {
                self.layer_panel.solo = None;
                invert_layer_visibility(&mut self.layers);
                self.apply_object_visibility();
            }
            self.layer_profiles_ui(ui);
        });
        self.solo_badge(ui, true);
        let mut changed = false;
        let mut solo_layer = None;
        egui::ScrollArea::vertical()
            .id_salt("physical_layer_list")
            .max_height(ui.available_height())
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
                            let [r, g, b, _] = layer.style.rgba;
                            let (rect, _) = ui
                                .allocate_exact_size(egui::vec2(11.0, 11.0), egui::Sense::hover());
                            ui.painter().rect(
                                rect,
                                2.0,
                                egui::Color32::from_rgb(r, g, b),
                                egui::Stroke::new(1.0, ecos_text_secondary()),
                                egui::StrokeKind::Inside,
                            );
                            let soloed = self
                                .layer_panel
                                .solo
                                .as_ref()
                                .is_some_and(|solo| solo.layer == layer.layer_id);
                            ui.with_layout(
                                egui::Layout::right_to_left(egui::Align::Center),
                                |ui| {
                                    if row_controls(
                                        ui,
                                        layer.shape_count,
                                        &layer.name,
                                        soloed,
                                        "Restore previous layer visibility",
                                    ) {
                                        solo_layer = Some(layer.layer_id);
                                    }
                                    ui.with_layout(
                                        egui::Layout::left_to_right(egui::Align::Center),
                                        |ui| {
                                            let label = egui::RichText::new(&layer.name);
                                            if ui
                                                .add(
                                                    egui::Label::new(if soloed {
                                                        label.strong().color(ecos_accent())
                                                    } else {
                                                        label
                                                    })
                                                    .truncate()
                                                    .sense(egui::Sense::click()),
                                                )
                                                .on_hover_text(format!(
                                                    "{}\nDouble-click to solo or restore",
                                                    layer_hover_text(layer)
                                                ))
                                                .double_clicked()
                                            {
                                                solo_layer = Some(layer.layer_id);
                                            }
                                        },
                                    );
                                },
                            );
                        })
                    });
                }
            });
        if let Some(id) = solo_layer {
            self.toggle_layer_solo(id);
        } else if changed {
            self.layer_panel.solo = None;
            self.apply_object_visibility();
        }
    }

    fn layer_profiles_ui(&mut self, ui: &mut egui::Ui) {
        let panel = &mut self.layer_panel;
        let mut apply = None;
        let mut delete = None;
        ui.menu_button("Profiles", |ui| {
            ui.spacing_mut().item_spacing = egui::vec2(5.0, 4.0);
            ui.horizontal(|ui| {
                ui.add(
                    egui::TextEdit::singleline(&mut panel.profile_name)
                        .hint_text("Profile name")
                        .char_limit(64)
                        .desired_width(105.0),
                );
                if ui
                    .small_button("Save")
                    .on_hover_text("Save or update by name")
                    .clicked()
                {
                    let name = std::mem::take(&mut panel.profile_name);
                    panel.profile_error = panel
                        .save_profile(
                            &name,
                            self.layers
                                .iter()
                                .map(|layer| (layer.layer_id, layer.visible)),
                        )
                        .err();
                    if panel.profile_error.is_some() {
                        panel.profile_name = name;
                    }
                }
            });
            if let Some(error) = panel.profile_error {
                ui.colored_label(ecos_warning(), error);
            }
            egui::ScrollArea::vertical()
                .id_salt("layer-profiles")
                .max_height(96.0)
                .show(ui, |ui| {
                    for name in panel.profiles.keys() {
                        ui.push_id(name, |ui| {
                            ui.horizontal(|ui| {
                                if ui
                                    .small_button("×")
                                    .on_hover_text("Delete profile")
                                    .clicked()
                                {
                                    delete = Some(name.clone());
                                }
                                if ui
                                    .small_button(name)
                                    .on_hover_text("Apply profile")
                                    .clicked()
                                {
                                    apply = Some(name.clone());
                                }
                            });
                        });
                    }
                });
        });
        if let Some(name) = delete {
            panel.profile_error = None;
            panel.delete_profile(&name);
        }
        if let Some(visibility) = apply.as_deref().and_then(|name| panel.apply_profile(name)) {
            for layer in &mut self.layers {
                if let Some(visible) = visibility.get(&layer.layer_id) {
                    layer.visible = *visible;
                }
            }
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

    #[test]
    fn power_pin_preset_matches_metadata_and_layer_names_without_substrings() {
        for (name, kind) in [
            ("M1", "POWER"),
            ("MET1_PG", "ROUTING"),
            ("power_rail", ""),
            ("M2.PIN", ""),
            ("PAD3", ""),
            ("TOP-METAL2", ""),
            ("T4M1", ""),
            ("RDL1", ""),
        ] {
            assert!(
                Preset::PowerPins.includes_layer(name, kind),
                "{name} {kind}"
            );
        }
        for name in ["MET1", "V1", "SPRING", "SPINDLE", "PADDING", "POWERLESS"] {
            assert!(!Preset::PowerPins.includes_layer(name, ""), "{name}");
        }
    }

    #[test]
    fn profiles_capture_visibility_clear_solo_and_support_deletion() {
        let mut panel = LayerPanel::default();
        let visibility = BTreeMap::from([(1, true), (2, false)]);
        assert_eq!(panel.save_profile(" Pins ", visibility.clone()), Ok(()));
        panel.toggle_solo(2, visibility.clone());
        assert_eq!(panel.apply_profile("missing"), None);
        assert!(panel.solo.is_some());
        assert_eq!(panel.apply_profile("Pins"), Some(&visibility));
        assert!(panel.solo.is_none());
        assert!(panel.delete_profile("Pins"));
        assert!(!panel.delete_profile("Pins"));
        assert_eq!(panel.apply_profile("Pins"), None);
    }

    #[test]
    fn profiles_accept_updates_at_capacity_and_reject_empty_names() {
        let mut panel = LayerPanel::default();
        assert!(panel.save_profile("  ", []).is_err());
        for n in 0..PROFILE_LIMIT {
            assert_eq!(panel.save_profile(&n.to_string(), [(1, true)]), Ok(()));
        }
        assert!(panel.save_profile("extra", []).is_err());
        assert_eq!(panel.save_profile("0", [(1, false)]), Ok(()));
        assert_eq!(
            panel.apply_profile("0"),
            Some(&BTreeMap::from([(1, false)]))
        );
        assert!(panel.delete_profile("1"));
        assert_eq!(panel.save_profile("extra", []), Ok(()));
    }
}

#[test]
fn profile_persistence_survives_reload_deletion_and_corruption() {
    let root = crate::app::tests::temp_snapshot_dir("layer-profile-persistence");
    let dir = Some(root.as_path());
    let mut panel = LayerPanel::load(dir);
    panel
        .save_profile("metal", [(1, true), (2, false)])
        .unwrap();
    let mut reopened = LayerPanel::load(dir);
    assert_eq!(
        reopened.apply_profile("metal"),
        Some(&BTreeMap::from([(1, true), (2, false)]))
    );
    assert!(reopened.delete_profile("metal"));
    assert!(LayerPanel::load(dir).profiles.is_empty());
    fs::write(root.join("layer_profiles.json"), b"{").unwrap();
    assert!(LayerPanel::load(dir).profiles.is_empty());
    fs::remove_dir_all(root).unwrap();
}
