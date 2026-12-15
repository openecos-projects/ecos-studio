use super::*;
use image::RgbaImage;
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Default)]
pub(in crate::app) struct Screenshot {
    requested: bool,
    pending: Option<Receiver<Result<PathBuf, String>>>,
    status: Option<String>,
}

impl Screenshot {
    fn start(
        &mut self,
        ctx: &egui::Context,
        path: PathBuf,
        render: impl FnOnce() -> Result<RgbaImage, String> + Send + 'static,
    ) {
        let (send, receive) = mpsc::channel();
        let ctx = ctx.clone();
        match thread::Builder::new()
            .name("chip-viewer-png".into())
            .spawn(move || {
                let result = render().and_then(|image| write_png(&path, &image).map(|()| path));
                let _ = send.send(result);
                ctx.request_repaint();
            }) {
            Ok(_) => {
                self.pending = Some(receive);
                self.status = Some("Exporting PNG…".into());
            }
            Err(error) => self.status = Some(format!("PNG export failed: {error}")),
        }
    }

    pub(in crate::app) fn status_ui(&mut self, ui: &mut egui::Ui) {
        if let Some(result) = self.pending.as_ref().map(Receiver::try_recv) {
            self.status = match &result {
                Ok(Ok(path)) => Some(format!("Saved {}", path.display())),
                Ok(Err(error)) => Some(format!("PNG export failed: {error}")),
                Err(TryRecvError::Disconnected) => Some("PNG export worker stopped".into()),
                Err(TryRecvError::Empty) => Some("Exporting PNG…".into()),
            };
            if !matches!(result, Err(TryRecvError::Empty)) {
                self.pending = None;
            }
        }
        if let Some(status) = &self.status {
            ui.small(if status.starts_with("Saved ") {
                "PNG saved"
            } else if status.contains("failed") {
                "PNG failed"
            } else {
                status
            })
            .on_hover_text(status);
        }
    }
}

impl LoadedViewer {
    pub(in crate::app) fn screenshot_button(&mut self, ui: &mut egui::Ui) {
        let busy = self.screenshot.pending.is_some();
        let enabled = !busy && self.view_mode == ViewMode::TwoD && self.stats.bbox.is_some();
        let clicked = ui
            .add_enabled(enabled, egui::Button::new("Export PNG"))
            .on_hover_text("Export 2D viewport (Ctrl+Shift+S)")
            .clicked();
        let shortcut = enabled
            && !super::navigation::text_input_focused(ui.ctx())
            && ui.input_mut(|input| {
                input.consume_key(egui::Modifiers::CTRL | egui::Modifiers::SHIFT, egui::Key::S)
            });
        self.screenshot.requested |= clicked || shortcut;
    }

    pub(super) fn export_canvas(&mut self, ctx: &egui::Context, canvas: egui::Rect, world: Rect32) {
        if !std::mem::take(&mut self.screenshot.requested) || !canvas.is_positive() {
            return;
        }

        let manifest = &self.db.snapshot().manifest().path;
        let file_name = format!(
            "chip-viewer-{}.png",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let path = manifest.with_file_name(file_name);
        let viewport = screen_to_world_rect(canvas, world, canvas, self.zoom, self.pan);
        let layers = render_query_layer_ids(&self.layers, self.object_visibility);
        let request = self.cpu_scene_request(
            ctx,
            world,
            viewport,
            canvas,
            layers,
            self.canvas_background(ctx),
            false,
        );
        self.screenshot
            .start(ctx, path, move || cpu_scene::render_png_viewport(request));
    }

    pub(super) fn canvas_background(&self, ctx: &egui::Context) -> egui::Color32 {
        if !ctx.style().visuals.dark_mode {
            return egui::Color32::from_rgb(250, 251, 253);
        }
        let [r, g, b, _] = self.color_theme.background_rgba();
        let [r, g, b] = [r, g, b].map(|channel| (channel * 255.0).round() as u8);
        egui::Color32::from_rgb(r, g, b)
    }
}

fn write_png(path: &Path, image: &RgbaImage) -> Result<(), String> {
    image
        .save_with_format(path, image::ImageFormat::Png)
        .map_err(|error| format!("{}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_export_writes_decodable_pixels() {
        let dir = crate::app::tests::temp_snapshot_dir("screenshot-png");
        let path = dir.join("export.png");
        let expected: RgbaImage = RgbaImage::from_pixel(16, 12, image::Rgba([250, 251, 253, 255]));
        write_png(&path, &expected).unwrap();
        assert!(fs::metadata(&path).unwrap().len() > 8);
        assert_eq!(image::open(path).unwrap().into_rgba8(), expected);
        fs::remove_dir_all(dir).unwrap();
    }
}
