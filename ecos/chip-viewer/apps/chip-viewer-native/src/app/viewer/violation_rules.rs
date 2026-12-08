use super::*;

/// Visibility, ordering and layer selection shared by both checker browsers.
#[derive(Default)]
pub(super) struct Rules {
    solo: Option<(String, Vec<bool>)>,
    sort_name: bool,
    pub(super) layer: Option<String>,
    pub(super) focus: Option<String>,
}

impl Rules {
    pub(super) fn toggle(&mut self, states: &mut [DrcTypeState], target: &str) {
        let snapshot = match self.solo.take() {
            Some((name, values)) if name == target => {
                for (state, visible) in states.iter_mut().zip(values) {
                    state.visible = visible;
                }
                return;
            }
            Some((_, values)) => values,
            None => states.iter().map(|s| s.visible).collect(),
        };
        self.focus = None;
        self.solo = Some((target.to_owned(), snapshot));
        for state in states {
            state.visible = state.name == target;
        }
    }

    pub(super) fn show(
        &mut self,
        ui: &mut egui::Ui,
        states: &mut [DrcTypeState],
        reviewed: usize,
    ) -> bool {
        let mut changed = false;
        let total: usize = states.iter().map(|s| s.total_count).sum();
        ui.horizontal(|ui| {
            ui.strong(format!("{total} violations · {} rules", states.len()));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                for (label, value) in [("None", false), ("All", true)] {
                    if ui.small_button(label).clicked() {
                        self.solo = None;
                        self.focus = None;
                        for s in states.iter_mut() {
                            s.visible = value;
                        }
                        changed = true;
                    }
                }
            });
        });
        ui.small(format!("{reviewed} reviewed"));
        let mut counts = BTreeMap::new();
        for state in states.iter() {
            for (layer, count) in &state.layer_counts {
                *counts.entry(layer.to_ascii_uppercase()).or_insert(0usize) += count;
            }
        }
        ui.horizontal_wrapped(|ui| {
            changed |= ui.selectable_value(&mut self.layer, None, "All").changed();
            for (name, count) in counts {
                changed |= ui
                    .selectable_value(
                        &mut self.layer,
                        Some(name.clone()),
                        format!("{name} ({})", layers::compact_count(count)),
                    )
                    .changed();
            }
        });
        let mut toggle = None;
        if let Some((name, _)) = &self.solo {
            if layers::visibility_badge(
                ui,
                &format!("Solo: {name}"),
                true,
                "Restore rule visibility",
            ) {
                toggle = Some(name.clone());
            }
        }
        egui::CollapsingHeader::new(format!("RULES ({})", states.len()))
            .id_salt("rules")
            .default_open(true)
            .show(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.small("Sort");
                    ui.selectable_value(&mut self.sort_name, false, "Count");
                    ui.selectable_value(&mut self.sort_name, true, "Name");
                });
                let mut order: Vec<_> = (0..states.len()).collect();
                order.sort_by(|&i, &j| {
                    let name = states[i].name.cmp(&states[j].name);
                    if self.sort_name {
                        name
                    } else {
                        states[j].total_count.cmp(&states[i].total_count).then(name)
                    }
                });
                egui::ScrollArea::vertical()
                    .id_salt("rule-list")
                    .max_height(140.0)
                    .show(ui, |ui| {
                        for i in order {
                            let s = &mut states[i];
                            ui.horizontal(|ui| {
                                if ui.checkbox(&mut s.visible, "").changed() {
                                    self.solo = None;
                                    self.focus = None;
                                    changed = true;
                                }
                                let name_width = (ui.available_width()
                                    - 90.0
                                    - ui.spacing().item_spacing.x * 2.0)
                                    .max(18.0);
                                let details = s
                                    .layer_counts
                                    .iter()
                                    .map(|(l, c)| format!("{l}: {c}"))
                                    .collect::<Vec<_>>()
                                    .join("\n");
                                if ui
                                    .add_sized(
                                        [name_width, 18.0],
                                        egui::Button::new(&s.name)
                                            .selected(self.focus.as_ref() == Some(&s.name))
                                            .truncate(),
                                    )
                                    .on_hover_text(format!("{}\n{details}", s.name))
                                    .clicked()
                                {
                                    self.focus = if self.focus.as_ref() == Some(&s.name) {
                                        None
                                    } else {
                                        Some(s.name.clone())
                                    };
                                    changed = true;
                                }
                                if layers::row_controls(
                                    ui,
                                    s.total_count,
                                    &s.name,
                                    self.solo.as_ref().is_some_and(|(name, _)| *name == s.name),
                                    "Restore rule visibility",
                                ) {
                                    toggle = Some(s.name.clone());
                                }
                            });
                        }
                    });
            });
        if let Some(target) = toggle {
            self.toggle(states, &target);
            changed = true;
        }
        changed
    }
}
