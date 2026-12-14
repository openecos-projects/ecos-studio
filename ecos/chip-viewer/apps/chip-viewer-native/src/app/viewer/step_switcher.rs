use super::*;
use std::io::Read;

const MANIFEST: &str = "output/geometry/geometry.manifest";
const STAGES: &[(&[&str], &str)] = &[
    (&["pre_floorplan"], "Pre Floorplan"),
    (&["macro_placement"], "Macro Placement"),
    (&["post_floorplan"], "Post Floorplan"),
    (&["preplace"], "Preplace"),
    (&["place", "placement"], "Placement"),
    (&["diff_opt"], "Diff Optimization"),
    (&["diff_sizing"], "Diff Sizing"),
    (&["cts"], "CTS"),
    (&["legalization"], "Legalization"),
    (&["timing_optimization"], "Timing Optimization"),
    (&["route", "routing"], "Routing"),
    (&["filler"], "Filler"),
    (&["lvs"], "LVS"),
    (&["drc"], "DRC"),
    (
        &["antenna", "antenna_check", "antennacheck"],
        "Antenna Check",
    ),
    (&["lec", "postroutelec", "post_route_lec"], "LEC"),
    (&["rcx"], "RCX"),
    (&["sta"], "STA"),
    (
        &["power", "poweranalysis", "power_analysis"],
        "Power Analysis",
    ),
    (&["emir"], "EMIR"),
    (&["harden"], "Harden"),
];

fn step_name(name: &str) -> (Option<u64>, usize, String) {
    let prefix = name
        .split_once('_')
        .filter(|(p, _)| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    let raw = prefix.map_or(name, |(_, rest)| rest).to_ascii_lowercase();
    let stage = STAGES.iter().position(|(aliases, _)| {
        aliases.iter().any(|&alias| {
            raw == alias || raw.strip_prefix(alias).is_some_and(|s| s.starts_with('_'))
        })
    });
    let label = stage.map_or_else(
        || {
            raw.trim_end_matches("_ecc")
                .split(['_', '-'])
                .filter(|w| !w.is_empty())
                .map(|w| {
                    let mut chars = w.chars();
                    format!("{}{}", chars.next().unwrap().to_uppercase(), chars.as_str())
                })
                .collect::<Vec<_>>()
                .join(" ")
        },
        |i| STAGES[i].1.to_owned(),
    );
    (
        prefix.and_then(|(p, _)| p.parse().ok()),
        stage.unwrap_or(usize::MAX),
        prefix.map_or_else(|| label.clone(), |(p, _)| format!("{p} · {label}")),
    )
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Status {
    Pass,
    Warning,
    Blocked,
}

fn checklist(text: &str) -> Option<Status> {
    let json: serde_json::Value = serde_json::from_str(text).ok()?;
    let summary = json.get("summary")?.as_object()?;
    let count = |key: &str| {
        summary
            .get(key)
            .and_then(|v| v.as_u64())
            .unwrap_or_default()
    };
    if count("blocked") > 0 {
        Some(Status::Blocked)
    } else if count("attention") > 0 || count("unavailable") > 0 {
        Some(Status::Warning)
    } else if count("passed") > 0 {
        Some(Status::Pass)
    } else {
        None
    }
}

fn badges(text: &str, stage: Option<&str>) -> Vec<&'static str> {
    let mut tags = BTreeSet::new();
    for (key, value) in text.lines().filter_map(|l| l.split_once('=')) {
        if value.trim().is_empty() {
            continue;
        }
        let key = key.trim();
        let tag = match key {
            "clock_tree_meta" => "CTS",
            "drc" | "display.drc" => "DRC",
            "display.lvs" => "LVS",
            "display.antenna" => "ANT",
            "display.timing" => "STA",
            k if k.starts_with("display.") && k.contains("report") => "RPT",
            k if k.starts_with("display.") => match stage {
                Some("STA") => "STA",
                Some("LVS") => "LVS",
                Some("Antenna Check") => "ANT",
                _ => "MAP",
            },
            _ => continue,
        };
        tags.insert(tag);
    }
    if let Some(tag) = match stage {
        Some("CTS") => Some("CTS"),
        Some("LVS") => Some("LVS"),
        Some("DRC") => Some("DRC"),
        Some("Antenna Check") => Some("ANT"),
        Some("STA") => Some("STA"),
        Some("Power Analysis" | "EMIR") => Some("MAP"),
        Some("LEC") => Some("RPT"),
        _ => None,
    } {
        tags.insert(tag);
    }
    tags.into_iter().collect()
}

fn small_text(path: &Path, root: &Path) -> Option<String> {
    bounded_text(path, root, 16384)
}

fn bounded_text(path: &Path, root: &Path, max_bytes: u64) -> Option<String> {
    let path = path.canonicalize().ok()?;
    if !path.starts_with(root) || !path.is_file() {
        return None;
    }
    let mut text = String::new();
    fs::File::open(path)
        .ok()?
        .take(max_bytes)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

#[derive(Clone)]
pub(super) struct WorkspaceStepEntry {
    dir_name: String,
    pub(super) step: String,
    pub(super) label: String,
    manifest_path: PathBuf,
    status: Option<Status>,
    tags: Vec<&'static str>,
}

enum StepAction {
    Switch,
    Diff,
}

impl WorkspaceStepEntry {
    fn menu_row(
        &self,
        ui: &mut egui::Ui,
        current: bool,
        diff: &layout_diff::LayoutDiff,
    ) -> Option<StepAction> {
        ui.horizontal(|ui| {
            let (color, tooltip) = match self.status {
                Some(Status::Pass) => (egui::Color32::from_rgb(54, 166, 94), "Pass"),
                Some(Status::Warning) => (ecos_warning(), "Warning"),
                Some(Status::Blocked) => (ui.visuals().error_fg_color, "Blocked"),
                None => (ecos_text_secondary(), "No checklist status"),
            };
            let (rect, response) =
                ui.allocate_exact_size(egui::vec2(10., 16.), egui::Sense::hover());
            ui.painter().circle_filled(rect.center(), 3.5, color);
            response.on_hover_text(tooltip);
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let mut action = None;
                if !current {
                    let selected = diff.matches_manifest(&self.manifest_path);
                    if ui
                        .add_enabled(
                            !diff.is_loading(),
                            egui::Button::new("Diff").small().selected(selected),
                        )
                        .on_hover_text(if selected {
                            "Clear layout diff"
                        } else {
                            "Compare layouts in 2D"
                        })
                        .clicked()
                    {
                        action = Some(StepAction::Diff);
                    }
                }
                for &tag in self.tags.iter().rev() {
                    egui::Frame::NONE
                        .fill(ui.visuals().faint_bg_color)
                        .stroke(egui::Stroke::new(1., ecos_border()))
                        .corner_radius(3)
                        .inner_margin(egui::Margin::symmetric(3, 1))
                        .show(ui, |ui| ui.small(tag));
                }
                ui.with_layout(egui::Layout::left_to_right(egui::Align::Center), |ui| {
                    if ui
                        .add(egui::Button::new(&self.label).selected(current).truncate())
                        .on_hover_text(&self.dir_name)
                        .clicked()
                    {
                        action = Some(StepAction::Switch);
                    }
                });
                action
            })
            .inner
        })
        .inner
    }
}

#[derive(Default)]
pub(in crate::app) struct StepCatalog {
    steps: Vec<WorkspaceStepEntry>,
    index: Option<usize>,
    filter: String,
    error: Option<String>,
}
impl StepCatalog {
    pub(in crate::app) fn discover(path: &Path) -> Self {
        let mut catalog = Self::default();
        let Ok(active) = path.canonicalize() else {
            return catalog;
        };
        if !active.ends_with(MANIFEST) {
            return catalog;
        }
        let Some(workspace) = active.ancestors().nth(4) else {
            return catalog;
        };
        let Ok(children) = fs::read_dir(workspace) else {
            return catalog;
        };
        let ledger = bounded_text(
            &workspace.join("home/flow.json"),
            workspace,
            4 * 1024 * 1024,
        )
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok());
        let mut entries = vec![];
        for child in children.flatten() {
            let Ok(name) = child.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') || !child.file_type().is_ok_and(|ty| ty.is_dir()) {
                continue;
            }
            let dir = child.path();
            let Ok(path) = dir.join(MANIFEST).canonicalize() else {
                continue;
            };
            if !path.starts_with(&dir) || !path.is_file() {
                continue;
            }
            let (prefix, stage, label) = step_name(&name);
            let status = small_text(&dir.join("checklist.json"), &dir).and_then(|s| checklist(&s));
            let tags = badges(
                &small_text(&path, &dir).unwrap_or_default(),
                STAGES.get(stage).map(|s| s.1),
            );
            let order = (
                prefix.is_none(),
                prefix,
                if prefix.is_some() { 0 } else { stage },
            );
            entries.push((
                order,
                WorkspaceStepEntry {
                    step: ledger
                        .as_ref()
                        .and_then(|v| v["steps"].as_array())
                        .and_then(|steps| {
                            steps
                                .iter()
                                .find(|s| s["directory"].as_str() == Some(&name))
                        })
                        .and_then(|s| s["name"].as_str())
                        .unwrap_or_else(|| {
                            let raw = name
                                .split_once('_')
                                .filter(|(p, _)| p.parse::<u32>().is_ok())
                                .map_or(name.as_str(), |(_, rest)| rest);
                            ["_ecc", "_yosys", "_dreamplace", "_sizer", "_kepler"]
                                .into_iter()
                                .find_map(|suffix| raw.strip_suffix(suffix))
                                .unwrap_or(raw)
                        })
                        .to_owned(),
                    dir_name: name,
                    label,
                    manifest_path: path,
                    status,
                    tags,
                },
            ));
        }
        entries.sort_by(|(a, x), (b, y)| a.cmp(b).then_with(|| x.dir_name.cmp(&y.dir_name)));
        catalog.steps = entries.into_iter().map(|(_, entry)| entry).collect();
        catalog.index = catalog.steps.iter().position(|s| s.manifest_path == active);
        catalog
    }
    pub(super) fn current(&self) -> Option<&WorkspaceStepEntry> {
        self.steps.get(self.index?)
    }
}

impl LoadedViewer {
    pub(in crate::app) fn replace_step(
        &mut self,
        prepared: PreparedViewer,
        name: &str,
        sidecars: analysis_loader::SnapshotSidecars,
    ) {
        let preserve = self.keep_camera_on_step_switch
            && matching_bounds(self.stats.bbox, prepared.stats.bbox)
            && self.db.snapshot().manifest().dbu_per_micron
                == prepared.db.snapshot().manifest().dbu_per_micron;
        let fitted = self.view3d_fitted;
        self.analysis_paths = analysis_loader::AnalysisPaths {
            step: Some(name.to_owned()),
            ..Default::default()
        };
        self.explicit_timing_feature = None;
        self.apply_snapshot_sidecars(sidecars);
        self.show_all_lvs = false;
        self.analysis_tab_user_selected = false;
        self.analysis_tab = AnalysisTab::Map;
        self.switching_analysis = true;
        self.selected = None;
        self.highlighted.clear();
        self.replace_db(prepared);
        if preserve {
            self.view3d_fitted = fitted;
        } else {
            self.queue_fit_view();
        }
        if step_view::is_cts(name) && self.clock_tree.is_some() {
            self.activate_analysis_dock(LeftDockTab::Clock);
        }
        self.update_step_dock();
    }

    pub(super) fn request_studio_step(
        &mut self,
        step: &str,
        manifest: &Path,
        sidecars: analysis_loader::SnapshotSidecars,
        edit_domain: Option<crate::EditDomain>,
    ) -> Result<(), String> {
        self.navigation_guard()?;
        let entry = self
            .step_catalog
            .steps
            .iter()
            .find(|e| (e.dir_name == step || e.step == step) && e.manifest_path == manifest)
            .ok_or("Step is outside the workspace catalog")?;
        self.reload_snapshot_from(
            manifest,
            ReloadCompletion::SwitchStep(
                entry.dir_name.clone(),
                Box::new(sidecars),
                self.domain_for_step(entry, edit_domain),
            ),
        )
    }

    fn domain_for_step(
        &self,
        entry: &WorkspaceStepEntry,
        supplied: Option<crate::EditDomain>,
    ) -> crate::EditDomain {
        supplied.unwrap_or_else(|| {
            if self.edit_domain == crate::EditDomain::None && !self.edit_bridge_available() {
                crate::EditDomain::None
            } else {
                crate::EditDomain::for_step(&entry.step)
            }
        })
    }

    fn switch_to_step(&mut self, entry: &WorkspaceStepEntry) {
        if self.navigation_guard().is_err()
            || self
                .step_catalog
                .current()
                .is_some_and(|s| s.manifest_path == entry.manifest_path)
        {
            return;
        }
        if let Err(err) = self.reload_snapshot_from(
            &entry.manifest_path,
            ReloadCompletion::SwitchStep(
                entry.dir_name.clone(),
                Default::default(),
                self.domain_for_step(entry, None),
            ),
        ) {
            self.step_catalog.error = Some(err);
        }
    }

    pub(super) fn step_switcher(&mut self, ui: &mut egui::Ui) {
        let Some(index) = self.step_catalog.index else {
            return;
        };
        let n = self.step_catalog.steps.len();
        if n < 2 {
            return;
        }
        let busy = self.pending_reload.is_some();
        let enabled = self.navigation_guard().is_ok();
        let disabled = if self.has_unsaved_edits() {
            "Save or Discard edits before switching steps"
        } else {
            "Loading geometry snapshot"
        };
        let mut next = None;
        let mut enter_2d = false;
        if enabled && !navigation::text_input_focused(ui.ctx()) {
            for (key, delta) in [(egui::Key::PageUp, -1), (egui::Key::PageDown, 1)] {
                if ui.input_mut(|i| {
                    i.modifiers == egui::Modifiers::ALT && i.consume_key(egui::Modifiers::ALT, key)
                }) {
                    next = index.checked_add_signed(delta).filter(|i| *i < n);
                }
            }
        }
        if ui
            .add_enabled(enabled && index > 0, egui::Button::new("◀"))
            .on_hover_text("Previous step (Alt+PageUp)")
            .on_disabled_hover_text(if enabled { "First step" } else { disabled })
            .clicked()
        {
            next = index.checked_sub(1)
        }
        if busy {
            let response = ui
                .add_enabled(false, egui::Button::new("Loading…").shortcut_text("   "))
                .on_disabled_hover_text(disabled);
            egui::Spinner::new().paint_at(
                ui,
                egui::Rect::from_center_size(
                    response.rect.right_center() - egui::vec2(10., 0.),
                    egui::vec2(14., 14.),
                ),
            );
        } else {
            let current = &self.step_catalog.steps[index];
            let button = egui::Button::new(&current.label)
                .truncate()
                .shortcut_text("  ");
            let mut refresh = false;
            ui.add_enabled_ui(enabled, |ui| {
                ui.set_max_width(145.);
                let menu = egui::menu::menu_custom_button(ui, button, |ui| {
                    ui.set_min_width(288.);
                    ui.horizontal(|ui| {
                        ui.strong(format!("Workspace Steps ({n})"));
                        refresh = ui
                            .small_button("↻")
                            .on_hover_text("Refresh steps")
                            .clicked();
                    });
                    if n > 8 {
                        ui.add(
                            egui::TextEdit::singleline(&mut self.step_catalog.filter)
                                .hint_text("Filter steps..."),
                        );
                    }
                    let filter = self.step_catalog.filter.trim().to_lowercase();
                    egui::ScrollArea::vertical()
                        .max_height(340.)
                        .show(ui, |ui| {
                            for (i, entry) in self.step_catalog.steps.iter().enumerate() {
                                if !filter.is_empty()
                                    && !entry.dir_name.to_lowercase().contains(&filter)
                                    && !entry.label.to_lowercase().contains(&filter)
                                {
                                    continue;
                                }
                                match entry.menu_row(ui, i == index, &self.layout_diff) {
                                    Some(StepAction::Switch) => {
                                        next = Some(i);
                                        ui.close_menu();
                                    }
                                    Some(StepAction::Diff) => {
                                        let path = (!self
                                            .layout_diff
                                            .matches_manifest(&entry.manifest_path))
                                        .then(|| entry.manifest_path.clone());
                                        let compare = path.is_some();
                                        if self.layout_diff.set_manifest(path, ui.ctx()).is_ok() {
                                            enter_2d = compare;
                                            ui.close_menu();
                                        }
                                    }
                                    None => {}
                                }
                            }
                        });
                    ui.separator();
                    ui.checkbox(
                        &mut self.keep_camera_on_step_switch,
                        "Keep camera on switch",
                    );
                    if let Some(err) = &self.step_catalog.error {
                        ui.colored_label(ui.visuals().error_fg_color, err);
                    }
                });
                // Reserve the shortcut column for a disclosure arrow in every UI font.
                let mut arrow = menu.response.clone();
                arrow.rect = egui::Rect::from_center_size(
                    menu.response.rect.right_center() - egui::vec2(9., 0.),
                    egui::vec2(9., 9.),
                );
                egui::collapsing_header::paint_default_icon(ui, 1., &arrow);
                menu.response
                    .on_hover_text(&current.dir_name)
                    .on_disabled_hover_text(disabled)
            });
            if refresh {
                self.step_catalog = StepCatalog::discover(&self.db.snapshot().manifest().path);
                next = None;
            }
        }
        if ui
            .add_enabled(enabled && index + 1 < n, egui::Button::new("▶"))
            .on_hover_text("Next step (Alt+PageDown)")
            .on_disabled_hover_text(if enabled { "Last step" } else { disabled })
            .clicked()
        {
            next = Some(index + 1)
        }
        if enter_2d {
            self.switch_to_2d_mode();
        }
        if let Some(entry) = next.and_then(|i| self.step_catalog.steps.get(i)).cloned() {
            self.switch_to_step(&entry);
        }
        ui.separator();
    }

    pub(in crate::app) fn step_switch_failed(&mut self, error: String) {
        self.step_catalog.error = Some(error);
    }
}

fn matching_bounds(old: Option<Rect32>, new: Option<Rect32>) -> bool {
    let (Some(a), Some(b)) = (old, new) else {
        return false;
    };
    [a.lx, a.ly, a.hx, a.hy]
        .into_iter()
        .zip([b.lx, b.ly, b.hx, b.hy])
        .all(|(a, b)| a.abs_diff(b) <= 1)
}

#[cfg(test)]
mod tests;
