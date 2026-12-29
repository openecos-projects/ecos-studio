//! Background snapshot reload state machine.
//!
//! Reopening a snapshot blocks on disk I/O plus several full-dataset scans, so
//! reloads run on a worker thread and only the prepared-result handoff, the
//! atomic database swap, and the trigger-specific follow-up run on the UI
//! thread in [`LoadedViewer::poll_reload`]. While a reload is in flight the
//! previous database keeps rendering unchanged.

use super::*;

/// In-flight background snapshot reload started by a reload trigger.
pub(super) struct PendingReload {
    started_at: Instant,
    receiver: Receiver<Result<PreparedViewer, String>>,
    completion: ReloadCompletion,
}

impl PendingReload {
    /// Opens the snapshot and rebuilds the derived viewer data off the UI
    /// thread, resolving the returned channel with the prepared result.
    pub(super) fn start(manifest_path: PathBuf, completion: ReloadCompletion) -> Self {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let result = ChipViewDb::open_allow_empty_view(&manifest_path)
                .map(PreparedViewer::from)
                .map_err(|err| err.to_string());
            let _ = sender.send(result);
        });
        Self {
            started_at: Instant::now(),
            receiver,
            completion,
        }
    }

    pub(super) fn started_at(&self) -> Instant {
        self.started_at
    }
}

/// What a reload trigger wants to happen after the refreshed geometry is
/// swapped in; success and failure outcomes both run on the UI thread once
/// the background open resolves.
pub(super) enum ReloadCompletion {
    SwitchStep(
        String,
        Box<analysis_loader::SnapshotSidecars>,
        crate::EditDomain,
    ),
    Refresh(Box<analysis_loader::SnapshotSidecars>),
    /// Report the outcome through `last_edit_result` (toolbar / external
    /// file-watch refresh).
    Notify {
        success_message: String,
        failure_prefix: &'static str,
    },
    /// Finish the pending layout edit whose result requested the reload.
    EditResult {
        result: GeometryEditResult,
        message: String,
    },
    /// Finish a save/discard session action and optionally close the window or
    /// signal ECOS Studio to resume the flow.
    SessionAction {
        result: SessionActionResult,
        expected_action: SessionActionKind,
        expected_command_id: SessionCommandId,
        close_after: bool,
        resume_flow_after: bool,
    },
}

impl ReloadCompletion {
    pub(super) fn notify(success_message: &str, failure_prefix: &'static str) -> Self {
        Self::Notify {
            success_message: success_message.to_string(),
            failure_prefix,
        }
    }

    fn apply_success(self, viewer: &mut LoadedViewer) -> ReloadOutcome {
        match self {
            ReloadCompletion::SwitchStep(..) => ReloadOutcome {
                refresh: Some(Ok(())),
                ..Default::default()
            },
            ReloadCompletion::Refresh(_) => {
                viewer.last_edit_result = Some("Geometry snapshot reloaded".into());
                ReloadOutcome {
                    refresh: Some(Ok(())),
                    ..Default::default()
                }
            }
            ReloadCompletion::Notify {
                success_message, ..
            } => {
                viewer.last_edit_result = Some(success_message);
                ReloadOutcome::default()
            }
            ReloadCompletion::EditResult { result, message } => {
                viewer.finish_macro_edit_result(&result);
                if matches!(
                    result.status,
                    GeometryEditStatus::Accepted | GeometryEditStatus::AdjustedAccepted
                ) {
                    viewer.session_dirty = true;
                }
                viewer.complete_macro_history();
                viewer.last_edit_result = Some(message);
                viewer.pending_edit = None;
                ReloadOutcome::default()
            }
            ReloadCompletion::SessionAction {
                result,
                expected_action,
                expected_command_id,
                close_after,
                resume_flow_after,
            } => {
                if expected_action == SessionActionKind::Save {
                    if let Some(staging) = viewer.macro_staging.as_mut() {
                        staging.remember_saved();
                    }
                    if resume_flow_after {
                        viewer.pending_resume_flow = true;
                    }
                }
                viewer.session_dirty = false;
                viewer.macro_history = Default::default();
                viewer.close_confirmation_visible = false;
                let message = session_action_result_message(&result);
                viewer.last_edit_result = Some(message.clone());
                viewer.session_action_progress = Some(SessionActionProgress::new(
                    expected_action,
                    expected_command_id,
                    SessionActionProgressPhase::Completed,
                    100,
                    message,
                ));
                ReloadOutcome {
                    close_window: close_after && !resume_flow_after,
                    ..Default::default()
                }
            }
        }
    }

    fn apply_failure(self, viewer: &mut LoadedViewer, err: String) -> ReloadOutcome {
        match self {
            ReloadCompletion::SwitchStep(name, _, _) => {
                viewer.step_switch_failed(format!("Could not load {name}: {err}"));
                return ReloadOutcome {
                    refresh: Some(Err(err)),
                    ..Default::default()
                };
            }
            ReloadCompletion::Refresh(_) => {
                viewer.last_edit_result = Some(format!("Failed to reload geometry: {err}"));
                return ReloadOutcome {
                    refresh: Some(Err(err)),
                    ..Default::default()
                };
            }
            ReloadCompletion::Notify { failure_prefix, .. } => {
                viewer.last_edit_result = Some(format!("{failure_prefix}: {err}"));
            }
            ReloadCompletion::EditResult { .. } => {
                viewer.abort_macro_queue("geometry reload failed");
                viewer.last_edit_result = Some(format!("failed to reload geometry: {err}"));
                viewer.pending_edit = None;
            }
            ReloadCompletion::SessionAction {
                result,
                expected_action,
                expected_command_id,
                ..
            } => {
                let message = format!(
                    "{} completed but geometry reload failed: {err}",
                    result.action.label()
                );
                viewer.last_edit_result = Some(message.clone());
                viewer.session_action_progress = Some(SessionActionProgress::new(
                    expected_action,
                    expected_command_id,
                    SessionActionProgressPhase::Failed,
                    100,
                    message,
                ));
            }
        }
        ReloadOutcome::default()
    }
}

#[derive(Default)]
pub(super) struct ReloadOutcome {
    pub(super) close_window: bool,
    pub(super) refresh: Option<Result<(), String>>,
}

impl LoadedViewer {
    fn load_macro_staging(&mut self, db: &ChipViewDb) {
        let staging = self
            .launch_macro_staging
            .as_ref()
            .filter(|(manifest, _)| manifest == &db.snapshot().manifest().path)
            .and_then(|(_, file)| MacroStagingState::load(file, db));
        self.manifest_macro_mode = staging.is_some();
        self.macro_staging = staging.or_else(|| MacroStagingState::snapshot_inventory(db));
    }

    // IDs from different schema versions are unrelated, even at the same manifest path.
    pub(super) fn reset_snapshot_ids(&mut self, db: &ChipViewDb) {
        self.select_shape(None);
        self.shape_id_text.clear();
        self.pan_drag.reset();
        self.macro_interaction = None;
        self.draft = None;
        self.pending_edit = None;
        self.pending_macro_history = None;
        self.macro_history = Default::default();
        self.macro_review = Default::default();
        self.macro_browser = Default::default();
        if self.macro_staging.is_some() {
            self.load_macro_staging(db);
        }
        self.wires = Default::default();
        self.wire_tools = Default::default();
        self.wire_diagnostics.clear();
        if self.edit_domain.is_wire() {
            self.session_dirty = false;
        }
        self.gpu_tile_instances.clear();
        self.gpu_labels = None;
        self.label_collector.clear();
    }

    /// Completes an in-flight background reload when the worker has finished:
    /// swaps the prepared snapshot in atomically and runs the follow-up the
    /// trigger requested, including a refresh result or a request to close.
    pub(super) fn poll_reload(&mut self) -> ReloadOutcome {
        let Some(pending) = self.pending_reload.as_ref() else {
            return ReloadOutcome::default();
        };
        let result = match pending.receiver.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => return ReloadOutcome::default(),
            Err(mpsc::TryRecvError::Disconnected) => {
                Err("geometry reload stopped before returning a result".to_string())
            }
        };
        let pending = self
            .pending_reload
            .take()
            .expect("pending reload presence checked above");
        match result {
            Ok(prepared) => {
                let mut completion = pending.completion;
                if let ReloadCompletion::Refresh(paths) = &mut completion {
                    self.apply_snapshot_sidecars(std::mem::take(paths.as_mut()));
                }
                if matches!(
                    completion,
                    ReloadCompletion::SessionAction {
                        expected_action: SessionActionKind::Discard,
                        ..
                    }
                ) {
                    if let Some(staging) = self.macro_staging.as_mut() {
                        staging.restore_saved();
                    }
                }
                if let ReloadCompletion::SwitchStep(name, paths, domain) = &mut completion {
                    self.macro_staging = None;
                    self.macro_history = Default::default();
                    self.manifest_macro_mode = false;
                    self.wires = Default::default();
                    self.wire_tools = Default::default();
                    self.wire_diagnostics.clear();
                    self.replace_step(prepared, name, std::mem::take(paths.as_mut()));
                    self.configure_domain(*domain);
                    if *domain == crate::EditDomain::Macro {
                        self.load_macro_staging(&Arc::clone(&self.db));
                        self.left_dock_tab = Some(LeftDockTab::Macros);
                    }
                } else {
                    self.replace_db(prepared);
                }
                completion.apply_success(self)
            }
            Err(err) => pending.completion.apply_failure(self, err),
        }
    }

    /// Paints a small banner while a background reload is in flight so the
    /// upcoming swap does not look like a frozen viewer.
    pub(super) fn paint_reload_indicator(
        &self,
        ui: &egui::Ui,
        painter: &egui::Painter,
        canvas: egui::Rect,
    ) {
        let Some(reload) = &self.pending_reload else {
            return;
        };
        ui.ctx().request_repaint();
        painter.text(
            egui::pos2(canvas.center().x, canvas.top() + 24.0),
            egui::Align2::CENTER_TOP,
            format!(
                "refreshing snapshot... {:.1}s",
                reload.started_at().elapsed().as_secs_f32()
            ),
            egui::FontId::proportional(13.0),
            ecos_info_text(),
        );
    }
}
