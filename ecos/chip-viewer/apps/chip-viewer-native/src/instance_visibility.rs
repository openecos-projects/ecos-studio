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

/// Paints a tri-state checkbox (check / dash / empty) and returns the click
/// response. The caller maps a click to the desired child state. The box
/// uses the same `icon_width`/`icon_spacing` metrics as egui's `Checkbox` so
/// the row aligns with the plain checkboxes beside it.
pub(crate) fn tri_state_checkbox(
    ui: &mut egui::Ui,
    state: TriState,
    label: &str,
) -> egui::Response {
    let box_side = ui.spacing().icon_width;
    let icon_spacing = ui.spacing().icon_spacing;
    let galley = ui.painter().layout_no_wrap(
        label.to_string(),
        egui::FontId::proportional(14.0),
        egui::Color32::PLACEHOLDER,
    );
    let (rect, response) = ui.allocate_exact_size(
        egui::vec2(
            box_side + icon_spacing + galley.size().x,
            box_side.max(galley.size().y),
        ),
        egui::Sense::click(),
    );
    response.widget_info(|| {
        egui::WidgetInfo::selected(
            egui::WidgetType::Checkbox,
            true,
            state == TriState::All,
            galley.text(),
        )
    });
    let visuals = ui
        .style()
        .interact_selectable(&response, state == TriState::All);
    if ui.is_rect_visible(rect) {
        let box_rect = egui::Rect::from_min_size(rect.min, egui::vec2(box_side, box_side));
        ui.painter().rect_filled(box_rect, 2.0, visuals.bg_fill);
        ui.painter().rect_stroke(
            box_rect,
            2.0,
            egui::Stroke::new(1.5, visuals.fg_stroke.color),
            egui::StrokeKind::Inside,
        );
        let mark_color = visuals.fg_stroke.color;
        match state {
            TriState::All => {
                let p = box_rect.shrink(box_side * 0.25);
                ui.painter().line_segment(
                    [
                        egui::pos2(p.left(), p.center().y),
                        egui::pos2(p.left_center().x, p.bottom()),
                    ],
                    egui::Stroke::new(2.0, mark_color),
                );
                ui.painter().line_segment(
                    [
                        egui::pos2(p.left_center().x, p.bottom()),
                        egui::pos2(p.right(), p.top()),
                    ],
                    egui::Stroke::new(2.0, mark_color),
                );
            }
            TriState::Partial => {
                ui.painter().line_segment(
                    [
                        egui::pos2(box_rect.left() + 3.0, box_rect.center().y),
                        egui::pos2(box_rect.right() - 3.0, box_rect.center().y),
                    ],
                    egui::Stroke::new(2.0, mark_color),
                );
            }
            TriState::None => {}
        }
        let text_pos = egui::pos2(
            box_rect.right() + icon_spacing,
            rect.center().y - galley.size().y * 0.5,
        );
        ui.painter().galley(text_pos, galley, visuals.text_color());
    }
    response
}

/// One selectable child row of a tri-state sidebar group.
pub(crate) struct SidebarGroupChild {
    pub label: &'static str,
    pub swatch: Option<egui::Color32>,
    pub tooltip: &'static str,
    pub count: usize,
    pub visible: bool,
}

/// Interaction produced by [`sidebar_tristate_tree`]; the caller applies it
/// to its own visibility state.
pub(crate) enum SidebarGroupAction {
    SetAll(bool),
    SetChild { index: usize, visible: bool },
}

/// Renders a tri-state parent row followed by one plain checkbox per child.
/// A single click on the parent toggles every child, a double click expands
/// or collapses the child rows. Returns the action to apply when the user
/// interacted with the group.
pub(crate) fn sidebar_tristate_tree(
    ui: &mut egui::Ui,
    tree_key: &str,
    title: &str,
    parent_tooltip: &str,
    children: &[SidebarGroupChild],
) -> Option<SidebarGroupAction> {
    let mut action = None;
    let total_count = children.iter().map(|child| child.count).sum::<usize>();
    let visible_count = children.iter().filter(|child| child.visible).count();
    let tri_state = match visible_count {
        0 => TriState::None,
        n if n == children.len() => TriState::All,
        _ => TriState::Partial,
    };
    let tree_id = ui.id().with(tree_key);
    let mut expanded = true;
    ui.ctx()
        .data_mut(|data| expanded = data.get_persisted::<bool>(tree_id).unwrap_or(true));

    ui.horizontal(|ui| {
        let (_, arrow) = ui.allocate_exact_size(egui::vec2(14.0, 16.0), egui::Sense::click());
        egui::collapsing_header::paint_default_icon(ui, if expanded { 1.0 } else { 0.0 }, &arrow);
        if arrow
            .on_hover_text(if expanded { "Collapse" } else { "Expand" })
            .clicked()
        {
            expanded = !expanded;
        }
        if tri_state_checkbox(ui, tri_state, title)
            .on_hover_text(parent_tooltip)
            .clicked()
        {
            action = Some(SidebarGroupAction::SetAll(tri_state != TriState::All));
        }
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            ui.label(
                egui::RichText::new(total_count.to_string())
                    .small()
                    .color(crate::app::ecos_text_secondary()),
            );
        });
    });
    ui.data_mut(|data| data.insert_persisted(tree_id, expanded));

    if expanded {
        ui.indent(format!("{tree_key}_children"), |ui| {
            for (index, child) in children.iter().enumerate() {
                let mut visible = child.visible;
                ui.horizontal(|ui| {
                    if let Some(color) = child.swatch {
                        color_swatch(ui, color);
                    }
                    ui.checkbox(&mut visible, child.label)
                        .on_hover_text(child.tooltip);
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        ui.label(
                            egui::RichText::new(child.count.to_string())
                                .small()
                                .color(crate::app::ecos_text_secondary()),
                        );
                    });
                });
                if visible != child.visible {
                    action = Some(SidebarGroupAction::SetChild { index, visible });
                }
            }
        });
    }
    action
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
