//! Build only the static cell-only chip image here. Camera and routing layer visibility never participate in the cache key.
use super::*;
use crate::cell_style::CellKind;
use std::sync::atomic::{AtomicU64, Ordering};

const CELL_SAMPLE_LIMIT: usize = 65_536;

fn sampled_indices(indices: &[usize]) -> impl Iterator<Item = usize> + '_ {
    indices
        .iter()
        .copied()
        .step_by(indices.len().div_ceil(CELL_SAMPLE_LIMIT).max(1))
}

fn minimap_cell_color(kind: CellKind, dark_mode: bool) -> egui::Color32 {
    let base = kind.swatch_color();
    if dark_mode {
        base.gamma_multiply(0.75)
    } else {
        let [r, g, b, _] = base.to_array();
        egui::Color32::from_rgb(
            (u16::from(r) * 3 / 4) as u8,
            (u16::from(g) * 3 / 4) as u8,
            (u16::from(b) * 3 / 4) as u8,
        )
        .gamma_multiply(0.78)
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Key {
    snapshot_epoch: u64,
    geometry_epoch: u64,
    world: Rect32,
    dark_mode: bool,
    color_theme: chip_display::ColorTheme,
    macro_edit_rev: u64,
    size: [usize; 2],
}

struct Job {
    key: Key,
    db: Arc<ChipViewDb>,
    special: Arc<SpecialInstancePaths>,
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
    ) -> Option<egui::TextureId> {
        let pixels = map.body.size() * ctx.pixels_per_point().clamp(1.0, 3.0);
        let key = Key {
            snapshot_epoch: self.snapshot_epoch,
            geometry_epoch: self.geometry_epoch,
            world: map.bounds,
            dark_mode: ctx.style().visuals.dark_mode,
            color_theme: self.color_theme,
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
    fn cell(&self, idx: usize) -> Option<(OwnerRef, Rect32)> {
        let snapshot = self.db.snapshot();
        if snapshot.is_instanced() {
            let cell = self
                .db
                .resolve_primitive(PrimitiveRef::InstanceBBox(idx.try_into().ok()?))?;
            return (!self.special.suppressed_primitive(&cell))
                .then_some((cell.owner_ref, cell.bbox));
        }
        let shape = snapshot.shapes().get(idx)?;
        if shape.state != ShapeState::Alive as u8 || self.special.suppressed(&self.db, shape) {
            return None;
        }
        let owner = self.db.owner_for_shape(shape)?;
        (owner.owner_type == OwnerType::InstanceBBox as u8).then_some((*owner, shape.bbox))
    }

    fn draw(&self, stale: impl Fn() -> bool) -> Option<egui::ColorImage> {
        let mut raster = Raster::new(self.key.world, self.key.size, self.background);
        let snapshot = self.db.snapshot();
        let count = if snapshot.is_instanced() {
            snapshot.instances().len()
        } else {
            snapshot.shapes().len()
        };
        let mut std_cells = Vec::new();
        let mut io_cells = Vec::new();
        for idx in 0..count {
            if idx & 4095 == 0 && stale() {
                return None;
            }
            let Some((owner, bbox)) = self.cell(idx) else {
                continue;
            };
            match self.special.get(owner.path0) {
                Some((CellKind::Macro, _)) => {}
                Some((CellKind::IoCell, _)) => io_cells.push(bbox),
                _ => std_cells.push(idx),
            }
        }
        for (step, idx) in sampled_indices(&std_cells).enumerate() {
            if step & 1023 == 0 && stale() {
                return None;
            }
            let Some((owner, bbox)) = self.cell(idx) else {
                continue;
            };
            let kind = crate::cell_style::classify_db_instance(&self.db, &owner, None);
            if kind == CellKind::Filler {
                continue;
            }
            raster.fill(bbox, minimap_cell_color(kind, self.key.dark_mode));
        }
        let io_color = if self.key.dark_mode {
            egui::Color32::from_rgb(132, 166, 206)
        } else {
            egui::Color32::from_rgb(68, 96, 134)
        }
        .gamma_multiply(0.85);
        for bbox in io_cells {
            if stale() {
                return None;
            }
            raster.fill(bbox, io_color);
        }
        let macro_color = if self.key.dark_mode {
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
            raster.fill(bbox, macro_color.gamma_multiply(0.55));
            raster.outline(bbox, macro_color);
        }
        if let Some(core) = self.core {
            raster.outline(core, egui::Color32::from_rgb(79, 188, 154));
        }
        if let Some(die) = self.die {
            raster.outline(die, egui::Color32::GRAY);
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
    fn minimap_cell_sampling_is_bounded_and_strided() {
        let indices: Vec<usize> = (0..CELL_SAMPLE_LIMIT * 8).collect();
        assert_eq!(sampled_indices(&indices).count(), CELL_SAMPLE_LIMIT);
        assert_eq!(sampled_indices(&indices).nth(1), Some(8));
        assert_eq!(sampled_indices(&indices[..3]).count(), 3);
        assert_eq!(sampled_indices(&[]).count(), 0);
    }

    #[test]
    fn minimap_renders_only_non_filler_cells_and_excludes_wires_and_power() {
        use crate::app::tests::{
            temp_snapshot_dir, write_empty_geometry_file, write_empty_snapshot,
        };
        use chipgeom_format::{
            GeometryFileKind, GeometryMetaRecord, GeometryNameRecord, GeometrySidMapRecord,
            GeometryViewTileRecord,
        };

        let dir = temp_snapshot_dir("minimap-cell-only");
        write_empty_snapshot(&dir, false);
        let world = Rect32 {
            lx: 0,
            ly: 0,
            hx: 1000,
            hy: 1000,
        };
        let manifest = dir.join("geometry.manifest");
        let text = fs::read_to_string(&manifest)
            .unwrap()
            .replace("shape_count=0", "shape_count=4")
            .replace("owner_count=0", "owner_count=4");
        fs::write(&manifest, format!("{text}dbu_per_micron=1000\n")).unwrap();

        let owners = [
            // 0: functional std cell in top-left quadrant
            OwnerRef {
                owner_type: OwnerType::InstanceBBox as u8,
                owner_id: 1,
                path0: 1,
                name_id: 1,
                ..Default::default()
            },
            // 1: filler cell in bottom-right quadrant (must be skipped)
            OwnerRef {
                owner_type: OwnerType::InstanceBBox as u8,
                owner_id: 2,
                path0: 2,
                name_id: 2,
                ..Default::default()
            },
            // 2: special power stripe covering bottom-left quadrant (must be skipped)
            OwnerRef {
                owner_type: OwnerType::SpecialWireSegment as u8,
                owner_id: 3,
                ..Default::default()
            },
            // 3: signal wire covering top-right quadrant (must be skipped)
            OwnerRef {
                owner_type: OwnerType::NetWireSegment as u8,
                owner_id: 4,
                ..Default::default()
            },
        ];
        let shapes = [
            ShapeRecord {
                id: 1,
                layer_id: 0,
                kind: ShapeKind::Rect as u8,
                state: ShapeState::Alive as u8,
                owner_index: 0,
                bbox: Rect32 {
                    lx: 100,
                    ly: 600,
                    hx: 400,
                    hy: 900,
                },
                ..Default::default()
            },
            ShapeRecord {
                id: 2,
                layer_id: 0,
                kind: ShapeKind::Rect as u8,
                state: ShapeState::Alive as u8,
                owner_index: 1,
                bbox: Rect32 {
                    lx: 600,
                    ly: 100,
                    hx: 900,
                    hy: 400,
                },
                ..Default::default()
            },
            ShapeRecord {
                id: 3,
                layer_id: 7,
                kind: ShapeKind::Rect as u8,
                state: ShapeState::Alive as u8,
                owner_index: 2,
                bbox: Rect32 {
                    lx: 100,
                    ly: 100,
                    hx: 400,
                    hy: 400,
                },
                ..Default::default()
            },
            ShapeRecord {
                id: 4,
                layer_id: 3,
                kind: ShapeKind::Rect as u8,
                state: ShapeState::Alive as u8,
                owner_index: 3,
                bbox: Rect32 {
                    lx: 600,
                    ly: 600,
                    hx: 900,
                    hy: 900,
                },
                ..Default::default()
            },
        ];
        let sidmap = (1..=4).map(|shape_id| GeometrySidMapRecord {
            shape_id,
            ..Default::default()
        });
        let sidmap: Vec<_> = sidmap.collect();
        let logic_name = b"master:NAND2X1";
        let filler_name = b"master:FILL16_9THVT";
        let mut name_payloads = Vec::new();
        name_payloads.extend_from_slice(logic_name);
        name_payloads.extend_from_slice(filler_name);
        let meta = GeometryMetaRecord {
            shape_count: 4,
            owner_count: 4,
            name_record_count: 2,
            name_payload_size: name_payloads.len() as u64,
            next_shape_id: 5,
            ..Default::default()
        };
        // Full-die routing tile on layer 7 that previously obscured the minimap
        let tiles = [GeometryViewTileRecord {
            layer_id: 7,
            shape_count: 100,
            bbox: world,
            ..Default::default()
        }];
        let names = [
            GeometryNameRecord {
                owner_type: OwnerType::None as u8,
                owner_id: 1,
                name_offset: 0,
                name_size: logic_name.len() as u32,
                ..Default::default()
            },
            GeometryNameRecord {
                owner_type: OwnerType::None as u8,
                owner_id: 2,
                name_offset: logic_name.len() as u64,
                name_size: filler_name.len() as u32,
                ..Default::default()
            },
        ];
        for (name, kind, size, bytes) in [
            (
                "shapes",
                GeometryFileKind::Shapes,
                std::mem::size_of::<ShapeRecord>(),
                bytemuck::cast_slice(&shapes),
            ),
            (
                "owners",
                GeometryFileKind::Owners,
                std::mem::size_of::<OwnerRef>(),
                bytemuck::cast_slice(&owners),
            ),
            (
                "sidmap",
                GeometryFileKind::SidMap,
                std::mem::size_of::<GeometrySidMapRecord>(),
                bytemuck::cast_slice(&sidmap),
            ),
            (
                "meta",
                GeometryFileKind::Meta,
                std::mem::size_of::<GeometryMetaRecord>(),
                bytemuck::bytes_of(&meta),
            ),
            (
                "view",
                GeometryFileKind::View,
                std::mem::size_of::<GeometryViewTileRecord>(),
                bytemuck::cast_slice(&tiles),
            ),
            (
                "names",
                GeometryFileKind::Names,
                1,
                name_payloads.as_slice(),
            ),
            (
                "name_index",
                GeometryFileKind::NameIndex,
                std::mem::size_of::<GeometryNameRecord>(),
                bytemuck::cast_slice(&names),
            ),
        ] {
            write_empty_geometry_file(
                &dir.join(format!("geometry.{name}.bin")),
                kind,
                size as u32,
                bytes,
            );
        }

        let db = Arc::new(ChipViewDb::open(&manifest).unwrap());
        let bg = egui::Color32::from_rgb(16, 20, 24);
        let job = Job {
            key: Key {
                snapshot_epoch: 0,
                geometry_epoch: 0,
                world,
                dark_mode: true,
                color_theme: chip_display::ColorTheme::Foundry,
                macro_edit_rev: 0,
                size: [100, 100],
            },
            db: Arc::clone(&db),
            special: Arc::new(SpecialInstancePaths::from_db(&db)),
            edits: Vec::new(),
            die: None,
            core: None,
            background: bg,
            generation: 1,
            ctx: egui::Context::default(),
        };
        let image = job.draw(|| false).unwrap();
        assert_eq!(
            image[(25, 25)],
            bg.blend(minimap_cell_color(CellKind::Logic, true))
        );
        // Bottom-right (75, 75) filler, bottom-left (25, 75) power stripe,
        // and top-right (75, 25) signal wire + full-die layer 7 tile -> clean background!
        assert_eq!(image[(75, 75)], bg);
        assert_eq!(image[(25, 75)], bg);
        assert_eq!(image[(75, 25)], bg);

        drop(job);
        drop(db);
        fs::remove_dir_all(dir).unwrap();
    }

    // Capture the real job (including staging and suppression) before texture upload.
    fn capture_jobs(viewer: &mut LoadedViewer) -> impl Fn(&mut LoadedViewer) -> Job {
        let (jobs, rx) = mpsc::channel();
        viewer.minimap.cache.worker = Some(Worker {
            jobs,
            images: mpsc::channel().1,
            latest: Arc::new(AtomicU64::new(0)),
        });
        let ctx = egui::Context::default();
        ctx.set_visuals(egui::Visuals::dark());
        let body = Rect::from_min_size(Pos2::ZERO, Vec2::splat(100.0));
        let map = Layout {
            bounds: crate::v2_fixture::WORLD,
            outer: body,
            body,
        };
        move |viewer| {
            viewer.minimap_texture(&ctx, map);
            rx.try_recv().expect("cache change should enqueue a redraw")
        }
    }

    #[test]
    fn minimap_draws_standard_cells_once_and_omits_via_only_layers() {
        crate::v2_fixture::calibration::standard_cell_pair(|flat, instanced| {
            let mut viewer = picking::fixture_viewer(flat);
            let capture = capture_jobs(&mut viewer);
            let draw = |viewer: &mut LoadedViewer| {
                let job = capture(viewer);
                let image = job.draw(|| false).unwrap();
                assert_eq!(
                    image[(26, 89)],
                    job.background
                        .blend(minimap_cell_color(CellKind::Logic, true))
                );
                // Layer 2 contains only the cut at (400, 64), below the cells.
                assert_eq!(image[(40, 93)], job.background);
                image
            };
            let reference = draw(&mut viewer);
            viewer.replace_db(instanced.into());
            assert_eq!(draw(&mut viewer), reference);
            assert_eq!(viewer.minimap.cache.generation, 2);
        });
    }

    #[test]
    fn minimap_moves_v2_macro_without_painting_the_old_body_or_its_details() {
        crate::v2_fixture::pair(|_, db| {
            let mut viewer = picking::fixture_viewer(db);
            let capture = capture_jobs(&mut viewer);
            let initial = capture(&mut viewer);
            let bg = initial.background;
            let before = initial.draw(|| false).unwrap();
            let outline = Color32::from_rgb(235, 166, 91);
            let fill = bg.blend(outline.gamma_multiply(0.55));
            let io = bg.blend(Color32::from_rgb(132, 166, 206).gamma_multiply(0.85));
            assert_eq!(before[(35, 65)], fill);
            assert_eq!(before[(87, 65)], io);
            assert_eq!(before[(40, 15)], bg);

            let mut staging = MacroStagingState::snapshot_inventory(&viewer.db).unwrap();
            staging.stage_placed("U1", 4, crate::v2_fixture::rect(100, 400, 700, 1000));
            viewer.macro_staging = Some(staging);
            Arc::make_mut(&mut viewer.special_paths).suppress_placed(&viewer.db, 4);
            viewer.minimap.macros_changed();
            let after = capture(&mut viewer).draw(|| false).unwrap();
            assert_eq!(after[(35, 65)], bg);
            assert_eq!(after[(50, 61)], bg); // Exposed via cut under the old macro.
            assert_eq!(after[(40, 15)], fill);
            assert_eq!(after[(40, 59)], outline);
            assert_eq!(after[(87, 65)], io);
        });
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
                if let Some(id) = viewer.minimap_texture(&ctx, map) {
                    return id;
                }
                assert!(Instant::now() < deadline);
                thread::sleep(Duration::from_millis(2));
            }
        };
        let initial = fetch(&mut viewer);
        viewer.zoom = 100.0;
        viewer.pan = vec2(-45.0, 50.0);
        // Toggling a metal layer does not invalidate the cell-only minimap cache.
        viewer.layers[0].visible = false;
        assert_eq!(fetch(&mut viewer), initial);
        assert_eq!(viewer.minimap.cache.generation, 1);
        viewer.minimap.macros_changed();
        viewer.minimap_texture(&ctx, map);
        viewer.geometry_epoch += 1;
        let updated = fetch(&mut viewer);
        assert_ne!(updated, initial);
        assert_eq!(viewer.minimap.cache.generation, 3);
        viewer.snapshot_epoch += 1;
        assert_ne!(fetch(&mut viewer), updated);
        assert_eq!(viewer.minimap.cache.generation, 4);
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }
}
