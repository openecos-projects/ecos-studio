use super::*;
use crate::macro_history::{HistoryAction, Placement, PlacementChange, PlacementSnapshot};

pub(in crate::app) struct PendingMacroHistory {
    pub(super) before: PlacementSnapshot,
    pub(super) preview: Vec<PlannedMacroMove>,
    dirty_before: bool,
    replay: Option<HistoryReplay>,
}

struct HistoryReplay {
    action: HistoryAction,
    target: PlacementSnapshot,
    dirty_after: bool,
}

impl LoadedViewer {
    pub(super) fn macro_edit_idle(&self) -> bool {
        self.edit_enabled
            && !self.readonly_while_running
            && self.draft.is_none()
            && self.macro_interaction.is_none()
            && self.pending_edit.is_none()
            && self.pending_reload.is_none()
            && self.pending_session_action.is_none()
            && !self.macro_queue_busy()
    }

    pub(super) fn begin_macro_history(&mut self, moves: &[PlannedMacroMove]) {
        if self.pending_macro_history.is_some() {
            return;
        }
        self.pending_macro_history = Some(PendingMacroHistory {
            before: self.capture_macro_placements(moves.iter().map(|item| &item.name)),
            preview: Vec::new(),
            dirty_before: self.session_dirty,
            replay: None,
        });
    }

    fn capture_macro_placements<'a>(
        &self,
        names: impl Iterator<Item = &'a String>,
    ) -> PlacementSnapshot {
        let Some(staging) = self.macro_staging.as_ref() else {
            return Default::default();
        };
        names
            .filter_map(|name| {
                Placement::capture(staging, &self.db, name).map(|state| (name.clone(), state))
            })
            .collect()
    }

    pub(in crate::app) fn run_macro_history(&mut self, action: HistoryAction) {
        if !self.macro_edit_idle() {
            return;
        }
        let Some(change) = self.macro_history.peek(action) else {
            return;
        };
        let (target, dirty_after) = match action {
            HistoryAction::Undo => (change.before.clone(), change.dirty_before),
            HistoryAction::Redo => (change.after.clone(), true),
        };
        let before = self.capture_macro_placements(target.keys());
        let moves = target
            .iter()
            .filter_map(|(name, state)| {
                let current = before.get(name);
                (current != Some(state)).then(|| PlannedMacroMove {
                    name: name.clone(),
                    rect: state.rect,
                    orient: state.orient,
                    staged: state.staged.is_some()
                        && state.status == PlacementStatus::Unplaced
                        && current.is_some_and(|item| {
                            item.staged.is_some() && item.status == PlacementStatus::Unplaced
                        }),
                    placement_status: Some(state.status),
                })
            })
            .collect::<Vec<_>>();
        let label = match action {
            HistoryAction::Undo => "Undo",
            HistoryAction::Redo => "Redo",
        };
        if let Some(reason) = self.macro_history_validation_error(&moves, &target) {
            if let Some(staging) = self.macro_staging.as_mut() {
                staging.message = Some(reason);
            }
            return;
        }
        self.pending_macro_history = Some(PendingMacroHistory {
            before,
            preview: Vec::new(),
            dirty_before: self.session_dirty,
            replay: Some(HistoryReplay {
                action,
                target,
                dirty_after,
            }),
        });
        self.queue_macro_moves(moves, Some(label.into()));
    }

    fn macro_history_validation_error(
        &self,
        moves: &[PlannedMacroMove],
        target: &PlacementSnapshot,
    ) -> Option<String> {
        // Validate restored placements with the same hard collision rules.
        // A restored staging slot is outside the core by design.
        let validation_moves = moves
            .iter()
            .map(|item| {
                let mut item = item.clone();
                let state = &target[&item.name];
                item.staged = state.staged.is_some() && state.status == PlacementStatus::Unplaced;
                if Placement::capture(
                    self.macro_staging
                        .as_ref()
                        .expect("history requires staging"),
                    &self.db,
                    &item.name,
                )
                .is_none_or(|current| current.rect != item.rect || current.staged.is_some())
                {
                    item.placement_status = None;
                }
                item
            })
            .collect::<Vec<_>>();
        self.macro_moves_validation_error(&validation_moves)
    }

    pub(super) fn restore_macro_staging_entry(&mut self, name: &str) {
        let Some(replay) = self
            .pending_macro_history
            .as_ref()
            .and_then(|edit| edit.replay.as_ref())
        else {
            return;
        };
        let Some(entry) = replay
            .target
            .get(name)
            .and_then(|placement| placement.staged.as_ref())
        else {
            return;
        };
        if let Some(staging) = self.macro_staging.as_mut().filter(|staging| {
            crate::macro_staging::instance_shape(&self.db, name).is_none()
                && !staging
                    .staged
                    .iter()
                    .any(|candidate| candidate.name == name)
        }) {
            staging.staged.push(entry.clone());
        }
    }

    pub(in crate::app) fn complete_macro_history(&mut self) {
        if self.macro_queue_busy() {
            return;
        }
        let Some(edit) = self.pending_macro_history.take() else {
            return;
        };
        let after = self.capture_macro_placements(
            edit.before
                .keys()
                .chain(edit.replay.iter().flat_map(|replay| replay.target.keys())),
        );
        self.session_dirty = edit.dirty_before || edit.before != after;
        match edit.replay {
            Some(replay) if replay.target == after => {
                self.macro_history.complete(replay.action);
                self.session_dirty = replay.dirty_after;
            }
            Some(_) => {
                if let Some(staging) = self
                    .macro_staging
                    .as_mut()
                    .filter(|staging| staging.queue.failure.is_none())
                {
                    staging.message =
                        Some("Layout session did not restore the requested placement".into());
                }
            }
            None => self.macro_history.record(PlacementChange {
                before: edit.before,
                after,
                dirty_before: edit.dirty_before,
            }),
        }
    }

    pub(super) fn macro_history_controls(&mut self, ui: &mut egui::Ui) {
        let idle = self.macro_edit_idle();
        ui.horizontal(|ui| {
            for (action, label, tooltip) in [
                (HistoryAction::Undo, "Undo", "Undo macro placement (Ctrl+Z)"),
                (
                    HistoryAction::Redo,
                    "Redo",
                    "Redo macro placement (Ctrl+Y or Ctrl+Shift+Z)",
                ),
            ] {
                let response = ui.add_enabled(
                    idle && self.macro_history.peek(action).is_some(),
                    egui::Button::new(label).small(),
                );
                if response
                    .on_hover_text(tooltip)
                    .on_disabled_hover_text(tooltip)
                    .clicked()
                {
                    self.run_macro_history(action);
                }
            }
        });
    }

    pub(super) fn handle_macro_history_shortcuts(&mut self, ui: &egui::Ui) {
        if self.macro_staging.is_none() || !self.macro_edit_idle() {
            return;
        }
        let action = ui.input_mut(|input| {
            let modifiers = if input.modifiers.ctrl {
                egui::Modifiers::CTRL
            } else {
                egui::Modifiers::COMMAND
            };
            if input.consume_key(modifiers | egui::Modifiers::SHIFT, egui::Key::Z)
                || input.consume_key(modifiers, egui::Key::Y)
            {
                Some(HistoryAction::Redo)
            } else if input.consume_key(modifiers, egui::Key::Z) {
                Some(HistoryAction::Undo)
            } else {
                None
            }
        });
        if let Some(action) = action {
            self.run_macro_history(action);
        }
    }
}
