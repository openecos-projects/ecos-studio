use super::*;

pub(super) fn dock_heading(ui: &mut egui::Ui, label: &str, collapsed: bool) -> egui::Response {
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 3.0;
        let (_, arrow) = ui.allocate_exact_size(egui::vec2(12.0, 14.0), egui::Sense::click());
        egui::collapsing_header::paint_default_icon(ui, if collapsed { 0.0 } else { 1.0 }, &arrow);
        let title = ui.add(
            egui::Label::new(
                egui::RichText::new(label)
                    .size(12.0)
                    .strong()
                    .color(ecos_text_primary()),
            )
            .sense(egui::Sense::click()),
        );
        arrow.union(title)
    })
    .inner
}

impl LeftDockTab {
    fn initial(macros: bool, analysis: bool) -> Self {
        if macros {
            Self::Macros
        } else if analysis {
            Self::Analysis
        } else {
            Self::Query
        }
    }
}

impl LoadedViewer {
    pub(in crate::app) fn show_diagnostics(&mut self, panels: &mut SidePanels) {
        panels.left_collapsed = false;
        self.left_dock_tab = Some(LeftDockTab::Inspect);
        self.open_diagnostics = true;
    }

    pub(in crate::app) fn left_dock(&mut self, ui: &mut egui::Ui) {
        let macros = self.macro_staging.is_some();
        let analysis = self.has_analysis_panel();
        let active = self
            .left_dock_tab
            .filter(|tab| match tab {
                LeftDockTab::WireEdit => self.edit_domain.is_wire(),
                LeftDockTab::Macros => macros,
                LeftDockTab::Analysis => analysis,
                _ => true,
            })
            .unwrap_or_else(|| {
                if self.edit_domain.is_wire() {
                    LeftDockTab::WireEdit
                } else {
                    LeftDockTab::initial(macros, analysis)
                }
            });
        let mut tab = active;
        ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing.x = 2.0;
            for (candidate, label, available) in [
                (
                    LeftDockTab::WireEdit,
                    "Wire & PG",
                    self.edit_domain.is_wire(),
                ),
                (LeftDockTab::Macros, "Macros", macros),
                (LeftDockTab::Analysis, "Analysis", analysis),
                (LeftDockTab::Query, "Query", true),
                (
                    LeftDockTab::Inspect,
                    if self.selected.is_some() {
                        "Inspect •"
                    } else {
                        "Inspect"
                    },
                    true,
                ),
            ] {
                if available && ui.selectable_label(active == candidate, label).clicked() {
                    tab = candidate;
                    self.left_dock_tab = Some(tab);
                    self.switching_analysis = false;
                }
            }
        });
        ui.separator();
        match tab {
            LeftDockTab::WireEdit => {
                egui::ScrollArea::vertical()
                    .id_salt("wire_edit")
                    .show(ui, |ui| self.wire_panel(ui));
            }
            LeftDockTab::Query => self.query_panel(ui),
            LeftDockTab::Macros => {
                ui.add_enabled_ui(!self.readonly_while_running, |ui| self.macro_toolbar(ui));
            }
            LeftDockTab::Analysis => {
                egui::ScrollArea::vertical()
                    .id_salt("analysis_workspace")
                    .show(ui, |ui| self.analysis_sidebar(ui));
            }
            LeftDockTab::Inspect => {
                egui::ScrollArea::vertical()
                    .id_salt("inspection_workspace")
                    .show(ui, |ui| {
                        self.selection_panel(ui);
                        ui.separator();
                        let open = std::mem::take(&mut self.open_diagnostics);
                        let diagnostics = egui::CollapsingHeader::new("Design & Diagnostics")
                            .open(open.then_some(true))
                            .show(ui, |ui| self.diagnostics_panel(ui));
                        if open {
                            diagnostics
                                .header_response
                                .scroll_to_me(Some(egui::Align::Min));
                        }
                    });
            }
        }
    }

    pub(in crate::app) fn status_bar(&mut self, ui: &mut egui::Ui, panels: &mut SidePanels) {
        ui.horizontal_centered(|ui| {
            let name = self
                .db
                .snapshot()
                .manifest()
                .design_name
                .as_deref()
                .unwrap_or("Layout");
            ui.scope(|ui| {
                ui.set_max_width(180.0);
                ui.add(egui::Label::new(name).truncate())
                    .on_hover_text(name);
            });
            ui.separator();
            if let Some(step) = self.step_catalog.current() {
                status_pill(ui, &step.label, ecos_text_secondary());
                ui.separator();
            }
            status_pill(
                ui,
                if self.view_mode == ViewMode::TwoD {
                    "2D"
                } else {
                    "3D"
                },
                ecos_text_primary(),
            );
            if self.edit_enabled {
                status_pill(
                    ui,
                    if self.session_dirty {
                        "EDIT • Unsaved"
                    } else {
                        "EDIT"
                    },
                    ecos_warning(),
                );
            } else if self.edit_domain.is_wire() {
                let domain = if self.edit_domain == crate::EditDomain::Pdn {
                    "PDN"
                } else {
                    "WIRE"
                };
                if self.session_dirty {
                    status_pill(ui, &format!("{domain} • Unsaved"), ecos_warning());
                } else {
                    status_pill(ui, domain, ecos_accent());
                }
                use wire_edit::WireTool;
                let tool = match self.wire_tools.tool {
                    WireTool::Select => None,
                    WireTool::Draw => Some("Draw Wire"),
                    WireTool::Via => Some("Insert Via"),
                    WireTool::Move => Some("Move / Stretch"),
                };
                if let Some(tool) = tool {
                    status_pill(ui, tool, ecos_text_secondary());
                }
            }
            self.solo_badge(ui, false);
            self.object_solo_badge(ui, false);
            self.diff_badge(ui);
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ui.small_button("Diagnostics").clicked() {
                    self.show_diagnostics(panels);
                }
                status_pill(
                    ui,
                    if self.is_gpu_active() { "GPU" } else { "CPU" },
                    ecos_text_secondary(),
                );
                ui.separator();
                if let Some(count) = self.visible_shape_count() {
                    ui.small(format!("{count} shapes"));
                } else {
                    ui.small("Counting shapes…");
                }
                ui.add(
                    egui::Label::new(
                        egui::RichText::new(&self.cursor_readout)
                            .small()
                            .monospace(),
                    )
                    .truncate(),
                )
                .on_hover_text(&self.cursor_readout);
            });
        });
    }

    pub(super) fn right_dock(&mut self, ui: &mut egui::Ui) {
        ui.spacing_mut().item_spacing.y = 3.0;
        ui.spacing_mut().interact_size.y = 20.0;
        ui.spacing_mut().button_padding = egui::vec2(4.0, 2.0);
        let height = ui.available_height();
        let layer_height = physical_height(height, self.layers_collapsed, self.objects_collapsed);
        ui.allocate_ui_with_layout(
            egui::vec2(ui.available_width(), layer_height),
            egui::Layout::top_down(egui::Align::Min),
            |ui| {
                self.sidebar_physical_layers_section(ui);
            },
        );
        ui.separator();
        self.sidebar_drawing_data_section(ui);
    }
}

fn status_pill(ui: &mut egui::Ui, label: &str, color: egui::Color32) {
    egui::Frame::NONE
        .fill(ui.visuals().faint_bg_color)
        .stroke(egui::Stroke::new(1.0, ecos_border()))
        .corner_radius(4)
        .inner_margin(egui::Margin::symmetric(4, 1))
        .show(ui, |ui| {
            ui.label(egui::RichText::new(label).size(11.0).strong().color(color));
        });
}

fn physical_height(height: f32, layers_collapsed: bool, objects_collapsed: bool) -> f32 {
    if layers_collapsed {
        24.0
    } else if objects_collapsed {
        (height - 34.0).max(24.0)
    } else {
        height * 0.58
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn initial_workspace_follows_available_tools() {
        for (m, a, expected) in [
            (true, true, LeftDockTab::Macros),
            (true, false, LeftDockTab::Macros),
            (false, true, LeftDockTab::Analysis),
            (false, false, LeftDockTab::Query),
        ] {
            assert_eq!(LeftDockTab::initial(m, a), expected);
        }
    }
    #[test]
    fn expanded_section_inherits_dock_height() {
        assert_eq!(physical_height(800.0, false, false), 464.0);
        assert_eq!(physical_height(800.0, false, true), 766.0);
        assert_eq!(physical_height(800.0, true, false), 24.0);
    }
}
