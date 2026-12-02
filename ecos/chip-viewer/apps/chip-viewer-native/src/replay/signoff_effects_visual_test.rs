//! Opt-in Vulkan framebuffer captures of the live signoff effects.
use super::{data::Recording, layout::ViewMode, signoff_cards, step_kind, ReplayApp};
use eframe::App;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

const SHOTS: [(&str, ViewMode, &str); 4] = [
    ("drc", ViewMode::Split, "verify-w2-drc-laser-strip.png"),
    ("rcx", ViewMode::ThreeD, "verify-w2-rcx-fluorescent.png"),
    (
        "poweranalysis",
        ViewMode::ThreeD,
        "verify-w2-power-peak-3d.png",
    ),
    (
        "harden",
        ViewMode::ThreeD,
        "verify-w2-harden-iridescent.png",
    ),
];

struct Capture {
    app: ReplayApp,
    output: PathBuf,
    shot: usize,
    selected: Option<Instant>,
    requested: bool,
    deadline: Instant,
}

impl Capture {
    fn seek(&mut self) {
        let (kind, mode, _) = SHOTS[self.shot];
        let step = self
            .app
            .catalog
            .steps
            .iter()
            .position(|step| step_kind(&step.name) == kind)
            .unwrap();
        let plan = &self.app.plans[step];
        let filter = plan.cinema.as_ref().unwrap();
        let mut position = self.app.starts[step] + plan.process_seconds + filter.hold;
        match kind {
            "drc" => {
                let record = Recording::open(
                    &self.app.catalog.workspace,
                    self.app.catalog.steps[step].manifest.as_ref().unwrap(),
                )
                .unwrap();
                let layers = super::layer_focus::routing_layers(&record).unwrap().len();
                assert!(layers >= 3);
                let duration = super::drc_review::duration(layers);
                position +=
                    filter.views[0].seconds * (2.5 / layers as f64) * ((duration - 1.0) / duration);
            }
            "rcx" => position += filter.views[0].seconds * 0.39,
            "poweranalysis" => {
                let last = filter.views.last().unwrap();
                assert_eq!(filter.views.len(), 4);
                assert!(last.label.contains("total power"));
                position += filter.views[..3]
                    .iter()
                    .map(|clip| clip.seconds)
                    .sum::<f64>();
                position += last.seconds * 0.75 * 0.85;
            }
            "harden" => {}
            _ => unreachable!(),
        }
        self.app.drawer_open = false;
        self.app.set_view_mode(mode);
        self.app.select(step, position, kind == "harden");
        self.selected = Some(Instant::now());
    }

    fn save(&mut self, ctx: &egui::Context) {
        let screenshot = ctx.input(|input| {
            input.events.iter().find_map(|event| match event {
                egui::Event::Screenshot { image, .. } => Some(image.clone()),
                _ => None,
            })
        });
        if let Some(screenshot) = screenshot {
            assert_eq!(screenshot.size, [1600, 960]);
            let pixels: Vec<_> = screenshot
                .pixels
                .iter()
                .flat_map(|pixel| pixel.to_array())
                .collect();
            let path = self.output.join(SHOTS[self.shot].2);
            image::save_buffer(&path, &pixels, 1600, 960, image::ColorType::Rgba8).unwrap();
            println!(
                "{} ({} bytes)",
                path.display(),
                path.metadata().unwrap().len()
            );
            self.shot += 1;
            self.selected = None;
            self.requested = false;
        }
    }
}

impl App for Capture {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        assert!(
            Instant::now() < self.deadline,
            "shot {} timed out",
            self.shot
        );
        self.save(ctx);
        if self.shot == SHOTS.len() {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }
        if self.selected.is_none() && self.app.preparation.is_none() && self.app.pending.is_none() {
            self.seek();
        }
        self.app.update(ctx, frame);
        assert!(self.app.error.is_empty(), "{}", self.app.error);
        assert!(
            self.app.view3d.error.is_empty(),
            "{}",
            self.app.view3d.error
        );
        if !self.requested
            && self
                .selected
                .is_some_and(|instant| instant.elapsed() > Duration::from_millis(800))
            && self.app.pending.is_none()
            && !self.app.is_step_transition_pending()
        {
            let (kind, mode, _) = SHOTS[self.shot];
            assert!(self.app.effective_view_mode() == mode);
            match kind {
                "drc" => assert_eq!(self.app.drc_scan_3d().map(|scan| scan.layer), Some(2)),
                "rcx" => assert!(self.app.analysis.active_cap_range().is_some()),
                "poweranalysis" => assert!(self.app.current_phase().starts_with("View 4/4")),
                "harden" => {
                    assert!(self.app.show_harden_signoff());
                    if signoff_cards::animation_elapsed(ctx) < 2.5 {
                        return;
                    }
                }
                _ => unreachable!(),
            }
            println!("{kind}: {}", self.app.current_phase());
            self.requested = true;
            ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(egui::UserData::default()));
        }
        ctx.request_repaint_after(Duration::from_millis(30));
    }
}

#[test]
#[ignore = "requires ECOS_REPLAY_TEST_CATALOG, Xvfb, a hardware Vulkan adapter and ECOS_REPLAY_WAVE2_EVIDENCE"]
fn real_vulkan_signoff_effects_screenshots() {
    use winit::platform::x11::EventLoopBuilderExtX11;

    let catalog = PathBuf::from(std::env::var_os("ECOS_REPLAY_TEST_CATALOG").unwrap());
    let output = PathBuf::from(std::env::var_os("ECOS_REPLAY_WAVE2_EVIDENCE").unwrap());
    std::fs::create_dir_all(&output).unwrap();
    let mut options = crate::create_native_options(crate::RenderMode::Gpu, wgpu::Backends::VULKAN);
    options.viewport = options
        .viewport
        .with_inner_size([1600.0, 960.0])
        .with_maximized(false);
    options.event_loop_builder = Some(Box::new(|builder| {
        builder.with_any_thread(true);
    }));
    eframe::run_native(
        "Replay signoff effects",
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
                output,
                shot: 0,
                selected: None,
                requested: false,
                deadline: Instant::now() + Duration::from_secs(300),
            }))
        }),
    )
    .unwrap();
}
