use super::*;

#[derive(Clone)]
struct ScriptPreview {
    snapshot_epoch: u64,
    revision: u64,
    text: Arc<(String, Vec<[i32; 4]>)>,
}

impl LoadedViewer {
    pub(super) fn wire_banner(&mut self, ui: &mut egui::Ui, warnings: usize) {
        let red = egui::Color32::LIGHT_RED;
        let accent = if warnings > 0 {
            red
        } else if self.readonly_while_running || self.session_dirty {
            ecos_warning()
        } else {
            ecos_accent()
        };
        let (status, status_color) = if self.readonly_while_running {
            ("Read-only", ecos_warning())
        } else if self.session_dirty {
            ("Unsaved", ecos_warning())
        } else if warnings > 0 {
            ("Review", red)
        } else {
            ("Ready", ecos_accent())
        };
        egui::Frame::new()
            .fill(accent.gamma_multiply(0.10))
            .stroke(egui::Stroke::new(1.0, accent.gamma_multiply(0.55)))
            .corner_radius(6)
            .inner_margin(egui::Margin::symmetric(8, 6))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                ui.horizontal(|ui| {
                    ui.strong(if self.edit_domain == crate::EditDomain::Pdn {
                        "Power Grid (PDN) Editor"
                    } else {
                        "Wire & PG Editor"
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.spacing_mut().item_spacing.x = 4.0;
                        ui.label(egui::RichText::new(status).size(10.5).color(status_color));
                        let (dot, _) =
                            ui.allocate_exact_size(egui::Vec2::splat(5.0), egui::Sense::hover());
                        ui.painter().circle_filled(dot.center(), 2.5, status_color);
                    });
                });
                let counts = self.wires.summary();
                ui.horizontal_wrapped(|ui| {
                    for (name, added, modified, removed) in [
                        (
                            "Wires",
                            counts.wires_added,
                            counts.wires_modified,
                            counts.wires_removed,
                        ),
                        (
                            "Vias",
                            counts.vias_added,
                            counts.vias_modified,
                            counts.vias_removed,
                        ),
                    ] {
                        let color = if added + modified + removed > 0 {
                            ecos_accent()
                        } else {
                            ecos_text_secondary()
                        };
                        ui.label(
                            egui::RichText::new(format!("{name} +{added} ~{modified} -{removed}"))
                                .small()
                                .color(color),
                        );
                    }
                    if warnings > 0 {
                        badge(ui, &format!("{warnings} warnings"), red);
                    }
                });
                field(ui, self.wire_guidance());
                if let Some(message) = &self.last_edit_result {
                    let warning = ["failed", "rejected", "error", "Wait"]
                        .iter()
                        .any(|term| message.contains(term));
                    let color = if warning { red } else { ecos_accent() };
                    ui.label(egui::RichText::new(message).small().color(color));
                }
                ui.add_space(4.0);
                ui.horizontal_wrapped(|ui| self.wire_session_actions(ui));
            });
    }

    fn wire_guidance(&self) -> &'static str {
        if self.readonly_while_running {
            return "Flow is running. Wire & PG editing is locked until the run finishes.";
        }
        match self.wire_tools.tool {
            WireTool::Draw => {
                "Click points to route orthogonally. Press Enter to finish or Esc to cancel."
            }
            WireTool::Via => {
                "Click canvas to insert a via using the layer and array settings below."
            }
            WireTool::Move => {
                "Drag a wire segment or endpoint handle on the canvas to move or stretch."
            }
            WireTool::Select if self.session_dirty => {
                "Run Verify to check local DRC, or Save & Resume Flow to write edits."
            }
            WireTool::Select => {
                "Pick an editing tool below or click a wire/via on the canvas to inspect."
            }
        }
    }

    fn wire_session_actions(&mut self, ui: &mut egui::Ui) {
        let enabled = self.wire_can_mutate() && self.edit_bridge_available();
        for (action, label, tip) in [
            (
                SessionActionKind::Verify,
                "Verify",
                "Check wire and via edits for violations",
            ),
            (
                SessionActionKind::Save,
                "Save",
                "Write the pending geometry edits",
            ),
            (
                SessionActionKind::Discard,
                "Discard",
                "Discard pending geometry edits",
            ),
        ] {
            if ui
                .add_enabled(
                    enabled && self.session_dirty,
                    egui::Button::new(label).small(),
                )
                .on_hover_text(tip)
                .on_disabled_hover_text(
                    "Requires unsaved edits and an available edit bridge while editing is unlocked",
                )
                .clicked()
            {
                self.request_session_action(action, false);
            }
        }
        let mut label = egui::RichText::new("Save & Resume Flow").small().strong();
        if enabled {
            label = label.color(ecos_accent());
        }
        if ui
            .add_enabled(enabled, egui::Button::new(label).small())
            .clicked()
        {
            self.request_save_and_resume_flow();
        }
    }

    pub(super) fn warning_panel(&mut self, ui: &mut egui::Ui, count: usize) {
        let mut title = egui::RichText::new(format!("Local warnings ({count})"));
        if count > 0 {
            title = title.color(egui::Color32::LIGHT_RED);
        }
        let mut focus = None;
        egui::CollapsingHeader::new(title)
            .id_salt(("wire_diagnostics", count > 0))
            .default_open(count > 0)
            .show(ui, |ui| {
                settings_card(ui, |ui| {
                    if count == 0 {
                        field(ui, "No local shorts or verify diagnostics.");
                    }
                    for w in self.wires.local_shorts(Some(&self.db)) {
                        if ui
                            .link(format!(
                                "local_short · {} · {} / {}",
                                w.layer, w.net, w.other_net
                            ))
                            .clicked()
                        {
                            focus = Some(w.bbox);
                        }
                    }
                    for diagnostic in &self.wire_diagnostics {
                        let code = diagnostic["code"].as_str().unwrap_or("Diagnostic");
                        let message = diagnostic["message"].as_str().unwrap_or_default();
                        let label = format!("{code} · {message}");
                        if let Ok(bounds) =
                            serde_json::from_value::<[i32; 4]>(diagnostic["bbox"].clone())
                        {
                            if ui.link(label).clicked() {
                                focus = Some(bounds);
                            }
                        } else {
                            ui.label(label);
                        }
                    }
                })
            });
        if let Some([lx, ly, hx, hy]) = focus {
            self.focus_selected_violation(Rect32 { lx, ly, hx, hy });
        }
    }

    pub(super) fn script_panel(&mut self, ui: &mut egui::Ui) {
        let step = self.wire_step();
        egui::CollapsingHeader::new(format!("edit_{step}.tcl (Live)"))
            .default_open(self.session_dirty)
            .show(ui, |ui| {
                let id = ui.make_persistent_id("live_wire_script");
                let revision = self.wires.revision();
                let preview = ui.data_mut(|data| {
                    let entry = data.get_temp_mut_or_default::<Option<ScriptPreview>>(id);
                    if let Some(preview) = entry.as_ref().filter(|p| {
                        p.snapshot_epoch == self.snapshot_epoch && p.revision == revision
                    }) {
                        return Arc::clone(&preview.text);
                    }
                    let preview = Arc::new((
                        self.wires.render_preview_script(step),
                        self.wires.preview_bounds(),
                    ));
                    *entry = Some(ScriptPreview {
                        snapshot_epoch: self.snapshot_epoch,
                        revision,
                        text: Arc::clone(&preview),
                    });
                    preview
                });
                let (script, bounds) = preview.as_ref();
                let copy_id = id.with("copied");
                let duration = Duration::from_millis(1500);
                ui.horizontal(|ui| {
                    field(
                        ui,
                        &format!("{} ops · {} lines", bounds.len(), script.lines().count()),
                    );
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let copied = ui
                            .data(|d| d.get_temp::<Instant>(copy_id))
                            .is_some_and(|t| t.elapsed() < duration);
                        if ui
                            .small_button(if copied { "Copied" } else { "Copy Tcl" })
                            .clicked()
                        {
                            ui.ctx().copy_text(script.clone());
                            ui.data_mut(|d| d.insert_temp(copy_id, Instant::now()));
                            ui.ctx().request_repaint_after(duration);
                        }
                    });
                });
                egui::Frame::new()
                    .fill(ui.visuals().extreme_bg_color)
                    .stroke(ui.visuals().widgets.noninteractive.bg_stroke)
                    .corner_radius(4)
                    .inner_margin(egui::Margin::symmetric(6, 4))
                    .show(ui, |ui| {
                        egui::ScrollArea::vertical()
                            .id_salt("wire_tcl_live_preview")
                            .max_height(175.)
                            .auto_shrink([false, true])
                            .show(ui, |ui| {
                                ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Wrap);
                                for (i, line) in script.lines().enumerate() {
                                    let color = if line.trim_start().starts_with('#') {
                                        ecos_text_secondary()
                                    } else {
                                        ecos_text_primary()
                                    };
                                    let response = ui.selectable_label(
                                        false,
                                        egui::RichText::new(line).monospace().small().color(color),
                                    );
                                    if let Some(&[lx, ly, hx, hy]) = bounds.get(i) {
                                        if response
                                            .on_hover_text("Click to zoom to geometry")
                                            .clicked()
                                        {
                                            self.focus_selected_violation(Rect32 {
                                                lx,
                                                ly,
                                                hx,
                                                hy,
                                            });
                                        }
                                    }
                                }
                            });
                    });
            });
    }
}
