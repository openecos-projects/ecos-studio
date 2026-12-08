//! Independent cell visibility and grouped sidebar controls.
pub(crate) use crate::cell_style::CellKind as InstanceClass;
use chip_view_db::ChipViewDb;
use chipgeom_format::OwnerRef;
use std::collections::HashSet;

pub fn classify_instance_with_clocks(
    db: &ChipViewDb,
    owner: &OwnerRef,
    clocks: Option<&HashSet<String>>,
) -> InstanceClass {
    crate::cell_style::classify_db_instance(db, owner, clocks)
}
pub(crate) fn classify_instance(db: &ChipViewDb, owner: &OwnerRef) -> InstanceClass {
    classify_instance_with_clocks(db, owner, None)
}
/// Independent visibility switch per instance class; all visible by default.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct InstanceClassVisibility {
    pub macro_: bool,
    pub io_cell: bool,
    pub clock: bool,
    pub buffer: bool,
    pub sequential: bool,
    pub logic: bool,
    pub tap_tie: bool,
    pub decap: bool,
    pub filler: bool,
}

impl Default for InstanceClassVisibility {
    fn default() -> Self {
        Self {
            macro_: true,
            io_cell: true,
            clock: true,
            buffer: true,
            sequential: true,
            logic: true,
            tap_tie: true,
            decap: true,
            filler: true,
        }
    }
}

/// Tri-state of the "Instances" parent node derived from its children.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum TriState {
    All,
    None,
    Partial,
}

impl InstanceClassVisibility {
    pub(crate) fn is_visible(self, class: InstanceClass) -> bool {
        match class {
            InstanceClass::Macro => self.macro_,
            InstanceClass::IoCell => self.io_cell,
            InstanceClass::Clock => self.clock,
            InstanceClass::Buffer => self.buffer,
            InstanceClass::Sequential => self.sequential,
            InstanceClass::Logic => self.logic,
            InstanceClass::TapTie => self.tap_tie,
            InstanceClass::Decap => self.decap,
            InstanceClass::Filler => self.filler,
        }
    }

    pub(crate) fn set_visible(&mut self, class: InstanceClass, visible: bool) {
        match class {
            InstanceClass::Macro => self.macro_ = visible,
            InstanceClass::IoCell => self.io_cell = visible,
            InstanceClass::Clock => self.clock = visible,
            InstanceClass::Buffer => self.buffer = visible,
            InstanceClass::Sequential => self.sequential = visible,
            InstanceClass::Logic => self.logic = visible,
            InstanceClass::TapTie => self.tap_tie = visible,
            InstanceClass::Decap => self.decap = visible,
            InstanceClass::Filler => self.filler = visible,
        }
    }

    pub(crate) fn any_standard_visible(self) -> bool {
        self.clock || self.buffer || self.sequential || self.logic || self.tap_tie
    }
    #[cfg(test)]
    pub(crate) fn set_all(&mut self, visible: bool) {
        self.macro_ = visible;
        self.io_cell = visible;
        self.clock = visible;
        self.buffer = visible;
        self.sequential = visible;
        self.logic = visible;
        self.tap_tie = visible;
        self.decap = visible;
        self.filler = visible;
    }

    pub(crate) fn any_visible(self) -> bool {
        InstanceClass::LEGEND
            .iter()
            .any(|&kind| self.is_visible(kind))
    }

    #[cfg(test)]
    pub(crate) fn tri_state(self) -> TriState {
        if self == Self::default() {
            TriState::All
        } else if self.any_visible() {
            TriState::Partial
        } else {
            TriState::None
        }
    }
}

pub(crate) fn color_swatch(ui: &mut egui::Ui, color: egui::Color32) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(9., 9.), egui::Sense::hover());
    ui.painter().rect(
        rect,
        2.,
        color,
        egui::Stroke::new(1., egui::Color32::from_white_alpha(64)),
        egui::StrokeKind::Inside,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn class_visibility_defaults_all_visible_and_reports_tri_state() {
        let visibility = InstanceClassVisibility::default();
        assert!(visibility.any_visible());
        assert_eq!(visibility.tri_state(), TriState::All);

        let mut partial = visibility;
        partial.set_visible(InstanceClass::Logic, false);
        assert_eq!(partial.tri_state(), TriState::Partial);
        assert!(!partial.is_visible(InstanceClass::Logic));
        assert!(partial.is_visible(InstanceClass::Macro));

        let mut none = visibility;
        none.set_all(false);
        assert_eq!(none.tri_state(), TriState::None);
        assert!(!none.any_visible());
    }
}
