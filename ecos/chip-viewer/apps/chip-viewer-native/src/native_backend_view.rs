use anyhow::Result;
use chip_view_backend::{BackendSession, OverviewBatch, QueryRect, RenderBatch, RenderVertex};
use eframe::egui::{self, Color32, Pos2, Rect, Shape, Stroke, Vec2};
use serde::Serialize;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;

pub(crate) struct NativeBackendView {
    session: BackendSession,
    bounds: [i32; 4],
    batch: RenderBatch,
    overview: Option<OverviewBatch>,
    batch_viewport: Option<[i32; 4]>,
    center: [f64; 2],
    zoom: f32,
    selected: Option<u64>,
    trace_path: Option<std::path::PathBuf>,
}

impl NativeBackendView {
    pub(crate) fn open(technology: &Path, library: &Path, design: &Path) -> Result<Self> {
        let session = BackendSession::open_binary(
            &technology.to_string_lossy(),
            &library.to_string_lossy(),
            &design.to_string_lossy(),
        )?;
        Self::from_session(session)
    }

    pub(crate) fn open_lef_def(def: &Path, lefs: &[std::path::PathBuf]) -> Result<Self> {
        let lef_paths = lefs
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        let session = BackendSession::open_lef_def(&lef_paths, &def.to_string_lossy())?;
        Self::from_session(session)
    }

    fn from_session(session: BackendSession) -> Result<Self> {
        let summary = session.summary();
        anyhow::ensure!(
            summary.has_bounds,
            "ECCDB design has no DIEAREA or usable bounds"
        );
        let bounds = [summary.ll_x, summary.ll_y, summary.ur_x, summary.ur_y];
        Ok(Self {
            bounds,
            session,
            batch: RenderBatch {
                primitives: Vec::new(),
                vertices: Vec::new(),
                geometry_epoch: summary.geometry_epoch,
            },
            overview: None,
            batch_viewport: None,
            center: [
                (f64::from(summary.ll_x) + f64::from(summary.ur_x)) * 0.5,
                (f64::from(summary.ll_y) + f64::from(summary.ur_y)) * 0.5,
            ],
            zoom: 1.0,
            selected: None,
            trace_path: std::env::var_os("ECOS_NATIVE_BACKEND_TRACE").map(Into::into),
        })
    }

    fn scale_for(&self, canvas: Rect) -> f32 {
        let world_width = (i64::from(self.bounds[2]) - i64::from(self.bounds[0])).max(1) as f32;
        let world_height = (i64::from(self.bounds[3]) - i64::from(self.bounds[1])).max(1) as f32;
        (canvas.width() / world_width).min(canvas.height() / world_height) * self.zoom
    }

    fn screen_point(&self, point: RenderVertex, canvas: Rect, scale: f32) -> Pos2 {
        let origin = Pos2::new(
            canvas.center().x - (self.center[0] - f64::from(self.bounds[0])) as f32 * scale,
            canvas.center().y - (f64::from(self.bounds[3]) - self.center[1]) as f32 * scale,
        );
        Pos2::new(
            origin.x + (i64::from(point.x) - i64::from(self.bounds[0])) as f32 * scale,
            origin.y + (i64::from(self.bounds[3]) - i64::from(point.y)) as f32 * scale,
        )
    }

    fn points(&self, first: usize, count: usize, canvas: Rect, scale: f32) -> Vec<Pos2> {
        self.batch.vertices[first..first + count]
            .iter()
            .copied()
            .map(|point| self.screen_point(point, canvas, scale))
            .collect()
    }

    fn viewport(&self, canvas: Rect, scale: f32) -> [i32; 4] {
        let half_width = f64::from(canvas.width() / scale) * 0.5;
        let half_height = f64::from(canvas.height() / scale) * 0.5;
        let clamp = |value: f64| {
            value
                .round()
                .clamp(f64::from(i32::MIN), f64::from(i32::MAX)) as i32
        };
        [
            clamp(self.center[0] - half_width),
            clamp(self.center[1] - half_height),
            clamp(self.center[0] + half_width),
            clamp(self.center[1] + half_height),
        ]
    }
}

impl eframe::App for NativeBackendView {
    fn update(&mut self, context: &egui::Context, _frame: &mut eframe::Frame) {
        egui::CentralPanel::default().show(context, |ui| {
            let (display_count, display_epoch, display_mode) = self.overview.as_ref().map_or(
                (self.batch.primitives.len(), self.batch.geometry_epoch, "exact"),
                |overview| (overview.tiles.len(), overview.geometry_epoch, "overview"),
            );
            ui.label(format!(
                "ECCDB native backend · {display_mode} · {display_count} records · epoch {display_epoch} · zoom {:.2}× · selected {:?}",
                self.zoom, self.selected,
            ));
            let (response, painter) = ui.allocate_painter(
                ui.available_size(),
                egui::Sense::click_and_drag(),
            );
            painter.rect_filled(response.rect, 0.0, Color32::from_rgb(18, 23, 30));
            let canvas = response.rect.shrink2(Vec2::splat(16.0));
            let mut changed = false;
            let scale = self.scale_for(canvas).max(f32::MIN_POSITIVE);
            if response.dragged() {
                let delta = response.drag_delta();
                self.center[0] -= f64::from(delta.x / scale);
                self.center[1] += f64::from(delta.y / scale);
                changed |= delta != Vec2::ZERO;
            }
            if response.hovered() {
                let scroll = ui.input(|input| input.smooth_scroll_delta.y);
                if scroll != 0.0 {
                    self.zoom = (self.zoom * (scroll * 0.0015).exp()).clamp(0.05, 200.0);
                    changed = true;
                }
            }
            let scale = self.scale_for(canvas).max(f32::MIN_POSITIVE);
            let viewport = self.viewport(canvas, scale);
            let overview_level = (2.0 - self.zoom.log2()).round().clamp(0.0, 15.0) as u8;
            let use_overview = self.zoom < 0.8;
            if use_overview {
                if changed || self.overview.as_ref().is_none_or(|overview| overview.level != overview_level) {
                    self.overview = Some(self.session.query_overview(
                        &QueryRect {
                            ll_x: viewport[0],
                            ll_y: viewport[1],
                            ur_x: viewport[2],
                            ur_y: viewport[3],
                        },
                        overview_level,
                    ));
                }
            } else if changed || self.batch_viewport != Some(viewport) {
                self.batch = self.session.query_render(
                    &QueryRect {
                        ll_x: viewport[0],
                        ll_y: viewport[1],
                        ur_x: viewport[2],
                        ur_y: viewport[3],
                    },
                    &[],
                );
                self.batch_viewport = Some(viewport);
                self.overview = None;
            }
            if response.clicked() {
                if let Some(pointer) = response.interact_pointer_pos() {
                    let world_x = self.center[0]
                        + f64::from(pointer.x - canvas.center().x) / f64::from(scale);
                    let world_y = self.center[1]
                        - f64::from(pointer.y - canvas.center().y) / f64::from(scale);
                    let hit = self.session.hit_test(
                        world_x
                            .round()
                            .clamp(f64::from(i32::MIN), f64::from(i32::MAX))
                            as i32,
                        world_y
                            .round()
                            .clamp(f64::from(i32::MIN), f64::from(i32::MAX))
                            as i32,
                        (5.0 / scale).ceil().clamp(0.0, i32::MAX as f32) as i32,
                        &[],
                    );
                    self.selected = (hit != u64::MAX).then_some(hit);
                }
            }
            self.record_frame(viewport, response.hovered(), response.dragged(), response.drag_stopped(), response.drag_delta(), response.clicked());
            if let Some(overview) = &self.overview {
                for tile in &overview.tiles {
                    let bounds = Rect::from_two_pos(
                        self.screen_point(
                            RenderVertex { x: tile.occupied_ll_x, y: tile.occupied_ur_y },
                            canvas,
                            scale,
                        ),
                        self.screen_point(
                            RenderVertex { x: tile.occupied_ur_x, y: tile.occupied_ll_y },
                            canvas,
                            scale,
                        ),
                    );
                    let alpha = (32 + tile.shape_count.max(1).ilog2().min(180)) as u8;
                    painter.rect_filled(bounds, 0.0, Color32::from_rgba_unmultiplied(75, 142, 181, alpha));
                }
            }
            if self.overview.is_none() {
                for selected_pass in [false, true] {
                  for primitive in &self.batch.primitives {
                    let selected = self.selected == Some(primitive.entity_id);
                    if selected != selected_pass { continue; }
                    let points = self.points(
                        primitive.first_vertex as usize,
                        primitive.vertex_count as usize,
                        canvas,
                        scale,
                    );
                    let color = if selected {
                        Color32::from_rgb(255, 190, 64)
                    } else {
                        Color32::from_rgb(102, 196, 224)
                    };
                    let stroke = Stroke::new(1.5, color);
                    match primitive.kind {
                        1 if points.len() >= 2 => {
                            painter.line_segment([points[0], points[1]], stroke);
                        }
                        2 if points.len() >= 4 => {
                            painter.add(Shape::closed_line(points, stroke));
                        }
                        3 if points.len() >= 3 => {
                            painter.add(Shape::convex_polygon(
                                points,
                                Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), 36),
                                stroke,
                            ));
                        }
                        4 if !points.is_empty() => {
                            painter.circle_filled(points[0], 2.5, stroke.color);
                        }
                        _ => {}
                    }
                  }
                }
            }
        });
    }
}

impl NativeBackendView {
    fn record_frame(
        &self,
        viewport: [i32; 4],
        hovered: bool,
        dragged: bool,
        drag_stopped: bool,
        drag_delta: Vec2,
        clicked: bool,
    ) {
        let Some(path) = &self.trace_path else {
            return;
        };
        #[derive(Serialize)]
        struct Frame {
            viewport: [i32; 4],
            zoom: f32,
            primitive_count: usize,
            overview_tile_count: usize,
            vertex_count: usize,
            geometry_epoch: u64,
            selected: Option<u64>,
            center: [f64; 2],
            hovered: bool,
            dragged: bool,
            drag_stopped: bool,
            drag_delta: [f32; 2],
            clicked: bool,
        }
        let frame = Frame {
            viewport,
            zoom: self.zoom,
            primitive_count: self.batch.primitives.len(),
            overview_tile_count: self
                .overview
                .as_ref()
                .map_or(0, |overview| overview.tiles.len()),
            vertex_count: self.batch.vertices.len(),
            geometry_epoch: self.batch.geometry_epoch,
            selected: self.selected,
            center: self.center,
            hovered,
            dragged,
            drag_stopped,
            drag_delta: [drag_delta.x, drag_delta.y],
            clicked,
        };
        let Ok(mut output) = OpenOptions::new().create(true).append(true).open(path) else {
            return;
        };
        let _ = serde_json::to_writer(&mut output, &frame);
        let _ = output.write_all(b"\n");
    }
}
