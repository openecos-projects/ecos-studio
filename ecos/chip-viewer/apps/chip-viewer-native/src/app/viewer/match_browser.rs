use super::*;
use search_worker::{SearchMatchItem, SearchPatternMode};

#[derive(Clone, Copy)]
pub(in crate::app) enum Step {
    Previous,
    Next,
}

impl Step {
    pub(in crate::app) fn index(self, current: Option<usize>, len: usize) -> Option<usize> {
        if len == 0 {
            return None;
        }
        Some(match (self, current.filter(|&index| index < len)) {
            (Self::Next, None) => 0,
            (Self::Previous, None) => len - 1,
            (Self::Next, Some(index)) => (index + 1) % len,
            (Self::Previous, Some(index)) => index.checked_sub(1).unwrap_or(len - 1),
        })
    }

    pub(super) fn shortcut(ui: &egui::Ui, key: egui::Key) -> Option<Self> {
        if super::navigation::text_input_focused(ui.ctx()) {
            return None;
        }
        ui.input_mut(|input| {
            if input.modifiers == egui::Modifiers::SHIFT
                && input.consume_key(egui::Modifiers::SHIFT, key)
            {
                Some(Self::Previous)
            } else if input.modifiers == egui::Modifiers::NONE
                && input.consume_key(egui::Modifiers::NONE, key)
            {
                Some(Self::Next)
            } else {
                None
            }
        })
    }

    pub(in crate::app) fn buttons(ui: &mut egui::Ui, enabled: bool) -> Option<Self> {
        let previous = ui
            .add_enabled(enabled, egui::Button::new("Prev").small())
            .clicked();
        let next = ui
            .add_enabled(enabled, egui::Button::new("Next").small())
            .clicked();
        if previous {
            Some(Self::Previous)
        } else {
            next.then_some(Self::Next)
        }
    }
}

#[derive(Default)]
pub(in crate::app) struct MatchBrowser {
    pub(super) pattern: SearchPatternMode,
    pub(super) items: Vec<SearchMatchItem>,
    cursor: Option<usize>,
    reveal_cursor: bool,
}

impl MatchBrowser {
    pub(super) fn clear(&mut self) {
        self.items.clear();
        self.cursor = None;
        self.reveal_cursor = false;
    }
}

impl LoadedViewer {
    pub(super) fn step_query_match(&mut self, step: Step) {
        if let Some(index) = step.index(self.match_browser.cursor, self.match_browser.items.len()) {
            self.focus_query_match(index);
            self.match_browser.reveal_cursor = true;
        }
    }

    fn focus_query_match(&mut self, index: usize) {
        let Some(item) = self.match_browser.items.get(index) else {
            return;
        };
        self.match_browser.cursor = Some(index);
        let (shape_id, bbox) = (item.shape_id, item.bbox);
        self.selected_antenna = None;
        self.selected_drc = None;
        self.switch_to_2d_mode();
        self.pending_focus = Some(PendingFocus {
            bbox: contextual_map_focus_bbox(bbox),
            select_shape_id: Some(shape_id),
            transition: FocusTransition::Animated,
        });
    }

    pub(super) fn query_matches_ui(&mut self, ui: &mut egui::Ui) {
        let mut pattern = self.match_browser.pattern;
        let mut step = None;
        ui.horizontal_wrapped(|ui| {
            egui::ComboBox::from_id_salt("query-pattern").selected_text(pattern.label()).show_ui(ui, |ui| {
                for mode in SearchPatternMode::ALL {
                    ui.selectable_value(&mut pattern, mode, mode.label());
                }
            }).response.on_hover_text("Literal and Glob match anywhere, ignoring case. Glob uses * and ?. Regex supports anchors.");
            step = Step::buttons(ui, !self.match_browser.items.is_empty());
        });
        if pattern != self.match_browser.pattern {
            self.match_browser.pattern = pattern;
            self.schedule_search();
        }
        if let Some(step) = step {
            self.step_query_match(step);
        }
        let browser = &mut self.match_browser;
        if browser.items.is_empty() {
            return;
        }
        let row_height = ui.spacing().interact_size.y;
        let mut scroll = egui::ScrollArea::vertical()
            .id_salt("query-matches")
            .max_height(ui.available_height());
        if let Some(index) = browser
            .cursor
            .filter(|_| std::mem::take(&mut browser.reveal_cursor))
        {
            scroll = scroll
                .vertical_scroll_offset(index as f32 * (row_height + ui.spacing().item_spacing.y));
        }
        let mut clicked = None;
        scroll.show_rows(ui, row_height, browser.items.len(), |ui, rows| {
            for index in rows {
                let item = &browser.items[index];
                let label = format!("{} · {} #{}", item.label, item.kind, item.shape_id);
                if ui
                    .add_sized(
                        [ui.available_width(), row_height],
                        egui::Button::new(&label)
                            .truncate()
                            .selected(browser.cursor == Some(index)),
                    )
                    .on_hover_text(label)
                    .clicked()
                {
                    clicked = Some(index);
                }
            }
        });
        if let Some(index) = clicked {
            self.focus_query_match(index);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stepping_wraps_and_starts_at_the_appropriate_end() {
        assert_eq!(Step::Next.index(None, 0), None);
        assert_eq!(Step::Next.index(None, 3), Some(0));
        assert_eq!(Step::Previous.index(None, 3), Some(2));
        assert_eq!(Step::Next.index(Some(2), 3), Some(0));
        assert_eq!(Step::Previous.index(Some(0), 3), Some(2));
    }
}
