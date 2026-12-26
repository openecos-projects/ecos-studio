//! Build only the static chip image here. The camera never participates in the cache key.
use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

const SAMPLE_LIMIT: usize = 16_384;

fn sampled_shapes(shapes: &[ShapeRecord]) -> impl Iterator<Item = &ShapeRecord> {
    shapes
        .iter()
        .step_by(shapes.len().div_ceil(SAMPLE_LIMIT).max(1))
}

#[derive(Clone, Copy, PartialEq)]
struct Key {
    snapshot_epoch: u64,
    geometry_epoch: u64,
    world: Rect32,
    dark_mode: bool,
    color_theme: chip_display::ColorTheme,
    layers_hash: u64,
    object_vis_bits: u32,
    macro_edit_rev: u64,
    size: [usize; 2],
}

struct Job {
    key: Key,
    db: Arc<ChipViewDb>,
    special: Arc<SpecialInstancePaths>,
    layers: LayerRenderIndex,
    visibility: ObjectVisibility,
    edits: Vec<Rect32>,
    die: Option<Rect32>,
    core: Option<Rect32>,
    background: egui::Color32,
    generation: u64,
    ctx: egui::Context,
}

struct Worker {
    jobs: mpsc::Sender<Job>,
    images: Receiver<(u64, egui::TextureHandle)>,
    latest: Arc<AtomicU64>,
}

impl Worker {
    fn start() -> Self {
        let (jobs, rx) = mpsc::channel::<Job>();
        let (tx, images) = mpsc::channel();
        let latest = Arc::new(AtomicU64::new(0));
        let current = Arc::clone(&latest);
        thread::spawn(move || {
            while let Ok(job) = rx.recv() {
                let stale = || current.load(Ordering::Relaxed) != job.generation;
                if stale() {
                    continue;
                }
                let Some(image) = job.draw(stale) else {
                    continue;
                };
                if stale() {
                    continue;
                }
                let texture =
                    job.ctx
                        .load_texture("layout minimap", image, egui::TextureOptions::LINEAR);
                if tx.send((job.generation, texture)).is_err() {
                    break;
                }
                job.ctx.request_repaint();
            }
        });
        Self {
            jobs,
            images,
            latest,
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.latest.fetch_add(1, Ordering::Relaxed);
    }
}

#[derive(Default)]
pub(super) struct Cache {
    key: Option<Key>,
    worker: Option<Worker>,
    texture: Option<egui::TextureHandle>,
    generation: u64,
}

impl LoadedViewer {
    pub(super) fn minimap_texture(
        &mut self,
        ctx: &egui::Context,
        map: Layout,
        layers_hash: u64,
    ) -> Option<egui::TextureId> {
        let pixels = map.body.size() * ctx.pixels_per_point().clamp(1.0, 3.0);
        let key = Key {
            snapshot_epoch: self.snapshot_epoch,
            geometry_epoch: self.geometry_epoch,
            world: map.bounds,
            dark_mode: ctx.style().visuals.dark_mode,
            color_theme: self.color_theme,
            layers_hash,
            object_vis_bits: self.object_visibility.gpu_visibility_mask(),
            macro_edit_rev: self.minimap.macro_edit_rev,
            size: [pixels.x.ceil() as usize, pixels.y.ceil() as usize],
        };
        if self.minimap.cache.key != Some(key) {
            let background = self.canvas_background(ctx);
            let cache = &mut self.minimap.cache;
            let worker = cache.worker.get_or_insert_with(Worker::start);
            cache.generation = worker.latest.fetch_add(1, Ordering::Relaxed) + 1;
            cache.key = Some(key);
            cache.texture = None;
            let staging = self.macro_staging.as_ref();
            let edits = staging
                .map(|s| {
                    s.staged
                        .iter()
                        .map(|m| m.rect)
                        .chain(s.placed_edits.values().map(|m| m.rect))
                        .collect()
                })
                .unwrap_or_default();
            let job = Job {
                key,
                background,
                edits,
                db: Arc::clone(&self.db),
                special: Arc::clone(&self.special_paths),
                layers: LayerRenderIndex::new(&self.layers),
                visibility: self.object_visibility,
                die: self.stats.die_bbox,
                core: staging.and_then(|s| s.core_rect).or(self.stats.core_bbox),
                generation: cache.generation,
                ctx: ctx.clone(),
            };
            if worker.jobs.send(job).is_err() {
                *cache = Cache::default();
                return None;
            }
        }
        let cache = &mut self.minimap.cache;
        if cache.texture.is_none() {
            let worker = cache.worker.as_ref()?;
            while let Ok((generation, texture)) = worker.images.try_recv() {
                if generation == cache.generation {
                    cache.texture = Some(texture);
                }
            }
        }
        cache.texture.as_ref().map(egui::TextureHandle::id)
    }
}

impl Job {
    fn draw_sample(&self, raster: &mut Raster, shape: impl RenderShape) {
        let owner = shape.owner(&self.db);
        let kind = owner.and_then(|o| OwnerType::from_raw(o.owner_type));
        let category = owner.and_then(|o| {
            drawing_category_for_owner_with_context(&self.db, o, None, &self.special)
        });
        if matches!(kind, Some(OwnerType::Die | OwnerType::Core))
            || !shape_is_visible_fast(shape, kind, category, &self.layers, &self.visibility)
        {
            return;
        }
        if let Some(style) =
            visible_style_for_shape_fast(shape, owner, kind, category, &self.layers)
        {
            raster.fill(shape.bbox(), overview_tile_color(style, 1));
        }
    }

    fn draw(&self, stale: impl Fn() -> bool) -> Option<egui::ColorImage> {
        let mut raster = Raster::new(self.key.world, self.key.size, self.background);
        if self.db.view_tile_count() == 0 {
            if self.db.snapshot().is_instanced() {
                // A snapshot without usable overview tiles can still be entirely
                // instanced. Bound the fallback independently of template sizes.
                let limit = SAMPLE_LIMIT.div_ceil(self.layers.style_map.len().max(1));
                for &layer in self.layers.style_map.keys() {
                    for shape in self
                        .db
                        .placement_primitives(layer, self.key.world, limit)
                        .take(limit)
                    {
                        if stale() {
                            return None;
                        }
                        if self.special.suppressed_primitive(&shape) {
                            continue;
                        }
                        self.draw_sample(&mut raster, shape);
                    }
                }
            }
            for shape in sampled_shapes(self.db.snapshot().shapes()) {
                if stale() {
                    return None;
                }
                if shape.state != ShapeState::Alive as u8
                    || self.special.suppressed(&self.db, shape)
                {
                    continue;
                }
                self.draw_sample(&mut raster, shape);
            }
        } else {
            // Prefer a tile edge of roughly two raster pixels. view.bin aggregates
            // by layer, so individual categories cannot be separated within a tile.
            let scale = world_to_screen_scale(self.key.world, raster.rect, 1.0);
            let lod = (2.0 / (4096.0 * scale)).log2().round().clamp(0.0, 3.0) as u8;
            for (&id, &style) in &self.layers.style_map {
                if stale() {
                    return None;
                }
                if !self.layers.is_layer_visible(id)
                    || (id == LAYOUT_GEOMETRY_LAYER
                        && !object_visibility_needs_layout_layer(self.visibility))
                    || self.key.object_vis_bits == 0
                {
                    continue;
                }
                for tile in self.db.query_view_tiles(lod, id, self.key.world) {
                    if stale() {
                        return None;
                    }
                    raster.fill(
                        gpu_overview::overview_tile_rect(tile, lod),
                        overview_tile_color(style, tile.shape_count),
                    );
                }
            }
        }
        if self
            .visibility
            .is_category_visible(DrawingCategory::InstanceMacro)
        {
            let color = if self.key.dark_mode {
                egui::Color32::from_rgb(235, 166, 91)
            } else {
                egui::Color32::from_rgb(159, 83, 26)
            };
            for bbox in self
                .special
                .macro_bounds()
                .chain(self.edits.iter().copied())
            {
                if stale() {
                    return None;
                }
                raster.fill(bbox, color.gamma_multiply(0.45));
                raster.outline(bbox, color);
            }
        }
        if self
            .visibility
            .is_category_visible(DrawingCategory::Boundaries)
        {
            if let Some(core) = self.core {
                raster.outline(core, egui::Color32::from_rgb(79, 188, 154));
            }
            if let Some(die) = self.die {
                raster.outline(die, egui::Color32::GRAY);
            }
        }
        Some(raster.image)
    }
}

struct Raster {
    image: egui::ColorImage,
    world: Rect32,
    rect: egui::Rect,
}

impl Raster {
    fn new(world: Rect32, size: [usize; 2], background: egui::Color32) -> Self {
        Self {
            image: egui::ColorImage::new(size, background),
            world,
            rect: egui::Rect::from_min_size(
                egui::Pos2::ZERO,
                egui::vec2(size[0] as f32, size[1] as f32),
            ),
        }
    }

    fn bounds(&self, bbox: Rect32) -> Option<[usize; 4]> {
        let rect = world_to_screen_rect(bbox, self.world, self.rect, 1.0, egui::Vec2::ZERO);
        if !rect.intersects(self.rect) {
            return None;
        }
        let [w, h] = self.image.size;
        let x = (rect.left() as usize).min(w - 1);
        let y = (rect.top() as usize).min(h - 1);
        Some([
            x,
            y,
            (rect.right().ceil() as usize).clamp(x + 1, w),
            (rect.bottom().ceil() as usize).clamp(y + 1, h),
        ])
    }

    fn fill(&mut self, bbox: Rect32, color: egui::Color32) {
        let Some([x, y, r, b]) = self.bounds(bbox) else {
            return;
        };
        for row in y..b {
            for col in x..r {
                let pixel = &mut self.image[(col, row)];
                *pixel = pixel.blend(color);
            }
        }
    }

    fn outline(&mut self, bbox: Rect32, color: egui::Color32) {
        let Some([x, y, r, b]) = self.bounds(bbox) else {
            return;
        };
        for col in x..r {
            self.image[(col, y)] = color;
            self.image[(col, b - 1)] = color;
        }
        for row in y..b {
            self.image[(x, row)] = color;
            self.image[(r - 1, row)] = color;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimap_uses_synthesized_tiles_for_a_via_only_layer() {
        crate::v2_fixture::pair(|_, db| {
            let world = crate::v2_fixture::WORLD;
            assert!(db.snapshot().view_tiles().is_empty());
            assert!(db.snapshot().shapes().iter().all(|s| s.layer_id != 2));
            assert_eq!(db.query_view_tiles(0, 2, world).len(), 1);
            let mut visibility = ObjectVisibility::default();
            visibility.set_all_visible(false);
            visibility.set_category_visible(DrawingCategory::Vias, true);
            let background = egui::Color32::BLACK;
            let mut job = Job {
                key: Key {
                    snapshot_epoch: 1,
                    geometry_epoch: 1,
                    world,
                    dark_mode: true,
                    color_theme: chip_display::ColorTheme::Vivid,
                    layers_hash: 0,
                    object_vis_bits: visibility.gpu_visibility_mask(),
                    macro_edit_rev: 0,
                    size: [64, 64],
                },
                special: Arc::new(SpecialInstancePaths::from_db(&db)),
                db: Arc::new(db),
                layers: LayerRenderIndex::new(&[crate::app::tests::layer_state(2, true)]),
                visibility,
                edits: Vec::new(),
                die: None,
                core: None,
                background,
                generation: 1,
                ctx: egui::Context::default(),
            };
            assert_ne!(job.draw(|| false).unwrap()[(32, 32)], background);
            job.layers = LayerRenderIndex::new(&[crate::app::tests::layer_state(2, false)]);
            assert!(job
                .draw(|| false)
                .unwrap()
                .pixels
                .iter()
                .all(|&p| p == background));
        });
    }

    #[test]
    fn minimap_tileless_sampling_is_bounded_and_strided() {
        let mut shapes = vec![ShapeRecord::default(); SAMPLE_LIMIT * 8];
        shapes[8].id = 123;
        assert_eq!(sampled_shapes(&shapes).count(), SAMPLE_LIMIT);
        assert_eq!(sampled_shapes(&shapes).nth(1).unwrap().id, 123);
        assert_eq!(sampled_shapes(&shapes[..3]).count(), 3);
        assert_eq!(sampled_shapes(&[]).count(), 0);
    }

    #[test]
    fn minimap_worker_keeps_texture_across_camera_changes_and_discards_stale_jobs() {
        let (dir, mut viewer) = crate::app::viewer::render_tests::stacked_rect_viewer();
        let ctx = egui::Context::default();
        let canvas = Rect::from_min_size(Pos2::ZERO, vec2(900.0, 600.0));
        let map = viewer
            .minimap_rect(canvas, None, viewer.stats.bbox.unwrap())
            .unwrap();
        let fetch = |viewer: &mut LoadedViewer| {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                if let Some(id) =
                    viewer.minimap_texture(&ctx, map, layers_visibility_hash(&viewer.layers))
                {
                    return id;
                }
                assert!(Instant::now() < deadline);
                thread::sleep(Duration::from_millis(2));
            }
        };
        let initial = fetch(&mut viewer);
        viewer.zoom = 100.0;
        viewer.pan = vec2(-45.0, 50.0);
        assert_eq!(fetch(&mut viewer), initial);
        assert_eq!(viewer.minimap.cache.generation, 1);
        viewer.layers[0].visible = false;
        viewer.minimap_texture(&ctx, map, layers_visibility_hash(&viewer.layers));
        viewer.minimap.macros_changed();
        viewer.geometry_epoch += 1;
        assert_ne!(fetch(&mut viewer), initial);
        assert_eq!(viewer.minimap.cache.generation, 3);
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }
}
