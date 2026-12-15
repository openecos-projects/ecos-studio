//! Native PNG and bounded, asynchronous raw-video encoding.
use anyhow::{ensure, Context, Result};
use std::{
    ffi::OsString,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Format {
    Png,
    Gif,
    Mp4,
}
impl Format {
    pub fn ext(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Gif => "gif",
            Self::Mp4 => "mp4",
        }
    }
}

pub(super) fn output_path(
    root: &Path,
    design: &str,
    step: &str,
    timestamp: u128,
    format: Format,
) -> Result<PathBuf> {
    fn component(label: &str) -> Result<String> {
        ensure!(
            !label.contains(['/', '\\']) && label != ".." && label != ".",
            "Export name contains a path component"
        );
        let safe: String = label
            .chars()
            .take(64)
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        Ok(if safe.is_empty() {
            "unknown".into()
        } else {
            safe
        })
    }
    Ok(root.join("exports").join(format!(
        "replay_{}_{}_{timestamp}.{}",
        component(design)?,
        component(step)?,
        format.ext()
    )))
}

fn args(format: Format, size: [usize; 2], fps: u32, path: &Path) -> Vec<OsString> {
    let dims = format!("{}x{}", size[0], size[1]);
    let rate = fps.to_string();
    let filter = format!(
        r"fps={fps},scale=min(1280\,iw):-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse"
    );
    let mut args = vec![
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        &dims,
        "-r",
        &rate,
        "-i",
        "-",
        "-vf",
    ];
    match format {
        Format::Mp4 => args.extend([
            "pad=ceil(iw/2)*2:ceil(ih/2)*2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "medium",
            "-crf",
            "18",
        ]),
        Format::Gif => args.push(&filter),
        Format::Png => unreachable!(),
    }
    args.into_iter()
        .map(OsString::from)
        .chain(Some(path.into()))
        .collect()
}

// Reserve a new timestamped destination. Failed and cancelled jobs own their cleanup.
struct Output {
    path: PathBuf,
    published: bool,
}
impl Output {
    fn reserve(path: PathBuf) -> Result<Self> {
        let dir = path.parent().context("Missing export directory")?;
        fs::create_dir_all(dir)?;
        ensure!(
            fs::symlink_metadata(dir)?.is_dir(),
            "exports must be a directory in the workspace"
        );
        let path = std::path::absolute(path)?;
        fs::File::create_new(&path).with_context(|| format!("Cannot create {}", path.display()))?;
        Ok(Self {
            path,
            published: false,
        })
    }
}
impl Drop for Output {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_file(&self.path);
        }
    }
}

pub(super) enum Input {
    Frame(Arc<egui::ColorImage>),
    Finish,
}
pub(super) enum Reply {
    Written,
    Done(Result<PathBuf, String>),
}

#[derive(Default)]
struct Process {
    child: Option<Child>,
    cancelled: bool,
}

pub(super) struct Encoder {
    pub input: mpsc::Sender<Input>,
    pub replies: mpsc::Receiver<Reply>,
    process: Arc<Mutex<Process>>,
}
impl Drop for Encoder {
    fn drop(&mut self) {
        let mut p = self.process.lock().unwrap();
        p.cancelled = true;
        if let Some(child) = &mut p.child {
            let _ = child.kill();
        }
    }
}
impl Encoder {
    pub fn start(format: Format, path: PathBuf, fps: u32, ctx: egui::Context) -> Result<Self> {
        let (input, rx) = mpsc::channel();
        let (tx, replies) = mpsc::channel();
        let process = Arc::new(Mutex::new(Process::default()));
        let shared = process.clone();
        thread::Builder::new()
            .name("replay-export".into())
            .spawn(move || {
                let result = encode(format, path, fps, &rx, &shared, || {
                    let _ = tx.send(Reply::Written);
                    ctx.request_repaint();
                });
                let _ = tx.send(Reply::Done(result.map_err(|e| format!("{e:#}"))));
                ctx.request_repaint();
            })?;
        Ok(Self {
            input,
            replies,
            process,
        })
    }
}
fn rgba(image: &egui::ColorImage) -> Vec<u8> {
    image
        .pixels
        .iter()
        .flat_map(|p| p.to_srgba_unmultiplied())
        .collect()
}
fn encode(
    format: Format,
    path: PathBuf,
    fps: u32,
    rx: &mpsc::Receiver<Input>,
    shared: &Mutex<Process>,
    ack: impl Fn(),
) -> Result<PathBuf> {
    let Input::Frame(first) = rx.recv()? else {
        anyhow::bail!("Missing first frame")
    };
    let size = first.size;
    let mut output = Output::reserve(path)?;
    if format == Format::Png {
        image::save_buffer_with_format(
            &output.path,
            &rgba(&first),
            size[0].try_into()?,
            size[1].try_into()?,
            image::ColorType::Rgba8,
            image::ImageFormat::Png,
        )?;
    } else {
        let (mut stdin, mut stderr) = {
            let mut p = shared.lock().unwrap();
            ensure!(!p.cancelled, "Export cancelled");
            let mut child = Command::new("ffmpeg")
                .args(args(format, size, fps, &output.path))
                .stdin(Stdio::piped())
                .stderr(Stdio::piped())
                .stdout(Stdio::null())
                .spawn()
                .context("Cannot launch ffmpeg. Install ffmpeg and add it to PATH")?;
            let pipes = (child.stdin.take().unwrap(), child.stderr.take().unwrap());
            p.child = Some(child);
            pipes
        };
        let diagnostic = thread::spawn(move || {
            let mut message = Vec::new();
            let _ = (&mut stderr).take(4096).read_to_end(&mut message);
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
            String::from_utf8_lossy(&message).into_owned()
        });
        let writes = (|| -> Result<()> {
            let mut image = first;
            loop {
                ensure!(
                    image.size == size,
                    "Window dimensions changed. Retry without resizing the Replay window"
                );
                stdin.write_all(&rgba(&image))?;
                ack();
                match rx.recv()? {
                    Input::Frame(next) => image = next,
                    Input::Finish => break,
                }
            }
            Ok(())
        })();
        drop(stdin);
        let status = loop {
            let mut p = shared.lock().unwrap();
            let child = p.child.as_mut().unwrap();
            if writes.is_err() {
                let _ = child.kill();
            }
            if let Some(status) = child.try_wait()? {
                p.child = None;
                break status;
            }
            drop(p);
            thread::sleep(Duration::from_millis(15));
        };
        let diagnostic = diagnostic.join().unwrap_or_default();
        writes.with_context(|| format!("ffmpeg stopped receiving frames. {diagnostic}"))?;
        ensure!(status.success(), "ffmpeg failed ({status}). {diagnostic}");
    }
    output.published = true;
    Ok(output.path.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_sanitize_labels_and_reject_traversal() {
        let root = Path::new("/work");
        for format in [Format::Mp4, Format::Gif, Format::Png] {
            assert_eq!(
                output_path(root, "my design", "route;done", 32, format).unwrap(),
                root.join(format!(
                    "exports/replay_my_design_route_done_32.{}",
                    format.ext()
                ))
            );
            for label in ["..", "../outside", r"..\outside", "/tmp/file"] {
                assert!(output_path(root, label, "step", 1, format).is_err());
                assert!(output_path(root, "design", label, 1, format).is_err());
            }
        }
    }
    #[test]
    fn argv_keeps_filters_and_destination_as_individual_arguments() {
        let path = Path::new("/workspace with spaces/export.ext");
        for format in [Format::Gif, Format::Mp4] {
            let args = args(format, [1001, 1029], 15, path);
            let args: Vec<_> = args.iter().map(|s| s.to_str().unwrap()).collect();
            assert_eq!(
                &args[..14],
                [
                    "-loglevel",
                    "error",
                    "-y",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgba",
                    "-s",
                    "1001x1029",
                    "-r",
                    "15",
                    "-i",
                    "-",
                    "-vf"
                ]
            );
            assert_eq!(args.last(), Some(&path.to_str().unwrap()));
            if format == Format::Mp4 {
                assert_eq!(
                    &args[14..args.len() - 1],
                    [
                        "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                        "-c:v",
                        "libx264",
                        "-pix_fmt",
                        "yuv420p",
                        "-preset",
                        "medium",
                        "-crf",
                        "18"
                    ]
                );
            } else {
                assert_eq!(
                    &args[14..args.len() - 1],
                    [
                        r"fps=15,scale=min(1280\,iw):-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse"
                    ]
                );
            }
        }
    }
    #[test]
    fn native_png_worker_writes_exact_rgba_pixels() {
        let fixture = super::super::data::tests::Fixture::new();
        let path = output_path(&fixture.0, "core", "place", 1, Format::Png).unwrap();
        let encoder =
            Encoder::start(Format::Png, path.clone(), 15, egui::Context::default()).unwrap();
        let pixels = [255, 0, 0, 255, 0, 255, 0, 255];
        encoder
            .input
            .send(Input::Frame(Arc::new(
                egui::ColorImage::from_rgba_unmultiplied([2, 1], &pixels),
            )))
            .unwrap();
        let Reply::Done(result) = encoder
            .replies
            .recv_timeout(Duration::from_secs(3))
            .unwrap()
        else {
            panic!("unexpected video acknowledgement")
        };
        assert_eq!(result.unwrap(), path);
        assert_eq!(image::open(path).unwrap().into_rgba8().into_raw(), pixels);
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires ffmpeg with libx264, GIF encoding and ffprobe"]
fn installed_codecs_encode_odd_sized_frames_and_clean_up_after_resize() {
    use super::data::tests::Fixture;
    let fixture = Fixture::new();
    for format in [Format::Mp4, Format::Gif] {
        let path = output_path(&fixture.0, "test", "routing", 0, format).unwrap();
        let encoder = Encoder::start(format, path.clone(), 30, egui::Context::default()).unwrap();
        for color in [
            egui::Color32::RED,
            egui::Color32::GREEN,
            egui::Color32::BLUE,
        ] {
            encoder
                .input
                .send(Input::Frame(Arc::new(egui::ColorImage::new(
                    [55, 29],
                    color,
                ))))
                .unwrap();
            assert!(matches!(
                encoder
                    .replies
                    .recv_timeout(Duration::from_secs(15))
                    .unwrap(),
                Reply::Written
            ));
        }
        encoder.input.send(Input::Finish).unwrap();
        let Reply::Done(result) = encoder
            .replies
            .recv_timeout(Duration::from_secs(15))
            .unwrap()
        else {
            panic!("missing encoder result")
        };
        assert_eq!(result.unwrap(), path);
        let probe = Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-count_frames",
                "-show_entries",
                "stream=codec_name,width,height,nb_read_frames,pix_fmt",
                "-of",
                "json",
            ])
            .arg(path)
            .output()
            .unwrap();
        assert!(probe.status.success());
        let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
        let stream = &info["streams"][0];
        assert_eq!(stream["nb_read_frames"], "3");
        if format == Format::Mp4 {
            assert_eq!(stream["codec_name"], "h264");
            assert_eq!(stream["pix_fmt"], "yuv420p");
            assert_eq!(
                (stream["width"].as_u64(), stream["height"].as_u64()),
                (Some(56), Some(30))
            );
        } else {
            assert_eq!(stream["codec_name"], "gif");
        }
    }
    let path = output_path(&fixture.0, "test", "resize", 1, Format::Mp4).unwrap();
    let encoder = Encoder::start(Format::Mp4, path.clone(), 15, egui::Context::default()).unwrap();
    for size in [[31, 31], [31, 33]] {
        encoder
            .input
            .send(Input::Frame(Arc::new(egui::ColorImage::new(
                size,
                egui::Color32::RED,
            ))))
            .unwrap();
    }
    assert!(matches!(
        encoder
            .replies
            .recv_timeout(Duration::from_secs(10))
            .unwrap(),
        Reply::Written
    ));
    let Reply::Done(Err(message)) = encoder
        .replies
        .recv_timeout(Duration::from_secs(10))
        .unwrap()
    else {
        panic!("resize should abort")
    };
    assert!(message.contains("Window dimensions changed"));
    assert!(!path.exists());
}
