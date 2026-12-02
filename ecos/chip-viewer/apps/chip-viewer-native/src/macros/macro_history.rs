use std::collections::{BTreeMap, VecDeque};

use chip_view_db::ChipViewDb;
use chipgeom_format::Rect32;

use crate::macro_ops::PlacementStatus;
use crate::macro_orient::MacroOrientation;
use crate::macro_staging::{instance_shape, MacroStagingState, StagedMacro};

const HISTORY_LIMIT: usize = 128;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Placement {
    pub rect: Rect32,
    pub orient: MacroOrientation,
    pub status: PlacementStatus,
    pub staged: Option<StagedMacro>,
}

impl Placement {
    pub fn capture(staging: &MacroStagingState, db: &ChipViewDb, name: &str) -> Option<Self> {
        let status = staging.status_of(name);
        if let Some(entry) = staging.staged.iter().find(|entry| entry.name == name) {
            return Some(Self {
                rect: entry.rect,
                orient: entry.orient,
                status,
                staged: Some(entry.clone()),
            });
        }
        Some(Self {
            rect: instance_shape(db, name)?.bbox,
            orient: staging.orient_of(name),
            status,
            staged: None,
        })
    }
}

pub(crate) type PlacementSnapshot = BTreeMap<String, Placement>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HistoryAction {
    Undo,
    Redo,
}

#[derive(Debug)]
pub(crate) struct PlacementChange {
    pub before: PlacementSnapshot,
    pub after: PlacementSnapshot,
    pub dirty_before: bool,
}

#[derive(Default)]
pub(crate) struct MacroHistory {
    undo: VecDeque<PlacementChange>,
    redo: Vec<PlacementChange>,
}

impl MacroHistory {
    pub fn peek(&self, action: HistoryAction) -> Option<&PlacementChange> {
        match action {
            HistoryAction::Undo => self.undo.back(),
            HistoryAction::Redo => self.redo.last(),
        }
    }

    pub fn record(&mut self, change: PlacementChange) {
        if change.before == change.after {
            return;
        }
        self.redo.clear();
        self.push_undo(change);
    }

    pub fn complete(&mut self, action: HistoryAction) {
        match action {
            HistoryAction::Undo => self.redo.extend(self.undo.pop_back()),
            HistoryAction::Redo => {
                if let Some(change) = self.redo.pop() {
                    self.push_undo(change);
                }
            }
        }
    }

    fn push_undo(&mut self, change: PlacementChange) {
        if self.undo.len() == HISTORY_LIMIT {
            self.undo.pop_front();
        }
        self.undo.push_back(change);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(x: i32) -> PlacementChange {
        let placement = |x| Placement {
            rect: Rect32 {
                lx: x,
                ly: 0,
                hx: x + 1,
                hy: 1,
            },
            orient: MacroOrientation::R0,
            status: PlacementStatus::Placed,
            staged: None,
        };
        PlacementChange {
            before: BTreeMap::from([("macro".into(), placement(x))]),
            after: BTreeMap::from([("macro".into(), placement(x + 1))]),
            dirty_before: x > 0,
        }
    }

    #[test]
    fn history_bounds_undo_and_redo_and_discards_redo_on_a_branch() {
        let mut history = MacroHistory::default();
        for x in 0..=HISTORY_LIMIT as i32 {
            history.record(change(x));
        }
        for x in (1..=HISTORY_LIMIT as i32).rev() {
            assert_eq!(
                history.peek(HistoryAction::Undo).unwrap().before,
                change(x).before
            );
            history.complete(HistoryAction::Undo);
        }
        assert!(history.peek(HistoryAction::Undo).is_none());
        history.complete(HistoryAction::Redo);
        assert_eq!(
            history.peek(HistoryAction::Undo).unwrap().after,
            change(1).after
        );
        history.record(change(300));
        assert!(history.peek(HistoryAction::Redo).is_none());
    }
}
