//! Recorded stage controls shared by the telemetry drawer.
use super::{PlaybackMode, ReplayApp};

impl ReplayApp {
    pub(super) fn analysis_controls(&mut self, ui: &mut egui::Ui) {
        if self.maps.controls(ui) {
            self.playing = false;
            self.analysis.clear();
        }
        let plan = &self.plans[self.step];
        let cinema = plan.cinema.as_ref();
        let (changed, focus) = self.analysis.controls(ui, cinema);
        if changed {
            self.playing = false;
            self.maps.clear_selection();
            if let Some(inspect_time) = self.analysis.requested_time.take() {
                let start = self.starts[self.step] + plan.process_seconds + plan.result_hold();
                let position = match self.playback_mode {
                    PlaybackMode::Inspect => Some(
                        start + self.maps.len() as f64 * super::plan::MAP_SECONDS + inspect_time,
                    ),
                    PlaybackMode::Cinema => self
                        .analysis
                        .selected_description()
                        .and_then(|(kind, label)| cinema?.view_offset(kind, label))
                        .map(|offset| start + offset),
                };
                if let Some(position) = position {
                    self.select(self.step, position, false);
                    self.playing = self.error.is_empty();
                }
            }
        }
        if let Some(bounds) = focus {
            self.focus_bounds(bounds);
        }
    }

    pub(super) fn result_metrics(&self, ui: &mut egui::Ui) {
        let metrics = self
            .recording
            .as_ref()
            .filter(|r| r.manifest.results_frozen)
            .map(|r| &r.manifest.result_metrics)
            .unwrap_or(&self.catalog.steps[self.step].metrics);
        for metric in metrics {
            ui.label(format!(
                "{}: {} {}",
                metric["display_name"]
                    .as_str()
                    .or(metric["id"].as_str())
                    .unwrap_or("metric"),
                metric["value"],
                metric["unit"].as_str().unwrap_or("")
            ));
            if let Some((delta, name)) = crate::replay::metrics::comparison(metric) {
                ui.small(format!("Δ {delta:+.3} vs {name}"));
            }
        }
    }
}
