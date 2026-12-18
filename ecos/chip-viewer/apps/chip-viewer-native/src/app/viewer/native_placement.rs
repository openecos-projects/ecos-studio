use super::*;
use chip_view_backend::{BackendSession, PlacementChange, QueryRect, StagedMacroSlot};

struct NativeMacroMoves {
    placements: Vec<PlacementChange>,
    staged: Vec<StagedMacroSlot>,
}

impl LoadedViewer {
    pub(super) fn start_native_save(
        &mut self,
        session: Arc<chip_view_backend::BackendSession>,
        output: PathBuf,
        close_after: bool,
    ) {
        let revision = session.revision();
        let (sender, receiver) = mpsc::channel();
        let message = format!("Saving {}", output.display());
        let command_id = self.allocate_command_id();
        let workspace = self.route_edit.workspace;
        let output = if workspace {
            output.join(format!("routes-{command_id}.edb"))
        } else {
            output
        };
        let worker = thread::Builder::new()
            .name("chip-viewer-native-save".into())
            .spawn(move || {
                let result = output
                    .to_str()
                    .ok_or_else(|| "snapshot output path must be UTF-8".to_string())
                    .and_then(|path| {
                        if workspace {
                            session.stage_route_snapshot(revision, path)
                        } else {
                            session.save_placement_snapshot(revision, path)
                        }
                        .map_err(|error| error.to_string())
                    })
                    .map(|()| StagedSave {
                        output,
                        revision,
                        command_id,
                    });
                let _ = sender.send(result);
            });
        match worker {
            Ok(_) => {
                self.pending_native_save = Some(receiver);
                self.close_after_session_action = close_after;
                self.session_action_progress = Some(SessionActionProgress::new(
                    SessionActionKind::Save,
                    command_id,
                    SessionActionProgressPhase::Saving,
                    15,
                    message,
                ));
            }
            Err(error) => {
                self.last_edit_result = Some(format!("Cannot start snapshot save: {error}"))
            }
        }
    }

    pub(super) fn poll_native_save(&mut self) -> bool {
        let Some(receiver) = &self.pending_native_save else {
            return false;
        };
        let result = match receiver.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => return false,
            Err(mpsc::TryRecvError::Disconnected) => {
                Err("snapshot save stopped before completion".into())
            }
        };
        self.pending_native_save = None;
        let close_after = std::mem::take(&mut self.close_after_session_action);
        let (phase, message) = match result {
            Ok(StagedSave {
                output,
                revision,
                command_id,
            }) if self.route_edit.workspace => {
                self.submit_session_action(
                    SessionActionCommand {
                        command_id,
                        action: SessionActionKind::Save,
                        native_routes: Some(true),
                        native_placements: None,
                        native_dbu_per_micron: None,
                        workspace_sync_id: None,
                    },
                    Some(revision),
                    close_after,
                );
                if self.pending_session_action.is_none() {
                    let _ = std::fs::remove_file(output);
                }
                return false;
            }
            Ok(StagedSave { output, .. }) => {
                self.session_dirty = false;
                self.close_confirmation_visible = false;
                self.source_path = output.clone();
                if let Some(canvas) = &mut self.native_canvas {
                    canvas.use_saved_snapshot(output);
                    self.snapshot_signature = snapshot_file_signature(canvas.source().paths());
                }
                (
                    SessionActionProgressPhase::Completed,
                    "Saved ECCDB snapshot".to_string(),
                )
            }
            Err(error) => (
                SessionActionProgressPhase::Failed,
                format!("Snapshot save failed: {error}"),
            ),
        };
        if let Some(progress) = &mut self.session_action_progress {
            progress.phase = phase;
            progress.percent = 100;
            progress.message.clone_from(&message);
        }
        self.last_edit_result = Some(message);
        close_after && phase == SessionActionProgressPhase::Completed
    }

    fn native_placement_changes(
        &self,
        session: &BackendSession,
        moves: &[PlannedMacroMove],
    ) -> Result<NativeMacroMoves, String> {
        let mut batch = NativeMacroMoves {
            placements: Vec::with_capacity(moves.len()),
            staged: Vec::new(),
        };
        for item in moves {
            let rect = item.rect;
            let inside_core = self
                .macro_staging
                .as_ref()
                .and_then(|staging| staging.core_rect)
                .is_some_and(|core| rect_fits_inside(rect, core));
            if item.staged && !inside_core && item.placement_status.is_none() {
                batch.staged.push(crate::macro_staging::native_slot(
                    &item.name,
                    item.orient,
                    rect,
                ));
                continue;
            }
            let Some(instance) = session
                .placement_instance(&item.name)
                .map_err(|error| error.to_string())?
            else {
                return Err(format!("instance {} is unavailable", item.name));
            };
            let status = match item.placement_status {
                Some(PlacementStatus::Unplaced) => 0,
                Some(PlacementStatus::Placed) => 1,
                Some(PlacementStatus::Fixed) => 2,
                None if instance.status == 0 => 1,
                None => instance.status,
            };
            batch.placements.push(PlacementChange {
                name: item.name.clone(),
                orientation: item.orient.as_str().to_owned(),
                status,
                bounds: QueryRect {
                    ll_x: rect.lx,
                    ll_y: rect.ly,
                    ur_x: rect.hx,
                    ur_y: rect.hy,
                },
                status_only: item.placement_status.is_some()
                    && !(instance.status == 0 && status != 0),
            });
        }
        Ok(batch)
    }

    pub(in crate::app) fn validate_native_macro_preview(
        &self,
        session: &chip_view_backend::BackendSession,
        revision: u64,
        moves: &[PlannedMacroMove],
    ) -> Result<(), String> {
        let batch = self.native_placement_changes(session, moves)?;
        session
            .validate_macro_moves(revision, &batch.placements, &batch.staged)
            .map_err(|error| error.to_string())
    }

    pub(in crate::app) fn apply_native_macro_moves(
        &mut self,
        moves: Vec<PlannedMacroMove>,
        expected: Option<u64>,
    ) {
        if let Err(error) = self.commit_native_macro_moves(&moves, expected) {
            if let Some(staging) = self.macro_staging.as_mut() {
                staging.message = Some(error.clone());
            }
            self.last_edit_result = Some(error);
        }
    }

    pub(super) fn commit_native_macro_moves(
        &mut self,
        moves: &[PlannedMacroMove],
        expected: Option<u64>,
    ) -> Result<u64, String> {
        if self.layout_operation_pending() {
            return Err("wait for the current layout operation".into());
        }
        let canvas = self
            .native_canvas
            .as_ref()
            .ok_or("No native layout is open")?;
        let session = canvas.session().clone();
        let revision = expected.unwrap_or_else(|| session.revision());
        let batch = self.native_placement_changes(&session, moves)?;
        canvas.cancel_exact_viewport();
        let next = session
            .apply_macro_moves(revision, &batch.placements, &batch.staged)
            .map_err(|error| format!("Placement rejected: {error}"))?;
        if let Some(staging) = self.macro_staging.as_mut() {
            staging.message = None;
        }
        if revision != next {
            self.session_dirty = true;
            self.refresh_native_placement();
            self.last_edit_result = Some(format!(
                "Committed {} placement changes",
                batch.placements.len()
            ));
        }
        Ok(next)
    }

    pub(super) fn discard_native_edits(
        &mut self,
        expected_revision: u64,
        close_after: bool,
    ) -> Result<(), String> {
        if self.layout_operation_pending() {
            return Err("wait for the current layout operation".into());
        }
        let canvas = self
            .native_canvas
            .as_ref()
            .ok_or("No native layout is open")?;
        canvas.cancel_exact_viewport();
        canvas
            .session()
            .discard_placements(expected_revision)
            .map_err(|error| error.to_string())?;
        self.refresh_native_placement();
        self.session_dirty = false;
        self.close_confirmation_visible = false;
        self.close_without_session_action |= close_after;
        self.last_edit_result = Some("Discarded layout changes".into());
        Ok(())
    }

    pub(in crate::app) fn step_native_placement_history(&mut self, redo: bool) {
        if self.layout_operation_pending() {
            return;
        }
        let Some(canvas) = &self.native_canvas else {
            return;
        };
        let session = canvas.session().clone();
        let revision = session.revision();
        canvas.cancel_exact_viewport();
        match session.step_placement_history(revision, redo) {
            Ok(next) if next != revision => {
                self.session_dirty = !self.route_edit.workspace || session.has_route_changes();
                self.refresh_native_placement();
                self.last_edit_result = Some(
                    if self.route_edit.workspace {
                        if redo {
                            "Wire redone"
                        } else {
                            "Wire undone"
                        }
                    } else if redo {
                        "Placement redone"
                    } else {
                        "Placement undone"
                    }
                    .into(),
                );
            }
            Ok(_) => {}
            Err(error) => self.last_edit_result = Some(error.to_string()),
        }
    }

    pub(super) fn refresh_native_placement(&mut self) {
        self.clear_route_preview();
        let Some(canvas) = &mut self.native_canvas else {
            return;
        };
        canvas.invalidate_after_edit();
        let session = canvas.session().clone();
        if self
            .map_source_geometry_epoch
            .is_some_and(|epoch| epoch != session.geometry_epoch())
        {
            self.invalidate_layout_reports();
        }
        let source = NativeMacroPlacement::new(session.clone());
        if let Some(staging) = self.macro_staging.as_mut() {
            staging.refresh_native_placements(&source);
        }
        self.geometry_epoch = self.geometry_epoch.wrapping_add(1);
        self.gpu_3d_instances_cache = None;
        self.view_tiles_latch.reset();
        self.drawing_category_counts = Arc::new(OnceLock::new());
        self.unrouted_net_guides = Arc::new(OnceLock::new());
        start_drawing_category_data(
            self.drawing_category_counts.clone(),
            self.unrouted_net_guides.clone(),
            Some(session),
        );
        if self.clock_tree_overlay.clear() {
            self.rebuild_highlights();
        }
        self.map_loading = None;
        self.map_requests = None;
        self.active_heatmap = None;
        self.refresh_timing();
        if self.query_input_mode == QueryInputMode::Search {
            self.run_search_now(false);
        } else {
            self.cancel_search();
        }
        self.sync_primary_macro_selection(None);
    }
}
