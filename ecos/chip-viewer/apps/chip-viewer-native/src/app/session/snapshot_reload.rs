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
    pub(super) fn sync_workspace(sync: WorkspaceSync, completion: ReloadCompletion) -> Self {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let prepare = || -> anyhow::Result<_> {
                let mut source = manifest_source::resolve_saved(&sync.design_path, None)?;
                if let Some(companion) = sync.companion_path {
                    source = manifest_source::attach(companion, source, None, false)?;
                }
                let prepared = PreparedViewer::prepare_native(
                    source,
                    None,
                    true,
                    Some(&sync.saved_origins_path),
                )?;
                let staging = prepared.native_macro_staging.as_ref().ok_or_else(|| {
                    anyhow::anyhow!("Cannot initialize the published macro placement")
                })?;
                if let Some(error) = &staging.message {
                    anyhow::bail!("{error}");
                }
                let original = &prepared.snapshot_signature;
                let current = snapshot_file_signature(original.files.keys().cloned());
                if snapshot_file_signature_changed(original, &current) {
                    anyhow::bail!("The published layout changed while loading. Sync again.");
                }
                Ok(prepared)
            };
            let _ = sender.send(prepare().map_err(|error| format!("{error:#}")));
        });
        Self {
            started_at: Instant::now(),
            receiver,
            completion,
        }
    }

    /// Opens the snapshot and rebuilds the derived viewer data off the UI
    /// thread, resolving the returned channel with the prepared result.
    pub(super) fn start(
        manifest_path: PathBuf,
        native_source: Option<NativeCanvasSource>,
        completion: ReloadCompletion,
        edit_enabled: bool,
        staging_path: Option<PathBuf>,
    ) -> Self {
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            let prepare = |source| {
                PreparedViewer::prepare_native(source, None, edit_enabled, staging_path.as_deref())
            };
            let result = (|| match native_source {
                Some(NativeCanvasSource::Snapshot { buses, .. }) => {
                    prepare(NativeCanvasSource::Snapshot {
                        path: manifest_path,
                        buses,
                    })
                }
                Some(NativeCanvasSource::Manifest {
                    path,
                    design,
                    explicit_buses,
                    resolve_design_on_reload,
                    ..
                }) => {
                    let source = if resolve_design_on_reload {
                        manifest_source::resolve(&manifest_path, explicit_buses)?
                            .ok_or_else(|| manifest_source::missing_design(&manifest_path))?
                    } else {
                        let mut design = *design;
                        if manifest_path != path {
                            if let NativeCanvasSource::Snapshot {
                                path: source_path, ..
                            } = &mut design
                            {
                                source_path.clone_from(&manifest_path);
                            }
                        }
                        if let NativeCanvasSource::Snapshot { buses, .. }
                        | NativeCanvasSource::Binary { buses, .. } = &mut design
                        {
                            buses.clone_from(&explicit_buses);
                        }
                        manifest_source::attach(path, design, explicit_buses, false)?
                    };
                    prepare(source)
                }
                Some(source) => prepare(source),
                None => {
                    if let Some(source) = manifest_source::resolve(&manifest_path, None)? {
                        return prepare(source);
                    }
                    Err(manifest_source::missing_design(&manifest_path))
                }
            })()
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

    pub(super) fn is_workspace_sync(&self) -> bool {
        matches!(
            self.completion,
            ReloadCompletion::SessionAction {
                expected_action: SessionActionKind::Sync,
                ..
            }
        )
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
    /// Finish a save/discard session action and optionally close the window.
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
            ReloadCompletion::SessionAction {
                result,
                expected_action,
                expected_command_id,
                close_after,
                resume_flow_after,
            } => {
                if let Some(sync) = result.workspace_sync.as_ref() {
                    viewer.workspace_sync_id = Some(expected_command_id);
                    viewer.macro_staging_path = Some(sync.saved_origins_path.clone());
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
                self.replace_db(prepared);
                self.reload_error = None;
                pending.completion.apply_success(self)
            }
            Err(err) => {
                if matches!(&pending.completion, ReloadCompletion::Notify { .. }) {
                    self.reload_error = Some(err.clone());
                }
                pending.completion.apply_failure(self, err);
                false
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
        let (message, color) = if let Some(reload) = &self.pending_reload {
            ui.ctx().request_repaint();
            (
                format!(
                    "refreshing snapshot... {:.1}s",
                    reload.started_at().elapsed().as_secs_f32()
                ),
                ecos_info_text(),
            )
        } else if let Some(error) = &self.reload_error {
            (format!("Snapshot reload failed: {error}"), ecos_warning())
        } else {
            return;
        };
        let galley = painter.layout(
            message,
            egui::FontId::proportional(13.0),
            color,
            (canvas.width() - 20.0).max(1.0),
        );
        painter.galley(
            egui::pos2(
                canvas.center().x - galley.size().x * 0.5,
                canvas.top() + 46.0,
            ),
            galley,
            color,
        );
    }
}
