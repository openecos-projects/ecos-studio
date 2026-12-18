//! Authenticated Studio control channel. Persistence stays with the ECCDB file bridge.
mod focus;
mod reload;

use super::*;
use crate::ipc::{
    client::Client,
    protocol::{Command, Selection, State, StudioCommand, ViewerEvent, ViewerMode},
};
pub(super) use focus::studio_shape_id;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, clap::ValueEnum, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum UiTheme {
    #[default]
    Dark,
    Light,
}

pub(super) struct Bridge {
    client: Client,
    step: Option<String>,
    domain: Option<String>,
    last_state: Option<State>,
    last_selection: Selection,
    reload: Option<reload::Request>,
}

impl ChipViewerApp {
    pub(crate) fn with_studio(
        mut self,
        ctx: &egui::Context,
        theme: UiTheme,
        connection: Option<(u16, String)>,
        step: Option<String>,
        domain: Option<String>,
    ) -> Self {
        self.theme = theme;
        if let Some((port, token)) = connection {
            let mode = match &self.state {
                ViewerState::Loading(v) if v.edit_enabled => ViewerMode::Edit,
                _ => ViewerMode::View,
            };
            let ctx = ctx.clone();
            if let Some(client) = Client::start(
                port,
                ViewerEvent::hello(token, mode, theme, domain.as_deref()),
                Arc::new(move || ctx.request_repaint()),
            ) {
                self.studio = Some(Box::new(Bridge {
                    client,
                    step,
                    domain,
                    last_state: None,
                    last_selection: Selection::default(),
                    reload: None,
                }));
            }
        }
        self
    }

    pub(super) fn close_studio(&mut self) {
        if let Some(bridge) = self.studio.take() {
            bridge.client.close();
        }
    }

    pub(super) fn poll_studio(&mut self, ctx: &egui::Context) {
        let Some(bridge) = &mut self.studio else {
            return;
        };
        const PER_FRAME: usize = 16;
        for _ in 0..PER_FRAME {
            let Command { request_id, action } = match bridge.client.try_command() {
                Ok(cmd) => cmd,
                Err(mpsc::TryRecvError::Empty) => return,
                Err(mpsc::TryRecvError::Disconnected) => {
                    // A failed control channel must never release a running flow's freeze.
                    if let ViewerState::Loaded(viewer) = &mut self.state {
                        viewer.studio_reloading = false;
                    }
                    self.studio = None;
                    return;
                }
            };
            let ViewerState::Loaded(viewer) = &mut self.state else {
                let result = match action {
                    StudioCommand::SetTheme { theme } => {
                        self.theme = theme;
                        apply_ecos_theme(ctx, theme);
                        Ok(())
                    }
                    StudioCommand::RaiseWindow => {
                        raise_window(ctx);
                        Ok(())
                    }
                    _ => Err("No ECCDB snapshot is ready".into()),
                };
                bridge.reply(request_id, result);
                continue;
            };
            let mut reply_to = request_id;
            let result = bridge.dispatch(viewer, ctx, &mut self.theme, action, &mut reply_to);
            bridge.publish(viewer, self.theme);
            bridge.reply(reply_to, result);
        }
        ctx.request_repaint();
    }

    pub(super) fn studio_controls(&mut self, ctx: &egui::Context) {
        let ViewerState::Loaded(viewer) = &mut self.state else {
            return;
        };
        if let Some(bridge) = &mut self.studio {
            bridge.finish_reload(viewer, self.theme);
        }
        if viewer.studio_updating || self.studio.is_some() && viewer.edit_enabled {
            egui::TopBottomPanel::top("studio_flow_controls").show(ctx, |ui| {
                if viewer.studio_updating {
                    ui.label("Flow running (read-only)");
                } else if ui
                    .add_enabled(
                        !viewer.session_dirty && !viewer.studio_busy(),
                        egui::Button::new("Resume Flow"),
                    )
                    .clicked()
                {
                    if let Some(bridge) = &self.studio {
                        if bridge.client.send(ViewerEvent::ResumeFlow {
                            step: bridge.step.clone(),
                        }) {
                            viewer.studio_updating = true;
                            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                        }
                    }
                }
            });
        }
    }

    pub(super) fn publish_studio(&mut self) {
        let ViewerState::Loaded(viewer) = &mut self.state else {
            return;
        };
        let Some(bridge) = &mut self.studio else {
            return;
        };
        bridge.publish(viewer, self.theme);
    }
}

impl LoadedViewer {
    pub(super) fn studio_busy(&self) -> bool {
        self.studio_reloading
            || self.pending_reload.is_some()
            || self.pending_native_save.is_some()
            || self.pending_session_action.is_some()
            || self.macro_interaction.is_some()
            || matches!(
                self.pan_drag.mode(),
                Some(CanvasDragMode::MacroMove | CanvasDragMode::RouteMove { .. })
            )
            || self.confirm_workspace_sync
            || self.close_confirmation_visible
    }

    fn require_clean(&self) -> Result<(), String> {
        if self.session_dirty || self.studio_busy() {
            return Err("Save or discard pending edits and wait for the current operation".into());
        }
        Ok(())
    }

    fn check_edit(&self, epoch: u64, revision: u64) -> Result<(), String> {
        if !self.edit_enabled || self.studio_updating || self.studio_busy() {
            return Err("This layout is read-only or busy".into());
        }
        if epoch > MAX_JAVASCRIPT_SAFE_INTEGER
            || revision > MAX_JAVASCRIPT_SAFE_INTEGER
            || epoch != self.snapshot_epoch
            || self
                .native_canvas
                .as_ref()
                .is_none_or(|scene| scene.session().revision() != revision)
        {
            return Err("The ECCDB snapshot or edit revision changed".into());
        }
        Ok(())
    }
}

impl Bridge {
    fn reply(&self, id: Option<String>, result: Result<(), String>) {
        if let Some(id) = id {
            self.client.send(ViewerEvent::ack(id, result));
        }
    }

    fn publish(&mut self, viewer: &LoadedViewer, theme: UiTheme) {
        let Some(canvas) = viewer.native_canvas.as_ref() else {
            return;
        };
        let state = State {
            mode: if viewer.edit_enabled {
                ViewerMode::Edit
            } else {
                ViewerMode::View
            },
            manifest_path: Some(canvas.source().authority_path().clone()),
            step: self.step.clone(),
            edit_domain: self.domain.clone(),
            theme,
            dirty: viewer.session_dirty,
            busy: viewer.studio_busy()
                || (!viewer.edit_enabled
                    && (viewer.analysis_loader.is_some()
                        || viewer.timing_loading.is_some()
                        || viewer.map_loading.is_some())),
            snapshot_updating: viewer.studio_updating,
            snapshot_epoch: viewer.snapshot_epoch,
            revision: canvas.session().revision(),
        };
        if self.last_state.as_ref() != Some(&state)
            && self.client.send(ViewerEvent::StateChanged(state.clone()))
        {
            self.last_state = Some(state);
        }
        let selection = viewer.studio_selection();
        if self.last_selection != selection
            && self
                .client
                .send(ViewerEvent::SelectionChanged(selection.clone()))
        {
            self.last_selection = selection;
        }
    }

    fn dispatch(
        &mut self,
        viewer: &mut LoadedViewer,
        ctx: &egui::Context,
        theme: &mut UiTheme,
        cmd: StudioCommand,
        reply_to: &mut Option<String>,
    ) -> Result<(), String> {
        use StudioCommand::*;
        if matches!(cmd, FocusTarget(_) | SetOverlay { .. }) && viewer.studio_busy() {
            return Err("Wait for the current layout operation".into());
        }
        match cmd {
            MoveShape {
                expected_epoch,
                expected_version,
                shape_id,
                instance_name,
                requested_bbox,
            } => {
                if self.domain.as_deref() != Some("macro") {
                    return Err("Macro editing is not active".into());
                }
                viewer.check_edit(expected_epoch, expected_version)?;
                viewer.ipc_move_shape(expected_version, shape_id, &instance_name, requested_bbox)
            }
            DiscardEdits {
                expected_epoch,
                expected_version,
            } => {
                if self.domain.as_deref() != Some("macro") {
                    return Err("Macro editing is not active".into());
                }
                viewer.check_edit(expected_epoch, expected_version)?;
                viewer.ipc_discard_edits(expected_version)
            }
            SetTheme { theme: value } => {
                *theme = value;
                apply_ecos_theme(ctx, value);
                Ok(())
            }
            RaiseWindow => {
                raise_window(ctx);
                Ok(())
            }
            NotifySnapshotUpdating { .. } => {
                viewer.require_clean()?;
                viewer.clear_route_preview();
                viewer.studio_updating = true;
                Ok(())
            }
            ClearSnapshotUpdating => {
                if viewer.studio_reloading || viewer.pending_reload.is_some() {
                    return Err("Snapshot reload in progress".into());
                }
                viewer.studio_updating = false;
                Ok(())
            }
            SwitchStep {
                step,
                manifest_path,
                edit_domain,
                mut sidecars,
            } => {
                if edit_domain
                    .as_ref()
                    .is_some_and(|domain| Some(domain) != self.domain.as_ref())
                {
                    return Err("Switching the edit domain requires a new session".into());
                }
                sidecars.manifest = Some(manifest_path);
                self.start_reload(viewer, Some(step), sidecars, reply_to, ctx)
            }
            ReloadSnapshot(paths) => self.start_reload(viewer, None, paths, reply_to, ctx),
            SetOverlay {
                kind,
                name,
                enabled,
            } => viewer.set_studio_overlay(&kind, name.as_deref(), enabled),
            FocusTarget(target) => {
                let raise = target.raise_window.unwrap_or(true);
                viewer.focus_studio_target(target)?;
                if raise {
                    raise_window(ctx);
                }
                Ok(())
            }
        }
    }
}

fn raise_window(ctx: &egui::Context) {
    ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
}

#[cfg(test)]
mod tests;
