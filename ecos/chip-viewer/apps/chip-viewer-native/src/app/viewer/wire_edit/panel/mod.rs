//! Wire and power-grid editing controls shared by routing and PDN sessions.
use super::canvas::{WireObject, WireTool};
use crate::app::viewer::*;

mod properties;
mod session;
mod setup;
mod widgets;
use super::domain::{metal, net_matches, power};
use widgets::*;

impl LoadedViewer {
    pub(in crate::app::viewer) fn wire_panel(&mut self, ui: &mut egui::Ui) {
        self.ensure_wire_tool_defaults();
        ui.set_width(ui.available_width());
        let warnings = self.wires.local_shorts(Some(&self.db)).len() + self.wire_diagnostics.len();
        self.wire_banner(ui, warnings);
        self.tool_panel(ui);
        self.setup_panel(ui);
        heading(ui, "SELECTED OBJECT");
        settings_card(ui, |ui| self.wire_properties(ui));
        self.warning_panel(ui, warnings);
        self.script_panel(ui);
    }

    fn tool_panel(&mut self, ui: &mut egui::Ui) {
        heading(ui, "TOOLS");
        let width = ((ui.available_width() - 6.) / 2.).max(96.);
        let mutable = self.wire_can_mutate();
        for pair in [
            [WireTool::Select, WireTool::Draw],
            [WireTool::Via, WireTool::Move],
        ] {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 6.;
                for tool in pair {
                    if tool_tile_button(
                        ui,
                        width,
                        tool,
                        self.wire_tools.tool == tool,
                        mutable || tool == WireTool::Select,
                    ) {
                        self.wire_tools.tool = tool;
                        self.wire_tools.points.clear();
                        self.wire_changed();
                        self.ruler_tool.enabled = false;
                    }
                }
            });
        }
        heading(ui, "ACTIONS & HISTORY");
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 6.;
            ui.add_enabled_ui(mutable && self.wire_tools.selected.is_some(), |ui| {
                ui.visuals_mut().widgets.hovered.fg_stroke.color = egui::Color32::LIGHT_RED;
                if ui
                    .add_sized([width, 26.], egui::Button::new("Delete (Del)"))
                    .clicked()
                {
                    self.wire_delete();
                }
            });
            if ui
                .add_enabled(
                    mutable && self.wire_tools.selected.is_some(),
                    egui::Button::new("Toggle FIXED (F)").min_size(egui::vec2(width, 26.)),
                )
                .clicked()
            {
                self.wire_toggle_fixed();
            }
        });
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 6.;
            if ui
                .add_enabled(
                    mutable && (self.wires.can_undo() || !self.wire_tools.points.is_empty()),
                    egui::Button::new("Undo").min_size(egui::vec2(width, 24.)),
                )
                .on_hover_text("Undo last wire/via edit (Ctrl+Z)")
                .clicked()
            {
                if self.wire_tools.points.pop().is_none() {
                    self.wires.undo();
                }
                self.wire_changed();
            }
            if ui
                .add_enabled(
                    mutable && self.wires.can_redo(),
                    egui::Button::new("Redo").min_size(egui::vec2(width, 24.)),
                )
                .on_hover_text("Redo wire/via edit (Ctrl+Shift+Z)")
                .clicked()
            {
                self.wires.redo();
                self.wire_changed();
            }
        });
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
                ui.set_width(248.);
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
            "Draw Wire (W)",
            "Insert Via (V)",
            "Move / Stretch (M)",
            "Delete (Del)",
            "Toggle FIXED (F)",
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

    #[test]
    fn via_setup_fits_the_narrow_dock_in_both_themes() {
        let (dir, mut viewer) = crate::app::tests::close_test_loaded_viewer("wire-panel-width");
        viewer.configure_domain(crate::EditDomain::Routing);
        viewer.wire_tools.tool = WireTool::Via;
        for theme in [UiTheme::Light, UiTheme::Dark] {
            let ctx = egui::Context::default();
            apply_ecos_theme(&ctx, theme);
            let mut content_width = 0.;
            for _ in 0..2 {
                let _ = ctx.run(Default::default(), |ctx| {
                    egui::SidePanel::left("dock")
                        .exact_width(248.)
                        .show(ctx, |ui| {
                            let available = ui.available_width();
                            viewer.wire_panel(ui);
                            content_width = ui.min_rect().width() - available;
                        });
                });
            }
            assert!(
                content_width < 1.,
                "Panel exceeds the dock width by {content_width} px"
            );
        }
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wire_domain_omits_top_context_bar_in_2d() {
        let (dir, mut viewer) = crate::app::tests::close_test_loaded_viewer("wire-context-bar");
        let ctx = egui::Context::default();
        for domain in [crate::EditDomain::Pdn, crate::EditDomain::Routing] {
            viewer.configure_domain(domain);
            viewer.view_mode = ViewMode::TwoD;
            viewer.ruler_tool.enabled = false;
            assert!(ctx
                .run(Default::default(), |ctx| viewer.context_bar(ctx))
                .shapes
                .is_empty());
        }
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }
}
