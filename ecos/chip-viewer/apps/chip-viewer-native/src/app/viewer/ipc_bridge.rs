mod focus;

use super::layout_diff::ComparisonUpdate;
use analysis_loader::SnapshotSidecars;

use super::*;
use crate::ipc::{
    client::Client,
    protocol::{Command, Selection, SnapshotPaths, State, StudioCommand, ViewerEvent, ViewerMode},
};

pub(in crate::app) struct IpcBridge {
    client: Client,
    mode: ViewerMode,
    last_selection: Selection,
    selection_version: Option<(u64, Option<ShapeId>)>,
    last_state: Option<State>,
    updating: Option<String>,
    reload_request: Option<String>,
    compare_request: Option<String>,
}

impl IpcBridge {
    fn new(client: Client, mode: ViewerMode) -> Self {
        Self {
            client,
            mode,
            last_selection: Selection::default(),
            selection_version: None,
            last_state: None,
            updating: None,
            reload_request: None,
            compare_request: None,
        }
    }

    fn reply(&self, request_id: Option<String>, result: Result<(), String>) {
        if let Some(id) = request_id {
            self.client.send(ViewerEvent::ack(id, result));
        }
    }
}

impl ChipViewerApp {
    pub(crate) fn with_studio_ipc(
        mut self,
        port: Option<u16>,
        token: Option<String>,
        ctx: &egui::Context,
    ) -> Self {
        if let Some(port) = port {
            let mode = match &self.state {
                ViewerState::Loading(loading) if loading.edit_domain != crate::EditDomain::None => {
                    ViewerMode::Edit
                }
                _ => ViewerMode::View,
            };
            let ctx = ctx.clone();
            let mut hello = ViewerEvent::hello(token.unwrap_or_default(), mode, self.ui_theme);
            if matches!(&self.state, ViewerState::Loading(loading) if loading.edit_domain.is_wire())
            {
                if let ViewerEvent::Hello { capabilities, .. } = &mut hello {
                    capabilities.push("wire_edit_ipc".into());
                }
            }
            if let Some(client) =
                Client::start(port, hello, Arc::new(move || ctx.request_repaint()))
            {
                self.ipc = Some(Box::new(IpcBridge::new(client, mode)));
            }
        }
        self
    }

    pub(in crate::app) fn poll_studio_commands(&mut self, ctx: &egui::Context) {
        let Some(mut bridge) = self.ipc.take() else {
            return;
        };
        if !matches!(self.state, ViewerState::Loading(_)) {
            self.publish_studio_state(&mut bridge);
            // Yield between batches so a busy sender cannot monopolize a frame.
            const COMMANDS_PER_FRAME: usize = 16;
            for index in 0..COMMANDS_PER_FRAME {
                let Command { request_id, action } = match bridge.client.try_command() {
                    Ok(command) => command,
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        if let ViewerState::Loaded(v) = &mut self.state {
                            v.disconnect_edits();
                        }
                        return;
                    }
                };
                self.dispatch_studio_command(ctx, &mut bridge, action, request_id);
                self.publish_studio_state(&mut bridge);
                if index + 1 == COMMANDS_PER_FRAME {
                    ctx.request_repaint();
                }
            }
        }
        self.ipc = Some(bridge);
    }

    fn dispatch_studio_command(
        &mut self,
        ctx: &egui::Context,
        bridge: &mut IpcBridge,
        action: StudioCommand,
        request_id: Option<String>,
    ) {
        let result = match action {
            StudioCommand::EnableEditIpc => match &mut self.state {
                ViewerState::Loaded(v) if v.edit_enabled || v.edit_domain.is_wire() => {
                    v.edit_transport.sender = Some(bridge.client.sender());
                    Ok(())
                }
                _ => Err("No active edit session".into()),
            },
            StudioCommand::EditResult { result } => match &mut self.state {
                ViewerState::Loaded(v) => v.edit_transport.receive(false, result),
                _ => Err("No active edit session".into()),
            },
            StudioCommand::EditControlResult { result } => match &mut self.state {
                ViewerState::Loaded(v) => v.edit_transport.receive(true, result),
                _ => Err("No active edit session".into()),
            },
            StudioCommand::SwitchStep {
                step,
                manifest_path,
                edit_domain,
                sidecars,
            } => match &mut self.state {
                ViewerState::Loaded(v) => {
                    match v.request_studio_step(&step, &manifest_path, sidecars.into(), edit_domain)
                    {
                        Ok(()) => {
                            bridge.reload_request = request_id;
                            return;
                        }
                        Err(error) => Err(error),
                    }
                }
                _ => Err("No layout snapshot is ready".into()),
            },
            StudioCommand::SetOverlay {
                kind,
                name,
                enabled,
            } => match &mut self.state {
                ViewerState::Loaded(v) => v.set_studio_overlay(&kind, name.as_deref(), enabled),
                _ => Err("No layout snapshot is ready".into()),
            },
            StudioCommand::SetTheme { theme } => {
                self.ui_theme = theme;
                apply_ecos_theme(ctx, theme);
                Ok(())
            }
            StudioCommand::NotifySnapshotUpdating { step, message } => {
                if let ViewerState::Loaded(viewer) = &mut self.state {
                    viewer.readonly_while_running = true;
                }
                bridge.updating = Some(
                    message
                        .filter(|message| !message.trim().is_empty())
                        .unwrap_or_else(|| {
                            step.filter(|step| !step.trim().is_empty()).map_or_else(
                                || "Updating layout snapshot…".to_owned(),
                                |step| format!("Updating layout snapshot ({step})…"),
                            )
                        }),
                );
                Ok(())
            }
            StudioCommand::ClearSnapshotUpdating => {
                bridge.updating = None;
                if let ViewerState::Loaded(viewer) = &mut self.state {
                    viewer.readonly_while_running = false;
                }
                Ok(())
            }
            StudioCommand::RaiseWindow => {
                raise_window(ctx);
                Ok(())
            }
            StudioCommand::ReloadSnapshot(paths) => {
                bridge.updating = None;
                if let ViewerState::Loaded(viewer) = &mut self.state {
                    viewer.readonly_while_running = false;
                }
                match &mut self.state {
                    ViewerState::Loaded(viewer) => {
                        match viewer.reload_from_studio(paths, bridge.mode) {
                            Ok(()) => {
                                bridge.reload_request = request_id;
                                return;
                            }
                            Err(error) => Err(error),
                        }
                    }
                    ViewerState::Loading(_) | ViewerState::Error(_) => {
                        Err("No layout snapshot is ready".into())
                    }
                }
            }
            StudioCommand::SetCompareManifest { manifest } => match &mut self.state {
                ViewerState::Loaded(viewer) if viewer.has_unsaved_edits() => {
                    Err("Save or Discard your layout edits before comparing snapshots".into())
                }
                ViewerState::Loaded(viewer) => match viewer.layout_diff.set_manifest(manifest, ctx)
                {
                    Ok(ComparisonUpdate::Loading) => {
                        bridge.compare_request = request_id;
                        return;
                    }
                    Ok(ComparisonUpdate::Cleared) => Ok(()),
                    Err(error) => Err(error),
                },
                ViewerState::Loading(_) | ViewerState::Error(_) => {
                    Err("No layout snapshot is ready".into())
                }
            },
            StudioCommand::FocusTarget(target) => match &mut self.state {
                ViewerState::Loaded(viewer) => {
                    if target.raise_window.unwrap_or(true) {
                        raise_window(ctx);
                    }
                    viewer.focus_studio_target(target)
                }
                ViewerState::Loading(_) | ViewerState::Error(_) => {
                    Err("No layout snapshot is ready".into())
                }
            },
        };
        bridge.reply(request_id, result);
    }

    pub(in crate::app) fn complete_studio_operations(
        &mut self,
        reload: Option<Result<(), String>>,
        compare: Option<Result<(), String>>,
    ) {
        if let Some(bridge) = &mut self.ipc {
            if let Some(result) = reload {
                let request_id = bridge.reload_request.take();
                bridge.reply(request_id, result);
            }
            if let Some(result) = compare {
                let request_id = bridge.compare_request.take();
                bridge.reply(request_id, result);
            }
        }
    }

    pub(in crate::app) fn publish_studio_events(&mut self) {
        if let Some(mut bridge) = self.ipc.take() {
            self.publish_studio_state(&mut bridge);
            if let ViewerState::Loaded(viewer) = &mut self.state {
                let version = (viewer.snapshot_epoch, viewer.selected);
                if bridge.selection_version != Some(version) {
                    let selection = viewer.studio_selection();
                    if bridge.last_selection == selection
                        || bridge
                            .client
                            .send(ViewerEvent::SelectionChanged(selection.clone()))
                    {
                        bridge.selection_version = Some(version);
                        bridge.last_selection = selection;
                    }
                }
                if viewer.pending_resume_flow {
                    let step = viewer.step_catalog.current().map(|s| s.step.clone());
                    if bridge.client.send(ViewerEvent::ResumeFlow { step }) {
                        viewer.pending_resume_flow = false;
                        viewer.close_after_resume_flow = true;
                        viewer.last_edit_result = Some("Resume requested in ECOS Studio".into());
                    }
                }
            }
            self.ipc = Some(bridge);
        } else if let ViewerState::Loaded(viewer) = &mut self.state {
            if viewer.pending_resume_flow {
                viewer.pending_resume_flow = false;
                viewer.last_edit_result =
                    Some("ECOS Studio IPC unavailable — resume flow from ECOS Studio".into());
            }
        }
    }

    fn publish_studio_state(&self, bridge: &mut IpcBridge) {
        let ViewerState::Loaded(viewer) = &self.state else {
            return;
        };
        let state = State {
            step: viewer.step_catalog.current().map(|s| s.step.clone()),
            manifest_path: Some(viewer.db.snapshot().manifest().path.clone()),
            mode: bridge.mode,
            theme: self.ui_theme,
            edit_domain: Some(viewer.edit_domain.name().into()),
            dirty: viewer.has_unsaved_edits(),
            busy: viewer.pending_reload.is_some()
                || viewer.pending_edit.is_some()
                || viewer.pending_session_action.is_some()
                || viewer.layout_diff.is_loading()
                || viewer.analysis_loader.is_some()
                || viewer.timing_loading.is_some()
                || viewer.map_loading.is_some()
                || viewer.search_worker.is_pending(),
            snapshot_updating: viewer.readonly_while_running,
            compare_active: viewer.layout_diff.active(),
            snapshot_epoch: viewer.snapshot_epoch,
        };
        if bridge.last_state.as_ref() != Some(&state)
            && bridge.client.send(ViewerEvent::StateChanged(state.clone()))
        {
            bridge.last_state = Some(state);
        }
    }

    pub(in crate::app) fn snapshot_updating_message(&self) -> Option<&str> {
        let running =
            matches!(&self.state, ViewerState::Loaded(viewer) if viewer.readonly_while_running);
        self.ipc
            .as_ref()
            .and_then(|bridge| bridge.updating.as_deref())
            .or(running.then_some("Flow running (read-only)"))
    }

    pub(in crate::app) fn studio_updating_banner(&self, ui: &mut egui::Ui) {
        if let Some(message) = self.snapshot_updating_message() {
            egui::Frame::new()
                .fill(ecos_accent().gamma_multiply(0.15))
                .corner_radius(6)
                .inner_margin(egui::Margin::symmetric(8, 3))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.spinner();
                        ui.add(egui::Label::new("Flow running (read-only)").truncate())
                            .on_hover_text(message);
                    });
                });
        }
    }

    pub(in crate::app) fn close_studio_ipc(&mut self) {
        if let Some(bridge) = self.ipc.take() {
            bridge.client.close();
        }
    }
}

fn raise_window(ctx: &egui::Context) {
    ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
    ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
}

pub(super) fn bbox_array(rect: Rect32) -> [i32; 4] {
    [rect.lx, rect.ly, rect.hx, rect.hy]
}

impl LoadedViewer {
    fn set_studio_overlay(
        &mut self,
        kind: &str,
        name: Option<&str>,
        enabled: bool,
    ) -> Result<(), String> {
        self.left_dock_tab = Some(LeftDockTab::Analysis);
        self.analysis_tab = AnalysisTab::Map;
        self.analysis_tab_user_selected = true;
        if !enabled {
            self.map_loading = None;
            self.selected_map_item = None;
            self.selected_map_bbox = None;
            self.active_heatmap = None;
            return Ok(());
        }
        let kind = kind.to_ascii_lowercase();
        let found = self
            .map_catalog
            .as_ref()
            .and_then(|c| {
                if kind == "power" && name.is_none() {
                    if let Some(item) = c.default_power_item() {
                        return Some(item);
                    }
                }
                c.categories.iter().find_map(|category| {
                    let category_matches = category.id.to_ascii_lowercase().contains(&kind)
                        || category.label.to_ascii_lowercase().contains(&kind);
                    category
                        .items
                        .iter()
                        .find(|i| {
                            (category_matches || i.label.to_ascii_lowercase().contains(&kind))
                                && name.is_none_or(|n| {
                                    i.label.eq_ignore_ascii_case(n)
                                        || i.source
                                            .path()
                                            .file_stem()
                                            .and_then(|s| s.to_str())
                                            .is_some_and(|s| s.eq_ignore_ascii_case(n))
                                })
                        })
                        .map(|i| (i.clone(), category.layout_path.clone()))
                })
            })
            .ok_or("Requested map is unavailable")?;
        self.switch_to_2d_mode();
        self.activate_map_item(&found.0, found.1.as_deref());
        Ok(())
    }

    fn studio_selection(&self) -> Selection {
        let Some(shape) = self.selected.and_then(|id| self.db.find_shape(id)) else {
            return Selection::default();
        };
        let mut selection = Selection {
            shape_id: Some(shape.id),
            layer_id: Some(shape.layer_id),
            layer_name: self
                .layers
                .iter()
                .find(|layer| layer.layer_id == shape.layer_id)
                .map(|layer| layer.name.clone()),
            bbox: Some(bbox_array(shape.bbox)),
            ..Default::default()
        };
        if let Some(owner) = self.db.owner_for_shape(shape) {
            let name = self.db.owner_name(owner);
            let local = self
                .db
                .owner_local_name(owner)
                .and_then(OwnerLocalInfo::parse);
            selection.owner_type =
                OwnerType::from_raw(owner.owner_type).map(|kind| format!("{kind:?}"));
            selection.master_name = local
                .as_ref()
                .and_then(|i| i.field("master"))
                .map(str::to_owned);
            match OwnerType::from_raw(owner.owner_type) {
                Some(OwnerType::InstanceBBox | OwnerType::InstanceHalo | OwnerType::Obs) => {
                    selection.cell_kind = Some(
                        crate::cell_style::classify_db_instance(
                            &self.db,
                            owner,
                            Some(&self.clock_drivers),
                        )
                        .label()
                        .into(),
                    );
                    selection.instance_name = name.map(str::to_owned);
                }
                Some(
                    OwnerType::NetWireSegment | OwnerType::SpecialWireSegment | OwnerType::Via,
                ) => {
                    selection.net_name = name.map(str::to_owned);
                }
                Some(
                    kind @ (OwnerType::InstancePinPortShape
                    | OwnerType::PinPortShape
                    | OwnerType::IoPinPortShape),
                ) => {
                    let field = |key| local.as_ref().and_then(|local| local.field(key));
                    let is_io = kind == OwnerType::IoPinPortShape
                        || (kind == OwnerType::PinPortShape && owner.path0 == 0);
                    let qualified = name
                        .filter(|_| !is_io)
                        .and_then(|name| name.rsplit_once('/'));
                    let instance = if is_io {
                        Some("")
                    } else {
                        field("inst").or(qualified.map(|(instance, _)| instance))
                    };
                    let pin = field("pin").or(qualified.map(|(_, pin)| pin)).or(name);
                    let net = field("net");
                    let endpoints = selection_connectivity_endpoints(
                        &self.db,
                        Some(owner),
                        name.filter(|_| qualified.is_some()).or(pin),
                    );
                    let mut matches = endpoints.into_iter().filter(|endpoint| {
                        net.is_none_or(|net| net == endpoint.net_name)
                            && match instance {
                                Some(instance) => instance == endpoint.instance_name,
                                // A local pin name alone can match many instances.
                                None => self
                                    .db
                                    .query_endpoint_pin_name(
                                        &endpoint.instance_name,
                                        &endpoint.pin_name,
                                    )
                                    .contains(&shape.id),
                            }
                    });
                    let endpoint = matches.next().filter(|first| {
                        matches.all(|other| {
                            first.instance_name == other.instance_name
                                && first.net_name == other.net_name
                        })
                    });
                    selection.instance_name = instance
                        .or(endpoint.map(|end| end.instance_name.as_str()))
                        .filter(|name| !name.is_empty())
                        .map(str::to_owned);
                    selection.net_name = net
                        .or(endpoint.map(|end| end.net_name.as_str()))
                        .filter(|name| !name.is_empty())
                        .map(str::to_owned);
                    if let Some(master) = endpoint
                        .map(|end| end.master_name.as_str())
                        .filter(|m| !m.is_empty())
                    {
                        selection.master_name = Some(master.to_owned());
                        selection.cell_kind = Some(
                            crate::cell_style::classify_master_and_name(
                                self.db
                                    .master_by_name(master)
                                    .map(|m| m.master_type.as_str()),
                                master,
                                selection.instance_name.as_deref().unwrap_or(""),
                                Some(&self.clock_drivers),
                            )
                            .label()
                            .to_owned(),
                        );
                    }
                    selection.pin_name = pin.map(str::to_owned);
                }
                Some(_) | None => {}
            }
        }
        selection
    }

    fn reload_from_studio(
        &mut self,
        mut paths: SnapshotPaths,
        mode: ViewerMode,
    ) -> Result<(), String> {
        // Accepted edit and session publishes advance the active database.
        let current = &self.db.snapshot().manifest().path;
        let manifest = match (mode, paths.manifest.take()) {
            (ViewerMode::Edit, Some(requested)) => {
                if requested != *current
                    && !fs::canonicalize(&requested)
                        .ok()
                        .zip(fs::canonicalize(current).ok())
                        .is_some_and(|(requested, active)| requested == active)
                {
                    return Err("Cannot replace manifest path during an active edit session".into());
                }
                current.clone()
            }
            (_, None) => current.clone(),
            (ViewerMode::View, Some(requested)) => requested,
        };
        if self.pending_reload.is_some()
            || self.pending_edit.is_some()
            || self.pending_session_action.is_some()
            || self.draft.is_some()
        {
            return Err("A snapshot reload or layout edit is already in progress".into());
        }
        if self.edit_domain.is_wire() && self.has_unsaved_edits() {
            return Err("Save or Discard wire edits before reloading the snapshot".into());
        }
        self.reload_snapshot_from(&manifest, ReloadCompletion::Refresh(Box::new(paths.into())))
    }
}

impl From<SnapshotPaths> for SnapshotSidecars {
    fn from(paths: SnapshotPaths) -> Self {
        Self {
            drc_data: paths.drc_data,
            drc_stats: paths.drc_statis,
            antenna_data: paths.antenna_data,
            antenna_stats: paths.antenna_statis,
            lvs_data: paths.lvs_data,
            sta_feature_dir: paths.sta_feature_dir,
            map_root: paths.map_root,
        }
    }
}

#[cfg(test)]
#[path = "ipc_bridge_tests.rs"]
mod tests;
