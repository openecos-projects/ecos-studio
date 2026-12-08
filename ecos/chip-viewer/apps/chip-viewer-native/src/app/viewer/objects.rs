use super::*;
use crate::instance_visibility::{color_swatch, TriState};

#[derive(Clone, Copy, PartialEq, Eq)]
enum ObjectSoloTarget {
    InstancesGroup,
    NetsGroup,
    PdnGroup,
    Category(DrawingCategory),
}
use ObjectSoloTarget::*;

impl ObjectSoloTarget {
    fn categories(&self) -> &[DrawingCategory] {
        use DrawingCategory::*;
        match self {
            InstancesGroup => &[
                InstanceMacro,
                InstanceIo,
                Halo,
                InstanceClock,
                InstanceBuffer,
                InstanceSequential,
                InstanceLogic,
                InstanceTapTie,
                InstanceDecap,
                InstanceFiller,
            ],
            NetsGroup => &[NetSignal, NetClock, NetOther],
            PdnGroup => &[PdnPower, PdnGround],
            Category(cat) => std::slice::from_ref(cat),
        }
    }
    fn label(self) -> &'static str {
        match self {
            InstancesGroup => "Instances",
            NetsGroup => "Nets",
            PdnGroup => "PDN",
            Category(DrawingCategory::NetSignal) => "Signal",
            Category(DrawingCategory::NetClock) => "Clock",
            Category(DrawingCategory::NetOther) => "Other",
            Category(cat) => cat.label(),
        }
    }
}

#[derive(Clone, Copy)]
pub(in crate::app) struct ObjectSolo {
    target: ObjectSoloTarget,
    saved: ObjectVisibility,
}

impl LoadedViewer {
    fn toggle_object_solo(&mut self, target: ObjectSoloTarget) {
        let previous = self.object_solo.take();
        let saved = previous.map_or(self.object_visibility, |solo| solo.saved);
        if previous.is_some_and(|solo| solo.target == target) {
            self.object_visibility = saved;
        } else {
            self.object_solo = Some(ObjectSolo { target, saved });
            self.object_visibility.set_all_visible(false);
            for &cat in target.categories() {
                self.object_visibility.set_category_visible(cat, true);
            }
        }
        self.apply_object_visibility();
    }

    fn set_object_visibility(&mut self, target: Option<ObjectSoloTarget>, visible: bool) {
        self.object_solo = None;
        if let Some(target) = target {
            for &category in target.categories() {
                self.object_visibility
                    .set_category_visible(category, visible);
            }
        } else {
            self.object_visibility.set_all_visible(visible);
        }
        self.apply_object_visibility();
    }

    pub(super) fn object_solo_badge(&mut self, ui: &mut egui::Ui, banner: bool) {
        if let Some(solo) = self.object_solo {
            let prefix = if banner { "Solo" } else { "Obj" };
            if layers::visibility_badge(
                ui,
                &format!("{prefix}: {}", solo.target.label()),
                banner,
                "Restore previous object visibility",
            ) {
                self.toggle_object_solo(solo.target);
            }
        }
    }

    pub(super) fn sidebar_drawing_data_section(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            if dock_heading(ui, "OBJECTS", self.objects_collapsed).clicked() {
                self.objects_collapsed = !self.objects_collapsed;
            }
            ui.small(format!(
                "{}/{}",
                self.visible_shape_count()
                    .map(layers::compact_count)
                    .unwrap_or_else(|| "…".into()),
                layers::compact_count(self.stats.shape_count)
            ));
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                for (label, visible) in [("None", false), ("All", true)] {
                    if ui.small_button(label).clicked() {
                        self.set_object_visibility(None, visible);
                    }
                }
            });
        });
        self.object_solo_badge(ui, true);
        if self.objects_collapsed {
            return;
        }
        egui::ScrollArea::vertical()
            .id_salt("chip_viewer_drawing_data_scroll")
            .auto_shrink([false, false])
            .show(ui, |ui| {
                for (group, key) in [
                    (InstancesGroup, "drawing_data_instances_tree"),
                    (NetsGroup, "drawing_data_nets_tree"),
                    (PdnGroup, "drawing_data_pdn_tree"),
                ] {
                    let id = ui.id().with(key);
                    let mut expanded = ui.data_mut(|d| d.get_persisted::<bool>(id).unwrap_or(true));
                    ui.horizontal(|ui| {
                        let (_, arrow) =
                            ui.allocate_exact_size(egui::vec2(14., 16.), egui::Sense::click());
                        egui::collapsing_header::paint_default_icon(
                            ui,
                            f32::from(expanded),
                            &arrow,
                        );
                        if arrow
                            .on_hover_text(if expanded { "Collapse" } else { "Expand" })
                            .clicked()
                        {
                            expanded = !expanded;
                            ui.data_mut(|d| d.insert_persisted(id, expanded));
                        }
                        self.object_row(ui, group);
                    });
                    if expanded {
                        ui.indent(key, |ui| {
                            for &cat in group.categories() {
                                ui.horizontal(|ui| {
                                    if group == InstancesGroup {
                                        color_swatch(
                                            ui,
                                            cat.instance_class().map_or(
                                                egui::Color32::from_rgb(255, 140, 0),
                                                crate::cell_style::CellKind::swatch_color,
                                            ),
                                        );
                                    }
                                    self.object_row(ui, Category(cat));
                                });
                            }
                        });
                    }
                }
                for cat in DrawingCategory::SIDEBAR_FLAT {
                    ui.horizontal(|ui| self.object_row(ui, Category(cat)));
                }
            });
    }

    fn object_row(&mut self, ui: &mut egui::Ui, target: ObjectSoloTarget) {
        let categories = target.categories();
        let n = categories
            .iter()
            .filter(|&&cat| self.object_visibility.is_category_visible(cat))
            .count();
        let state = if n == 0 {
            TriState::None
        } else if n == categories.len() {
            TriState::All
        } else {
            TriState::Partial
        };
        let mut checked = state == TriState::All;
        let checkbox = ui.add(
            egui::Checkbox::without_text(&mut checked).indeterminate(state == TriState::Partial),
        );
        let count = categories
            .iter()
            .map(|&cat| self.drawing_category_shape_count(cat))
            .sum();
        let soloed = self.object_solo.is_some_and(|solo| solo.target == target);
        let label = target.label();
        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
            if layers::row_controls(
                ui,
                count,
                label,
                soloed,
                "Restore previous object visibility",
            ) {
                self.toggle_object_solo(target);
            }
            ui.with_layout(egui::Layout::left_to_right(egui::Align::Center), |ui| {
                let text = egui::RichText::new(label);
                let response = ui.add(
                    egui::Label::new(if soloed {
                        text.strong().color(ecos_accent())
                    } else {
                        text
                    })
                    .truncate()
                    .sense(egui::Sense::click()),
                );
                let tooltip = match target {
                    Category(cat) => cat.tooltip(),
                    _ => "Toggle visibility for the whole group",
                };
                if checkbox.on_hover_text(tooltip).clicked()
                    || response.on_hover_text(tooltip).clicked()
                {
                    self.set_object_visibility(Some(target), state != TriState::All);
                }
            });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::tests::close_test_loaded_viewer;

    #[test]
    fn solo_switches_between_rows_and_restores_original_visibility() {
        let (dir, mut viewer) = close_test_loaded_viewer("object_solo");
        viewer
            .object_visibility
            .set_category_visible(DrawingCategory::InstanceClock, false);
        let original = viewer.object_visibility;
        for target in [
            InstancesGroup,
            NetsGroup,
            PdnGroup,
            Category(DrawingCategory::InstanceClock),
        ] {
            viewer.toggle_object_solo(target);
            for cat in DrawingCategory::ALL {
                assert_eq!(
                    viewer.object_visibility.is_category_visible(cat),
                    target.categories().contains(&cat)
                );
            }
            assert_eq!(viewer.object_solo.unwrap().saved, original);
        }
        viewer.toggle_object_solo(Category(DrawingCategory::InstanceClock));
        assert!(viewer.object_solo.is_none());
        assert_eq!(viewer.object_visibility, original);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn manual_group_child_all_and_none_exit_solo() {
        let (dir, mut viewer) = close_test_loaded_viewer("manual_objects");
        for (target, visible) in [
            (Some(NetsGroup), true),
            (Some(Category(DrawingCategory::Halo)), false),
            (None, true),
            (None, false),
        ] {
            viewer.toggle_object_solo(InstancesGroup);
            viewer.set_object_visibility(target, visible);
            assert!(viewer.object_solo.is_none());
            for cat in target
                .as_ref()
                .map_or(&DrawingCategory::ALL[..], |t| t.categories())
            {
                assert_eq!(viewer.object_visibility.is_category_visible(*cat), visible);
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
