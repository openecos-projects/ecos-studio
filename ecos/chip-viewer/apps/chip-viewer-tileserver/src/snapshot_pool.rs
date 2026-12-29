use crate::{visibility::ObjectVisibility, ApiError};
use chip_view_db::{ChipViewDb, LayerSummary, SnapshotStats};
use chipgeom_reader::{read_manifest, validate_manifest_paths_only, GeometryReadError};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Condvar, Mutex, Weak,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime},
};

const MAX_MANIFEST_BYTES: u64 = 256 * 1024;

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub(crate) struct Fingerprint {
    path: PathBuf,
    modified: SystemTime,
    size: u64,
}

pub struct SnapshotEntry {
    pub db: ChipViewDb,
    pub stats: SnapshotStats,
    pub(crate) visibility: ObjectVisibility,
    pub layers: Vec<LayerSummary>,
    pub(crate) fingerprint: Fingerprint,
    view_warming: AtomicBool,
    layer_positions: HashMap<u16, usize>,
    layer_warming: Mutex<HashSet<u16>>,
    storage_root: Arc<Path>,
}

impl SnapshotEntry {
    pub fn layer(&self, id: u16) -> Option<(usize, &LayerSummary)> {
        let &position = self.layer_positions.get(&id)?;
        Some((position, &self.layers[position]))
    }

    pub fn is_layer_spatial_ready(&self, id: u16) -> bool {
        self.db.is_layer_spatial_ready(id)
    }

    pub(crate) fn check_sidecar(&self, path: &Path) -> Result<PathBuf, ApiError> {
        contained_file(&self.storage_root, path)
    }
}

pub struct SnapshotPool {
    root: Arc<Path>,
    max_open: usize,
    idle_ttl: Duration,
    state: Mutex<PoolState>,
    jobs: Option<mpsc::SyncSender<IndexJob>>,
    index_workers: Vec<JoinHandle<()>>,
}

#[derive(Default)]
struct PoolState {
    open: HashMap<Fingerprint, (Arc<SnapshotEntry>, Instant)>,
    active: HashMap<Fingerprint, Weak<SnapshotEntry>>,
    opening: HashMap<Fingerprint, Arc<OpenSlot>>,
}

#[derive(Default)]
struct OpenSlot {
    result: Mutex<Option<Result<Arc<SnapshotEntry>, ApiError>>>,
    ready: Condvar,
}

enum IndexJob {
    Layer(Weak<SnapshotEntry>, u16),
    View(Weak<SnapshotEntry>),
}

impl IndexJob {
    fn run(self) {
        // A failed build must release its warming flag and leave the worker available.
        match self {
            Self::Layer(entry, id) => {
                if let Some(entry) = entry.upgrade() {
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        entry.db.prewarm_layer_spatial_index(id);
                    }));
                    entry.layer_warming.lock().unwrap().remove(&id);
                }
            }
            Self::View(entry) => {
                if let Some(entry) = entry.upgrade() {
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        entry.db.prewarm_view_tiles();
                    }));
                    entry.view_warming.store(false, Ordering::Release);
                }
            }
        }
    }
}

impl SnapshotPool {
    pub fn new(
        root: &Path,
        max_open: usize,
        idle_ttl: Duration,
        workers: usize,
    ) -> anyhow::Result<Self> {
        let root = root.canonicalize()?;
        anyhow::ensure!(
            root.is_dir() && max_open > 0 && workers > 0,
            "invalid snapshot pool configuration"
        );
        let (sender, receiver) = mpsc::sync_channel::<IndexJob>(workers.saturating_mul(8));
        let receiver = Arc::new(Mutex::new(receiver));
        let mut index_workers = Vec::new();
        for index in 0..workers {
            let receiver = Arc::clone(&receiver);
            index_workers.push(
                thread::Builder::new()
                    .name(format!("tile-index-{index}"))
                    .spawn(move || {
                        lower_priority();
                        loop {
                            let job = receiver.lock().unwrap().recv();
                            let Ok(job) = job else { break };
                            job.run();
                        }
                    })?,
            );
        }
        Ok(Self {
            root: root.into(),
            max_open,
            idle_ttl,
            state: Mutex::default(),
            jobs: Some(sender),
            index_workers,
        })
    }

    pub fn resolve_manifest(&self, relative: &str) -> Result<PathBuf, ApiError> {
        let path = relative_path(relative)?;
        if path
            .file_name()
            .is_none_or(|name| name != "geometry.manifest")
            || relative.ends_with('/')
        {
            return Err(ApiError::bad("manifest must name geometry.manifest"));
        }
        let canonical = contained_file(&self.root, &self.root.join(path))?;
        if canonical
            .file_name()
            .is_none_or(|name| name != "geometry.manifest")
        {
            return Err(ApiError::bad("manifest must name geometry.manifest"));
        }
        Ok(canonical)
    }

    pub fn get(&self, relative: &str) -> Result<Arc<SnapshotEntry>, ApiError> {
        let path = self.resolve_manifest(relative)?;
        let metadata = fs::metadata(&path).map_err(path_error)?;
        if metadata.len() > MAX_MANIFEST_BYTES {
            return Err(ApiError::bad("manifest exceeds size limit"));
        }
        let key = Fingerprint {
            path,
            modified: metadata.modified().map_err(path_error)?,
            size: metadata.len(),
        };
        let (slot, leader) = {
            let mut state = self.state.lock().unwrap();
            self.prune(&mut state);
            if let Some((entry, used)) = state.open.get_mut(&key) {
                *used = Instant::now();
                return Ok(Arc::clone(entry));
            }
            if let Some(entry) = state.active.get(&key).and_then(Weak::upgrade) {
                self.retain(&mut state, key, Arc::clone(&entry));
                return Ok(entry);
            }
            if let Some(slot) = state.opening.get(&key) {
                (Arc::clone(slot), false)
            } else {
                let slot = Arc::new(OpenSlot::default());
                state.opening.insert(key.clone(), Arc::clone(&slot));
                (slot, true)
            }
        };
        if !leader {
            let result = slot
                .ready
                .wait_while(slot.result.lock().unwrap(), |result| result.is_none())
                .unwrap();
            return result.as_ref().unwrap().clone();
        }

        let opened = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.open(&key)))
            .unwrap_or_else(|_| Err(ApiError::internal()));
        if let Ok(entry) = &opened {
            self.trigger_view_prewarm(entry);
        }

        let mut state = self.state.lock().unwrap();
        if let Ok(entry) = &opened {
            state.active.insert(key.clone(), Arc::downgrade(entry));
            self.retain(&mut state, key.clone(), Arc::clone(entry));
        }
        *slot.result.lock().unwrap() = Some(opened.clone());
        state.opening.remove(&key);
        slot.ready.notify_all();
        opened
    }

    fn open(&self, key: &Fingerprint) -> Result<Arc<SnapshotEntry>, ApiError> {
        // Check declared paths even in incomplete manifests, before schema diagnostics.
        validate_manifest_paths_only(&key.path).map_err(snapshot_error)?;
        let manifest = read_manifest(&key.path).map_err(snapshot_error)?;
        if manifest.clock_tree_unsafe_path.is_some() {
            return Err(ApiError::new(403, "snapshot path escapes storage"));
        }
        for path in manifest.side_files() {
            contained_file(&self.root, path)?;
        }
        let db = ChipViewDb::open(&key.path).map_err(snapshot_error)?;
        let metadata = fs::metadata(&key.path).map_err(path_error)?;
        if metadata.modified().map_err(path_error)? != key.modified || metadata.len() != key.size {
            return Err(ApiError::new(503, "snapshot publication in progress"));
        }
        let stats = db.stats();
        let mut layers = db.layer_summaries();
        let live_ids: HashSet<_> = layers.iter().map(|layer| layer.layer_id).collect();
        layers.extend(
            db.layer_catalog()
                .into_iter()
                .filter(|layer| !live_ids.contains(&layer.layer_id)),
        );
        layers.sort_by_key(|layer| (layer.order, layer.layer_id));
        layers.dedup_by_key(|layer| layer.layer_id);
        let layer_positions = layers
            .iter()
            .enumerate()
            .map(|(i, layer)| (layer.layer_id, i))
            .collect();
        let visibility = ObjectVisibility::new(&db);
        Ok(Arc::new(SnapshotEntry {
            db,
            visibility,
            stats,
            layers,
            fingerprint: key.clone(),
            layer_positions,
            view_warming: AtomicBool::new(false),
            layer_warming: Mutex::default(),
            storage_root: Arc::clone(&self.root),
        }))
    }

    fn retain(&self, state: &mut PoolState, key: Fingerprint, entry: Arc<SnapshotEntry>) {
        while state.open.len() >= self.max_open {
            let oldest = state
                .open
                .iter()
                .min_by_key(|(_, (_, used))| *used)
                .map(|(key, _)| key.clone())
                .unwrap();
            state.open.remove(&oldest);
        }
        state.open.insert(key, (entry, Instant::now()));
    }

    fn prune(&self, state: &mut PoolState) {
        state
            .open
            .retain(|_, (_, used)| used.elapsed() < self.idle_ttl);
        state.active.retain(|_, entry| entry.strong_count() > 0);
    }

    pub fn open_count(&self) -> usize {
        let mut state = self.state.lock().unwrap();
        self.prune(&mut state);
        state.open.len()
    }

    pub(crate) fn trigger_view_prewarm(&self, entry: &Arc<SnapshotEntry>) {
        if !entry.db.needs_view_tiles_prewarm() || entry.view_warming.swap(true, Ordering::AcqRel) {
            return;
        }
        if self
            .jobs
            .as_ref()
            .unwrap()
            .try_send(IndexJob::View(Arc::downgrade(entry)))
            .is_err()
        {
            entry.view_warming.store(false, Ordering::Release);
        }
    }

    pub fn trigger_layer_spatial_prewarm(&self, entry: &Arc<SnapshotEntry>, id: u16) {
        let mut warming = entry.layer_warming.lock().unwrap();
        if entry.layer(id).is_none() || entry.is_layer_spatial_ready(id) || !warming.insert(id) {
            return;
        }
        if self
            .jobs
            .as_ref()
            .unwrap()
            .try_send(IndexJob::Layer(Arc::downgrade(entry), id))
            .is_err()
        {
            warming.remove(&id);
        }
    }
}

impl Drop for SnapshotPool {
    fn drop(&mut self) {
        self.jobs.take();
        self.state.get_mut().unwrap().open.clear();
        for worker in self.index_workers.drain(..) {
            let _ = worker.join();
        }
    }
}

#[cfg(target_os = "linux")]
fn lower_priority() {
    extern "C" {
        fn nice(increment: std::ffi::c_int) -> std::ffi::c_int;
    }
    // SAFETY: nice takes a signed increment and only changes this Linux thread's priority.
    unsafe {
        nice(10);
    }
}

#[cfg(not(target_os = "linux"))]
fn lower_priority() {}

fn relative_path(value: &str) -> Result<&Path, ApiError> {
    let path = Path::new(value);
    if value.is_empty()
        || value.chars().any(char::is_control)
        || value.contains('\\')
        || !path
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err(ApiError::new(403, "path must be relative to storage"));
    }
    Ok(path)
}

fn snapshot_error(error: anyhow::Error) -> ApiError {
    match error.downcast_ref::<GeometryReadError>() {
        Some(GeometryReadError::UnsafePath { .. }) => {
            ApiError::new(403, "snapshot path escapes storage")
        }
        Some(GeometryReadError::MissingManifestKey(_)) => {
            ApiError::new(404, "snapshot file not found")
        }
        _ => match error.downcast::<io::Error>() {
            Ok(error) => path_error(error),
            Err(_) => ApiError::new(422, "invalid geometry snapshot"),
        },
    }
}

fn path_error(error: io::Error) -> ApiError {
    match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => {
            ApiError::new(404, "snapshot file not found")
        }
        io::ErrorKind::PermissionDenied => ApiError::new(403, "snapshot access denied"),
        _ => ApiError::internal(),
    }
}

fn contained_file(root: &Path, path: &Path) -> Result<PathBuf, ApiError> {
    let canonical = path.canonicalize().map_err(path_error)?;
    if !canonical.starts_with(root) {
        return Err(ApiError::new(403, "snapshot path escapes storage"));
    }
    if !fs::metadata(&canonical).map_err(path_error)?.is_file() {
        return Err(ApiError::new(404, "snapshot file not found"));
    }
    Ok(canonical)
}
