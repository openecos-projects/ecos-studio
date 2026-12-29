use super::*;
use crate::canvas_gpu::{GpuBufferKey, MAX_CACHED_TILE_BUFFERS, MAX_CACHED_TILE_BYTES};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};

struct TileRequest {
    key: GpuBufferKey,
    special_paths: Arc<SpecialInstancePaths>,
    bbox: Rect32,
    layer_ids: Vec<LayerId>,
    layers: LayerRenderIndex,
}

type TileResponse = (GpuBufferKey, Arc<GpuTileData>);

/// Evict idle CPU tiles down to 75% of the budget. A missing distance
/// protects the current frame, whose tiles must survive until submission.
pub(super) fn trim_cache(
    cache: &mut std::collections::HashMap<GpuBufferKey, Arc<GpuTileData>>,
    distance: impl Fn(&GpuBufferKey) -> Option<i128>,
) {
    let mut bytes = cache
        .values()
        .map(|tile| tile.estimated_bytes())
        .sum::<usize>();
    if bytes <= MAX_CACHED_TILE_BYTES && cache.len() <= MAX_CACHED_TILE_BUFFERS {
        return;
    }
    let mut idle: Vec<_> = cache
        .keys()
        .filter_map(|key| distance(key).map(|d| (d, *key)))
        .collect();
    idle.sort_unstable_by_key(|(d, _)| *d);
    for (_, key) in idle.into_iter().rev() {
        if bytes <= MAX_CACHED_TILE_BYTES * 3 / 4 && cache.len() <= MAX_CACHED_TILE_BUFFERS * 3 / 4
        {
            break;
        }
        bytes -= cache.remove(&key).unwrap().estimated_bytes();
    }
}

#[derive(Default)]
struct PhysicalCells(HashSet<u32>);

impl PhysicalCells {
    // Layer zero (instance boxes) is processed before physical pin layers.
    fn skip_label(&mut self, owner: &OwnerRef, category: Option<DrawingCategory>) -> bool {
        match OwnerType::from_raw(owner.owner_type) {
            Some(OwnerType::InstanceBBox)
                if matches!(
                    category,
                    Some(
                        DrawingCategory::InstanceFiller
                            | DrawingCategory::InstanceDecap
                            | DrawingCategory::InstanceTapTie
                    )
                ) =>
            {
                self.0.insert(owner.path0);
                true
            }
            Some(OwnerType::InstancePinPortShape) => self.0.contains(&owner.path0),
            _ => false,
        }
    }
}

pub(super) struct GpuTileWorker {
    pub(super) tile_size_dbu: i32,
    special_paths: Arc<SpecialInstancePaths>,
    requests: SyncSender<TileRequest>,
    responses: Receiver<TileResponse>,
    pending: HashSet<GpuBufferKey>,
    active_epoch: Arc<AtomicU64>,
    active_layers: Arc<AtomicU64>,
    active_tiles: Arc<Mutex<HashSet<GpuBufferKey>>>,
    cancelled: Arc<AtomicBool>,
}

impl GpuTileWorker {
    pub(super) fn new(db: Arc<ChipViewDb>, special_paths: Arc<SpecialInstancePaths>) -> Self {
        let stats = db.stats();
        let tile_size_dbu =
            crate::canvas_gpu::gpu_tile_size_dbu(stats.bbox.unwrap_or_default(), stats.shape_count);
        let grid = Arc::new(chip_view_db::TileRecordIndex::new(
            Arc::clone(&db),
            tile_size_dbu,
        ));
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
            let grid = Arc::clone(&grid);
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
                    let data = if db.snapshot().is_instanced() {
                        request.build(&db, &mut owner_cache, &zoom_rules, is_current, |layer| {
                            PrimitiveRef::query(&db, &request.special_paths, layer, request.bbox)
                        })
                    } else {
                        request.build(&db, &mut owner_cache, &zoom_rules, is_current, |layer| {
                            special_paths.order_indices(&db, grid.query(layer, request.bbox))
                        })
                    };
                    if let Some(data) = data {
                        if outgoing.send((request.key, Arc::new(data))).is_err() {
                            break;
                        }
                    }
                }
            });
        }
        Self {
            tile_size_dbu,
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
}

impl TileRequest {
    fn build<Item: LayerItem>(
        &self,
        db: &ChipViewDb,
        owner_cache: &mut OwnerCategoryCache,
        zoom_rules: &ZoomVisibilityRules,
        is_current: impl Fn() -> bool,
        query: impl Fn(LayerId) -> Arc<[Item]>,
    ) -> Option<GpuTileData> {
        let mut physical_cells = PhysicalCells::default();
        let mut instances = Vec::new();
        let mut labels = Vec::new();
        let mut counts = BTreeMap::new();
        for &layer in &self.layer_ids {
            if !is_current() {
                return None;
            }
            let indices = query(layer);
            instances.reserve(indices.len());
            for (index, &record) in indices.iter().enumerate() {
                if index % 4096 == 0 && !is_current() {
                    return None;
                }
                let Some(shape) = record.resolve(db) else {
                    continue;
                };
                if !shape.drawable(db, &self.special_paths) {
                    continue;
                }
                let owner = shape.owner(db);
                let owner_type = owner.and_then(|owner| OwnerType::from_raw(owner.owner_type));
                if !zoom_rules.is_drawn_at_zoom(owner_type, f32::INFINITY) {
                    continue;
                }
                let owner_category =
                    owner.and_then(|owner| owner_cache.get(self.key.geometry_epoch, db, owner));
                let Some(base_style) = self.layers.get_style(shape.layer()) else {
                    continue;
                };
                let style = self.layers.shape_style(
                    shape.flags(),
                    *base_style,
                    owner,
                    owner_type,
                    owner_category,
                );
                let layer_slot = self.layers.gpu_slot(shape.layer());
                let geometry = shape.geometry(db);
                let category = owner_category.map_or(
                    crate::canvas_gpu::UNCATEGORIZED_DRAWING_CATEGORY,
                    |category| category as u8,
                );
                let context_only = special_detail_pin(owner_type, owner_category).is_none()
                    && owner_type.is_some_and(|owner_type| is_context_owner_type(owner_type as u8));
                let label_kind = owner.zip(owner_type).and_then(|(owner, ty)| {
                    shape_label_kind(ty, owner)
                        .filter(|_| !physical_cells.skip_label(owner, owner_category))
                });
                if let (ShapeGeometry::Rect(rect), Some(kind)) = (geometry, label_kind) {
                    labels.push(GpuLabelRecord {
                        shape_id: shape.id(),
                        label_index: shape.label_index(),
                        rect,
                        kind,
                        category,
                        context_only,
                        layer_slot,
                    });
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
            return None;
        }
        instances.shrink_to_fit();
        labels.shrink_to_fit();
        let instances = Arc::new(instances);
        let byte_size = instances.capacity()
            * std::mem::size_of::<crate::canvas_gpu::GpuShapeInstance>()
            + labels.capacity() * std::mem::size_of::<GpuLabelRecord>();
        Some(GpuTileData {
            instances,
            labels,
            visibility_counts: counts,
            byte_size,
        })
    }
}

impl GpuTileWorker {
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
    pub(super) fn set_active_tiles(&mut self, tiles: HashSet<GpuBufferKey>) {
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
        key: GpuBufferKey,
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

#[cfg(test)]
pub(super) fn build_tile_for_test(
    db: &ChipViewDb,
    layers: &[LayerUiState],
    bbox: Rect32,
) -> GpuTileData {
    let special_paths = Arc::new(SpecialInstancePaths::from_db(db));
    let mut cache = OwnerCategoryCache::new(db_clock_drivers(db), special_paths.clone());
    let request = TileRequest {
        key: gpu_layers::GpuLayerVisibility::new(layers).buffer_key(1, 0, 0, 0),
        bbox,
        layer_ids: gpu_layers::GpuLayerVisibility::query_ids(layers),
        layers: LayerRenderIndex::new(layers),
        special_paths,
    };
    let zoom_rules = ZoomVisibilityRules::new(db);
    if db.snapshot().is_instanced() {
        request
            .build(
                db,
                &mut cache,
                &zoom_rules,
                || true,
                |layer| PrimitiveRef::query(db, &request.special_paths, layer, request.bbox),
            )
            .unwrap()
    } else {
        request
            .build(
                db,
                &mut cache,
                &zoom_rules,
                || true,
                |layer| usize::query(db, &request.special_paths, layer, request.bbox),
            )
            .unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paired_gpu_tiles_keep_order_styles_labels_and_context() {
        fn tile<I: LayerItem>(db: &ChipViewDb) -> GpuTileData {
            let layers: Vec<_> = (1..=3)
                .map(|i| crate::app::tests::layer_state(i, true))
                .collect();
            let special_paths = Arc::new(SpecialInstancePaths::from_db(db));
            let mut cache = OwnerCategoryCache::new(db_clock_drivers(db), special_paths.clone());
            let request = TileRequest {
                key: gpu_layers::GpuLayerVisibility::new(&layers).buffer_key(1, 0, 0, 0),
                bbox: crate::v2_fixture::WORLD,
                layer_ids: gpu_layers::GpuLayerVisibility::query_ids(&layers),
                layers: LayerRenderIndex::new(&layers),
                special_paths,
            };
            request
                .build(
                    db,
                    &mut cache,
                    &ZoomVisibilityRules::new(db),
                    || true,
                    |layer| I::query(db, &request.special_paths, layer, request.bbox),
                )
                .unwrap()
        }
        crate::v2_fixture::pair(|flat, instanced| {
            let a = tile::<usize>(&flat);
            let b = tile::<PrimitiveRef>(&instanced);
            assert_eq!(b.instances.len(), 10);
            assert_eq!(a.visibility_counts, b.visibility_counts);
            assert_eq!(
                bytemuck::cast_slice::<_, u8>(&a.instances),
                bytemuck::cast_slice::<_, u8>(&b.instances)
            );
            let labels: Vec<_> = b
                .labels
                .iter()
                .map(|l| l.info(&instanced).unwrap().text)
                .collect();
            assert_eq!(labels, ["U1", "IO1", "data", "A"]);
            assert!(b.labels.iter().all(|l| !l.context_only));
            assert_eq!(
                b.labels
                    .iter()
                    .filter(|l| l.is_template_pin(&instanced))
                    .count(),
                1
            );
            assert!(a.labels.iter().all(|l| !l.is_template_pin(&flat)));
        });
    }

    #[test]
    fn cache_evicts_distant_idle_tiles_first_and_protects_the_current_frame() {
        let visibility = gpu_layers::GpuLayerVisibility::new(&[]);
        let key = |x| visibility.buffer_key(0, x, 0, 0);
        let tile = Arc::new(GpuTileData {
            instances: Arc::default(),
            labels: Vec::new(),
            visibility_counts: BTreeMap::new(),
            byte_size: MAX_CACHED_TILE_BYTES / 4,
        });
        let mut cache = (0..5).map(|x| (key(x), Arc::clone(&tile))).collect();
        trim_cache(&mut cache, |k| {
            (k.tile_x != 4).then_some(i128::from(k.tile_x))
        });
        assert_eq!(
            cache.keys().map(|k| k.tile_x).collect::<BTreeSet<_>>(),
            BTreeSet::from([0, 1, 4])
        );
    }

    #[test]
    fn physical_boxes_and_their_pins_skip_labels_but_keep_signal_cells() {
        let mut cells = PhysicalCells::default();
        for (path, category, skip) in [
            (1, DrawingCategory::InstanceFiller, true),
            (2, DrawingCategory::InstanceDecap, true),
            (3, DrawingCategory::InstanceTapTie, true),
            (4, DrawingCategory::InstanceLogic, false),
        ] {
            let owner = OwnerRef {
                owner_type: OwnerType::InstanceBBox as u8,
                path0: path,
                ..Default::default()
            };
            let pin = OwnerRef {
                owner_type: OwnerType::InstancePinPortShape as u8,
                ..owner
            };
            assert_eq!(cells.skip_label(&owner, Some(category)), skip);
            assert_eq!(cells.skip_label(&pin, Some(DrawingCategory::IoPins)), skip);
            let net = OwnerRef {
                owner_type: OwnerType::NetWireSegment as u8,
                ..owner
            };
            assert!(!cells.skip_label(&net, Some(DrawingCategory::NetSignal)));
        }
    }
}
