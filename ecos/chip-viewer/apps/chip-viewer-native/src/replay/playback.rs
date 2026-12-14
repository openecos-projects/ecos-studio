use super::ReplayApp;
use crate::replay::data::Recording;
use crate::replay::loader::Request;
use crate::replay::maps::ReplayMaps;
use crate::replay::plan::{Kind, MAP_SECONDS};
use anyhow::{ensure, Result};

#[derive(Clone, Copy)]
pub(super) struct PendingLoad {
    pub token: u64,
    pub frame: usize,
    pub clip: Option<usize>,
    pub results: bool,
    pub three_d: Option<usize>,
    pub animate: bool,
}

pub(super) fn catalog_source(
    catalog: &super::data::Catalog,
    plans: &[super::plan::StepPlan],
    step: usize,
) -> Option<super::loader::CatalogSource> {
    (0..=step)
        .rev()
        .chain(step + 1..plans.len())
        .find_map(|index| {
            Some(super::loader::CatalogSource {
                geometry: plans[index].geometry_manifest.clone()?,
                recording: catalog.steps[index].manifest.clone()?,
            })
        })
}

impl ReplayApp {
    pub(super) fn clear_animation(&mut self) {
        self.sampling = Default::default();
        self.macro_io = Default::default();
        self.clock_instances = Default::default();
        self.canvas_cache = Default::default();
        self.view3d.scene = None;
        self.invalidate_prefetch();
        self.pending = None;
        self.clock_load = None;
        self.motion.clear();
        self.reveal.clear();
        self.active_clip = None;
        self.retained = None;
        self.pending_since = None;
        self.scene_index = Default::default();
        self.route_overlay = Default::default();
        self.logic = None;
    }

    pub(super) fn fail_display(&mut self, error: String) {
        self.error = error;
        self.recording = None;
        self.clock_tree = None;
        self.clock_overlay = Default::default();
        self.clock_tree_error.clear();
        self.clock_tree_attempted = false;
        self.maps = Default::default();
        self.analysis = Default::default();
        self.log = Default::default();
        self.playing = false;
        self.clear_animation();
    }

    #[cfg(test)]
    pub(super) fn select_node(&mut self, step: usize, seconds: f64, source: Option<f64>) {
        self.select_node_frame(step, seconds, source.map(|time| (time, None)));
    }

    pub(super) fn select_node_frame(
        &mut self,
        step: usize,
        seconds: f64,
        source: Option<(f64, Option<usize>)>,
    ) {
        if source.is_none()
            && matches!(
                super::step_kind(&self.catalog.steps[step].name).as_str(),
                "rcx" | "sta" | "poweranalysis"
            )
        {
            self.playing = true;
            self.select_at(
                step,
                self.starts[step]
                    + self.plans[step].process_seconds
                    + self.plans[step].result_hold(),
                false,
                None,
                None,
            );
            if self.position >= self.starts[step] + self.plans[step].seconds {
                self.playing = false;
            }
            return;
        }
        self.select_at(
            step,
            seconds,
            source.is_none(),
            source.map(|s| s.0),
            source.and_then(|s| s.1),
        );
    }

    pub(super) fn clock_progress(&self) -> Option<f64> {
        if !self.show_result_overlays() || !self.error.is_empty() {
            return None;
        }
        Some(if self.completion_node_selected {
            1.0
        } else {
            let plan = &self.plans[self.step];
            ((self.position - (self.starts[self.step] + plan.process_seconds))
                / plan.result_hold().max(f64::EPSILON))
            .clamp(0.0, 1.0)
        })
    }

    pub(super) fn select(&mut self, step: usize, seconds: f64, completion_node: bool) {
        self.select_at(step, seconds, completion_node, None, None);
    }

    fn select_at(
        &mut self,
        step: usize,
        seconds: f64,
        completion_node: bool,
        source: Option<f64>,
        sequence: Option<usize>,
    ) {
        let changed_step = self.step != step;
        if changed_step {
            if let Err(error) = self.check_display_current() {
                self.fail_display(error.to_string());
                return;
            }
            self.retain_display();
        }
        self.navigation_node = None;
        self.completion_node_selected = completion_node;
        self.camera_exact = source.is_some() || completion_node;
        self.position = seconds.clamp(
            self.starts[step],
            self.starts[step] + self.plans[step].seconds,
        );
        let local = self.position - self.starts[step];
        self.complete =
            source.is_none() && (completion_node || local >= self.plans[step].process_seconds);
        if changed_step || self.recording.is_none() {
            self.active_clip = None;
            self.clock_load = None;
            self.pending = None;
            self.early_result_overlay.set(false);
            self.step = step;
            self.clock_compare_view = Default::default();
            #[cfg(test)]
            {
                self.step_open_cache_hit = None;
            }
            self.set_focus(None);
            self.selected_objects.clear();
            if self.retained.is_none() {
                self.analysis = Default::default();
            }
            self.clock_tree = None;
            self.clock_overlay = Default::default();
            self.clock_tree_error.clear();
            self.clock_tree_attempted = false;
            self.maps = ReplayMaps::default();
            self.log = Default::default();
            self.recording = None;
            self.error.clone_from(&self.plans[step].error);
            if self.error.is_empty() {
                if let Some(path) = &self.catalog.steps[step].manifest {
                    let opened = (|| -> Result<Recording> {
                        self.check_flow()?;
                        let recording = Recording::open(&self.catalog.workspace, path)?;
                        ensure!(
                            self.plans[step].attempt_id.as_deref()
                                == Some(&recording.manifest.attempt_id),
                            "Replay changed during preparation. Reopen after completion."
                        );
                        let flow = self.flow()?;
                        let expected = if recording.manifest.diagnostic_only {
                            "Incomplete"
                        } else {
                            "Success"
                        };
                        ensure!(
                            flow["steps"].as_array().is_some_and(|steps| steps
                                .iter()
                                .any(|item| item["name"] == self.catalog.steps[step].name
                                    && item["state"] == expected)),
                            "Replay result and flow state disagree"
                        );
                        Ok(recording)
                    })();
                    match opened {
                        Ok(recording) => {
                            self.log = match self.prefetched_log.take() {
                                Some((index, log)) if index == step => log,
                                _ => super::log::ReplayLog::open(
                                    &self.catalog.workspace,
                                    path,
                                    &recording.manifest.attempt_id,
                                ),
                            };
                            self.recording = Some(recording);
                        }
                        Err(error) => self.error = error.to_string(),
                    }
                } else {
                    self.error = self.catalog.steps[step].reason.clone();
                    if self.error.is_empty() {
                        self.error = "No recording for this stage".into();
                    }
                }
            }
        }
        if !self.error.is_empty() {
            let error = std::mem::take(&mut self.error);
            self.fail_display(error);
            return;
        }
        let sample = if let Some(source) = source {
            // Exact nodes submit only their own sample, never a speculative
            // animated request that would immediately be canceled.
            // Keep the previous rendered frame while the exact target loads.
            // Clearing its mesh here would rebuild it only to discard it again
            // when the worker returns the requested scene.
            if let Some(frame) = sequence.or_else(|| self.plans[step].frame_at_source(source)) {
                self.request_frame(frame, None, true)
            } else {
                self.clear_animation();
                if let Some(recording) = &mut self.recording {
                    recording.scene = Default::default();
                }
                Ok(())
            }
        } else {
            self.sample(local)
        };
        if let Err(error) = sample {
            self.fail_display(error.to_string());
            return;
        }
        if !self.complete && self.retained.is_none() {
            self.maps.clear_selection();
            self.analysis.clear();
        }
        if self.pending.is_some() {
            return;
        }
        if self.complete {
            self.refresh_complete_state();
        }
    }

    fn refresh_complete_state(&mut self) {
        let step = self.step;
        let completion_node = self.completion_node_selected;
        if let Some(recording) = &self.recording {
            self.analysis.resolve(&recording.scene);
        }
        self.analysis.clear();
        let plan = &self.plans[step];
        let start = self.starts[step] + plan.process_seconds + plan.result_hold();
        if let Some(filter) = &plan.cinema {
            if completion_node {
                self.maps.clear_selection();
                self.analysis.show_drc_result();
            } else {
                filter.select(self.position, start, &mut self.maps, &mut self.analysis);
            }
        } else if !completion_node && self.position >= start {
            let views_start = start + self.maps.len() as f64 * MAP_SECONDS;
            if self.position < views_start {
                let elapsed = self.position - start;
                let index = ((elapsed / MAP_SECONDS) as usize).min(self.maps.len() - 1);
                if self.maps.selected != Some(index) {
                    if index == 0 {
                        self.maps.clear_selection();
                    } else {
                        self.maps.select_morph(index - 1, MAP_SECONDS);
                    }
                }
                self.maps
                    .select_morph(index, elapsed - index as f64 * MAP_SECONDS);
            } else {
                self.maps.clear_selection();
                self.analysis.auto_select_time(self.position, views_start);
            }
        } else {
            self.maps.clear_selection();
            if completion_node && self.catalog.steps[step].name.eq_ignore_ascii_case("drc") {
                self.analysis.show_drc_result();
            }
        }
    }

    fn sample(&mut self, local: f64) -> Result<()> {
        let clip_index = if self.complete {
            None
        } else {
            self.plans[self.step].clip_at(local)
        };
        let Some(recording) = &self.recording else {
            return Ok(());
        };
        let frame = clip_index.map_or(recording.manifest.frames.len() - 1, |index| {
            self.plans[self.step].clips[index].frame
        });
        self.request_frame(frame, clip_index, false)?;
        self.update_progress(local);
        Ok(())
    }

    pub(super) fn request_frame(
        &mut self,
        frame: usize,
        clip: Option<usize>,
        exact: bool,
    ) -> Result<()> {
        let Some(recording) = &self.recording else {
            return Ok(());
        };
        let results = self.complete && !self.clock_tree_attempted;
        let mut request = self
            .frame_request(self.step, frame, clip, exact, results)
            .ok_or_else(|| anyhow::anyhow!("Missing Replay attempt"))?;
        if !exact
            && !self.view3d.needs_prepare
            && self.pending.is_some_and(|pending| {
                pending.frame == frame
                    && pending.clip == clip
                    && pending.results == results
                    && pending.three_d == request.three_d_budget
                    && pending.animate == request.animate
            })
        {
            return Ok(());
        }
        if self.pending.is_none()
            && !self.view3d.needs_prepare
            && !exact
            && !results
            && recording.scene.revision == Some(frame)
            && self.active_clip == clip
        {
            return Ok(());
        }
        // The final hold has already prepared the static geometry. Completion
        // only needs the result sidecars when the displayed revision matches.
        let reuse_frame = results
            && self.retained.is_none()
            && !exact
            && self.pending.is_none()
            && !self.view3d.needs_prepare
            && (!self.view3d.enabled || self.view3d.scene.is_some())
            && recording.scene.revision == Some(frame)
            && self
                .active_clip
                .is_none_or(|index| self.plans[self.step].clips[index].kind == Kind::Hold);
        request.reuse_frame = reuse_frame;
        self.prefetched_key = None;
        let three_d = request.three_d_budget;
        let animate = request.animate;
        let token = self.loader.submit(request)?;
        self.pending = Some(PendingLoad {
            token,
            frame,
            clip,
            results,
            three_d,
            animate,
        });
        if self.retained.is_some() && self.pending_since.is_none() {
            self.pending_since = Some(std::time::Instant::now());
        }
        Ok(())
    }

    pub(super) fn frame_request(
        &self,
        step: usize,
        frame: usize,
        clip: Option<usize>,
        exact: bool,
        results: bool,
    ) -> Option<Request> {
        let plan = &self.plans[step];
        Some(Request {
            step,
            catalog_source: catalog_source(&self.catalog, &self.plans, step),
            workspace: self.catalog.workspace.clone(),
            manifest: self.catalog.steps[step].manifest.clone()?,
            attempt: plan.attempt_id.clone()?,
            frame,
            kind: clip.map_or(Kind::Hold, |index| plan.clips[index].kind),
            animate: self.smooth && !exact && clip.is_some(),
            results,
            reuse_frame: false,
            three_d_budget: self.view3d.enabled.then_some(self.view3d.budget),
        })
    }

    fn update_progress(&mut self, local: f64) {
        if self.retained.is_some() {
            return;
        }
        if let Some(index) = self.active_clip {
            let clip = &self.plans[self.step].clips[index];
            let progress = ((local - clip.start) / (clip.end - clip.start)).clamp(0.0, 1.0);
            self.motion.set_progress(progress);
            self.reveal.set_progress(progress);
        }
    }

    pub(super) fn poll_loader(&mut self) {
        loop {
            let reply = match self.loader.poll() {
                Ok(reply) => reply,
                Err(std::sync::mpsc::TryRecvError::Empty) => break,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    self.fail_display("Replay loader exited unexpectedly".into());
                    break;
                }
            };
            let Some(PendingLoad { token, clip, .. }) = self.pending else {
                continue;
            };
            if token != reply.generation {
                continue;
            }
            self.pending = None;
            self.pending_since = None;
            #[cfg(test)]
            if self.retained.is_some() && self.step_open_cache_hit.is_none() {
                self.step_open_cache_hit = Some(reply.cache_hit);
            }
            match reply.result {
                Ok(prepared) => {
                    let crate::replay::loader::Prepared {
                        frame,
                        results,
                        #[cfg(test)]
                        timings_ms,
                    } = prepared;
                    #[cfg(test)]
                    {
                        self.prepare_timings_ms = timings_ms;
                    }
                    if let Some(frame) = frame {
                        self.accept_frame(frame, results.is_some());
                    }
                    if let Some(results) = results {
                        self.clock_load = results.clock_load;
                        self.clock_overlay = results.clock_overlay;
                        self.maps = results.maps;
                        self.analysis = results.analysis;
                        self.clock_tree_attempted = true;
                        match results.tree {
                            Ok(tree) => self.clock_tree = tree,
                            Err(error) => self.clock_tree_error = error,
                        }
                    }
                    self.active_clip = clip;
                    self.update_progress(self.position - self.starts[self.step]);
                    if self.complete && self.retained.is_none() {
                        self.refresh_complete_state();
                    }
                }
                Err(error) => self.fail_display(error),
            }
        }
    }

    fn accept_frame(&mut self, frame: super::loader::FrameAssets, has_results: bool) {
        let Some(recording) = &mut self.recording else {
            return;
        };
        // A physical step can start with a captured logical input that has no
        // die yet. Advance its source revision and clock while keeping the old
        // viewport until the first drawable capture. No geometry is borrowed
        // from a later frame of the incoming step.
        let drawable = frame.logic.is_some()
            || self.complete
            || has_results
            || Self::can_display(recording, &frame.scene);
        recording.set_scene(frame.scene, frame.sampling);
        if self.retained.is_some() && !drawable {
            return;
        }
        self.sampling = frame.sampling;
        let replacing_step = self.retained.take().is_some();
        if replacing_step {
            self.analysis = Default::default();
        }
        self.canvas_cache = Default::default();
        self.view3d.accept(frame.three_d);
        let mut route_overlay = frame.route_overlay;
        if !replacing_step {
            route_overlay.inherit_selection(&self.route_overlay);
        }
        self.route_overlay = route_overlay;
        self.logic = frame.logic;
        self.macro_io = frame.macro_io;
        self.clock_instances = frame.clock_instances;
        self.scene_index = frame.index;
        self.motion = frame.motion;
        self.reveal = frame.reveal;
    }

    #[cfg(test)]
    pub(super) fn finish_loading_for_test(&mut self) {
        let started = std::time::Instant::now();
        while self.pending.is_some() {
            self.poll_loader();
            assert!(started.elapsed().as_secs() < 5, "Replay seek timed out");
            std::thread::yield_now();
        }
    }

    pub(super) fn advance_playback(&mut self, delta: f64) {
        if !self.playing || self.pending.is_some() {
            return;
        }
        // All transitions, result holds and maps use this same display clock.
        let end = self.starts[self.step] + self.plans[self.step].seconds;
        let next = (self.position + delta * self.speed).min(end);
        if self.position >= end {
            if self.step + 1 < self.plans.len() {
                self.select(self.step + 1, end, false);
            } else if self.looping {
                self.select(0, 0.0, false);
            } else {
                self.playing = false;
            }
        } else {
            self.select(self.step, next, false);
        }
    }
}

#[cfg(test)]
#[path = "playback_tests.rs"]
mod tests;
