//! Resolve frozen reports once against the final scene, then paint bounded overlays.
use crate::replay::console_style as palette;
use crate::replay::data::Recording;
use crate::replay::timing::TimingPath;
use chip_view_backend::{
    replay_analysis::{report_focus, report_values},
    replay_spatial::ReplayReportIndex,
    ReplayAnalysisIndex,
};
use chipgeom_format::replay::Scene;
use chipgeom_format::replay_analysis::{Analysis, Item};
use egui::{Color32, Rect};

#[path = "analysis_overlay.rs"]
mod overlay;

#[derive(Default)]
struct Geometry {
    layer: Option<u16>,
    boxes: Vec<[i64; 4]>,
    points: Vec<Option<[i64; 2]>>,
    missing: usize,
    positions: Vec<[i64; 2]>,
    segments: Vec<[[i64; 2]; 2]>,
    timing: Option<TimingPath>,
    focus: Option<[i64; 4]>,
}

fn reveal_progress(kind: &str, seconds: f64, elapsed: f64) -> f32 {
    let reveal = match kind {
        "power" | "rcx" | "ir" => (seconds - (seconds * 0.25).min(1.0)).max(f64::EPSILON),
        _ => seconds,
    };
    (elapsed / reveal).clamp(0.0, 1.0) as f32
}

#[derive(Default)]
pub struct ReplayAnalysis {
    pub(super) drc: super::drc_review::DrcReview,
    data: Analysis,
    geometry: Vec<Vec<Geometry>>,
    report_index: Vec<ReplayReportIndex>,
    power_peaks: Vec<Option<PowerPeak>>,
    em_layers: Option<chip_view_backend::replay_spatial::ReplayLayerCatalog>,
    value_ranges: Vec<Option<(f64, f64)>>,
    rcx: crate::replay::rcx::RcxOverlay,
    ir: crate::replay::ir::IrOverlays,
    pub selected: Option<usize>,
    item: Option<usize>,
    progress: f32,
    follow: crate::replay::widgets::SelectionFollow,
    pub error: String,
    pub requested_time: Option<f64>,
}

impl ReplayAnalysis {
    #[cfg(test)]
    pub fn selected_label(&self) -> Option<&str> {
        self.selected_description().map(|(_, label)| label)
    }
    pub fn selected_description(&self) -> Option<(&str, &str)> {
        self.selected
            .and_then(|i| self.data.views.get(i))
            .map(|v| (v.kind.as_str(), v.label.as_str()))
    }

    pub fn active_cap_range(&self) -> Option<(f64, f64)> {
        let selected = self.selected?;
        if self.data.views.get(selected)?.kind != "rcx" {
            return None;
        }
        self.value_ranges.get(selected).copied().flatten()
    }

    pub(super) fn active_cap_unit(&self) -> Option<&str> {
        let view = self.data.views.get(self.selected?)?;
        (view.kind == "rcx").then_some(view.unit.as_str())
    }

    pub(super) fn ir_summary(&self) -> Option<String> {
        let index = self.selected?;
        let map = self.ir.map(index)?;
        let max_mv = map.all.max();
        let digits = map.samples.to_string();
        let mut count = String::new();
        for (i, digit) in digits.chars().enumerate() {
            if i > 0 && (digits.len() - i) % 3 == 0 {
                count.push(',');
            }
            count.push(digit);
        }
        Some(format!("{count} nodes · max {max_mv:.3} mV"))
    }

    pub fn open(recording: &Recording) -> Self {
        let loaded = (|| -> anyhow::Result<Analysis> {
            let data = crate::replay::analysis_data::load(recording)?;
            anyhow::ensure!(
                data.views.iter().all(|v| v.basis == "final"),
                "Analysis basis mismatch"
            );
            for view in &data.views {
                for item in &view.items {
                    anyhow::ensure!(
                        item.bboxes.iter().all(|b| b[0] <= b[2] && b[1] <= b[3]),
                        "Invalid analysis bounds"
                    );
                    anyhow::ensure!(
                        item.value.is_none_or(f64::is_finite),
                        "Invalid analysis value"
                    );
                }
            }
            Ok(data)
        })();
        match loaded {
            Ok(mut data) => {
                let drc = if data.views.iter().any(|v| v.kind == "drc") {
                    super::drc_review::DrcReview::open(recording)
                } else {
                    Ok(Default::default())
                };
                chip_view_backend::timing_report::group_replay_timing(&mut data);
                for view in data.views.iter_mut().filter(|view| view.kind == "timing") {
                    view.summary["playback"] =
                        "All setup/hold paths in this corner play together".into();
                }
                data.views.sort_by_key(|view| view.kind != "ir");
                let ir = crate::replay::ir::IrOverlays::load(&data, recording);
                let (drc, error) = match drc {
                    Ok(drc) => (drc, String::new()),
                    Err(e) => (Default::default(), format!("DRC layers unavailable: {e}")),
                };
                let (em_layers, error) = if data.views.iter().any(|view| view.kind == "em") {
                    match recording.frozen_layout() {
                        Ok(layout) => (
                            layout.map(|layout| {
                                super::layer_focus::layer_catalog(
                                    layout
                                        .layers
                                        .iter()
                                        .map(|(name, &(id, _, _))| (name.as_str(), id)),
                                )
                            }),
                            error,
                        ),
                        Err(err) => (None, format!("{error} EM layers unavailable: {err:#}")),
                    }
                } else {
                    (None, error)
                };
                Self {
                    data,
                    em_layers,
                    ir,
                    error,
                    drc,
                    ..Self::default()
                }
            }
            Err(error) => Self {
                error: error.to_string(),
                ..Self::default()
            },
        }
    }

    pub(super) fn report_views(&self) -> &[chipgeom_format::replay_analysis::View] {
        &self.data.views
    }

    pub(super) fn select_clip(
        &mut self,
        clip: &super::analysis_data::ViewClip,
        previous: Option<&super::analysis_data::ViewClip>,
        elapsed: f64,
    ) {
        let index = |clip: &super::analysis_data::ViewClip| {
            self.data
                .views
                .iter()
                .position(|v| v.kind == clip.kind && v.label == clip.label)
        };
        self.selected = index(clip);
        self.progress = reveal_progress(&clip.kind, clip.seconds, elapsed);
        self.ir
            .select(self.selected, previous.and_then(index), elapsed);
    }

    pub(super) fn clean_gate_ready(&self, step: &str) -> bool {
        let kind = match super::step_kind(step).as_str() {
            "lvs" => "lvs",
            "drc" => "drc",
            "antennacheck" => "antenna",
            _ => return false,
        };
        let mut views = self
            .data
            .views
            .iter()
            .filter(|view| view.kind == kind)
            .peekable();
        self.error.is_empty()
            && views.peek().is_some()
            && views.all(|view| view.items.is_empty())
            && (kind != "drc"
                || (self
                    .selected_description()
                    .is_some_and(|(kind, _)| kind == "drc")
                    && self.drc_scan().is_none_or(|scan| scan.restoring)))
    }

    pub fn len(&self) -> usize {
        self.data.views.len()
    }

    pub fn resolve(&mut self, scene: &Scene) {
        if !self.geometry.is_empty() || self.data.views.is_empty() {
            return;
        }
        let index = ReplayAnalysisIndex::build(&self.data, scene);
        self.geometry = self
            .data
            .views
            .iter()
            .map(|view| {
                view.items
                    .iter()
                    .map(|item| {
                        if matches!(view.kind.as_str(), "rcx" | "ir") {
                            Geometry::default()
                        } else {
                            let mut geometry = resolve(item, index.as_ref());
                            if view.kind == "em" {
                                geometry.layer = resolve_em_layer(self.em_layers.as_ref(), item);
                            }
                            geometry
                        }
                    })
                    .collect()
            })
            .collect();
        for (view_index, (view, geometry)) in self.data.views.iter().zip(&self.geometry).enumerate()
        {
            if view.kind == "drc" {
                self.drc.set_items(
                    view_index,
                    view.items
                        .iter()
                        .zip(geometry)
                        .map(|(item, location)| (item, location.boxes.as_slice())),
                );
            }
        }
        // Legacy raw power reports have names but no positions. Resolve first,
        // then order the reveal spatially just like the geometry TSV format.
        for (view, geometry) in self.data.views.iter_mut().zip(&mut self.geometry) {
            if view.kind == "power" {
                let mut paired: Vec<_> = view.items.drain(..).zip(geometry.drain(..)).collect();
                paired.sort_by_key(|(item, g)| {
                    let b = g.boxes.first().copied().unwrap_or([i64::MAX; 4]);
                    (b[1], b[0], item.label.clone())
                });
                for (item, g) in paired {
                    view.items.push(item);
                    geometry.push(g);
                }
            }
        }
        self.report_index = self
            .geometry
            .iter()
            .zip(&self.data.views)
            .map(|(geometry, view)| {
                if matches!(view.kind.as_str(), "drc" | "timing" | "ir" | "rcx") {
                    return ReplayReportIndex::default();
                }
                ReplayReportIndex::new(
                    geometry
                        .iter()
                        .enumerate()
                        .filter_map(|(index, item)| Some((index, item.layer, item.focus?))),
                )
            })
            .collect();
        (self.value_ranges, self.power_peaks) = self
            .data
            .views
            .iter()
            .zip(&self.geometry)
            .map(|(view, geometry)| {
                let Some((range, index)) = report_values(&view.items) else {
                    return (None, None);
                };
                let peak = (view.kind == "power")
                    .then(|| power_peak(index, range.1, geometry))
                    .flatten();
                (Some(range), peak)
            })
            .unzip();
    }

    pub fn clear(&mut self) {
        self.selected = None;
        self.item = None;
        self.ir.select(None, None, 0.0);
    }

    fn view_duration(&self, index: usize) -> f64 {
        super::analysis_data::view_seconds(&self.data.views[index].kind, self.drc.layers.len())
    }

    #[cfg(test)]
    pub fn duration(&self) -> f64 {
        (0..self.len()).map(|i| self.view_duration(i)).sum()
    }

    pub fn drc_scan(&self) -> Option<super::drc_review::Scan> {
        if self.item.is_some() || self.selected_description()?.0 != "drc" {
            return None;
        }
        self.drc.scan(self.progress)
    }

    pub fn show_drc_result(&mut self) {
        self.selected = self.data.views.iter().position(|v| v.kind == "drc");
        self.item = None;
        self.progress = 1.0;
    }

    fn offset(&self, index: usize) -> f64 {
        (0..index).map(|i| self.view_duration(i)).sum()
    }

    pub fn auto_select_time(&mut self, position: f64, start: f64) {
        self.clear();
        let mut offset = 0.0;
        for index in 0..self.len() {
            let duration = self.view_duration(index);
            let end = offset + duration;
            if position < start + end || index + 1 == self.len() {
                self.selected = Some(index);
                self.ir.select(
                    self.selected,
                    index.checked_sub(1),
                    position - (start + offset),
                );
                self.progress = reveal_progress(
                    &self.data.views[index].kind,
                    duration,
                    position - (start + offset),
                );
                return;
            }
            offset = end;
        }
    }

    /// Loaded only by the worker, from this attempt's verified final snapshot.
    pub fn resolve_routes(&mut self, recording: &Recording) {
        match crate::replay::rcx::RcxOverlay::load(recording, &self.data) {
            Ok(overlay) => self.rcx = overlay,
            Err(error) => self.error = format!("RCX geometry unavailable: {error}"),
        }
        if !self.data.views.iter().any(|v| v.kind == "timing") {
            return;
        }
        let result = (|| -> anyhow::Result<()> {
            let file = recording.final_geometry_path()?.ok_or_else(|| {
                anyhow::anyhow!("No frozen routed snapshot; rerun STA with Replay enabled")
            })?;
            let mut resolver = recording.timing_resolver(&file)?;
            for (index, (view, geometry)) in
                self.data.views.iter().zip(&mut self.geometry).enumerate()
            {
                if view.kind != "timing" {
                    continue;
                }
                for (item, g) in view.items.iter().zip(&mut *geometry) {
                    let path = TimingPath::resolve(item, &mut resolver);
                    g.missing = path.unresolved;
                    g.focus = report_focus(g.focus.into_iter().chain(path.locate_bounds()));
                    g.timing = Some(path);
                }
                self.report_index[index] = ReplayReportIndex::new(
                    geometry.iter().enumerate().flat_map(|(slot, resolved)| {
                        resolved
                            .timing
                            .iter()
                            .flat_map(TimingPath::layer_bounds)
                            .map(move |(layer, bounds)| (slot, layer, bounds))
                    }),
                );
            }
            Ok(())
        })();
        if let Err(error) = result {
            self.error = format!("Routed timing unavailable: {error}");
        }
    }

    /// Animated views request a seek. Diagnostic items can request layout focus.
    pub fn controls(
        &mut self,
        ui: &mut egui::Ui,
        cinema: Option<&super::cinema::Filter>,
    ) -> (bool, Option<[i64; 4]>) {
        if self.len() == 0 && self.error.is_empty() && self.data.unavailable.is_empty() {
            return (false, None);
        }
        ui.strong("Result views");
        let follow = self.follow.changed(ui.id(), self.selected);
        let mut selected = self.selected;
        let mut seek = None;
        let list = egui::ScrollArea::vertical()
            .id_salt("replay_analysis_views")
            .max_height(130.0)
            .show(ui, |ui| {
                ui.selectable_value(&mut selected, None, "Layout");
                for (i, view) in self.data.views.iter().enumerate() {
                    let response = ui.selectable_value(&mut selected, Some(i), &view.label);
                    if response.clicked()
                        && matches!(
                            view.kind.as_str(),
                            "timing" | "power" | "rcx" | "ir" | "drc"
                        )
                    {
                        seek = Some(i);
                    }
                    if follow && self.selected == Some(i) {
                        response.scroll_to_me(None);
                    }
                }
            });
        if follow && self.selected.is_some() {
            ui.scroll_to_rect(list.inner_rect, None);
        }
        let mut changed = selected != self.selected || seek.is_some();
        if changed {
            self.selected = selected;
            self.ir.select(selected, None, 0.0);
            self.item = None;
            self.progress = 1.0;
            self.requested_time = seek.map(|index| self.offset(index));
        }
        let mut focus = None;
        if let Some(index) = self.selected {
            let view = &self.data.views[index];
            if view.kind == "ir" {
                if self.ir.controls(ui, index) {
                    self.progress = 1.0;
                    self.ir.select(Some(index), None, 0.0);
                    changed = true;
                }
                if !self.error.is_empty() {
                    ui.small(&self.error);
                }
                return (changed, None);
            }
            ui.small(if view.kind == "power" {
                "Power heatmap · completed result"
            } else if view.kind == "timing" {
                "Timing path replay · completed result"
            } else {
                "Completed analysis · recorded result"
            });
            if view.kind == "power" {
                let maximum = self
                    .value_ranges
                    .get(index)
                    .copied()
                    .flatten()
                    .map_or(0.0, |(_, maximum)| maximum.max(0.0));
                let (rect, _) = ui.allocate_exact_size(
                    egui::vec2(ui.available_width(), 8.0),
                    egui::Sense::hover(),
                );
                for i in 0..64 {
                    let [r, g, b, _] = crate::map_data::ColormapMode::Turbo.sample(i as f32 / 63.0);
                    ui.painter().rect_filled(
                        Rect::from_min_max(
                            egui::pos2(rect.left() + rect.width() * i as f32 / 64.0, rect.top()),
                            egui::pos2(
                                rect.left() + rect.width() * (i + 1) as f32 / 64.0,
                                rect.bottom(),
                            ),
                        ),
                        0.0,
                        Color32::from_rgb(r, g, b),
                    );
                }
                ui.small(format!("0 — {maximum:.3e} W · power per instance"));
                if let Some(unresolved) = view.summary["unresolved_instances"]
                    .as_u64()
                    .filter(|count| *count > 0)
                {
                    ui.small(format!(
                        "{unresolved} reported instances unavailable on the map"
                    ));
                }
            }
            if view.kind == "timing" {
                let seconds = match cinema {
                    Some(filter) => filter.view_duration(&view.kind, &view.label),
                    None => Some(self.view_duration(index)),
                };
                if let Some(seconds) = seconds {
                    ui.small(format!("All paths in this corner · {seconds} s"));
                }
                ui.small("Routed wires and vias · click a path to inspect");
                ui.horizontal(|ui| {
                    ui.colored_label(palette::amber(), "Setup");
                    ui.colored_label(
                        palette::themed(Color32::from_rgb(90, 210, 240), palette::cyan()),
                        "Hold",
                    );
                });
                if self.item.is_some() && ui.small_button("Show all paths").clicked() {
                    self.item = None;
                    self.progress = 1.0;
                    changed = true;
                }
            }
            if view.kind == "rcx" {
                let shown = (view.items.len() as f32 * self.progress).ceil() as usize;
                ui.small(format!(
                    "SPEF result replay · {shown} / {} nets",
                    view.items.len()
                ));
                ui.small("Native routed wires/vias · color = net capacitance");
            }
            let missing: usize = self
                .geometry
                .get(index)
                .into_iter()
                .flatten()
                .map(|g| g.missing)
                .sum::<usize>()
                + self.rcx.missing(index);
            ui.small(format!(
                "{} items · {} unresolved references / route arcs",
                view.items.len(),
                missing
            ));
            ui.collapsing("Report summary", |ui| {
                ui.monospace(serde_json::to_string_pretty(&view.summary).unwrap_or_default());
            });
            let active_item = self.item.or_else(|| {
                (view.kind == "rcx" && self.progress > 0.0 && !view.items.is_empty()).then(|| {
                    ((view.items.len() as f32 * self.progress).ceil() as usize)
                        .saturating_sub(1)
                        .min(view.items.len() - 1)
                })
            });
            let follow_item = self
                .follow
                .changed(ui.id().with("items"), (index, active_item));
            let mut items = egui::ScrollArea::vertical()
                .id_salt("replay_analysis_items")
                .max_height(150.0);
            if follow_item {
                if let Some(item) = active_item {
                    items = items
                        .vertical_scroll_offset(item as f32 * (20.0 + ui.spacing().item_spacing.y));
                }
            }
            items.show_rows(ui, 20.0, view.items.len(), |ui, range| {
                for i in range {
                    let item = &view.items[i];
                    let label = item.value.map_or_else(
                        || item.label.clone(),
                        |v| {
                            if view.kind == "power" {
                                format!("{} · {v:.3e} W", item.label)
                            } else {
                                format!("{} · {v:.4} {}", item.label, view.unit)
                            }
                        },
                    );
                    let label = if view.kind == "timing" {
                        format!(
                            "#{:02} {} · slack {} ns · {}",
                            i + 1,
                            item.details["analysis_type"].as_str().unwrap_or(""),
                            item.value
                                .map_or_else(|| "N/A".into(), |v| format!("{v:+.3}")),
                            item.label.replace('→', "->")
                        )
                    } else {
                        label
                    };
                    if ui
                        .add(
                            egui::Button::new(&label)
                                .selected(active_item == Some(i))
                                .truncate(),
                        )
                        .on_hover_text(&label)
                        .clicked()
                    {
                        self.item = Some(i);
                        self.progress = 1.0;
                        changed = true;
                        focus = self.rcx.bounds(index, i).or_else(|| {
                            self.geometry
                                .get(index)
                                .and_then(|items| items.get(i))
                                .and_then(|geometry| geometry.focus)
                        });
                    }
                }
            });
            if let Some(item) = self.item.and_then(|i| view.items.get(i)) {
                ui.collapsing("Item details", |ui| {
                    ui.monospace(serde_json::to_string_pretty(&item.details).unwrap_or_default());
                });
            }
        }
        if !self.error.is_empty() {
            ui.small(&self.error);
        }
        for message in &self.data.unavailable {
            ui.small(message);
        }
        (changed, focus)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct PowerPeak {
    index: usize,
    value: f64,
    bbox: [i64; 4],
}

fn power_peak(index: usize, value: f64, geometry: &[Geometry]) -> Option<PowerPeak> {
    let bbox = *geometry.get(index)?.boxes.first()?;
    Some(PowerPeak { index, value, bbox })
}

fn resolve(item: &Item, index: Option<&ReplayAnalysisIndex>) -> Geometry {
    let mut result = Geometry {
        boxes: item.bboxes.clone(),
        positions: item.positions.clone(),
        segments: item.segments.clone(),
        ..Geometry::default()
    };
    if let Some(index) = index.filter(|_| !item.details["stages"].is_array()) {
        let resolved = index.resolve(item);
        result
            .boxes
            .extend(resolved.boxes.into_iter().map(|rect| rect.bounds));
        result.points = resolved
            .pins
            .into_iter()
            .map(|point| point.valid.then_some(point.xy))
            .collect();
        result.missing = resolved.missing;
    }
    result.focus = report_focus(
        result.boxes.iter().copied().chain(
            result
                .positions
                .iter()
                .chain(result.segments.iter().flatten())
                .chain(result.points.iter().flatten())
                .map(|&[x, y]| [x, y, x, y]),
        ),
    );
    result
}

fn resolve_em_layer(
    catalog: Option<&chip_view_backend::replay_spatial::ReplayLayerCatalog>,
    item: &Item,
) -> Option<u16> {
    let catalog = catalog?.as_ref()?;
    let field = item.details.get("layer")?;
    let layer = match field.as_str() {
        Some(name) => catalog.resolved_layer_id(name),
        None => catalog.resolved_layer_id(&field.as_u64()?.to_string()),
    };
    u16::try_from(layer).ok()
}

#[cfg(test)]
#[path = "analysis_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "timing_validation.rs"]
mod routed_validation;

#[cfg(test)]
#[path = "shared_scene_tests.rs"]
pub(super) mod shared_scene_tests;
