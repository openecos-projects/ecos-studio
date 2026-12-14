mod geometry;

use geometry::{Change, DiffResult, LayerKey, QueryLayers};

use super::*;

const ADDED: egui::Color32 = egui::Color32::from_rgb(34, 197, 94);
const REMOVED: egui::Color32 = egui::Color32::from_rgb(239, 68, 68);

struct Baseline {
    db: Arc<ChipViewDb>,
    layers: QueryLayers,
    bounds: Option<Rect32>,
}

struct BaselineLoad {
    path: PathBuf,
    cleared: bool,
    receiver: Receiver<Result<Baseline, String>>,
}

#[derive(Clone, PartialEq, Eq)]
struct FilterKey {
    visible: Vec<LayerId>,
    solo: Option<LayerKey>,
    snapshot_epoch: u64,
    baseline_epoch: u64,
    hide_added: bool,
    hide_removed: bool,
}

#[derive(Clone, PartialEq, Eq)]
struct QueryKey {
    viewport: Rect32,
    filter: FilterKey,
}

fn padded(view: Rect32) -> Rect32 {
    fn axis(lo: i32, hi: i32) -> (i32, i32) {
        let (lo, hi) = (i64::from(lo), i64::from(hi));
        let grid = ((hi - lo) / 8).max(1);
        let clamp = |x: i64| x.clamp(i32::MIN.into(), i32::MAX.into()) as i32;
        (
            clamp((lo.div_euclid(grid) - 1) * grid),
            clamp((hi.div_euclid(grid) + 2) * grid),
        )
    }
    let (lx, hx) = axis(view.lx, view.hx);
    let (ly, hy) = axis(view.ly, view.hy);
    Rect32 { lx, hx, ly, hy }
}

impl QueryKey {
    fn covers(&self, viewport: Rect32, filter: &FilterKey) -> bool {
        let r = self.viewport;
        // Requery after substantial zoom-in. A large, truncated cached query
        // may have omitted geometry inside the smaller viewport.
        let comparable = |a: i32, b: i32, c: i32, d: i32| {
            i64::from(b) - i64::from(a) <= (i64::from(d) - i64::from(c)).max(4) * 2
        };
        comparable(r.lx, r.hx, viewport.lx, viewport.hx)
            && comparable(r.ly, r.hy, viewport.ly, viewport.hy)
            && &self.filter == filter
            && r.lx <= viewport.lx
            && r.ly <= viewport.ly
            && r.hx >= viewport.hx
            && r.hy >= viewport.hy
    }
}

type DiffJob = Box<dyn FnOnce() + Send>;

pub(super) enum ComparisonUpdate {
    Loading,
    Cleared,
}

#[derive(Default)]
pub(in crate::app) struct LayoutDiff {
    baseline: Option<Baseline>,
    loading: Option<BaselineLoad>,
    cancelled_load: bool,
    path_input: String,
    error: Option<String>,
    baseline_epoch: u64,
    enabled: bool,
    hide_added: bool,
    hide_removed: bool,
    dim_unchanged: bool,
    solo: Option<LayerKey>,
    jobs: Option<mpsc::SyncSender<DiffJob>>,
    debounce: Option<(QueryKey, Instant)>,
    worker: Option<Receiver<(QueryKey, DiffResult)>>,
    cache: Option<(QueryKey, DiffResult)>,
    jump_filter: Option<FilterKey>,
    jumps: Vec<Rect32>,
    jump_index: usize,
}

impl LayoutDiff {
    pub(in crate::app) fn active(&self) -> bool {
        self.enabled && self.baseline.is_some()
    }

    pub(in crate::app) fn is_loading(&self) -> bool {
        self.loading
            .as_ref()
            .is_some_and(|pending| !pending.cleared)
    }

    pub(super) fn matches_manifest(&self, path: &Path) -> bool {
        self.active()
            && self
                .baseline
                .as_ref()
                .is_some_and(|b| b.db.snapshot().manifest().path == path)
    }

    pub(super) fn baseline_bounds(&self) -> Option<Rect32> {
        self.baseline.as_ref().and_then(|baseline| baseline.bounds)
    }

    pub(super) fn set_manifest(
        &mut self,
        path: Option<PathBuf>,
        ctx: &egui::Context,
    ) -> Result<ComparisonUpdate, String> {
        self.error = None;
        let Some(path) = path else {
            if let Some(pending) = &mut self.loading {
                self.cancelled_load |= !pending.cleared;
                pending.cleared = true;
            }
            self.baseline = None;
            self.path_input.clear();
            self.enabled = false;
            self.clear_viewport();
            return Ok(ComparisonUpdate::Cleared);
        };
        if self.loading.is_some() {
            let error = "A comparison snapshot is already loading".to_owned();
            self.error = Some(error.clone());
            return Err(error);
        }
        self.path_input = path.to_string_lossy().into_owned();
        let load_path = path.clone();
        let (sender, receiver) = mpsc::channel();
        let ctx = ctx.clone();
        thread::Builder::new()
            .name("chip-viewer-baseline".into())
            .spawn(move || {
                let result = ChipViewDb::open_allow_empty_view(&load_path)
                    .map(|db| {
                        let layers = query_layers(
                            &db,
                            db.layer_catalog()
                                .iter()
                                .map(|layer| (layer.layer_id, layer.name.as_str())),
                        );
                        Baseline {
                            bounds: db.stats().bbox,
                            db: Arc::new(db),
                            layers,
                        }
                    })
                    .map_err(|err| format!("{}: {err}", load_path.display()));
                let _ = sender.send(result);
                ctx.request_repaint();
            })
            .map_err(|err| {
                let error = format!("Could not start comparison loader: {err}");
                self.error = Some(error.clone());
                error
            })?;
        self.loading = Some(BaselineLoad {
            path,
            cleared: false,
            receiver,
        });
        Ok(ComparisonUpdate::Loading)
    }

    fn clear_viewport(&mut self) {
        self.baseline_epoch += 1;
        self.cache = None;
        self.solo = None;
        self.jumps.clear();
    }

    fn poll_load(&mut self, current: &ChipViewDb) -> Option<Result<(), String>> {
        if std::mem::take(&mut self.cancelled_load) {
            return Some(Err("Comparison load cleared".into()));
        }
        let pending = self.loading.as_ref()?;
        let result = match pending.receiver.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => return None,
            Err(mpsc::TryRecvError::Disconnected) => Err("Comparison loader stopped".into()),
        };
        let pending = self.loading.take().expect("pending comparison load");
        if pending.cleared {
            return None;
        }
        let result = result.and_then(|baseline| {
            if !compatible_units(&baseline.db, current) {
                return Err(format!(
                    "{} uses a different DBU per micron",
                    pending.path.display()
                ));
            }
            self.clear_viewport();
            self.baseline = Some(baseline);
            self.enabled = true;
            Ok(())
        });
        self.error = result.as_ref().err().cloned();
        Some(result)
    }

    fn sync_filters(
        &mut self,
        layers: &[LayerUiState],
        db: &ChipViewDb,
        snapshot_epoch: u64,
    ) -> FilterKey {
        let catalog: BTreeMap<_, _> = layers
            .iter()
            .map(|layer| (layer.layer_id, layer.visible))
            .collect();
        let visible = catalog
            .iter()
            .filter_map(|(&id, &visible)| visible.then_some(id))
            .chain(db.live_layer_ids().filter(|id| !catalog.contains_key(id)))
            .collect();
        let filter = FilterKey {
            visible,
            solo: self.solo.clone(),
            snapshot_epoch,
            baseline_epoch: self.baseline_epoch,
            hide_added: self.hide_added,
            hide_removed: self.hide_removed,
        };
        if self.jump_filter.as_ref() != Some(&filter) {
            self.jumps.clear();
            self.jump_filter = Some(filter.clone());
        }
        filter
    }

    fn sidebar_result(&self, filter: &FilterKey) -> Option<&DiffResult> {
        let (key, result) = self.cache.as_ref()?;
        (&key.filter == filter).then_some(result)
    }

    fn advance_jump(&mut self, first: bool, filter: &FilterKey) -> Option<Rect32> {
        if first || self.jumps.is_empty() {
            self.jumps = self
                .sidebar_result(filter)?
                .shapes
                .iter()
                .filter_map(|shape| match shape.change {
                    Change::Added if !filter.hide_added => Some(shape.bbox),
                    Change::Removed if !filter.hide_removed => Some(shape.bbox),
                    Change::Added | Change::Removed | Change::Unchanged => None,
                })
                .collect();
            self.jump_index = 0;
        } else {
            self.jump_index = (self.jump_index + 1) % self.jumps.len();
        }
        self.jumps.get(self.jump_index).copied()
    }

    fn update_cache(
        &mut self,
        db: &Arc<ChipViewDb>,
        layers: &[LayerUiState],
        viewport: Rect32,
        snapshot_epoch: u64,
        ctx: &egui::Context,
    ) -> Option<&DiffResult> {
        let key = QueryKey {
            viewport: padded(viewport),
            filter: self.sync_filters(layers, db, snapshot_epoch),
        };
        if let Some(worker) = &self.worker {
            match worker.try_recv() {
                Ok(result) => {
                    self.worker = None;
                    if result.0.covers(viewport, &key.filter) {
                        self.cache = Some(result);
                    }
                }
                Err(mpsc::TryRecvError::Empty) => {}
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.worker = None;
                    self.enabled = false;
                    self.error = Some("Comparison worker stopped".into());
                }
            }
        }
        let baseline = self.baseline.as_ref()?;
        if !self.enabled {
            return None;
        }
        if self
            .cache
            .as_ref()
            .is_some_and(|(cached, _)| cached.covers(viewport, &key.filter))
        {
            return self.cache.as_ref().map(|(_, result)| result);
        }
        if self.worker.is_none() {
            let now = Instant::now();
            if self
                .debounce
                .as_ref()
                .is_none_or(|(pending, _)| !pending.covers(viewport, &key.filter))
            {
                self.debounce = Some((key.clone(), now));
            }
            let delay = Duration::from_millis(35);
            if let Some((_, since)) = &self.debounce {
                if let Some(remaining) = delay.checked_sub(since.elapsed()) {
                    ctx.request_repaint_after(remaining);
                    return self.sidebar_result(&key.filter);
                }
            }
            self.debounce = None;
            if self.jobs.is_none() {
                let (jobs, rx) = mpsc::sync_channel::<DiffJob>(1);
                match thread::Builder::new()
                    .name("chip-viewer-diff".into())
                    .spawn(move || {
                        while let Ok(job) = rx.recv() {
                            job();
                        }
                    }) {
                    Ok(_) => self.jobs = Some(jobs),
                    Err(err) => {
                        self.error = Some(err.to_string());
                        self.enabled = false;
                        return None;
                    }
                }
            }
            let current_layers = query_layers(
                db,
                layers
                    .iter()
                    .map(|layer| (layer.layer_id, layer.name.as_str())),
            );
            let (current_layers, baseline_layers) = geometry::match_layers(
                current_layers,
                &baseline.layers,
                &key.filter.visible,
                key.filter.solo.as_ref(),
            );
            let current = Arc::clone(db);
            let baseline = Arc::clone(&baseline.db);
            let ctx = ctx.clone();
            let (sender, receiver) = mpsc::channel();
            let job_key = key.clone();
            let job = Box::new(move || {
                let key = job_key;
                let result = geometry::compare(
                    &current,
                    &baseline,
                    &current_layers,
                    &baseline_layers,
                    key.viewport,
                );
                let _ = sender.send((key, result));
                ctx.request_repaint();
            });
            if self.jobs.as_ref()?.send(job).is_ok() {
                self.worker = Some(receiver);
            } else {
                self.enabled = false;
                self.error = Some("Comparison worker stopped".into());
            }
        }
        self.sidebar_result(&key.filter)
    }
}

fn query_layers<'a>(
    db: &ChipViewDb,
    catalog: impl IntoIterator<Item = (LayerId, &'a str)>,
) -> QueryLayers {
    let mut catalogued = BTreeSet::new();
    let mut layers: QueryLayers = catalog
        .into_iter()
        .map(|(id, name)| {
            catalogued.insert(id);
            (LayerKey::new(id, name), id)
        })
        .collect();
    layers.extend(
        db.live_layer_ids()
            .filter(|id| !catalogued.contains(id))
            .map(|id| (LayerKey::Index(id), id)),
    );
    layers
}

fn compatible_units(baseline: &ChipViewDb, current: &ChipViewDb) -> bool {
    baseline
        .snapshot()
        .manifest()
        .dbu_per_micron
        .zip(current.snapshot().manifest().dbu_per_micron)
        .is_none_or(|(baseline, current)| baseline == current || baseline == 0 || current == 0)
}

impl ChipViewerApp {
    pub(crate) fn with_compare_manifest(mut self, manifest: Option<PathBuf>) -> Self {
        self.compare_manifest = manifest;
        self
    }

    pub(in crate::app) fn start_cli_comparison(&mut self, ctx: &egui::Context) {
        let ViewerState::Loaded(viewer) = &mut self.state else {
            return;
        };
        if let Some(manifest) = self.compare_manifest.take() {
            let _ = viewer.layout_diff.set_manifest(Some(manifest), ctx);
        }
    }
}

impl LoadedViewer {
    pub(in crate::app) fn poll_diff(&mut self, ctx: &egui::Context) -> Option<Result<(), String>> {
        let result = self.layout_diff.poll_load(&self.db)?;
        if result.is_ok() {
            self.switch_to_2d_mode();
        }
        ctx.request_repaint();
        Some(result)
    }

    pub(in crate::app) fn diff_badge(&self, ui: &mut egui::Ui) {
        if self.layout_diff.active() {
            ui.label(
                egui::RichText::new("Layout diff")
                    .strong()
                    .color(ecos_accent()),
            );
        }
    }

    pub(in crate::app) fn invalidate_diff_snapshot(&mut self) {
        self.layout_diff.cache = None;
        self.layout_diff.jumps.clear();
        if let Some(baseline) = &self.layout_diff.baseline {
            if !compatible_units(&baseline.db, &self.db) {
                self.layout_diff.baseline = None;
                self.layout_diff.enabled = false;
                self.layout_diff.clear_viewport();
                self.layout_diff.error =
                    Some("Baseline and current snapshot use different DBU per micron".into());
            }
        }
    }

    pub(super) fn diff_section(&mut self, ui: &mut egui::Ui) {
        if let Some(bbox) =
            self.layout_diff
                .controls(ui, &self.db, &self.layers, self.snapshot_epoch)
        {
            self.switch_to_2d_mode();
            self.pending_focus = Some(PendingFocus {
                bbox,
                select_shape_id: None,
                transition: FocusTransition::AnimatedWithHistory,
            });
        }
    }

    pub(in crate::app) fn dims_layout_geometry(&self) -> bool {
        self.layout_diff.active() && self.layout_diff.dim_unchanged
    }

    pub(super) fn paint_diff_dimming(&self, painter: &egui::Painter, canvas: egui::Rect) {
        if self.dims_layout_geometry() {
            painter.rect_filled(canvas, 0.0, ecos_canvas().gamma_multiply(0.65));
        }
    }

    pub(super) fn paint_layout_diff(
        &mut self,
        ui: &egui::Ui,
        painter: &egui::Painter,
        canvas: egui::Rect,
        world: Rect32,
        viewport: Rect32,
    ) {
        let diff = &mut self.layout_diff;
        if !diff.active() {
            return;
        }
        let (hide_added, hide_removed) = (diff.hide_added, diff.hide_removed);
        let Some(result) = diff.update_cache(
            &self.db,
            &self.layers,
            viewport,
            self.snapshot_epoch,
            ui.ctx(),
        ) else {
            return;
        };
        for shape in &result.shapes {
            let color = match shape.change {
                Change::Added if !hide_added => ADDED,
                Change::Removed if !hide_removed => REMOVED,
                Change::Added | Change::Removed | Change::Unchanged => continue,
            };
            let primitive =
                shape_overlay_primitive(shape.geometry, world, canvas, self.zoom, self.pan);
            let fill = color.gamma_multiply(0.36);
            let stroke = egui::Stroke::new(1.0, color);
            match primitive {
                ScreenShapePrimitive::Rect(rect) => {
                    painter.rect(
                        rect.intersect(canvas.expand(2.0)),
                        0.0,
                        fill,
                        stroke,
                        egui::StrokeKind::Middle,
                    );
                }
                ScreenShapePrimitive::Line { begin, end, width } => {
                    painter
                        .line_segment([begin, end], egui::Stroke::new(width.max(1.0) + 2.0, color));
                    painter.line_segment([begin, end], egui::Stroke::new(width.max(1.0), fill));
                }
                ScreenShapePrimitive::Point { center, radius } => {
                    painter.circle(center, radius.max(2.0), fill, stroke);
                }
            }
        }
    }
}

mod controls;

#[cfg(test)]
mod tests;
