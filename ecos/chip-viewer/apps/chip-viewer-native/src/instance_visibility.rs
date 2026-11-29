//! Per-class visibility for layout instances (macro, standard cell, filler).
//!
//! The drawing-data sidebar exposes an "Instances" tri-state node whose
//! children toggle each class independently. Classification is viewer-side:
//! fillers are recognized by instance/master naming heuristics, macros by
//! their block masters, and everything else is a standard cell.
//!
//! The tri-state tree renderer is shared with the other grouped sidebar
//! nodes (nets, PDN) so every group behaves identically.

use chip_model::OwnerRef;
use chip_view_db::ChipViewDb;

use crate::macro_staging::is_block_master;

/// Instance classes controlled under the "Instances" drawing-data node.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum InstanceClass {
    Macro,
    StdCell,
    Filler,
}
pub(crate) fn classify_instance(db: &ChipViewDb, owner: &OwnerRef) -> InstanceClass {
    let inst_name = db.owner_name(owner);
    let local = db.owner_local_name(owner);
    let master = db.instance_master_name(owner);
    if is_filler_instance(inst_name, local.or(master)) {
        return InstanceClass::Filler;
    }
    match master {
        Some(master) if db.master_by_name(master).is_some_and(is_block_master) => {
            InstanceClass::Macro
        }
        _ => InstanceClass::StdCell,
    }
}

/// True when the instance name or master local info matches filler/decap/tap
/// naming conventions.
pub(crate) fn is_filler_instance(inst_name: Option<&str>, master_name: Option<&str>) -> bool {
    let is_filler_str = |s: &str| -> bool {
        let s = s.trim();
        if s.is_empty() {
            return false;
        }
        let lower = s.to_ascii_lowercase();
        lower.contains("fill")
            || lower.contains("decap")
            || lower.contains("tapcell")
            || lower.contains("welltap")
            || lower.contains("tapvpwr")
            || lower.contains("tapvgnd")
            || lower.contains("endcap")
            || lower.starts_with("tap_")
            || (lower.starts_with("tap") && lower.contains('_'))
            || lower.ends_with("_tap")
            || lower.contains("__tap")
            || lower.starts_with("phy_")
            || lower.starts_with("filler")
    };
    inst_name.is_some_and(is_filler_str) || master_name.is_some_and(is_filler_str)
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
