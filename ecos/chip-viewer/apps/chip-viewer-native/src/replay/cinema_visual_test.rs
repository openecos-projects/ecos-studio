//! Opt-in visual audit of the transport and animated Cinema result views.
use super::{layout::ViewMode, PlaybackMode, ReplayApp};
use eframe::App;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

const TRANSPORT: &str = "verify-transport-unclipped.png";
// One-based clip index and elapsed seconds within that clip.
const VIEWS: [(&str, usize, f64, &str, &str); 3] = [
    ("sta", 2, 1.9, "Corner 2/5", "verify-sta-corner-2of5.png"),
    ("rcx", 3, 1.15, "Corner 3/9", "verify-rcx-corner-multi.png"),
    (
        "power_analysis",
        4,
        1.5,
        "View 4/4",
        "verify-power-view-multi.png",
    ),
];

struct Capture {
    app: ReplayApp,
    directory: PathBuf,
    sample: usize,
    selected: bool,
    requested: bool,
    ready_since: Option<Instant>,
    log_offset: f32,
    rolling_frames: usize,
    deadline: Instant,
}

impl Capture {
    fn stage(&self, name: &str) -> usize {
        self.app
            .catalog
            .steps
            .iter()
            .position(|s| s.name == name)
            .unwrap()
    }

    fn print_plan(&self) {
        assert_eq!(self.app.plans.len(), 21);
        for stage in ["rcx", "sta", "power_analysis", "emir"] {
            let plan = &self.app.plans[self.stage(stage)];
            let filter = plan.cinema.as_ref().unwrap();
            let views: Vec<_> = filter.views.iter().map(|v| (&v.label, v.seconds)).collect();
            println!(
                "{stage}: {:.6} s total, {:.6} s process, {:.6} s hold, {views:?}",
                plan.seconds, plan.process_seconds, filter.hold
            );
        }
        println!(
            "Cinema: {} steps, {:.6} s total",
            self.app.plans.len(),
            self.app.total
        );
    }
}

impl App for Capture {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        assert!(
            Instant::now() < self.deadline,
            "Capture {} timed out",
            self.sample
        );
        if let Some((name, image)) = ctx.input(|input| {
            input.events.iter().find_map(|event| match event {
                egui::Event::Screenshot {
                    image, user_data, ..
                } => {
                    let name = *user_data.data.as_ref()?.downcast_ref::<&'static str>()?;
                    Some((name, image.clone()))
                }
                _ => None,
            })
        }) {
            assert_eq!(image.size, [1600, 960]);
            let pixels: Vec<_> = image
                .pixels
                .iter()
                .flat_map(|pixel| pixel.to_array())
                .collect();
            let path = self.directory.join(name);
            image::save_buffer(&path, &pixels, 1600, 960, image::ColorType::Rgba8).unwrap();
            println!(
                "{} · 1600×960 · {} bytes",
                path.display(),
                path.metadata().unwrap().len()
            );
            self.sample += 1;
            self.selected = false;
            self.requested = false;
            self.ready_since = None;
        }
        if self.sample > VIEWS.len() {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }

        if self.app.preparation.is_none() && self.app.pending.is_none() && !self.selected {
            assert_eq!(self.app.playback_mode, PlaybackMode::Cinema);
            if self.sample == 0 {
                self.print_plan();
                self.app.playing = true;
            } else {
                let (stage, index, elapsed, _, _) = VIEWS[self.sample - 1];
                let step = self.stage(stage);
                let plan = &self.app.plans[step];
                let filter = plan.cinema.as_ref().unwrap();
                let clip = &filter.views[index - 1];
                let position = self.app.starts[step]
                    + plan.process_seconds
                    + filter.hold
                    + filter.view_offset(&clip.kind, &clip.label).unwrap()
                    + elapsed;
                self.app.playing = false;
                self.app.analysis_open = true;
                self.app.set_view_mode(if stage == "sta" {
                    ViewMode::Split
                } else {
                    ViewMode::TwoD
                });
                self.app.select(step, position, false);
            }
            self.selected = true;
        }
        self.app.update(ctx, frame);
        assert!(self.app.error.is_empty(), "{}", self.app.error);
        assert!(
            self.app.view3d.error.is_empty(),
            "{}",
            self.app.view3d.error
        );

        if self.selected
            && !self.requested
            && self.app.pending.is_none()
            && !self.app.is_step_transition_pending()
        {
            let name = if self.sample == 0 {
                let offset = self.app.log.scroll_offset();
                self.rolling_frames = if offset > self.log_offset + 0.1 {
                    self.rolling_frames + 1
                } else {
                    0
                };
                self.log_offset = offset;
                (self.rolling_frames >= 5).then_some(TRANSPORT)
            } else {
                let (_, _, _, prefix, name) = VIEWS[self.sample - 1];
                let phase = self.app.current_phase();
                assert!(phase.starts_with(prefix), "{phase}");
                assert!(
                    self.app.analysis.error.is_empty(),
                    "{}",
                    self.app.analysis.error
                );
                (self.ready_since.get_or_insert_with(Instant::now).elapsed()
                    >= Duration::from_millis(500))
                .then_some(name)
            };
            if let Some(name) = name {
                ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(egui::UserData::new(name)));
                self.requested = true;
            }
        }
        ctx.request_repaint();
    }
}

#[test]
#[ignore = "requires ECOS_REPLAY_TEST_CATALOG, Xvfb, a hardware Vulkan adapter and ECOS_REPLAY_CINEMA_EVIDENCE"]
fn real_vulkan_cinema_views_and_transport() {
    use winit::platform::x11::EventLoopBuilderExtX11;
    let catalog = PathBuf::from(std::env::var_os("ECOS_REPLAY_TEST_CATALOG").unwrap());
    let directory = PathBuf::from(std::env::var_os("ECOS_REPLAY_CINEMA_EVIDENCE").unwrap());
    std::fs::create_dir_all(&directory).unwrap();
    let mut options = crate::create_native_options(crate::RenderMode::Gpu, wgpu::Backends::VULKAN);
    options.viewport = options
        .viewport
        .with_inner_size([1600.0, 960.0])
        .with_maximized(false);
    options.event_loop_builder = Some(Box::new(|builder| {
        builder.with_any_thread(true);
    }));
    eframe::run_native(
        "Replay Cinema audit",
        options,
        Box::new(move |cc| {
            let adapter = cc.wgpu_render_state.as_ref().unwrap().adapter.get_info();
            println!("GPU: {adapter:?}");
            assert_eq!(adapter.backend, wgpu::Backend::Vulkan);
            assert_ne!(adapter.device_type, wgpu::DeviceType::Cpu, "{adapter:?}");
            let mut app = ReplayApp::open(&catalog)?;
            app.configure_renderer(cc);
            app.maximize_on_open = false;
            Ok(Box::new(Capture {
                app,
                directory,
                sample: 0,
                selected: false,
                requested: false,
                ready_since: None,
                log_offset: 0.0,
                rolling_frames: 0,
                deadline: Instant::now() + Duration::from_secs(180),
            }))
        }),
    )
    .unwrap();
}

#[path = "choreography_visual_test.rs"]
mod choreography;
