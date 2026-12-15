mod app;
mod edit_domain;
mod wires;
use edit_domain::EditDomain;
#[path = "render/camera3d.rs"]
mod camera3d;
#[path = "render/canvas_gpu.rs"]
mod canvas_gpu;
#[path = "render/canvas_gpu3d.rs"]
mod canvas_gpu3d;
mod cell_style;
mod clock_tree;
mod controls3d;
mod geometry_maps;
mod instance_visibility;
mod ipc;
mod ir_drop;
#[path = "macros/macro_flylines.rs"]
mod macro_flylines;
#[path = "macros/macro_history.rs"]
mod macro_history;
#[path = "macros/macro_interaction.rs"]
mod macro_interaction;
#[path = "macros/macro_keepouts.rs"]
mod macro_keepouts;
#[path = "macros/macro_ops.rs"]
mod macro_ops;
#[path = "macros/macro_orient.rs"]
mod macro_orient;
#[path = "macros/macro_snap.rs"]
mod macro_snap;
#[path = "macros/macro_staging.rs"]
mod macro_staging;
#[path = "macros/macro_toolbar.rs"]
mod macro_toolbar;
mod map_data;
mod map_source;
mod native_backend_view;
#[path = "render/nav3d.rs"]
mod nav3d;
mod power_map;
mod replay;
#[path = "render/slice3d.rs"]
mod slice3d;
mod timing;
mod timing_route;

use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{Context, Result};
use app::ChipViewerApp;
use clap::{Parser, ValueEnum};

const IPC_TOKEN_ENV: &str = "ECOS_CHIP_VIEWER_IPC_TOKEN";

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum RenderMode {
    #[value(name = "gpu")]
    Gpu,
    #[value(name = "software")]
    Software,
    #[value(name = "egui-only")]
    EguiOnly,
}

#[derive(Debug, Parser)]
struct Args {
    #[arg(long)]
    manifest: Option<PathBuf>,

    /// Open an ECCDB v3 snapshot, a three-domain directory, or its design.edb.
    #[arg(long, group = "authority")]
    eccdb: Option<PathBuf>,

    /// Render a stage v3 thumbnail without opening a window.
    #[arg(long, requires = "eccdb")]
    write_thumbnail: Option<PathBuf>,

    /// Play an offline Replay catalog.
    #[arg(long, conflicts_with_all = ["manifest", "eccdb", "native_backend_probe"])]
    replay: Option<PathBuf>,

    /// Attach a native ECCDB LEF/DEF session as the main app canvas scene source.
    #[arg(long, requires = "native_canvas_lefs")]
    native_canvas_def: Option<PathBuf>,

    /// LEF inputs paired with --native-canvas-def.
    #[arg(long = "native-canvas-lef", requires = "native_canvas_def")]
    native_canvas_lefs: Vec<PathBuf>,

    /// Attach native technology, library and design files to the main canvas.
    #[arg(long, num_args = 3, value_names = ["TECH", "LIBRARY", "DESIGN"], group = "authority", conflicts_with_all = ["native_canvas_def", "replay", "native_backend_probe", "native_backend_view", "native_backend_lefdef_view", "native_backend_lefdef_probe"])]
    native_canvas_binary: Option<Vec<PathBuf>>,

    /// Attach declared Bus members to a native ECCDB design.
    #[arg(long, conflicts_with = "native_canvas_def")]
    native_bus_metadata: Option<PathBuf>,

    /// Attach report and Bus sources declared by a workspace geometry manifest.
    #[arg(long, requires = "authority")]
    geometry_companion: Option<PathBuf>,

    /// Compatibility flag. --eccdb already opens the snapshot through the native backend.
    #[arg(long, requires = "eccdb", conflicts_with_all = ["native_canvas_def", "native_canvas_binary"])]
    native_canvas_snapshot: bool,

    /// Open native ECCDB tech/library/design binaries and query one viewport without a window.
    #[arg(long, num_args = 3, value_names = ["TECH", "LIBRARY", "DESIGN"], conflicts_with_all = ["manifest", "eccdb", "replay", "native_backend_view"])]
    native_backend_probe: Option<Vec<PathBuf>>,

    /// Open native ECCDB binaries and render their CXX geometry batch directly.
    #[arg(long, num_args = 3, value_names = ["TECH", "LIBRARY", "DESIGN"], conflicts_with_all = ["manifest", "eccdb", "replay", "native_backend_probe"])]
    native_backend_view: Option<Vec<PathBuf>>,

    /// Import LEF/DEF with ECCDB's native parser and render the resulting batch.
    #[arg(long, num_args = 2.., value_names = ["DEF", "LEF"], conflicts_with_all = ["manifest", "eccdb", "replay", "native_backend_probe", "native_backend_view"])]
    native_backend_lefdef_view: Option<Vec<PathBuf>>,

    /// Import LEF/DEF with ECCDB and emit native open/query timings without a window.
    #[arg(long, num_args = 2.., value_names = ["DEF", "LEF"], conflicts_with_all = ["manifest", "eccdb", "replay", "native_backend_probe", "native_backend_view", "native_backend_lefdef_view"])]
    native_backend_lefdef_probe: Option<Vec<PathBuf>>,

    #[arg(long, default_value = "view", value_parser = ["view", "edit", "replay"])]
    mode: String,

    #[arg(long, value_enum)]
    edit_domain: Option<EditDomain>,

    #[arg(long)]
    readonly_while_running: bool,

    /// App-owned startup status file for the unified Studio loading dialog.
    #[arg(long)]
    replay_progress_file: Option<PathBuf>,

    #[arg(long)]
    edit_command_dir: Option<PathBuf>,

    #[arg(long)]
    edit_result_dir: Option<PathBuf>,

    #[arg(long)]
    edit_dirty: bool,

    /// Save standalone layout edits to this ECCDB bundle.
    #[arg(long, conflicts_with_all = ["manifest", "edit_command_dir", "edit_result_dir", "replay"])]
    native_save_snapshot: Option<PathBuf>,

    /// Macro staging manifest published by the Electron bridge for
    /// macro-placement edit sessions.
    #[arg(long)]
    macro_staging_file: Option<PathBuf>,

    #[arg(long)]
    drc_data: Option<PathBuf>,

    #[arg(long)]
    drc_statis: Option<PathBuf>,

    #[arg(long)]
    antenna_data: Option<PathBuf>,

    #[arg(long)]
    antenna_statis: Option<PathBuf>,

    /// LVS feature report for the current LVS workspace step.
    #[arg(long)]
    lvs_data: Option<PathBuf>,

    /// STA feature directory containing per-corner timing_paths.json files.
    #[arg(long)]
    sta_feature_dir: Option<PathBuf>,

    #[arg(long)]
    map_root: Option<PathBuf>,

    #[arg(long)]
    force_cpu: bool,

    #[arg(long, value_enum)]
    render_mode: Option<RenderMode>,

    #[arg(long, alias = "safe-mode")]
    egui_only: bool,

    #[arg(long)]
    x11: bool,
}

#[derive(Debug, Clone)]
struct GraphicsEnvironment {
    is_wsl: bool,
    has_dxg: bool,
    has_d3d12_mesa: bool,
    has_dzn: bool,
}

impl GraphicsEnvironment {
    fn detect() -> Self {
        let is_wsl = cfg!(target_os = "linux")
            && (std::env::var_os("WSL_DISTRO_NAME").is_some()
                || std::env::var_os("WSL_INTEROP").is_some()
                || Path::new("/dev/dxg").exists());
        let has_dxg = is_wsl && Path::new("/dev/dxg").exists();
        let has_d3d12_mesa = is_wsl
            && (Path::new("/usr/lib/x86_64-linux-gnu/dri/d3d12_dri.so").exists()
                || Path::new("/usr/lib/dri/d3d12_dri.so").exists());
        let has_dzn = is_wsl
            && [
                "/usr/share/vulkan/icd.d/dzn_icd.json",
                "/usr/share/vulkan/icd.d/dzn_icd.x86_64.json",
            ]
            .iter()
            .any(|path| Path::new(path).exists());

        Self {
            is_wsl,
            has_dxg,
            has_d3d12_mesa,
            has_dzn,
        }
    }
}

fn check_libxkbcommon_x11() -> bool {
    #[cfg(target_os = "linux")]
    {
        extern "C" {
            fn dlopen(
                filename: *const std::os::raw::c_char,
                flag: std::os::raw::c_int,
            ) -> *mut std::ffi::c_void;
            fn dlclose(handle: *mut std::ffi::c_void) -> std::os::raw::c_int;
        }
        for name in &["libxkbcommon-x11.so.0\0", "libxkbcommon-x11.so\0"] {
            let handle = unsafe { dlopen(name.as_ptr() as *const _, 1) }; // 1 = RTLD_LAZY
            if !handle.is_null() {
                unsafe {
                    dlclose(handle);
                }
                return true;
            }
        }
        let candidate_paths = [
            "/usr/lib/x86_64-linux-gnu/libxkbcommon-x11.so.0",
            "/usr/lib/x86_64-linux-gnu/libxkbcommon-x11.so",
            "/usr/lib64/libxkbcommon-x11.so.0",
            "/usr/lib64/libxkbcommon-x11.so",
            "/usr/lib/libxkbcommon-x11.so.0",
            "/usr/lib/libxkbcommon-x11.so",
            "/lib/x86_64-linux-gnu/libxkbcommon-x11.so.0",
            "/lib/x86_64-linux-gnu/libxkbcommon-x11.so",
            "/lib64/libxkbcommon-x11.so.0",
            "/lib/libxkbcommon-x11.so.0",
        ];
        candidate_paths.iter().any(|p| Path::new(p).exists())
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

fn configure_linux_window_backend(args: &Args, env: &GraphicsEnvironment) -> Result<()> {
    if !cfg!(target_os = "linux") {
        return Ok(());
    }

    let explicit_wayland = std::env::var("ECOS_WINDOW_BACKEND")
        .map(|v| v.eq_ignore_ascii_case("wayland"))
        .unwrap_or(false);

    let explicit_x11 = args.x11
        || std::env::var("ECOS_WINDOW_BACKEND")
            .map(|v| v.eq_ignore_ascii_case("x11"))
            .unwrap_or(false);

    let wsl_prefers_x11 = env.is_wsl && std::env::var_os("DISPLAY").is_some() && !explicit_wayland;

    let force_x11 = explicit_x11 || wsl_prefers_x11;

    if force_x11 {
        if !check_libxkbcommon_x11() {
            eprintln!("============================================================");
            eprintln!("ECOS Chip Viewer: Missing Required System Dependency");
            eprintln!("------------------------------------------------------------");
            eprintln!("The X11 window backend requires 'libxkbcommon-x11.so.0',");
            eprintln!("which is not installed on your Linux system.");
            eprintln!();
            eprintln!("Alternatively, if running inside WSLg, you can run ECOS Studio");
            eprintln!("inside a Wayland kiosk compositor:");
            eprintln!("    sudo apt update && sudo apt install -y cage");
            eprintln!("    cage -- ./ECOS-Studio... --no-sandbox");
            eprintln!("============================================================");
            anyhow::bail!(
                "Missing required system library 'libxkbcommon-x11.so.0' for X11 rendering. Run: sudo apt install -y libxkbcommon-x11-0"
            );
        }
        std::env::remove_var("WAYLAND_DISPLAY");
        std::env::remove_var("WAYLAND_SOCKET");
        if explicit_x11 {
            eprintln!("ECOS: forcing X11 window backend via explicit option (removed WAYLAND_DISPLAY and WAYLAND_SOCKET)");
        } else {
            eprintln!(
                "ECOS: WSLg detected - defaulting to X11 to prevent Weston compositor crash (microsoft/wslg#1386)"
            );
        }
    }

    eprintln!(
        "ECOS window environment: WAYLAND_DISPLAY={:?}, DISPLAY={:?}",
        std::env::var_os("WAYLAND_DISPLAY"),
        std::env::var_os("DISPLAY"),
    );
    Ok(())
}

fn is_software_adapter(info: &wgpu::AdapterInfo) -> bool {
    matches!(info.device_type, wgpu::DeviceType::Cpu)
        || info.name.to_ascii_lowercase().contains("llvmpipe")
        || info.name.to_ascii_lowercase().contains("softpipe")
        || info.driver.to_ascii_lowercase().contains("llvmpipe")
        || info.driver.to_ascii_lowercase().contains("swrast")
}

fn is_hardware_adapter(info: &wgpu::AdapterInfo) -> bool {
    matches!(
        info.device_type,
        wgpu::DeviceType::IntegratedGpu
            | wgpu::DeviceType::DiscreteGpu
            | wgpu::DeviceType::VirtualGpu
    ) && !is_software_adapter(info)
}

fn probe_hardware_adapter(
    backends: wgpu::Backends,
) -> (Option<wgpu::AdapterInfo>, Option<wgpu::AdapterInfo>) {
    let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
        backends,
        ..Default::default()
    });
    let mut first_info = None;
    let mut hardware_info = None;

    for adapter in instance.enumerate_adapters(backends) {
        let info = adapter.get_info();
        eprintln!(
            "ECOS GPU probe: backend={:?}, type={:?}, name={}, driver={}",
            info.backend, info.device_type, info.name, info.driver
        );
        if first_info.is_none() {
            first_info = Some(info.clone());
        }
        if is_hardware_adapter(&info) && hardware_info.is_none() {
            hardware_info = Some(info);
        }
    }

    (hardware_info, first_info)
}

fn print_startup_diagnostics(
    env: &GraphicsEnvironment,
    hardware_adapter: Option<&wgpu::AdapterInfo>,
    fallback_adapter: Option<&wgpu::AdapterInfo>,
    render_mode: RenderMode,
) {
    let platform = if env.is_wsl {
        "WSL2 / WSLg"
    } else if cfg!(target_os = "linux") {
        "Native Linux"
    } else if cfg!(target_os = "windows") {
        "Windows"
    } else if cfg!(target_os = "macos") {
        "macOS"
    } else {
        "Other"
    };

    let hw_gpu_str = hardware_adapter
        .map(|info| format!("{} ({:?})", info.name, info.backend))
        .unwrap_or_else(|| "Not detected / Unavailable".to_string());

    let fallback_str = fallback_adapter
        .map(|info| format!("{} ({:?})", info.name, info.backend))
        .unwrap_or_else(|| "None".to_string());

    let active_info = hardware_adapter.or(fallback_adapter);

    let driver_str = active_info
        .map(|info| info.driver.clone())
        .unwrap_or_else(|| "None".to_string());

    let adapter_type_str = active_info
        .map(|info| {
            if is_software_adapter(info) {
                "Software / CPU rasterizer"
            } else {
                "Hardware Accelerated GPU"
            }
        })
        .unwrap_or("Unavailable");

    let rendering_mode = match render_mode {
        RenderMode::Gpu => "GPU Accelerated (wgpu)",
        RenderMode::Software => "Software (egui)",
        RenderMode::EguiOnly => "Software (egui Safe Mode)",
    };

    let three_d_mode = match render_mode {
        RenderMode::Gpu => "Available (GPU Instanced)",
        RenderMode::Software | RenderMode::EguiOnly => "Unavailable (Requires Hardware GPU)",
    };

    eprintln!("============================================================");
    eprintln!("ECOS Chip Viewer Graphics Diagnostic");
    eprintln!("------------------------------------------------------------");
    eprintln!("Platform:         {}", platform);
    if env.is_wsl {
        eprintln!(
            "WSL /dev/dxg:     {}",
            if env.has_dxg {
                "Available"
            } else {
                "Not found"
            }
        );
        eprintln!(
            "Mesa D3D12:       {}",
            if env.has_d3d12_mesa {
                "Available"
            } else {
                "Not found"
            }
        );
        eprintln!(
            "Vulkan Dozen:     {}",
            if env.has_dzn {
                "Available"
            } else {
                "Not detected"
            }
        );
    }
    eprintln!("Hardware GPU:     {}", hw_gpu_str);
    eprintln!("Fallback Adapter: {}", fallback_str);
    eprintln!("Driver:           {}", driver_str);
    eprintln!("Driver Type:      {}", adapter_type_str);
    eprintln!("------------------------------------------------------------");
    eprintln!("Rendering Mode:   {}", rendering_mode);
    eprintln!("3D Canvas:        {}", three_d_mode);
    eprintln!("============================================================");
}

pub fn select_adapter_from_candidates(
    adapters: &[wgpu::Adapter],
    surface: Option<&wgpu::Surface<'_>>,
) -> Result<wgpu::Adapter, String> {
    for adapter in adapters {
        let info = adapter.get_info();
        let surface_ok = surface.map_or(true, |s| adapter.is_surface_supported(s));
        if surface_ok && is_hardware_adapter(&info) {
            eprintln!(
                "ECOS eframe: selected hardware GPU '{}' ({:?})",
                info.name, info.backend
            );
            return Ok(adapter.clone());
        }
    }

    for adapter in adapters {
        let info = adapter.get_info();
        let surface_ok = surface.map_or(true, |s| adapter.is_surface_supported(s));
        if surface_ok {
            eprintln!(
                "ECOS eframe: fallback to surface-compatible adapter '{}' ({:?})",
                info.name, info.backend
            );
            return Ok(adapter.clone());
        }
    }

    Err("No surface-compatible graphics adapter found".to_string())
}

pub fn create_native_options(
    render_mode: RenderMode,
    wgpu_backends: wgpu::Backends,
) -> eframe::NativeOptions {
    let perf_fullscreen = env_flag_requested(std::env::var("ECOS_PERF_FULLSCREEN").ok().as_deref());
    match render_mode {
        RenderMode::Gpu => {
            let adapter_selector: egui_wgpu::NativeAdapterSelectorMethod = std::sync::Arc::new(
                move |adapters: &[wgpu::Adapter], surface: Option<&wgpu::Surface<'_>>| {
                    select_adapter_from_candidates(adapters, surface)
                },
            );

            eframe::NativeOptions {
                renderer: eframe::Renderer::Wgpu,
                viewport: eframe::egui::ViewportBuilder::default()
                    .with_inner_size([1280.0, 860.0])
                    .with_min_inner_size([960.0, 640.0])
                    .with_fullscreen(perf_fullscreen)
                    .with_active(true),
                centered: true,
                wgpu_options: egui_wgpu::WgpuConfiguration {
                    wgpu_setup: egui_wgpu::WgpuSetup::CreateNew(egui_wgpu::WgpuSetupCreateNew {
                        instance_descriptor: wgpu::InstanceDescriptor {
                            backends: wgpu_backends,
                            ..Default::default()
                        },
                        power_preference: wgpu::PowerPreference::HighPerformance,
                        native_adapter_selector: Some(adapter_selector),
                        device_descriptor: std::sync::Arc::new(|adapter| {
                            let adapter_limits = adapter.limits();
                            let base_limits = if adapter.get_info().backend == wgpu::Backend::Gl {
                                wgpu::Limits::downlevel_webgl2_defaults()
                                    .using_resolution(adapter_limits)
                            } else {
                                wgpu::Limits::downlevel_defaults().using_resolution(adapter_limits)
                            };
                            wgpu::DeviceDescriptor {
                                label: Some("egui wgpu device"),
                                required_features: wgpu::Features::empty(),
                                required_limits: base_limits,
                                memory_hints: wgpu::MemoryHints::default(),
                            }
                        }),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                ..Default::default()
            }
        }
        RenderMode::Software | RenderMode::EguiOnly => eframe::NativeOptions {
            renderer: eframe::Renderer::Glow,
            viewport: eframe::egui::ViewportBuilder::default()
                .with_inner_size(eframe::egui::vec2(1280.0, 860.0))
                .with_min_inner_size(eframe::egui::vec2(1000.0, 680.0))
                .with_fullscreen(perf_fullscreen)
                .with_resizable(true),
            ..Default::default()
        },
    }
}

fn env_flag_requested(value: Option<&str>) -> bool {
    matches!(
        value.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

fn take_ipc_token(cli_token: Option<String>) -> Option<String> {
    let env_token = std::env::var(IPC_TOKEN_ENV).ok();
    std::env::remove_var(IPC_TOKEN_ENV);
    cli_token.or_else(|| env_token.filter(|token| !token.is_empty()))
}

fn main() -> Result<()> {
    let mut args = Args::parse();
    // Remove the token while startup is still single-threaded and before any child can inherit it.
    let ipc_token = take_ipc_token(args.ipc_token.take());

    if let Some(output) = &args.write_thumbnail {
        let path = args.eccdb.as_ref().expect("clap requires --eccdb");
        let session =
            chip_view_backend::BackendSession::open_replay_snapshot(&path.to_string_lossy())?;
        session.write_thumbnail(&output.to_string_lossy())?;
        return Ok(());
    }

    if let Some(paths) = &args.native_backend_probe {
        let started = Instant::now();
        let session = chip_view_backend::BackendSession::open_binary(
            &paths[0].to_string_lossy(),
            &paths[1].to_string_lossy(),
            &paths[2].to_string_lossy(),
        )?;
        print_native_backend_report(session, started.elapsed());
        return Ok(());
    }

    if let Some(paths) = &args.native_backend_lefdef_probe {
        let started = Instant::now();
        let lefs = paths[1..]
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        let session =
            chip_view_backend::BackendSession::open_lef_def(&lefs, &paths[0].to_string_lossy())?;
        print_native_backend_report(session, started.elapsed());
        return Ok(());
    }

    if let Some(paths) = &args.native_backend_view {
        let viewer = native_backend_view::NativeBackendView::open(&paths[0], &paths[1], &paths[2])?;
        eframe::run_native(
            "Chip Viewer · Native ECCDB Backend",
            eframe::NativeOptions::default(),
            Box::new(move |_context| Ok(Box::new(viewer))),
        )
        .map_err(|error| anyhow::anyhow!(error.to_string()))?;
        return Ok(());
    }

    if let Some(paths) = &args.native_backend_lefdef_view {
        let viewer = native_backend_view::NativeBackendView::open_lef_def(&paths[0], &paths[1..])?;
        eframe::run_native(
            "Chip Viewer · Native ECCDB LEF/DEF Backend",
            eframe::NativeOptions::default(),
            Box::new(move |_context| Ok(Box::new(viewer))),
        )
        .map_err(|error| anyhow::anyhow!(error.to_string()))?;
        return Ok(());
    }

    let env = GraphicsEnvironment::detect();
    configure_linux_window_backend(&args, &env)?;

    let force_cpu_env = std::env::var("ECOS_FORCE_CPU")
        .ok()
        .map(|v| canvas_gpu::env_flag_requested(Some(&v)))
        .unwrap_or(false);
    let allow_software_gpu = env_flag_requested(
        std::env::var("ECOS_PERF_ALLOW_SOFTWARE_GPU")
            .ok()
            .as_deref(),
    );

    let env_mode = std::env::var("ECOS_RENDER_MODE").ok().and_then(|v| {
        match v.to_ascii_lowercase().as_str() {
            "gpu" => Some(RenderMode::Gpu),
            "software" | "glow" => Some(RenderMode::Software),
            "egui-only" | "egui" | "safe" | "cpu" => Some(RenderMode::EguiOnly),
            _ => None,
        }
    });

    let forced_egui_only = args.egui_only
        || args.force_cpu
        || force_cpu_env
        || args.render_mode == Some(RenderMode::EguiOnly)
        || env_mode == Some(RenderMode::EguiOnly);

    let wgpu_backends = wgpu::Backends::from_env().unwrap_or(wgpu::Backends::all());

    let (render_mode, hardware_adapter, fallback_adapter) = if forced_egui_only {
        (RenderMode::EguiOnly, None, None)
    } else if args.render_mode == Some(RenderMode::Software)
        || env_mode == Some(RenderMode::Software)
    {
        let (hw, fb) = probe_hardware_adapter(wgpu_backends);
        (RenderMode::Software, hw, fb)
    } else if args.render_mode == Some(RenderMode::Gpu) || env_mode == Some(RenderMode::Gpu) {
        let (hw, fb) = probe_hardware_adapter(wgpu_backends);
        (RenderMode::Gpu, hw, fb)
    } else {
        let (hw, fb) = probe_hardware_adapter(wgpu_backends);
        if hw.is_some() {
            (RenderMode::Gpu, hw, fb)
        } else {
            (RenderMode::EguiOnly, hw, fb)
        }
    };

    print_startup_diagnostics(
        &env,
        hardware_adapter.as_ref(),
        fallback_adapter.as_ref(),
        render_mode,
    );
    eprintln!("ECOS eframe: selected mode = {:?}", render_mode);

    let mut native_options = create_native_options(render_mode, wgpu_backends);

    if args.replay.is_some() || args.mode == "replay" {
        native_options.viewport = native_options.viewport.with_maximized(true);
        native_options.centered = false;
        native_options.persist_window = false;
        let catalog = args
            .replay
            .as_deref()
            .or(args.manifest.as_deref())
            .context("Replay requires a catalog")?;
        let mut replay = replay::ReplayApp::open(catalog)?;
        if let Some(path) = &args.replay_progress_file {
            replay.prepare_for_launch(path)?;
        }
        let result = eframe::run_native(
            "Chip Viewer · Replay",
            native_options,
            Box::new(move |cc| {
                app::install_cjk_fonts(&cc.egui_ctx);
                replay.configure_theme(&cc.egui_ctx, args.theme);
                replay.configure_renderer(cc);
                Ok(Box::new(replay))
            }),
        );
        return finish_native(result, render_mode, None);
    }

    let mode = args.mode.clone();
    let edit_command_dir = args.edit_command_dir.clone();
    let edit_result_dir = args.edit_result_dir.clone();
    let edit_dirty = args.edit_dirty;
    let native_save_snapshot = args.native_save_snapshot;
    let geometry_companion = args.geometry_companion;
    let macro_staging_file = args.macro_staging_file.clone();
    let drc_data = args.drc_data.clone();
    let drc_statis = args.drc_statis.clone();
    let antenna_data = args.antenna_data.clone();
    let antenna_statis = args.antenna_statis.clone();
    let lvs_data = args.lvs_data.clone();
    let map_root = args.map_root.clone();
    let sta_feature_dir = args.sta_feature_dir.clone();
    use crate::app::native_canvas::NativeCanvasSource;
    let manifest_bus_metadata = args.native_bus_metadata.clone();
    let explicit_eccdb = args.eccdb.is_some();
    let native_canvas_source = if let Some(files) = args.native_canvas_binary {
        Some(NativeCanvasSource::Binary {
            files: files.try_into().expect("validated native domain paths"),
            buses: args.native_bus_metadata,
        })
    } else if let Some(def) = args.native_canvas_def {
        Some(NativeCanvasSource::LefDef {
            def,
            lefs: args.native_canvas_lefs,
        })
    } else {
        None
    };
    let manifest = native_canvas_source
        .as_ref()
        .map(|source| source.primary_path().clone())
        .or(args.eccdb)
        .or(args.manifest)
        .context("Chip Viewer requires a design source")?;

    let run_result = eframe::run_native(
        "Chip Viewer",
        native_options,
        Box::new(move |_cc| {
            let painter = if _cc.wgpu_render_state.is_some() {
                "wgpu"
            } else if _cc.gl.is_some() {
                "glow"
            } else {
                "unavailable"
            };
            eprintln!("ECOS eframe: initialized renderer = {painter}");
            let actual_render_mode = match render_mode {
                RenderMode::Gpu => {
                    let has_wgpu = _cc.wgpu_render_state.as_ref().is_some_and(|rs| {
                        let limits = rs.device.limits();
                        let info = rs.adapter.get_info();
                        limits.max_storage_buffers_per_shader_stage >= 1
                            && (is_hardware_adapter(&info) || allow_software_gpu)
                    });
                    if has_wgpu {
                        RenderMode::Gpu
                    } else {
                        RenderMode::EguiOnly
                    }
                }
                RenderMode::Software => RenderMode::Software,
                RenderMode::EguiOnly => RenderMode::EguiOnly,
            };

            Ok(Box::new(ChipViewerApp::open(
                manifest,
                explicit_eccdb,
                mode,
                edit_command_dir,
                edit_result_dir,
                edit_dirty,
                macro_staging_file,
                drc_data,
                drc_statis,
                antenna_data,
                antenna_statis,
                lvs_data,
                map_root,
                sta_feature_dir,
                _cc.wgpu_render_state
                    .as_ref()
                    .map(|s| s.target_format)
                    .unwrap_or(wgpu::TextureFormat::Bgra8UnormSrgb),
                actual_render_mode,
                native_canvas_source,
                native_save_snapshot,
                manifest_bus_metadata,
                geometry_companion,
            )))
        }),
    );

    finish_native(run_result, render_mode, ipc_token_for_fallback.as_deref())
}

fn print_native_backend_report(
    session: chip_view_backend::BackendSession,
    open_time: std::time::Duration,
) {
    let summary = session.summary();
    let rect = chip_view_backend::QueryRect {
        ll_x: summary.ll_x,
        ll_y: summary.ll_y,
        ur_x: summary.ur_x,
        ur_y: summary.ur_y,
    };
    let query_started = Instant::now();
    let batch = session.query_refs(&rect, &[]);
    let render = session.query_render(&rect, &[]);
    let query_time = query_started.elapsed();
    println!(
        "{{\"has_bounds\":{},\"bounds\":[{},{},{},{}],\"geometry_epoch\":{},\"shape_refs\":{},\"render_primitives\":{},\"render_vertices\":{},\"open_ms\":{:.3},\"query_ms\":{:.3}}}",
        summary.has_bounds,
        summary.ll_x,
        summary.ll_y,
        summary.ur_x,
        summary.ur_y,
        batch.geometry_epoch,
        batch.records.len(),
        render.primitives.len(),
        render.vertices.len(),
        open_time.as_secs_f64() * 1000.0,
        query_time.as_secs_f64() * 1000.0,
    );
}

fn finish_native(run_result: eframe::Result<()>, render_mode: RenderMode) -> anyhow::Result<()> {
    match run_result {
        Ok(()) => Ok(()),
        Err(err) => {
            eprintln!("Chip Viewer windowing failure: {err}");

            let is_gpu_mode = render_mode == RenderMode::Gpu;
            let already_retried_safe_mode =
                std::env::var_os("ECOS_RESTARTED_WITH_SAFE_MODE").is_some();

            if is_gpu_mode && !already_retried_safe_mode {
                eprintln!(
                    "ECOS: GPU mode initialization failed ({err}). Restarting process in EguiOnly safe mode (Glow)..."
                );
                let current_exe = std::env::current_exe()?;
                let mut cmd = build_safe_mode_restart_command(
                    &current_exe,
                    std::env::args_os().skip(1),
                    ipc_token,
                );
                let status = cmd.status()?;
                std::process::exit(status.code().unwrap_or(1));
            }

            let is_wayland_active = std::env::var_os("WAYLAND_DISPLAY").is_some();
            let has_x11_display = std::env::var_os("DISPLAY").is_some();
            let already_retried = std::env::var_os("ECOS_RESTARTED_WITH_X11").is_some();

            if cfg!(target_os = "linux") && is_wayland_active && has_x11_display && !already_retried
            {
                if !check_libxkbcommon_x11() {
                    eprintln!("ECOS: X11 window backend cannot be used because 'libxkbcommon-x11.so.0' is missing.");
                    eprintln!("Please install it with: sudo apt update && sudo apt install -y libxkbcommon-x11-0");
                    eprintln!(
                        "Or run ECOS Studio inside cage: cage -- ./ECOS-Studio... --no-sandbox"
                    );
                    std::process::exit(1);
                }

                eprintln!(
                    "ECOS: Wayland windowing failed ({err}). Restarting process with X11 window backend..."
                );
                let current_exe = std::env::current_exe()?;
                let mut cmd =
                    build_x11_restart_command(&current_exe, std::env::args_os().skip(1), ipc_token);
                let status = cmd.status()?;
                std::process::exit(status.code().unwrap_or(1));
            }

            eprintln!("Check that your display server (Wayland or X11) is running and accessible.");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_flag_accepts_values_and_defaults_to_dark() {
        let args = ["chip-viewer-native", "--manifest", "geometry.manifest"];
        assert_eq!(
            Args::try_parse_from(args).unwrap().theme,
            app::UiTheme::Dark
        );
        assert_eq!(
            Args::try_parse_from(args.into_iter().chain(["--theme", "light"]))
                .unwrap()
                .theme,
            app::UiTheme::Light
        );
        assert!(Args::try_parse_from(args.into_iter().chain(["--theme", "blue"])).is_err());
    }

    #[test]
    fn studio_flags_are_optional() {
        let standalone = ["chip-viewer-native", "--manifest", "geometry.manifest"];
        let args = Args::try_parse_from(standalone).unwrap();
        assert_eq!((args.ipc_port, args.ipc_token), (None, None));
        let args = Args::try_parse_from(standalone.into_iter().chain([
            "--ipc-port",
            "45000",
            "--ipc-token",
            "session",
        ]))
        .unwrap();
        assert_eq!(
            (args.ipc_port, args.ipc_token.as_deref()),
            (Some(45000), Some("session"))
        );
        assert!(
            Args::try_parse_from(standalone.into_iter().chain(["--ipc-port", "65536"])).is_err()
        );
    }

    #[test]
    fn ipc_token_prefers_cli_and_clears_environment() {
        const TEST_CASE: &str = "ECOS_TEST_IPC_TOKEN_CASE";
        // Exercise environment removal in subprocesses isolated from other tests.
        if let Ok(case) = std::env::var(TEST_CASE) {
            let (cli_token, expected) = match case.as_str() {
                "cli" => (Some("cli-token".into()), Some("cli-token")),
                "env" => (None, Some("env-token")),
                "empty" => (None, None),
                _ => panic!("unknown IPC token test case: {case}"),
            };
            assert_eq!(take_ipc_token(cli_token).as_deref(), expected);
            assert!(std::env::var_os(IPC_TOKEN_ENV).is_none());
            return;
        }

        for (case, env_token) in [("cli", "env-token"), ("env", "env-token"), ("empty", "")] {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "tests::ipc_token_prefers_cli_and_clears_environment",
                    "--test-threads=1",
                ])
                .env(TEST_CASE, case)
                .env(IPC_TOKEN_ENV, env_token)
                .output()
                .unwrap();
            let stdout = String::from_utf8_lossy(&output.stdout);
            assert!(
                output.status.success() && stdout.contains("1 passed"),
                "{stdout}"
            );
        }
    }

    #[test]
    fn fallback_restart_commands_strip_cli_ipc_token_and_forward_in_env_only() {
        let exe = Path::new("/tmp/chip-viewer-native");
        let separate = [
            "--manifest",
            "geometry.manifest",
            "--ipc-port",
            "45000",
            "--ipc-token",
            "secret-separate",
            "--theme",
            "light",
        ];
        let safe_cmd = build_safe_mode_restart_command(exe, separate, Some("secret-separate"));
        let safe_args: Vec<_> = safe_cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            safe_args,
            vec![
                "--manifest",
                "geometry.manifest",
                "--ipc-port",
                "45000",
                "--theme",
                "light",
                "--egui-only",
            ]
        );
        assert!(safe_cmd.get_envs().any(|(k, v)| {
            k == IPC_TOKEN_ENV && v == Some(std::ffi::OsStr::new("secret-separate"))
        }));

        let equals = [
            "--manifest",
            "geometry.manifest",
            "--ipc-token=secret-equals",
            "--ipc-port",
            "45000",
        ];
        let x11_cmd = build_x11_restart_command(exe, equals, Some("secret-equals"));
        let x11_args: Vec<_> = x11_cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            x11_args,
            vec![
                "--manifest",
                "geometry.manifest",
                "--ipc-port",
                "45000",
                "--x11",
            ]
        );
        assert!(x11_cmd.get_envs().any(|(k, v)| {
            k == IPC_TOKEN_ENV && v == Some(std::ffi::OsStr::new("secret-equals"))
        }));

        let no_token_cmd =
            build_safe_mode_restart_command(exe, ["--manifest", "geometry.manifest"], None);
        assert!(!no_token_cmd.get_envs().any(|(k, _)| k == IPC_TOKEN_ENV));
    }

    #[test]
    fn test_egui_only_explicitly_selects_glow_renderer() {
        let options = create_native_options(RenderMode::EguiOnly, wgpu::Backends::all());
        assert_eq!(options.renderer, eframe::Renderer::Glow);
    }

    #[test]
    fn test_software_explicitly_selects_glow_renderer() {
        let options = create_native_options(RenderMode::Software, wgpu::Backends::all());
        assert_eq!(options.renderer, eframe::Renderer::Glow);
    }

    #[test]
    fn test_gpu_mode_selects_wgpu_renderer() {
        let options = create_native_options(RenderMode::Gpu, wgpu::Backends::all());
        assert_eq!(options.renderer, eframe::Renderer::Wgpu);
    }

    #[test]
    fn test_select_adapter_from_candidates_empty_returns_err() {
        let result = select_adapter_from_candidates(&[], None);
        assert!(result.is_err());
        assert_eq!(
            result.unwrap_err(),
            "No surface-compatible graphics adapter found"
        );
    }
}
