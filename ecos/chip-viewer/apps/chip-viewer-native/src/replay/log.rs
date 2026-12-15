//! Attempt-bound frozen logs; all file I/O stays off the render thread.
use crate::replay::console_style as palette;
use crate::replay::data::{read, within, Recording};
use anyhow::{ensure, Result};
use egui::Color32;
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
};

const ROW_HEIGHT: f32 = 14.0;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
#[derive(Deserialize)]
struct Index {
    schema: String,
    path: String,
    #[serde(default)]
    encoding: Option<String>,
    time_basis: String,
    #[serde(default)]
    truncated: bool,
    observations: Vec<Observation>,
}
#[derive(Deserialize)]
struct Observation {
    elapsed_ns: u64,
    end_byte: u64,
}
enum Severity {
    Info,
    Warning,
    Error,
}

impl Severity {
    fn color(&self) -> Color32 {
        match self {
            Self::Info => palette::themed(Color32::from_rgb(179, 198, 211), palette::text()),
            Self::Warning => palette::themed(Color32::from_rgb(238, 196, 118), palette::amber()),
            Self::Error => palette::themed(Color32::from_rgb(245, 120, 120), palette::rose()),
        }
    }
}

struct Line {
    time: u64,
    text: String,
    key: bool,
    severity: Severity,
}
struct Log {
    lines: Vec<Line>,
    key_indices: Vec<usize>,
    synced: bool,
    note: String,
}

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

fn check_cancelled(cancel: &AtomicBool) -> Result<()> {
    ensure!(
        !cancel.load(Ordering::Relaxed),
        "Replay log load superseded"
    );
    Ok(())
}

pub struct ReplayLog {
    receiver: Option<mpsc::Receiver<Result<Option<Log>, String>>>,
    cancel: Option<CancelOnDrop>,
    data: Option<Log>,
    error: String,
    all: bool,
    follow: bool,
    scroll: crate::replay::log_scroll::LogScroll,
}
impl Default for ReplayLog {
    fn default() -> Self {
        Self {
            receiver: None,
            cancel: None,
            data: None,
            error: String::new(),
            all: false,
            follow: true,
            scroll: Default::default(),
        }
    }
}
#[derive(Default, PartialEq, Eq)]
pub(super) enum ScrollAction {
    #[default]
    Keep,
    Latest,
    Reset,
}

impl Log {
    fn visible_end(&self, time: u64) -> usize {
        // Binary search before filtering: a seek never reveals future output.
        if !self.synced {
            self.lines.len()
        } else {
            self.lines.partition_point(|line| line.time <= time)
        }
    }

    fn key_end(&self, visible_end: usize) -> usize {
        self.key_indices
            .partition_point(|index| *index < visible_end)
    }
}

impl ReplayLog {
    pub fn open(
        workspace: &Path,
        manifest: &Path,
        attempt: &str,
        publication: Option<chip_view_backend::replay_frames::ReplayPublication>,
    ) -> Self {
        let (sender, receiver) = mpsc::channel();
        let workspace = workspace.to_owned();
        let manifest = manifest.to_owned();
        let attempt = attempt.to_owned();
        let cancel = Arc::new(AtomicBool::new(false));
        let worker_cancel = Arc::clone(&cancel);
        std::thread::spawn(move || {
            let result = (|| {
                check_cancelled(&worker_cancel)?;
                let record = Recording::open(&workspace, &manifest)?;
                record.require_source(&attempt)?;
                record.require_publication(publication)?;
                let data = load(&workspace, &record, &worker_cancel)?;
                check_cancelled(&worker_cancel)?;
                record.check_current()?;
                Ok(data)
            })()
            .map_err(|e: anyhow::Error| e.to_string());
            let _ = sender.send(result);
        });
        Self {
            receiver: Some(receiver),
            cancel: Some(CancelOnDrop(cancel)),
            ..Self::default()
        }
    }
    pub(super) fn poll(&mut self, ctx: &egui::Context) {
        if let Some(receiver) = &self.receiver {
            match receiver.try_recv() {
                Ok(result) => {
                    match result {
                        Ok(log) => self.data = log,
                        Err(e) => self.error = e,
                    }
                    self.receiver = None;
                    self.cancel = None;
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => {
                    ctx.request_repaint_after(std::time::Duration::from_millis(100))
                }
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    self.receiver = None;
                    self.cancel = None;
                    self.error = "Replay log loader exited unexpectedly".into();
                }
            }
        }
    }

    #[cfg(test)]
    pub(super) fn latest_key_line(&self, time: u64) -> Option<&str> {
        let data = self.data.as_ref()?;
        let index = data.key_end(data.visible_end(time)).checked_sub(1)?;
        Some(&data.lines[data.key_indices[index]].text)
    }

    pub(super) fn unsynchronized(&self) -> bool {
        self.data.as_ref().is_some_and(|data| !data.synced)
    }

    #[cfg(test)]
    pub(super) fn scroll_offset(&self) -> f32 {
        self.scroll.offset
    }

    fn empty_message(&self) -> &str {
        if self.receiver.is_some() {
            "Loading step log…"
        } else if self.error.is_empty() {
            "No step log recorded"
        } else {
            &self.error
        }
    }

    pub(super) fn controls(&mut self, ui: &mut egui::Ui) -> ScrollAction {
        let mut changed = ui
            .selectable_value(&mut self.all, false, "Key lines")
            .changed();
        changed |= ui
            .selectable_value(&mut self.all, true, "All lines")
            .changed();
        ui.toggle_value(
            &mut self.follow,
            if self.data.as_ref().is_some_and(|data| data.synced) {
                "Follow playback"
            } else {
                "Auto-scroll"
            },
        );
        if let Some(data) = self.data.as_ref().filter(|data| !data.synced) {
            palette::muted_label(ui, "Unsynchronized").on_hover_text(&data.note);
        }
        if ui.small_button("Latest").clicked() {
            ScrollAction::Latest
        } else if changed {
            ScrollAction::Reset
        } else {
            ScrollAction::Keep
        }
    }

    pub(super) fn show(
        &mut self,
        ui: &mut egui::Ui,
        time: u64,
        height: f32,
        action: ScrollAction,
    ) -> bool {
        self.poll(ui.ctx());
        let filter_changed = action == ScrollAction::Reset;
        let latest = action == ScrollAction::Latest;
        let Some(data) = &self.data else {
            palette::muted_label(ui, self.empty_message());
            return false;
        };
        let end = data.visible_end(time);
        let count = if self.all { end } else { data.key_end(end) };
        if count == 0 {
            self.scroll.reset();
            palette::muted_label(ui, "No log lines at this captured position");
            return false;
        }
        if filter_changed {
            self.scroll.reset();
        }
        let row = ROW_HEIGHT + ui.spacing().item_spacing.y;
        let height = height.max(0.0);
        let maximum =
            ((count as f32 * row - ui.spacing().item_spacing.y).max(0.0) - height).max(0.0);
        if latest {
            self.scroll.offset = maximum;
        }
        // Disable following before applying wheel/drag input, including scrollbar drags.
        let bounds =
            egui::Rect::from_min_size(ui.cursor().min, egui::vec2(ui.available_width(), height));
        let manual = ui.input(|i| {
            i.pointer.hover_pos().is_some_and(|p| bounds.contains(p))
                && (i.raw_scroll_delta.y != 0.0 || i.pointer.primary_down())
        });
        if manual {
            self.follow = false;
        }
        let rewind = self.scroll.offset > maximum;
        let offset = self.scroll.advance(
            maximum,
            row,
            ui.input(|i| i.stable_dt),
            data.synced,
            self.follow,
        );
        let scroll = egui::ScrollArea::vertical()
            .id_salt("replay_log_lines")
            .min_scrolled_height(0.0)
            .max_height(height)
            .auto_shrink([false, false]);
        let scroll = if self.follow || filter_changed || latest || rewind {
            scroll.vertical_scroll_offset(offset)
        } else {
            scroll
        };
        let area = scroll.show_rows(ui, ROW_HEIGHT, count, |ui, range| {
            for i in range {
                let line = &data.lines[if self.all { i } else { data.key_indices[i] }];
                ui.allocate_ui_with_layout(
                    egui::vec2(ui.available_width(), ROW_HEIGHT),
                    egui::Layout::left_to_right(egui::Align::Center),
                    |ui| {
                        ui.add(
                            egui::Label::new(
                                egui::RichText::new(&line.text)
                                    .monospace()
                                    .size(11.0)
                                    .color(line.severity.color()),
                            )
                            .truncate(),
                        )
                    },
                );
            }
        });
        self.scroll.offset = area.state.offset.y;
        let scrolling = self.follow && self.scroll.offset < maximum - 0.5;
        if scrolling {
            ui.ctx().request_repaint();
        }
        scrolling
    }
}
fn load(workspace: &Path, record: &Recording, cancel: &AtomicBool) -> Result<Option<Log>> {
    check_cancelled(cancel)?;
    if let Some(index) = &record.manifest.log_index {
        let index: Index = read(&record.asset(index)?)?;
        ensure!(
            index.schema == "ecos.replay.log.v1" && index.time_basis == "observed_monotonic",
            "Unsupported Replay log index"
        );
        let path = record.asset(&index.path)?;
        let bytes = bounded_read(&path, index.encoding.as_deref(), cancel)?;
        validate(&index.observations, bytes.len() as u64)?;
        let mut log = parse(&bytes, &index.observations, true, cancel)?;
        log.note =
            "Times indicate observation of flushed tool output; tool buffering can delay lines."
                .into();
        if index.truncated {
            log.note
                .push_str(" Capture capped at 64 MiB; later output is omitted.");
        }
        return Ok(Some(log));
    }

    // A frozen log without an index still belongs to this attempt. Do not
    // substitute a newer run's step log or invent timestamps for its lines.
    let Some(source) = unindexed_log(workspace, record)? else {
        return Ok(None);
    };
    let bytes = bounded_read(&source, None, cancel)?;
    let mut log = parse(&bytes, &[], false, cancel)?;
    log.note =
        "Step log has no Replay timing index. Browse only; not synchronized to geometry.".into();
    Ok(Some(log))
}

fn unindexed_log(workspace: &Path, record: &Recording) -> Result<Option<PathBuf>> {
    let step = &record.manifest.step;
    let mut frozen = Vec::new();
    for name in record.manifest.files.keys() {
        if let Some(file) = name
            .strip_prefix("logs/")
            .filter(|file| !file.contains('/'))
        {
            if let Some(stem) = file
                .strip_suffix(".gz")
                .unwrap_or(file)
                .strip_suffix(".log")
            {
                if stem.eq_ignore_ascii_case(step) {
                    return record.asset(name).map(Some);
                }
                frozen.push(name);
            }
        }
    }
    match frozen.as_slice() {
        [only] => return record.asset(only).map(Some),
        [] => {}
        _ => anyhow::bail!("Multiple Replay logs without a primary step log"),
    }
    // Only standard workspace recordings can have an adjacent step log.
    let Some(replay) = record
        .current_pointer()
        .parent()
        .filter(|p| p.ends_with("output/geometry/replay"))
    else {
        return Ok(None);
    };
    let Some(owner) = replay.ancestors().nth(3) else {
        return Ok(None);
    };
    let directory = owner.join("log");
    if !directory.try_exists()? {
        return Ok(None);
    }
    let directory = within(workspace, &directory)?;
    let mut candidates = Vec::new();
    for entry in directory.read_dir()? {
        let path = entry?.path();
        if path.extension().is_some_and(|x| x == "log") {
            candidates.push(within(workspace, &path)?);
        }
    }
    if let Some(primary) = candidates.iter().find(|path| {
        path.file_stem()
            .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case(step))
    }) {
        return Ok(Some(primary.clone()));
    }
    ensure!(
        candidates.len() <= 1,
        "No primary step log available for this recording"
    );
    Ok(candidates.pop())
}
fn bounded_read(path: &Path, encoding: Option<&str>, cancel: &AtomicBool) -> Result<Vec<u8>> {
    use std::io::Read;
    check_cancelled(cancel)?;
    ensure!(
        path.metadata()?.is_file(),
        "Replay log must be a regular file"
    );
    if encoding == Some("gzip") || path.extension().is_some_and(|e| e == "gz") {
        let bytes = chip_view_backend::replay_frames::read_replay_gzip_log(
            path.as_os_str().as_encoded_bytes(),
            cancel,
        )?;
        return Ok(bytes.as_slice().to_vec());
    }
    let mut bytes = Vec::new();
    let mut reader = std::fs::File::open(path)?.take(MAX_BYTES + 1);
    let mut buffer = [0; 64 * 1024];
    loop {
        check_cancelled(cancel)?;
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        bytes.extend_from_slice(&buffer[..count]);
    }
    ensure!(
        bytes.len() as u64 <= MAX_BYTES,
        "Log exceeds 64 MiB; open the original log externally"
    );
    Ok(bytes)
}
fn validate(observations: &[Observation], size: u64) -> Result<()> {
    let mut previous = (0, 0);
    for o in observations {
        ensure!(
            o.elapsed_ns >= previous.0 && o.end_byte > previous.1 && o.end_byte <= size,
            "Invalid Replay log offsets or timestamps"
        );
        previous = (o.elapsed_ns, o.end_byte);
    }
    ensure!(
        previous.1 == size,
        "Replay log index does not cover frozen output"
    );
    Ok(())
}
fn parse(
    bytes: &[u8],
    observations: &[Observation],
    synced: bool,
    cancel: &AtomicBool,
) -> Result<Log> {
    check_cancelled(cancel)?;
    let mut offset = 0;
    let mut lines = Vec::new();
    for raw in bytes.split_inclusive(|b| *b == b'\n') {
        check_cancelled(cancel)?;
        offset += raw.len() as u64;
        let index = observations.partition_point(|o| o.end_byte < offset);
        let time = observations.get(index).map_or(0, |o| o.elapsed_ns);
        let text = clean(&String::from_utf8_lossy(raw));
        if text.trim().is_empty() {
            continue;
        }
        let lower = text.to_ascii_lowercase();
        let warn = lower.contains("warn");
        let error = lower.contains("error") || lower.contains("fatal");
        let pin_noise = lower.contains("idbpin error")
            && ["vpw", "vnw", "set_grid_coordinate"]
                .iter()
                .any(|s| lower.contains(s));
        let key = !pin_noise
            && (warn
                || error
                || [
                    "iteration",
                    "overflow",
                    "density",
                    "clock",
                    "buffer",
                    "route",
                    "routing",
                    "filler",
                    "antenna",
                    "spef",
                    "equiv",
                    "proven",
                    "write",
                    "stage",
                    "phase",
                    "mapping",
                    "cells",
                    "nets",
                    "wns",
                    "tns",
                    "hpwl",
                    "slack",
                    "complete",
                    "success",
                    "summary",
                    "start",
                    "finish",
                    "elapsed",
                    "power",
                    "violation",
                    "wirelength",
                    "converg",
                ]
                .iter()
                .any(|k| lower.contains(k))
                || lower
                    .split(|c: char| !c.is_ascii_alphanumeric())
                    .any(|word| matches!(word, "via" | "vias" | "drc" | "lvs" | "ir" | "abc")));
        let severity = if error {
            Severity::Error
        } else if warn {
            Severity::Warning
        } else {
            Severity::Info
        };
        lines.push(Line {
            time,
            text,
            key,
            severity,
        });
    }
    let key_indices = lines
        .iter()
        .enumerate()
        .filter_map(|(i, l)| l.key.then_some(i))
        .collect();
    Ok(Log {
        key_indices,
        lines,
        synced,
        note: String::new(),
    })
}
fn clean(text: &str) -> String {
    let mut out = String::new();
    let mut escape = false;
    for c in text.chars().take(4096) {
        if c == '\x1b' {
            escape = true;
            continue;
        }
        if escape {
            if c.is_ascii_alphabetic() {
                escape = false;
            }
            continue;
        }
        if c == '\t' {
            out.push(' ');
        } else if !c.is_control() {
            out.push(c);
        }
    }
    out
}
#[cfg(test)]
mod tests {
    use super::*;
    fn parse(bytes: &[u8], observations: &[Observation], synced: bool) -> Log {
        super::parse(bytes, observations, synced, &AtomicBool::new(false)).unwrap()
    }

    #[test]
    fn canceled_logs_stop_reading_and_parsing() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let path = fixture.0.join("manifest.json");
        let manifest = fixture.0.join("attempts/a/manifest.json");
        let log = ReplayLog::open(&fixture.0, &manifest, "a", None);
        let flag = Arc::clone(&log.cancel.as_ref().unwrap().0);
        drop(log);
        assert!(flag.load(Ordering::Relaxed));
        let error = bounded_read(&path, None, &flag).unwrap_err();
        assert!(error.to_string().contains("superseded"));
        let error = super::parse(b"iteration 1", &[], false, &flag)
            .err()
            .unwrap();
        assert!(error.to_string().contains("superseded"));
    }

    #[test]
    fn log_worker_rejects_an_unexpected_attempt() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let manifest = fixture.0.join("attempts/a/manifest.json");
        let log = ReplayLog::open(&fixture.0, &manifest, "b", None);
        let error = log
            .receiver
            .as_ref()
            .unwrap()
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap()
            .err()
            .unwrap();
        assert!(error.contains("attempt changed"));
    }

    #[test]
    fn gzip_logs_decode_by_extension_or_encoding() {
        use std::io::Write;
        let f = crate::replay::data::tests::Fixture::new();
        let logs = f.0.join("logs");
        std::fs::create_dir(&logs).unwrap();
        let path = logs.join("step.log.gz");
        let mut gzip = flate2::write::GzEncoder::new(
            std::fs::File::create(&path).unwrap(),
            flate2::Compression::fast(),
        );
        gzip.write_all(b"iteration 30\n").unwrap();
        gzip.finish().unwrap();
        let mut bytes = std::fs::read(&path).unwrap();
        let trailer_crc = bytes.len() - 8;
        bytes[trailer_crc] ^= 1;
        std::fs::write(&path, bytes).unwrap();
        assert_eq!(
            bounded_read(&path, None, &AtomicBool::new(false)).unwrap(),
            b"iteration 30\n"
        );
        let other = logs.join("step.log");
        std::fs::rename(path, &other).unwrap();
        assert_eq!(
            bounded_read(&other, Some("gzip"), &AtomicBool::new(false)).unwrap(),
            b"iteration 30\n"
        );
    }

    #[test]
    fn gzip_log_limit_applies_to_decompressed_bytes() {
        use std::io::Read;
        let f = crate::replay::data::tests::Fixture::new();
        let dir = f.0.join("logs");
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("step.log.gz");
        let mut gzip = flate2::write::GzEncoder::new(
            std::fs::File::create(&path).unwrap(),
            flate2::Compression::fast(),
        );
        std::io::copy(&mut std::io::repeat(0).take(MAX_BYTES + 1), &mut gzip).unwrap();
        gzip.finish().unwrap();
        assert!(bounded_read(&path, None, &AtomicBool::new(false))
            .unwrap_err()
            .to_string()
            .contains("64 MiB"));
    }

    #[test]
    fn disconnected_log_exits_loading_state() {
        let mut log = ReplayLog {
            receiver: Some(mpsc::channel().1),
            ..Default::default()
        };
        let ctx = egui::Context::default();
        let _ = ctx.run(Default::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| log.show(ui, 0, 44.0, ScrollAction::Keep));
        });
        assert!(log.receiver.is_none());
        assert_eq!(log.error, "Replay log loader exited unexpectedly");
    }
    #[test]
    fn follow_stops_requesting_repaint_at_the_last_visible_row() {
        let ctx = egui::Context::default();
        let mut log = ReplayLog {
            data: Some(parse("iteration 1\n".repeat(20).as_bytes(), &[], false)),
            all: true,
            ..Default::default()
        };
        let mut delay = std::time::Duration::ZERO;
        for frame in 0..100 {
            let output = ctx.run(
                egui::RawInput {
                    time: Some(frame as f64 * 0.1),
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default()
                        .show(ctx, |ui| log.show(ui, 0, 44.0, ScrollAction::Keep));
                },
            );
            delay = output.viewport_output[&egui::ViewportId::ROOT].repaint_delay;
        }
        assert!(log.scroll.offset > 0.0 && !delay.is_zero());
    }
    #[test]
    fn pin_grid_noise_stays_in_all_lines_without_replacing_key_lines() {
        let data = parse(b"iteration 1 HPWL 88\nIdbPin Error VPW set_grid_coordinate\nIdbPin Error VNW\nWrite DEF\n", &[
            Observation { end_byte: 74, elapsed_ns: 1 },
            Observation { end_byte: 84, elapsed_ns: 2 },
        ], true);
        assert_eq!(data.lines.len(), 4);
        assert_eq!(data.key_indices, vec![0, 3]);
        let log = ReplayLog {
            data: Some(data),
            ..Default::default()
        };
        assert_eq!(log.latest_key_line(1), Some("iteration 1 HPWL 88"));
        assert_eq!(log.latest_key_line(2), Some("Write DEF"));
    }

    #[test]
    fn lines_wait_for_complete_bytes_and_seek_does_not_leak_future_lines() {
        let data = b"first\niteration 30\nfinal\n";
        let observations = vec![
            Observation {
                elapsed_ns: 10,
                end_byte: 9,
            },
            Observation {
                elapsed_ns: 20,
                end_byte: data.len() as u64,
            },
        ];
        validate(&observations, data.len() as u64).unwrap();
        let log = parse(data, &observations, true);
        assert_eq!(
            log.lines.iter().map(|l| l.time).collect::<Vec<_>>(),
            [10, 20, 20]
        );
        assert_eq!(log.lines.partition_point(|l| l.time <= 15), 1);
        assert_eq!(log.lines.partition_point(|l| l.time <= 5), 0);
        assert!(log.lines[1].key);
        assert!(validate(&observations, 3).is_err());
    }
    #[test]
    fn missing_optional_log_is_empty_but_a_missing_index_is_an_error() {
        let f = crate::replay::data::tests::Fixture::new();
        let cancel = AtomicBool::new(false);
        let mut recording = f.open();
        assert!(load(&f.0, &recording, &cancel).unwrap().is_none());
        recording.manifest.log_index = Some("logs/index.json".into());
        assert!(load(&f.0, &recording, &cancel).is_err());
    }

    #[test]
    fn unindexed_log_prefers_the_recorded_attempt_over_live_output() {
        let f = crate::replay::data::tests::Fixture::new();
        let replay = f.0.join("stage/output/geometry/replay");
        std::fs::create_dir_all(replay.join("attempts/a/logs")).unwrap();
        std::fs::copy(f.0.join("manifest.json"), replay.join("manifest.json")).unwrap();
        let manifest = replay.join("attempts/a/manifest.json");
        let mut contents: serde_json::Value = read(&f.0.join("attempts/a/manifest.json")).unwrap();
        contents["step"] = serde_json::json!("cts");
        let cancel = AtomicBool::new(false);
        let read_log = || {
            let recording = Recording::open(&f.0, &manifest).unwrap();
            load(&f.0, &recording, &cancel)
        };
        std::fs::write(&manifest, contents.to_string()).unwrap();
        assert!(read_log().unwrap().is_none());
        std::fs::create_dir(f.0.join("stage/log")).unwrap();
        std::fs::write(f.0.join("stage/log/cts.log"), b"live").unwrap();
        assert_eq!(read_log().unwrap().unwrap().lines[0].text, "live");
        contents["files"] = serde_json::json!({"logs/cts.log":{"size": 6}});
        std::fs::write(&manifest, contents.to_string()).unwrap();
        assert!(read_log().is_err());
        std::fs::write(replay.join("attempts/a/logs/cts.log"), b"frozen").unwrap();
        let log = read_log().unwrap().unwrap();
        assert!(!log.synced);
        assert_eq!(log.lines[0].text, "frozen");
    }

    #[test]
    fn reads_attempt_bound_log_and_rejects_escaping_assets() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let manifest_path = fixture.0.join("attempts/a/manifest.json");
        let mut manifest: serde_json::Value = read(&manifest_path).unwrap();
        manifest["log_index"] = serde_json::json!("logs/index.json");
        fixture.write("attempts/a/manifest.json", manifest);
        std::fs::create_dir_all(fixture.0.join("attempts/a/logs")).unwrap();
        std::fs::write(
            fixture.0.join("attempts/a/logs/step.log"),
            b"iteration 30\n",
        )
        .unwrap();
        fixture.write("attempts/a/logs/index.json",serde_json::json!({"schema":"ecos.replay.log.v1","path":"logs/step.log","time_basis":"observed_monotonic","observations":[{"elapsed_ns":12,"end_byte":13}]}));
        let record = fixture.open();
        let log = load(&fixture.0, &record, &AtomicBool::new(false))
            .unwrap()
            .unwrap();
        assert!(log.synced);
        assert_eq!(log.lines[0].text, "iteration 30");
        assert_eq!(log.lines[0].time, 12);
        fixture.write("attempts/a/logs/index.json",serde_json::json!({"schema":"ecos.replay.log.v1","path":"../../../outside.log","time_basis":"observed_monotonic","observations":[]}));
        assert!(load(&fixture.0, &record, &AtomicBool::new(false)).is_err());
    }

    #[test]
    fn ansi_and_control_sequences_do_not_leak_into_layout() {
        assert_eq!(clean("\x1b[31mWARN\x1b[0m\r\n"), "WARN");
    }
}
