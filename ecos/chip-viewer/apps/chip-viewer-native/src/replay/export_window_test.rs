//! Exercise native screenshot delivery and the installed video codecs with a real window.
use super::*;
use crate::replay::data::{read, tests::Fixture};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, process::Command};
use winit::platform::x11::EventLoopBuilderExtX11;

struct Audit {
    app: ReplayApp,
    fixture: Fixture,
    index: usize,
    deadline: Instant,
}
const FORMATS: [Format; 4] = [Format::Png, Format::Png, Format::Mp4, Format::Gif];

impl eframe::App for Audit {
    fn update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame) {
        assert!(Instant::now() < self.deadline, "Export timed out");
        self.app.update(ctx, frame);
        if self.app.preparation.is_some()
            || self.app.pending.is_some()
            || self.app.export.job.is_some()
        {
            return;
        }
        if let Some((message, _)) = self.app.export.status.take() {
            let path = PathBuf::from(
                message
                    .strip_prefix("Saved ")
                    .unwrap_or_else(|| panic!("{message}")),
            );
            if FORMATS[self.index] == Format::Png {
                let pixels = image::open(&path).unwrap().into_rgba8();
                assert!(pixels.width() % 2 == 1 && pixels.height() % 2 == 1);
                assert!(pixels.pixels().any(|p| p.0 != pixels[(0, 0)].0));
            } else {
                let probe = Command::new("ffprobe")
                    .args([
                        "-v",
                        "error",
                        "-select_streams",
                        "v:0",
                        "-count_frames",
                        "-show_entries",
                        "stream=nb_read_frames,codec_name,pix_fmt,width,height",
                        "-of",
                        "json",
                    ])
                    .arg(&path)
                    .output()
                    .unwrap();
                assert!(probe.status.success());
                let streams: Value = serde_json::from_slice(&probe.stdout).unwrap();
                let stream = &streams["streams"][0];
                assert_eq!(stream["nb_read_frames"], "3", "{stream}");
                if FORMATS[self.index] == Format::Mp4 {
                    assert_eq!(stream["codec_name"], "h264");
                    assert_eq!(stream["pix_fmt"], "yuv420p");
                    assert_eq!(stream["height"].as_u64().unwrap() % 2, 0);
                } else {
                    assert_eq!(stream["codec_name"], "gif");
                }
            }
            if let Some(folder) = std::env::var_os("ECOS_REPLAY_EXPORT_EVIDENCE") {
                let folder = PathBuf::from(folder);
                fs::create_dir_all(&folder).unwrap();
                fs::copy(
                    path,
                    folder.join(format!(
                        "replay-{}.{}",
                        self.index,
                        FORMATS[self.index].ext()
                    )),
                )
                .unwrap();
            }
            self.index += 1;
        }
        if self.index == FORMATS.len() {
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            return;
        }
        assert!(self.app.error.is_empty(), "{}", self.app.error);
        assert!(self.fixture.0.is_dir());
        self.app.configure_theme(
            ctx,
            if self.index == 1 {
                crate::app::UiTheme::Light
            } else {
                crate::app::UiTheme::Dark
            },
        );
        self.app.split_ratio = 0.58;
        self.app.sync_2d_3d_camera = true;
        self.app.export.fps = 15;
        self.app.plans[0].seconds = 0.2;
        self.app.start_export(ctx, FORMATS[self.index]);
    }
}
#[test]
#[ignore = "requires X11, Vulkan, ffmpeg and ffprobe"]
fn exports_window_in_both_themes_and_encodes_odd_sized_video() {
    let fixture = Fixture::new();
    fs::create_dir(fixture.0.join("home")).unwrap();
    fixture.write(
        "home/flow.json",
        json!({"steps":[{"name":"place","state":"Success"}]}),
    );
    fixture.write("catalog.json",json!({"schema":"ecos.replay.catalog.v1","workspace":fixture.0,"steps":[{"name":"place","seconds":1.0,"manifest":fixture.0.join("attempts/a/manifest.json"),"reason":"","metrics":[]}]}));
    let mut first: Value = read(&fixture.0.join("attempts/a/frames/0.json")).unwrap();
    first["upsert"]["die"] = json!({"kind":"die","bbox":[0,0,12,8]});
    fixture.write("attempts/a/frames/0.json", first);
    let mut options = crate::create_native_options(crate::RenderMode::Gpu, wgpu::Backends::VULKAN);
    options.viewport = egui::ViewportBuilder::default().with_inner_size([1279., 829.]);
    options.persist_window = false;
    options.event_loop_builder = Some(Box::new(|builder| {
        builder.with_any_thread(true);
    }));
    eframe::run_native(
        "Replay presentation export test",
        options,
        Box::new(move |cc| {
            let mut app = ReplayApp::open(&fixture.0.join("catalog.json"))?;
            app.configure_renderer(cc);
            app.maximize_on_open = false;
            Ok(Box::new(Audit {
                app,
                fixture,
                index: 0,
                deadline: Instant::now() + Duration::from_secs(60),
            }))
        }),
    )
    .unwrap();
}
