use super::gpu3d_instances::BuildInput;
use super::*;
use crate::canvas_gpu3d::GpuShapeInstance3d;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};

static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

type Instances = Arc<Vec<GpuShapeInstance3d>>;
type Build = Box<dyn FnOnce(&dyn Fn() -> bool) -> Option<Vec<GpuShapeInstance3d>> + Send>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SceneKey {
    content: u64,
    envelope: Rect32,
}

impl SceneKey {
    fn covers(self, content: u64, viewport: Rect32) -> bool {
        self.content == content
            && self.envelope.lx <= viewport.lx
            && self.envelope.ly <= viewport.ly
            && self.envelope.hx >= viewport.hx
            && self.envelope.hy >= viewport.hy
    }
}

struct Request {
    generation: u64,
    key: SceneKey,
    ctx: egui::Context,
    build: Build,
}

struct ReadyScene {
    generation: u64,
    key: SceneKey,
    instances: Instances,
}

#[derive(Default)]
struct Mailbox {
    request: Option<Request>,
    closed: bool,
}

pub(super) struct Gpu3dWorker {
    inbox: Arc<(Mutex<Mailbox>, Condvar)>,
    generation: Arc<AtomicU64>,
    responses: Receiver<ReadyScene>,
    pending: Option<SceneKey>,
    ready: Option<ReadyScene>,
    overlay: Option<(u64, Instances)>,
    stopped: bool,
}

impl Gpu3dWorker {
    pub(super) fn new() -> Self {
        let inbox = Arc::new((Mutex::new(Mailbox::default()), Condvar::new()));
        let generation = Arc::new(AtomicU64::new(0));
        let (outgoing, responses) = mpsc::channel();
        let worker_inbox = Arc::clone(&inbox);
        let worker_generation = Arc::clone(&generation);
        thread::spawn(move || loop {
            let request = {
                let (mailbox, signal) = &*worker_inbox;
                let mut mailbox = signal
                    .wait_while(mailbox.lock().unwrap(), |state| {
                        !state.closed && state.request.is_none()
                    })
                    .unwrap();
                if mailbox.closed {
                    break;
                }
                mailbox.request.take().unwrap()
            };
            let cancelled = || worker_generation.load(Ordering::Relaxed) != request.generation;
            if cancelled() {
                continue;
            }
            if let Some(instances) = (request.build)(&cancelled).filter(|_| !cancelled()) {
                let result = ReadyScene {
                    generation: request.generation,
                    key: request.key,
                    instances: Arc::new(instances),
                };
                if outgoing.send(result).is_err() {
                    break;
                }
                request.ctx.request_repaint();
            }
        });
        Self {
            inbox,
            generation,
            responses,
            pending: None,
            ready: None,
            overlay: None,
            stopped: false,
        }
    }

    fn submit(&mut self, key: SceneKey, ctx: egui::Context, build: Build) {
        let (mailbox, signal) = &*self.inbox;
        let mut mailbox = mailbox.lock().unwrap();
        let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
        self.generation.store(generation, Ordering::Relaxed);
        mailbox.request = Some(Request {
            generation,
            key,
            ctx,
            build,
        });
        self.pending = Some(key);
        signal.notify_one();
    }

    fn poll(&mut self) {
        loop {
            match self.responses.try_recv() {
                Ok(scene) => {
                    if scene.generation == self.generation.load(Ordering::Relaxed) {
                        self.pending = None;
                        self.ready = Some(scene);
                    }
                }
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.pending = None;
                    self.stopped = true;
                    break;
                }
            }
        }
    }

    pub(super) fn is_pending(&self) -> bool {
        self.pending.is_some()
    }

    pub(super) fn stopped(&self) -> bool {
        self.stopped
    }

    fn cancel_pending(&mut self) {
        if self.pending.take().is_some() {
            self.generation.store(0, Ordering::Relaxed);
            self.inbox.0.lock().unwrap().request = None;
        }
    }

    pub(super) fn reset(&mut self) {
        self.cancel_pending();
        self.ready = None;
        self.overlay = None;
    }
}

impl Drop for Gpu3dWorker {
    fn drop(&mut self) {
        let (mailbox, signal) = &*self.inbox;
        let mut mailbox = mailbox.lock().unwrap();
        self.generation.store(0, Ordering::Relaxed);
        mailbox.closed = true;
        mailbox.request = None;
        signal.notify_one();
    }
}

impl LoadedViewer {
    pub(super) fn gpu_3d_overlay(&mut self) -> Option<Instances> {
        use std::hash::{Hash, Hasher};
        if self.selected.is_none()
            && self.highlighted.is_empty()
            && self.wires.overlay_wires.is_empty()
            && self.wires.overlay_vias.is_empty()
        {
            self.gpu_3d_worker.overlay = None;
            return None;
        }
        let mut key = std::collections::hash_map::DefaultHasher::new();
        self.gpu_3d_content_key(None).hash(&mut key);
        layers_visibility_hash(&self.layers).hash(&mut key);
        self.object_visibility.gpu_visibility_mask().hash(&mut key);
        self.wires.revision().hash(&mut key);
        self.selected.hash(&mut key);
        self.highlighted.hash(&mut key);
        if let Some(h) = self.clock_tree_overlay.highlight() {
            h.parent_shapes.hash(&mut key);
            h.child_shapes.hash(&mut key);
        }
        let key = key.finish();
        if let Some((_, instances)) = self
            .gpu_3d_worker
            .overlay
            .as_ref()
            .filter(|(old, _)| *old == key)
        {
            return Some(instances.clone());
        }
        let instances = Arc::new(BuildInput::overlay(self));
        self.gpu_3d_worker.overlay = Some((key, instances.clone()));
        Some(instances)
    }

    pub(super) fn gpu_3d_scene(
        &mut self,
        ctx: &egui::Context,
        world: Rect32,
        viewport: Rect32,
        overview_lod: Option<u8>,
    ) -> Option<(u64, Instances)> {
        let content = self.gpu_3d_content_key(overview_lod);
        let worker = &mut self.gpu_3d_worker;
        worker.poll();
        let viewport = if overview_lod.is_some() {
            world
        } else {
            viewport
        };
        if worker
            .ready
            .as_ref()
            .is_some_and(|scene| scene.key.covers(content, viewport))
        {
            worker.cancel_pending();
        } else if !worker.stopped
            && !worker
                .pending
                .is_some_and(|key| key.covers(content, viewport))
        {
            let envelope = padded_envelope(world, viewport);
            let input = BuildInput::base(self);
            let query_layer_ids = gpu_layers::GpuLayerVisibility::query_ids(&self.layers);
            self.gpu_3d_worker.submit(
                SceneKey { content, envelope },
                ctx.clone(),
                Box::new(move |cancelled| {
                    input.build_base_scene(
                        world,
                        envelope,
                        &query_layer_ids,
                        overview_lod,
                        cancelled,
                    )
                }),
            );
        }
        self.gpu_3d_worker
            .ready
            .as_ref()
            .map(|scene| (scene.generation, Arc::clone(&scene.instances)))
    }

    pub(super) fn gpu_3d_content_key(&self, overview_lod: Option<u8>) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        self.geometry_epoch.hash(&mut hasher);
        gpu_layers::GpuLayerVisibility::new(&self.layers)
            .overflow_hash
            .hash(&mut hasher);
        self.color_theme.hash(&mut hasher);
        for band in &self.layer_stack.bands {
            band.layer_id.hash(&mut hasher);
            band.z0.to_bits().hash(&mut hasher);
            band.z1.to_bits().hash(&mut hasher);
        }
        overview_lod.hash(&mut hasher);
        hasher.finish()
    }

    #[cfg(test)]
    pub(super) fn build_3d_instances(
        &self,
        world: Rect32,
        viewport: Rect32,
        query_layer_ids: &[LayerId],
        using_overview_tiles: bool,
    ) -> Vec<GpuShapeInstance3d> {
        let overview_lod = using_overview_tiles
            .then(|| crate::canvas_gpu3d::overview_lod_level(self.camera_ctrl_3d.current, world));
        BuildInput::new(self)
            .build_3d_instances(world, viewport, query_layer_ids, overview_lod, &|| false)
            .unwrap()
    }
}

fn padded_envelope(world: Rect32, viewport: Rect32) -> Rect32 {
    let pad = |lo, hi| ((i64::from(hi) - i64::from(lo)).max(1) as f64 * 0.8) as i32;
    let x = pad(viewport.lx, viewport.hx);
    let y = pad(viewport.ly, viewport.hy);
    Rect32 {
        lx: viewport.lx.saturating_sub(x).max(world.lx),
        ly: viewport.ly.saturating_sub(y).max(world.ly),
        hx: viewport.hx.saturating_add(x).min(world.hx),
        hy: viewport.hy.saturating_add(y).min(world.hy),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: SceneKey = SceneKey {
        content: 1,
        envelope: Rect32 {
            lx: 0,
            ly: 0,
            hx: 100,
            hy: 100,
        },
    };

    #[test]
    fn superseding_a_running_build_cancels_it_and_replaces_queued_work() {
        let mut worker = Gpu3dWorker::new();
        let ctx = egui::Context::default();
        let (started, wait_for_start) = mpsc::channel();
        let (resume, wait_for_resume) = mpsc::channel();
        let (checked, wait_for_check) = mpsc::channel();
        let timeout = Duration::from_secs(3);

        worker.submit(
            KEY,
            ctx.clone(),
            Box::new(move |cancelled| {
                started.send(()).unwrap();
                wait_for_resume.recv_timeout(timeout).unwrap();
                checked.send(cancelled()).unwrap();
                // Even a build which finishes at the cancellation boundary cannot publish.
                Some(Vec::new())
            }),
        );
        assert!(worker.is_pending());
        wait_for_start.recv_timeout(timeout).unwrap();
        let (queued, ran) = mpsc::channel();
        worker.submit(
            SceneKey { content: 2, ..KEY },
            ctx.clone(),
            Box::new(move |_| {
                queued.send(()).unwrap();
                Some(Vec::new())
            }),
        );
        let requested = SceneKey { content: 3, ..KEY };
        worker.submit(requested, ctx, Box::new(|_| Some(Vec::new())));
        resume.send(()).unwrap();

        assert!(wait_for_check.recv_timeout(timeout).unwrap());
        let deadline = Instant::now() + timeout;
        while worker.is_pending() {
            worker.poll();
            assert!(
                Instant::now() < deadline,
                "latest scene was never published"
            );
            thread::yield_now();
        }
        assert!(matches!(
            ran.try_recv(),
            Err(mpsc::TryRecvError::Disconnected)
        ));
        assert_eq!(worker.ready.as_ref().unwrap().key, requested);
    }

    #[test]
    fn reset_discards_a_finished_result_that_has_not_been_polled() {
        let mut worker = Gpu3dWorker::new();
        worker.submit(
            KEY,
            egui::Context::default(),
            Box::new(|_| Some(Vec::new())),
        );
        let scene = worker
            .responses
            .recv_timeout(Duration::from_secs(3))
            .unwrap();
        let (response, receive) = mpsc::channel();
        response.send(scene).unwrap();
        worker.responses = receive;
        worker.reset();
        worker.poll();
        assert!(!worker.is_pending());
        assert!(worker.ready.is_none());
    }
}
