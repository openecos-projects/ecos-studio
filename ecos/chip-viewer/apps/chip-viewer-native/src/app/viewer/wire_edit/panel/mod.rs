//! Wire and power-grid editing controls shared by routing and PDN sessions.
use super::canvas::{WireObject, WireTool};
use crate::app::viewer::*;

mod properties;

#[derive(Clone)]
struct ScriptPreview {
    snapshot_epoch: u64,
    revision: u64,
    text: Arc<(String, Vec<[i32; 4]>)>,
}

fn metal(layer: &LayerUiState) -> bool {
    layer.layer_type.eq_ignore_ascii_case("routing")
}

fn power(kind: &str) -> bool {
    matches!(kind, "power" | "ground")
}

fn net_matches(kind: &str, filter: &str) -> bool {
    match filter {
        "Power" => power(kind),
        "Signal" => !power(kind),
        _ => true,
    }
}

fn net_picker(ui: &mut egui::Ui, db: &ChipViewDb, current: &mut String, filter: &str) -> bool {
    let mut changed = false;
    let search_id = ui.make_persistent_id("wire_net_filter");
    egui::ComboBox::from_label("Net")
        .selected_text(if current.is_empty() {
            "Choose net"
        } else {
            current.as_str()
        })
        .show_ui(ui, |ui| {
            let mut search: String = ui.data(|d| d.get_temp(search_id)).unwrap_or_default();
            if ui
                .add(egui::TextEdit::singleline(&mut search).hint_text("Search nets"))
                .changed()
            {
                ui.data_mut(|d| d.insert_temp(search_id, search.clone()));
            }
            let needle = search.to_lowercase();
            for net in db
                .net_metadata()
                .iter()
                .filter(|net| {
                    net_matches(&net.kind, filter)
                        && (needle.is_empty() || net.name.to_lowercase().contains(&needle))
                })
                .take(100)
            {
                if ui
                    .selectable_label(net.name == *current, &net.name)
                    .clicked()
                {
                    current.clone_from(&net.name);
                    changed = true;
                }
            }
        });
    changed
}

fn layer_picker(
    ui: &mut egui::Ui,
    label: &str,
    layers: &[LayerUiState],
    value: &mut String,
) -> bool {
    let mut changed = false;
    egui::ComboBox::from_label(label)
        .selected_text(layers.iter().find(|l| l.name == *value).map_or_else(
            || "Choose metal".into(),
            |l| format!("{} {}", l.name, l.direction),
        ))
        .show_ui(ui, |ui| {
            for layer in layers.iter().filter(|l| metal(l)) {
                ui.horizontal(|ui| {
                    crate::instance_visibility::color_swatch(ui, color32(layer.style.rgba));
                    if ui
                        .selectable_label(
                            *value == layer.name,
                            format!("{} {}", layer.name, layer.direction),
                        )
                        .clicked()
                    {
                        value.clone_from(&layer.name);
                        changed = true;
                        ui.close_menu();
                    }
                });
            }
        });
    changed
}

fn status_picker(ui: &mut egui::Ui, value: &mut String) -> bool {
    let old = value.clone();
    egui::ComboBox::from_label("Status")
        .selected_text(value.to_uppercase())
        .show_ui(ui, |ui| {
            for status in ["fixed", "routed", "cover"] {
                ui.selectable_value(value, status.to_owned(), status.to_uppercase());
            }
        });
    old != *value
}

fn via_picker(ui: &mut egui::Ui, db: &ChipViewDb, master: &mut String) -> bool {
    let old = master.clone();
    egui::ComboBox::from_label("Via master")
        .selected_text(if master.is_empty() {
            "Layer pair"
        } else {
            master.as_str()
        })
        .show_ui(ui, |ui| {
            ui.selectable_value(master, String::new(), "Layer pair");
            for via in db.via_metadata() {
                let name = if via.master_name.is_empty() {
                    &via.name
                } else {
                    &via.master_name
                };
                ui.selectable_value(master, name.clone(), name);
            }
        });
    old != *master
}

fn cuts(ui: &mut egui::Ui, rows: &mut u32, cols: &mut u32) -> bool {
    ui.label("Rows × columns");
    let rows_changed = ui
        .add(egui::DragValue::new(rows).range(1..=u32::MAX))
        .changed();
    ui.label("×");
    ui.add(egui::DragValue::new(cols).range(1..=u32::MAX))
        .changed()
        || rows_changed
}

fn coordinate(
    ui: &mut egui::Ui,
    label: &str,
    dbu: &mut i32,
    scale: Option<u32>,
    minimum: i32,
) -> bool {
    let units = scale.filter(|s| *s > 0);
    let divisor = f64::from(units.unwrap_or(1));
    let mut value = f64::from(*dbu) / divisor;
    ui.label(label);
    let response = ui.add(
        egui::DragValue::new(&mut value)
            .speed(1. / divisor)
            .range(f64::from(minimum) / divisor..=f64::from(i32::MAX) / divisor)
            .suffix(if units.is_some() { " µm" } else { " DBU" }),
    );
    if response.changed() {
        *dbu = (value * divisor).round() as i32;
    }
    response.changed()
}

impl LoadedViewer {
    pub(in crate::app::viewer) fn wire_controls(&mut self, ui: &mut egui::Ui) {
        ui.horizontal_wrapped(|ui| {
            for (tool, label) in [
                (WireTool::Select, "Select (S)"),
                (WireTool::Draw, "Draw Wire (W)"),
                (WireTool::Via, "Insert Via (V)"),
                (WireTool::Move, "Move / Stretch (M)"),
            ] {
                if ui
                    .add_enabled(
                        tool == WireTool::Select || self.wire_can_mutate(),
                        egui::Button::new(label).selected(self.wire_tools.tool == tool),
                    )
                    .clicked()
                {
                    self.wire_tools.tool = tool;
                    self.wire_tools.points.clear();
                    self.wire_changed();
                    self.ruler_tool.enabled = false;
                }
            }
            ui.add_enabled_ui(
                self.wire_can_mutate() && self.wire_tools.selected.is_some(),
                |ui| {
                    if ui.button("Delete (Del)").clicked() {
                        self.wire_delete();
                    }
                    if ui.button("Toggle FIXED (F)").clicked() {
                        self.wire_toggle_fixed();
                    }
                },
            );
            ui.separator();
            if self.edit_domain == crate::EditDomain::Pdn {
                if self.wire_tools.filter != "Power" {
                    self.wire_tools.filter = "Power".into();
                }
                ui.strong("Power");
            } else {
                for filter in ["Power", "Signal", "All"] {
                    ui.selectable_value(&mut self.wire_tools.filter, filter.into(), filter);
                }
            }
            ui.selectable_value(&mut self.wire_tools.snap_track, true, "Track");
            ui.selectable_value(&mut self.wire_tools.snap_track, false, "Grid");
        });
        let tools = &mut self.wire_tools;
        let net_kind = self.db.net_kind_for_name(&tools.net);
        if net_kind.is_none_or(|kind| !net_matches(kind, &tools.filter)) {
            let id =
                ui.make_persistent_id(("default_wire_net", self.snapshot_epoch, &tools.filter));
            tools.net = ui.data_mut(|data| {
                data.get_temp_mut_or_insert_with(id, || {
                    self.db
                        .net_metadata()
                        .iter()
                        .find(|n| net_matches(&n.kind, &tools.filter))
                        .map(|n| n.name.clone())
                        .unwrap_or_default()
                })
                .clone()
            });
        }
        if let Some(layer) = self
            .layers
            .iter()
            .find(|l| metal(l))
            .filter(|_| tools.layer.is_empty())
        {
            tools.layer.clone_from(&layer.name);
            tools.width = layer.width.max(1);
        }
        let units = self.db.snapshot().manifest().dbu_per_micron;
        ui.horizontal_wrapped(|ui| {
            let layer_changed = layer_picker(ui, "Layer", &self.layers, &mut tools.layer);
            net_picker(ui, &self.db, &mut tools.net, &tools.filter);
            let pdn = self.db.net_kind_for_name(&tools.net).is_some_and(power);
            let layer = self.layers.iter().find(|l| l.name == tools.layer);
            if layer_changed || !pdn {
                tools.width = layer.map_or(1, |l| l.width.max(1));
            }
            ui.add_enabled_ui(pdn, |ui| {
                coordinate(
                    ui,
                    "Width",
                    &mut tools.width,
                    units,
                    layer.map_or(1, |l| l.width.max(1)),
                )
            });
            status_picker(ui, &mut tools.status);
            if tools.tool == WireTool::Via {
                via_picker(ui, &self.db, &mut tools.via_master);
                if tools.via_master.is_empty() {
                    if tools.to_layer.is_empty() || tools.to_layer == tools.layer {
                        tools.to_layer = self
                            .layers
                            .iter()
                            .filter(|l| metal(l) && l.name != tools.layer)
                            .min_by_key(|l| layer.map_or(0, |a| a.order.abs_diff(l.order)))
                            .map(|l| l.name.clone())
                            .unwrap_or_default();
                    }
                    layer_picker(ui, "To layer", &self.layers, &mut tools.to_layer);
                }
                cuts(ui, &mut tools.rows, &mut tools.cols);
            }
        });
    }

    pub(in crate::app::viewer) fn wire_panel(&mut self, ui: &mut egui::Ui) {
        let counts = self.wires.summary();
        ui.label(format!(
            "Wires   {} added · {} modified · {} removed",
            counts.wires_added, counts.wires_modified, counts.wires_removed
        ));
        ui.label(format!(
            "Vias   {} added · {} modified · {} removed",
            counts.vias_added, counts.vias_modified, counts.vias_removed
        ));
        ui.horizontal_wrapped(|ui| {
            for (action, label) in [
                (SessionActionKind::Verify, "Verify"),
                (SessionActionKind::Save, "Save"),
                (SessionActionKind::Discard, "Discard"),
            ] {
                if ui
                    .add_enabled(
                        self.wire_can_mutate()
                            && self.session_dirty
                            && self.edit_bridge_available(),
                        egui::Button::new(label),
                    )
                    .clicked()
                {
                    self.request_session_action(action, false);
                }
            }
            if ui
                .add_enabled(
                    self.wire_can_mutate() && self.edit_bridge_available(),
                    egui::Button::new("Save & Resume Flow"),
                )
                .clicked()
            {
                self.request_save_and_resume_flow();
            }
        });
        if let Some(message) = &self.last_edit_result {
            ui.label(message);
        }
        let mut focus = None;
        let warnings = self.wires.local_shorts(Some(&self.db));
        ui.collapsing(format!("Local warnings ({})", warnings.len()), |ui| {
            for warning in warnings {
                let label = format!(
                    "local_short · {} · {} / {}",
                    warning.layer, warning.net, warning.other_net
                );
                if ui.link(label).clicked() {
                    focus = Some(warning.bbox);
                }
            }
        });
        for diagnostic in &self.wire_diagnostics {
            let code = diagnostic["code"].as_str().unwrap_or("Diagnostic");
            let message = diagnostic["message"].as_str().unwrap_or_default();
            let label = format!("{code} · {message}");
            if let Ok(bounds) = serde_json::from_value::<[i32; 4]>(diagnostic["bbox"].clone()) {
                if ui.link(label).clicked() {
                    focus = Some(bounds);
                }
            } else {
                ui.label(label);
            }
        }
        ui.separator();
        self.wire_properties(ui);
        let step = self.wire_step();
        ui.collapsing(format!("edit_{step}.tcl (Live)"), |ui| {
            let id = ui.make_persistent_id("live_wire_script");
            let revision = self.wires.revision();
            let preview = ui.data_mut(|data| {
                let entry = data.get_temp_mut_or_default::<Option<ScriptPreview>>(id);
                if let Some(preview) = entry
                    .as_ref()
                    .filter(|p| p.snapshot_epoch == self.snapshot_epoch && p.revision == revision)
                {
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
            if ui.button("Copy").clicked() {
                ui.ctx().copy_text(script.clone());
            }
            for (i, line) in script.lines().enumerate() {
                if ui.link(egui::RichText::new(line).monospace()).clicked() {
                    focus = bounds.get(i).copied();
                }
            }
        });
        if let Some([lx, ly, hx, hy]) = focus {
            self.focus_selected_violation(Rect32 { lx, ly, hx, hy });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_wire_panel_exposes_session_actions_to_accesskit() {
        let (dir, mut viewer) = crate::app::tests::close_test_loaded_viewer("wire-panel-actions");
        viewer.configure_domain(crate::EditDomain::Pdn);
        viewer.session_dirty = false;
        let ctx = egui::Context::default();
        ctx.enable_accesskit();
        let output = ctx.run(Default::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                viewer.wire_controls(ui);
                viewer.left_dock(ui);
            });
        });
        let tree = output.platform_output.accesskit_update.unwrap();
        let labels: Vec<_> = tree
            .nodes
            .iter()
            .filter_map(|(_, node)| node.label())
            .collect();
        for required in [
            "Wire & PG",
            "Select (S)",
            "Verify",
            "Save",
            "Discard",
            "Save & Resume Flow",
        ] {
            assert!(
                labels.contains(&required),
                "Missing {required} in {labels:?}"
            );
        }
        assert!(!viewer.has_unsaved_edits());
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }
}
