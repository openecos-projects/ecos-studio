//! Layout composition independent of geometry preparation and playback.
use super::ReplayApp;
use crate::replay::console_style as palette;
use egui::Color32;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ViewMode {
    TwoD,
    Split,
    ThreeD,
}

impl ReplayApp {
    pub(super) fn effective_view_mode(&self) -> ViewMode {
        if !self.view3d.enabled {
            ViewMode::TwoD
        } else if self.view_mode == ViewMode::ThreeD {
            ViewMode::ThreeD
        } else {
            ViewMode::Split
        }
    }

    pub(super) fn three_d_supported(&self) -> bool {
        self.view3d
            .state
            .as_ref()
            .is_some_and(|state| state.device.limits().max_storage_buffers_per_shader_stage > 0)
    }

    pub(super) fn set_view_mode(&mut self, mode: ViewMode) {
        let enabled = mode != ViewMode::TwoD;
        if enabled != self.view3d.enabled {
            self.set_three_d(enabled);
        }
        if self.view3d.enabled == enabled {
            if mode == ViewMode::ThreeD && self.view_mode != mode {
                if let Some(state) = &self.view3d.state {
                    super::gpu_mesh::release_resources(state);
                }
            }
            self.view_mode = mode;
        }
    }
}

impl ReplayApp {
    pub(super) fn main_views(&mut self, ui: &mut egui::Ui) {
        if self.is_report_only_display() {
            self.report_stage(ui);
        } else {
            match self.effective_view_mode() {
                ViewMode::TwoD => self.layout2d(ui),
                ViewMode::Split => ui.columns(2, |columns| {
                    self.layout2d(&mut columns[0]);
                    self.canvas3d(&mut columns[1]);
                }),
                ViewMode::ThreeD => self.canvas3d(ui),
            }
        }
    }

    fn layout2d(&mut self, ui: &mut egui::Ui) {
        ui.allocate_ui_with_layout(
            egui::vec2(ui.available_width(), 24.0),
            egui::Layout::left_to_right(egui::Align::Center),
            |ui| super::console_style::heading(ui, "2D LAYOUT"),
        );
        let rect = ui.available_rect_before_wrap();
        let hud = (!self.show_harden_signoff()).then(|| self.paint_caption(ui, rect));
        self.canvas(ui, hud);
    }
    pub(super) fn clock_dock(&mut self, ui: &mut egui::Ui) {
        if !self.clock_tree_error.is_empty() {
            ui.small(&self.clock_tree_error);
        }
        if !self.clock_overlay.error.is_empty() {
            ui.colored_label(
                palette::themed(Color32::LIGHT_YELLOW, palette::amber()),
                &self.clock_overlay.error,
            );
        }
        if self.clock_overlay.missing > 0 {
            ui.colored_label(
                palette::themed(Color32::LIGHT_YELLOW, palette::amber()),
                format!(
                    "{} branches have no verified geometry",
                    self.clock_overlay.missing
                ),
            );
        }
        if let Some(tree) = &mut self.clock_tree {
            if let Some(target) = tree.embedded_ui(ui) {
                self.focus_clock_target(target);
            }
        }
    }
}
