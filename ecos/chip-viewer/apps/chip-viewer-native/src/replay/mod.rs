//! Offline flow replay: capture loading, playback, rendering and analysis.
// Presentation groups normalize spelling without changing the recorded step identity.
fn step_kind(name: &str) -> String {
    let kind = if name.starts_with("lec@") {
        "lec"
    } else {
        name
    };
    let compact = kind.to_ascii_lowercase().replace([' ', '_', '-'], "");
    match compact.as_str() {
        "place" => "placement".into(),
        "route" => "routing".into(),
        _ => compact,
    }
}

mod analysis;
pub(crate) mod analysis_data;
mod batch;
mod cache;
mod camera_plan;
mod camera_sync;
mod canvas;
mod export;
mod export_encoder;
pub(crate) use crate::cell_style;
mod cinema;
#[cfg(all(test, target_os = "linux"))]
mod cinema_visual_test;
mod macro_io;
mod report_stage;
use cinema::PlaybackMode;
mod caption;
mod checklist;
mod clock;
mod clock_evolution;
mod clock_loader;
mod console_style;
#[cfg(all(test, target_os = "linux"))]
mod console_visual_test;
mod dashboard;
pub(crate) mod data;
mod drc_review;
mod events;
mod flow_stepper;
mod focus;
mod frame_decode;
mod geometry_analysis;
mod gpu_animation;
mod gpu_mesh;
mod index;
pub(crate) mod integrity;
mod ir;
#[cfg(all(test, target_os = "linux"))]
mod ir_validation;
mod large_frame;
mod layer_focus;
#[cfg(all(test, target_os = "linux"))]
mod layer_validation;
mod layout;
mod loader;
mod loading;
mod log;
mod log_scroll;
mod logic;
mod maps;
mod metrics;
mod motion;
mod navigation;
mod overlays3d;
mod plan;
mod playback;
mod prefetch;
pub(crate) mod rcx;
mod retained;
mod reveal;
mod route;
mod scene3d;
mod shared_scene;
mod sidebar;
mod signoff_cards;
#[cfg(all(test, target_os = "linux"))]
mod signoff_effects_visual_test;
mod startup;
mod step_metrics;
mod telemetry_drawer;
mod timing;
#[cfg(all(test, target_os = "linux"))]
mod transition_visual_test;
mod transport;
#[cfg(all(test, target_os = "linux"))]
mod ui_validation;
#[cfg(test)]
mod validation_tests;
mod verification_effects;
#[path = "canvas3d.rs"]
mod view3d;
mod viewport2d;
mod viewport3d_controls;
mod widgets;
use crate::replay::data::{read, Catalog, Recording};
use crate::replay::maps::ReplayMaps;
use crate::replay::motion::Motion;
use crate::replay::plan::StepPlan;
use crate::replay::reveal::Reveal;
use anyhow::{ensure, Context, Result};
use std::path::Path;
use std::time::Instant;

mod completion_results;

pub struct ReplayApp {
    pub sampling: large_frame::SamplingSummary,
    catalog: Catalog,
    dashboard: Option<crate::replay::dashboard::Dashboard>,
    dashboard_loading: Option<std::sync::mpsc::Receiver<crate::replay::dashboard::Dashboard>>,
    completion_results: completion_results::CompletionResults,
    log: crate::replay::log::ReplayLog,
    maximize_on_open: bool,
    analysis_open: bool,
    drawer_open: bool,
    drawer_tab: telemetry_drawer::DrawerTab,
    log_expanded: bool,
    chapters: Vec<flow_stepper::Chapter>,
    view_mode: layout::ViewMode,
    split_ratio: f32,
    sync_2d_3d_camera: bool,
    camera_sync: camera_sync::SyncState,
    export: export::PresentationExport,
    manifest_dir: std::path::PathBuf,
    starts: Vec<f64>,
    total: f64,
    step: usize,
    position: f64,
    navigation_node: Option<(usize, usize)>,
    complete: bool,
    completion_node_selected: bool,
    recording: Option<Recording>,
    retained: Option<retained::RetainedFrame>,
    pending_since: Option<Instant>,
    prefetched_key: Option<loader::PrefetchKey>,
    prefetched_log: Option<(usize, log::ReplayLog)>,
    #[cfg(test)]
    step_open_cache_hit: Option<bool>,
    clock_overlay: crate::replay::clock::ClockOverlay,
    clock_load: Option<clock_loader::ClockLoad>,
    clock_evolution: clock_evolution::ClockEvolution,
    clock_compare_view: clock_evolution::ClockCompareView,
    clock_tree: Option<crate::clock_tree::ClockTreePanel>,
    clock_tree_error: String,
    clock_tree_attempted: bool,
    error: String,
    flow_cache: std::cell::RefCell<
        Option<(
            (std::time::SystemTime, u64),
            std::sync::Arc<serde_json::Value>,
        )>,
    >,
    looping: bool,
    playing: bool,
    speed: f64,
    tick: Instant,
    zoom: f32,
    pan_2d: [f64; 2],
    plans: Vec<StepPlan>,
    playback_mode: PlaybackMode,
    loading: loading::Progress,
    first_layout_loading: bool,
    startup_progress: Option<std::path::PathBuf>,
    startup_painted: bool,
    preparation: Option<std::sync::mpsc::Receiver<Vec<StepPlan>>>,
    active_clip: Option<usize>,
    loader: crate::replay::loader::Loader,
    pending: Option<playback::PendingLoad>,
    #[cfg(test)]
    prepare_timings_ms: [f64; 3],
    checked: Instant,
    maps: ReplayMaps,
    analysis: crate::replay::analysis::ReplayAnalysis,
    route_overlay: crate::replay::route::RouteOverlay,
    logic: Option<crate::replay::logic::Logic>,
    smooth: bool,
    motion: Motion,
    reveal: Reveal,
    focus: Option<[i64; 4]>,
    macro_io: std::sync::Arc<macro_io::MacroIoCatalog>,
    clock_instances: std::sync::Arc<std::collections::HashSet<String>>,
    scene_index: crate::replay::index::SceneIndex,
    canvas_cache: crate::replay::batch::CanvasCache,
    gpu_format: Option<wgpu::TextureFormat>,
    gpu_animation_limit: usize,
    gpu_max_buffer_size: u64,
    early_result_overlay: std::cell::Cell<bool>,
    view3d: view3d::View3d,
    camera_exact: bool,
    selected_objects: std::collections::BTreeSet<String>,
}

impl ReplayApp {
    fn harden_replay_complete(&self) -> bool {
        self.complete
            && self.position >= self.starts[self.step] + self.plans[self.step].seconds
            && self.pending.is_none()
            && self.error.is_empty()
            && self.catalog.steps[self.step]
                .name
                .eq_ignore_ascii_case("harden")
    }

    fn show_harden_signoff(&self) -> bool {
        self.harden_replay_complete() && self.dashboard.as_ref().is_some_and(|data| !data.stale)
    }

    #[cfg(test)]
    fn open_inspect_for_test(path: &std::path::Path) -> anyhow::Result<Self> {
        let mut app = Self::open(path)?;
        app.playback_mode = PlaybackMode::Inspect;
        Ok(app)
    }

    pub fn configure_theme(&self, ctx: &egui::Context, theme: crate::app::UiTheme) {
        console_style::set_theme(theme);
        ctx.set_visuals(match theme {
            crate::app::UiTheme::Light => egui::Visuals::light(),
            crate::app::UiTheme::Dark => egui::Visuals::dark(),
        });
    }
    pub fn configure_renderer(&mut self, cc: &eframe::CreationContext<'_>) {
        self.view3d.configure(cc);
        if let Some(state) = &cc.wgpu_render_state {
            let limits = state.device.limits();
            if limits.max_storage_buffers_per_shader_stage > 0 {
                self.gpu_format = Some(state.target_format);
                self.gpu_animation_limit = limits.max_storage_buffer_binding_size as usize;
                self.gpu_max_buffer_size = limits.max_buffer_size;
                self.enable_renderer_3d();
                self.view3d.automatic = true;
                self.view3d.auto_spin = true;
            }
        }
    }

    fn enable_renderer_3d(&mut self) {
        self.view3d.enabled = true;
        if let Some(recording) = &self.recording {
            if self.view3d.scene.is_none() {
                self.view3d.needs_prepare = true;
                let (frame, clip) = self.pending.map_or(
                    (recording.scene.revision.unwrap_or(0), self.active_clip),
                    |pending| (pending.frame, pending.clip),
                );
                let exact = self.camera_exact && !self.completion_node_selected;
                if let Err(error) = self.request_frame(frame, clip, exact) {
                    self.fail_display(error.to_string());
                }
            }
        }
    }

    fn flow(&self) -> Result<std::sync::Arc<serde_json::Value>> {
        let path = self.catalog.workspace.join("home/flow.json");
        let metadata = path.metadata()?;
        let stamp = (metadata.modified()?, metadata.len());
        if let Some((_, value)) = self
            .flow_cache
            .borrow()
            .as_ref()
            .filter(|(s, _)| *s == stamp)
        {
            return Ok(value.clone());
        }
        let value = std::sync::Arc::new(read(&path)?);
        *self.flow_cache.borrow_mut() = Some((stamp, std::sync::Arc::clone(&value)));
        Ok(value)
    }
    fn check_flow(&self) -> Result<()> {
        let flow = self.flow()?;
        let steps = flow["steps"].as_array().context("Missing flow steps")?;
        ensure!(
            !steps
                .iter()
                .any(|s| s["state"] == "Ongoing" || s["state"] == "Running"),
            "Flow is running. Reopen Replay after completion."
        );
        if self.catalog.steps[self.step].manifest.is_some() {
            ensure!(
                steps
                    .iter()
                    .any(|s| s["name"] == self.catalog.steps[self.step].name
                        && (s["state"] == "Success"
                            || (s["state"] == "Incomplete"
                                && self
                                    .recording
                                    .as_ref()
                                    .is_none_or(|r| r.manifest.diagnostic_only)))),
                "This step result is no longer current. Rerun and reopen Replay."
            );
        }
        Ok(())
    }
    pub fn open(path: &Path) -> Result<Self> {
        let catalog: Catalog = read(path)?;
        ensure!(
            catalog.schema == "ecos.replay.catalog.v1" && !catalog.steps.is_empty(),
            "Invalid Replay catalog"
        );
        for step in &catalog.steps {
            ensure!(
                step.seconds.is_finite() && step.seconds >= 0.0,
                "Invalid step duration"
            );
        }
        let loading = loading::Progress::default();
        let preparation = Some(plan::prepare(&catalog, loading.clone()));
        let starts = vec![0.0; catalog.steps.len()];
        let total = 0.0;
        let dashboard_loading = Some(crate::replay::dashboard::prepare(&catalog));
        let app = Self {
            dashboard_loading,
            dashboard: None,
            completion_results: Default::default(),
            log: Default::default(),
            maximize_on_open: true,
            analysis_open: false,
            drawer_open: true,
            drawer_tab: Default::default(),
            log_expanded: false,
            chapters: flow_stepper::Chapter::catalog(&catalog),
            view_mode: layout::ViewMode::Split,
            split_ratio: 0.5,
            sync_2d_3d_camera: false,
            camera_sync: Default::default(),
            export: Default::default(),
            manifest_dir: path.parent().unwrap_or(Path::new(".")).to_owned(),
            clock_evolution: clock_evolution::ClockEvolution::load_async(&catalog),
            clock_compare_view: Default::default(),
            catalog,
            focus: None,
            macro_io: Default::default(),
            clock_instances: Default::default(),
            scene_index: Default::default(),
            canvas_cache: Default::default(),
            gpu_format: None,
            gpu_animation_limit: 0,
            gpu_max_buffer_size: 0,
            early_result_overlay: Default::default(),
            selected_objects: Default::default(),
            view3d: Default::default(),
            camera_exact: false,
            starts,
            total,
            step: 0,
            position: 0.0,
            navigation_node: None,
            complete: false,
            completion_node_selected: false,
            recording: None,
            retained: None,
            sampling: Default::default(),
            pending_since: None,
            prefetched_key: None,
            prefetched_log: None,
            #[cfg(test)]
            step_open_cache_hit: None,
            clock_overlay: Default::default(),
            clock_load: None,
            clock_tree: None,
            clock_tree_error: String::new(),
            clock_tree_attempted: false,
            error: String::new(),
            flow_cache: Default::default(),
            looping: false,
            playing: false,
            speed: 1.0,
            tick: Instant::now(),
            zoom: 0.82,
            pan_2d: [0.0; 2],
            plans: Vec::new(),
            playback_mode: PlaybackMode::default(),
            preparation,
            loading,
            first_layout_loading: true,
            startup_progress: None,
            startup_painted: false,
            active_clip: None,
            loader: Default::default(),
            pending: None,
            #[cfg(test)]
            prepare_timings_ms: [0.0; 3],
            checked: Instant::now(),
            maps: ReplayMaps::default(),
            analysis: Default::default(),
            route_overlay: Default::default(),
            logic: None,
            smooth: true,
            motion: Motion::default(),
            reveal: Reveal::default(),
        };
        Ok(app)
    }
}

impl eframe::App for ReplayApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        // Some X11 window managers ignore the builder's pre-map maximize hint.
        // Apply once after opening; subsequent manual window resizing is respected.
        if self.maximize_on_open {
            ctx.send_viewport_cmd(egui::ViewportCommand::Maximized(true));
            self.maximize_on_open = false;
        }
        if let Some(receiver) = &self.preparation {
            match receiver.try_recv() {
                Ok(plans) => {
                    self.accept_plans(plans);
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => {
                    egui::CentralPanel::default().show(ctx, |_| {});
                    self.loading.show(ctx, None);
                    ctx.request_repaint_after(std::time::Duration::from_millis(50));
                    return;
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    egui::CentralPanel::default().show(ctx, |ui| {
                        ui.label("Replay preparation failed. Close and reopen Replay.");
                    });
                    return;
                }
            }
        }
        if let Some(receiver) = &self.dashboard_loading {
            match receiver.try_recv() {
                Ok(data) => {
                    self.dashboard = Some(data);
                    self.dashboard_loading = None;
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    let mut data = crate::replay::dashboard::Dashboard::default();
                    data.errors
                        .push("Result loading failed; reopen Replay".into());
                    self.dashboard = Some(data);
                    self.dashboard_loading = None;
                }
                _ => {
                    ctx.request_repaint_after(std::time::Duration::from_millis(50));
                }
            }
        }
        self.poll_loader();
        if self.pending.is_none() {
            self.first_layout_loading = false;
        }
        if self.pending.is_some() {
            ctx.request_repaint_after(std::time::Duration::from_millis(16));
        }
        let now = Instant::now();
        let delta = (now - self.tick).as_secs_f64().min(0.2);
        self.tick = now;
        if now.duration_since(self.checked).as_secs_f64() >= 1.0 {
            self.checked = now;
            if let Some(data) = &mut self.dashboard {
                data.check_current();
            }
            if let Err(error) = self.check_display_current() {
                self.fail_display(error.to_string());
            }
        }
        self.poll_clock_overlay(ctx);
        self.clock_evolution.poll(ctx);
        ctx.request_repaint_after(std::time::Duration::from_secs(1));
        self.poll_export(ctx);
        if !self.export.recording() {
            self.keyboard_shortcuts(ctx);
        }
        if self.playing {
            self.advance_playback(delta);
            ctx.request_repaint();
        }
        self.prefetch_playback(ctx);
        self.command_header(ctx);
        self.transport_panel(ctx);
        self.update_completion_results(ctx);
        self.telemetry_drawer(ctx);
        let display = egui::CentralPanel::default()
            .frame(console_style::panel())
            .show(ctx, |ui| {
                console_style::style(ui);
                let viewport = ui.available_rect_before_wrap();
                self.main_views(ui);
                self.paint_loading_stage(ui, viewport);
            });
        if self.show_harden_signoff() {
            if let Some(data) = &self.dashboard {
                data.show_signoff_cards(ctx, display.response.rect);
            }
        } else {
            signoff_cards::reset_animation(ctx);
        }
        self.export_overlay(ctx);
        self.finish_startup(ctx);
        if self.first_layout_loading && self.pending.is_some() && self.error.is_empty() {
            self.loading.show(ctx, Some("Loading the first layout"));
        }
    }
}
