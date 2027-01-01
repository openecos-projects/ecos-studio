use super::{Reply, VisualIpcError};
use crate::app::{LoadedViewer, NativeCanvasScene, ViewMode};
use crate::visual_ipc::atomic_write;
use eframe::egui;
use image::{codecs::png::PngEncoder, imageops::FilterType, ImageEncoder, RgbaImage};
use serde_json::json;
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{Duration, Instant};

const SETTLE_TIMEOUT: Duration = Duration::from_secs(1);
const SCREENSHOT_TIMEOUT: Duration = Duration::from_secs(5);

pub(super) struct CaptureRequest {
    root: PathBuf,
    path: PathBuf,
    size: CaptureSize,
    canvas_only: bool,
    stage: CaptureStage,
}

#[derive(Clone, Copy)]
struct CaptureSize {
    width: Option<u32>,
    height: Option<u32>,
}

enum CaptureStage {
    Settling(Instant),
    Screenshot {
        started: Instant,
        token: CaptureToken,
    },
    Encoding(Receiver<Reply>),
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct CaptureToken(u64);

#[derive(Clone, Copy)]
struct CanvasCrop {
    rect: egui::Rect,
    pixels_per_point: f32,
}

impl CaptureRequest {
    pub(super) fn new(
        root: Option<&Path>,
        output_path: &str,
        width: Option<u32>,
        height: Option<u32>,
        canvas_only: bool,
    ) -> Result<Self, VisualIpcError> {
        let size = CaptureSize { width, height };
        let (root, path) = validate_capture_output_path(root, output_path, size)?;
        Ok(Self {
            root,
            path,
            size,
            canvas_only,
            stage: CaptureStage::Settling(Instant::now()),
        })
    }

    pub(super) fn poll(
        &mut self,
        viewer: &LoadedViewer,
        ctx: &egui::Context,
        last_canvas_rect: Option<egui::Rect>,
        pixels_per_point: f32,
    ) -> Option<Reply> {
        match &self.stage {
            CaptureStage::Settling(started) => {
                let unsettled = viewer.pending_focus.is_some()
                    || viewer.focus_animation.is_some()
                    || viewer.map_loading.is_some()
                    || viewer
                        .native_canvas
                        .as_ref()
                        .is_some_and(NativeCanvasScene::has_pending_exact)
                    || (viewer.view_mode == ViewMode::ThreeD
                        && viewer.camera_ctrl_3d.current != viewer.camera_ctrl_3d.target);
                if !unsettled || started.elapsed() >= SETTLE_TIMEOUT {
                    let token = CaptureToken(ctx.cumulative_pass_nr());
                    ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(egui::UserData::new(
                        token,
                    )));
                    self.stage = CaptureStage::Screenshot {
                        started: Instant::now(),
                        token,
                    };
                }
                None
            }
            CaptureStage::Screenshot { started, token } => {
                let viewport = ctx.viewport_id();
                let screenshot = ctx.input(|input| {
                    input.events.iter().find_map(|event| match event {
                        egui::Event::Screenshot {
                            viewport_id,
                            user_data,
                            image,
                        } if *viewport_id == viewport
                            && user_data
                                .data
                                .as_ref()
                                .and_then(|data| data.downcast_ref::<CaptureToken>())
                                == Some(token) =>
                        {
                            Some(image.clone())
                        }
                        _ => None,
                    })
                });
                let Some(screenshot) = screenshot else {
                    return (started.elapsed() >= SCREENSHOT_TIMEOUT).then(|| {
                        Err(VisualIpcError::new(
                            "screenshot_timeout",
                            "The viewport did not return a screenshot",
                        ))
                    });
                };

                let crop = if self.canvas_only {
                    let Some(rect) = last_canvas_rect else {
                        return Some(Err(VisualIpcError::new(
                            "canvas_unavailable",
                            "No layout canvas was rendered",
                        )));
                    };
                    Some(CanvasCrop {
                        rect,
                        pixels_per_point,
                    })
                } else {
                    None
                };
                let (sender, receiver) = mpsc::channel();
                let root = self.root.clone();
                let path = self.path.clone();
                let size = self.size;
                let wake = ctx.clone();
                let worker = std::thread::Builder::new()
                    .name("visual-ipc-png".into())
                    .spawn(move || {
                        // Recheck after the asynchronous screenshot, before writing to disk.
                        let result = resolve_capture_path(&root, &path)
                            .and_then(|path| encode_and_write_png(&path, &screenshot, crop, size));
                        let _ = sender.send(result);
                        wake.request_repaint();
                    });
                if let Err(error) = worker {
                    return Some(Err(capture_io_error(error)));
                }
                self.stage = CaptureStage::Encoding(receiver);
                None
            }
            CaptureStage::Encoding(receiver) => match receiver.try_recv() {
                Ok(result) => Some(result),
                Err(TryRecvError::Empty) => None,
                Err(TryRecvError::Disconnected) => Some(Err(VisualIpcError::new(
                    "capture_failed",
                    "PNG encoder stopped",
                ))),
            },
        }
    }
}

fn validate_capture_output_path(
    capture_dir: Option<&Path>,
    output: &str,
    size: CaptureSize,
) -> Result<(PathBuf, PathBuf), VisualIpcError> {
    let configured = capture_dir.ok_or_else(|| {
        VisualIpcError::new(
            "capture_dir_not_configured",
            "Set --capture-dir to enable PNG captures",
        )
    })?;
    for dim in [size.width, size.height].into_iter().flatten() {
        if !(64..=8192).contains(&dim) {
            return Err(VisualIpcError::new(
                "invalid_capture_dimensions",
                "Width and height must be between 64 and 8192 pixels",
            ));
        }
    }

    let path = Path::new(output);
    if output.contains('\0')
        || output.ends_with(['/', '\\'])
        || path.components().any(|part| part == Component::ParentDir)
        || path
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("png"))
    {
        return Err(VisualIpcError::new(
            "invalid_capture_path",
            "Expected a .png path without traversal or NUL bytes",
        ));
    }
    #[cfg(windows)]
    if path.components().any(|part| match part {
        Component::Normal(name) => {
            let name = name.to_string_lossy();
            name.contains(':') || name.ends_with(['.', ' '])
        }
        _ => false,
    }) {
        return Err(VisualIpcError::new(
            "invalid_capture_path",
            "Invalid Windows path component",
        ));
    }

    let root = configured.canonicalize().map_err(capture_io_error)?;
    if !root.is_dir() {
        return Err(VisualIpcError::new(
            "invalid_capture_path",
            "The capture root must be a directory",
        ));
    }
    let configured = std::path::absolute(configured).map_err(capture_io_error)?;
    // Accept both the path the launcher supplied and its canonical spelling.
    let relative = if path.is_absolute() {
        path.strip_prefix(&root)
            .or_else(|_| path.strip_prefix(configured))
            .map_err(|_| path_escape())?
    } else {
        path
    };
    let target = root.join(relative);
    let path = resolve_capture_path(&root, &target)?;
    Ok((root, path))
}

fn resolve_capture_path(root: &Path, target: &Path) -> Result<PathBuf, VisualIpcError> {
    if root.canonicalize().map_err(capture_io_error)? != root {
        return Err(path_escape());
    }
    let relative = target.strip_prefix(root).map_err(|_| path_escape())?;
    let file = relative.file_name().ok_or_else(path_escape)?;
    let parents = relative.parent().ok_or_else(path_escape)?;
    let mut directory = root.to_path_buf();
    for component in parents.components() {
        let name = match component {
            Component::Normal(name) => name,
            Component::CurDir => continue,
            _ => return Err(path_escape()),
        };
        let next = directory.join(name);
        match next.symlink_metadata() {
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => match fs::create_dir(&next) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(capture_io_error(error)),
            },
            Err(error) => return Err(capture_io_error(error)),
        }
        directory = next.canonicalize().map_err(|_| path_escape())?;
        if !directory.starts_with(root) || !directory.is_dir() {
            return Err(path_escape());
        }
    }
    let path = directory.join(file);
    match path.symlink_metadata() {
        Ok(metadata) if !metadata.is_file() => Err(path_escape()),
        Ok(_) => Ok(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(path),
        Err(error) => Err(capture_io_error(error)),
    }
}

fn path_escape() -> VisualIpcError {
    VisualIpcError::new(
        "symlink_escape_rejected",
        "Capture output must be a regular file inside the capture directory",
    )
}

fn capture_io_error(error: io::Error) -> VisualIpcError {
    VisualIpcError::new("capture_failed", error.to_string())
}

fn encode_and_write_png(
    path: &Path,
    screenshot: &egui::ColorImage,
    crop: Option<CanvasCrop>,
    size: CaptureSize,
) -> Reply {
    let [image_width, image_height] = screenshot.size;
    let (x_start, y_start, x_end, y_end) = match crop {
        Some(CanvasCrop {
            rect,
            pixels_per_point,
        }) => {
            let to_pixels = |coordinate: f32, upper: bool, limit: usize| {
                let pixel = coordinate * pixels_per_point;
                let rounded = if upper { pixel.ceil() } else { pixel.floor() };
                (rounded as usize).min(limit)
            };
            (
                to_pixels(rect.min.x, false, image_width),
                to_pixels(rect.min.y, false, image_height),
                to_pixels(rect.max.x, true, image_width),
                to_pixels(rect.max.y, true, image_height),
            )
        }
        None => (0, 0, image_width, image_height),
    };
    if x_end <= x_start || y_end <= y_start {
        return Err(VisualIpcError::new(
            "canvas_unavailable",
            "The screenshot area is empty",
        ));
    }
    let pixels = (y_start..y_end)
        .flat_map(|y| &screenshot.pixels[y * image_width + x_start..y * image_width + x_end])
        .flat_map(egui::Color32::to_srgba_unmultiplied)
        .collect();
    let source_width = (x_end - x_start) as u32;
    let source_height = (y_end - y_start) as u32;
    let original = RgbaImage::from_raw(source_width, source_height, pixels)
        .ok_or_else(|| VisualIpcError::new("capture_failed", "Invalid screenshot buffer"))?;
    let width = size.width.unwrap_or(source_width);
    let height = size.height.unwrap_or(source_height);
    let output = if (width, height) == original.dimensions() {
        original
    } else {
        image::imageops::resize(&original, width, height, FilterType::Triangle)
    };
    atomic_write(path, |file| {
        let mut buffered = io::BufWriter::new(file);
        PngEncoder::new(&mut buffered)
            .write_image(
                output.as_raw(),
                width,
                height,
                image::ExtendedColorType::Rgba8,
            )
            .map_err(io::Error::other)?;
        buffered.flush()
    })
    .map_err(capture_io_error)?;
    #[cfg(windows)]
    let path = windows_display_path(path);
    Ok(json!({"path":path,"width":width,"height":height}))
}

// Canonical Windows paths use verbatim prefixes, which the launcher need not
// pass back to its ordinary path APIs.
#[cfg(windows)]
fn windows_display_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::visual_ipc::test_support::TestDir;

    const NATIVE_SIZE: CaptureSize = CaptureSize {
        width: None,
        height: None,
    };

    #[test]
    fn output_paths_only_resolve_inside_the_capture_root() {
        let root = TestDir::new();
        let outside = TestDir::new();
        for output in ["../shot.png", "new/../shot.png", "shot.jpg", "nul\0.png"] {
            assert_eq!(
                validate_capture_output_path(Some(&root.0), output, NATIVE_SIZE)
                    .unwrap_err()
                    .code,
                "invalid_capture_path"
            );
        }
        assert_eq!(
            validate_capture_output_path(None, "shot.png", NATIVE_SIZE)
                .unwrap_err()
                .code,
            "capture_dir_not_configured"
        );

        let outside_path = outside.0.join("nested/shot.png");
        assert_eq!(
            validate_capture_output_path(
                Some(&root.0),
                outside_path.to_str().unwrap(),
                NATIVE_SIZE
            )
            .unwrap_err()
            .code,
            "symlink_escape_rejected",
        );
        assert!(!outside_path.parent().unwrap().exists());

        let directory = root.0.join("directory.png");
        fs::create_dir(&directory).unwrap();
        assert_eq!(
            validate_capture_output_path(Some(&root.0), directory.to_str().unwrap(), NATIVE_SIZE)
                .unwrap_err()
                .code,
            "symlink_escape_rejected",
        );

        let expected = root.0.canonicalize().unwrap().join("nested/shot.PNG");
        let path = validate_capture_output_path(Some(&root.0), "nested/shot.PNG", NATIVE_SIZE)
            .unwrap()
            .1;
        assert_eq!(path, expected);
        assert!(path.parent().unwrap().is_dir());
        assert!(!path.exists());
    }

    #[test]
    fn validates_each_requested_dimension_before_creating_subdirectories() {
        let root = TestDir::new();
        for size in [
            CaptureSize {
                width: Some(0),
                height: None,
            },
            CaptureSize {
                width: None,
                height: Some(63),
            },
            CaptureSize {
                width: Some(8193),
                height: Some(64),
            },
        ] {
            assert_eq!(
                validate_capture_output_path(Some(&root.0), "nested/shot.png", size)
                    .unwrap_err()
                    .code,
                "invalid_capture_dimensions",
            );
        }
        assert!(!root.0.join("nested").exists());
        let size = CaptureSize {
            width: Some(64),
            height: Some(8192),
        };
        assert!(validate_capture_output_path(Some(&root.0), "shot.png", size).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_escaping_ancestors_and_target_symlinks() {
        let root = TestDir::new();
        let outside = TestDir::new();
        std::os::unix::fs::symlink(&outside.0, root.0.join("link")).unwrap();
        std::os::unix::fs::symlink(outside.0.join("absent.png"), root.0.join("shot.png")).unwrap();
        for output in ["link/nested/frame.png", "shot.png"] {
            assert_eq!(
                validate_capture_output_path(Some(&root.0), output, NATIVE_SIZE)
                    .unwrap_err()
                    .code,
                "symlink_escape_rejected",
            );
        }
        assert_eq!(fs::read_dir(&outside.0).unwrap().count(), 0);
    }

    #[test]
    fn encodes_a_resized_canvas_crop_atomically() {
        let root = TestDir::new();
        let path = root.0.join("shot.png");
        let mut frame = egui::ColorImage::new([8, 6], egui::Color32::RED);
        for y in 2..4 {
            for x in 2..6 {
                frame[(x, y)] = egui::Color32::BLUE;
            }
        }
        fs::write(&path, "previous output").unwrap();
        let crop = CanvasCrop {
            rect: egui::Rect::from_min_max(egui::pos2(1.0, 1.0), egui::pos2(3.0, 2.0)),
            pixels_per_point: 2.0,
        };
        let response = encode_and_write_png(
            &path,
            &frame,
            Some(crop),
            CaptureSize {
                width: Some(64),
                height: Some(96),
            },
        )
        .unwrap();
        assert_eq!(response, json!({"path":path,"width":64,"height":96}));
        let png = image::open(&path).unwrap().into_rgba8();
        assert_eq!(png.dimensions(), (64, 96));
        assert!(png.pixels().all(|pixel| pixel.0 == [0, 0, 255, 255]));
        assert_eq!(fs::read_dir(&root.0).unwrap().count(), 1);
    }

    #[test]
    fn requests_a_screenshot_after_settling_and_encodes_the_matching_event() {
        let root = TestDir::new();
        let mut viewer = super::super::tests::native_viewer("placed_pin.def");
        let mut capture =
            CaptureRequest::new(Some(&root.0), "frame.png", None, None, false).unwrap();
        let ctx = egui::Context::default();
        viewer.map_loading = Some(mpsc::channel().1);
        let _ = ctx.run(egui::RawInput::default(), |ctx| {
            assert!(capture.poll(&viewer, ctx, None, 1.0).is_none());
        });
        assert!(matches!(capture.stage, CaptureStage::Settling(_)));

        viewer.map_loading = None;
        let output = ctx.run(egui::RawInput::default(), |ctx| {
            assert!(capture.poll(&viewer, ctx, None, 1.0).is_none());
        });
        let commands = &output.viewport_output[&egui::ViewportId::ROOT].commands;
        let Some(egui::ViewportCommand::Screenshot(token)) = commands.first() else {
            panic!("Expected screenshot request");
        };
        let event = |user_data| egui::Event::Screenshot {
            viewport_id: egui::ViewportId::ROOT,
            user_data,
            image: std::sync::Arc::new(egui::ColorImage::new([100, 80], egui::Color32::GREEN)),
        };
        let _ = ctx.run(
            egui::RawInput {
                events: vec![event(egui::UserData::default())],
                ..Default::default()
            },
            |ctx| assert!(capture.poll(&viewer, ctx, None, 1.0).is_none()),
        );
        assert!(matches!(capture.stage, CaptureStage::Screenshot { .. }));

        let _ = ctx.run(
            egui::RawInput {
                events: vec![event(token.clone())],
                ..Default::default()
            },
            |ctx| assert!(capture.poll(&viewer, ctx, None, 1.0).is_none()),
        );
        let CaptureStage::Encoding(receiver) = capture.stage else {
            panic!("Expected PNG worker")
        };
        let result = receiver
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        assert_eq!(
            (result["width"].as_u64(), result["height"].as_u64()),
            (Some(100), Some(80))
        );
        assert!(root.0.join("frame.png").is_file());
    }
}
