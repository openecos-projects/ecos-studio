//! Latest-request-wins reconstruction outside the egui thread.
use crate::replay::data::Recording;
use crate::replay::index::SceneIndex;
use crate::replay::motion::Motion;
use crate::replay::plan::Kind;
use crate::replay::reveal::Reveal;
use chipgeom_format::replay::Scene;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    mpsc, Arc,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CatalogSource {
    pub geometry: PathBuf,
    pub recording: PathBuf,
}

type CatalogCache = std::collections::HashMap<PathBuf, Arc<super::macro_io::MacroIoCatalog>>;

pub struct Request {
    pub catalog_source: Option<CatalogSource>,
    pub step: usize,
    pub workspace: PathBuf,
    pub manifest: PathBuf,
    pub attempt: String,
    pub frame: usize,
    pub kind: Kind,
    pub animate: bool,
    pub results: bool,
    pub reuse_frame: bool,
    pub three_d_budget: Option<usize>,
}

pub struct ResultAssets {
    pub clock_load: Option<super::clock_loader::ClockLoad>,
    pub clock_overlay: crate::replay::clock::ClockOverlay,
    pub maps: crate::replay::maps::ReplayMaps,
    pub analysis: crate::replay::analysis::ReplayAnalysis,
    pub tree: Result<Option<crate::clock_tree::ClockTreePanel>, String>,
}

pub struct FrameAssets {
    pub sampling: super::large_frame::SamplingSummary,
    pub macro_io: std::sync::Arc<super::macro_io::MacroIoCatalog>,
    pub clock_instances: std::sync::Arc<std::collections::HashSet<String>>,

    pub scene: Scene,
    pub three_d: Option<Result<crate::replay::scene3d::Scene3d, String>>,
    pub route_overlay: crate::replay::route::RouteOverlay,
    pub motion: Motion,
    pub reveal: Reveal,
    pub index: SceneIndex,
    pub logic: Option<crate::replay::logic::Logic>,
}

pub struct Prepared {
    pub frame: Option<FrameAssets>,
    pub results: Option<ResultAssets>,
    #[cfg(test)]
    pub timings_ms: [f64; 3],
}

pub struct Loaded {
    pub generation: u64,
    pub result: Result<Prepared, String>,
    #[cfg(test)]
    pub cache_hit: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PrefetchKey {
    catalog_source: Option<CatalogSource>,
    manifest: PathBuf,
    attempt: String,
    frame: usize,
    kind: Kind,
    animate: bool,
    results: bool,
    three_d_budget: Option<usize>,
}

impl Request {
    pub fn prefetch_key(&self) -> PrefetchKey {
        PrefetchKey {
            catalog_source: self.catalog_source.clone(),
            manifest: self.manifest.clone(),
            attempt: self.attempt.clone(),
            frame: self.frame,
            kind: self.kind,
            animate: self.animate,
            results: self.results,
            three_d_budget: self.three_d_budget,
        }
    }
}

enum Work {
    Load(u64, Request),
    Prefetch(u64, Request),
    Invalidate,
}

pub struct Loader {
    sender: mpsc::Sender<Work>,
    receiver: mpsc::Receiver<Loaded>,
    generation: Arc<AtomicU64>,
}

#[cfg(test)]
#[derive(Default)]
struct WorkerProbe {
    before_prefetch: Option<Box<dyn Fn(&dyn Fn() -> bool) + Send>>,
    prefetched: Option<mpsc::Sender<PrefetchKey>>,
    duplicate_prefetch: Option<Box<dyn Fn(&dyn Fn() -> bool) + Send>>,
}

impl Default for Loader {
    fn default() -> Self {
        Self::spawn(
            #[cfg(test)]
            WorkerProbe::default(),
        )
    }
}

impl Loader {
    fn spawn(#[cfg(test)] probe: WorkerProbe) -> Self {
        let (sender, requests) = mpsc::channel();
        let (replies, receiver) = mpsc::channel();
        let generation = Arc::new(AtomicU64::new(0));
        let current = generation.clone();
        std::thread::spawn(move || {
            run_worker(
                requests,
                replies,
                &current,
                #[cfg(test)]
                probe,
            )
        });
        Self {
            sender,
            receiver,
            generation,
        }
    }
}

fn run_worker(
    requests: mpsc::Receiver<Work>,
    replies: mpsc::Sender<Loaded>,
    current: &AtomicU64,
    #[cfg(test)] probe: WorkerProbe,
) {
    let mut catalogs = CatalogCache::new();
    let mut recordings = Vec::<(PathBuf, Recording)>::with_capacity(2);
    let mut prefetched: Option<(PrefetchKey, Prepared)> = None;
    while let Ok(first) = requests.recv() {
        let mut load = None;
        let mut prefetch = None;
        for work in std::iter::once(first).chain(requests.try_iter()) {
            match work {
                Work::Load(token, request) => load = Some((token, request)),
                Work::Prefetch(token, request) => prefetch = Some((token, request)),
                Work::Invalidate => {
                    prefetched = None;
                    prefetch = None;
                }
            }
        }
        let generation = current.load(Ordering::Acquire);
        let load = load.filter(|(token, _)| *token == generation);
        let speculative = load.is_none();
        let Some((token, request)) =
            load.or_else(|| prefetch.filter(|(token, _)| *token == generation))
        else {
            continue;
        };
        let alive = || current.load(Ordering::Acquire) == token;
        if !alive() {
            continue;
        }
        #[cfg(test)]
        if speculative {
            if let Some(before_prefetch) = &probe.before_prefetch {
                before_prefetch(&alive);
            }
        }
        let key = request.prefetch_key();
        if speculative && prefetched.as_ref().is_some_and(|(saved, _)| *saved == key) {
            #[cfg(test)]
            if let Some(duplicate) = &probe.duplicate_prefetch {
                duplicate(&alive);
            }
            continue;
        }
        let mut cache_hit = false;
        let result = (|| -> anyhow::Result<Prepared> {
            anyhow::ensure!(alive(), "Seek superseded");
            let record = cached_recording(&mut recordings, &request)?;
            record.check_current()?;
            if !speculative && prefetched.as_ref().is_some_and(|(saved, _)| *saved == key) {
                cache_hit = true;
                return Ok(prefetched.take().unwrap().1);
            }
            if speculative {
                prefetched = None;
            }
            prepare(record, &request, &alive, &mut catalogs)
        })();
        if !alive() {
            continue;
        }
        if speculative {
            if let Ok(prepared) = result {
                #[cfg(test)]
                if let Some(sender) = &probe.prefetched {
                    let _ = sender.send(key.clone());
                }
                prefetched = Some((key, prepared));
            }
        } else if replies
            .send(Loaded {
                generation: token,
                result: result.map_err(|error| error.to_string()),
                #[cfg(test)]
                cache_hit,
            })
            .is_err()
        {
            break;
        }
        #[cfg(not(test))]
        let _ = cache_hit;
    }
}

fn cached_recording<'a>(
    recordings: &'a mut Vec<(PathBuf, Recording)>,
    request: &Request,
) -> anyhow::Result<&'a mut Recording> {
    let item = if let Some(index) = recordings.iter().position(|(path, record)| {
        path == &request.manifest && record.manifest.attempt_id == request.attempt
    }) {
        recordings.remove(index)
    } else {
        let record = Recording::open(&request.workspace, &request.manifest)?;
        anyhow::ensure!(
            record.manifest.attempt_id == request.attempt,
            "Replay attempt changed"
        );
        if recordings.len() == 2 {
            recordings.remove(0);
        }
        (request.manifest.clone(), record)
    };
    recordings.push(item);
    Ok(&mut recordings.last_mut().unwrap().1)
}

fn prepare(
    record: &mut Recording,
    request: &Request,
    alive: &impl Fn() -> bool,
    catalogs: &mut CatalogCache,
) -> anyhow::Result<Prepared> {
    #[cfg(test)]
    let started = std::time::Instant::now();
    // Hydrate the shared object table and special-cell catalog from one verified open.
    if !request.reuse_frame && record.manifest.geometry_detail.as_deref() == Some("shared_geometry")
    {
        load_catalog(record, request, catalogs, alive)?;
    }
    let mut motion = Motion::default();
    let mut reveal = Reveal::default();
    if request.animate && request.kind != Kind::Hold {
        let first = match request.kind {
            Kind::Filler { first } => first,
            _ => request.frame,
        };
        if let Some(previous) = first.checked_sub(1) {
            record.seek_frame_if(previous, alive)?;
        } else {
            record.scene = Scene::default();
        }
        anyhow::ensure!(alive(), "Seek superseded");
        let before = record.scene.clone();
        record.seek_frame_if(request.frame, alive)?;
        match request.kind {
            Kind::Motion => {
                motion.begin(&before, &record.scene, &record.manifest.frames);
                if !motion.active() {
                    reveal.begin(&before, &record.scene, &record.manifest.frames);
                }
            }
            Kind::Reveal => reveal.begin(&before, &record.scene, &record.manifest.frames),
            Kind::Filler { .. } => {
                reveal.begin_filler(&before, &record.scene, &record.manifest.frames)
            }
            Kind::Hold => {}
        }
    } else {
        record.seek_frame_if(request.frame, alive)?;
    }
    anyhow::ensure!(alive(), "Seek superseded");
    #[cfg(test)]
    let reconstructed = std::time::Instant::now();
    let verification = record.cache_verified_geometry();
    let mut metadata3d = record.metadata3d.clone();
    let frame = if request.reuse_frame {
        None
    } else {
        Some(prepare_frame(
            record,
            request,
            alive,
            motion,
            reveal,
            &mut metadata3d,
            catalogs,
        )?)
    };
    #[cfg(test)]
    let geometry_ready = std::time::Instant::now();
    let results = request
        .results
        .then(|| -> anyhow::Result<_> {
            let mut maps =
                crate::replay::maps::ReplayMaps::from_record(record).unwrap_or_else(|error| {
                    let mut maps = crate::replay::maps::ReplayMaps::default();
                    maps.error = error.to_string();
                    maps
                });
            anyhow::ensure!(alive(), "Seek superseded");
            maps.preload(&alive);
            anyhow::ensure!(alive(), "Seek superseded");
            let mut analysis = crate::replay::analysis::ReplayAnalysis::open(record);
            analysis.resolve(&record.scene);
            analysis.resolve_routes(record);
            anyhow::ensure!(alive(), "Seek superseded");
            let mut clock_overlay = crate::replay::clock::ClockOverlay::default();
            let mut clock_load = None;
            let tree = record
                .clock_tree()
                .and_then(|tree| {
                    tree.map(|tree| {
                        let panel = crate::clock_tree::ClockTreePanel::from_snapshot(&tree)?;
                        if tree.stage() == Some(chipgeom_format::ClockTreeStage::Filler) {
                            clock_load = Some(super::clock_loader::ClockLoad::spawn(request, tree));
                        } else {
                            clock_overlay = crate::replay::clock::ClockOverlay::load(record, &tree);
                        }
                        Ok::<_, anyhow::Error>(panel)
                    })
                    .transpose()
                })
                .map_err(|error| error.to_string());
            Ok(ResultAssets {
                clock_load,
                clock_overlay,
                maps,
                analysis,
                tree,
            })
        })
        .transpose()?;
    anyhow::ensure!(alive(), "Seek superseded");
    drop(verification);
    record.metadata3d = metadata3d;
    #[cfg(test)]
    let assets = std::time::Instant::now();
    Ok(Prepared {
        frame,
        results,
        #[cfg(test)]
        timings_ms: [
            (reconstructed - started).as_secs_f64() * 1000.0,
            (geometry_ready - reconstructed).as_secs_f64() * 1000.0,
            (assets - geometry_ready).as_secs_f64() * 1000.0,
        ],
    })
}

fn load_catalog(
    record: &Recording,
    request: &Request,
    catalogs: &mut CatalogCache,
    alive: &impl Fn() -> bool,
) -> anyhow::Result<Arc<super::macro_io::MacroIoCatalog>> {
    let Some(source) = &request.catalog_source else {
        return Ok(record.macro_io_catalog(alive)?.unwrap_or_default());
    };
    if let Some(catalog) = catalogs.get(&source.geometry) {
        return Ok(Arc::clone(catalog));
    }
    let sibling;
    let donor = if source.recording == request.manifest {
        record
    } else {
        sibling = Recording::open(&request.workspace, &source.recording)?;
        &sibling
    };
    anyhow::ensure!(
        donor.final_geometry_path()?.as_ref() == Some(&source.geometry),
        "Replay geometry source changed"
    );
    let catalog = donor.load_macro_io_catalog(
        &source.geometry,
        alive,
        source.recording == request.manifest,
    )?;
    catalogs.insert(source.geometry.clone(), Arc::clone(&catalog));
    Ok(catalog)
}

fn prepare_frame(
    record: &Recording,
    request: &Request,
    alive: &impl Fn() -> bool,
    motion: Motion,
    reveal: Reveal,
    metadata3d: &mut Option<Arc<super::scene3d::Metadata>>,
    catalogs: &mut CatalogCache,
) -> anyhow::Result<FrameAssets> {
    let logic = super::logic::load(record)?;
    // Empty logical snapshots have no instances to render. Opening a sibling
    // physical database here would decode a later step's checkpoint for nothing.
    let macro_io = if logic.is_some()
        && record.scene.objects.is_empty()
        && record.scene.deleted.is_empty()
        && !motion.active()
        && !reveal.active()
        && request
            .catalog_source
            .as_ref()
            .is_some_and(|source| source.recording != request.manifest)
    {
        Arc::default()
    } else {
        load_catalog(record, request, catalogs, alive)?
    };
    let clock_instances = record.clock_driver_instances();
    let three_d = request.three_d_budget.map(|budget| {
        (|| -> anyhow::Result<_> {
            if metadata3d.is_none() {
                *metadata3d = Some(Arc::new(super::scene3d::Metadata::open(record, alive)?));
            }
            super::scene3d::Scene3d::build_with_details(
                &record.scene,
                &motion,
                &reveal,
                metadata3d.as_ref().unwrap().clone(),
                budget,
                &macro_io,
                clock_instances.clone(),
                alive,
            )
        })()
        .map_err(|error| error.to_string())
    });
    anyhow::ensure!(alive(), "Seek superseded");
    let scene = record.scene.clone();
    Ok(FrameAssets {
        sampling: record.sampling_summary(),
        macro_io,
        clock_instances,
        three_d,
        route_overlay: super::route::RouteOverlay::from_scene(&scene),
        index: SceneIndex::build(&scene, &motion),
        logic,
        scene,
        motion,
        reveal,
    })
}

impl Loader {
    pub fn submit(&self, request: Request) -> anyhow::Result<u64> {
        let token = self.generation.fetch_add(1, Ordering::AcqRel) + 1;
        self.sender
            .send(Work::Load(token, request))
            .map_err(|_| anyhow::anyhow!("Replay loader stopped"))?;
        Ok(token)
    }
    pub fn prefetch(&self, request: Request) {
        debug_assert!(!request.reuse_frame);
        let token = self.generation.load(Ordering::Acquire);
        let _ = self.sender.send(Work::Prefetch(token, request));
    }

    pub fn poll(&self) -> Result<Loaded, mpsc::TryRecvError> {
        self.receiver.try_recv()
    }
    pub fn cancel(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        let _ = self.sender.send(Work::Invalidate);
    }
}

impl Drop for Loader {
    fn drop(&mut self) {
        self.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::data::tests::Fixture;
    fn request(fixture: &Fixture) -> Request {
        Request {
            step: 0,
            catalog_source: None,
            workspace: fixture.0.clone(),
            manifest: fixture.0.join("attempts/a/manifest.json"),
            attempt: "a".into(),
            frame: 0,
            kind: Kind::Hold,
            animate: true,
            results: true,
            reuse_frame: false,
            three_d_budget: Some(250_000),
        }
    }

    #[test]
    fn direct_seek_inherits_nearest_snapshot_and_reuses_its_catalog() {
        use super::super::{
            data::{Catalog, Step},
            plan::StepPlan,
            playback::catalog_source,
        };
        let (shared, attempt, donor) =
            crate::replay::analysis::shared_scene_tests::shared_recording(Default::default());
        let source_path = attempt.join("manifest.json");
        let target = Fixture::new();
        let target_dir = shared.0.join("preplace");
        std::fs::create_dir(&target_dir).unwrap();
        for item in ["attempts", "manifest.json"] {
            std::fs::rename(target.0.join(item), target_dir.join(item)).unwrap();
        }
        let target_path = target_dir.join("attempts/a/manifest.json");
        let paths = [&source_path, &target_path, &source_path];
        let catalog = Catalog {
            schema: String::new(),
            workspace: shared.0.clone(),
            steps: paths
                .into_iter()
                .map(|path| Step {
                    manifest: Some(path.clone()),
                    name: String::new(),
                    reason: String::new(),
                    seconds: 1.,
                    metrics: vec![],
                    nodes: vec![],
                })
                .collect(),
        };
        let mut plans: Vec<_> = (0..3)
            .map(|_| StepPlan::unavailable(String::new()))
            .collect();
        plans[0].geometry_manifest = donor.final_geometry_path().unwrap();
        plans[2].geometry_manifest = Some(shared.0.join("later/geometry.manifest"));
        let source = catalog_source(&catalog, &plans, 1).unwrap();
        assert_eq!(Some(&source.geometry), plans[0].geometry_manifest.as_ref());
        plans[0].geometry_manifest = None;
        assert_eq!(
            catalog_source(&catalog, &plans, 1).unwrap().geometry,
            plans[2].geometry_manifest.clone().unwrap()
        );
        let loader = Loader::default();
        let seek = |frame| {
            loader
                .submit(Request {
                    step: 1,
                    frame,
                    workspace: shared.0.clone(),
                    manifest: target_path.clone(),
                    catalog_source: Some(source.clone()),
                    results: false,
                    three_d_budget: None,
                    ..request(&target)
                })
                .unwrap();
            loader
                .receiver
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap()
                .result
                .unwrap()
                .frame
                .unwrap()
        };
        let first = seek(0);
        assert!(first.macro_io.instances.contains_key("U1"));
        assert!(first.clock_instances.is_empty());
        assert!(Arc::ptr_eq(&first.macro_io, &seek(1).macro_io));
    }

    #[test]
    fn cross_step_prefetch_reuses_3d_and_results_and_rechecks_the_attempt() {
        let current = Fixture::new();
        let next = Fixture::new();
        let (sender, cached) = mpsc::channel();
        let loader = Loader::spawn(WorkerProbe {
            prefetched: Some(sender),
            ..Default::default()
        });
        let timeout = std::time::Duration::from_secs(5);
        let next_step = || Request {
            step: 1,
            ..request(&next)
        };

        loader.submit(request(&current)).unwrap();
        assert!(loader
            .receiver
            .recv_timeout(timeout)
            .unwrap()
            .result
            .is_ok());
        loader.prefetch(next_step());
        assert_eq!(
            cached.recv_timeout(timeout).unwrap(),
            next_step().prefetch_key()
        );

        // Loading the current step's completion must preserve the warmed opening.
        loader
            .submit(Request {
                frame: 2,
                ..request(&current)
            })
            .unwrap();
        assert!(loader
            .receiver
            .recv_timeout(timeout)
            .unwrap()
            .result
            .is_ok());
        loader.submit(next_step()).unwrap();
        let loaded = loader.receiver.recv_timeout(timeout).unwrap();
        assert!(loaded.cache_hit);
        let prepared = loaded.result.unwrap();
        assert!(prepared.results.is_some());
        let frame = prepared.frame.unwrap();
        assert_eq!(frame.scene.revision, Some(0));
        assert!(frame.three_d.unwrap().is_ok());

        loader.prefetch(next_step());
        cached.recv_timeout(timeout).unwrap();
        next.write(
            "manifest.json",
            serde_json::json!({"status":"complete","attempt_id":"b"}),
        );
        loader.submit(next_step()).unwrap();
        let stale = loader.receiver.recv_timeout(timeout).unwrap();
        assert!(!stale.cache_hit);
        assert!(stale.result.err().unwrap().contains("invalidated"));
    }

    #[test]
    fn foreground_load_can_take_the_warm_entry_after_duplicate_prefetch() {
        let fixture = Fixture::new();
        let timeout = std::time::Duration::from_secs(5);
        let (published, warm) = mpsc::channel();
        let (started, pending) = mpsc::channel();
        let loader = Loader::spawn(WorkerProbe {
            prefetched: Some(published),
            duplicate_prefetch: Some(Box::new(move |alive| {
                started.send(()).unwrap();
                let deadline = std::time::Instant::now() + timeout;
                while alive() && std::time::Instant::now() < deadline {
                    std::thread::yield_now();
                }
            })),
            ..Default::default()
        });
        loader.prefetch(request(&fixture));
        warm.recv_timeout(timeout).unwrap();
        loader.prefetch(request(&fixture));
        pending.recv_timeout(timeout).unwrap();
        let generation = loader.submit(request(&fixture)).unwrap();
        let loaded = loader.receiver.recv_timeout(timeout).unwrap();
        assert_eq!(loaded.generation, generation);
        assert!(loaded.cache_hit && loaded.result.is_ok());
    }

    #[test]
    fn foreground_submit_preempts_running_prefetch() {
        let foreground = Fixture::new();
        let background = Fixture::new();
        let (started, active) = mpsc::channel();
        let (done, cached) = mpsc::channel();
        let timeout = std::time::Duration::from_secs(5);
        let loader = Loader::spawn(WorkerProbe {
            before_prefetch: Some(Box::new(move |alive| {
                let deadline = std::time::Instant::now() + timeout;
                started.send(()).unwrap();
                while alive() && std::time::Instant::now() < deadline {
                    std::thread::yield_now();
                }
            })),
            prefetched: Some(done),
            ..Default::default()
        });
        loader.prefetch(request(&background));
        active.recv_timeout(timeout).unwrap();
        let generation = loader.submit(request(&foreground)).unwrap();
        let reply = loader
            .receiver
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap();
        assert_eq!(reply.generation, generation);
        assert!(reply.result.is_ok());
        assert!(cached.try_recv().is_err());
    }

    #[test]
    fn startup_propagates_reply_channel_disconnect() {
        use serde_json::json;
        let fixture = Fixture::new();
        std::fs::create_dir_all(fixture.0.join("home")).unwrap();
        fixture.write(
            "home/flow.json",
            json!({"steps":[{"name":"place","state":"Success"}]}),
        );
        fixture.write("catalog.json",json!({"schema":"ecos.replay.catalog.v1","workspace":fixture.0,
            "steps":[{"name":"place","seconds":100.0,"manifest":fixture.0.join("attempts/a/manifest.json"),"reason":"","metrics":[],"nodes":[]}]}));
        let mut app = crate::replay::ReplayApp::open(&fixture.0.join("catalog.json")).unwrap();
        app.loader.receiver = mpsc::channel().1;
        let error = app
            .prepare_for_launch(&fixture.0.join("progress.json"))
            .unwrap_err();
        assert_eq!(error.to_string(), "Replay loader exited unexpectedly");
        assert!(app.pending.is_none() && !app.playing);
    }
    #[test]
    fn animated_load_rejects_invalid_frame_and_stale_attempt_without_losing_worker() {
        let fixture = Fixture::new();
        let loader = Loader::default();
        let request = |frame| Request {
            step: 0,
            catalog_source: None,
            workspace: fixture.0.clone(),
            manifest: fixture.0.join("attempts/a/manifest.json"),
            attempt: "a".into(),
            frame,
            kind: Kind::Motion,
            animate: true,
            results: false,
            reuse_frame: false,
            three_d_budget: None,
        };
        let receive = || {
            loader
                .receiver
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap()
        };
        loader.submit(request(99)).unwrap();
        assert!(receive().result.is_err());
        loader.submit(request(1)).unwrap();
        assert_eq!(
            receive().result.unwrap().frame.unwrap().scene.revision,
            Some(1)
        );
        fixture.write(
            "manifest.json",
            serde_json::json!({
                "schema":"ecos.replay.v1", "status":"recording", "attempt_id":"b"
            }),
        );
        loader.submit(request(2)).unwrap();
        assert!(receive().result.is_err());
    }
    #[test]
    fn latest_seek_restores_exact_target_without_accepting_old_work() {
        let fixture = Fixture::new();
        let loader = Loader::default();
        let request = |frame| Request {
            step: 0,
            catalog_source: None,
            workspace: fixture.0.clone(),
            manifest: fixture.0.join("attempts/a/manifest.json"),
            attempt: "a".into(),
            frame,
            kind: Kind::Hold,
            animate: false,
            results: false,
            reuse_frame: false,
            three_d_budget: None,
        };
        loader.submit(request(2)).unwrap();
        let latest = loader.submit(request(0)).unwrap();
        loop {
            let reply = loader
                .receiver
                .recv_timeout(std::time::Duration::from_secs(5))
                .unwrap();
            if reply.generation == latest {
                let scene = reply.result.unwrap().frame.unwrap().scene;
                assert_eq!(scene.revision, Some(0));
                assert_eq!(scene.objects["inst:a"].bbox, [0, 0, 5, 5]);
                break;
            }
        }
    }

    #[test]
    fn logical_only_frame_defers_the_donor_until_objects_are_present() {
        use serde_json::json;
        let fixture = Fixture::new();
        fixture.write(
            "attempts/a/frames/0.json",
            json!({
                "sequence":0, "base_revision":-1, "checkpoint":true, "upsert":{}, "remove":[]
            }),
        );
        fixture.write(
            "attempts/a/logic.json",
            json!({
                "cell_count":1, "net_count":2, "cell_types":{}, "connections":[]
            }),
        );
        let mut recording = fixture.open();
        recording.manifest.frames[0].logical = Some("logic.json".into());
        let mut request = Request {
            catalog_source: Some(CatalogSource {
                geometry: fixture.0.join("missing/geometry.manifest"),
                recording: fixture.0.join("missing/manifest.json"),
            }),
            results: false,
            three_d_budget: None,
            ..request(&fixture)
        };
        let mut catalogs = CatalogCache::new();
        let frame = prepare(&mut recording, &request, &|| true, &mut catalogs)
            .unwrap()
            .frame
            .unwrap();
        assert!(frame.logic.is_some() && frame.scene.objects.is_empty());
        assert!(catalogs.is_empty());
        request.frame = 1;
        assert!(prepare(&mut recording, &request, &|| true, &mut catalogs).is_err());
    }
}
