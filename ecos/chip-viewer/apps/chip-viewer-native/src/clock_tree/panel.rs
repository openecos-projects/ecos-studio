use std::sync::Arc;

use super::{
    analysis_label, layout_target_for_node, measurement, stage_label, status_label, ClockTreePanel,
    LayoutTarget,
};

impl ClockTreePanel {
    pub(crate) fn open_graph(&mut self) {
        self.open = true;
        self.collapsed.clear();
        self.rows_dirty = true;
        self.center_root_view = false;
        self.fit_tree_view = true;
    }

    pub(crate) fn sidebar(&mut self, ui: &mut egui::Ui) -> Option<LayoutTarget> {
        ui.horizontal(|ui| {
            ui.strong("CLOCK TREE");
            self.poll(ui.ctx());
            if let Some(data) = self.data.clone().filter(|d| !d.view.clocks.is_empty()) {
                let previous = self.clock;
                egui::ComboBox::from_id_salt("clock_tree_clock")
                    .width(ui.available_width())
                    .truncate()
                    .selected_text(&data.view.clocks[self.clock].info.name)
                    .show_ui(ui, |ui| {
                        for (index, clock) in data.view.clocks.iter().enumerate() {
                            ui.selectable_value(&mut self.clock, index, &clock.info.name);
                        }
                    });
                if previous != self.clock {
                    self.reset_clock();
                }
            }
        });
        if let Some(error) = &self.error {
            ui.colored_label(egui::Color32::LIGHT_RED, "Clock tree unavailable");
            ui.label(error);
            ui.label("The physical layout remains available.");
            if ui.button("Retry").clicked() {
                self.started = false;
                self.error = None;
            }
            return None;
        }
        let Some(data) = self.data.as_ref().map(Arc::clone) else {
            ui.spinner();
            ui.label("Loading clock tree…");
            return None;
        };
        let unavailable = "unavailable";
        let rc_corner = if data.view.rc_corner.is_empty() {
            unavailable
        } else {
            &data.view.rc_corner
        };
        let liberty_corner = if data.view.liberty_corner.is_empty() {
            unavailable
        } else {
            &data.view.liberty_corner
        };
        let model = match data.view.analysis_source {
            Some(chipgeom_format::ClockTreeAnalysisSource::CtsFastSta) => {
                "Committed CTS FastSTA estimate; not signoff timing.".to_string()
            }
            Some(chipgeom_format::ClockTreeAnalysisSource::IstaTypical) => {
                "iSTA propagated clock timing from extracted parasitics.".to_string()
            }
            _ => "Hierarchy only; insertion timing is not available.".to_string(),
        };
        ui.add(
            egui::Label::new(
                egui::RichText::new(format!(
                    "{} · {} · {}",
                    stage_label(data.view.stage),
                    status_label(data.view.status),
                    analysis_label(data.view.analysis_source)
                ))
                .small(),
            )
            .truncate(),
        )
        .on_hover_text(format!(
            "{model}\nRC {rc_corner} · Liberty {liberty_corner} · {:.1}°C\n{}",
            data.view.meta.temperature_c, data.view.diagnostics
        ));
        if data.view.clocks.is_empty() {
            ui.label("No clocks in this snapshot.");
            return None;
        }
        let summary = &data.view.clocks[self.clock].summary;
        let ns = |value: Option<f64>| value.map_or_else(|| "—".into(), |v| format!("{v:.3} ns"));
        ui.horizontal_wrapped(|ui| {
            for metric in [
                format!("Skew {}", ns(summary.skew_ns())),
                format!("Min {}", ns(summary.earliest.map(|v| v.0))),
                format!("Max {}", ns(summary.latest.map(|v| v.0))),
                format!("{} sinks", summary.sink_count),
                format!("{}–{} buffers", summary.min_buffers, summary.max_buffers),
            ] {
                ui.add(
                    egui::Button::new(egui::RichText::new(metric).size(11.0))
                        .wrap_mode(egui::TextWrapMode::Extend)
                        .fill(ui.visuals().faint_bg_color)
                        .stroke(egui::Stroke::NONE)
                        .sense(egui::Sense::hover()),
                );
            }
        });
        let id = ui.make_persistent_id("clock_drawer");
        let expanded = ui.data(|d| d.get_temp::<bool>(id)).unwrap_or(true);
        if expanded {
            let (mut graph, mut details) =
                crate::app::split_panes(ui, "clock_split", 0.70, [220.0, 90.0]);
            let action = self.draw_graph(&mut graph, super::graph::GraphHost::LeftDock);
            let details_action = self.details(&mut details, &data.view, id, expanded);
            return details_action.or(action);
        }
        let graph = {
            let bounds = ui.available_rect_before_wrap();
            let mut graph = ui.new_child(
                egui::UiBuilder::new().max_rect(bounds.with_max_y(bounds.bottom() - 24.0)),
            );
            graph.set_clip_rect(graph.max_rect().intersect(ui.clip_rect()));
            ui.advance_cursor_after_rect(graph.max_rect());
            self.draw_graph(&mut graph, super::graph::GraphHost::LeftDock)
        };
        self.details(ui, &data.view, id, expanded).or(graph)
    }

    fn details(
        &mut self,
        ui: &mut egui::Ui,
        view: &chip_view_db::clock_tree::ClockTreeView,
        id: egui::Id,
        expanded: bool,
    ) -> Option<LayoutTarget> {
        let heading = ui.horizontal(|ui| {
            let (_, arrow) = ui.allocate_exact_size(egui::vec2(14.0, 14.0), egui::Sense::click());
            egui::collapsing_header::paint_default_icon(
                ui,
                if expanded { 1.0 } else { 0.0 },
                &arrow,
            );
            arrow.union(ui.add(egui::Label::new("Selected Node").sense(egui::Sense::click())))
        });
        if heading.inner.clicked() {
            ui.data_mut(|d| d.insert_temp(id, !expanded));
            ui.ctx().request_repaint();
        }
        if !expanded {
            return None;
        }
        let mut action = None;
        egui::ScrollArea::vertical()
            .id_salt("clock_tree_details")
            .show(ui, |ui| {
                self.layout_match_picker(ui, view);
                let index = &view.clocks[self.clock];
                if let Some(status) = &self.location_status {
                    ui.colored_label(egui::Color32::YELLOW, status);
                }
                if self.selected.is_none() {
                    ui.small("Click a node to inspect it and locate it in the layout.");
                }
                ui.small(format!("{} nodes · {} timed sinks · {} issues", index.nodes.len(),
                    index.summary.valid_sink_count, index.summary.issue_count));
                for diagnostic in &index.diagnostics {
                    ui.colored_label(egui::Color32::YELLOW, diagnostic);
                }
                if let Some(selected) = self.selected.filter(|value| *value < index.nodes.len()) {
                    let node = &index.nodes[selected];
                    let stats = &index.stats[selected];
                    ui.separator();
                    ui.strong(&node.name);
                    ui.label(format!("{:?} · {}", node.kind, node.master));
                    ui.label(format!("Insertion: {}", measurement(node.arrival_ns, "ns")));
                    ui.label(format!("Slew: {}", measurement(node.slew_ns, "ns")));
                    ui.label(format!(
                        "Subtree: {} sinks · spread {}",
                        stats.sink_count,
                        measurement(stats.skew_ns(), "ns")
                    ));
                    for issue in &index.issues[selected] {
                        ui.colored_label(egui::Color32::LIGHT_RED, issue);
                    }
                    if node.position_valid {
                        if ui.button("Locate in layout").clicked() {
                            action = Some(layout_target_for_node(index, selected));
                        }
                    } else {
                        ui.colored_label(
                            egui::Color32::YELLOW,
                            "No physical position in this snapshot; layout location is unavailable.",
                        );
                    }
                    ui.collapsing("Timing states", |ui| {
                        if node.timing_states.is_empty() {
                            ui.label("Unavailable");
                        }
                        for state in &node.timing_states {
                            ui.label(format!(
                                "{:?} source / {:?} local · arrival {}, slew {} · {}",
                                state.source_edge,
                                state.local_edge,
                                measurement(state.arrival_ns, "ns"),
                                measurement(state.slew_ns, "ns"),
                                state.scenario
                            ));
                        }
                    });
                    ui.collapsing("Clock nets", |ui| {
                        let mut nets = std::collections::HashSet::new();
                        for &edge_index in &index.edges_for_node[selected] {
                            let edge = &index.edges[edge_index];
                            if (edge.from == selected || edge.to == selected)
                                && !edge.net_name.is_empty()
                                && nets.insert(&edge.net_name)
                            {
                                if ui.link(&edge.net_name).clicked() {
                                    action = Some(LayoutTarget::Net(edge.net_name.clone()));
                                }
                            }
                        }
                    });
                }
            });
        action
    }

    fn layout_match_picker(
        &mut self,
        ui: &mut egui::Ui,
        view: &chip_view_db::clock_tree::ClockTreeView,
    ) {
        if self.pending_layout_matches.is_empty() {
            if let Some(status) = &self.layout_sync_status {
                ui.colored_label(egui::Color32::YELLOW, status);
            }
            return;
        }
        ui.separator();
        ui.colored_label(
            egui::Color32::YELLOW,
            format!(
                "{} clock-tree nodes match the layout selection.",
                self.pending_layout_matches.len()
            ),
        );
        ui.label("Choose the node to synchronize.");
        let labels: Vec<String> = self
            .pending_layout_matches
            .iter()
            .filter_map(|matched| {
                let clock = view.clocks.get(matched.clock)?;
                let node = clock.nodes.get(matched.node)?;
                Some(format!(
                    "{} · {} · {:?}",
                    clock.info.name, node.name, node.kind
                ))
            })
            .collect();
        if labels.is_empty() {
            self.pending_layout_matches.clear();
            self.layout_sync_status = None;
            return;
        }
        let choice = self.pending_layout_choice.min(labels.len() - 1);
        self.pending_layout_choice = choice;
        egui::ComboBox::from_id_salt("clock_tree_layout_match")
            .width(ui.available_width())
            .truncate()
            .selected_text(&labels[choice])
            .show_ui(ui, |ui| {
                for (index, label) in labels.iter().enumerate() {
                    ui.selectable_value(&mut self.pending_layout_choice, index, label);
                }
            });
        let chosen = self
            .pending_layout_matches
            .get(self.pending_layout_choice)
            .copied();
        ui.horizontal(|ui| {
            if ui.button("Open match").clicked() {
                if let Some(matched) = chosen {
                    self.apply_layout_match(matched);
                }
            }
            if ui.button("Dismiss").clicked() {
                self.pending_layout_matches.clear();
                self.pending_layout_choice = 0;
                self.layout_sync_status = None;
            }
        });
        if let Some(status) = &self.layout_sync_status {
            ui.label(status);
        }
    }
}
