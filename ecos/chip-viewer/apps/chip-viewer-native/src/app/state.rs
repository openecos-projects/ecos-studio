#[derive(Clone, Debug, Default, Serialize)]
pub struct CanvasRenderStats {
    pub frame_time_ms: f32,
    pub frame_interval_ms: f32,
    pub previous_native_cpu_ms: f32,
    pub previous_ui_update_ms: f32,
    pub query_time_ms: f32,
    pub filter_time_ms: f32,
    pub paint_time_ms: f32,
    pub label_paint_time_ms: f32,
    pub label_resolve_time_ms: f32,
    pub drawn_shapes: usize,
    pub estimated_primitives: usize,
    pub label_count: usize,
    pub selected_shape_id: Option<ShapeId>,
    pub use_view_tiles: bool,
    pub zoom: f32,
    pub lod: u8,
    pub visible_drc_count: usize,
    pub visible_antenna_count: usize,
    pub is_gpu: bool,
    pub cpu_scene_pending: bool,
    pub cpu_scene_visible: bool,
    pub cpu_stats_after_paint: bool,
    pub cpu_scene_preview: bool,
    pub cpu_scene_held: bool,
    pub cpu_scene_partial: bool,
    pub cpu_retained_valid_pixels: usize,
    pub cpu_retained_validation_ms: f32,
    pub cpu_history_bytes: usize,
    pub cpu_scene_cache_hit: bool,
    pub cpu_labels_pending: bool,
    pub cpu_scene_build_ms: f32,
    pub cpu_scene_pipeline_ms: f32,
    pub cpu_rasterizations: usize,
    pub scene_pending: bool,
    pub geometry_drawn_shapes: usize,
    pub cpu_scene_raster_ms: f32,
    pub cpu_label_resolve_ms: f32,
    pub previous_raster_present_ms: f32,
}

struct GpuCachedLabel {
    shape_id: ShapeId,
    key: ShapeLabelKey,
    text: String,
    kind: ShapeLabelKind,
}

// Retain only geometry and owner references until the label fits on screen.
struct GpuLabelRecord {
    shape_id: ShapeId,
    // V1: mapped owner index. V2: template pin offset, or u32::MAX for a physical label.
    label_index: u32,
    rect: Rect32,
    kind: ShapeLabelKind,
    category: u8,
    context_only: bool,
    layer_slot: u8,
}

struct GpuTileData {
    instances: std::sync::Arc<Vec<crate::canvas_gpu::GpuShapeInstance>>,
    labels: Vec<GpuLabelRecord>,
    visibility_counts: BTreeMap<(u8, u8, bool), usize>,
    byte_size: usize,
}

impl GpuTileData {
    fn estimated_bytes(&self) -> usize {
        self.byte_size
    }

    fn visible_count(&self, uniform: &crate::canvas_gpu::CanvasUniform) -> usize {
        self.visibility_counts
            .iter()
            .filter(|&(&(slot, category, context_only), _)| {
                uniform.shape_visible(slot, category, context_only)
            })
            .map(|(_, count)| count)
            .sum()
    }
}

pub struct ChipViewerApp {
    state: ViewerState,
    ipc: Option<Box<viewer::ipc_bridge::IpcBridge>>,
    theme_initialized: bool,
    ui_theme: UiTheme,
    panels: viewer::SidePanels,
    startup_focus_requested: bool,
    benchmark_started_at: Instant,
}

struct LoadingViewer {
    manifest: PathBuf,
    started_at: Instant,
    receiver: Receiver<Result<PreparedViewer, String>>,
    edit_domain: crate::EditDomain,
    launch: ViewerLaunch,
}

pub(super) struct ViewerLaunch {
    pub(super) visual_ipc: Option<crate::visual_ipc::VisualIpcPaths>,
    pub(super) readonly_while_running: bool,
    pub(super) initial_session_dirty: bool,
    pub(super) edit_command_dir: Option<PathBuf>,
    pub(super) edit_result_dir: Option<PathBuf>,
    pub(super) macro_staging_path: Option<PathBuf>,
    pub(super) drc_data_path: Option<PathBuf>,
    pub(super) drc_statis_path: Option<PathBuf>,
    pub(super) antenna_data_path: Option<PathBuf>,
    pub(super) antenna_statis_path: Option<PathBuf>,
    pub(super) lvs_data_path: Option<PathBuf>,
    pub(super) map_root_path: Option<PathBuf>,
    pub(super) sta_feature_dir: Option<PathBuf>,
    pub(super) target_format: wgpu::TextureFormat,
    pub(super) render_mode: crate::RenderMode,
}

pub(super) struct PreparedViewer {
    step_catalog: viewer::StepCatalog,
    special_paths: Arc<SpecialInstancePaths>,
    step_view: Option<step_view::StepView>,
    db: std::sync::Arc<ChipViewDb>,
    stats: SnapshotStats,
    grid_bounds: Option<Rect32>,
    snapshot_signature: SnapshotFileSignature,
    layer_catalog: Vec<LayerSummary>,
}

#[derive(Default)]
struct DrawingCounts {
    objects: BTreeMap<DrawingCategory, usize>,
    // Physical visibility applies only to layer-bound geometry. Object counts also include guides.
    shapes: BTreeMap<Option<LayerId>, BTreeMap<Option<DrawingCategory>, usize>>,
}
type DrawingCategoryCounts = Arc<OnceLock<DrawingCounts>>;
type UnroutedGuides = Arc<OnceLock<Vec<UnroutedNetGuide>>>;

fn start_drawing_category_data(
    db: Arc<ChipViewDb>,
    special_paths: Arc<SpecialInstancePaths>,
    counts: DrawingCategoryCounts,
    guides: UnroutedGuides,
) {
    thread::spawn(move || {
        let prepared_guides = guides.get_or_init(|| db.unrouted_net_guides().to_vec());
        let _ = counts.set(drawing_category_counts(&db, prepared_guides, special_paths));
    });
}

impl From<ChipViewDb> for PreparedViewer {
    fn from(db: ChipViewDb) -> Self {
        // Stats are cached; category counts and guides prepare off the UI thread.
        let stats = db.stats();
        let grid_bounds = stats.die_bbox.or(stats.bbox);
        let snapshot_signature = snapshot_signature_for_db(&db);
        let layer_catalog = db.layer_catalog();
        Self {
            step_catalog: viewer::StepCatalog::discover(&db.snapshot().manifest().path),
            special_paths: Arc::new(SpecialInstancePaths::from_db(&db)),
            db: std::sync::Arc::new(db),
            step_view: None,
            stats,
            grid_bounds,
            snapshot_signature,
            layer_catalog,
        }
    }
}

struct LoadedViewer {
    macro_browser: viewer::macro_browser::MacroBrowser,
    edit_transport: viewer::edit_transport::EditTransport,
    special_paths: Arc<SpecialInstancePaths>,
    clock_drivers: Arc<std::collections::HashSet<String>>,
    snapshot_epoch: u64,
    explicit_timing_feature: Option<(PathBuf, timing::TimingSource)>,
    visual_ipc: Option<visual_bridge::VisualIpcBridge>,
    color_theme: chip_display::ColorTheme,
    start_time: Instant,
    db: std::sync::Arc<ChipViewDb>,
    stats: SnapshotStats,
    grid_bounds: Option<Rect32>,
    drawing_category_counts: DrawingCategoryCounts,
    unrouted_net_guides: UnroutedGuides,
    layers: Vec<LayerUiState>,
    hide_empty_layers: bool,
    // Legacy macro placement controls use this capability.
    edit_enabled: bool,
    edit_domain: crate::EditDomain,
    readonly_while_running: bool,
    wires: crate::wires::WireEditState,
    wire_tools: viewer::WireTools,
    wire_diagnostics: Vec<serde_json::Value>,
    edit_command_dir: Option<PathBuf>,
    edit_result_dir: Option<PathBuf>,
    manifest_macro_mode: bool,
    launch_macro_staging: Option<(PathBuf, PathBuf)>,
    macro_staging: Option<MacroStagingState>,
    macro_history: crate::macro_history::MacroHistory,
    macro_review: viewer::macro_review::MacroReview,
    pending_macro_history: Option<viewer::macro_history::PendingMacroHistory>,
    macro_toolbox_preferences: crate::macro_toolbar::MacroToolboxPreferences,
    query_input_mode: QueryInputMode,
    focus_query_input: bool,
    search_text: String,
    search_mode: SearchMode,
    search_highlighted: BTreeSet<ShapeId>,
    search_worker: search_worker::SearchWorker,
    search_truncated: bool,
    focus_search_results: bool,
    shape_id_text: String,
    last_query_status: Option<String>,
    highlighted: BTreeSet<ShapeId>,
    clock_tree_overlay: clock_tree::ClockTreeOverlay,
    selected: Option<ShapeId>,
    selected_primitive: Option<PrimitiveRef>,
    pick_pixel: Option<[i32; 2]>,
    pending_focus: Option<PendingFocus>,
    macro_interaction: Option<MacroCanvasInteraction>,
    draft: Option<EditDraft>,
    pending_edit: Option<PendingEdit>,
    pending_session_action: Option<PendingSessionAction>,
    pending_reload: Option<PendingReload>,
    session_action_progress: Option<SessionActionProgress>,
    last_edit_result: Option<String>,
    session_dirty: bool,
    close_confirmation_visible: bool,
    close_after_session_action: bool,
    resume_flow_after_session_action: bool,
    pending_resume_flow: bool,
    close_after_resume_flow: bool,
    /// Set after the user explicitly chooses to close without Save/Discard.
    /// This bypasses the unsaved-edit interception on the following close
    /// event, so an unavailable host cannot trap the native window.
    close_without_session_action: bool,
    snapshot_signature: SnapshotFileSignature,
    next_snapshot_refresh_check: Instant,
    render_cache: RenderPlanCache,
    cpu_scene_cache: cpu_scene::CpuSceneCache,
    pattern_textures: OnceLock<Arc<cpu_scene::PatternTextureSet>>,
    glow_rendering: bool,
    glow_renderer: Option<String>,
    previous_native_cpu_ms: f32,
    previous_ui_update_ms: f32,
    view_tile_cache: ViewTilePlaneCache,
    view_tiles_latch: gpu_overview::ViewTileOverviewLatch,
    next_command_counter: u32,
    step_report: Option<step_report::StepReport>,
    map_grid: bool,
    map_filter: String,
    drc_overlay: Option<DrcOverlay>,
    selected_drc: Option<usize>,
    antenna_overlay: Option<AntennaOverlay>,
    selected_antenna: Option<usize>,
    lvs_analysis: Option<lvs::LvsAnalysis>,
    selected_lvs_group: Option<usize>,
    show_all_lvs: bool,
    timing: Option<timing::TimingPanelState>,
    timing_loading: Option<Receiver<timing::TimingPanelState>>,
    clock_tree: Option<crate::clock_tree::ClockTreePanel>,
    map_catalog: Option<MapCatalog>,
    map_catalog_error: Option<String>,
    analysis_tab: AnalysisTab,
    expanded_map_categories: BTreeSet<String>,
    selected_map_item: Option<crate::map_source::MapKey>,
    previous_map_item: Option<(crate::map_data::MapItem, Option<PathBuf>)>,
    active_heatmap: Option<ActiveHeatmap>,
    heatmap_composition: heatmap_composition::HeatmapComposition,
    map_item_error: Option<String>,
    analysis_loader: Option<analysis_loader::AnalysisLoader>,
    analysis_paths: analysis_loader::AnalysisPaths,
    map_loading: Option<Receiver<Result<ActiveHeatmap, String>>>,
    map_requests: Option<mpsc::Sender<display_data::MapRequest>>,
    analysis_load_error: Option<String>,
    analysis_tab_user_selected: bool,
    selected_map_bbox: Option<Rect32>,
    focus_animation: Option<FocusAnimation>,
    zoom: f32,
    pan: egui::Vec2,
    pan_drag: PanDragState,
    wheel_camera: wheel_camera::WheelCamera,
    ruler_tool: viewer::RulerTool,
    navigation: viewer::Navigation,
    minimap: viewer::Minimap,
    screenshot: viewer::Screenshot,
    step_catalog: viewer::StepCatalog,
    keep_camera_on_step_switch: bool,
    switching_analysis: bool,
    object_solo: Option<viewer::ObjectSolo>,
    layer_panel: viewer::LayerPanel,
    match_browser: viewer::MatchBrowser,
    violations: viewer::ViolationBrowsers,
    net_selection: viewer::NetSelection,
    object_visibility: ObjectVisibility,
    visibility_2d: Option<Visibility2d>,
    coordinate_unit: CoordinateUnit,
    show_debug_hud: bool,
    view_mode: ViewMode,
    camera_ctrl_3d: crate::nav3d::CameraController3d,
    show_3d_grid: bool,
    shading_style_3d: crate::canvas_gpu3d::ShadingStyle,
    lighting_preset_3d: chip_display::LightingPreset,
    slice_3d: crate::slice3d::Slice3d,
    layer_stack: LayerStack,
    view3d_fitted: bool,
    view3d_bootstrapped: bool,
    left_dock_tab: Option<LeftDockTab>,
    reveal_left_dock: bool,
    requested_dock_width: Option<f32>,
    open_diagnostics: bool,
    layers_collapsed: bool,
    objects_collapsed: bool,
    cursor_readout: String,
    wire_scene_revision: u64,
    geometry_epoch: u64,
    visibility_rules_cache: VisibilityRulesCache,
    pub gpu_canvas: Option<crate::canvas_gpu::GpuCanvasState>,
    gpu_frame_counter: u64,
    gpu_tile_instances:
        std::collections::HashMap<crate::canvas_gpu::GpuBufferKey, std::sync::Arc<GpuTileData>>,
    gpu_tile_worker: GpuTileWorker,
    gpu_3d_worker: gpu3d_worker::Gpu3dWorker,
    perf_3d: Perf3dState,
    label_collector: ShapeLabelCollector,
    gpu_labels: Option<GpuLabelResult>,
    status_line_buffer: String,
    shortcuts_overlay_visible: bool,
}

struct Visibility2d {
    object_solo: Option<viewer::ObjectSolo>,
    solo: Option<viewer::Solo>,
    layers: BTreeMap<LayerId, bool>,
    objects: ObjectVisibility,
}

#[derive(Clone, Copy, Debug, Default)]
struct Perf3dState {
    last_camera: Option<crate::camera3d::OrbitCamera>,
}

impl LoadedViewer {
    #[inline]
    pub fn is_gpu_active(&self) -> bool {
        self.gpu_canvas
            .as_ref()
            .is_some_and(|g| g.enabled && !g.failed)
    }
}

#[derive(Clone, Copy, PartialEq)]
struct GpuLabelKey {
    epoch: u64,
    world: Rect32,
    viewport: Rect32,
    canvas: egui::Rect,
    zoom: f32,
    pan: egui::Vec2,
    dpi: f32,
    layers: u64,
    visibility: ObjectVisibility,
    selected: Option<ShapeId>,
    selected_primitive: Option<PrimitiveRef>,
}

struct GpuLabelResult {
    key: GpuLabelKey,
    generation: u64,
    labels: Arc<ResolvedLabels>,
}

impl GpuLabelResult {
    fn lookup(&self, key: GpuLabelKey, generation: u64) -> Option<Arc<ResolvedLabels>> {
        (self.key == key && self.generation == generation).then(|| self.labels.clone())
    }
}

#[derive(Clone)]
struct LayerUiState {
    layer_id: LayerId,
    shape_count: usize,
    order: u32,
    name: String,
    layer_type: String,
    display_role: String,
    direction: String,
    width: i32,
    pitch_x: i32,
    pitch_y: i32,
    min_spacing: i32,
    min_area: i32,
    min_step: i32,
    cut_spacing: i32,
    enclosure_below: String,
    enclosure_above: String,
    lef58_rule_count: u32,
    visible: bool,
    style: LayerStyle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AnalysisTab {
    Antenna,
    ClockTree,
    Drc,
    Lvs,
    Map,
    Timing,
    Report,
}

struct ActiveHeatmap {
    title: String,
    data: HeatmapData,
    selected_cell: Option<(usize, usize)>,
    colormap_mode: ColormapMode,
    threshold: f32,
    invert_threshold: bool,
    opacity: f32,
    popup: render_support::PopupHeatmap,
    world: world_heatmap::WorldHeatmap,
    colors_revision: Arc<()>,
    instances: std::cell::OnceCell<std::sync::Arc<Vec<crate::canvas_gpu::GpuShapeInstance>>>,
}

fn heatmap_core_cell(rect: Rect32, pitch: Option<(i64, i64)>) -> bool {
    let Some((px, py)) = pitch else { return true };
    // The irregular boundary ring extends beyond the core. Allow the grid
    // writer's rounding of interior cells within the existing 5% tolerance.
    let within_pitch = |lo: i32, hi: i32, step: i64| {
        let width = (i64::from(hi) - i64::from(lo)).abs();
        (width - step).abs() * 20 <= step
    };
    within_pitch(rect.lx, rect.hx, px) && within_pitch(rect.ly, rect.hy, py)
}

fn build_heatmap_instances(
    data: &HeatmapData,
    mode: ColormapMode,
    threshold: f32,
    invert: bool,
) -> std::sync::Arc<Vec<crate::canvas_gpu::GpuShapeInstance>> {
    let pitch = data.core_pitch();
    let mut instances = Vec::new();
    for ((row, col), rect) in data.cells() {
        if !heatmap_core_cell(rect, pitch) {
            continue;
        }
        let Some(color) = data.cell_color(row, col, mode, threshold, invert) else {
            continue;
        };
        instances.push(crate::canvas_gpu::GpuShapeInstance {
            rect_dbu: [rect.lx, rect.ly, rect.hx, rect.hy],
            fill_rgba: crate::canvas_gpu::pack_rgba_u32(color.to_array()),
            frame_rgba: 0, // no outline
            pattern_bits: 1
                | (u32::from(crate::canvas_gpu::UNMASKED_LAYER_SLOT) << 24)
                | (u32::from(crate::canvas_gpu::UNCATEGORIZED_DRAWING_CATEGORY) << 18),
            width: 0.0,
        });
    }
    std::sync::Arc::new(instances)
}

impl ActiveHeatmap {
    fn invalidate_colors(&mut self) {
        self.colors_revision = Arc::new(());
        self.instances.take();
        self.popup.invalidate_colors();
        self.world.invalidate_colors();
    }

    fn instances(&self) -> &std::sync::Arc<Vec<crate::canvas_gpu::GpuShapeInstance>> {
        self.instances.get_or_init(|| {
            build_heatmap_instances(
                &self.data,
                self.colormap_mode,
                self.threshold,
                self.invert_threshold,
            )
        })
    }

    fn new(title: String, data: HeatmapData) -> Self {
        let colormap_mode = data.default_colormap();
        let threshold = 0.0;
        let invert_threshold = false;
        Self {
            title,
            data,
            selected_cell: None,
            colormap_mode,
            threshold,
            invert_threshold,
            opacity: 0.65,
            world: Default::default(),
            colors_revision: Arc::new(()),
            popup: Default::default(),
            instances: Default::default(),
        }
    }

    fn set_colormap_mode(&mut self, mode: ColormapMode) {
        if self.colormap_mode != mode {
            self.colormap_mode = mode;
            self.invalidate_colors();
        }
    }

    fn set_threshold(&mut self, threshold: f32) {
        let clamped = threshold.clamp(0.0, 1.0);
        if (self.threshold - clamped).abs() > 0.001 {
            self.threshold = clamped;
            self.invalidate_colors();
        }
    }

    fn set_invert_threshold(&mut self, invert: bool) {
        if self.invert_threshold != invert {
            self.invert_threshold = invert;
            self.invalidate_colors();
        }
    }
}

struct EditDraft {
    command_id: u64,
    shape_id: ShapeId,
    expected_version: u32,
    instance_name: Option<String>,
    original_bbox: Rect32,
    requested_bbox: Rect32,
    /// Explicit R-notation orientation for macro placements; `None` keeps
    /// the preserve-orientation behavior of plain instance moves.
    orient: Option<MacroOrientation>,
    /// Explicit placement status for macro placements (e.g. "fixed").
    placement_status: Option<String>,
}

struct PendingEdit {
    result_path: Option<PathBuf>,
    /// Set for a manual drag from the unplaced macro staging row. These
    /// instances have no snapshot shape (shape_id 0), so the accepted result
    /// must update the local staging rectangle explicitly.
    staged_macro: Option<StagedMacroCommit>,
}

#[derive(Clone)]
struct StagedMacroCommit {
    name: String,
    orient: MacroOrientation,
    placement_status: Option<String>,
}

#[derive(Serialize)]
struct ViewerEditCommand<'a> {
    #[serde(flatten)]
    command: &'a GeometryEditCommand,
    #[serde(skip_serializing_if = "Option::is_none")]
    instance_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    orient: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    placement_status: Option<&'a str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum SessionActionKind {
    Save,
    Verify,
    Discard,
}

impl SessionActionKind {
    fn label(self) -> &'static str {
        match self {
            SessionActionKind::Save => "save",
            SessionActionKind::Verify => "verify",
            SessionActionKind::Discard => "discard",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
enum SessionCommandId {
    Macro(u64),
    Wire(String),
}

impl std::fmt::Display for SessionCommandId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Macro(id) => id.fmt(formatter),
            Self::Wire(id) => formatter.write_str(id),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct SessionActionCommand {
    command_id: SessionCommandId,
    action: SessionActionKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    edit_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    patch: Option<serde_json::Value>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
struct SessionActionResult {
    command_id: SessionCommandId,
    action: SessionActionKind,
    accepted: bool,
    #[serde(default)]
    diagnostics: Vec<serde_json::Value>,
    summary: Option<serde_json::Value>,
    workspace_revision: Option<u64>,
    #[serde(default)]
    geometry_manifest_path: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum SessionActionProgressPhase {
    Queued,
    Saving,
    Discarding,
    VerifyingArtifacts,
    RecordingMacroPlacements,
    RefreshingLayoutImage,
    Published,
    ReloadingGeometry,
    Completed,
    Failed,
}

impl SessionActionProgressPhase {
    fn label(self) -> &'static str {
        match self {
            SessionActionProgressPhase::Queued => "Queued",
            SessionActionProgressPhase::Saving => "Saving in ECC",
            SessionActionProgressPhase::Discarding => "Discarding edits",
            SessionActionProgressPhase::VerifyingArtifacts => "Verifying artifacts",
            SessionActionProgressPhase::RecordingMacroPlacements => "Recording macro placements",
            SessionActionProgressPhase::RefreshingLayoutImage => "Refreshing layout image",
            SessionActionProgressPhase::Published => "Published",
            SessionActionProgressPhase::ReloadingGeometry => "Reloading geometry",
            SessionActionProgressPhase::Completed => "Completed",
            SessionActionProgressPhase::Failed => "Failed",
        }
    }

    fn is_terminal(self) -> bool {
        matches!(
            self,
            SessionActionProgressPhase::Completed | SessionActionProgressPhase::Failed
        )
    }
}

#[derive(Clone, Debug, Deserialize)]
struct SessionActionProgress {
    command_id: SessionCommandId,
    action: SessionActionKind,
    phase: SessionActionProgressPhase,
    percent: u8,
    message: String,
}

impl SessionActionProgress {
    fn new(
        action: SessionActionKind,
        command_id: SessionCommandId,
        phase: SessionActionProgressPhase,
        percent: u8,
        message: impl Into<String>,
    ) -> Self {
        Self {
            command_id,
            action,
            phase,
            percent,
            message: message.into(),
        }
    }

    fn fraction(&self) -> f32 {
        f32::from(self.percent.min(100)) / 100.0
    }
}

struct PendingSessionAction {
    action: SessionActionKind,
    command_id: SessionCommandId,
    queued_at: Instant,
    progress_path: Option<PathBuf>,
    result_path: Option<PathBuf>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PendingFocus {
    bbox: Rect32,
    select_shape_id: Option<ShapeId>,
    transition: FocusTransition,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FocusTransition {
    Immediate,
    Animated,
    AnimatedWithHistory,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct FocusAnimation {
    started_at: f64,
    from_zoom: f32,
    from_pan: egui::Vec2,
    to_zoom: f32,
    to_pan: egui::Vec2,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct FocusAnimationFrame {
    zoom: f32,
    pan: egui::Vec2,
    complete: bool,
}

#[derive(Debug, PartialEq, Eq)]
struct ShapeIdLookupAction {
    pending_focus: Option<PendingFocus>,
    message: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SnapshotFileStamp {
    modified: Option<SystemTime>,
    len: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct SnapshotFileSignature {
    files: BTreeMap<PathBuf, Option<SnapshotFileStamp>>,
}

#[derive(Debug, PartialEq, Eq)]
struct EditResultAction {
    reload_snapshot: bool,
    selected_shape_id: Option<ShapeId>,
    message: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SearchMode {
    All,
    Net,
    Instance,
    Pin,
    Bus,
    Group,
}

#[cfg(test)]
fn search_pattern(query: &str) -> Result<Regex, regex::Error> {
    Regex::new(query)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum QueryInputMode {
    Search,
    ShapeId,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LeftDockTab {
    WireEdit,
    Macros,
    Timing,
    Clock,
    Analysis,
    Query,
    Inspect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum CoordinateUnit {
    Dbu,
    Micron,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
enum ViewMode {
    TwoD,
    ThreeD,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ObjectVisibility {
    instances: crate::instance_visibility::InstanceClassVisibility,
    net_signal: bool,
    net_clock: bool,
    net_other: bool,
    pdn_power: bool,
    pdn_ground: bool,
    vias: bool,
    io_pin: bool,
    placement: bool,
    tracks: bool,
    gcells: bool,
    obstructions: bool,
    boundaries: bool,
    fill: bool,
    regions: bool,
    halo: bool,
    explicitly_hidden_categories: u32,
}

impl Default for ObjectVisibility {
    fn default() -> Self {
        Self {
            instances: crate::instance_visibility::InstanceClassVisibility::default(),
            net_signal: true,
            net_clock: true,
            net_other: true,
            pdn_power: true,
            pdn_ground: true,
            vias: false,
            io_pin: false,
            placement: true,
            tracks: false,
            gcells: false,
            obstructions: false,
            boundaries: true,
            fill: true,
            regions: false,
            halo: true,
            explicitly_hidden_categories: 0,
        }
    }
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum DrawingCategory {
    InstanceMacro,
    InstanceIo,
    InstanceClock,
    InstanceBuffer,
    InstanceSequential,
    InstanceLogic,
    InstanceTapTie,
    InstanceDecap,
    InstanceFiller,
    Halo,
    NetSignal,
    NetClock,
    NetOther,
    Vias,
    IoPins,
    Placement,
    Tracks,
    GCells,
    Obstructions,
    Boundaries,
    Fill,
    Regions,
    PdnPower,
    PdnGround,
}

impl DrawingCategory {
    /// Categories rendered flat in the drawing-data sidebar. Instance
    /// classes, net kinds, and the PDN power/ground split are grouped under
    /// tri-state parent nodes instead.
    const SIDEBAR_FLAT: [Self; 9] = [
        Self::Vias,
        Self::IoPins,
        Self::Placement,
        Self::Tracks,
        Self::GCells,
        Self::Obstructions,
        Self::Boundaries,
        Self::Fill,
        Self::Regions,
    ];

    const ALL: [Self; 24] = [
        Self::InstanceMacro,
        Self::InstanceIo,
        Self::InstanceClock,
        Self::InstanceBuffer,
        Self::InstanceSequential,
        Self::InstanceLogic,
        Self::InstanceTapTie,
        Self::InstanceDecap,
        Self::InstanceFiller,
        Self::Halo,
        Self::NetSignal,
        Self::NetClock,
        Self::NetOther,
        Self::Vias,
        Self::IoPins,
        Self::Placement,
        Self::Tracks,
        Self::GCells,
        Self::Obstructions,
        Self::Boundaries,
        Self::Fill,
        Self::Regions,
        Self::PdnPower,
        Self::PdnGround,
    ];

    fn instance_class(self) -> Option<crate::instance_visibility::InstanceClass> {
        match self {
            Self::InstanceMacro => Some(crate::instance_visibility::InstanceClass::Macro),
            Self::InstanceIo => Some(crate::cell_style::CellKind::IoCell),
            Self::InstanceClock => Some(crate::cell_style::CellKind::Clock),
            Self::InstanceBuffer => Some(crate::cell_style::CellKind::Buffer),
            Self::InstanceSequential => Some(crate::cell_style::CellKind::Sequential),
            Self::InstanceLogic => Some(crate::cell_style::CellKind::Logic),
            Self::InstanceTapTie => Some(crate::cell_style::CellKind::TapTie),
            Self::InstanceDecap => Some(crate::cell_style::CellKind::Decap),
            Self::InstanceFiller => Some(crate::instance_visibility::InstanceClass::Filler),
            _ => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Halo => "Halo",
            Self::NetSignal => "Signal Nets",
            Self::NetClock => "Clock Nets",
            Self::NetOther => "Other Nets",
            Self::PdnPower => "Power",
            Self::PdnGround => "Ground",
            Self::Vias => "Vias",
            Self::IoPins => "IO Pins",
            Self::Placement => "Rows",
            Self::Tracks => "Tracks",
            Self::GCells => "GCells",
            Self::Obstructions => "Obstructions",
            Self::Boundaries => "Die / Core",
            Self::Fill => "Fill",
            Self::Regions => "Regions / Slots",
            category => category.instance_class().unwrap().label(),
        }
    }

    fn tooltip(self) -> &'static str {
        if let Some(kind) = self.instance_class() {
            return kind.tooltip();
        }
        match self {
            Self::Halo => "Instance halo keep-out rectangles.",
            Self::NetSignal => "Regular signal net wire segments.",
            Self::NetClock => "Clock net wire segments from DEF net connect type.",
            Self::NetOther => "Non-signal and non-clock regular net wire segments.",
            Self::PdnPower => "Power net special wire segments (e.g. VDD, VCC).",
            Self::PdnGround => "Ground net special wire segments (e.g. VSS, GND).",
            Self::Vias => "Via owners are drawn on their assigned physical layer.",
            Self::Placement => "Show standard-cell placement rows.",
            Self::Tracks | Self::GCells | Self::Obstructions => {
                "Context geometry is shown after zooming in to keep the fitted route view readable."
            }
            _ => "Toggle this geometry category in the layout canvas.",
        }
    }

    fn includes_owner_type(self, owner_type: OwnerType) -> bool {
        match self {
            Self::InstanceMacro
            | Self::InstanceIo
            | Self::InstanceClock
            | Self::InstanceBuffer
            | Self::InstanceSequential
            | Self::InstanceLogic
            | Self::InstanceTapTie
            | Self::InstanceDecap
            | Self::InstanceFiller => owner_type == OwnerType::InstanceBBox,
            Self::Halo => owner_type == OwnerType::InstanceHalo,
            Self::NetSignal | Self::NetClock | Self::NetOther => {
                owner_type == OwnerType::NetWireSegment
            }
            Self::PdnPower | Self::PdnGround => owner_type == OwnerType::SpecialWireSegment,
            Self::Vias => owner_type == OwnerType::Via,
            Self::IoPins => matches!(
                owner_type,
                OwnerType::PinPortShape
                    | OwnerType::InstancePinPortShape
                    | OwnerType::IoPinPortShape
            ),
            Self::Placement => owner_type == OwnerType::Row,
            Self::Tracks => owner_type == OwnerType::TrackGrid,
            Self::GCells => owner_type == OwnerType::GCellGrid,
            Self::Obstructions => matches!(owner_type, OwnerType::Blockage | OwnerType::Obs),
            Self::Boundaries => matches!(owner_type, OwnerType::Die | OwnerType::Core),
            Self::Fill => owner_type == OwnerType::Fill,
            Self::Regions => matches!(owner_type, OwnerType::Region | OwnerType::Slot),
        }
    }
}

impl ObjectVisibility {
    fn gpu_visibility_mask(&self) -> u32 {
        DrawingCategory::ALL.into_iter().fold(0, |mask, category| {
            mask | (u32::from(self.is_category_visible(category)) << (category as u8))
        })
    }

    fn includes_owner_type(self, owner_type: u8) -> bool {
        if OwnerType::from_raw(owner_type) == Some(OwnerType::NetWireSegment) {
            return self.net_signal || self.net_clock || self.net_other;
        }
        if OwnerType::from_raw(owner_type) == Some(OwnerType::InstanceBBox) {
            return self.instances.any_visible();
        }
        OwnerType::from_raw(owner_type)
            .and_then(|owner_type| {
                DrawingCategory::ALL
                    .into_iter()
                    .find(|category| category.includes_owner_type(owner_type))
            })
            .is_none_or(|category| self.is_category_visible(category))
    }

    fn is_all_visible(self) -> bool {
        DrawingCategory::ALL
            .into_iter()
            .all(|category| self.is_category_visible(category))
    }

    fn allows_view_tiles(self) -> bool {
        // Overview tiles aggregate categories per layer. Allow the coarse
        // overview with the default display policy, but honor explicit hides
        // and require the primary and default-on layout categories.
        let required = self.explicitly_hidden_categories | Self::default().gpu_visibility_mask();
        self.gpu_visibility_mask() & required == required
    }

    fn is_category_visible(self, category: DrawingCategory) -> bool {
        if let Some(class) = category.instance_class() {
            return self.instances.is_visible(class);
        }
        match category {
            DrawingCategory::NetSignal => self.net_signal,
            DrawingCategory::NetClock => self.net_clock,
            DrawingCategory::NetOther => self.net_other,
            DrawingCategory::PdnPower => self.pdn_power,
            DrawingCategory::PdnGround => self.pdn_ground,
            DrawingCategory::Vias => self.vias,
            DrawingCategory::IoPins => self.io_pin,
            DrawingCategory::Placement => self.placement,
            DrawingCategory::Tracks => self.tracks,
            DrawingCategory::GCells => self.gcells,
            DrawingCategory::Obstructions => self.obstructions,
            DrawingCategory::Boundaries => self.boundaries,
            DrawingCategory::Fill => self.fill,
            DrawingCategory::Regions => self.regions,
            DrawingCategory::Halo => self.halo,
            _ => unreachable!("instance categories handled above"),
        }
    }

    fn set_category_visible(&mut self, category: DrawingCategory, visible: bool) {
        let bit = 1 << category as u8;
        if visible {
            self.explicitly_hidden_categories &= !bit;
        } else {
            self.explicitly_hidden_categories |= bit;
        }
        if let Some(class) = category.instance_class() {
            self.instances.set_visible(class, visible);
            return;
        }
        match category {
            DrawingCategory::NetSignal => self.net_signal = visible,
            DrawingCategory::NetClock => self.net_clock = visible,
            DrawingCategory::NetOther => self.net_other = visible,
            DrawingCategory::PdnPower => self.pdn_power = visible,
            DrawingCategory::PdnGround => self.pdn_ground = visible,
            DrawingCategory::Vias => self.vias = visible,
            DrawingCategory::IoPins => self.io_pin = visible,
            DrawingCategory::Placement => self.placement = visible,
            DrawingCategory::Tracks => self.tracks = visible,
            DrawingCategory::GCells => self.gcells = visible,
            DrawingCategory::Obstructions => self.obstructions = visible,
            DrawingCategory::Boundaries => self.boundaries = visible,
            DrawingCategory::Fill => self.fill = visible,
            DrawingCategory::Regions => self.regions = visible,
            DrawingCategory::Halo => self.halo = visible,
            _ => unreachable!("instance categories handled above"),
        }
    }

    fn set_all_visible(&mut self, visible: bool) {
        for category in DrawingCategory::ALL {
            self.set_category_visible(category, visible);
        }
    }
}

fn drawing_shape_category_counts(
    db: &ChipViewDb,
    special_paths: Arc<SpecialInstancePaths>,
) -> DrawingCounts {
    let mut counts = DrawingCounts::default();
    let mut cache = OwnerCategoryCache::new(db_clock_drivers(db), special_paths);
    let mut count = |layer_id, owner: Option<&OwnerRef>| {
        let owner_type = owner.and_then(|o| OwnerType::from_raw(o.owner_type));
        let category = owner.and_then(|o| cache.get(0, db, o));
        let layer = (layer_id != LAYOUT_GEOMETRY_LAYER && owner_uses_layer_visibility(owner_type))
            .then_some(layer_id);
        *counts
            .shapes
            .entry(layer)
            .or_default()
            .entry(category)
            .or_default() += 1;
        if let Some(category) = category {
            if special_detail_pin(owner_type, Some(category)).is_none() {
                *counts.objects.entry(category).or_default() += 1;
            }
        }
    };
    for shape in db.snapshot().shapes() {
        if shape.state == ShapeState::Alive as u8 {
            let owner = db.snapshot().owners().get(shape.owner_index as usize);
            count(shape.layer_id, owner);
        }
    }
    for p in db.instanced_refs().filter_map(|r| db.resolve_primitive(r)) {
        count(p.layer_id, Some(&p.owner_ref));
    }
    counts
}

fn add_unrouted_net_guide_counts(
    counts: &mut BTreeMap<DrawingCategory, usize>,
    guides: &[UnroutedNetGuide],
) {
    for guide in guides {
        let category = net_kind_drawing_category(Some(&guide.net_kind));
        let self_line = guide.directed && guide.pin_centers.contains(&guide.hub);
        *counts.entry(category).or_insert(0) += guide.pin_centers.len() - usize::from(self_line);
    }
}

fn drawing_category_counts(
    db: &ChipViewDb,
    guides: &[UnroutedNetGuide],
    special_paths: Arc<SpecialInstancePaths>,
) -> DrawingCounts {
    let mut counts = drawing_shape_category_counts(db, special_paths);
    add_unrouted_net_guide_counts(&mut counts.objects, guides);
    counts
}

fn db_clock_drivers(db: &ChipViewDb) -> Arc<std::collections::HashSet<String>> {
    Arc::new(
        db.clock_tree()
            .ok()
            .flatten()
            .map(crate::cell_style::clock_tree_driver_instances)
            .unwrap_or_default(),
    )
}
fn drawing_category_for_owner_with_context(
    db: &ChipViewDb,
    owner: &OwnerRef,
    clock_drivers: Option<&std::collections::HashSet<String>>,
    special_paths: &SpecialInstancePaths,
) -> Option<DrawingCategory> {
    let owner_type = OwnerType::from_raw(owner.owner_type)?;
    Some(match owner_type {
        OwnerType::Obs | OwnerType::InstancePinPortShape => {
            match special_paths.get(owner.path0).map(|p| p.0) {
                Some(crate::cell_style::CellKind::Macro) => DrawingCategory::InstanceMacro,
                Some(crate::cell_style::CellKind::IoCell) => DrawingCategory::InstanceIo,
                _ if owner_type == OwnerType::Obs => DrawingCategory::Obstructions,
                _ => DrawingCategory::IoPins,
            }
        }
        OwnerType::InstanceHalo => DrawingCategory::Halo,
        OwnerType::InstanceBBox => match db
            .snapshot()
            .is_instanced()
            .then(|| special_paths.get(owner.path0))
            .flatten()
            .map(|(kind, _)| kind)
            .unwrap_or_else(|| {
                clock_drivers.map_or_else(
                    || crate::instance_visibility::classify_instance(db, owner),
                    |clocks| {
                        crate::instance_visibility::classify_instance_with_clocks(
                            db,
                            owner,
                            Some(clocks),
                        )
                    },
                )
            }) {
            crate::instance_visibility::InstanceClass::Macro => DrawingCategory::InstanceMacro,
            crate::instance_visibility::InstanceClass::IoCell => DrawingCategory::InstanceIo,
            crate::instance_visibility::InstanceClass::Clock => DrawingCategory::InstanceClock,
            crate::instance_visibility::InstanceClass::Buffer => DrawingCategory::InstanceBuffer,
            crate::instance_visibility::InstanceClass::Sequential => {
                DrawingCategory::InstanceSequential
            }
            crate::instance_visibility::InstanceClass::Logic => DrawingCategory::InstanceLogic,
            crate::instance_visibility::InstanceClass::TapTie => DrawingCategory::InstanceTapTie,
            crate::instance_visibility::InstanceClass::Decap => DrawingCategory::InstanceDecap,
            crate::instance_visibility::InstanceClass::Filler => DrawingCategory::InstanceFiller,
        },
        OwnerType::NetWireSegment => net_kind_drawing_category(
            db.owner_name(owner)
                .and_then(|net_name| db.net_kind_for_name(net_name)),
        ),
        OwnerType::SpecialWireSegment => {
            let name = db.owner_name(owner);
            match name.and_then(|name| db.net_kind_for_name(name)) {
                Some(kind) if kind.eq_ignore_ascii_case("ground") => DrawingCategory::PdnGround,
                Some(kind) if kind.eq_ignore_ascii_case("power") => DrawingCategory::PdnPower,
                _ => pdn_category_for_name(name),
            }
        }
        OwnerType::Via => DrawingCategory::Vias,
        OwnerType::PinPortShape | OwnerType::IoPinPortShape => DrawingCategory::IoPins,
        OwnerType::Row => DrawingCategory::Placement,
        OwnerType::TrackGrid => DrawingCategory::Tracks,
        OwnerType::GCellGrid => DrawingCategory::GCells,
        OwnerType::Blockage => DrawingCategory::Obstructions,
        OwnerType::Die | OwnerType::Core => DrawingCategory::Boundaries,
        OwnerType::Fill => DrawingCategory::Fill,
        OwnerType::Region | OwnerType::Slot => DrawingCategory::Regions,
        _ => return None,
    })
}

fn net_kind_drawing_category(kind: Option<&str>) -> DrawingCategory {
    match kind.map(str::trim) {
        Some(kind) if kind.eq_ignore_ascii_case("signal") => DrawingCategory::NetSignal,
        Some(kind) if kind.eq_ignore_ascii_case("clock") => DrawingCategory::NetClock,
        _ => DrawingCategory::NetOther,
    }
}

/// True when a special-net name denotes ground (VSS / GND / GROUND...); the
/// check is case-insensitive and matches substrings so stacked names like
/// `VSS_DIG` are recognized. Everything else (VDD, VCC, ...) is power.
fn is_ground_net(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.contains("vss") || lower.contains("gnd") || lower.contains("ground")
}

/// Maps a special-net name to its power / ground drawing category. Names
/// without metadata default to power.
fn pdn_category_for_name(name: Option<&str>) -> DrawingCategory {
    match name {
        Some(name) if is_ground_net(name) => DrawingCategory::PdnGround,
        _ => DrawingCategory::PdnPower,
    }
}

#[derive(Clone, Debug, Default)]
struct OwnerCategoryCache {
    special_paths: Arc<SpecialInstancePaths>,
    clock_drivers: Arc<std::collections::HashSet<String>>,
    epoch: u64,
    categories: std::collections::HashMap<(u8, u64, u32), Option<DrawingCategory>>,
}

impl OwnerCategoryCache {
    fn new(
        clock_drivers: Arc<std::collections::HashSet<String>>,
        special_paths: Arc<SpecialInstancePaths>,
    ) -> Self {
        Self {
            special_paths,
            clock_drivers,
            ..Self::default()
        }
    }
    fn get(&mut self, epoch: u64, db: &ChipViewDb, owner: &OwnerRef) -> Option<DrawingCategory> {
        if self.epoch != epoch {
            self.epoch = epoch;
            self.categories.clear();
        }
        if owner.owner_type == OwnerType::Via as u8 {
            return Some(DrawingCategory::Vias);
        }
        // Detail owners share their classification by parent path and need no per-shape cache entry.
        if matches!(
            OwnerType::from_raw(owner.owner_type),
            Some(OwnerType::Obs | OwnerType::InstancePinPortShape)
        ) {
            return drawing_category_for_owner_with_context(
                db,
                owner,
                Some(&self.clock_drivers),
                &self.special_paths,
            );
        }
        let key = (owner.owner_type, owner.owner_id, owner.name_id);
        if let Some(cat) = self.categories.get(&key) {
            return *cat;
        }
        let cat = drawing_category_for_owner_with_context(
            db,
            owner,
            Some(&self.clock_drivers),
            &self.special_paths,
        );
        if self.categories.len() >= 200_000 {
            self.categories.clear();
        }
        self.categories.insert(key, cat);
        cat
    }
}

#[derive(Clone, Debug, Default)]
struct ZoomVisibilityRules {
    track_grid_suppressed: bool,
    gcell_grid_suppressed: bool,
}

impl ZoomVisibilityRules {
    fn new(db: &ChipViewDb) -> Self {
        let grid_metadata = db.grid_metadata();
        Self {
            track_grid_suppressed: grid_metadata
                .iter()
                .any(|grid| grid_owner_type(grid) == Some(OwnerType::TrackGrid)),
            gcell_grid_suppressed: grid_metadata
                .iter()
                .any(|grid| grid_owner_type(grid) == Some(OwnerType::GCellGrid)),
        }
    }

    #[inline]
    fn is_drawn_at_zoom(&self, owner_type: Option<OwnerType>, zoom: f32) -> bool {
        let Some(owner_type) = owner_type else {
            return true;
        };
        match owner_type {
            OwnerType::TrackGrid if self.track_grid_suppressed => false,
            OwnerType::GCellGrid if self.gcell_grid_suppressed => false,
            _ => zoom > 1.25 || !is_context_owner_type(owner_type as u8),
        }
    }
}

#[derive(Clone, Debug, Default)]
struct VisibilityRulesCache {
    epoch: u64,
    layer_visibility_hash: u64,
    layer_index: LayerRenderIndex,
    zoom_rules: ZoomVisibilityRules,
}

#[derive(Clone, Debug, Default)]
struct LayerRenderIndex {
    detail_colors: std::collections::HashMap<LayerId, [[u8; 4]; 2]>,
    visible_layer_map: BTreeMap<LayerId, bool>,
    style_map: BTreeMap<LayerId, LayerStyle>,
    gpu_slots: BTreeMap<LayerId, u8>,
}

impl LayerRenderIndex {
    fn new(layers: &[LayerUiState]) -> Self {
        let mut visible_layer_map = BTreeMap::new();
        let mut style_map = BTreeMap::new();
        for layer in layers {
            visible_layer_map.insert(layer.layer_id, layer.visible);
            style_map.insert(layer.layer_id, layer.style);
        }
        visible_layer_map.insert(LAYOUT_GEOMETRY_LAYER, true);
        style_map.insert(LAYOUT_GEOMETRY_LAYER, layout_geometry_layer_style());
        Self {
            detail_colors: layers
                .iter()
                .map(|l| {
                    (
                        l.layer_id,
                        [false, true].map(|pin| {
                            crate::cell_style::special_detail_rgba_2d(l.layer_id, &l.name, pin)
                        }),
                    )
                })
                .collect(),
            visible_layer_map,
            style_map,
            gpu_slots: gpu_layers::physical_layers(layers)
                .map(|(slot, layer)| (layer.layer_id, slot))
                .collect(),
        }
    }

    fn shape_style(
        &self,
        flags: u16,
        mut style: LayerStyle,
        owner: Option<&OwnerRef>,
        owner_type: Option<OwnerType>,
        category: Option<DrawingCategory>,
    ) -> LayerStyle {
        if let Some(pin) = special_detail_pin(owner_type, category) {
            if let Some(colors) = self.detail_colors.get(&style.layer_id) {
                style.rgba = colors[usize::from(pin)];
                return solid_owner_texture_style(
                    style,
                    style.rgba[3],
                    if pin { 245 } else { 165 },
                    1,
                );
            }
        }
        let mut style = style_for_shape(style, owner, category);
        if flags != 0
            && matches!(
                owner_type,
                Some(OwnerType::SpecialWireSegment | OwnerType::NetWireSegment | OwnerType::Via)
            )
        {
            if chipgeom_format::RouteStatus::from_flags(flags)
                == chipgeom_format::RouteStatus::Fixed
            {
                style.line_width_px = style.line_width_px.max(3);
                style.frame_alpha = 255;
                style.frame_rgba = [245, 236, 187, 255];
            }
            if chipgeom_format::is_manual_edit(flags) {
                style.frame_rgba = [79, 236, 220, 255];
                style.frame_alpha = 255;
            }
        }
        style
    }

    fn gpu_slot(&self, layer_id: LayerId) -> u8 {
        self.gpu_slots
            .get(&layer_id)
            .copied()
            .unwrap_or(crate::canvas_gpu::UNMASKED_LAYER_SLOT)
    }

    fn visibility_hash(&self) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        for (layer_id, visible) in &self.visible_layer_map {
            layer_id.hash(&mut hasher);
            visible.hash(&mut hasher);
        }
        hasher.finish()
    }

    #[inline]
    fn is_layer_visible(&self, layer_id: LayerId) -> bool {
        self.visible_layer_map
            .get(&layer_id)
            .copied()
            .unwrap_or(false)
    }

    #[inline]
    fn get_style(&self, layer_id: LayerId) -> Option<&LayerStyle> {
        self.style_map.get(&layer_id)
    }
}

#[inline]
fn shape_is_visible_fast(
    shape: impl RenderShape,
    owner_type: Option<OwnerType>,
    owner_category: Option<DrawingCategory>,
    layer_index: &LayerRenderIndex,
    object_visibility: &ObjectVisibility,
) -> bool {
    let layer_visible = if shape.uses_layer(owner_type) {
        layer_index.is_layer_visible(shape.layer())
    } else {
        true
    };
    let owner_visible =
        owner_category.is_none_or(|category| object_visibility.is_category_visible(category));
    layer_visible && owner_visible
}

#[inline]
fn visible_style_for_shape_fast<'a>(
    shape: impl RenderShape,
    owner: Option<&'a OwnerRef>,
    owner_type: Option<OwnerType>,
    owner_category: Option<DrawingCategory>,
    layer_index: &'a LayerRenderIndex,
) -> Option<LayerStyle> {
    let layer_id = shape.layer();
    let base_style = if shape.uses_layer(owner_type) {
        if layer_index.is_layer_visible(layer_id) {
            layer_index.get_style(layer_id)?
        } else {
            return None;
        }
    } else {
        layer_index.get_style(layer_id)?
    };
    Some(layer_index.shape_style(
        shape.flags(),
        *base_style,
        owner,
        owner_type,
        owner_category,
    ))
}

impl SearchMode {
    const ALL: [Self; 6] = [
        Self::All,
        Self::Net,
        Self::Instance,
        Self::Pin,
        Self::Bus,
        Self::Group,
    ];

    fn label(self) -> &'static str {
        match self {
            SearchMode::All => "All",
            SearchMode::Net => "Net",
            SearchMode::Instance => "Instance",
            SearchMode::Pin => "Pin",
            SearchMode::Bus => "Bus",
            SearchMode::Group => "Group",
        }
    }

    fn owner_types(self) -> Option<&'static [OwnerType]> {
        match self {
            SearchMode::All => None,
            SearchMode::Net => Some(&[OwnerType::NetWireSegment, OwnerType::SpecialWireSegment]),
            SearchMode::Instance => Some(&[OwnerType::InstanceBBox, OwnerType::InstanceHalo]),
            SearchMode::Pin | SearchMode::Bus | SearchMode::Group => None,
        }
    }

    fn query_shape_ids_bounded(
        self,
        db: &ChipViewDb,
        pattern: &Regex,
        is_current: &(impl Fn() -> bool + Sync),
    ) -> Option<chip_view_db::BoundedShapeSearch> {
        match self {
            SearchMode::All | SearchMode::Net | SearchMode::Instance => db
                .query_owner_name_pattern_bounded(
                    pattern,
                    self.owner_types(),
                    search_worker::SEARCH_RESULT_LIMIT,
                    is_current,
                ),
            SearchMode::Pin => bounded_metadata_search(
                db.connectivity_metadata()
                    .iter()
                    .map(|endpoint| endpoint.pin_name.as_str()),
                pattern,
                is_current,
                |name| {
                    db.query_pin_name_bounded(name, search_worker::SEARCH_RESULT_LIMIT, is_current)
                },
            ),
            SearchMode::Bus => bounded_metadata_search(
                db.bus_metadata().iter().map(|bus| bus.name.as_str()),
                pattern,
                is_current,
                |name| {
                    db.query_bus_name_bounded(name, search_worker::SEARCH_RESULT_LIMIT, is_current)
                },
            ),
            SearchMode::Group => bounded_metadata_search(
                db.group_metadata().iter().map(|group| group.name.as_str()),
                pattern,
                is_current,
                |name| {
                    db.query_group_name_bounded(
                        name,
                        search_worker::SEARCH_RESULT_LIMIT,
                        is_current,
                    )
                },
            ),
        }
    }
}

fn bounded_metadata_search<'a>(
    names: impl Iterator<Item = &'a str>,
    pattern: &Regex,
    is_current: &(impl Fn() -> bool + Sync),
    mut query: impl FnMut(&str) -> Option<chip_view_db::BoundedShapeSearch>,
) -> Option<chip_view_db::BoundedShapeSearch> {
    let mut shape_ids = BTreeSet::new();
    let mut searched_names = std::collections::HashSet::new();
    let mut truncated = false;
    for (index, name) in names.enumerate() {
        if index % 64 == 0 && !is_current() {
            return None;
        }
        if pattern.is_match(name) && searched_names.insert(name) {
            let result = query(name)?;
            truncated |= result.truncated;
            for shape_id in result.shape_ids {
                shape_ids.insert(shape_id);
                if shape_ids.len() > search_worker::SEARCH_RESULT_LIMIT {
                    truncated = true;
                    break;
                }
            }
            if shape_ids.len() > search_worker::SEARCH_RESULT_LIMIT {
                shape_ids.pop_last();
                break;
            }
            if result.truncated {
                break;
            }
        }
    }
    is_current().then_some(chip_view_db::BoundedShapeSearch {
        shape_ids: shape_ids.into_iter().collect(),
        truncated,
    })
}

#[cfg(test)]
mod bounded_metadata_search_tests {
    use super::*;

    #[test]
    fn metadata_search_merges_and_deduplicates_matching_names() {
        let names = ["pin_a", "pin_a", "pin_b", "other"];
        let pattern = Regex::new("^pin").expect("valid metadata regex");
        let mut queried = Vec::new();
        let result = bounded_metadata_search(names.into_iter(), &pattern, &|| true, |name| {
            queried.push(name.to_owned());
            Some(chip_view_db::BoundedShapeSearch {
                shape_ids: match name {
                    "pin_a" => vec![1, 2],
                    "pin_b" => vec![2, 3],
                    _ => Vec::new(),
                },
                truncated: false,
            })
        })
        .expect("current metadata search");

        assert_eq!(result.shape_ids, vec![1, 2, 3]);
        assert!(!result.truncated);
        assert_eq!(queried, ["pin_a", "pin_b"]);
    }
}

impl CoordinateUnit {
    fn label(self) -> &'static str {
        match self {
            CoordinateUnit::Dbu => "DBU",
            CoordinateUnit::Micron => "µm",
        }
    }

    fn is_available(self, dbu_per_micron: Option<u32>) -> bool {
        self == CoordinateUnit::Dbu || dbu_per_micron.is_some_and(|value| value > 0)
    }
}

enum ViewerState {
    Loading(LoadingViewer),
    Loaded(LoadedViewer),
    Error(String),
}
