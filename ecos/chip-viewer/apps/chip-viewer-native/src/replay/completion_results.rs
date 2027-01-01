//! Completion results displayed below the 2D explanation, without a popup.
use super::ReplayApp;
use serde_json::Value;

#[derive(Default)]
pub(super) struct CompletionResults {
    key: Option<(usize, chip_view_backend::replay_frames::ReplayPublication)>,
    pub metrics: Vec<Value>,
    receiver: Option<std::sync::mpsc::Receiver<Vec<Value>>>,
}
impl ReplayApp {
    pub(super) fn update_completion_results(&mut self, ctx: &egui::Context) {
        if !self.complete {
            self.completion_results = Default::default();
            return;
        }
        if self.pending.is_some() {
            return;
        }
        let Some(record) = self
            .recording
            .as_ref()
            .filter(|r| self.error.is_empty() && !r.manifest.diagnostic_only)
        else {
            self.completion_results = Default::default();
            return;
        };
        let step_name = &self.catalog.steps[self.step].name;
        let key = (self.step, record.publication);
        let state = &mut self.completion_results;
        let changed = state.key.as_ref() != Some(&key);
        state.key = Some(key);
        if changed {
            let source = if record.manifest.results_frozen {
                &record.manifest.result_metrics
            } else {
                &self.catalog.steps[self.step].metrics
            };
            state.metrics = crate::replay::step_metrics::select(step_name, source);
            state.receiver = self.catalog.steps[self.step].manifest.as_ref().map(|path| {
                crate::replay::step_metrics::prepare(
                    &self.catalog.workspace,
                    path,
                    step_name,
                    &record.manifest.attempt_id,
                    Some(record.publication),
                )
            });
        }
        if let Some(receiver) = &state.receiver {
            match receiver.try_recv() {
                Ok(metrics) => {
                    if !metrics.is_empty() && record.check_current().is_ok() {
                        state.metrics = metrics;
                    }
                    state.receiver = None;
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => {
                    ctx.request_repaint_after(std::time::Duration::from_millis(50));
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    state.receiver = None;
                }
            }
        }
    }
}
