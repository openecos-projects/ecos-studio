//! Recorded stage controls shared by the telemetry drawer.
use super::ReplayApp;

impl ReplayApp {
    pub(super) fn analysis_controls(&mut self, ui: &mut egui::Ui) {
        if self.maps.controls(ui) {
            self.playing = false;
        }
        let (changed, focus) = self.analysis.controls(ui);
        if changed {
            self.playing = false;
            self.maps.clear_selection();
        }
        if let Some(time) = self
            .analysis
            .requested_time
            .take()
            .filter(|_| self.playback_mode == super::PlaybackMode::Inspect)
        {
            let position = self.starts[self.step]
                + self.plans[self.step].process_seconds
                + crate::replay::plan::RESULT_SECONDS
                + self.maps.len() as f64 * crate::replay::plan::MAP_SECONDS
                + time;
            self.select(self.step, position, false);
            self.playing = true;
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
