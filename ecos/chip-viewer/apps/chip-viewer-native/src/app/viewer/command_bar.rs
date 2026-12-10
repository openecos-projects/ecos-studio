use super::*;

impl LoadedViewer {
    pub(in crate::app) fn command_bar(&mut self, ui: &mut egui::Ui) {
        for (mode, label) in [(ViewMode::TwoD, "2D"), (ViewMode::ThreeD, "3D")] {
            let enabled = mode == ViewMode::TwoD || self.is_gpu_active();
            let response = ui
                .add_enabled(
                    enabled,
                    egui::Button::new(label).selected(self.view_mode == mode),
                )
                .on_disabled_hover_text(
                    "3D view requires hardware acceleration (running in CPU fallback)",
                )
                .on_hover_text(if mode == ViewMode::ThreeD {
                    "Orbit the extruded metal stack"
                } else {
                    "Plan-view layout canvas"
                });
            if response.clicked() && self.view_mode != mode {
                match mode {
                    ViewMode::ThreeD => self.switch_to_3d_mode(),
                    ViewMode::TwoD => self.switch_to_2d_mode(),
                }
            }
        }
        ui.separator();
        self.step_switcher(ui);
        if ui
            .button("Fit")
            .on_hover_text("Fit layout to view")
            .clicked()
        {
            self.focus_animation = None;
            self.pan_drag.reset();
            if self.view_mode == ViewMode::ThreeD {
                self.view3d_fitted = false;
            } else {
                self.queue_fit_view();
            }
        }
        self.navigation_toolbar(ui);
        self.dim_control(ui);
        ui.separator();
        let ruler_response = ui
            .add_sized(
                egui::vec2(30.0, 26.0),
                egui::Button::new("").selected(self.ruler_tool.enabled),
            )
            .on_hover_text("Measure (Ruler)");
        paint_ruler_tool_icon(ui.painter(), ruler_response.rect, ecos_text_primary());
        if ruler_response.clicked() {
            self.ruler_tool.toggle();
            self.pan_drag.reset();
        }
        ui.separator();
        let dbu_per_micron = self.db.snapshot().manifest().dbu_per_micron;
        for unit in [CoordinateUnit::Dbu, CoordinateUnit::Micron] {
            ui.add_enabled_ui(unit.is_available(dbu_per_micron), |ui| {
                ui.selectable_value(&mut self.coordinate_unit, unit, unit.label());
            });
        }
        let can_reload = self.pending_edit.is_none()
            && self.draft.is_none()
            && self.pending_reload.is_none()
            && !(self.edit_domain.is_wire() && self.session_dirty);
        if ui
            .add_enabled(can_reload, egui::Button::new("↻"))
            .on_hover_text("Reload geometry snapshot")
            .clicked()
        {
            match self.reload_snapshot(ReloadCompletion::notify(
                "geometry snapshot reloaded",
                "failed to reload geometry",
            )) {
                Ok(()) => {
                    self.last_edit_result = Some("reloading geometry snapshot...".to_string());
                }
                Err(err) => {
                    self.last_edit_result = Some(format!("failed to reload geometry: {err}"));
                }
            }
        }
        self.screenshot_button(ui);
        self.screenshot.status_ui(ui);
        if self.edit_enabled && !self.edit_domain.is_wire() {
            ui.separator();
            let action_pending = self.pending_session_action.is_some();
            let can_manage_session = !self.readonly_while_running
                && self.pending_edit.is_none()
                && self.draft.is_none()
                && !action_pending;
            if ui
                .add_enabled(
                    can_manage_session && self.session_dirty,
                    egui::Button::new(egui::RichText::new("Save").size(13.0))
                        .min_size(egui::vec2(28.0, 26.0))
                        .selected(self.session_dirty),
                )
                .on_hover_text("Save uncommitted layout edits")
                .clicked()
            {
                self.request_session_action(SessionActionKind::Save, false);
            }
            if ui
                .add_enabled(
                    can_manage_session && self.session_dirty,
                    egui::Button::new(egui::RichText::new("Discard").size(13.0))
                        .min_size(egui::vec2(28.0, 26.0)),
                )
                .on_hover_text("Discard uncommitted layout edits")
                .clicked()
            {
                self.request_session_action(SessionActionKind::Discard, false);
            }
            if self.macro_staging.is_some() {
                let save_blocker = macro_save_blocker(self.macro_staging.as_ref());
                let can_resume = can_manage_session
                    && save_blocker.is_none()
                    && (!self.session_dirty || self.edit_bridge_available());
                let label = if self.session_dirty {
                    "Save & Resume"
                } else {
                    "Resume Flow"
                };
                if ui
                    .add_enabled(
                        can_resume,
                        egui::Button::new(egui::RichText::new(label).size(13.0).strong().color(
                            if can_resume {
                                ecos_accent()
                            } else {
                                ecos_text_secondary()
                            },
                        ))
                        .min_size(egui::vec2(36.0, 26.0)),
                    )
                    .on_hover_text("Save macro_location.tcl and resume the paused ECOS Studio flow")
                    .on_disabled_hover_text(
                        save_blocker
                            .as_deref()
                            .unwrap_or("Wait for the current edit to finish"),
                    )
                    .clicked()
                {
                    self.request_save_and_resume_flow();
                }
            }

            let status = if self.pending_session_action.is_some() {
                "Pending"
            } else if self.session_dirty {
                "Unsaved"
            } else if !self.edit_bridge_available() {
                "Offline"
            } else {
                ""
            };
            if !status.is_empty() {
                ui.colored_label(ecos_warning(), status);
            }
            if let Some(result) = &self.last_edit_result {
                ui.add_sized(
                    [94.0, 20.0],
                    egui::Label::new(egui::RichText::new(result).small()).truncate(),
                )
                .on_hover_text(result);
            }
        }
        self.diff_badge(ui);
    }
    pub(in crate::app) fn help_button(&mut self, ui: &mut egui::Ui) {
        if ui
            .add_sized(
                egui::vec2(28.0, 26.0),
                egui::Button::new(
                    egui::RichText::new("?")
                        .strong()
                        .size(13.0)
                        .color(ecos_accent()),
                )
                .selected(self.shortcuts_overlay_visible),
            )
            .on_hover_text("Keyboard Shortcuts (?)")
            .clicked()
        {
            self.shortcuts_overlay_visible = !self.shortcuts_overlay_visible;
        }
    }
    pub(in crate::app) fn context_bar(&mut self, ctx: &egui::Context) {
        if self.view_mode == ViewMode::TwoD
            && !self.ruler_tool.controls_visible()
            && !self.edit_domain.is_wire()
        {
            return;
        }
        egui::TopBottomPanel::top("chip_viewer_context_bar").show(ctx, |ui| {
            if self.view_mode == ViewMode::TwoD {
                if self.edit_domain.is_wire() {
                    self.wire_controls(ui);
                }
                if self.ruler_tool.controls_visible() {
                    self.ruler_tool.controls(ui);
                }
                return;
            }
            ui.horizontal_wrapped(|ui| self.scene_controls(ui));
        });
    }
    fn scene_controls(&mut self, ui: &mut egui::Ui) {
        if ui
            .small_button("Iso")
            .on_hover_text("Isometric camera (Key: 2 / I)")
            .clicked()
        {
            self.camera_ctrl_3d.set_iso();
        }
        if ui
            .small_button("Top")
            .on_hover_text("Look down from +Z (Key: 1 / T)")
            .clicked()
        {
            self.camera_ctrl_3d.set_top();
        }
        if ui
            .small_button("Front")
            .on_hover_text("Look across the stack (Key: 3)")
            .clicked()
        {
            self.camera_ctrl_3d.set_front();
        }
        ui.separator();
        if ui
            .selectable_label(self.show_3d_grid, "Grid")
            .on_hover_text("Toggle floor grid (Shift+G)")
            .clicked()
        {
            self.show_3d_grid = !self.show_3d_grid;
        }
        ui.separator();
        self.scene_presets(ui);
        ui.label(
            egui::RichText::new("Shading")
                .small()
                .color(ecos_text_secondary()),
        );
        let mut shading = self.shading_style_3d;
        egui::ComboBox::from_id_salt("shading_style_combo")
            .width(96.0)
            .selected_text(shading.label())
            .show_ui(ui, |ui| {
                for s in crate::canvas_gpu3d::ShadingStyle::ALL {
                    ui.selectable_value(&mut shading, *s, s.label());
                }
            });
        if shading != self.shading_style_3d {
            self.shading_style_3d = shading;
            ui.ctx().request_repaint();
        }
        ui.separator();
        ui.label(
            egui::RichText::new("Lighting")
                .small()
                .color(ecos_text_secondary()),
        );
        let mut lighting = self.lighting_preset_3d;
        egui::ComboBox::from_id_salt("lighting_preset_combo")
            .width(100.0)
            .selected_text(lighting.label())
            .show_ui(ui, |ui| {
                for l in chip_display::LightingPreset::ALL {
                    ui.selectable_value(&mut lighting, *l, l.label());
                }
            });
        if lighting != self.lighting_preset_3d {
            self.lighting_preset_3d = lighting;
            ui.ctx().request_repaint();
        }
        ui.separator();
        ui.menu_button(
            format!("Z {:.2}×", self.camera_ctrl_3d.target.z_scale),
            |ui| crate::controls3d::scale(ui, &mut self.camera_ctrl_3d.target.z_scale),
        );
        let label = if self.slice_3d != Default::default() {
            egui::RichText::new("Slice ●").color(ecos_accent())
        } else {
            "Slice".into()
        };
        ui.menu_button(label, |ui| crate::controls3d::slice(ui, &mut self.slice_3d));
    }
    fn scene_presets(&mut self, ui: &mut egui::Ui) {
        use crate::canvas_gpu3d::ShadingStyle;
        use chip_display::{ColorTheme, LightingPreset};
        ui.menu_button("Preset", |ui| {
            for (label, description, theme, shading, lighting) in [
                (
                    "Engineering",
                    "Foundry Palette + PBR Normal + Studio Lighting",
                    ColorTheme::Foundry,
                    ShadingStyle::Normal,
                    LightingPreset::Studio,
                ),
                (
                    "EDA Classic",
                    "Classic Rainbow + PBR Normal + Laboratory Neutral Light",
                    ColorTheme::Classic,
                    ShadingStyle::Normal,
                    LightingPreset::Laboratory,
                ),
                (
                    "Die Shot",
                    "DieShot Realistic Metals + Optical Thin-Film Iridescence + Studio Lighting",
                    ColorTheme::DieShot,
                    ShadingStyle::Iridescent,
                    LightingPreset::Studio,
                ),
                (
                    "Diorama",
                    "Playful Palette + Cartoon Cel-Shading + Softbox Lighting",
                    ColorTheme::Playful,
                    ShadingStyle::Cartoon,
                    LightingPreset::Softbox,
                ),
                (
                    "Cyber",
                    "Cyber Palette + Tech Wireframe + Blueprint Light",
                    ColorTheme::Cyber,
                    ShadingStyle::Tech,
                    LightingPreset::Blueprint,
                ),
            ] {
                if ui.button(label).on_hover_text(description).clicked() {
                    self.shading_style_3d = shading;
                    self.lighting_preset_3d = lighting;
                    self.apply_palette(theme);
                    ui.close_menu();
                    ui.ctx().request_repaint();
                }
            }
        });
    }
}
