//! Predict the next display clip or stage opening without blocking playback.
use super::ReplayApp;

impl ReplayApp {
    pub(super) fn invalidate_prefetch(&mut self) {
        self.loader.cancel();
        self.prefetched_key = None;
        self.prefetched_log = None;
    }

    pub(super) fn prefetch_playback(&mut self, ctx: &egui::Context) {
        if self.plans.is_empty() || self.pending.is_some() || !self.error.is_empty() {
            return;
        }
        let plan = &self.plans[self.step];
        let next_clip = self.active_clip.map(|index| index + 1);
        let adjacent = (!self.playing)
            .then(|| self.recording.as_ref()?.scene.revision?.checked_add(1))
            .flatten()
            .filter(|&frame| plan.final_frame().is_some_and(|last| frame <= last));
        let request = if let Some(frame) = adjacent {
            self.frame_request(self.step, frame, None, true, false)
        } else if let Some(index) = next_clip.filter(|&index| index < plan.clips.len()) {
            self.frame_request(
                self.step,
                plan.clips[index].frame,
                Some(index),
                false,
                false,
            )
        } else {
            let step = self.step + 1;
            let Some(next) = self.plans.get(step) else {
                return;
            };
            // Use the same opening sample selection as `sample`, including
            // zero-length process phases that begin directly with results.
            let clip = next.clip_at(0.0);
            let Some(frame) = clip
                .map(|i| next.clips[i].frame)
                .or_else(|| next.final_frame())
            else {
                return;
            };
            if self
                .prefetched_log
                .as_ref()
                .is_none_or(|(index, _)| *index != step)
            {
                if let (Some(manifest), Some(attempt)) = (
                    &self.catalog.steps[step].manifest,
                    next.attempt_id.as_deref(),
                ) {
                    self.prefetched_log = Some((
                        step,
                        super::log::ReplayLog::open(
                            &self.catalog.workspace,
                            manifest,
                            attempt,
                            next.publication,
                        ),
                    ));
                }
            }
            if let Some((_, log)) = &mut self.prefetched_log {
                log.poll(ctx);
            }
            self.frame_request(step, frame, clip, false, clip.is_none())
        };
        if let Some(request) = request {
            let key = request.prefetch_key();
            if self.prefetched_key.as_ref() != Some(&key) {
                self.loader.prefetch(request);
                self.prefetched_key = Some(key);
            }
        }
    }
}
