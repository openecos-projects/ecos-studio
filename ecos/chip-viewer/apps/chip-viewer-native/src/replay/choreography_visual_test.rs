//! Visual verification using the read-only Replay recording.
use super::*;
use crate::replay::plan::Kind;

enum Target {
    Corner {
        view: usize,
        elapsed: f64,
    },
    Result {
        kind: &'static str,
        label: &'static str,
    },
    Frame {
        sequence: usize,
        fraction: f64,
    },
}

struct Sample {
    stage: &'static str,
    target: Target,
    view: ViewMode,
    image: &'static str,
}

const SAMPLES: [Sample; 4] = [
    Sample {
        stage: "sta",
        target: Target::Corner {
            view: 1,
            elapsed: 2.54,
        },
        view: ViewMode::Split,
        image: "verify-sta-40paths-enhanced.png",
    },
    Sample {
        stage: "placement",
        target: Target::Frame {
            sequence: 2,
            fraction: 0.57,
        },
        view: ViewMode::Split,
        image: "verify-placement-motion-trails.png",
    },
    Sample {
        stage: "routing",
        target: Target::Frame {
            sequence: 5,
            fraction: 0.91,
        },
        view: ViewMode::Split,
        image: "verify-routing-dr-beacons.png",
    },
    Sample {
        stage: "routing",
        target: Target::Frame {
            sequence: 9,
            fraction: 0.5,
        },
        view: ViewMode::ThreeD,
        image: "verify-routing-dr-clean.png",
    },
];

const LAYER_SAMPLES: [Sample; 5] = [
    Sample {
        stage: "emir",
        target: Target::Result {
            kind: "ir",
            label: "VDD · IR drop",
        },
        view: ViewMode::ThreeD,
        image: "verify-3d-emir-clear.png",
    },
    Sample {
        stage: "power_analysis",
        target: Target::Result {
            kind: "power",
            label: "total power [W]",
        },
        view: ViewMode::ThreeD,
        image: "verify-3d-power-clear.png",
    },
    Sample {
        stage: "sta",
        target: Target::Corner {
            view: 1,
            elapsed: 2.54,
        },
        view: ViewMode::Split,
        image: "verify-3d-sta-crystal.png",
    },
    Sample {
        stage: "routing",
        target: Target::Frame {
            sequence: 5,
            fraction: 0.87,
        },
        view: ViewMode::ThreeD,
        image: "verify-3d-routing-weave.png",
    },
    Sample {
        stage: "routing",
        target: Target::Frame {
            sequence: 6,
            fraction: 0.84,
        },
        view: ViewMode::ThreeD,
        image: "verify-3d-routing-xray-reroute.png",
    },
];

struct Choreography {
    app: ReplayApp,
    directory: PathBuf,
    samples: &'static [Sample],
    index: usize,
    selected: bool,
    requested: bool,
    settled: Option<Instant>,
    deadline: Instant,
}

impl Choreography {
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
        for stage in ["placement", "routing", "sta"] {
            let plan = &self.app.plans[self.stage(stage)];
            println!(
                "{stage}: {:.6} s total, {:.6} s process",
                plan.seconds, plan.process_seconds
            );
        }
        println!(
            "Cinema: {} steps, {:.6} s total",
            self.app.plans.len(),
            self.app.total
        );
        let plan = &self.app.plans[self.stage("placement")];
        for sequence in [2, 7, 8] {
            let clip = plan
                .clips
                .iter()
                .find(|clip| clip.frame == sequence)
                .unwrap();
            assert_eq!(
                clip.kind,
                Kind::Motion,
                "old placement hint at frame {sequence}"
            );
        }
    }

    fn select(&mut self, sample: &Sample) {
        let step = self.stage(sample.stage);
        let plan = &self.app.plans[step];
        let local = match sample.target {
            Target::Result { kind, label } => {
                let filter = plan.cinema.as_ref().unwrap();
                plan.process_seconds
                    + filter.hold
                    + filter.view_offset(kind, label).unwrap()
                    + 0.92 * filter.view_duration(kind, label).unwrap()
            }
            Target::Corner { view, elapsed } => {
                let filter = plan.cinema.as_ref().unwrap();
                let clip = &filter.views[view];
                assert_eq!(clip.items, 40);
                assert_eq!(clip.kind, "timing");
                plan.process_seconds
                    + filter.hold
                    + filter.view_offset(&clip.kind, &clip.label).unwrap()
                    + elapsed
            }
            Target::Frame { sequence, fraction } => {
                let clip = plan
                    .clips
                    .iter()
                    .find(|clip| clip.frame == sequence)
                    .unwrap();
                clip.start + fraction * (clip.end - clip.start)
            }
        };
        self.app.playing = false;
        self.app.set_view_mode(sample.view);
        self.app.select(step, self.app.starts[step] + local, false);
    }

    fn verify(&self, sample: &Sample) {
        let rec = self.app.recording.as_ref().unwrap();
        if let Target::Frame { sequence, .. } = sample.target {
            assert_eq!(rec.scene.revision, Some(sequence));
        }
        match sample.stage {
            "emir" | "power_analysis" => {
                let Target::Result { kind, label } = sample.target else {
                    unreachable!()
                };
                assert_eq!(
                    self.app.analysis.selected_description(),
                    Some((kind, label))
                );
                assert!(
                    self.app.analysis.error.is_empty(),
                    "{}",
                    self.app.analysis.error
                );
                if kind == "ir" {
                    println!("{}", self.app.analysis.ir_summary().unwrap());
                }
            }
            "sta" => {
                let phase = self.app.current_phase();
                assert!(phase.starts_with("Corner 2/5 · MIN_m40/RCbest"), "{phase}");
                assert!(
                    self.app.analysis.error.is_empty(),
                    "{}",
                    self.app.analysis.error
                );
            }
            "placement" => {
                assert!(self.app.motion.active());
                assert!(self.app.canvas_cache.gpu_animated);
                assert_eq!(self.app.motion.trails(&rec.scene).count(), 128);
            }
            "routing" => {
                assert!(!self.app.view3d.scene.as_ref().unwrap().simplified);
                let expected = match rec.scene.revision {
                    Some(5) => 192,
                    Some(6) => 37,
                    Some(9) => 0,
                    other => panic!("Unexpected routing checkpoint {other:?}"),
                };
                let frame = self.app.routing_frame().unwrap();
                assert_eq!(frame.metrics["violations"].as_u64(), Some(expected));
                let violations = rec
                    .scene
                    .objects
                    .values()
                    .filter(|o| o.kind == "route_violation");
                assert_eq!(violations.clone().count() as u64, expected);
                if expected > 0 {
                    assert!(self.app.reveal.active());
                    assert_eq!(self.app.reroute_spotlight(), expected == 37);
                    if matches!(
                        sample.image,
                        "verify-3d-routing-weave.png" | "verify-3d-routing-xray-reroute.png"
                    ) {
                        assert_eq!(self.app.reveal.label(), "wire · MET4");
                        let scene = self.app.view3d.scene.as_ref().unwrap();
                        let routes = scene.instances.iter().filter(|inst| inst._pad[1] == 2);
                        let active = routes.clone().filter(|inst| inst.animation[2] == 1.0);
                        let progress = self.app.reveal.progress().unwrap();
                        assert!(active.clone().any(|inst| {
                            let [start, duration, _, _] = inst.animation;
                            (start..start + duration).contains(&progress)
                        }));
                        if expected == 37 {
                            let count = active.count();
                            let total = routes.count();
                            assert!(count > 0 && count < total / 10);
                            println!("Reroute: {count} changed routing shapes of {total}");
                        }
                    }
                    let layers = violations
                        .map(|o| &o.layer)
                        .collect::<std::collections::BTreeSet<_>>();
                    assert!(layers.len() > 1);
                    println!(
                        "Detailed route: {expected} hotspots on {layers:?}, {}",
                        self.app.reveal.label()
                    );
                }
            }
            _ => unreachable!(),
        }
        assert!(self.app.view3d.scene.is_some());
        println!("{}: {}", sample.image, self.app.current_phase());
    }
}

impl App for Choreography {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        assert!(
            Instant::now() < self.deadline,
            "Capture {} timed out",
            self.index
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
            let path = self.directory.join(self.samples[self.index].image);
            image::save_buffer(&path, &pixels, 1600, 960, image::ColorType::Rgba8).unwrap();
            println!("Saved {}", path.display());
            self.index += 1;
            self.selected = false;
            self.requested = false;
            self.settled = None;
        }

        let Some(sample) = self.samples.get(self.index) else {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        };
        if self.app.preparation.is_none() && self.app.pending.is_none() && !self.selected {
            assert_eq!(self.app.playback_mode, PlaybackMode::Cinema);
            if self.index == 0 {
                self.print_plan();
            }
            self.select(sample);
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
            && self.settled.get_or_insert_with(Instant::now).elapsed() >= Duration::from_millis(650)
        {
            self.verify(sample);
            ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(egui::UserData::default()));
            self.requested = true;
        }
        ctx.request_repaint();
    }
}

#[test]
#[ignore = "requires ECOS_REPLAY_TEST_CATALOG, Xvfb, a hardware Vulkan adapter and ECOS_REPLAY_CHOREOGRAPHY_EVIDENCE"]
fn real_vulkan_sta_placement_and_routing_choreography() {
    run_capture(&SAMPLES, "ECOS_REPLAY_CHOREOGRAPHY_EVIDENCE");
}

#[test]
#[ignore = "requires ECOS_REPLAY_TEST_CATALOG, Xvfb, a hardware Vulkan adapter and ECOS_REPLAY_LAYER_UPGRADE_EVIDENCE"]
fn real_vulkan_analysis_ghosts_and_routing_xray() {
    run_capture(&LAYER_SAMPLES, "ECOS_REPLAY_LAYER_UPGRADE_EVIDENCE");
}

fn run_capture(samples: &'static [Sample], evidence_env: &str) {
    use winit::platform::x11::EventLoopBuilderExtX11;
    let catalog = PathBuf::from(std::env::var_os("ECOS_REPLAY_TEST_CATALOG").unwrap());
    let directory = PathBuf::from(std::env::var_os(evidence_env).unwrap());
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
        "Replay choreography audit",
        options,
        Box::new(move |cc| {
            let adapter = cc.wgpu_render_state.as_ref().unwrap().adapter.get_info();
            println!("GPU: {} ({:?})", adapter.name, adapter.backend);
            assert_eq!(adapter.backend, wgpu::Backend::Vulkan);
            assert_ne!(adapter.device_type, wgpu::DeviceType::Cpu, "{adapter:?}");
            let mut app = ReplayApp::open(&catalog)?;
            app.configure_renderer(cc);
            app.maximize_on_open = false;
            Ok(Box::new(Choreography {
                app,
                directory,
                samples,
                index: 0,
                selected: false,
                requested: false,
                settled: None,
                deadline: Instant::now() + Duration::from_secs(480),
            }))
        }),
    )
    .unwrap();
}
