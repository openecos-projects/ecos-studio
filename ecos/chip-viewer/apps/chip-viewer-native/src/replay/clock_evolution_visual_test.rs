//! Deterministic screenshots at points inside the real Cinema transitions.
use super::*;
use crate::replay::layout::ViewMode;
use eframe::App;
use std::{path::PathBuf, time::Instant};

const SHOTS: [(&str, ViewMode, &str); 4] = [
    (
        "placement",
        ViewMode::Split,
        "verify-w1-placement-map-morph.png",
    ),
    ("cts", ViewMode::Split, "verify-w1-cts-clock-evolution.png"),
    (
        "filler",
        ViewMode::Split,
        "verify-w1-filler-3stage-clock.png",
    ),
    (
        "placement",
        ViewMode::ThreeD,
        "verify-w1-placement-3d-relief.png",
    ),
];

struct Capture {
    app: ReplayApp,
    output: PathBuf,
    shot: usize,
    selected: bool,
    requested: bool,
    deadline: Instant,
}

impl Capture {
    fn step(&self, name: &str) -> usize {
        self.app
            .catalog
            .steps
            .iter()
            .position(|step| super::super::step_kind(&step.name) == name)
            .unwrap()
    }

    fn print_recorded_results(&self) {
        for stage in &self.app.clock_evolution.comparison.stages {
            println!(
                "{}: sinks={} buffers={} max_level={} min_arrival_ns={:?} max_arrival_ns={:?} skew_ns={:?} max_slew_ns={:?} sink_arrivals={}",
                stage.label, stage.sinks, stage.buffers, stage.max_level, stage.min_arrival_ns,
                stage.max_arrival_ns, stage.skew_ns, stage.max_slew_ns, stage.sink_arrivals_ns.len(),
            );
        }
        for name in ["placement", "diffsizing", "cts"] {
            let filter = self.app.plans[self.step(name)].cinema.as_ref().unwrap();
            let labels: Vec<_> = filter.maps.iter().map(|map| map.label.as_str()).collect();
            println!(
                "{name}: {} maps, {:.2} s, {labels:?}",
                labels.len(),
                filter.map_seconds()
            );
        }
    }

    fn seek(&mut self) {
        let (name, mode, _) = SHOTS[self.shot];
        let step = self.step(name);
        let plan = &self.app.plans[step];
        let filter = plan.cinema.as_ref().unwrap();
        let offset = if name == "placement" {
            let label = if self.shot == 0 {
                "rudy_horizontal"
            } else {
                "place_lut_rudy_union"
            };
            let clips = filter.maps.iter();
            let before: f64 = clips
                .take_while(|map| !map.label.ends_with(label))
                .map(|map| map.seconds)
                .sum();
            assert!(before > 0.0 && before < filter.map_seconds());
            filter.hold + before + 0.09
        } else if name == "cts" {
            filter.hold * 0.32
        } else {
            filter.hold * 0.79
        };
        let position = self.app.starts[step] + plan.process_seconds + offset;
        self.app.set_view_mode(mode);
        self.app.select(step, position, false);
        self.selected = true;
    }
}

impl App for Capture {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        assert!(
            Instant::now() < self.deadline,
            "Shot {} timed out",
            self.shot
        );
        if let Some(image) = ctx.input(|input| {
            input.events.iter().find_map(|event| {
                if let egui::Event::Screenshot { image, .. } = event {
                    Some(image.clone())
                } else {
                    None
                }
            })
        }) {
            assert_eq!(image.size, [1600, 960]);
            let pixels: Vec<_> = image
                .pixels
                .iter()
                .flat_map(|pixel| pixel.to_array())
                .collect();
            let path = self.output.join(SHOTS[self.shot].2);
            image::save_buffer(&path, &pixels, 1600, 960, image::ColorType::Rgba8).unwrap();
            println!(
                "{} · {} bytes",
                path.display(),
                path.metadata().unwrap().len()
            );
            self.shot += 1;
            self.selected = false;
            self.requested = false;
        }
        if self.shot == SHOTS.len() {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }
        if self.app.preparation.is_none()
            && self.app.pending.is_none()
            && self.app.clock_evolution.receiver.is_none()
            && !self.selected
        {
            if self.shot == 0 {
                self.print_recorded_results();
                assert_eq!(self.app.clock_evolution.comparison.stages.len(), 3);
            }
            self.seek();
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
            && self.app.clock_load.is_none()
            && !self.app.is_step_transition_pending()
        {
            let (name, mode, _) = SHOTS[self.shot];
            assert!(self.app.effective_view_mode() == mode);
            if name == "placement" {
                assert!(self.app.current_phase().starts_with("Map "));
                assert!(self.app.maps.active_range().is_some());
                println!("{}", self.app.current_phase());
            } else {
                assert_eq!(
                    self.app.clock_stages().len(),
                    if name == "cts" { 2 } else { 3 }
                );
                assert!(
                    self.app.clock_overlay.len() > 0,
                    "{}",
                    self.app.clock_overlay.error
                );
                println!(
                    "{name} wavefront: progress={:?}, branches={}, missing={}",
                    self.app.clock_progress(),
                    self.app.clock_overlay.len(),
                    self.app.clock_overlay.missing
                );
            }
            ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(egui::UserData::default()));
            self.requested = true;
        }
        ctx.request_repaint_after(Duration::from_millis(30));
    }
}

#[test]
#[ignore = "requires ECOS_REPLAY_TEST_CATALOG, Xvfb, a hardware Vulkan adapter and ECOS_REPLAY_WAVE1_EVIDENCE"]
fn real_vulkan_heatmap_morph_and_clock_evolution() {
    use winit::platform::x11::EventLoopBuilderExtX11;

    let catalog = PathBuf::from(std::env::var_os("ECOS_REPLAY_TEST_CATALOG").unwrap());
    let output = PathBuf::from(std::env::var_os("ECOS_REPLAY_WAVE1_EVIDENCE").unwrap());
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
        "Replay Heatmap and Clock Evolution",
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
                selected: false,
                requested: false,
                deadline: Instant::now() + Duration::from_secs(300),
            }))
        }),
    )
    .unwrap();
}
