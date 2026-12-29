use super::*;

impl LoadedViewer {
    pub(in crate::app) fn apply_macro_moves(
        &mut self,
        moves: Vec<PlannedMacroMove>,
        message: Option<String>,
    ) {
        if self.readonly_while_running || self.pending_reload.is_some() {
            return;
        }
        if let Some(reason) = self.macro_moves_validation_error(&moves) {
            if let Some(staging) = self.macro_staging.as_mut() {
                staging.message = Some(reason);
            }
            return;
        }
        self.begin_macro_history(&moves);
        self.queue_macro_moves(moves, message);
    }

    pub(super) fn queue_macro_moves(
        &mut self,
        moves: Vec<PlannedMacroMove>,
        message: Option<String>,
    ) {
        if moves.iter().any(|item| !item.staged) && !self.edit_bridge_available() {
            if let Some(staging) = self.macro_staging.as_mut() {
                staging.message =
                    Some("Macro placement requires an active layout edit session".into());
            }
            self.pending_macro_history = None;
            return;
        }
        if let Some(edit) = &mut self.pending_macro_history {
            edit.preview.clone_from(&moves);
        }
        let total = moves.len();
        let Some(staging) = self.macro_staging.as_mut() else {
            return;
        };
        staging.message = message;
        self.minimap.macros_changed();
        let committed = staging.apply_staged_moves(moves);
        if committed.is_empty() {
            staging.queue.record_completed(total);
            self.complete_macro_history();
            return;
        }
        staging.queue.enqueue(committed);
        self.pump_macro_queue();
        self.complete_macro_history();
    }

    pub(super) fn macro_moves_validation_error(
        &self,
        moves: &[PlannedMacroMove],
    ) -> Option<String> {
        if let Some((first, second)) = planned_move_overlap(moves) {
            return Some(format!(
                "operation rejected: {} overlaps {} at the final positions",
                first.name, second.name
            ));
        }
        let staging = self.macro_staging.as_ref()?;
        let core = staging.core_rect;
        let moving_names = moves
            .iter()
            .map(|item| item.name.clone())
            .collect::<BTreeSet<_>>();
        for item in moves.iter().filter(|item| !item.staged) {
            // A status-only operation does not move the instance and must not
            // be rejected merely because a staged macro is still in its row.
            if item.placement_status.is_some() {
                continue;
            }
            let Some(core) = core else {
                return Some("operation rejected: core area is unknown".to_string());
            };
            if !rect_fits_inside(item.rect, core) {
                return Some(format!(
                    "operation rejected: {} would leave the core area",
                    item.name
                ));
            }
            if let Some(collider) =
                instance_names_intersecting_except(staging, &self.db, item.rect, &moving_names)
                    .first()
            {
                return Some(format!(
                    "operation rejected: {} overlaps {collider}",
                    item.name
                ));
            }
            if let Some(collider) = self.macro_staging.as_ref().and_then(|staging| {
                staging
                    .staged_names_intersecting_except(item.rect, &moving_names)
                    .first()
                    .cloned()
            }) {
                return Some(format!(
                    "operation rejected: {} overlaps staged macro {collider}",
                    item.name
                ));
            }
        }
        None
    }

    /// Emits the next queued macro placement command when the edit bridge is
    /// idle. Versions are resolved fresh from the reloaded snapshot for
    /// every command.
    pub(super) fn pump_macro_queue(&mut self) {
        if self.readonly_while_running
            || self.draft.is_some()
            || self.pending_edit.is_some()
            || self.pending_session_action.is_some()
            || !self.edit_bridge_available()
        {
            return;
        }
        let (head, moving_names): (PlannedMacroMove, BTreeSet<String>) = {
            let Some(staging) = self.macro_staging.as_ref() else {
                return;
            };
            if staging.queue.active.is_some() {
                return;
            }
            match staging.queue.pending.front() {
                Some(head) => (head.clone(), staging.queue.moving_names.clone()),
                None => return,
            }
        };
        let (shape_id, expected_version) =
            match crate::macro_staging::instance_shape(&self.db, &head.name)
                .and_then(|shape| self.db.shape_detail(shape.shape_id))
            {
                Some(detail) => (detail.shape.id, detail.shape.version),
                None => (0, 0),
            };
        let (current_status, inside_core) = self
            .macro_staging
            .as_ref()
            .map(|staging| {
                (
                    staging.status_of(&head.name),
                    staging
                        .core_rect
                        .is_some_and(|core| rect_fits_inside(head.rect, core)),
                )
            })
            .unwrap_or((PlacementStatus::Fixed, false));
        let placement_status = head.placement_status.unwrap_or_else(|| {
            if current_status == PlacementStatus::Unplaced && inside_core {
                PlacementStatus::Placed
            } else {
                current_status
            }
        });
        let staged_macro = Some(StagedMacroCommit {
            name: head.name.clone(),
            orient: head.orient,
            placement_status: Some(placement_status.as_str().to_string()),
        });
        let Some(staging) = self.macro_staging.as_mut() else {
            return;
        };
        let status_only = head.placement_status.is_some();
        if !status_only {
            if let Some(core) = staging.core_rect {
                if !rect_fits_inside(head.rect, core) {
                    let reason = format!("{} would leave the core area", head.name);
                    staging.queue.abort(reason.clone());
                    staging.message = Some(reason);
                    return;
                }
            }
            let colliders =
                instance_names_intersecting_except(staging, &self.db, head.rect, &moving_names);
            if let Some(first) = colliders.first() {
                let reason = format!("{} overlaps {first}", head.name);
                staging.queue.abort(reason.clone());
                staging.message = Some(reason);
                return;
            }
            if let Some(first) = staging
                .staged_names_intersecting_except(head.rect, &moving_names)
                .first()
            {
                let reason = format!("{} overlaps staged macro {first}", head.name);
                staging.queue.abort(reason.clone());
                staging.message = Some(reason);
                return;
            }
        }
        staging.queue.pending.pop_front();
        let command_id = self.allocate_command_id();
        let command = GeometryEditCommand {
            command_id,
            shape_id,
            expected_version,
            op: GeometryEditOp::MoveShape,
            requested_bbox: head.rect,
        };
        let command_path = self
            .edit_command_dir
            .as_ref()
            .map(|dir| dir.join(format!("command-{command_id}.json")));
        let result_path = self
            .edit_result_dir
            .as_ref()
            .map(|dir| dir.join(format!("result-{command_id}.json")));
        match self.edit_transport.send_geometry(
            command_path.as_deref(),
            &command,
            Some(head.name.as_str()),
            Some(head.orient.as_str()),
            Some(placement_status.as_str()),
        ) {
            Ok(()) => {
                if let Some(staging) = self.macro_staging.as_mut() {
                    staging.message = None;
                    staging.queue.active = Some(crate::macro_ops::ActiveMacroCommand {
                        command_id,
                        name: head.name.clone(),
                        orient: head.orient,
                        placement_status: Some(placement_status),
                    });
                }
                self.pending_edit = Some(PendingEdit {
                    result_path,
                    staged_macro,
                });
                self.last_edit_result = Some(format!("command {command_id} pending"));
            }
            Err(err) => {
                let message = format!("failed to write edit command: {err}");
                if let Some(staging) = self.macro_staging.as_mut() {
                    staging.queue.abort(message.clone());
                    staging.message = Some(message.clone());
                }
                self.last_edit_result = Some(message);
            }
        }
    }

    /// Reconciles macro staging after a snapshot reload and advances the
    /// macro operation queue. Called from the edit result poller.
    pub(in crate::app) fn finish_macro_edit_result(&mut self, result: &GeometryEditResult) {
        let accepted = matches!(
            result.status,
            GeometryEditStatus::Accepted | GeometryEditStatus::AdjustedAccepted
        );
        let staged_macro = self
            .pending_edit
            .as_ref()
            .and_then(|pending| pending.staged_macro.clone());
        let Some(staging) = self.macro_staging.as_mut() else {
            return;
        };
        if accepted {
            self.minimap.macros_changed();
        }
        if accepted && result.shape_id != 0 && result.staging_revision.is_some() {
            if let Some(commit) = &staged_macro {
                staging.stage_placed(&commit.name, result.shape_id, result.committed_bbox);
                staging
                    .orient_by_name
                    .insert(commit.name.clone(), commit.orient);
                if Arc::make_mut(&mut self.special_paths).suppress_placed(&self.db, result.shape_id)
                {
                    self.geometry_epoch = self.geometry_epoch.wrapping_add(1);
                    self.gpu_tile_worker =
                        GpuTileWorker::new(self.db.clone(), self.special_paths.clone());
                }
            }
        }
        let mut accepted_name = None;
        if let Some(active) = staging.queue.active.take() {
            if active.command_id == result.command_id {
                if accepted {
                    if let Some(status) = active.placement_status {
                        staging.set_status(&active.name, status);
                    }
                    accepted_name = Some(active.name.clone());
                    staging.orient_by_name.insert(active.name, active.orient);
                } else {
                    staging.queue.abort(format!(
                        "placement of {} was rejected by the layout edit session",
                        active.name
                    ));
                }
            } else {
                staging.queue.active = Some(active);
            }
        }
        if accepted {
            if let Some(staged_macro) = staged_macro {
                staging.commit_staged_move(
                    &staged_macro.name,
                    staged_macro.orient,
                    result.committed_bbox,
                );
                if let Some(status) = staged_macro
                    .placement_status
                    .as_deref()
                    .and_then(PlacementStatus::parse)
                {
                    staging.set_status(&staged_macro.name, status);
                }
            }
        }
        if result.staging_revision.is_none() {
            staging.reconcile(&self.db);
        }
        staging.queue.finish_if_idle();
        if let Some(name) = accepted_name {
            self.restore_macro_staging_entry(&name);
        }
    }

    pub(in crate::app) fn abort_macro_queue(&mut self, reason: impl Into<String>) {
        if let Some(staging) = self
            .macro_staging
            .as_mut()
            .filter(|staging| staging.queue.is_busy())
        {
            staging.queue.abort(reason);
        }
        self.complete_macro_history();
    }
}
