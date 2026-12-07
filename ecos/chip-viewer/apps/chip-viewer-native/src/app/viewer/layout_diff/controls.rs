use super::*;

impl LayoutDiff {
    pub(super) fn controls(
        &mut self,
        ui: &mut egui::Ui,
        db: &ChipViewDb,
        layers: &[LayerUiState],
        snapshot_epoch: u64,
    ) -> Option<Rect32> {
        if self.baseline.is_some() {
            self.sync_filters(layers, db, snapshot_epoch);
        }
        let mut focus = None;
        egui::CollapsingHeader::new("Layout Diff")
            .default_open(self.baseline.is_some() || self.is_loading() || self.error.is_some())
            .show(ui, |ui| {
                let input = ui.add(
                    egui::TextEdit::singleline(&mut self.path_input)
                        .hint_text("Baseline manifest path"),
                );
                let enter = input.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
                ui.horizontal(|ui| {
                    let can_load = !self.path_input.trim().is_empty() && self.loading.is_none();
                    if ui
                        .add_enabled(can_load, egui::Button::new("Load"))
                        .clicked()
                        || (can_load && enter)
                    {
                        let _ = self
                            .set_manifest(Some(PathBuf::from(self.path_input.trim())), ui.ctx());
                    }
                    if ui
                        .add_enabled(
                            self.baseline.is_some()
                                || self.loading.is_some()
                                || self.error.is_some(),
                            egui::Button::new("Clear"),
                        )
                        .clicked()
                    {
                        let _ = self.set_manifest(None, ui.ctx());
                    }
                });
                if let Some(pending) = self.loading.as_ref().filter(|pending| !pending.cleared) {
                    ui.horizontal(|ui| {
                        ui.spinner();
                        ui.label(format!("Loading {}", pending.path.display()));
                    });
                }
                if let Some(error) = &self.error {
                    ui.colored_label(ecos_warning(), format!("Error — {error}"));
                }
                let Some(baseline) = &self.baseline else {
                    if !self.is_loading() && self.error.is_none() {
                        ui.label("Baseline: None");
                    }
                    return;
                };
                ui.label(format!(
                    "Active · {}",
                    baseline.db.snapshot().manifest().path.display()
                ));
                ui.checkbox(&mut self.enabled, "Enable Diff Overlay");
                if !self.enabled {
                    return;
                }
                let mut show_added = !self.hide_added;
                let mut show_removed = !self.hide_removed;
                ui.checkbox(
                    &mut show_added,
                    egui::RichText::new("Show Added").color(ADDED),
                );
                ui.checkbox(
                    &mut show_removed,
                    egui::RichText::new("Show Removed").color(REMOVED),
                );
                (self.hide_added, self.hide_removed) = (!show_added, !show_removed);
                ui.checkbox(&mut self.dim_unchanged, "Dim Unchanged");
                if let Some(solo) = &self.solo {
                    if ui
                        .small_button(format!("Show all diff layers · {}", solo.label()))
                        .clicked()
                    {
                        self.solo = None;
                    }
                }
                let filter = self.sync_filters(layers, db, snapshot_epoch);
                let result = self.sidebar_result(&filter);
                if self.worker.is_some() || result.is_none() {
                    ui.label("Computing viewport diff…");
                }
                if let Some(result) = result {
                    let geometry::Counts {
                        added,
                        removed,
                        unchanged,
                    } = &result.totals;
                    ui.label(format!(
                        "Added {added} · Removed {removed} · Unchanged {unchanged}"
                    ));
                    if result.truncated {
                        ui.colored_label(
                            ecos_warning(),
                            "Shape limit reached. Counts are partial. Zoom in for exact results.",
                        );
                    }
                }

                let has_changes = result.is_some_and(|r| {
                    (!filter.hide_added && r.totals.added > 0)
                        || (!filter.hide_removed && r.totals.removed > 0)
                });
                let (first, next) = if result.is_some() || !self.jumps.is_empty() {
                    ui.horizontal_wrapped(|ui| {
                        let first = ui
                            .add_enabled(has_changes, egui::Button::new("Jump to First Diff"))
                            .clicked();
                        let next = ui
                            .add_enabled(
                                has_changes || !self.jumps.is_empty(),
                                egui::Button::new("Next Diff"),
                            )
                            .clicked();
                        (first, next)
                    })
                    .inner
                } else {
                    (false, false)
                };

                let mut picked = None;
                if let Some(result) = result {
                    egui::Grid::new("diff_layer_deltas")
                        .striped(true)
                        .show(ui, |ui| {
                            ui.strong("Layer");
                            ui.strong("+");
                            ui.strong("−");
                            ui.strong("=");
                            ui.end_row();
                            for (layer, counts) in &result.layers {
                                if ui
                                    .selectable_label(
                                        self.solo.as_ref() == Some(layer),
                                        layer.label(),
                                    )
                                    .on_hover_text("Solo this layer in the diff overlay")
                                    .clicked()
                                {
                                    picked = Some(layer.clone());
                                }
                                ui.label(counts.added.to_string());
                                ui.label(counts.removed.to_string());
                                ui.label(counts.unchanged.to_string());
                                ui.end_row();
                            }
                        });
                }
                if let Some(layer) = picked {
                    self.solo = (self.solo.as_ref() != Some(&layer)).then_some(layer);
                    self.sync_filters(layers, db, snapshot_epoch);
                } else if first || next {
                    focus = self.advance_jump(first, &filter);
                }
            });
        focus
    }
}
