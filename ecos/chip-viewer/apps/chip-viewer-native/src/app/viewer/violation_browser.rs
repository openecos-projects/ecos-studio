use super::match_browser::Step;
use super::*;
use crate::timing::TimingAnalysis;
use std::sync::mpsc;

#[derive(Default)]
pub(in crate::app) struct ViolationBrowsers {
    drc: Browser,
    antenna: Browser,
    timing: TimingViolations,
}

#[derive(Default)]
struct TimingViolations {
    paths: Vec<String>,
    cursor: Option<usize>,
    loading: Option<mpsc::Receiver<Vec<String>>>,
    pending: Option<Step>,
    loaded: bool,
}

impl TimingViolations {
    fn next_path(&mut self, step: Step) -> Option<&str> {
        let index = step.index(self.cursor, self.paths.len())?;
        self.cursor = Some(index);
        Some(&self.paths[index])
    }
}

fn timing_violation_ids(analysis: &TimingAnalysis) -> Vec<String> {
    analysis
        .paths
        .iter()
        .filter(|path| path.is_violation())
        .map(|path| path.display_id())
        .collect()
}

#[derive(Default)]
struct Browser {
    filter: String,
    hide_reviewed: bool,
    reviewed: BTreeSet<usize>,
    filtered: Vec<usize>,
    dirty: bool,
    source_len: Option<usize>,
    reveal_selected: bool,
}

struct ViolationRow<'a> {
    id: usize,
    rule: &'a str,
    layer: &'a str,
    nets: &'a [String],
    bbox: Rect32,
}

impl<'a> From<&'a DrcViolation> for ViolationRow<'a> {
    fn from(v: &'a DrcViolation) -> Self {
        Self {
            id: v.id,
            rule: &v.drc_type,
            layer: &v.layer,
            nets: &v.nets,
            bbox: v.bbox,
        }
    }
}

impl<'a> From<&'a AntennaViolation> for ViolationRow<'a> {
    fn from(v: &'a AntennaViolation) -> Self {
        Self {
            id: v.id,
            rule: &v.antenna_type,
            layer: &v.layer,
            nets: &v.nets,
            bbox: v.bbox,
        }
    }
}

enum Action {
    Focus { id: usize, bbox: Rect32 },
    Highlight(String),
}

impl Browser {
    fn refresh<'a>(&mut self, len: usize, row: impl Fn(usize) -> ViolationRow<'a>) {
        if !self.dirty && self.source_len == Some(len) {
            return;
        }
        self.dirty = false;
        self.source_len = Some(len);
        let filter = self.filter.trim().to_lowercase();
        self.filtered.clear();
        self.filtered.extend((0..len).filter(|&i| {
            let v = row(i);
            if self.hide_reviewed && self.reviewed.contains(&v.id) {
                return false;
            }
            filter.is_empty()
                || [v.rule, v.layer]
                    .into_iter()
                    .chain(v.nets.iter().map(String::as_str))
                    .any(|field| field.to_lowercase().contains(&filter))
        }));
    }

    fn set_reviewed(&mut self, id: usize, reviewed: bool) {
        if reviewed {
            self.reviewed.insert(id);
        } else {
            self.reviewed.remove(&id);
        }
        self.dirty = true;
    }

    fn step<'a>(
        &mut self,
        step: Step,
        selected: Option<usize>,
        row: &impl Fn(usize) -> ViolationRow<'a>,
    ) -> Option<Action> {
        let current =
            selected.and_then(|id| self.filtered.iter().position(|&index| row(index).id == id));
        let index = step.index(current, self.filtered.len())?;
        let v = row(self.filtered[index]);
        self.reveal_selected = true;
        Some(Action::Focus {
            id: v.id,
            bbox: v.bbox,
        })
    }

    fn show<'a>(
        &mut self,
        ui: &mut egui::Ui,
        selected: Option<usize>,
        len: usize,
        row: impl Fn(usize) -> ViolationRow<'a>,
    ) -> Option<Action> {
        if len == 0 {
            return None;
        }
        ui.add_space(4.0);
        self.dirty |= ui
            .add(
                egui::TextEdit::singleline(&mut self.filter).hint_text("Filter rule, layer or net"),
            )
            .changed();
        let mut step = None;
        ui.horizontal_wrapped(|ui| {
            self.dirty |= ui
                .checkbox(&mut self.hide_reviewed, "Hide reviewed")
                .changed();
            self.refresh(len, &row);
            step = Step::buttons(ui, !self.filtered.is_empty());
            ui.small(format!("{}/{}", self.filtered.len(), len));
        });
        let mut action = step.and_then(|step| self.step(step, selected, &row));
        let mut review = None;
        let row_height = ui.spacing().interact_size.y;
        let mut scroll = egui::ScrollArea::vertical()
            .id_salt("violation-rows")
            .max_height((ui.available_height() * 0.48).clamp(88.0, 300.0))
            .min_scrolled_height(0.0);
        if std::mem::take(&mut self.reveal_selected) {
            let id = match action {
                Some(Action::Focus { id, .. }) => Some(id),
                _ => selected,
            };
            if let Some(index) =
                id.and_then(|id| self.filtered.iter().position(|&index| row(index).id == id))
            {
                scroll = scroll.vertical_scroll_offset(
                    index as f32 * (row_height + ui.spacing().item_spacing.y),
                );
            }
        }
        scroll.show_rows(ui, row_height, self.filtered.len(), |ui, range| {
            for index in range {
                let v = row(self.filtered[index]);
                ui.push_id(v.id, |ui| {
                    ui.horizontal(|ui| {
                        let mut checked = self.reviewed.contains(&v.id);
                        if ui
                            .checkbox(&mut checked, "")
                            .on_hover_text("Reviewed")
                            .changed()
                        {
                            review = Some((v.id, checked));
                        }
                        let label = match v.nets.first() {
                            Some(net) => format!("{} · {} · {net}", v.rule, v.layer),
                            None => format!("{} · {}", v.rule, v.layer),
                        };
                        if ui
                            .add_sized(
                                [ui.available_width(), row_height],
                                egui::Button::new(&label)
                                    .truncate()
                                    .selected(selected == Some(v.id)),
                            )
                            .on_hover_text(format!("#{} {label}", v.id))
                            .clicked()
                        {
                            action = Some(Action::Focus {
                                id: v.id,
                                bbox: v.bbox,
                            });
                        }
                    })
                });
            }
        });
        if let Some((id, checked)) = review {
            self.set_reviewed(id, checked);
        }
        if let Some(v) = selected
            .and_then(|id| self.filtered.iter().copied().map(&row).find(|v| v.id == id))
            .filter(|v| !v.nets.is_empty())
        {
            if v.nets.len() == 1 {
                if ui
                    .small_button("Highlight Net")
                    .on_hover_text(&v.nets[0])
                    .clicked()
                {
                    action = Some(Action::Highlight(v.nets[0].clone()));
                }
            } else {
                ui.menu_button("Highlight Net", |ui| {
                    for net in v.nets {
                        if ui.button(net).clicked() {
                            action = Some(Action::Highlight(net.clone()));
                            ui.close_menu();
                        }
                    }
                });
            }
        }
        action
    }
}

impl LoadedViewer {
    pub(super) fn handle_violation_shortcut(&mut self, ui: &egui::Ui) {
        let Some(step) = Step::shortcut(ui, egui::Key::V) else {
            return;
        };
        if self.analysis_tab == AnalysisTab::Timing {
            self.queue_timing_violation_step(ui.ctx(), step);
        } else {
            self.step_violation(step);
        }
    }

    fn queue_timing_violation_step(&mut self, ctx: &egui::Context, step: Step) {
        if !self
            .timing
            .as_ref()
            .is_some_and(timing::TimingPanelState::has_paths)
        {
            return;
        }
        let browser = &mut self.violations.timing;
        browser.pending = Some(step);
        if !browser.loaded && browser.loading.is_none() {
            // The timing panel owns the report and exposes selection by display ID.
            // Index only the IDs needed for stepping, using the panel's report source.
            let manifest = self.db.snapshot().manifest().path.clone();
            let (directory, source) = self.explicit_timing_feature.clone().unwrap_or_else(|| {
                let directory = manifest
                    .parent()
                    .filter(|path| !path.as_os_str().is_empty())
                    .unwrap_or_else(|| Path::new("."));
                (directory.to_path_buf(), timing::TimingSource::Discover)
            });
            let (sender, receiver) = mpsc::channel();
            let ctx = ctx.clone();
            std::thread::spawn(move || {
                let files = match source {
                    timing::TimingSource::Directory => Vec::new(),
                    timing::TimingSource::Discover => crate::geometry_maps::assets(&manifest)
                        .unwrap_or_default()
                        .into_iter()
                        .filter_map(|(path, asset)| {
                            (asset.metadata["kind"] == "timing").then_some(path)
                        })
                        .collect(),
                };
                let analysis = if files.is_empty() {
                    TimingAnalysis::load(&directory)
                } else {
                    TimingAnalysis::load_files(&directory, files)
                };
                let _ = sender.send(timing_violation_ids(&analysis));
                ctx.request_repaint();
            });
            browser.loading = Some(receiver);
        }
        self.poll_timing_violation_step(ctx);
    }

    pub(super) fn poll_timing_violation_step(&mut self, ctx: &egui::Context) {
        let browser = &mut self.violations.timing;
        if self.timing_loading.is_some() {
            *browser = TimingViolations::default();
            return;
        }
        if self.analysis_tab != AnalysisTab::Timing {
            browser.pending = None;
        }
        if let Some(receiver) = &browser.loading {
            match receiver.try_recv() {
                Ok(paths) => {
                    browser.paths = paths;
                    browser.loaded = true;
                    browser.loading = None;
                }
                Err(mpsc::TryRecvError::Empty) => return,
                Err(mpsc::TryRecvError::Disconnected) => {
                    *browser = TimingViolations::default();
                    return;
                }
            }
        }
        let Some(step) = browser.pending.take() else {
            return;
        };
        let Some(path) = browser.next_path(step) else {
            return;
        };
        if let Some(Some(bbox)) = self
            .timing
            .as_mut()
            .and_then(|timing| timing.focus_from_studio(None, Some(path), &self.db))
        {
            self.focus_selected_violation(bbox);
            ctx.request_repaint();
        }
    }

    pub(super) fn violation_browser_ui(&mut self, ui: &mut egui::Ui, tab: AnalysisTab) {
        let action = ui
            .push_id(tab as u8, |ui| match tab {
                AnalysisTab::Drc => self.drc_overlay.as_ref().and_then(|overlay| {
                    let rows = &overlay.violations;
                    self.violations
                        .drc
                        .show(ui, self.selected_drc, rows.len(), |i| (&rows[i]).into())
                }),
                AnalysisTab::Antenna => self.antenna_overlay.as_ref().and_then(|overlay| {
                    let rows = &overlay.violations;
                    self.violations
                        .antenna
                        .show(ui, self.selected_antenna, rows.len(), |i| (&rows[i]).into())
                }),
                _ => None,
            })
            .inner;
        self.apply_violation_action(tab, action);
    }

    pub(super) fn step_violation(&mut self, step: Step) {
        let tab = self.analysis_tab;
        let action = match tab {
            AnalysisTab::Drc => self.drc_overlay.as_ref().and_then(|overlay| {
                let row = |i: usize| (&overlay.violations[i]).into();
                self.violations.drc.refresh(overlay.violations.len(), row);
                self.violations.drc.step(step, self.selected_drc, &row)
            }),
            AnalysisTab::Antenna => self.antenna_overlay.as_ref().and_then(|overlay| {
                let row = |i: usize| (&overlay.violations[i]).into();
                self.violations
                    .antenna
                    .refresh(overlay.violations.len(), row);
                self.violations
                    .antenna
                    .step(step, self.selected_antenna, &row)
            }),
            _ => None,
        };
        self.apply_violation_action(tab, action);
    }

    fn apply_violation_action(&mut self, tab: AnalysisTab, action: Option<Action>) {
        match action {
            Some(Action::Focus { id, bbox }) => {
                self.selected_drc = (tab == AnalysisTab::Drc).then_some(id);
                self.selected_antenna = (tab == AnalysisTab::Antenna).then_some(id);
                self.selected = None;
                self.focus_selected_violation(bbox);
            }
            Some(Action::Highlight(net)) => self.highlight_net(&net),
            None => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timing_steps_wrap_across_violating_setup_and_hold_paths() {
        let (directory, viewer) = crate::app::tests::close_test_loaded_viewer("timing-violations");
        let report = directory.join("timing_paths.json");
        let path = |id, analysis_type, slack_ns| {
            serde_json::json!({
                "path_id": id,
                "analysis_type": analysis_type,
                "path_group": "clk",
                "start_point": "in",
                "end_point": "out",
                "launch_clock": "clk",
                "capture_clock": "clk",
                "check_type": analysis_type,
                "slack_ns": slack_ns,
                "stages": []
            })
        };
        fs::write(
            &report,
            serde_json::json!({
                "schema_version": 1,
                "corner": "typical",
                "paths": [
                    path("hold", "hold", -1),
                    path("met", "setup", 0),
                    path("setup", "setup", -2)
                ]
            })
            .to_string(),
        )
        .unwrap();
        let analysis = TimingAnalysis::load_files(&directory, vec![report]);
        let mut browser = TimingViolations {
            paths: timing_violation_ids(&analysis),
            ..Default::default()
        };
        assert_eq!(browser.paths, ["typical:setup", "typical:hold"]);
        assert_eq!(browser.next_path(Step::Previous), Some("typical:hold"));
        assert_eq!(browser.next_path(Step::Next), Some("typical:setup"));
        assert_eq!(browser.next_path(Step::Previous), Some("typical:hold"));
        drop(viewer);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn drc_filters_by_layer_and_antenna_filters_by_rule_or_net() {
        let drc = DrcViolation {
            id: 4,
            drc_type: "Spacing".into(),
            layer: "MET1".into(),
            bbox: Rect32::default(),
            required_size: None,
            nets: vec![],
            insts: vec![],
        };
        let mut browser = Browser {
            filter: "met1".into(),
            ..Default::default()
        };
        browser.refresh(1, |_| (&drc).into());
        assert!(matches!(
            browser.step(Step::Next, None, &|_| (&drc).into()),
            Some(Action::Focus { id: 4, .. })
        ));
        let rows = ["signal_a", "clock_b", "signal_c"].map(|net| AntennaViolation {
            id: if net == "signal_a" {
                0
            } else if net == "clock_b" {
                1
            } else {
                2
            },
            antenna_type: "PAR".into(),
            layer: "MET2".into(),
            bbox: Rect32::default(),
            required_size: None,
            nets: vec![net.into()],
            insts: vec![],
        });
        let row = |i: usize| (&rows[i]).into();
        browser.filter = "SIGNAL".into();
        browser.refresh(rows.len(), row);
        assert_eq!(browser.filtered, [0, 2]);
        assert!(matches!(
            browser.step(Step::Previous, Some(0), &row),
            Some(Action::Focus { id: 2, .. })
        ));
        browser.set_reviewed(2, true);
        browser.hide_reviewed = true;
        browser.refresh(rows.len(), row);
        assert_eq!(browser.filtered, [0]);
        browser.set_reviewed(2, false);
        browser.filter = "par".into();
        browser.refresh(rows.len(), row);
        assert_eq!(browser.filtered, [0, 1, 2]);
    }
}
