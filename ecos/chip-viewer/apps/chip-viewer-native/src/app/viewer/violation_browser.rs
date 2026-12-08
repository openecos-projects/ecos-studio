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

impl ViolationBrowsers {
    pub(super) fn detail_visible(&self, ui: &egui::Ui, tab: AnalysisTab) -> bool {
        let browser = match tab {
            AnalysisTab::Drc => &self.drc,
            AnalysisTab::Antenna => &self.antenna,
            _ => return false,
        };
        browser.detail_pass == Some(ui.ctx().cumulative_pass_nr())
    }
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
    rules: super::violation_rules::Rules,
    hidden: BTreeSet<String>,
    filter: String,
    hide_reviewed: bool,
    reviewed: BTreeSet<usize>,
    filtered: Vec<usize>,
    dirty: bool,
    source_len: Option<usize>,
    detail_pass: Option<u64>,
    detail_height: f32,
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
    Solo(LayerId),
}

impl Browser {
    fn sync_rules(&mut self, states: &[DrcTypeState]) {
        let hidden = states
            .iter()
            .filter(|s| !s.visible)
            .map(|s| s.name.clone())
            .collect();
        if self.hidden != hidden {
            self.dirty = true;
            self.hidden = hidden;
        }
    }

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
            if self.hidden.contains(v.rule)
                || self.rules.focus.as_deref().is_some_and(|r| r != v.rule)
                || self
                    .rules
                    .layer
                    .as_deref()
                    .is_some_and(|l| !l.eq_ignore_ascii_case(v.layer))
            {
                return false;
            }
            if self.hide_reviewed && self.reviewed.contains(&v.id) {
                return false;
            }
            filter.is_empty()
                || filter
                    .strip_prefix('#')
                    .and_then(|id| id.parse::<usize>().ok())
                    == Some(v.id)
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

    fn mark_next<'a>(
        &mut self,
        id: usize,
        row: &impl Fn(usize) -> ViolationRow<'a>,
    ) -> Option<Action> {
        self.set_reviewed(id, true);
        let start = self
            .filtered
            .iter()
            .position(|&i| row(i).id == id)
            .map_or(0, |i| i + 1);
        let next = self
            .filtered
            .iter()
            .cycle()
            .skip(start)
            .take(self.filtered.len())
            .map(|&i| row(i))
            .find(|v| !self.reviewed.contains(&v.id))?;
        self.reveal_selected = true;
        Some(Action::Focus {
            id: next.id,
            bbox: next.bbox,
        })
    }

    fn show<'a>(
        &mut self,
        ui: &mut egui::Ui,
        states: &mut [DrcTypeState],
        layers: &[LayerUiState],
        solo_layer: Option<LayerId>,
        unit: CoordinateUnit,
        dbu: Option<u32>,
        selected: Option<usize>,
        len: usize,
        row: impl Fn(usize) -> ViolationRow<'a>,
    ) -> Option<Action> {
        self.dirty |= self.rules.show(ui, states, self.reviewed.len());
        self.sync_rules(states);
        self.dirty |= filter_input(ui, &mut self.filter, "Filter rule, layer, net, #id");
        let micron = effective_coordinate_unit(unit, dbu) == CoordinateUnit::Micron;
        let suffix = if micron { "µm" } else { "DBU" };
        let coord = |v: f64| {
            if micron {
                format_compact_number(v / f64::from(dbu.unwrap_or(1)), "")
            } else {
                format!("{v}")
            }
        };
        let mut step = None;
        ui.horizontal_wrapped(|ui| {
            self.dirty |= ui.checkbox(&mut self.hide_reviewed, "Unreviewed").changed();
            self.refresh(len, &row);
            step = Step::buttons(ui, !self.filtered.is_empty());
            ui.small(format!("{}/{}", self.filtered.len(), len));
        });
        let mut action = step.and_then(|step| self.step(step, selected, &row));
        let mut review = None;
        let compact = ui.available_width() < 400.0;
        let row_height = if compact {
            34.0
        } else {
            ui.spacing().interact_size.y
        };
        let bottom = ui.clip_rect().bottom().min(ui.max_rect().bottom()) - 3.0;
        let detail_height = if self.detail_height > 0.0 {
            self.detail_height
        } else {
            150.0
        };
        let list_height = (bottom
            - ui.next_widget_position().y
            - if selected.is_some() {
                detail_height + ui.spacing().item_spacing.y
            } else {
                0.0
            })
        .max(48.0);
        let mut scroll = egui::ScrollArea::vertical()
            .id_salt("violation-rows")
            .max_height(list_height)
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
                        let name = v.nets.first().map(String::as_str).unwrap_or(v.rule);
                        let tag = if name != v.rule && states.len() - self.hidden.len() > 1 {
                            format!(" · {}", v.rule)
                        } else {
                            String::new()
                        };
                        let center = |a: i32, b: i32| coord((f64::from(a) + f64::from(b)) / 2.0);
                        let location = format!(
                            "({}, {}) {suffix}",
                            center(v.bbox.lx, v.bbox.hx),
                            center(v.bbox.ly, v.bbox.hy)
                        );
                        let title = format!("#{} · {} · {name}{tag}", v.id, v.layer);
                        let label = format!("{title} · {location}");
                        let selected = selected == Some(v.id);
                        let response = if compact {
                            let (rect, response) = ui.allocate_exact_size(
                                egui::vec2(ui.available_width(), row_height),
                                egui::Sense::click(),
                            );
                            let visuals = ui.style().interact_selectable(&response, selected);
                            ui.painter().rect(
                                rect,
                                4,
                                visuals.weak_bg_fill,
                                visuals.bg_stroke,
                                egui::StrokeKind::Inside,
                            );
                            let mut content = ui.new_child(
                                egui::UiBuilder::new()
                                    .max_rect(rect.shrink2(egui::vec2(5.0, 1.0)))
                                    .layout(egui::Layout::top_down(egui::Align::Min)),
                            );
                            content.spacing_mut().item_spacing.y = 0.0;
                            content.add(
                                egui::Label::new(egui::RichText::new(&title).size(12.0))
                                    .truncate()
                                    .sense(egui::Sense::hover()),
                            );
                            content.small(location);
                            response
                        } else {
                            ui.add_sized(
                                [ui.available_width(), row_height],
                                egui::Button::new(&label).truncate().selected(selected),
                            )
                        };
                        if response
                            .on_hover_text(format!("{label}\n{} · {}", v.rule, v.nets.join(", ")))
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
        if let Some(v) = selected.and_then(|id| {
            if id < len && row(id).id == id {
                Some(row(id))
            } else {
                (0..len).map(&row).find(|v| v.id == id)
            }
        }) {
            let spare = (bottom - ui.next_widget_position().y - detail_height).max(0.0);
            ui.add_space(spare);
            let card = ui
                .group(|ui| {
                    ui.set_width(ui.available_width());
                    let b = v.bbox;
                    ui.horizontal(|ui| {
                        ui.strong(format!("#{}", v.id));
                        ui.add(egui::Label::new(v.rule).truncate())
                            .on_hover_text(v.rule);
                    });
                    let mut reviewed = self.reviewed.contains(&v.id);
                    if ui.checkbox(&mut reviewed, "Reviewed").changed() {
                        self.set_reviewed(v.id, reviewed);
                    }
                    ui.small(format!(
                        "{} · ({}, {}) – ({}, {}) {suffix}",
                        v.layer,
                        coord(b.lx.into()),
                        coord(b.ly.into()),
                        coord(b.hx.into()),
                        coord(b.hy.into())
                    ));
                    ui.small(format!(
                        "{} × {} {suffix}",
                        coord(f64::from(b.hx) - f64::from(b.lx)),
                        coord(f64::from(b.hy) - f64::from(b.ly))
                    ));
                    if !v.nets.is_empty() {
                        let nets = v.nets.join(", ");
                        ui.add(egui::Label::new(&nets).truncate())
                            .on_hover_text(&nets);
                    }
                    ui.horizontal_wrapped(|ui| {
                        if ui.small_button("Zoom").clicked() {
                            action = Some(Action::Focus { id: v.id, bbox: b });
                        }
                        let layer = physical_layer(layers, v.layer);
                        if ui
                            .add_enabled(
                                layer.is_some(),
                                egui::Button::new(format!("Solo {}", v.layer))
                                    .small()
                                    .selected(layer.is_some() && layer == solo_layer),
                            )
                            .on_disabled_hover_text("Layer absent from physical layer catalog")
                            .clicked()
                        {
                            action = layer.map(Action::Solo);
                        }
                        if ui.small_button("Mark & Next").clicked() {
                            action = self.mark_next(v.id, &row);
                        }
                        if v.nets.len() == 1 {
                            if ui
                                .small_button("Highlight Net")
                                .on_hover_text(&v.nets[0])
                                .clicked()
                            {
                                action = Some(Action::Highlight(v.nets[0].clone()));
                            }
                        } else if v.nets.len() > 1 {
                            ui.menu_button("Highlight Net", |ui| {
                                for net in v.nets {
                                    if ui.button(net).clicked() {
                                        action = Some(Action::Highlight(net.clone()));
                                        ui.close_menu();
                                    }
                                }
                            });
                        }
                    });
                })
                .response;
            self.detail_height = card.rect.height();
            if ui.is_rect_visible(card.rect) {
                self.detail_pass = Some(ui.ctx().cumulative_pass_nr());
            }
        }
        action
    }
}

fn physical_layer(layers: &[LayerUiState], name: &str) -> Option<LayerId> {
    layers
        .iter()
        .find(|l| l.name.eq_ignore_ascii_case(name))
        .map(|l| l.layer_id)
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
                AnalysisTab::Drc => self.drc_overlay.as_mut().and_then(|overlay| {
                    if let Some(error) = &overlay.load_error {
                        ui.colored_label(ecos_warning(), error);
                    }
                    if overlay.total_count() == 0 {
                        if overlay.load_error.is_none() {
                            let card = clean_card(ui, "Clean · 0 DRC violations");
                            if let Some(path) = overlay
                                .data_path
                                .as_ref()
                                .or(overlay.statis_path.as_ref())
                                .and_then(|p| p.file_name())
                            {
                                card.on_hover_text(path.to_string_lossy());
                            }
                        }
                        return None;
                    }
                    let rows = &overlay.violations;
                    self.violations.drc.show(
                        ui,
                        &mut overlay.type_states,
                        &self.layers,
                        self.layer_panel.solo.as_ref().map(|s| s.layer),
                        self.coordinate_unit,
                        self.db.snapshot().manifest().dbu_per_micron,
                        self.selected_drc,
                        rows.len(),
                        |i| (&rows[i]).into(),
                    )
                }),
                AnalysisTab::Antenna => self.antenna_overlay.as_mut().and_then(|overlay| {
                    if let Some(error) = &overlay.load_error {
                        ui.colored_label(ecos_warning(), error);
                    }
                    if overlay.total_count() == 0 {
                        if overlay.load_error.is_none() {
                            let card = clean_card(ui, "Clean · 0 Antenna violations");
                            if let Some(path) = overlay
                                .data_path
                                .as_ref()
                                .or(overlay.statis_path.as_ref())
                                .and_then(|p| p.file_name())
                            {
                                card.on_hover_text(path.to_string_lossy());
                            }
                        }
                        return None;
                    }
                    let rows = &overlay.violations;
                    self.violations.antenna.show(
                        ui,
                        &mut overlay.type_states,
                        &self.layers,
                        self.layer_panel.solo.as_ref().map(|s| s.layer),
                        self.coordinate_unit,
                        self.db.snapshot().manifest().dbu_per_micron,
                        self.selected_antenna,
                        rows.len(),
                        |i| (&rows[i]).into(),
                    )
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
                self.violations.drc.sync_rules(&overlay.type_states);
                let row = |i: usize| (&overlay.violations[i]).into();
                self.violations.drc.refresh(overlay.violations.len(), row);
                self.violations.drc.step(step, self.selected_drc, &row)
            }),
            AnalysisTab::Antenna => self.antenna_overlay.as_ref().and_then(|overlay| {
                self.violations.antenna.sync_rules(&overlay.type_states);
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
            Some(Action::Solo(layer)) => self.toggle_layer_solo(layer),
            Some(Action::Highlight(net)) => self.highlight_net(&net),
            None => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rule_visibility_solo_restore_layer_and_review_share_the_same_rows() {
        let mut states = ["Short", "Space", "Width"].map(|name| DrcTypeState {
            name: name.into(),
            total_count: 2,
            layer_counts: Default::default(),
            visible: true,
        });
        let rows = [
            ("Short", "met2"),
            ("Space", "met3"),
            ("Width", "met2"),
            ("Short", "met3"),
        ];
        let row = |i: usize| ViolationRow {
            id: i + 10,
            rule: rows[i].0,
            layer: rows[i].1,
            nets: &[],
            bbox: Rect32::default(),
        };
        let mut browser = Browser::default();
        let sync = |browser: &mut Browser, states: &[DrcTypeState]| {
            browser.sync_rules(states);
            browser.refresh(rows.len(), row);
        };
        states[2].visible = false;
        sync(&mut browser, &states);
        assert_eq!(browser.filtered, [0, 1, 3]);
        browser.rules.toggle(&mut states, "Space");
        sync(&mut browser, &states);
        assert_eq!(browser.filtered, [1]);
        browser.rules.toggle(&mut states, "Space");
        sync(&mut browser, &states);
        assert_eq!(browser.filtered, [0, 1, 3]);
        browser.rules.layer = Some("MET3".into());
        browser.dirty = true;
        sync(&mut browser, &states);
        assert_eq!(browser.filtered, [1, 3]);
        assert!(matches!(
            browser.mark_next(11, &row),
            Some(Action::Focus { id: 13, .. })
        ));
        assert!(browser.reviewed.contains(&11));
        browser.filter = "#13".into();
        sync(&mut browser, &states);
        assert_eq!(browser.filtered, [3]);
    }

    #[test]
    fn detail_layer_action_toggles_matching_physical_layer() {
        use crate::app::tests::{close_test_loaded_viewer, layer_state};
        let (dir, mut viewer) = close_test_loaded_viewer("detail_solo");
        viewer.layers = vec![layer_state(1, true), layer_state(2, false)];
        viewer.layers[1].name = "MET2".into();
        let id = physical_layer(&viewer.layers, "met2").unwrap();
        for expected in [Some(2), None] {
            viewer.apply_violation_action(AnalysisTab::Antenna, Some(Action::Solo(id)));
            assert_eq!(viewer.layer_panel.solo.as_ref().map(|s| s.layer), expected);
            assert_eq!(viewer.layers[1].visible, expected.is_some());
        }
        fs::remove_dir_all(dir).unwrap();
    }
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
