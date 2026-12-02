//! Opt-in X11/Vulkan audit of continuous playback against a frozen real flow.
use super::ReplayApp;
use eframe::App;
use std::{
    collections::BTreeSet,
    path::PathBuf,
    time::{Duration, Instant},
};

const TRANSITION: &str = "verify-mid-transition-no-black.png";
const COLLAPSED: &str = "verify-rolling-log-collapsed.png";
const EXPANDED: &str = "verify-rolling-log-expanded.png";

struct Audit {
    app: ReplayApp,
    directory: PathBuf,
    deadline: Instant,
    started: bool,
    pending_step: Option<usize>,
    transitions: usize,
    prefetch_hits: usize,
    pending_frames: usize,
    last_offset: (usize, f32),
    scroll_frames: usize,
    expanded_since: Option<Instant>,
    requested: BTreeSet<&'static str>,
    saved: BTreeSet<&'static str>,
}

impl Audit {
    fn screenshot(&mut self, ctx: &egui::Context, name: &'static str) {
        if self.requested.insert(name) {
            ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(egui::UserData::new(name)));
        }
    }

    fn save_screenshots(&mut self, ctx: &egui::Context) {
        let frames = ctx.input(|input| {
            input
                .events
                .iter()
                .filter_map(|event| match event {
                    egui::Event::Screenshot {
                        user_data, image, ..
                    } => {
                        let name = *user_data.data.as_ref()?.downcast_ref::<&'static str>()?;
                        Some((name, image.clone()))
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        });
        for (name, image) in frames {
            let [width, height] = image.size;
            let sample_y = if name == TRANSITION {
                height / 2
            } else {
                // The log sits immediately above the scrub track and playback controls.
                height - 85
            };
            let colors: BTreeSet<_> = (sample_y - 20..sample_y + 20)
                .flat_map(|y| (20..width / 2).step_by(2).map(move |x| (x, y)))
                .map(|(x, y)| image.pixels[y * width + x].to_array())
                .collect();
            assert!(
                colors.len() > 8,
                "{name}: captured viewport has only {} colors",
                colors.len()
            );
            let pixels: Vec<u8> = image
                .pixels
                .iter()
                .flat_map(|color| color.to_array())
                .collect();
            let filename = self.directory.join(name);
            image::save_buffer(
                &filename,
                &pixels,
                width as u32,
                height as u32,
                image::ColorType::Rgba8,
            )
            .unwrap();
            self.saved.insert(name);
            println!("Saved {}", filename.display());
        }
    }

    fn assert_visible(&self, ctx: &egui::Context) {
        assert!(self.app.displayed_scene().unwrap().revision.is_some());
        ctx.graphics(|layers| {
            let mut report = false;
            let mut gpu = false;
            for shape in layers
                .get(egui::LayerId::background())
                .unwrap()
                .all_entries()
            {
                match &shape.shape {
                    egui::Shape::Text(text) => assert!(
                        !matches!(
                            text.galley.text(),
                            "Waiting for the first captured layout"
                                | "Preparing synchronized 3D…"
                                | "No physical layout in this stage"
                        ),
                        "{}: {}",
                        self.app.catalog.steps[self.app.step].name,
                        text.galley.text(),
                    ),
                    egui::Shape::Rect(rect) => {
                        report |= rect.fill == egui::Color32::from_rgb(12, 29, 45)
                            && rect.rect.height() > 80.0;
                    }
                    egui::Shape::Callback(callback) => {
                        gpu |= callback.rect.height() > 150.0 && callback.rect.width() > 200.0;
                    }
                    _ => {}
                }
            }
            assert!(
                if self.app.is_report_only_display() {
                    report
                } else {
                    gpu
                },
                "No viewport drawing for {} (displaying {})",
                self.app.catalog.steps[self.app.step].name,
                self.app.catalog.steps[self.app.displayed_step()].name,
            );
        });
    }
}

impl App for Audit {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        assert!(
            Instant::now() < self.deadline,
            "Timed out at stage {}",
            self.app.step
        );
        self.save_screenshots(ctx);
        if !self.started && self.app.preparation.is_none() && self.app.pending.is_none() {
            assert!(self.app.view3d.enabled);
            self.started = true;
            self.app.playing = true;
        }
        self.app.update(ctx, frame);
        assert!(self.app.error.is_empty(), "{}", self.app.error);
        assert!(
            self.app.view3d.error.is_empty(),
            "{}",
            self.app.view3d.error
        );
        if !self.started {
            ctx.request_repaint();
            return;
        }

        if self.app.is_step_transition_pending() {
            self.pending_frames += usize::from(self.app.pending.is_some());
            self.pending_step = Some(self.app.step);
            assert_eq!(self.app.displayed_step() + 1, self.app.step);
            self.assert_visible(ctx);
            if self.app.pending.is_some() && !self.app.is_report_only_display() {
                self.screenshot(ctx, TRANSITION);
            }
        } else if let Some(step) = self.pending_step.take() {
            assert_eq!(step, self.app.displayed_step());
            self.assert_visible(ctx);
            self.transitions += 1;
            self.prefetch_hits += usize::from(self.app.step_open_cache_hit.unwrap());
            println!(
                "{} -> {}: prefetch={}",
                self.app.catalog.steps[step - 1].name,
                self.app.catalog.steps[step].name,
                self.app.step_open_cache_hit.unwrap()
            );
        }

        if self.app.playing {
            let offset = self.app.log.scroll_offset();
            if self.last_offset.0 == self.app.step && offset > self.last_offset.1 + 0.1 {
                self.scroll_frames += 1;
            } else {
                self.scroll_frames = 0;
            }
            self.last_offset = (self.app.step, offset);
            if self.scroll_frames >= 5 {
                if !self.app.log_expanded {
                    self.screenshot(ctx, COLLAPSED);
                } else if self
                    .expanded_since
                    .is_some_and(|instant| instant.elapsed() >= Duration::from_millis(250))
                {
                    self.screenshot(ctx, EXPANDED);
                }
            }
            if !self.app.log_expanded && self.saved.contains(COLLAPSED) {
                self.app.log_expanded = true;
                self.expanded_since = Some(Instant::now());
                self.scroll_frames = 0;
            }
        } else if self.app.step + 1 == self.app.plans.len() {
            assert_eq!(self.transitions + 1, self.app.plans.len());
            assert!(self.prefetch_hits > 0);
            assert_eq!(self.saved.len(), 3, "{:?}", self.saved);
            println!(
                "{} transitions, {} retained frames, {} prefetch hits",
                self.transitions, self.pending_frames, self.prefetch_hits
            );
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
        }
    }
}

#[test]
#[ignore = "requires Xvfb, a hardware Vulkan adapter, ECOS_REPLAY_TEST_CATALOG and ECOS_REPLAY_TRANSITION_EVIDENCE"]
fn real_vulkan_continuous_step_transitions_and_rolling_log() {
    use winit::platform::x11::EventLoopBuilderExtX11;
    let catalog = PathBuf::from(std::env::var_os("ECOS_REPLAY_TEST_CATALOG").unwrap());
    let directory = PathBuf::from(std::env::var_os("ECOS_REPLAY_TRANSITION_EVIDENCE").unwrap());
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
        "Replay transition audit",
        options,
        Box::new(move |cc| {
            let adapter = cc.wgpu_render_state.as_ref().unwrap().adapter.get_info();
            println!("GPU: {adapter:?}");
            assert_eq!(adapter.backend, wgpu::Backend::Vulkan);
            assert_ne!(adapter.device_type, wgpu::DeviceType::Cpu, "{adapter:?}");
            let mut app = ReplayApp::open(&catalog)?;
            app.configure_renderer(cc);
            app.maximize_on_open = false;
            Ok(Box::new(Audit {
                app,
                directory,
                deadline: Instant::now() + Duration::from_secs(600),
                started: false,
                pending_step: None,
                transitions: 0,
                prefetch_hits: 0,
                pending_frames: 0,
                last_offset: (usize::MAX, 0.0),
                scroll_frames: 0,
                expanded_since: None,
                requested: BTreeSet::new(),
                saved: BTreeSet::new(),
            }))
        }),
    )
    .unwrap();
}
