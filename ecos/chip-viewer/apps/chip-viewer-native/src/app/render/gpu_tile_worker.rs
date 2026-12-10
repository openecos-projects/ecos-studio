use super::*;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};

struct TileRequest {
    key: crate::canvas_gpu::GpuBufferKey,
    special_paths: Arc<SpecialInstancePaths>,
    bbox: Rect32,
    layer_ids: Vec<LayerId>,
    layers: LayerRenderIndex,
}

type TileResponse = (crate::canvas_gpu::GpuBufferKey, Arc<GpuTileData>);

pub(super) struct GpuTileWorker {
    special_paths: Arc<SpecialInstancePaths>,
    requests: SyncSender<TileRequest>,
    responses: Receiver<TileResponse>,
    pending: HashSet<crate::canvas_gpu::GpuBufferKey>,
    active_epoch: Arc<AtomicU64>,
    active_layers: Arc<AtomicU64>,
    active_tiles: Arc<Mutex<HashSet<crate::canvas_gpu::GpuBufferKey>>>,
    cancelled: Arc<AtomicBool>,
}

impl GpuTileWorker {
    pub(super) fn new(db: Arc<ChipViewDb>, special_paths: Arc<SpecialInstancePaths>) -> Self {
        let worker_count = thread::available_parallelism()
            .map(|threads| threads.get())
            .unwrap_or(2)
            .clamp(2, 4);
        let (requests, incoming) = sync_channel::<TileRequest>(worker_count * 4);
        let incoming = Arc::new(Mutex::new(incoming));
        let (outgoing, responses) = mpsc::channel();
        let active_epoch = Arc::new(AtomicU64::new(0));
        let active_layers = Arc::new(AtomicU64::new(0));
        let active_tiles = Arc::new(Mutex::new(HashSet::new()));
        let cancelled = Arc::new(AtomicBool::new(false));
        for _ in 0..worker_count {
            let db = Arc::clone(&db);
            let special_paths = Arc::clone(&special_paths);
            let incoming = Arc::clone(&incoming);
            let outgoing = outgoing.clone();
            let worker_epoch = Arc::clone(&active_epoch);
            let worker_layers = Arc::clone(&active_layers);
            let worker_tiles = Arc::clone(&active_tiles);
            let worker_cancelled = Arc::clone(&cancelled);
            thread::spawn(move || {
                let mut owner_cache =
                    OwnerCategoryCache::new(db_clock_drivers(&db), Arc::clone(&special_paths));
                let zoom_rules = ZoomVisibilityRules::new(&db);
                loop {
                    let request = {
                        let Ok(guard) = incoming.lock() else {
                            break;
                        };
                        match guard.recv() {
                            Ok(request) => request,
                            Err(_) => break,
                        }
                    };
                    let is_current = || {
                        !worker_cancelled.load(Ordering::Relaxed)
                            && request.key.geometry_epoch == worker_epoch.load(Ordering::Relaxed)
                            && request.key.layer_visibility_hash
                                == worker_layers.load(Ordering::Relaxed)
                            && worker_tiles
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner())
                                .contains(&request.key)
                    };
                    if !is_current() {
                        continue;
                    }
                    let mut instances = Vec::new();
                    let mut labels = Vec::new();
                    let mut counts = BTreeMap::new();
                    'layers: for &layer in &request.layer_ids {
                        if !is_current() {
                            break;
                        }
                        let indices = special_paths.ordered_layer_indices(&db, layer, request.bbox);
                        instances.reserve(indices.len());
                        for (index, &record) in indices.iter().enumerate() {
                            if index % 4096 == 0 && !is_current() {
                                break 'layers;
                            }
                            let shape = &db.snapshot().shapes()[record];
                            if request.special_paths.suppressed(&db, shape)
                                || !is_renderable_shape(shape)
                            {
                                continue;
                            }
                            let owner = db.owner_for_shape(shape);
                            let owner_type =
                                owner.and_then(|owner| OwnerType::from_raw(owner.owner_type));
                            if !zoom_rules.is_drawn_at_zoom(owner_type, f32::INFINITY) {
                                continue;
                            }
                            let owner_category = owner.and_then(|owner| {
                                owner_cache.get(request.key.geometry_epoch, &db, owner)
                            });
                            let Some(base_style) = request.layers.get_style(shape.layer_id) else {
                                continue;
                            };
                            let style = request.layers.shape_style(
                                shape.flags,
                                *base_style,
                                owner,
                                owner_type,
                                owner_category,
                            );
                            let layer_slot = request.layers.gpu_slot(shape.layer_id);
                            let geometry = db.shape_geometry(shape);
                            let category = owner_category.map_or(
                                crate::canvas_gpu::UNCATEGORIZED_DRAWING_CATEGORY,
                                |category| category as u8,
                            );
                            let context_only = special_detail_pin(owner_type, owner_category)
                                .is_none()
                                && owner_type.is_some_and(|owner_type| {
                                    is_context_owner_type(owner_type as u8)
                                });
                            // Avoid OwnerNameIndex lookups for shapes whose geometry or owner type
                            // cannot produce a label (vias, rows, fills, blockages, lines, points).
                            if matches!(geometry, ShapeGeometry::Rect(_))
                                && owner
                                    .zip(owner_type)
                                    .and_then(|(owner, owner_type)| {
                                        shape_label_kind(owner_type, owner)
                                    })
                                    .is_some()
                            {
                                if let Some(mut label) = shape_label_info(
                                    &geometry,
                                    owner,
                                    owner.and_then(|owner| db.owner_name(owner)),
                                    shape.id,
                                ) {
                                    label.category = category;
                                    label.context_only = context_only;
                                    label.layer_slot = layer_slot;
                                    labels.push(label);
                                }
                            }
                            *counts
                                .entry((layer_slot, category, context_only))
                                .or_default() += 1;
                            instances.push(crate::canvas_gpu::pack_gpu_instance(
                                geometry,
                                style,
                                category,
                                context_only,
                                layer_slot,
                            ));
                        }
                    }
                    if !is_current() {
                        continue;
                    }
                    let instances = Arc::new(instances);
                    let byte_size = instances.capacity()
                        * std::mem::size_of::<crate::canvas_gpu::GpuShapeInstance>()
                        + labels
                            .iter()
                            .map(|label| std::mem::size_of::<GpuCachedLabel>() + label.text.len())
                            .sum::<usize>();
                    let data = Arc::new(GpuTileData {
                        instances,
                        labels,
                        visibility_counts: counts,
                        byte_size,
                    });
                    if outgoing.send((request.key, data)).is_err() {
                        break;
                    }
                }
            });
        }
        Self {
            special_paths,
            requests,
            responses,
            pending: HashSet::new(),
            active_epoch,
            active_layers,
            active_tiles,
            cancelled,
        }
    }

    pub(super) fn set_shape_filter(&mut self, paths: Arc<SpecialInstancePaths>) {
        self.special_paths = paths;
    }

    pub(super) fn set_view_state(&mut self, epoch: u64, layers: u64) {
        // Object and zoom visibility are applied by the GPU; only geometry and overflow visibility changes invalidate jobs.
        self.active_epoch.store(epoch, Ordering::Relaxed);
        self.active_layers.store(layers, Ordering::Relaxed);
        self.pending
            .retain(|key| key.geometry_epoch == epoch && key.layer_visibility_hash == layers);
    }

    /// Publishes the tile keys required by the current viewport. Requests for
    /// tiles that leave the viewport stop at the next cancellation check, so
    /// panning does not spend seconds finishing an obsolete tile.
    pub(super) fn set_active_tiles(&mut self, tiles: HashSet<crate::canvas_gpu::GpuBufferKey>) {
        self.pending.retain(|key| tiles.contains(key));
        *self
            .active_tiles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = tiles;
    }

    /// Stops any in-flight exact-shape work when another render path owns the
    /// canvas, such as the overview summary or the 3D view.
    pub(super) fn clear_active_tiles(&mut self) {
        self.pending.clear();
        self.active_tiles
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
    }

    pub(super) fn request(
        &mut self,
        key: crate::canvas_gpu::GpuBufferKey,
        bbox: Rect32,
        layer_ui: &[LayerUiState],
        layers: &LayerRenderIndex,
    ) -> Result<(), &'static str> {
        if self.pending.contains(&key) {
            return Ok(());
        }
        let request = TileRequest {
            special_paths: self.special_paths.clone(),
            key,
            bbox,
            layer_ids: gpu_layers::GpuLayerVisibility::query_ids(layer_ui),
            layers: layers.clone(),
        };
        match self.requests.try_send(request) {
            Ok(()) => {
                self.pending.insert(key);
                Ok(())
            }
            Err(TrySendError::Full(_)) => Ok(()),
            Err(TrySendError::Disconnected(_)) => Err("geometry tile worker stopped"),
        }
    }

    pub(super) fn poll(&mut self) -> Vec<TileResponse> {
        let ready: Vec<_> = self.responses.try_iter().collect();
        for (key, _) in &ready {
            self.pending.remove(key);
        }
        ready
    }
}

impl Drop for GpuTileWorker {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }
}
