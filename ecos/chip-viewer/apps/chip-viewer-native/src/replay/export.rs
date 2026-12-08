//! Each video sample waits for scene preparation, a tagged screenshot and a pipe write.
use super::{
    console_style,
    export_encoder::{output_path, Encoder, Format, Input, Reply},
    ReplayApp,
};
use std::{
    sync::mpsc::TryRecvError,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Default, Copy, Clone, PartialEq)]
enum Scope {
    #[default]
    Stage,
    Flow,
}

#[derive(PartialEq, Debug)]
enum Phase {
    Seek,
    Paint,
    Screenshot,
    Write,
    Finish,
}
struct ExportSession {
    start: f64,
    fps: u32,
    frames: u64,
    written: u64,
    phase: Phase,
}
impl ExportSession {
    fn new(scope: Scope, stage_start: f64, stage_duration: f64, total: f64, fps: u32) -> Self {
        let (start, duration) = match scope {
            Scope::Stage => (stage_start, stage_duration),
            Scope::Flow => (0., total),
        };
        Self {
            start,
            fps,
            frames: (duration * f64::from(fps)).ceil().max(1.) as u64,
            written: 0,
            phase: Phase::Seek,
        }
    }
    fn time(&self) -> f64 {
        self.start + self.written as f64 / f64::from(self.fps)
    }
    fn acknowledge(&mut self) {
        self.written += 1;
        self.phase = if self.written == self.frames {
            Phase::Finish
        } else {
            Phase::Seek
        };
    }
    fn progress(&self) -> f32 {
        self.written as f32 / self.frames as f32
    }
}
struct Bookmark {
    playing: bool,
    focus: Option<[i64; 4]>,
    pan: [f64; 2],
    zoom: f32,
    camera: crate::nav3d::CameraController3d,
    step: usize,
    time: f64,
    complete: bool,
    frame: Option<usize>,
    node: Option<(usize, usize)>,
}
struct Job {
    session: ExportSession,
    format: Format,
    encoder: Encoder,
    bookmark: Option<Bookmark>,
    requested: Option<(Shot, Instant)>,
}
#[derive(Clone, Copy, PartialEq)]
struct Shot(u64);

pub(super) struct PresentationExport {
    scope: Scope,
    fps: u32,
    job: Option<Job>,
    serial: u64,
    status: Option<(String, Instant)>,
}
impl Default for PresentationExport {
    fn default() -> Self {
        Self {
            scope: Scope::Stage,
            fps: 30,
            job: None,
            serial: 0,
            status: None,
        }
    }
}
impl PresentationExport {
    pub fn recording(&self) -> bool {
        self.job.as_ref().is_some_and(|j| j.bookmark.is_some())
    }
}
impl ReplayApp {
    pub(super) fn export_menu(&mut self, ui: &mut egui::Ui) {
        ui.add_enabled_ui(self.export.job.is_none(), |ui| {
            ui.menu_button("Export", |ui| {
                console_style::style(ui);
                if ui.button("Export PNG").clicked() {
                    self.start_export(ui.ctx(), Format::Png);
                    ui.close_menu();
                }
                ui.separator();
                ui.horizontal(|ui| {
                    ui.selectable_value(&mut self.export.scope, Scope::Stage, "Current Stage");
                    ui.selectable_value(&mut self.export.scope, Scope::Flow, "Full Flow");
                });
                ui.horizontal(|ui| {
                    ui.label("FPS");
                    ui.selectable_value(&mut self.export.fps, 15, "15");
                    ui.selectable_value(&mut self.export.fps, 30, "30");
                });
                for (format, label, hint) in [
                    (Format::Mp4, "Export Video (MP4)", "H.264"),
                    (Format::Gif, "Export Animation (GIF)", "Animated GIF"),
                ] {
                    if ui.button(label).on_hover_text(hint).clicked() {
                        self.start_export(ui.ctx(), format);
                        ui.close_menu();
                    }
                }
            })
        });
    }
    fn start_export(&mut self, ctx: &egui::Context, format: Format) {
        let workspace = &self.catalog.workspace;
        let root = if workspace.is_dir() {
            workspace
        } else {
            &self.manifest_dir
        };
        let design = self
            .dashboard
            .as_ref()
            .map(|d| d.signoff.design.name.as_str())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| workspace.file_name()?.to_str())
            .unwrap_or("design");
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let encoder = output_path(
            root,
            design,
            &self.catalog.steps[self.step].name,
            stamp,
            format,
        )
        .and_then(|path| Encoder::start(format, path, self.export.fps, ctx.clone()));
        match encoder {
            Ok(encoder) => {
                let bookmark = (format != Format::Png).then(|| Bookmark {
                    playing: self.playing,
                    focus: self.focus,
                    pan: self.pan_2d,
                    zoom: self.zoom,
                    camera: self.view3d.camera,
                    step: self.step,
                    time: self.position,
                    complete: self.completion_node_selected,
                    frame: if self.camera_exact && !self.completion_node_selected {
                        self.pending
                            .map(|p| p.frame)
                            .or_else(|| self.recording.as_ref()?.scene.revision)
                    } else {
                        None
                    },
                    node: self.navigation_node,
                });
                if bookmark.is_some() {
                    self.playing = false;
                }
                self.export.status = None;
                self.export.job = Some(Job {
                    format,
                    encoder,
                    bookmark,
                    requested: None,
                    session: ExportSession::new(
                        self.export.scope,
                        self.starts[self.step],
                        self.plans[self.step].seconds,
                        self.total,
                        self.export.fps,
                    ),
                });
            }
            Err(err) => {
                self.export.status = Some((format!("Export failed: {err:#}"), Instant::now()))
            }
        }
        ctx.request_repaint();
    }
    fn end_export(&mut self, message: String) {
        if let Some(bookmark) = self.export.job.take().and_then(|j| j.bookmark) {
            if let Some(frame) = bookmark.frame {
                self.select_node_frame(bookmark.step, bookmark.time, Some((0., Some(frame))));
            } else {
                self.select(bookmark.step, bookmark.time, bookmark.complete);
            }
            self.navigation_node = bookmark.node;
            self.focus = bookmark.focus;
            self.pan_2d = bookmark.pan;
            self.zoom = bookmark.zoom;
            self.view3d.camera = bookmark.camera;
            self.camera_sync.invalidate();
            self.playing = bookmark.playing && self.error.is_empty();
            self.tick = Instant::now();
        }
        self.export.status = Some((message, Instant::now()));
    }
    pub(super) fn poll_export(&mut self, ctx: &egui::Context) {
        let Some(job) = &mut self.export.job else {
            return;
        };
        match job.encoder.replies.try_recv() {
            Ok(Reply::Done(result)) => {
                self.end_export(match result {
                    Ok(path) => format!("Saved {}", path.display()),
                    Err(e) => format!("Export failed: {e}"),
                });
                return;
            }
            Err(TryRecvError::Disconnected) => {
                self.end_export("Export worker disconnected".into());
                return;
            }
            Ok(Reply::Written) => {
                job.session.acknowledge();
                if job.session.phase == Phase::Finish {
                    let _ = job.encoder.input.send(Input::Finish);
                }
            }
            Err(TryRecvError::Empty) => {}
        }
        if let Some((id, start)) = job.requested {
            let image = ctx.input(|i| {
                i.events.iter().find_map(|e| match e {
                    egui::Event::Screenshot {
                        user_data, image, ..
                    } if user_data.data.as_ref()?.downcast_ref::<Shot>() == Some(&id) => {
                        Some(image.clone())
                    }
                    _ => None,
                })
            });
            if let Some(image) = image {
                job.requested = None;
                job.session.phase = Phase::Write;
                let _ = job.encoder.input.send(Input::Frame(image));
            } else if start.elapsed() > Duration::from_secs(10) {
                self.end_export(
                    "Screenshot timed out. Restore the Replay window and retry.".into(),
                );
            }
            return;
        }
        if job.session.phase == Phase::Seek {
            job.session.phase = Phase::Paint;
            if job.format != Format::Png {
                let time = job.session.time();
                let step = if self.export.scope == Scope::Stage {
                    job.bookmark.as_ref().unwrap().step
                } else {
                    self.starts
                        .partition_point(|s| *s <= time)
                        .saturating_sub(1)
                };
                self.select(step, time, false);
                if self.step != step
                    || (self.catalog.steps[step].manifest.is_some() && !self.error.is_empty())
                {
                    self.end_export(format!(
                        "Export stopped at {}: {}",
                        self.catalog.steps[step].name, self.error
                    ));
                }
            }
        }
    }
    pub(super) fn export_overlay(&mut self, ctx: &egui::Context) {
        let Some(job) = &mut self.export.job else {
            if let Some((msg, when)) = &self.export.status {
                if when.elapsed() < Duration::from_secs(10) {
                    egui::Area::new("replay export status".into())
                        .order(egui::Order::Foreground)
                        .anchor(egui::Align2::RIGHT_TOP, [-12., 54.])
                        .show(ctx, |ui| console_style::card().show(ui, |ui| ui.label(msg)));
                }
            }
            return;
        };
        if job.bookmark.is_some()
            && self.catalog.steps[self.step].manifest.is_some()
            && !self.error.is_empty()
        {
            self.end_export(format!("Export stopped: {}", self.error));
            return;
        }
        let capture = job.session.phase == Phase::Paint
            && (job.format == Format::Png || self.pending.is_none());
        if capture {
            self.export.serial = self.export.serial.wrapping_add(1);
            let id = Shot(self.export.serial);
            ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(egui::UserData::new(id)));
            job.requested = Some((id, Instant::now()));
            job.session.phase = Phase::Screenshot;
        }
        if job.bookmark.is_some() {
            // A native overlay has its own surface, so it stays visible throughout
            // readback and encoding without being burned into the root screenshot.
            let size = egui::vec2(324., 92.);
            let mut overlay = egui::ViewportBuilder::default()
                .with_title("Replay export")
                .with_inner_size(size)
                .with_decorations(false)
                .with_resizable(false)
                .with_taskbar(false)
                .with_active(false)
                .with_always_on_top();
            if let Some(rect) = ctx.input(|i| i.viewport().inner_rect) {
                overlay = overlay.with_position(rect.center() - size * 0.5);
            }
            let modal = || {
                egui::Modal::new("replay export progress".into())
                    .frame(egui::Frame::NONE)
                    .backdrop_color(egui::Color32::TRANSPARENT)
            };
            let progress = |ui: &mut egui::Ui| {
                console_style::style(ui);
                let s = &job.session;
                let format = job.format.ext().to_ascii_uppercase();
                ui.label(format!(
                    "Exporting {format}: {} / {} frames ({:.0}%)",
                    s.written,
                    s.frames,
                    s.progress() * 100.
                ));
                ui.add(egui::ProgressBar::new(s.progress()).fill(console_style::cyan()));
                ui.button("Cancel").clicked()
            };
            let (native, cancel) = ctx.show_viewport_immediate(
                egui::ViewportId::from_hash_of("replay-export-controls"),
                overlay,
                |ctx, class| {
                    if class == egui::ViewportClass::Embedded {
                        let cancel = modal()
                            .show(ctx, |ui| {
                                if job.requested.is_some() {
                                    ui.set_opacity(0.);
                                }
                                console_style::card().show(ui, progress).inner
                            })
                            .inner;
                        (false, cancel)
                    } else {
                        let cancel = egui::CentralPanel::default()
                            .frame(console_style::card())
                            .show(ctx, progress)
                            .inner;
                        (
                            true,
                            cancel || ctx.input(|i| i.viewport().close_requested()),
                        )
                    }
                },
            );
            if native {
                modal().show(ctx, |_| ());
            }
            if cancel {
                self.end_export("Export cancelled".into());
            }
        }
        ctx.request_repaint_after(Duration::from_millis(25));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn samples_are_half_open_and_progress_counts_acknowledged_frames() {
        for (scope, start, count) in [(Scope::Stage, 1.5, 8), (Scope::Flow, 0., 60)] {
            let mut s = ExportSession::new(scope, 1.5, 0.51, 4., 15);
            assert_eq!(s.frames, count);
            for n in 0..count {
                assert_eq!(s.time(), start + n as f64 / 15.);
                assert_eq!(s.phase, Phase::Seek);
                assert_eq!(s.progress(), n as f32 / count as f32);
                s.phase = Phase::Write;
                s.acknowledge();
            }
            assert_eq!(s.phase, Phase::Finish);
            assert_eq!(s.progress(), 1.);
        }
    }
    fn recorded_app(fixture: &super::super::data::tests::Fixture) -> ReplayApp {
        std::fs::create_dir(fixture.0.join("home")).unwrap();
        fixture.write(
            "home/flow.json",
            serde_json::json!({"steps":[{"name":"place","state":"Success"}]}),
        );
        fixture.write("catalog.json",serde_json::json!({
            "schema":"ecos.replay.catalog.v1","workspace":fixture.0,
            "steps":[{"name":"place","seconds":2.0,"reason":"","metrics":[],"manifest":fixture.0.join("attempts/a/manifest.json")}]
        }));
        let mut app = ReplayApp::open(&fixture.0.join("catalog.json")).unwrap();
        let plans = app.preparation.take().unwrap().recv().unwrap();
        app.accept_plans(plans);
        app.finish_loading_for_test();
        app
    }
    #[test]
    fn cancellation_discards_pending_screenshot_and_restores_bookmark() {
        let fixture = super::super::data::tests::Fixture::new();
        let mut app = recorded_app(&fixture);
        app.playing = true;
        app.position = 0.2;
        let ctx = egui::Context::default();
        app.start_export(&ctx, Format::Mp4);
        assert!(app.export.recording());
        app.poll_export(&ctx);
        assert_eq!(app.position, 0.);
        assert!(!app.playing);
        app.finish_loading_for_test();
        let output = ctx.run(Default::default(), |ctx| app.export_overlay(ctx));
        assert!(output.viewport_output[&egui::ViewportId::ROOT]
            .commands
            .iter()
            .any(|c| matches!(c, egui::ViewportCommand::Screenshot(_))));
        app.end_export("Export cancelled".into());
        assert!(app.playing);
        assert!(app.export.job.is_none());
        assert_eq!(app.position, 0.2);
    }
    #[test]
    #[ignore = "requires ffmpeg with libx264"]
    fn tagged_frames_drive_the_whole_session_and_restore_playback() {
        let fixture = super::super::data::tests::Fixture::new();
        let mut app = recorded_app(&fixture);
        app.plans[0].seconds = 0.2;
        app.rebuild_timeline();
        app.select(0, 0.12, false);
        app.playing = true;
        app.export.fps = 15;
        app.export.scope = Scope::Flow;
        let ctx = egui::Context::default();
        app.start_export(&ctx, Format::Mp4);
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut times = Vec::new();
        let mut events = Vec::new();
        while app.export.job.is_some() {
            assert!(Instant::now() < deadline);
            let output = ctx.run(
                egui::RawInput {
                    events: std::mem::take(&mut events),
                    ..Default::default()
                },
                |ctx| {
                    app.poll_loader();
                    app.poll_export(ctx);
                    app.export_overlay(ctx);
                },
            );
            for command in &output.viewport_output[&egui::ViewportId::ROOT].commands {
                if let egui::ViewportCommand::Screenshot(tag) = command {
                    times.push(app.position);
                    assert!(!app.playing && app.pending.is_none());
                    let image =
                        std::sync::Arc::new(egui::ColorImage::new([31, 29], egui::Color32::BLUE));
                    events.push(egui::Event::Screenshot {
                        viewport_id: egui::ViewportId::ROOT,
                        user_data: tag.clone(),
                        image,
                    });
                }
            }
            std::thread::sleep(Duration::from_millis(3));
        }
        assert_eq!(times, [0., 1. / 15., 2. / 15.]);
        assert_eq!(app.position, 0.12);
        assert!(app.playing);
        assert!(app.export.status.unwrap().0.starts_with("Saved "));
    }
}

#[cfg(all(test, target_os = "linux"))]
#[path = "export_window_test.rs"]
mod window_test;
