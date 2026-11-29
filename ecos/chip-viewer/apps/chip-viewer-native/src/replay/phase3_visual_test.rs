//! Opt-in visual acceptance for the full Replay console with a recorded minidemo flow.
use super::{data::Recording, plan::Kind, PlaybackMode, ReplayApp};
use eframe::App;
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use super::{layout::ViewMode, telemetry_drawer::DrawerTab};

struct Sample {
    name: &'static str,
    step: &'static str,
    phase: &'static str,
    offset: f64,
    mode: ViewMode,
}

use ViewMode::{Split, ThreeD, TwoD};

const SAMPLES: [Sample; 12] = [
    Sample {
        name: "01-synthesis-console",
        step: "synthesis",
        phase: "final_netlist",
        offset: 0.95,
        mode: TwoD,
    },
    Sample {
        name: "04-pdn-split",
        step: "post_floorplan",
        phase: "pdn_complete",
        offset: 0.94,
        mode: Split,
    },
    Sample {
        name: "06-placement-trails",
        step: "placement",
        phase: "motion",
        offset: 0.70,
        mode: Split,
    },
    Sample {
        name: "08-cts-wavefront",
        step: "cts",
        phase: "result",
        offset: 0.70,
        mode: Split,
    },
    Sample {
        name: "11-routing-3d-hero",
        step: "routing",
        phase: "detailed_route_final",
        offset: 0.94,
        mode: ThreeD,
    },
    Sample {
        name: "14-drc-clean",
        step: "drc",
        phase: "result",
        offset: 4.0,
        mode: Split,
    },
    Sample {
        name: "16-lec-console",
        step: "post_route_lec",
        phase: "result",
        offset: 1.0,
        mode: Split,
    },
    Sample {
        name: "18-sta-views",
        step: "sta",
        phase: "result",
        offset: 3.9,
        mode: Split,
    },
    Sample {
        name: "20-emir-ir-3d",
        step: "emir",
        phase: "result",
        offset: 3.0,
        mode: ThreeD,
    },
    Sample {
        name: "21-harden-finale",
        step: "harden",
        phase: "end",
        offset: 0.0,
        mode: ThreeD,
    },
    Sample {
        name: "22-log-expanded",
        step: "routing",
        phase: "result",
        offset: 0.25,
        mode: TwoD,
    },
    Sample {
        name: "23-2d-mode-no-popup",
        step: "emir",
        phase: "result",
        offset: 3.0,
        mode: TwoD,
    },
];

struct Capture {
    app: ReplayApp,
    directory: PathBuf,
    index: usize,
    selected: bool,
    settled: Option<Instant>,
    requested: bool,
    deadline: Instant,
}

impl App for Capture {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        assert!(
            Instant::now() < self.deadline,
            "Timed out at capture {}",
            self.index
        );
        if let Some(image) = ctx.input(|input| {
            input.events.iter().find_map(|event| match event {
                egui::Event::Screenshot { image, .. } => Some(image.clone()),
                _ => None,
            })
        }) {
            let pixels: Vec<u8> = image.pixels.iter().flat_map(|p| p.to_array()).collect();
            assert_eq!([image.width(), image.height()], [1600, 960]);
            let filename = self
                .directory
                .join(format!("{}.png", SAMPLES[self.index].name));
            image::save_buffer(
                &filename,
                &pixels,
                image.width() as u32,
                image.height() as u32,
                image::ColorType::Rgba8,
            )
            .unwrap();
            println!("Saved {}", filename.display());
            self.index += 1;
            self.selected = false;
            self.requested = false;
            self.settled = None;
        }
        if self.index == SAMPLES.len() {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }
        let Sample {
            name,
            step,
            phase,
            offset,
            mode,
        } = SAMPLES[self.index];
        self.app.playing = false;
        if self.app.preparation.is_none() && self.app.pending.is_none() && !self.selected {
            assert_eq!(self.app.playback_mode, PlaybackMode::Cinema);
            let index = self
                .app
                .catalog
                .steps
                .iter()
                .position(|s| s.name == step)
                .unwrap();
            let plan = &self.app.plans[index];
            assert!(plan.error.is_empty(), "{}", plan.error);
            let local = if phase == "end" {
                plan.seconds
            } else if phase == "result" {
                plan.process_seconds
                    + if step == "cts" || step == "post_route_lec" {
                        0.0
                    } else {
                        plan.result_hold()
                    }
                    + offset
            } else {
                let record = Recording::open(
                    &self.app.catalog.workspace,
                    self.app.catalog.steps[index].manifest.as_ref().unwrap(),
                )
                .unwrap();
                let clip = plan
                    .clips
                    .iter()
                    .rev()
                    .find(|clip| {
                        if phase == "motion" {
                            clip.kind == Kind::Motion
                        } else {
                            record.manifest.frames[clip.frame].phase == phase
                        }
                    })
                    .unwrap_or_else(|| panic!("Missing {step} {phase}"));
                clip.start + (clip.end - clip.start) * offset
            };
            self.app.set_view_mode(mode);
            self.app.drawer_open = name != "11-routing-3d-hero";
            self.app.drawer_tab = if step == "cts" {
                DrawerTab::Checks
            } else {
                DrawerTab::Live
            };
            self.app.analysis_open = matches!(name, "18-sta-views" | "23-2d-mode-no-popup");
            self.app.log_expanded = name == "22-log-expanded";
            self.app
                .select(index, self.app.starts[index] + local, phase == "end");
            self.selected = true;
        }
        self.app.update(ctx, frame);
        if self.selected
            && self.app.pending.is_none()
            && self.app.clock_load.is_none()
            && !self.requested
        {
            assert!(self.app.error.is_empty(), "{}", self.app.error);
            assert!(
                self.app.view3d.error.is_empty(),
                "{}",
                self.app.view3d.error
            );
            assert!(
                self.app.analysis.error.is_empty(),
                "{}",
                self.app.analysis.error
            );
            if self.settled.get_or_insert_with(Instant::now).elapsed()
                >= Duration::from_millis(if phase == "end" { 2700 } else { 900 })
            {
                match step {
                    "placement" => assert!(self.app.motion.active()),
                    "cts" => assert!(self.app.clock_overlay.len() > 0),
                    "drc" => assert!(self.app.analysis.clean_gate_ready("drc")),
                    "sta" | "emir" => assert!(self.app.analysis.selected.is_some()),
                    "harden" => assert!(self.app.show_harden_signoff()),
                    _ => {}
                }
                if mode != TwoD && matches!(step, "post_floorplan" | "routing" | "sta" | "emir") {
                    assert_eq!(self.app.view3d.z_scale, 1.6);
                }
                if name == "22-log-expanded" {
                    assert!(self.app.complete);
                    assert_ne!(
                        self.app.log.ticker(u64::MAX, true).0,
                        "Awaiting a captured key line"
                    );
                }
                assert_eq!(self.app.view3d.enabled, mode != TwoD);
                if mode == ThreeD {
                    let viewport = ctx
                        .graphics(|layers| {
                            layers
                                .get(egui::LayerId::background())?
                                .all_entries()
                                .find_map(|entry| {
                                    if let egui::Shape::Callback(cb) = &entry.shape {
                                        Some(cb.rect)
                                    } else {
                                        None
                                    }
                                })
                        })
                        .expect("3D viewport callback");
                    assert!(viewport.width() > ctx.screen_rect().width() * 0.7);
                }
                println!(
                    "{name}: {} · pitch={:.1} z={:.1}",
                    self.app.current_phase(),
                    self.app.view3d.camera.current.pitch.to_degrees(),
                    self.app.view3d.z_scale
                );
                ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(Default::default()));
                self.requested = true;
            }
        }
        ctx.request_repaint();
    }
}

#[test]
#[ignore = "requires X11, a discrete Vulkan GPU, ECOS_REPLAY_TEST_CATALOG and ECOS_REPLAY_PHASE3_EVIDENCE"]
fn real_vulkan_console_screenshots() {
    use winit::platform::x11::EventLoopBuilderExtX11;
    let catalog = PathBuf::from(std::env::var_os("ECOS_REPLAY_TEST_CATALOG").unwrap());
    let directory = PathBuf::from(std::env::var_os("ECOS_REPLAY_PHASE3_EVIDENCE").unwrap());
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
        "Replay Phase 3 GPU acceptance",
        options,
        Box::new(move |cc| {
            let adapter = cc.wgpu_render_state.as_ref().unwrap().adapter.get_info();
            println!("GPU: {adapter:?}");
            assert_eq!(adapter.backend, wgpu::Backend::Vulkan);
            assert_eq!(adapter.device_type, wgpu::DeviceType::DiscreteGpu);
            let mut app = ReplayApp::open(Path::new(&catalog))?;
            app.configure_renderer(cc);
            assert!(app.view3d.enabled && app.view3d.automatic && app.view3d.auto_spin);
            app.maximize_on_open = false;
            Ok(Box::new(Capture {
                app,
                directory,
                index: 0,
                selected: false,
                settled: None,
                requested: false,
                deadline: Instant::now() + Duration::from_secs(900),
            }))
        }),
    )
    .unwrap();
}
