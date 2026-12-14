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

/// Allocate independent clipped children so one pane cannot scroll or widen its sibling.
pub(crate) fn split_panes(
    ui: &mut egui::Ui,
    salt: &str,
    initial: f32,
    minimum_heights: [f32; 2],
) -> (egui::Ui, egui::Ui) {
    let id = ui.make_persistent_id(salt);
    let rect = ui.available_rect_before_wrap();
    let height = (rect.height() - 7.0).max(1.0);
    let [min_top, min_bottom] = minimum_heights;
    let min_top = min_top.min(height * initial);
    let min_bottom = min_bottom.min(height * (1.0 - initial));
    let maximum = (height - min_bottom).max(min_top);
    let ratio = ui.data(|d| d.get_temp::<f32>(id)).unwrap_or(initial);
    let top = (height * ratio).clamp(min_top, maximum);
    let handle = rect
        .with_min_y(rect.top() + top)
        .with_max_y(rect.top() + top + 7.0);
    let response = ui
        .interact(handle, id, egui::Sense::drag())
        .on_hover_cursor(egui::CursorIcon::ResizeVertical);
    if response.dragged() {
        let next = (top + response.drag_delta().y).clamp(min_top, maximum);
        ui.data_mut(|d| d.insert_temp(id, next / height));
        ui.ctx().request_repaint();
    }
    ui.painter()
        .hline(handle.x_range(), handle.center().y, (1.0, ecos_border()));
    ui.painter().hline(
        handle.center().x - 16.0..=handle.center().x + 16.0,
        handle.center().y,
        (
            3.0,
            if response.hovered() || response.dragged() {
                ecos_accent()
            } else {
                ecos_text_secondary()
            },
        ),
    );
    ui.advance_cursor_after_rect(rect);
    let mut child = |bounds: egui::Rect| {
        let mut pane = ui.new_child(egui::UiBuilder::new().max_rect(bounds));
        pane.set_clip_rect(bounds.intersect(ui.clip_rect()));
        pane
    };
    (
        child(rect.with_max_y(handle.top())),
        child(rect.with_min_y(handle.bottom())),
    )
}

impl LoadedViewer {
    pub(in crate::app) fn show_left_dock(&mut self, ctx: &egui::Context, panels: &mut SidePanels) {
        if std::mem::take(&mut self.reveal_left_dock) {
            panels.left_collapsed = false;
        }
        if panels.left_collapsed {
            return;
        }
        let mut dock = egui::SidePanel::left("chip_viewer_left_dock")
            .width_range(248.0..=680.0)
            .default_width(276.0)
            .resizable(true);
        // Override the remembered width for just one frame, then resume drag resizing.
        if let Some(width) = self.requested_dock_width.take() {
            dock = dock.exact_width(width);
        }
        dock.show(ctx, |ui| self.left_dock(ui));
    }

    pub(in crate::app) fn default_analysis_dock(&self) -> LeftDockTab {
        match self.analysis_tab {
            AnalysisTab::Timing if self.timing.is_some() || self.timing_loading.is_some() => {
                LeftDockTab::Timing
            }
            AnalysisTab::ClockTree if self.clock_tree.is_some() => LeftDockTab::Clock,
            _ if self.has_analysis_panel() => LeftDockTab::Analysis,
            _ if self.timing.is_some() || self.timing_loading.is_some() => LeftDockTab::Timing,
            _ if self.clock_tree.is_some() => LeftDockTab::Clock,
            _ => LeftDockTab::Query,
        }
    }

    pub(in crate::app) fn activate_analysis_dock(&mut self, tab: LeftDockTab) {
        self.left_dock_tab = Some(tab);
        self.reveal_left_dock = true;
        self.switching_analysis = false;
        self.analysis_tab_user_selected = true;
        match tab {
            LeftDockTab::Timing => self.analysis_tab = AnalysisTab::Timing,
            LeftDockTab::Clock => {
                self.analysis_tab = AnalysisTab::ClockTree;
                if let Some(tree) = self.clock_tree.as_mut().filter(|tree| !tree.is_open()) {
                    tree.open_graph();
                }
            }
            LeftDockTab::Analysis => self.analysis_tab = self.default_analysis_tab(),
            LeftDockTab::Query
            | LeftDockTab::Macros
            | LeftDockTab::Inspect
            | LeftDockTab::WireEdit => {}
        }
    }

    pub(in crate::app) fn show_diagnostics(&mut self, panels: &mut SidePanels) {
        panels.left_collapsed = false;
        self.left_dock_tab = Some(LeftDockTab::Inspect);
        self.open_diagnostics = true;
    }

    pub(in crate::app) fn left_dock(&mut self, ui: &mut egui::Ui) {
        let macros = self.macro_staging.is_some();
        let analysis = self.has_analysis_panel();
        let timing = self.timing.is_some() || self.timing_loading.is_some();
        let clock = self.clock_tree.is_some();
        let active = self
            .left_dock_tab
            .filter(|tab| match tab {
                LeftDockTab::WireEdit => self.edit_domain.is_wire(),
                LeftDockTab::Macros => macros,
                LeftDockTab::Timing => timing,
                LeftDockTab::Clock => clock,
                LeftDockTab::Analysis => analysis,
                _ => true,
            })
            .unwrap_or_else(|| {
                if self.edit_domain.is_wire() {
                    LeftDockTab::WireEdit
                } else if macros || (!timing && !clock) {
                    LeftDockTab::initial(macros, analysis)
                } else {
                    self.default_analysis_dock()
                }
            });
        let mut tab = active;
        let wide = ui.available_width() >= 360.0;
        ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing.x = 2.0;
            ui.spacing_mut().button_padding.x = 3.0;
            if matches!(active, LeftDockTab::Timing | LeftDockTab::Clock)
                && ui
                    .small_button(if wide { "«" } else { "»" })
                    .on_hover_text(if wide { "Compact dock" } else { "Widen dock" })
                    .clicked()
            {
                self.requested_dock_width = Some(if wide { 276.0 } else { 460.0 });
                ui.ctx().request_repaint();
            }
            for (candidate, label, available) in [
                (
                    LeftDockTab::WireEdit,
                    "Wire & PG",
                    self.edit_domain.is_wire(),
                ),
                (LeftDockTab::Macros, "Macros", macros),
                (LeftDockTab::Timing, "Timing", timing),
                (LeftDockTab::Clock, "Clock", clock),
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
                    if matches!(
                        tab,
                        LeftDockTab::Timing | LeftDockTab::Clock | LeftDockTab::Analysis
                    ) {
                        self.activate_analysis_dock(tab);
                    } else {
                        self.left_dock_tab = Some(tab);
                        self.switching_analysis = false;
                    }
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
            LeftDockTab::Analysis => self.analysis_sidebar(ui),
            LeftDockTab::Timing => self.timing_sidebar(ui),
            LeftDockTab::Clock => self.clock_tree_controls(ui),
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
                self.minimap_button(ui);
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
