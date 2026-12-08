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
            self.camera_sync.invalidate();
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
                ViewMode::Split => self.split_views(ui),
                ViewMode::ThreeD => self.canvas3d(ui),
            }
        }
    }

    fn split_views(&mut self, ui: &mut egui::Ui) {
        let (rect, _) = ui.allocate_exact_size(ui.available_size(), egui::Sense::hover());
        let divider = 7.0_f32.min(rect.width());
        let width = rect.width() - divider;
        let divider_rect = |ratio| {
            egui::Rect::from_min_size(
                rect.min + egui::vec2(width * ratio, 0.0),
                egui::vec2(divider, rect.height()),
            )
        };
        let drag = ui
            .interact(
                divider_rect(self.split_ratio),
                ui.id().with("split"),
                egui::Sense::click_and_drag(),
            )
            .on_hover_cursor(egui::CursorIcon::ResizeHorizontal);
        self.split_ratio = resize(
            self.split_ratio,
            drag.drag_delta().x,
            width,
            drag.double_clicked(),
        );
        let bar = divider_rect(self.split_ratio);
        let ink = if drag.hovered() || drag.dragged() {
            palette::cyan()
        } else {
            palette::border()
        };
        ui.painter()
            .vline(bar.center().x, bar.y_range(), egui::Stroke::new(1.0, ink));
        let pane = |ui: &mut egui::Ui, bounds| {
            let mut pane = ui.new_child(
                egui::UiBuilder::new()
                    .max_rect(bounds)
                    .layout(egui::Layout::top_down(egui::Align::Min)),
            );
            pane.set_clip_rect(ui.clip_rect().intersect(bounds));
            pane
        };
        self.layout2d(&mut pane(
            ui,
            egui::Rect::from_min_max(rect.min, bar.left_bottom()),
        ));
        self.canvas3d(&mut pane(
            ui,
            egui::Rect::from_min_max(bar.right_top(), rect.max),
        ));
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

fn resize(ratio: f32, dx: f32, width: f32, reset: bool) -> f32 {
    if reset {
        0.5
    } else if width > 0.0 {
        (ratio + dx / width).clamp(0.20, 0.80)
    } else {
        ratio
    }
}
#[test]
fn split_drag_clamps_and_double_click_centers() {
    assert_eq!(resize(0.5, 50., 200., false), 0.75);
    assert_eq!(resize(0.5, -500., 200., false), 0.20);
    assert_eq!(resize(0.5, 500., 200., false), 0.80);
    assert_eq!(resize(0.80, 500., 0., true), 0.5);
}
