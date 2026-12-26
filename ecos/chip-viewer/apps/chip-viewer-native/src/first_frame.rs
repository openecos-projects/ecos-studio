//! Opt-in TTFF measurement. A loading panel or an overlay alone is not a layout frame.
use std::{sync::OnceLock, time::Instant};

use chipgeom_reader::GeometrySnapshot;
use egui::{Context, ViewportCommand};

static START: OnceLock<Instant> = OnceLock::new();
static OPEN: OnceLock<OpenStats> = OnceLock::new();

struct OpenStats {
    db_open_ms: f64,
    schema_version: u32,
    mapped_bytes: usize,
    decoded_heap_bytes: usize,
}

pub(super) fn start() {
    if std::env::var_os("ECOS_CHIP_VIEWER_BENCHMARK_FIRST_FRAME").as_deref() == Some("1".as_ref()) {
        START.get_or_init(Instant::now);
    }
}

pub(super) struct DbTimer(Instant);

pub(super) fn db_timer() -> Option<DbTimer> {
    START.get().map(|_| DbTimer(Instant::now()))
}

impl DbTimer {
    pub(super) fn finish(self, snapshot: &GeometrySnapshot) {
        OPEN.get_or_init(|| OpenStats {
            db_open_ms: self.0.elapsed().as_secs_f64() * 1000.0,
            schema_version: snapshot.schema_version(),
            mapped_bytes: snapshot.mapped_bytes().total(),
            decoded_heap_bytes: snapshot.decoded_heap_bytes(),
        });
    }
}

pub(super) fn layout_drawn(ctx: &Context) {
    let Some(stats) = OPEN.get() else { return };
    static ARMED: OnceLock<()> = OnceLock::new();
    ARMED.get_or_init(|| {
        // eframe submits the paint callbacks after update. Wait for the next
        // frame, not another sizing pass of the same frame, before closing.
        ctx.on_begin_pass(
            "chip-viewer-ttff",
            std::sync::Arc::new(move |ctx| {
                if ctx.output(|o| o.num_completed_passes != 0) {
                    return;
                }
                static REPORTED: OnceLock<()> = OnceLock::new();
                REPORTED.get_or_init(|| {
                    let first_frame_ms = START
                        .get()
                        .expect("benchmark started")
                        .elapsed()
                        .as_secs_f64()
                        * 1000.0;
                    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
                    let mib = |field: &str| {
                        status
                            .lines()
                            .find_map(|line| {
                                line.strip_prefix(field)?
                                    .split_whitespace()
                                    .next()?
                                    .parse::<f64>()
                                    .ok()
                            })
                            .map(|kb| kb / 1024.0)
                    };
                    let report = serde_json::json!({
                        "schema_version": stats.schema_version,
                        "db_open_ms": stats.db_open_ms,
                        "first_frame_ms": first_frame_ms,
                        "rss_mb": mib("VmRSS:"), "hwm_mb": mib("VmHWM:"),
                        "mapped_bytes": stats.mapped_bytes,
                        "decoded_heap_bytes": stats.decoded_heap_bytes,
                    });
                    eprintln!("CHIP_VIEWER_TTFF={report}");
                    ctx.send_viewport_cmd(ViewportCommand::Close);
                });
            }),
        );
        ctx.request_repaint();
    });
}
