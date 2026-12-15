//! Small progress snapshots; geometry and validation stay on the worker thread.
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Clone)]
pub struct Progress {
    state: Arc<Mutex<Tracker>>,
    started: Instant,
}
#[derive(Default)]
struct Tracker {
    current: State,
    active: BTreeMap<usize, State>,
}

#[derive(Default, Clone)]
struct State {
    step: usize,
    completed: usize,
    steps: usize,
    name: String,
    phase: String,
    frame: usize,
    frames: usize,
}
impl Default for Progress {
    fn default() -> Self {
        Self {
            state: Default::default(),
            started: Instant::now(),
        }
    }
}
impl Progress {
    // Count completions separately from the active catalog index, keeping
    // its name, phase and frame together even when jobs finish out of order.
    fn snapshot(&self) -> State {
        let tracker = self.state.lock().unwrap();
        let mut state = tracker
            .active
            .values()
            .next()
            .unwrap_or(&tracker.current)
            .clone();
        state.completed = tracker.current.completed;
        state
    }

    pub fn step(&self, step: usize, steps: usize, name: &str) {
        self.state.lock().unwrap().current = State::opening(step, steps, name);
    }

    pub fn phase(&self, phase: &str) {
        self.state.lock().unwrap().current.phase(phase);
    }

    pub(super) fn preparing(&self, index: usize, steps: usize, name: &str) -> Preparing<'_> {
        let mut tracker = self.state.lock().unwrap();
        tracker
            .active
            .insert(index, State::opening(index, steps, name));
        tracker.current.steps = steps;
        Preparing {
            progress: self,
            index,
        }
    }

    pub fn show(&self, ctx: &egui::Context, phase: Option<&str>) -> egui::Rect {
        let state = self.snapshot();
        egui::Modal::new(egui::Id::new("replay_loading"))
            .show(ctx, |ui| {
                ui.set_width((ctx.screen_rect().width() - 64.0).clamp(200.0, 420.0));
                ui.set_height(228.0);
                ui.style_mut().wrap_mode = Some(egui::TextWrapMode::Truncate);
                ui.add_space(10.0);
                ui.horizontal(|ui| {
                    ui.spinner();
                    ui.heading("Preparing Layout Replay");
                });
                ui.add_space(16.0);
                ui.label(if state.steps > 0 {
                    format!(
                        "{}  ·  Step {} of {}",
                        state.name,
                        state.step + 1,
                        state.steps
                    )
                } else {
                    "Preparing your workspace".into()
                });
                ui.add(
                    egui::ProgressBar::new(state.completed as f32 / state.steps.max(1) as f32)
                        .text(format!(
                            "{} / {} steps prepared",
                            state.completed, state.steps
                        )),
                );
                ui.add_space(8.0);
                ui.label(phase.unwrap_or(&state.phase));
                ui.small(if phase.is_none() && state.frames > 0 {
                    format!("{} / {} frames inspected", state.frame, state.frames)
                } else {
                    "Frames: —".into()
                });
                ui.separator();
                ui.small(format!(
                    "Elapsed {:.0}s · large designs may take longer",
                    self.started.elapsed().as_secs_f64()
                ));
                ui.small("Preparing recorded changes, layers and analysis views.");
                ui.add_space(10.0);
            })
            .response
            .rect
    }

    /// Atomic, compact status for the Studio-owned loading dialog.
    pub fn publish(&self, path: &Path, ready: bool) -> anyhow::Result<()> {
        let state = self.snapshot();
        let json = serde_json::json!({
            "state": if ready { "ready" } else { "loading" },
            "phase": state.phase, "name": state.name,
            "step": (state.completed + 1).min(state.steps),
            "steps": state.steps, "frame": state.frame, "frames": state.frames,
        });
        let mut temporary = path.as_os_str().to_owned();
        temporary.push(".tmp");
        std::fs::write(&temporary, serde_json::to_vec(&json)?)?;
        for attempt in 1..=5 {
            match std::fs::rename(&temporary, path) {
                Ok(()) => break,
                Err(error)
                    if attempt < 5
                        && matches!(
                            error.kind(),
                            std::io::ErrorKind::PermissionDenied
                                | std::io::ErrorKind::Interrupted
                                | std::io::ErrorKind::WouldBlock
                        ) =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(15))
                }
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    }
}

impl State {
    fn opening(step: usize, steps: usize, name: &str) -> Self {
        Self {
            step,
            completed: step,
            steps,
            name: name.into(),
            phase: "Opening recording".into(),
            ..Self::default()
        }
    }

    fn phase(&mut self, phase: &str) {
        self.phase = phase.into();
        self.frame = 0;
        self.frames = 0;
    }

    fn frame(&mut self, frame: usize, frames: usize) {
        if self.frames == 0 {
            self.phase = "Finding layout changes".into();
        }
        self.frame = frame;
        self.frames = frames;
    }
}

pub(super) struct Preparing<'a> {
    progress: &'a Progress,
    index: usize,
}

impl Preparing<'_> {
    fn update(&self, update: impl FnOnce(&mut State)) {
        let mut tracker = self.progress.state.lock().unwrap();
        update(tracker.active.get_mut(&self.index).unwrap());
    }

    pub fn phase(&self, phase: &str) {
        self.update(|state| state.phase(phase));
    }

    pub fn frame(&self, frame: usize, frames: usize) {
        self.update(|state| state.frame(frame, frames));
    }
}

impl Drop for Preparing<'_> {
    fn drop(&mut self) {
        let mut tracker = self.progress.state.lock().unwrap();
        tracker.active.remove(&self.index);
        tracker.current.completed += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn progress_paths_with_tmp_or_no_extension_publish_atomically() {
        let fixture = crate::replay::data::tests::Fixture::new();
        for name in ["progress.tmp", "extensionless"] {
            let path = fixture.0.join(name);
            let progress = Progress::default();
            progress.publish(&path, false).unwrap();
            progress.publish(&path, true).unwrap();
            let result: serde_json::Value = crate::replay::data::read(&path).unwrap();
            assert_eq!(result["state"], "ready");
            assert!(!fixture.0.join(format!("{name}.tmp")).exists());
        }
    }

    #[test]
    fn progress_tracks_frames_and_resets_for_the_next_stage() {
        let progress = Progress::default();
        progress.step(2, 5, "place");
        let worker = progress.preparing(2, 5, "place");
        worker.frame(4, 10);
        {
            let s = progress.snapshot();
            assert_eq!((s.step, s.steps, s.frame, s.frames), (2, 5, 4, 10));
        }
        worker.phase("Preparing result views");
        assert_eq!(progress.snapshot().frames, 0);
        drop(worker);
        progress.step(3, 5, "route");
        let s = progress.snapshot();
        assert_eq!((s.name.as_str(), s.frame, s.frames), ("route", 0, 0));
    }

    #[test]
    fn overlapping_steps_keep_coherent_frames_and_count_finished_jobs() {
        let progress = Progress::default();
        let first = progress.preparing(0, 3, "place");
        let second = progress.preparing(1, 3, "cts");
        first.frame(2, 8);
        second.phase("Preparing result views");
        drop(progress.preparing(2, 3, "route"));
        let s = progress.snapshot();
        assert_eq!(
            (s.completed, s.step, s.name.as_str(), s.frame, s.frames),
            (1, 0, "place", 2, 8)
        );
        drop(first);
        let s = progress.snapshot();
        assert_eq!(
            (
                s.completed,
                s.step,
                s.name.as_str(),
                s.phase.as_str(),
                s.frames
            ),
            (2, 1, "cts", "Preparing result views", 0)
        );
    }

    #[test]
    fn loading_dialog_bounds_do_not_change_with_phase_or_counts() {
        let ctx = egui::Context::default();
        let progress = Progress::default();
        let mut bounds = egui::Rect::NOTHING;
        let mut draw = || {
            for _ in 0..3 {
                let _ = ctx.run(
                    egui::RawInput {
                        screen_rect: Some(egui::Rect::from_min_size(
                            egui::Pos2::ZERO,
                            egui::vec2(1280.0, 720.0),
                        )),
                        ..Default::default()
                    },
                    |ctx| {
                        bounds = progress.show(ctx, None);
                    },
                );
            }
            bounds
        };
        let initial = draw();
        let worker = progress.preparing(
            11,
            22,
            "route with a very long step name that must not resize the dialog",
        );
        worker.frame(12345, 99999);
        assert_eq!(draw(), initial);
        drop(worker);
        progress.phase("Loading the first layout");
        assert_eq!(draw(), initial);
    }
}
