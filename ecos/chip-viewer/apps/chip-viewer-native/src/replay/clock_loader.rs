//! Route Filler clock branches independently of frame preparation.
use super::{clock::ClockOverlay, data::Recording, ReplayApp};
use chipgeom_reader::ClockTreeSnapshot;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc,
};

type Reply = (ClockSource, ClockOverlay);
type ClockSource = (usize, String);

pub(super) struct ClockLoad {
    cancel: Arc<AtomicBool>,
    receiver: mpsc::Receiver<Reply>,
}

impl ClockLoad {
    pub(super) fn spawn(step: usize, record: Recording, tree: ClockTreeSnapshot) -> Self {
        let source = (step, record.manifest.attempt_id.clone());
        Self::start(source, move |cancel| {
            let result = record.check_current().and_then(|()| {
                let overlay = ClockOverlay::load_until_cancelled(&record, &tree, || {
                    cancel.load(Ordering::Relaxed)
                });
                record.check_current()?;
                Ok(overlay)
            });
            result.unwrap_or_else(|error| {
                let mut overlay = ClockOverlay::default();
                overlay.error = error.to_string();
                overlay
            })
        })
    }

    fn start(
        source: ClockSource,
        load: impl FnOnce(&AtomicBool) -> ClockOverlay + Send + 'static,
    ) -> Self {
        let (sender, receiver) = mpsc::channel();
        let cancel = Arc::new(AtomicBool::new(false));
        let worker_cancel = cancel.clone();
        std::thread::spawn(move || {
            if !worker_cancel.load(Ordering::Relaxed) {
                let overlay = load(&worker_cancel);
                if !worker_cancel.load(Ordering::Relaxed) {
                    let _ = sender.send((source, overlay));
                }
            }
        });
        Self { cancel, receiver }
    }

    fn poll(
        &self,
        step: usize,
        attempt: Option<&str>,
    ) -> Result<Option<ClockOverlay>, mpsc::TryRecvError> {
        let ((loaded_step, loaded_attempt), overlay) = self.receiver.try_recv()?;
        Ok((!self.cancel.load(Ordering::Relaxed)
            && loaded_step == step
            && attempt == Some(loaded_attempt.as_str()))
        .then_some(overlay))
    }
}

impl Drop for ClockLoad {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
    }
}

impl ReplayApp {
    pub(super) fn poll_clock_overlay(&mut self, ctx: &egui::Context) {
        let Some(load) = &self.clock_load else { return };
        let record = self.recording.as_ref();
        let attempt = record.map(|record| record.manifest.attempt_id.as_str());
        match load.poll(self.step, attempt) {
            Ok(overlay) => {
                self.clock_load = None;
                if let Some(overlay) = overlay.filter(|_| {
                    self.recording
                        .as_ref()
                        .is_some_and(|record| record.check_current().is_ok())
                }) {
                    self.clock_overlay = overlay;
                    ctx.request_repaint();
                }
            }
            Err(mpsc::TryRecvError::Disconnected) => self.clock_load = None,
            Err(mpsc::TryRecvError::Empty) => {
                ctx.request_repaint_after(std::time::Duration::from_millis(50));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn dropping_a_clock_load_cancels_inflight_routing() {
        let (started, ready) = mpsc::channel();
        let (resume, wait) = mpsc::channel();
        let (checked, result) = mpsc::channel();
        let load = ClockLoad::start((2, "a".into()), move |cancel| {
            started.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(2)).unwrap();
            checked.send(cancel.load(Ordering::Relaxed)).unwrap();
            ClockOverlay::default()
        });
        ready.recv_timeout(Duration::from_secs(2)).unwrap();
        drop(load);
        resume.send(()).unwrap();
        assert!(result.recv_timeout(Duration::from_secs(2)).unwrap());
    }

    #[test]
    fn ready_overlay_is_accepted_only_for_its_published_source() {
        for (step, attempt, cancelled, accepted) in [
            (2, Some("a"), false, true),
            (3, Some("a"), false, false),
            (2, Some("b"), false, false),
            (2, None, false, false),
            (2, Some("a"), true, false),
        ] {
            let (sender, receiver) = mpsc::channel();
            let load = ClockLoad {
                cancel: Arc::new(AtomicBool::new(cancelled)),
                receiver,
            };
            sender
                .send(((2, "a".into()), ClockOverlay::default()))
                .unwrap();
            assert_eq!(load.poll(step, attempt).unwrap().is_some(), accepted);
        }
    }
}
