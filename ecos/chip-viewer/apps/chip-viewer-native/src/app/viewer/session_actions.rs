use super::*;

impl LoadedViewer {
    pub(super) fn wire_step(&self) -> &'static str {
        self.step_catalog
            .current()
            .and_then(|entry| crate::edit_domain::canonical_edit_step(&entry.step))
            .unwrap_or_default()
    }

    pub(in crate::app) fn request_session_action(
        &mut self,
        action: SessionActionKind,
        close_after: bool,
    ) {
        self.request_session_action_with_options(action, close_after, false);
    }

    pub(in crate::app) fn request_save_and_resume_flow(&mut self) {
        if self.readonly_while_running || self.pending_reload.is_some() {
            self.last_edit_result = Some("Wait for the flow or snapshot reload to finish".into());
            return;
        }
        if let Some(blocker) = macro_save_blocker(self.macro_staging.as_ref()) {
            self.last_edit_result = Some(blocker);
            return;
        }
        if self.pending_edit.is_some()
            || self.draft.is_some()
            || self.pending_session_action.is_some()
            || self.macro_queue_busy()
        {
            self.last_edit_result = Some("wait for the current edit to finish".to_string());
            return;
        }
        if self.has_unsaved_edits() {
            self.request_session_action_with_options(SessionActionKind::Save, true, true);
        } else {
            self.pending_resume_flow = true;
            self.last_edit_result = Some("Resuming flow in ECOS Studio...".to_string());
        }
    }

    fn request_session_action_with_options(
        &mut self,
        action: SessionActionKind,
        close_after: bool,
        resume_flow_after: bool,
    ) {
        if self.readonly_while_running || self.pending_reload.is_some() {
            self.last_edit_result = Some("Wait for the flow or snapshot reload to finish".into());
            return;
        }
        if !self.wire_tools.points.is_empty() && action != SessionActionKind::Discard {
            self.last_edit_result = Some(
                "Finish the wire with Enter or cancel it with Esc before saving or verifying"
                    .into(),
            );
            return;
        }
        if !self.has_unsaved_edits() && action != SessionActionKind::Verify {
            self.last_edit_result = Some("there are no uncommitted layout edits".to_string());
            return;
        }
        if matches!(action, SessionActionKind::Save) {
            if let Some(blocker) = macro_save_blocker(self.macro_staging.as_ref()) {
                self.last_edit_result = Some(blocker);
                return;
            }
        }
        if self.pending_edit.is_some()
            || self.draft.is_some()
            || self.pending_session_action.is_some()
            || self.macro_queue_busy()
        {
            self.last_edit_result = Some("wait for the current edit to finish".to_string());
            return;
        }
        if !self.edit_bridge_available() {
            self.last_edit_result = Some("No layout edit bridge is available".into());
            return;
        }

        let sequence = self.allocate_command_id();
        let command = if self.edit_domain.is_wire() {
            let scale = self
                .db
                .snapshot()
                .manifest()
                .dbu_per_micron
                .unwrap_or_default();
            let patch = self.wires.build_patch(self.wire_step(), scale);
            let nonce = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let pid = std::process::id();
            let label = action.label();
            SessionActionCommand {
                command_id: SessionCommandId::Wire(format!(
                    "wire-{label}-{pid}-{nonce}-{sequence}"
                )),
                action,
                edit_kind: Some("wire".into()),
                patch: Some(patch),
            }
        } else {
            SessionActionCommand {
                command_id: SessionCommandId::Macro(sequence),
                action,
                edit_kind: None,
                patch: None,
            }
        };
        let command_path = self.edit_command_dir.as_ref().map(|dir| {
            dir.join(format!(
                "control-{}-{}.json",
                action.label(),
                command.command_id
            ))
        });
        let result_path = self.edit_result_dir.as_ref().map(|dir| {
            dir.join(format!(
                "control-result-{}-{}.json",
                action.label(),
                command.command_id
            ))
        });
        let progress_path = self.edit_result_dir.as_ref().map(|dir| {
            dir.join(format!(
                "control-progress-{}-{}.json",
                action.label(),
                command.command_id
            ))
        });

        match self
            .edit_transport
            .send_control(command_path.as_deref(), &command)
        {
            Ok(()) => {
                self.pending_session_action = Some(PendingSessionAction {
                    action,
                    command_id: command.command_id.clone(),
                    queued_at: Instant::now(),
                    progress_path,
                    result_path,
                });
                self.session_action_progress = Some(SessionActionProgress::new(
                    action,
                    command.command_id,
                    SessionActionProgressPhase::Queued,
                    0,
                    format!(
                        "Waiting for ECOS Studio to accept the {} request",
                        action.label()
                    ),
                ));
                self.close_after_session_action = close_after;
                self.resume_flow_after_session_action =
                    resume_flow_after && matches!(action, SessionActionKind::Save);
                self.last_edit_result = Some(format!("{} pending", action.label()));
            }
            Err(err) => {
                let message = format!("failed to request {}: {err}", action.label());
                self.session_action_progress = Some(SessionActionProgress::new(
                    action,
                    command.command_id,
                    SessionActionProgressPhase::Failed,
                    100,
                    message.clone(),
                ));
                self.last_edit_result = Some(message);
            }
        }
    }

    pub(in crate::app) fn poll_session_action_progress(&mut self) {
        let Some(pending) = self.pending_session_action.as_ref() else {
            return;
        };
        // Wire controls only promise a result file. Verification and apply can
        // take minutes and a missing optional progress file is not a rejection.
        if self.edit_transport.pending.is_some()
            || matches!(pending.command_id, SessionCommandId::Wire(_))
        {
            return;
        }
        let expected_action = pending.action;
        let expected_command_id = pending.command_id.clone();
        let Some(progress_path) = pending.progress_path.as_deref() else {
            return;
        };
        let poll = read_session_action_progress(
            expected_action,
            &expected_command_id,
            progress_path,
            pending.queued_at.elapsed(),
        );
        match poll {
            SessionActionProgressPoll::Waiting => {}
            SessionActionProgressPoll::Updated(progress) => {
                self.session_action_progress = Some(progress);
            }
            SessionActionProgressPoll::TimedOut => {
                let message = format!(
                    "Timed out waiting for ECOS Studio to accept the {} request. Keep ECOS Studio running and reopen layout editing before retrying. If ECOS Studio is closed, close this window without saving.",
                    expected_action.label()
                );
                self.last_edit_result = Some(message.clone());
                self.session_action_progress = Some(SessionActionProgress::new(
                    expected_action,
                    expected_command_id,
                    SessionActionProgressPhase::Failed,
                    100,
                    message,
                ));
                self.pending_session_action = None;
                self.close_after_session_action = false;
                self.resume_flow_after_session_action = false;
            }
        }
    }

    /// Returns true when a successful Save or Discard was requested by the
    /// close confirmation and the native window may now exit.
    pub(in crate::app) fn poll_session_action_result(&mut self) -> bool {
        if self.pending_reload.is_some() {
            // A reload started by an earlier result is still in flight.
            return false;
        }
        let Some(pending) = &self.pending_session_action else {
            return false;
        };
        let expected_action = pending.action;
        let expected_command_id = pending.command_id.clone();
        let result = if self.edit_transport.pending.is_some() {
            let Some(reply) = self.edit_transport.control_result.take() else {
                return false;
            };
            self.edit_transport.pending = None;
            Some(reply)
        } else {
            let Some(path) = pending.result_path.as_deref() else {
                return false;
            };
            if !path.exists() {
                return false;
            }
            fs::read_to_string(path)
                .ok()
                .and_then(|text| serde_json::from_str::<SessionActionResult>(&text).ok())
        };
        let result = match result {
            Some(result)
                if result.action == expected_action && result.command_id == expected_command_id =>
            {
                result
            }
            Some(_) => {
                let message = "received a mismatched session action result".to_string();
                self.last_edit_result = Some(message.clone());
                self.session_action_progress = Some(SessionActionProgress::new(
                    expected_action,
                    expected_command_id,
                    SessionActionProgressPhase::Failed,
                    100,
                    message,
                ));
                self.pending_session_action = None;
                self.close_after_session_action = false;
                self.resume_flow_after_session_action = false;
                return false;
            }
            None => {
                let message = "failed to read session action result".to_string();
                self.last_edit_result = Some(message.clone());
                self.session_action_progress = Some(SessionActionProgress::new(
                    expected_action,
                    expected_command_id,
                    SessionActionProgressPhase::Failed,
                    100,
                    message,
                ));
                self.pending_session_action = None;
                self.close_after_session_action = false;
                self.resume_flow_after_session_action = false;
                return false;
            }
        };

        let close_after = self.close_after_session_action;
        let resume_flow_after = self.resume_flow_after_session_action;
        self.close_after_session_action = false;
        self.resume_flow_after_session_action = false;
        self.pending_session_action = None;
        if self.edit_domain.is_wire() {
            self.wire_diagnostics.clone_from(&result.diagnostics);
        }
        if !result.accepted || expected_action == SessionActionKind::Verify {
            let message = session_action_result_message(&result);
            self.last_edit_result = Some(message.clone());
            self.session_action_progress = Some(SessionActionProgress::new(
                expected_action,
                expected_command_id,
                if result.accepted {
                    SessionActionProgressPhase::Completed
                } else {
                    SessionActionProgressPhase::Failed
                },
                100,
                message,
            ));
            return false;
        }

        // The host has committed or discarded this exact patch. A subsequent
        // local reload failure must never allow the same operations to be saved twice.
        if self.edit_domain.is_wire() {
            self.wires = Default::default();
            self.wire_tools = Default::default();
            self.session_dirty = false;
            if expected_action == SessionActionKind::Discard
                && result.geometry_manifest_path.is_none()
            {
                let message = session_action_result_message(&result);
                self.last_edit_result = Some(message.clone());
                self.session_action_progress = Some(SessionActionProgress::new(
                    expected_action,
                    expected_command_id,
                    SessionActionProgressPhase::Completed,
                    100,
                    message,
                ));
                self.close_confirmation_visible = false;
                return close_after;
            }
        }
        self.session_action_progress = Some(SessionActionProgress::new(
            expected_action,
            expected_command_id.clone(),
            SessionActionProgressPhase::ReloadingGeometry,
            95,
            "Reloading published geometry",
        ));
        let completion = ReloadCompletion::SessionAction {
            result: result.clone(),
            expected_action,
            expected_command_id: expected_command_id.clone(),
            close_after,
            resume_flow_after,
        };
        match self.reload_snapshot_at(result.geometry_manifest_path.as_deref(), completion) {
            Ok(()) => false,
            Err(err) => {
                let message = format!(
                    "{} completed but geometry reload failed: {err}",
                    result.action.label()
                );
                self.last_edit_result = Some(message.clone());
                self.session_action_progress = Some(SessionActionProgress::new(
                    expected_action,
                    expected_command_id,
                    SessionActionProgressPhase::Failed,
                    100,
                    message,
                ));
                false
            }
        }
    }
}

#[cfg(test)]
#[path = "session_actions_tests.rs"]
mod tests;
