mod capture;
mod focus;
mod overlay;

use crate::app::{AnalysisTab, LoadedViewer};
use crate::visual_ipc::protocol::{
    FocusTargetKind, VisualIpcCommand, VisualIpcError, VisualIpcResponse,
};
use crate::visual_ipc::{self, QueuedCommand, VisualIpcPaths};
use chip_model::{Rect32, ShapeId};
use eframe::egui;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};

type Reply = Result<Value, VisualIpcError>;

// Wire coordinates follow the desktop visual IPC contract.
fn bbox_coordinates(bbox: Rect32) -> [i32; 4] {
    [bbox.lx, bbox.ly, bbox.hx, bbox.hy]
}

const POLL_INTERVAL: Duration = Duration::from_millis(50);
const IDLE_REPAINT: Duration = Duration::from_millis(100);

pub(super) struct VisualIpcBridge {
    command_dir: PathBuf,
    result_dir: PathBuf,
    capture_dir: Option<PathBuf>,
    last_poll: Instant,
    in_flight: Option<InFlightVisualCommand>,
    last_canvas_rect: Option<egui::Rect>,
    pixels_per_point: f32,
    response: Option<VisualIpcResponse>,
}

struct InFlightVisualCommand {
    id: String,
    work: VisualWork,
}

enum VisualWork {
    Overlay(overlay::OverlayRequest),
    ClockTreeFocus(focus::FocusRequest),
    Focus(focus::FocusRequest),
    Capture(capture::CaptureRequest),
}

impl VisualIpcBridge {
    pub(super) fn new(paths: VisualIpcPaths) -> Self {
        Self {
            command_dir: paths.command_dir,
            result_dir: paths.result_dir,
            capture_dir: paths.capture_dir,
            last_poll: Instant::now(),
            in_flight: None,
            last_canvas_rect: None,
            pixels_per_point: 1.0,
            response: None,
        }
    }

    pub(super) fn record_canvas(&mut self, rect: egui::Rect, pixels_per_point: f32) {
        self.last_canvas_rect = Some(rect);
        self.pixels_per_point = pixels_per_point;
    }

    fn poll(&mut self, viewer: &mut LoadedViewer, ctx: &egui::Context) {
        ctx.request_repaint_after(IDLE_REPAINT);
        // Check pending screenshots on every frame because egui events are transient.
        if let Some(mut command) = self.in_flight.take() {
            let reply = match &mut command.work {
                VisualWork::Overlay(request) => request.poll(viewer),
                VisualWork::ClockTreeFocus(request) | VisualWork::Focus(request) => {
                    request.poll(viewer, ctx)
                }
                VisualWork::Capture(request) => {
                    request.poll(viewer, ctx, self.last_canvas_rect, self.pixels_per_point)
                }
            };
            if let Some(reply) = reply {
                self.response = Some(VisualIpcResponse::from_result(command.id, reply));
                self.publish_response();
            } else {
                self.in_flight = Some(command);
            }
            return;
        }
        if self.last_poll.elapsed() < POLL_INTERVAL {
            return;
        }
        self.last_poll = Instant::now();
        if self.response.is_some() {
            self.publish_response();
            return;
        }

        match visual_ipc::take_next_command(&self.command_dir) {
            Ok(Some(QueuedCommand::Rejected(response))) => self.response = Some(response),
            Ok(Some(QueuedCommand::Request(request))) => {
                let work = match request.command {
                    VisualIpcCommand::Ping => {
                        self.response = Some(VisualIpcResponse::from_result(
                            request.id,
                            Ok(json!({"pong":true})),
                        ));
                        self.publish_response();
                        return;
                    }
                    VisualIpcCommand::GetState => {
                        self.response = Some(VisualIpcResponse::from_result(
                            request.id,
                            Ok(viewer.visual_ipc_state()),
                        ));
                        self.publish_response();
                        return;
                    }
                    VisualIpcCommand::SetOverlay {
                        kind,
                        layer,
                        focus_peak,
                    } => VisualWork::Overlay(overlay::OverlayRequest {
                        kind,
                        layer,
                        focus_peak,
                        selected: None,
                    }),
                    VisualIpcCommand::FocusTarget {
                        kind,
                        target,
                        zoom_padding,
                    } => {
                        let focus = focus::FocusRequest {
                            kind,
                            target,
                            zoom_padding,
                        };
                        if kind == FocusTargetKind::ClockTree {
                            VisualWork::ClockTreeFocus(focus)
                        } else {
                            VisualWork::Focus(focus)
                        }
                    }
                    VisualIpcCommand::CaptureViewport {
                        output_path,
                        width,
                        height,
                        canvas_only,
                    } => {
                        match capture::CaptureRequest::new(
                            self.capture_dir.as_deref(),
                            &output_path,
                            width,
                            height,
                            canvas_only.unwrap_or(false),
                        ) {
                            Ok(request) => VisualWork::Capture(request),
                            Err(error) => {
                                self.response =
                                    Some(VisualIpcResponse::from_result(request.id, Err(error)));
                                self.publish_response();
                                return;
                            }
                        }
                    }
                };
                self.in_flight = Some(InFlightVisualCommand {
                    id: request.id,
                    work,
                });
                ctx.request_repaint();
            }
            Ok(None) => {}
            Err(error) => log::warn!("Unable to read visual IPC queue: {error}"),
        }
        self.publish_response();
    }

    fn publish_response(&mut self) {
        if let Some(response) = &self.response {
            match visual_ipc::write_response(&self.result_dir, response) {
                Ok(()) => self.response = None,
                Err(error) => log::warn!("Unable to publish visual IPC response: {error}"),
            }
        }
    }
}

impl LoadedViewer {
    pub(super) fn poll_visual_ipc(&mut self, ctx: &egui::Context) {
        if let Some(mut bridge) = self.visual_ipc.take() {
            bridge.poll(self, ctx);
            self.visual_ipc = Some(bridge);
        }
    }

    // Projected ECCDB entities can exceed JavaScript's exact integer range.
    // Keep those handles usable as decimal focus_target inputs.
    fn visual_shape_id(&self) -> Value {
        let id: Option<ShapeId> = self
            .native_canvas
            .as_ref()
            .and_then(|canvas| canvas.selected_detail())
            .map(|detail| detail.entity_id)
            .or(self.selected);
        match id {
            Some(id) if id > crate::app::MAX_JAVASCRIPT_SAFE_INTEGER => json!(id.to_string()),
            _ => json!(id),
        }
    }

    fn visual_ipc_state(&self) -> Value {
        let analysis_tab = match self.analysis_tab {
            AnalysisTab::Antenna => "antenna",
            AnalysisTab::ClockTree => "clock_tree",
            AnalysisTab::Drc => "drc",
            AnalysisTab::Lvs => "lvs",
            AnalysisTab::Map => "map",
            AnalysisTab::Timing => "timing",
        };
        json!({
            "analysis_tab": analysis_tab,
            "selected_shape_id": self.visual_shape_id(),
            "active_overlay": self.active_heatmap.as_ref().map(|heatmap| &heatmap.title),
            "map_loading": self.map_loading.is_some(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::analysis_loader::AnalysisPaths;
    use crate::visual_ipc::test_support::TestDir;
    use std::fs;

    pub(super) fn native_viewer(def: &str) -> LoadedViewer {
        use crate::app::{EditOptions, NativeCanvasSource, PreparedViewer};
        let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../crates/chip-view-backend/tests/fixtures");
        let prepared = PreparedViewer::from_native(
            NativeCanvasSource::LefDef {
                def: fixtures.join(def),
                lefs: vec![fixtures.join("placed_pin.lef")],
            },
            None,
        )
        .unwrap();
        LoadedViewer::new(
            chip_display::ColorTheme::Vivid,
            prepared,
            EditOptions::default(),
            AnalysisPaths::default(),
            wgpu::TextureFormat::Bgra8Unorm,
            crate::RenderMode::EguiOnly,
        )
    }

    #[test]
    fn headless_ipc_drains_commands_and_reports_state() {
        let root = TestDir::new();
        let mut viewer = native_viewer("placed_pin.def");
        let command_dir = root.0.join("commands");
        let result_dir = root.0.join("results");
        fs::create_dir(&command_dir).unwrap();
        viewer.visual_ipc = Some(VisualIpcBridge::new(VisualIpcPaths {
            command_dir: command_dir.clone(),
            result_dir: result_dir.clone(),
            capture_dir: None,
        }));
        let ctx = egui::Context::default();
        let commands = [
            ("ping", json!({"cmd":"ping"})),
            (
                "focus",
                json!({"cmd":"focus_target","kind":"bbox","target":"10,0,20,30"}),
            ),
            ("state", json!({"cmd":"get_state"})),
        ];
        for (id, command) in commands {
            fs::write(
                command_dir.join(format!("cmd-{id}.json")),
                json!({"id":id,"command":command}).to_string(),
            )
            .unwrap();
            viewer.visual_ipc.as_mut().unwrap().last_poll -= POLL_INTERVAL;
            let _ = ctx.run(egui::RawInput::default(), |ctx| viewer.poll_visual_ipc(ctx));
            let _ = ctx.run(egui::RawInput::default(), |ctx| viewer.poll_visual_ipc(ctx));
            let bytes = fs::read(result_dir.join(format!("res-{id}.json"))).unwrap();
            let reply: VisualIpcResponse = serde_json::from_slice(&bytes).unwrap();
            assert!(reply.ok, "{reply:?}");
            let data = reply.data.unwrap();
            match id {
                "ping" => assert_eq!(data, json!({"pong":true})),
                "focus" => assert_eq!(
                    data,
                    json!({
                        "focused":true,"kind":"bbox","target":"10,0,20,30","bbox":[10,0,20,30]
                    })
                ),
                "state" => assert_eq!(data["analysis_tab"], "map"),
                _ => unreachable!(),
            }
        }
        assert_eq!(fs::read_dir(command_dir).unwrap().count(), 0);
    }
}
