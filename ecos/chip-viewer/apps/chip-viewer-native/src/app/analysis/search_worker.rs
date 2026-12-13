use super::*;
use chip_view_backend::BackendSession;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Condvar;

const SEARCH_DEBOUNCE: Duration = Duration::from_millis(180);
pub(super) const SEARCH_RESULT_LIMIT: usize = 1_000;

pub(super) struct SearchResult {
    pub(super) shape_ids: BTreeSet<ShapeId>,
    pub(super) truncated: bool,
    pub(super) error: Option<String>,
}

struct ScheduledSearch {
    query: String,
    mode: SearchMode,
    ready_at: Instant,
}

struct SearchRequest {
    generation: u64,
    query: String,
    mode: SearchMode,
    #[cfg(feature = "legacy-comparison")]
    legacy_db: Option<Arc<ChipViewDb>>,
    native_session: Option<Arc<BackendSession>>,
    native_mode: bool,
}

#[derive(Default)]
struct Mailbox {
    request: Option<SearchRequest>,
    result: Option<SearchResult>,
    stopped: bool,
}

#[derive(Default)]
struct Shared {
    generation: AtomicU64,
    mailbox: Mutex<Mailbox>,
    wake: Condvar,
}

pub(super) struct SearchWorker {
    shared: Arc<Shared>,
    thread: std::io::Result<thread::JoinHandle<()>>,
    scheduled: Option<ScheduledSearch>,
    awaiting_result: bool,
}

impl SearchWorker {
    pub(super) fn new() -> Self {
        Self::spawn(run_search)
    }

    fn spawn(
        search: impl Fn(&SearchRequest, &(dyn Fn() -> bool + Sync)) -> Option<SearchResult>
            + Send
            + 'static,
    ) -> Self {
        let shared = Arc::new(Shared::default());
        let worker = Arc::clone(&shared);
        let thread = thread::Builder::new()
            .name("chip-viewer-search".into())
            .spawn(move || loop {
                let request = {
                    let mailbox = worker.mailbox.lock().unwrap();
                    let mut mailbox = worker
                        .wake
                        .wait_while(mailbox, |mailbox| {
                            mailbox.request.is_none() && !mailbox.stopped
                        })
                        .unwrap();
                    if mailbox.stopped {
                        return;
                    }
                    mailbox.request.take().unwrap()
                };
                let generation = request.generation;
                let is_current = || worker.generation.load(Ordering::Acquire) == generation;
                if !is_current() {
                    continue;
                }
                let result = search(&request, &is_current);
                drop(request);
                let mut mailbox = worker.mailbox.lock().unwrap();
                if is_current() {
                    mailbox.result = result;
                }
            });
        Self {
            shared,
            thread,
            scheduled: None,
            awaiting_result: false,
        }
    }

    pub(super) fn schedule(&mut self, query: String, mode: SearchMode) {
        self.cancel();
        if !query.trim().is_empty() {
            self.scheduled = Some(ScheduledSearch {
                query,
                mode,
                ready_at: Instant::now() + SEARCH_DEBOUNCE,
            });
        }
    }

    pub(super) fn cancel(&mut self) {
        self.scheduled = None;
        self.awaiting_result = false;
        let mut mailbox = self.shared.mailbox.lock().unwrap();
        self.shared.generation.fetch_add(1, Ordering::AcqRel);
        let request = mailbox.request.take();
        let result = mailbox.result.take();
        drop(mailbox);
        drop((request, result));
    }

    pub(super) fn start_now(
        &mut self,
        #[cfg(feature = "legacy-comparison")] db: Option<&Arc<ChipViewDb>>,
        native_session: Option<&Arc<BackendSession>>,
        native_mode: bool,
    ) {
        let Some(ScheduledSearch { query, mode, .. }) = self.scheduled.take() else {
            return;
        };
        let request = SearchRequest {
            generation: self.shared.generation.load(Ordering::Acquire),
            query,
            mode,
            #[cfg(feature = "legacy-comparison")]
            legacy_db: db.filter(|_| !native_mode).cloned(),
            native_session: native_session.cloned(),
            native_mode,
        };
        self.shared.mailbox.lock().unwrap().request = Some(request);
        self.awaiting_result = true;
        self.shared.wake.notify_one();
    }

    pub(super) fn poll_start(
        &mut self,
        #[cfg(feature = "legacy-comparison")] db: Option<&Arc<ChipViewDb>>,
        native_session: Option<&Arc<BackendSession>>,
        native_mode: bool,
    ) {
        if self
            .scheduled
            .as_ref()
            .is_some_and(|search| Instant::now() >= search.ready_at)
        {
            self.start_now(
                #[cfg(feature = "legacy-comparison")]
                db,
                native_session,
                native_mode,
            );
        }
    }

    pub(super) fn is_pending(&self) -> bool {
        self.scheduled.is_some() || self.awaiting_result
    }

    pub(super) fn try_take(&mut self) -> Result<Option<SearchResult>, String> {
        if !self.awaiting_result {
            return Ok(None);
        }
        let error = match &self.thread {
            Err(error) => Some(format!("Failed to start search worker: {error}")),
            Ok(thread) if thread.is_finished() => Some("Search worker stopped unexpectedly".into()),
            Ok(_) => None,
        };
        if let Some(error) = error {
            self.cancel();
            return Err(error);
        }
        let result = self.shared.mailbox.lock().unwrap().result.take();
        if result.is_some() {
            self.awaiting_result = false;
        }
        Ok(result)
    }
}

impl Drop for SearchWorker {
    fn drop(&mut self) {
        self.cancel();
        self.shared.mailbox.lock().unwrap().stopped = true;
        self.shared.wake.notify_one();
    }
}

fn run_search(
    request: &SearchRequest,
    is_current: &(dyn Fn() -> bool + Sync),
) -> Option<SearchResult> {
    match Regex::new(&request.query) {
        Ok(pattern) => {
            if request.native_mode {
                let Some(session) = &request.native_session else {
                    return Some(SearchResult {
                        shape_ids: BTreeSet::new(),
                        truncated: false,
                        error: Some(format!(
                            "Native {} search session is unavailable",
                            request.mode.label().to_ascii_lowercase()
                        )),
                    });
                };
                let matches = |name: &str| pattern.is_match(name);
                let result = match request.mode {
                    SearchMode::All => {
                        session.search_all(SEARCH_RESULT_LIMIT, &matches, is_current)
                    }
                    SearchMode::Instance => {
                        session.search_instances(SEARCH_RESULT_LIMIT, &matches, is_current)
                    }
                    SearchMode::Net => return native_net_search(session, &pattern, is_current),
                    SearchMode::Pin => {
                        return native_pin_search(session, &request.query, &pattern, is_current);
                    }
                    SearchMode::Group => {
                        session.search_groups(SEARCH_RESULT_LIMIT, &matches, is_current)
                    }
                    SearchMode::Bus => {
                        session.search_buses(SEARCH_RESULT_LIMIT, &matches, is_current)
                    }
                };
                return is_current().then(|| match result {
                    Ok((ids, truncated)) => SearchResult {
                        shape_ids: ids.into_iter().collect(),
                        truncated,
                        error: None,
                    },
                    Err(error) => SearchResult {
                        shape_ids: BTreeSet::new(),
                        truncated: false,
                        error: Some(format!(
                            "Native {} search failed: {error}",
                            request.mode.label()
                        )),
                    },
                });
            }
            #[cfg(feature = "legacy-comparison")]
            {
                request
                    .mode
                    .query_shape_ids_bounded(request.legacy_db.as_deref()?, &pattern, &is_current)
                    .map(|bounded| SearchResult {
                        shape_ids: bounded.shape_ids.into_iter().collect(),
                        truncated: bounded.truncated,
                        error: None,
                    })
            }
            #[cfg(not(feature = "legacy-comparison"))]
            Some(SearchResult {
                shape_ids: BTreeSet::new(),
                truncated: false,
                error: Some("Native search session is unavailable".into()),
            })
        }
        Err(error) => Some(SearchResult {
            shape_ids: BTreeSet::new(),
            truncated: false,
            error: Some(format!("Invalid search pattern: {error}")),
        }),
    }
}

fn native_net_search(
    session: &BackendSession,
    pattern: &Regex,
    is_current: &(dyn Fn() -> bool + Sync),
) -> Option<SearchResult> {
    let result = session.search_nets(
        SEARCH_RESULT_LIMIT,
        &|name| pattern.is_match(name),
        is_current,
    );
    is_current().then(|| match result {
        Ok((ids, truncated)) => SearchResult {
            shape_ids: ids.into_iter().collect(),
            truncated,
            error: None,
        },
        Err(error) => SearchResult {
            shape_ids: BTreeSet::new(),
            truncated: false,
            error: Some(format!("Native net search failed: {error}")),
        },
    })
}

fn native_pin_search(
    session: &BackendSession,
    query: &str,
    pattern: &Regex,
    is_current: &(dyn Fn() -> bool + Sync),
) -> Option<SearchResult> {
    let parts = query.rsplit_once('/');
    let qualified = match parts {
        Some((instance, pin)) => match (Regex::new(instance), Regex::new(pin)) {
            (Ok(instance), Ok(pin)) => Some((instance, pin)),
            (Err(error), _) | (_, Err(error)) => {
                return Some(SearchResult {
                    shape_ids: BTreeSet::new(),
                    truncated: false,
                    error: Some(format!("Invalid search pattern: {error}")),
                });
            }
        },
        None => None,
    };
    let exact_instance = parts
        .and_then(|(instance, _)| instance.strip_prefix('^')?.strip_suffix('$'))
        .filter(|name| {
            !name.is_empty()
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        });
    let instance_matches = |instance: &str| match &qualified {
        Some((pattern, _)) => !instance.is_empty() && pattern.is_match(instance),
        None => true,
    };
    let matches = |instance: &str, pin_name: &str| match &qualified {
        Some((_, pin_pattern)) => !instance.is_empty() && pin_pattern.is_match(pin_name),
        None => pattern.is_match(pin_name),
    };
    let result = session.search_instance_pins(
        SEARCH_RESULT_LIMIT,
        exact_instance,
        &instance_matches,
        &matches,
        is_current,
    );
    is_current().then(|| match result {
        Ok((ids, truncated)) => SearchResult {
            shape_ids: ids.into_iter().collect(),
            truncated,
            error: None,
        },
        Err(error) => SearchResult {
            shape_ids: BTreeSet::new(),
            truncated: false,
            error: Some(error.to_string()),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn take_result(worker: &mut SearchWorker) -> SearchResult {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(result) = worker.try_take().unwrap() {
                return result;
            }
            assert!(Instant::now() < deadline, "search result timed out");
            thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn native_pin_search_matches_local_and_instance_qualified_names() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../crates/chip-view-backend/tests/fixtures");
        let session = BackendSession::open_lef_def(
            &[fixture
                .join("placed_pin.lef")
                .to_string_lossy()
                .into_owned()],
            &fixture.join("placed_pin.def").to_string_lossy(),
        )
        .unwrap();
        let local = native_pin_search(&session, "A", &Regex::new("A").unwrap(), &|| true).unwrap();
        assert_eq!(local.shape_ids.len(), 8);
        let qualified =
            native_pin_search(&session, "^U_E$/^A$", &Regex::new("A").unwrap(), &|| true).unwrap();
        let id = *qualified.shape_ids.first().unwrap();
        assert_eq!(qualified.shape_ids.len(), 1);
        assert!(local.shape_ids.contains(&id));
        assert_eq!(session.entity_detail(id).owner_name, "U_E/A");
        let regex = native_pin_search(&session, "^U_[EW]$/^A$", &Regex::new("A").unwrap(), &|| {
            true
        })
        .unwrap();
        assert_eq!(regex.shape_ids.len(), 2);
        assert!(regex.shape_ids.contains(&id));
        assert!(native_pin_search(&session, "A", &Regex::new("A").unwrap(), &|| false).is_none());
    }

    #[test]
    fn native_instance_search_mode_requires_the_native_session() {
        let mut worker = SearchWorker::new();
        worker.schedule("BUF_.*".into(), SearchMode::Instance);
        worker.start_now(
            #[cfg(feature = "legacy-comparison")]
            None,
            None,
            true,
        );
        let result = take_result(&mut worker);
        assert!(result.shape_ids.is_empty());
        assert_eq!(
            result.error.as_deref(),
            Some("Native instance search session is unavailable")
        );
    }

    #[test]
    fn native_net_search_mode_requires_the_native_session() {
        let mut worker = SearchWorker::new();
        worker.schedule("data.*".into(), SearchMode::Net);
        worker.start_now(
            #[cfg(feature = "legacy-comparison")]
            None,
            None,
            true,
        );
        let result = take_result(&mut worker);
        assert_eq!(
            result.error.as_deref(),
            Some("Native net search session is unavailable")
        );
    }

    #[test]
    fn native_group_search_uses_native_members_without_legacy_shapes() {
        let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../crates/chip-view-backend/tests/fixtures");
        let session = Arc::new(
            BackendSession::open_lef_def(
                &[fixture
                    .join("placed_pin.lef")
                    .to_string_lossy()
                    .into_owned()],
                &fixture.join("group_search.def").to_string_lossy(),
            )
            .unwrap(),
        );
        let mut worker = SearchWorker::new();
        worker.schedule("^pair$".into(), SearchMode::Group);
        worker.start_now(
            #[cfg(feature = "legacy-comparison")]
            None,
            Some(&session),
            true,
        );
        let result = take_result(&mut worker);
        assert!(result.error.is_none());
        assert!(!result.truncated);
        assert_eq!(result.shape_ids.len(), 4);
        assert!(result
            .shape_ids
            .iter()
            .all(|id| session.entity_detail(*id).found));
        worker.schedule("pair".into(), SearchMode::Group);
        worker.start_now(
            #[cfg(feature = "legacy-comparison")]
            None,
            None,
            true,
        );
        assert_eq!(
            take_result(&mut worker).error.as_deref(),
            Some("Native group search session is unavailable")
        );
    }

    #[test]
    fn native_bus_search_uses_the_session_without_a_legacy_database() {
        let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../crates/chip-view-backend/tests/fixtures");
        let session = Arc::new(
            BackendSession::open_lef_def(
                &[fixture
                    .join("placed_pin.lef")
                    .to_string_lossy()
                    .into_owned()],
                &fixture.join("bus_search.def").to_string_lossy(),
            )
            .unwrap(),
        );
        let mut worker = SearchWorker::new();
        worker.schedule("BUS".into(), SearchMode::Bus);
        worker.start_now(
            #[cfg(feature = "legacy-comparison")]
            None,
            Some(&session),
            true,
        );
        let result = take_result(&mut worker);
        assert!(result.error.is_none());
        assert!(result.shape_ids.is_empty());
        session
            .load_bus_metadata(
                session.revision(),
                fixture.join("bus_search.buses.txt").to_str().unwrap(),
            )
            .unwrap();
        worker.schedule("^EXPLICIT$".into(), SearchMode::Bus);
        worker.start_now(
            #[cfg(feature = "legacy-comparison")]
            None,
            Some(&session),
            true,
        );
        let result = take_result(&mut worker);
        assert!(result.error.is_none());
        assert_eq!(result.shape_ids.len(), 6);
        if let Some(path) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_BUS_V3") {
            let snapshot =
                Arc::new(BackendSession::open_replay_snapshot(path.to_str().unwrap()).unwrap());
            worker.schedule("^BUS$".into(), SearchMode::Bus);
            worker.start_now(
                #[cfg(feature = "legacy-comparison")]
                None,
                Some(&snapshot),
                true,
            );
            let result = take_result(&mut worker);
            assert!(result.error.is_none());
            assert_eq!(result.shape_ids.len(), 6);
        }
        worker.schedule("BUS".into(), SearchMode::Bus);
        worker.start_now(
            #[cfg(feature = "legacy-comparison")]
            None,
            None,
            true,
        );
        assert_eq!(
            take_result(&mut worker).error.as_deref(),
            Some("Native bus search session is unavailable")
        );
    }

    #[test]
    fn debounce_only_starts_latest_query_after_deadline() {
        let (sender, started) = mpsc::channel();
        let mut worker = SearchWorker::spawn(move |request, _| {
            sender.send(request.query.clone()).unwrap();
            Some(SearchResult {
                shape_ids: BTreeSet::new(),
                truncated: false,
                error: None,
            })
        });

        worker.schedule("old".into(), SearchMode::All);
        worker.schedule("latest".into(), SearchMode::All);
        let scheduled = worker.scheduled.as_mut().unwrap();
        scheduled.ready_at = Instant::now() + Duration::from_secs(60);
        worker.poll_start(
            #[cfg(feature = "legacy-comparison")]
            None,
            None,
            true,
        );
        assert!(worker.scheduled.is_some());
        assert!(worker.shared.mailbox.lock().unwrap().request.is_none());

        worker.scheduled.as_mut().unwrap().ready_at = Instant::now();
        worker.poll_start(
            #[cfg(feature = "legacy-comparison")]
            None,
            None,
            true,
        );
        assert_eq!(
            started.recv_timeout(Duration::from_secs(5)).unwrap(),
            "latest"
        );
        take_result(&mut worker);
    }

    #[test]
    fn latest_query_replaces_waiting_work_and_discards_active_result() {
        let (started_sender, started) = mpsc::channel();
        let (released, release) = mpsc::channel();
        let mut worker = SearchWorker::spawn(move |request, is_current| {
            started_sender.send(request.query.clone()).unwrap();
            let id = match request.query.as_str() {
                "active" => {
                    release.recv_timeout(Duration::from_secs(5)).unwrap();
                    assert!(!is_current());
                    1
                }
                "latest" => 3,
                _ => panic!("replaced search reached worker"),
            };
            Some(SearchResult {
                shape_ids: BTreeSet::from([id]),
                truncated: false,
                error: None,
            })
        });

        worker.schedule("active".into(), SearchMode::All);
        worker.start_now(
            #[cfg(feature = "legacy-comparison")]
            None,
            None,
            true,
        );
        assert_eq!(
            started.recv_timeout(Duration::from_secs(5)).unwrap(),
            "active"
        );
        for query in ["replaced", "latest"] {
            worker.schedule(query.into(), SearchMode::All);
            worker.start_now(
                #[cfg(feature = "legacy-comparison")]
                None,
                None,
                true,
            );
        }
        assert!(worker.is_pending());
        assert!(worker.try_take().unwrap().is_none());
        released.send(()).unwrap();
        assert_eq!(
            started.recv_timeout(Duration::from_secs(5)).unwrap(),
            "latest"
        );
        let result = take_result(&mut worker);
        assert_eq!(result.shape_ids, BTreeSet::from([3]));
        assert!(!worker.is_pending());
    }
}
