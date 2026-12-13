use std::collections::{BTreeMap, BTreeSet};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context, Result};
use chip_display::LayerStyle;
#[cfg(feature = "legacy-comparison")]
use chip_model::{ShapeGeometry, ShapeKind, ShapeState};
use chip_view_backend::{
    BackendSession, CanvasSelectionOperation, CanvasSelectionState, DesignAuthority, OverviewBatch,
    QueryRect, RenderBatch, RenderPrimitive, RenderVertex, ViewportCancellation,
};
use eframe::egui::{Color32, Painter, Pos2, Rect, Shape, Stroke, Vec2};
use serde::Serialize;

use super::canvas_polygon as polygon;
#[path = "native_canvas_style.rs"]
mod rectangle_style;

use super::{
    ShapeLabelCandidate, ShapeLabelCollector, ShapeLabelKey, ShapeLabelKind, SidebarInfoPanel,
    MAX_SELECTION_ENDPOINT_LINES,
};
use crate::app::{world_to_screen_point, world_to_screen_rect};
use crate::macro_interaction::{MacroMarquee, SelectionMode};
use chip_model::{GridMetadata, LayerId, LayerSummary, Point32, Rect32};
#[cfg(feature = "legacy-comparison")]
use chip_view_db::ChipViewDb;

const SELECTED_COLOR: Color32 = Color32::from_rgb(255, 190, 64);
const CONNECTED_NET_COLOR: Color32 = Color32::from_rgb(255, 124, 212);
const MARQUEE_SELECTION_LIMIT: usize = 1000;
const INSTANCE_DETAIL_LIMIT: usize = 48_000;
// Leave room in the shared egui index buffer for antialiasing, outlines and overlays.
const EXACT_VIEW_VERTEX_LIMIT: usize = 2_000_000;
const OVERVIEW_HIGHLIGHT_LIMIT: usize = 4096;
const LABEL_CANDIDATE_LIMIT: usize = 4096;

pub(super) fn trace_native_startup(phase: &str, started_at: Instant) {
    let Some(path) = std::env::var_os("ECOS_NATIVE_STARTUP_TRACE") else {
        return;
    };
    let Ok(mut output) = OpenOptions::new().create(true).append(true).open(path) else {
        return;
    };
    let event = serde_json::json!({
        "phase": phase,
        "elapsed_ms": started_at.elapsed().as_secs_f64() * 1000.0,
    });
    let _ = writeln!(output, "{event}");
}
type MarqueeResult = Result<(Vec<u64>, bool), String>;

struct PendingMarquee {
    mode: Option<SelectionMode>,
    receiver: Receiver<MarqueeResult>,
}

type ExactViewportKey = ([i32; 4], Vec<u64>, u32);

#[derive(PartialEq)]
struct OverviewHighlightsKey {
    viewport: ExactViewportKey,
    ids: Vec<u64>,
    connected_net: Option<u64>,
    revision: u64,
}

struct PendingExactViewport {
    key: ExactViewportKey,
    revision: u64,
    cancellation: Arc<ViewportCancellation>,
    receiver: Receiver<ExactViewportUpdate>,
    preview: Option<RenderBatch>,
    exact_prefix: Option<RenderBatch>,
}

enum ExactViewportUpdate {
    Preview(RenderBatch),
    Chunk(RenderBatch),
    Complete(Option<u64>, f64),
}

impl Drop for PendingExactViewport {
    fn drop(&mut self) {
        self.cancellation.cancel();
    }
}

#[derive(Clone)]
pub(crate) enum NativeCanvasSource {
    LefDef {
        def: PathBuf,
        lefs: Vec<PathBuf>,
    },
    Binary {
        files: [PathBuf; 3],
        buses: Option<PathBuf>,
    },
    Snapshot {
        path: PathBuf,
        buses: Option<PathBuf>,
    },
    Manifest {
        path: PathBuf,
        design: Box<NativeCanvasSource>,
        metadata: Arc<chipgeom_reader::GeometryManifest>,
        explicit_buses: Option<PathBuf>,
        resolve_design_on_reload: bool,
    },
}

impl NativeCanvasSource {
    pub(crate) fn from_saved_path(path: PathBuf, buses: Option<PathBuf>) -> Self {
        if path.is_dir() {
            Self::Binary {
                files: [
                    path.join("tech.edb"),
                    path.join("library.edb"),
                    path.join("design.edb"),
                ],
                buses,
            }
        } else {
            Self::Snapshot { path, buses }
        }
    }

    pub(crate) fn primary_path(&self) -> &PathBuf {
        match self {
            Self::LefDef { def, .. } => def,
            Self::Binary {
                files: [_, _, design],
                ..
            }
            | Self::Snapshot { path: design, .. }
            | Self::Manifest { path: design, .. } => design,
        }
    }

    pub(super) fn is_native_save_target(&self, output: &std::path::Path) -> bool {
        if matches!(self, Self::Snapshot { .. }) {
            return true;
        }
        let output = output.canonicalize().ok();
        !self.paths().into_iter().any(|source| {
            source
                .canonicalize()
                .ok()
                .zip(output.as_ref())
                .is_some_and(|(source, output)| source == *output)
        })
    }

    pub(super) fn bus_metadata(&self) -> Option<&PathBuf> {
        match self {
            Self::Binary { buses, .. } | Self::Snapshot { buses, .. } => buses.as_ref(),
            Self::LefDef { .. } => None,
            Self::Manifest { design, .. } => design.bus_metadata(),
        }
    }

    pub(super) fn authority_path(&self) -> &PathBuf {
        match self {
            Self::Manifest { design, .. } => design.authority_path(),
            _ => self.primary_path(),
        }
    }

    pub(super) fn binary_authority_path(&self) -> Option<&PathBuf> {
        match self {
            Self::Binary { .. } | Self::Snapshot { .. } => Some(self.authority_path()),
            Self::Manifest { design, .. } => design.binary_authority_path(),
            Self::LefDef { .. } => None,
        }
    }

    pub(super) fn companion_def_version(&self) -> Option<&str> {
        match self {
            Self::Manifest { metadata, .. } => metadata.design_version.as_deref(),
            _ => None,
        }
    }

    pub(super) fn archive_path(&self) -> Option<&PathBuf> {
        match self {
            Self::Snapshot { path, .. } => Some(path),
            Self::Manifest { design, .. } => design.archive_path(),
            _ => None,
        }
    }

    pub(super) fn paths(&self) -> Vec<PathBuf> {
        let (files, def) = match self {
            Self::LefDef { def, lefs } => (lefs.as_slice(), Some(def)),
            Self::Binary { files, buses } => (files.as_slice(), buses.as_ref()),
            Self::Snapshot { path, buses } => (std::slice::from_ref(path), buses.as_ref()),
            Self::Manifest {
                path,
                design,
                metadata,
                ..
            } => {
                let mut paths = design.paths();
                paths.push(path.clone());
                paths.extend(metadata.drc.iter().cloned());
                paths.extend(metadata.display.iter().cloned());
                paths.extend(
                    [
                        &metadata.clock_tree_meta,
                        &metadata.clock_tree_nodes,
                        &metadata.clock_tree_edges,
                        &metadata.clock_tree_timing,
                        &metadata.clock_tree_strings,
                    ]
                    .into_iter()
                    .flatten()
                    .cloned(),
                );
                return paths;
            }
        };
        let mut paths: Vec<_> = files.iter().chain(def).cloned().collect();
        if let Some(authority) = self.binary_authority_path() {
            paths.push(authority.with_file_name(chipgeom_reader::DISPLAY_MANIFEST));
            if self.bus_metadata().is_none() {
                paths.push(chip_view_backend::saved_bus_metadata_path(authority));
            }
        }
        paths
    }
}

#[cfg(feature = "legacy-comparison")]
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub(crate) struct PrimitiveSignature {
    layer: u64,
    category: u8,
    kind: u8,
    vertices: Vec<[i32; 2]>,
}

#[cfg(feature = "legacy-comparison")]
#[derive(Serialize)]
pub(crate) struct NativeCanvasParityReport {
    pub(crate) old_count: usize,
    pub(crate) new_count: usize,
    pub(crate) old_only_count: usize,
    pub(crate) new_only_count: usize,
    pub(crate) old_categories: Vec<CategoryCount>,
    pub(crate) new_categories: Vec<CategoryCount>,
    pub(crate) old_projection_category_counts: [u64; 32],
    pub(crate) new_projection_category_counts: [u64; 32],
    pub(crate) physical_layer_count: usize,
    pub(crate) physical_layer_differences: Vec<String>,
    pub(crate) old_only: Vec<PrimitiveSignature>,
    pub(crate) new_only: Vec<PrimitiveSignature>,
}

#[cfg(feature = "legacy-comparison")]
#[derive(Serialize)]
pub(crate) struct CategoryCount {
    layer: u64,
    category: u8,
    kind: u8,
    count: usize,
}

#[cfg(feature = "legacy-comparison")]
pub(crate) fn compare_old_and_native(
    old_snapshot: &std::path::Path,
    source: NativeCanvasSource,
) -> Result<NativeCanvasParityReport> {
    let old = ChipViewDb::open_eccdb(old_snapshot).context("open legacy Binary v3 snapshot")?;
    let native = NativeCanvasScene::open(source)?;
    let bounds = native.session.summary();
    let viewport = Rect32 {
        lx: bounds.ll_x,
        ly: bounds.ll_y,
        hx: bounds.ur_x,
        hy: bounds.ur_y,
    };
    let mut layers = old
        .layer_summaries()
        .into_iter()
        .map(|layer| layer.layer_id)
        .collect::<Vec<_>>();
    layers.push(0);
    layers.sort_unstable();
    layers.dedup();
    let old_ids = old.query_layers_intersect(&layers, viewport);
    let mut old_signatures = Vec::with_capacity(old_ids.len());
    for id in old_ids {
        let Some(shape) = old.find_shape(id) else {
            continue;
        };
        if shape.state != ShapeState::Alive as u8 {
            continue;
        }
        let kind = match shape.kind {
            value if value == ShapeKind::Line as u8 => 1,
            value if value == ShapeKind::Polygon as u8 => 3,
            value if value == ShapeKind::Point as u8 => 4,
            _ => 2,
        };
        let geometry = old.shape_geometry(shape);
        let mut vertices = match geometry {
            ShapeGeometry::Rect(rect) => vec![
                [rect.lx, rect.ly],
                [rect.hx, rect.ly],
                [rect.hx, rect.hy],
                [rect.lx, rect.hy],
            ],
            ShapeGeometry::Line(line) => {
                vec![[line.begin.x, line.begin.y], [line.end.x, line.end.y]]
            }
            ShapeGeometry::Point(point) => vec![[point.point.x, point.point.y]],
            ShapeGeometry::Polygon { vertices, .. } => {
                vertices.iter().map(|point| [point.x, point.y]).collect()
            }
        };
        vertices.sort_unstable();
        old_signatures.push(PrimitiveSignature {
            layer: u64::from(shape.layer_id),
            category: (shape.style_class & 0x1f) as u8,
            kind,
            vertices,
        });
    }

    let new_batch = native.session.query_render(
        &QueryRect {
            ll_x: viewport.lx,
            ll_y: viewport.ly,
            ur_x: viewport.hx,
            ur_y: viewport.hy,
        },
        &[],
    );
    let mut new_signatures = new_batch
        .primitives
        .iter()
        .filter_map(|primitive| {
            let first = primitive.first_vertex as usize;
            let end = first.checked_add(primitive.vertex_count as usize)?;
            let vertices = new_batch.vertices.get(first..end)?;
            let mut points = vertices
                .iter()
                .map(|point| [point.x, point.y])
                .collect::<Vec<_>>();
            points.sort_unstable();
            Some(PrimitiveSignature {
                layer: if primitive.layer == u64::MAX {
                    0
                } else {
                    primitive.layer
                },
                category: primitive.drawing_category,
                kind: primitive.kind,
                vertices: points,
            })
        })
        .collect::<Vec<_>>();
    old_signatures.sort_unstable();
    new_signatures.sort_unstable();
    let old_categories = category_counts(&old_signatures);
    let new_categories = category_counts(&new_signatures);
    let old_projection_category_counts = old
        .precomputed_drawing_category_counts()
        .context("legacy Binary v3 snapshot has no projection category counts")?;
    let new_projection_category_counts = native.session.category_counts();
    let old_layers = old.layer_catalog();
    let new_layers = native.layer_catalog()?;
    let mut physical_layer_differences = Vec::new();
    if old_layers.len() != new_layers.len() {
        physical_layer_differences.push(format!(
            "layer counts differ: old={}, new={}",
            old_layers.len(),
            new_layers.len()
        ));
    }
    for (old, new) in old_layers.iter().zip(&new_layers) {
        if old != new {
            physical_layer_differences.push(format!("old={old:?}, new={new:?}"));
        }
    }
    let mut old_only = Vec::new();
    let mut new_only = Vec::new();
    let mut old_only_count = 0;
    let mut new_only_count = 0;
    let mut old_index = 0;
    let mut new_index = 0;
    while old_index < old_signatures.len() && new_index < new_signatures.len() {
        match old_signatures[old_index].cmp(&new_signatures[new_index]) {
            std::cmp::Ordering::Less => {
                old_only_count += 1;
                if old_only.len() < 20 {
                    old_only.push(old_signatures[old_index].clone());
                }
                old_index += 1;
            }
            std::cmp::Ordering::Greater => {
                new_only_count += 1;
                if new_only.len() < 20 {
                    new_only.push(new_signatures[new_index].clone());
                }
                new_index += 1;
            }
            std::cmp::Ordering::Equal => {
                old_index += 1;
                new_index += 1;
            }
        }
    }
    old_only_count += old_signatures.len() - old_index;
    new_only_count += new_signatures.len() - new_index;
    old_only.extend(
        old_signatures[old_index..]
            .iter()
            .take(20)
            .cloned()
            .take(20 - old_only.len()),
    );
    new_only.extend(
        new_signatures[new_index..]
            .iter()
            .take(20)
            .cloned()
            .take(20 - new_only.len()),
    );
    Ok(NativeCanvasParityReport {
        old_count: old_signatures.len(),
        new_count: new_signatures.len(),
        old_only_count,
        new_only_count,
        old_categories,
        new_categories,
        old_projection_category_counts,
        new_projection_category_counts,
        physical_layer_count: new_layers.len(),
        physical_layer_differences,
        old_only,
        new_only,
    })
}

#[cfg(feature = "legacy-comparison")]
fn category_counts(signatures: &[PrimitiveSignature]) -> Vec<CategoryCount> {
    let mut counts = BTreeMap::new();
    for signature in signatures {
        *counts
            .entry((signature.layer, signature.category, signature.kind))
            .or_insert(0) += 1;
    }
    counts
        .into_iter()
        .map(|((layer, category, kind), count)| CategoryCount {
            layer,
            category,
            kind,
            count,
        })
        .collect()
}

pub(crate) struct NativeCanvasScene {
    grid_metadata: Vec<GridMetadata>,
    grid_source_ids: Vec<u64>,
    source: NativeCanvasSource,
    session: Arc<BackendSession>,
    bounds: Rect32,
    dbu_per_micron: Option<u32>,
    projection_count: usize,
    overview_base_tile_size: i64,
    exact: Option<RenderBatch>,
    exact_key: Option<ExactViewportKey>,
    pending_exact: Option<PendingExactViewport>,
    instance_details: Option<([i32; 4], Vec<u64>, u32, RenderBatch)>,
    pin_highlights: Option<(Vec<u64>, RenderBatch)>,
    overview_highlights: Option<(OverviewHighlightsKey, RenderBatch)>,
    overview: Option<OverviewBatch>,
    overview_key: Option<([i32; 4], u8, u32, bool)>,
    selection_detail: Option<chip_view_backend::EntityDetail>,
    selection_connectivity: Option<Result<chip_view_backend::SelectionConnectivity, String>>,
    highlighted_connected_net: Option<u64>,
    marquee_enabled: bool,
    marquee: Option<MacroMarquee>,
    marquee_status: Option<String>,
    pending_marquee: Option<PendingMarquee>,
    trace_path: Option<PathBuf>,
}

impl NativeCanvasScene {
    pub(crate) fn open(source: NativeCanvasSource) -> Result<Self> {
        let phase_started = Instant::now();
        let design = match &source {
            NativeCanvasSource::Manifest { design, .. } => design.as_ref(),
            _ => &source,
        };
        let session = match design {
            NativeCanvasSource::LefDef { def, lefs } => {
                let lefs = lefs
                    .iter()
                    .map(|path| path.to_string_lossy().into_owned())
                    .collect::<Vec<_>>();
                BackendSession::open_lef_def(&lefs, &def.to_string_lossy())
                    .map_err(anyhow::Error::from)
            }
            NativeCanvasSource::Binary { files, .. } => {
                DesignAuthority::Domains(files.clone()).open()
            }
            NativeCanvasSource::Snapshot { path, .. } => {
                DesignAuthority::Snapshot(path.clone()).open()
            }
            NativeCanvasSource::Manifest { .. } => anyhow::bail!("nested design manifest"),
        }
        .context("open C++ backend canvas session")?;
        trace_native_startup("open_session", phase_started);
        let saved_buses = match (source.bus_metadata(), source.binary_authority_path()) {
            (None, Some(authority)) => chip_view_backend::find_saved_bus_metadata(authority)?,
            _ => None,
        };
        if let Some(path) = source.bus_metadata().or(saved_buses.as_ref()) {
            let phase_started = Instant::now();
            session
                .load_bus_metadata(
                    session.revision(),
                    path.to_str().context("Bus metadata path is not UTF-8")?,
                )
                .with_context(|| format!("read Bus metadata from {}", path.display()))?;
            trace_native_startup("load_bus_metadata", phase_started);
        }
        let phase_started = Instant::now();
        let summary = session.summary();
        trace_native_startup("summary_and_overview", phase_started);
        if let NativeCanvasSource::Manifest { metadata, .. } = &source {
            if let Some(units) = metadata.dbu_per_micron {
                anyhow::ensure!(
                    units == summary.dbu_per_micron,
                    "Geometry manifest and ECCDB design use different DBU"
                );
            }
        }
        anyhow::ensure!(summary.has_bounds, "native design has no usable bounds");
        let phase_started = Instant::now();
        let grid_catalog = session
            .grid_catalog()
            .context("query native floorplan grid definitions")?;
        let grid_source_ids = grid_catalog.iter().map(|grid| grid.id).collect();
        let grid_metadata = grid_catalog
            .into_iter()
            .enumerate()
            .map(|(index, grid)| GridMetadata {
                grid_type: if grid.is_track { "track" } else { "gcell" }.into(),
                direction: if grid.is_x { "X" } else { "Y" }.into(),
                index: index as u32,
                start: i64::from(grid.start),
                step: i64::from(grid.step),
                count: grid.count,
                layer_names: grid.layer_names,
                ..Default::default()
            })
            .collect();
        trace_native_startup("grid_catalog", phase_started);
        Ok(Self {
            grid_metadata,
            grid_source_ids,
            source,
            session: Arc::new(session),
            bounds: Rect32 {
                lx: summary.ll_x,
                ly: summary.ll_y,
                hx: summary.ur_x,
                hy: summary.ur_y,
            },
            dbu_per_micron: (summary.dbu_per_micron != 0).then_some(summary.dbu_per_micron),
            projection_count: summary.projection_count.try_into()?,
            overview_base_tile_size: summary.overview_base_tile_size,
            exact: None,
            exact_key: None,
            pending_exact: None,
            instance_details: None,
            pin_highlights: None,
            overview_highlights: None,
            overview: None,
            overview_key: None,
            selection_detail: None,
            selection_connectivity: None,
            highlighted_connected_net: None,
            marquee_enabled: false,
            marquee: None,
            marquee_status: None,
            pending_marquee: None,
            trace_path: std::env::var_os("ECOS_NATIVE_CANVAS_TRACE").map(Into::into),
        })
    }

    pub(super) fn source(&self) -> &NativeCanvasSource {
        &self.source
    }

    pub(super) fn use_saved_snapshot(&mut self, path: PathBuf) {
        self.source = NativeCanvasSource::from_saved_path(path, None);
    }

    pub(super) fn cancel_exact_viewport(&self) {
        if let Some(job) = &self.pending_exact {
            job.cancellation.cancel();
        }
    }

    pub(super) fn invalidate_after_edit(&mut self) {
        self.cancel_exact_viewport();
        let selected = self.selected_id();
        self.clear_selection();
        self.select_entity(selected, None);
        self.exact = None;
        self.exact_key = None;
        self.instance_details = None;
        self.pin_highlights = None;
        self.overview_highlights = None;
        self.overview = None;
        self.overview_key = None;
        let summary = self.session.summary();
        self.projection_count = usize::try_from(summary.projection_count).unwrap_or(usize::MAX);
    }

    pub(super) fn grid_metadata(&self) -> &[GridMetadata] {
        &self.grid_metadata
    }

    pub(super) fn styled_grid_definitions(&self) -> impl Iterator<Item = (u64, &GridMetadata)> {
        self.grid_source_ids
            .iter()
            .copied()
            .zip(&self.grid_metadata)
    }

    pub(super) fn projection_count(&self) -> usize {
        self.projection_count
    }

    pub(super) fn dense_viewport(
        &self,
        viewport: Rect32,
        visible_layers: &BTreeMap<LayerId, LayerStyle>,
        categories: &[bool; 32],
    ) -> bool {
        if self.projection_count <= EXACT_VIEW_VERTEX_LIMIT {
            return false;
        }
        self.session.exceeds_viewport_projection_budget(
            &QueryRect {
                ll_x: viewport.lx,
                ll_y: viewport.ly,
                ur_x: viewport.hx,
                ur_y: viewport.hy,
            },
            &exact_layer_ids(visible_layers),
            category_visibility_mask(categories),
            EXACT_VIEW_VERTEX_LIMIT as u64,
        )
    }

    pub(super) fn viewport_supports_hover(
        &self,
        viewport: Rect32,
        layers: &BTreeMap<LayerId, LayerStyle>,
        categories: &[bool; 32],
    ) -> bool {
        self.projection_count <= EXACT_VIEW_VERTEX_LIMIT
            || (self.exact.is_some()
                && self.exact_key.as_ref()
                    == Some(&exact_viewport_key(viewport, layers, categories)))
    }

    fn update_exact_viewport(
        &mut self,
        rect: &QueryRect,
        key: ExactViewportKey,
        context: &eframe::egui::Context,
    ) -> Option<f64> {
        let revision = self.session.revision();
        if let Some(job) = &mut self.pending_exact {
            let matches = job.key == key && job.revision == revision;
            if !matches {
                job.cancellation.cancel();
            }
            let publish = matches && !job.cancellation.is_cancelled();
            let mut chunks_applied = 0;
            let result = loop {
                match job.receiver.try_recv() {
                    Ok(ExactViewportUpdate::Preview(batch)) if publish => {
                        job.preview = Some(batch);
                        context.request_repaint();
                        return None;
                    }
                    Ok(ExactViewportUpdate::Chunk(batch)) if publish => {
                        job.preview = None;
                        if let Some(prefix) = &mut job.exact_prefix {
                            append_exact_chunk(prefix, batch);
                        } else {
                            job.exact_prefix = Some(batch);
                        }
                        chunks_applied += 1;
                        if chunks_applied == 8 {
                            context.request_repaint();
                            return None;
                        }
                    }
                    Ok(ExactViewportUpdate::Preview(_) | ExactViewportUpdate::Chunk(_)) => {}
                    Ok(ExactViewportUpdate::Complete(epoch, query_ms)) => break (epoch, query_ms),
                    Err(TryRecvError::Empty) => return None,
                    Err(TryRecvError::Disconnected) => break (None, 0.0),
                }
            };
            let (epoch, query_ms) = result;
            let exact_prefix = job.exact_prefix.take();
            self.pending_exact = None;
            if publish {
                self.exact = epoch.map(|geometry_epoch| {
                    exact_prefix.unwrap_or_else(|| RenderBatch {
                        geometry_epoch,
                        primitives: Vec::new(),
                        vertices: Vec::new(),
                    })
                });
                self.exact_key = Some(key);
                return Some(query_ms);
            }
        }
        if self.projection_count <= EXACT_VIEW_VERTEX_LIMIT {
            if self.exact_key.as_ref() == Some(&key) {
                return None;
            }
            let started = Instant::now();
            self.exact = query_exact_viewport(
                &self.session,
                rect,
                &key.1,
                key.2,
                &ViewportCancellation::default(),
            );
            self.exact_key = Some(key);
            return Some(started.elapsed().as_secs_f64() * 1000.0);
        }

        if self.exact_key.as_ref() == Some(&key) {
            return None;
        }
        let session = Arc::clone(&self.session);
        let cancellation = Arc::new(ViewportCancellation::default());
        let worker_cancellation = Arc::clone(&cancellation);
        let context = context.clone();
        let (sender, receiver) = mpsc::channel();
        let (_, layers, category_mask) = key.clone();
        let rect = QueryRect {
            ll_x: rect.ll_x,
            ll_y: rect.ll_y,
            ur_x: rect.ur_x,
            ur_y: rect.ur_y,
        };
        std::thread::spawn(move || {
            match session.sample_viewport(&rect, &layers, category_mask, &worker_cancellation) {
                Ok(batch) if !batch.primitives.is_empty() && within_exact_vertex_budget(&batch) => {
                    if sender.send(ExactViewportUpdate::Preview(batch)).is_err() {
                        return;
                    }
                    context.request_repaint();
                }
                Ok(_) => {}
                Err(error) => log::warn!("Failed to sample the viewport: {error}"),
            }
            let started = Instant::now();
            let completed_epoch = session
                .stream_exact_viewport(
                    &rect,
                    &layers,
                    category_mask,
                    EXACT_VIEW_VERTEX_LIMIT,
                    EXACT_VIEW_VERTEX_LIMIT,
                    &worker_cancellation,
                    &mut |batch| {
                        let published = sender.send(ExactViewportUpdate::Chunk(batch)).is_ok();
                        if published {
                            context.request_repaint();
                        }
                        published
                    },
                )
                .unwrap_or_else(|error| {
                    log::warn!("Failed to stream the exact viewport: {error}");
                    None
                });
            if sender
                .send(ExactViewportUpdate::Complete(
                    completed_epoch,
                    started.elapsed().as_secs_f64() * 1000.0,
                ))
                .is_ok()
            {
                context.request_repaint();
            }
        });
        self.pending_exact = Some(PendingExactViewport {
            key,
            revision,
            cancellation,
            receiver,
            preview: None,
            exact_prefix: None,
        });
        None
    }

    pub(crate) fn category_counts(&self) -> [u64; 32] {
        self.session.category_counts()
    }

    pub(super) fn query_3d(
        &self,
        viewport: Rect32,
        layers: &[LayerId],
        categories: &[bool; 32],
        priority: &[u64],
        highlighted_net: Option<u64>,
        limit: usize,
    ) -> Option<RenderBatch> {
        let bounds = QueryRect {
            ll_x: viewport.lx,
            ll_y: viewport.ly,
            ur_x: viewport.hx,
            ur_y: viewport.hy,
        };
        let layers = layers.iter().copied().map(u64::from).collect::<Vec<_>>();
        let excluded = (1 << 3) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 13) | (1 << 15);
        self.session
            .query_scene_3d(
                &bounds,
                &layers,
                category_visibility_mask(categories) & !excluded,
                priority,
                highlighted_net,
                limit,
            )
            .map_err(|error| log::warn!("native 3D scene query failed: {error}"))
            .ok()
    }

    pub(super) fn query_3d_overview(
        &self,
        viewport: Rect32,
        level: u8,
        categories: &[bool; 32],
    ) -> OverviewBatch {
        self.session.query_overview_filtered(
            &QueryRect {
                ll_x: viewport.lx,
                ll_y: viewport.ly,
                ur_x: viewport.hx,
                ur_y: viewport.hy,
            },
            level,
            category_visibility_mask(categories),
        )
    }

    pub(super) fn query_instance_details(
        &self,
        viewport: Rect32,
        layers: &[u64],
        category_mask: u32,
        limit: usize,
    ) -> Option<RenderBatch> {
        self.session
            .query_instance_details(
                &QueryRect {
                    ll_x: viewport.lx,
                    ll_y: viewport.ly,
                    ur_x: viewport.hx,
                    ur_y: viewport.hy,
                },
                layers,
                category_mask,
                limit,
            )
            .map_err(|error| log::warn!("native instance geometry query failed: {error}"))
            .ok()
    }

    pub(super) fn overview_base_tile_size(&self) -> i64 {
        self.overview_base_tile_size
    }

    pub(super) fn overview_available(&self) -> bool {
        self.overview_base_tile_size > 0
    }

    pub(super) fn overview_level(&self) -> Option<u8> {
        self.overview.as_ref().map(|batch| batch.level)
    }

    pub(crate) fn bounds(&self) -> Rect32 {
        self.bounds
    }

    pub(crate) fn design_summary(&self) -> chip_view_backend::DesignSummary {
        self.session.summary()
    }

    pub(crate) fn dbu_per_micron(&self) -> Option<u32> {
        self.dbu_per_micron
    }

    #[cfg(feature = "legacy-comparison")]
    pub(crate) fn layer_catalog(&self) -> Result<Vec<LayerSummary>> {
        Ok(self.layer_catalog_with_categories()?.0)
    }

    pub(super) fn layer_catalog_with_categories(
        &self,
    ) -> Result<(Vec<LayerSummary>, BTreeMap<LayerId, u32>)> {
        let mut category_masks = BTreeMap::new();
        let catalog = self
            .session
            .layer_catalog()
            .context("read native physical layer catalog")?
            .into_iter()
            .map(|layer| {
                let cut_spacing = if layer.layer_type == "cut" {
                    layer.min_spacing
                } else {
                    0
                };
                let layer_id = layer
                    .id
                    .try_into()
                    .context("physical layer ID exceeds UI range")?;
                category_masks.insert(layer_id, layer.drawing_category_mask);
                Ok(LayerSummary {
                    layer_id,
                    shape_count: layer.shape_count.try_into()?,
                    order: layer.order,
                    name: layer.name,
                    layer_type: layer.layer_type,
                    direction: layer.direction,
                    width: layer.width,
                    pitch_x: layer.pitch_x,
                    pitch_y: layer.pitch_y,
                    min_spacing: layer.min_spacing,
                    min_area: layer.min_area,
                    min_step: layer.min_step,
                    cut_spacing,
                    enclosure_below: layer.enclosure_below,
                    enclosure_above: layer.enclosure_above,
                    lef58_rule_count: layer.lef58_rule_count,
                })
            })
            .collect::<Result<_>>()?;
        Ok((catalog, category_masks))
    }

    pub(crate) fn session(&self) -> &Arc<BackendSession> {
        &self.session
    }

    pub(crate) fn clock_tree_net_shapes(&self, name: &str) -> BTreeSet<u64> {
        self.session
            .clock_net_shapes(name, 1000)
            .map(|ids| ids.into_iter().collect())
            .unwrap_or_default()
    }

    pub(crate) fn clock_tree_endpoint_shapes(&self, instance: &str, pin: &str) -> BTreeSet<u64> {
        self.session
            .clock_endpoint_shapes(instance, pin)
            .map(|ids| ids.into_iter().collect())
            .unwrap_or_default()
    }

    pub(crate) fn bounds_for_native_entities(&self, entity_ids: &BTreeSet<u64>) -> Option<Rect32> {
        entity_ids
            .iter()
            .filter_map(|entity_id| {
                let detail = self.session.entity_detail(*entity_id);
                detail.found.then_some(Rect32 {
                    lx: detail.ll_x,
                    ly: detail.ll_y,
                    hx: detail.ur_x,
                    hy: detail.ur_y,
                })
            })
            .reduce(|mut bounds, next| {
                bounds.include(next);
                bounds
            })
    }

    pub(super) fn selected_detail(&self) -> Option<&chip_view_backend::EntityDetail> {
        self.selection_detail.as_ref()
    }

    fn canvas_selection(&self) -> CanvasSelectionState {
        self.session.canvas_selection()
    }

    fn selected_id(&self) -> Option<u64> {
        let primary_id = self.canvas_selection().primary_id;
        (primary_id != u64::MAX).then_some(primary_id)
    }

    pub(super) fn selected_connectivity(
        &self,
    ) -> Option<Result<&chip_view_backend::SelectionConnectivity, &str>> {
        self.selection_connectivity
            .as_ref()
            .map(|result| result.as_ref().map_err(String::as_str))
    }

    pub(super) fn highlighted_connected_net(&self) -> Option<u64> {
        self.highlighted_connected_net
    }

    pub(super) fn toggle_connected_net(&mut self, net: u64) {
        self.highlighted_connected_net =
            (self.highlighted_connected_net != Some(net)).then_some(net);
    }

    pub(super) fn clear_selection(&mut self) {
        self.session.clear_canvas_selection();
        self.selection_detail = None;
        self.selection_connectivity = None;
        self.highlighted_connected_net = None;
        self.marquee = None;
        self.marquee_status = None;
        if let Some(request) = &mut self.pending_marquee {
            request.mode = None;
        }
    }

    pub(super) fn has_selection(&self) -> bool {
        let selection = self.canvas_selection();
        selection.primary_id != u64::MAX
            || !selection.area_ids.is_empty()
            || self.marquee.is_some()
            || self.marquee_status.is_some()
    }

    pub(super) fn toggle_marquee(&mut self) {
        self.marquee_enabled = !self.marquee_enabled;
        self.marquee = None;
    }

    pub(super) fn marquee_enabled(&self) -> bool {
        self.marquee_enabled
    }

    pub(super) fn begin_marquee(&mut self, point: Point32, mode: SelectionMode) {
        if self.pending_marquee.is_none() {
            self.marquee = Some(MacroMarquee::new(point, mode));
        }
    }

    pub(super) fn update_marquee(&mut self, point: Point32) {
        if let Some(marquee) = self.marquee.as_mut() {
            marquee.update(point);
        }
    }

    pub(super) fn commit_marquee(
        &mut self,
        layers: &[LayerId],
        visibility: &[bool; 32],
        context: &eframe::egui::Context,
    ) -> bool {
        let Some(marquee) = self.marquee.take() else {
            return false;
        };
        let rect = marquee.rect();
        let mode = marquee.mode;
        let layers: Vec<_> = layers.iter().copied().map(u64::from).collect();
        if layers.is_empty() {
            self.apply_marquee_result(mode, Ok((Vec::new(), false)));
            return true;
        }
        let (sender, receiver) = mpsc::channel();
        let session = Arc::clone(&self.session);
        let mask = category_visibility_mask(visibility);
        let context = context.clone();
        std::thread::spawn(move || {
            let result = session
                .marquee(
                    &QueryRect {
                        ll_x: rect.lx,
                        ll_y: rect.ly,
                        ur_x: rect.hx,
                        ur_y: rect.hy,
                    },
                    &layers,
                    mask,
                    MARQUEE_SELECTION_LIMIT,
                )
                .map_err(|error| error.to_string());
            if sender.send(result).is_ok() {
                context.request_repaint();
            }
        });
        self.pending_marquee = Some(PendingMarquee {
            mode: Some(mode),
            receiver,
        });
        self.marquee_status = Some("Selecting area…".to_owned());
        true
    }

    pub(super) fn poll_marquee(&mut self) {
        let Some(pending) = &self.pending_marquee else {
            return;
        };
        let result = match pending.receiver.try_recv() {
            Ok(value) => value,
            Err(TryRecvError::Empty) => return,
            Err(TryRecvError::Disconnected) => Err("selection worker stopped".into()),
        };
        let mode = pending.mode;
        self.pending_marquee = None;
        if let Some(mode) = mode {
            self.apply_marquee_result(mode, result);
        }
    }

    fn apply_marquee_result(&mut self, mode: SelectionMode, result: MarqueeResult) {
        let (hits, truncated) = match result {
            Ok(hits) => hits,
            Err(error) => {
                self.marquee_status = Some(format!("Area selection unavailable: {error}"));
                return;
            }
        };
        let previous = self.canvas_selection();
        let operation = match mode {
            SelectionMode::Replace => CanvasSelectionOperation::ReplaceArea,
            SelectionMode::Add => CanvasSelectionOperation::AddArea,
            SelectionMode::Toggle => CanvasSelectionOperation::ToggleArea,
        };
        let selection = self.session.apply_canvas_selection(
            &hits,
            operation,
            MARQUEE_SELECTION_LIMIT,
            truncated,
        );
        if mode == SelectionMode::Replace || previous.primary_id != u64::MAX {
            self.selection_detail = None;
            self.selection_connectivity = None;
            self.highlighted_connected_net = None;
        }
        self.marquee_status = Some(format!(
            "Selected {}{}",
            selection.area_ids.len(),
            if selection.truncated {
                " (selection limited)"
            } else {
                ""
            }
        ));
    }

    pub(super) fn marquee_status(&self) -> Option<&str> {
        self.marquee_status.as_deref()
    }

    pub(super) fn paint_marquee(
        &self,
        painter: &Painter,
        world: Rect32,
        canvas: Rect,
        zoom: f32,
        pan: Vec2,
    ) {
        if let Some(marquee) = &self.marquee {
            let bounds = world_to_screen_rect(marquee.rect(), world, canvas, zoom, pan);
            painter.rect_filled(
                bounds,
                0.0,
                Color32::from_rgba_unmultiplied(82, 168, 255, 30),
            );
            painter.rect_stroke(
                bounds,
                0.0,
                Stroke::new(1.5, super::ecos_accent()),
                eframe::egui::StrokeKind::Inside,
            );
        }
    }

    pub(crate) fn hit_test(
        &self,
        x: i32,
        y: i32,
        tolerance: i32,
        layers: &[u64],
        visible_categories: &[bool; 32],
    ) -> Option<u64> {
        if layers.is_empty() {
            return None;
        }
        let hit = self.session.hit_test_visible(
            x,
            y,
            tolerance,
            layers,
            category_visibility_mask(visible_categories),
            self.instance_details.is_some(),
        );
        (hit != u64::MAX).then_some(hit)
    }

    pub(crate) fn nearest_shape(
        &self,
        point: Point32,
        max_distance: i32,
        layers: &[LayerId],
        visible_categories: &[bool; 32],
    ) -> Option<chip_view_backend::NearestShape> {
        if layers.is_empty() {
            return None;
        }
        let layers = layers
            .iter()
            .map(|layer| u64::from(*layer))
            .collect::<Vec<_>>();
        let mut category_mask = 0u32;
        for (category, visible) in visible_categories.iter().copied().enumerate() {
            if visible {
                category_mask |= 1 << category;
            }
        }
        let nearest = self.session.nearest_shape_filtered(
            point.x,
            point.y,
            max_distance,
            &layers,
            category_mask,
        )?;
        Some(nearest)
    }

    pub(super) fn snap_ruler(
        &self,
        anchor: Point32,
        pointer: Point32,
        radius: i32,
        viewport: Rect32,
        layers: &BTreeMap<LayerId, LayerStyle>,
        visible_categories: &[bool; 32],
        allow_design: bool,
        detail_scale: bool,
        report: Option<Rect32>,
    ) -> Option<Point32> {
        let key = exact_viewport_key(viewport, layers, visible_categories);
        let include_design = allow_design && self.exact_key.as_ref() == Some(&key);
        let detail_mask = key.2 & ((1 << 8) | (1 << 12));
        let details =
            self.instance_details
                .as_ref()
                .and_then(|(bounds, detail_layers, mask, batch)| {
                    (include_design
                        && detail_scale
                        && *bounds == key.0
                        && *mask == detail_mask
                        && detail_layers
                            .iter()
                            .copied()
                            .eq(layers.keys().copied().map(u64::from)))
                    .then_some(batch)
                });
        let request = chip_view_backend::RulerSnapRequest {
            anchor: chip_view_backend::RenderVertex {
                x: anchor.x,
                y: anchor.y,
            },
            pointer: chip_view_backend::RenderVertex {
                x: pointer.x,
                y: pointer.y,
            },
            radius,
            include_design,
        };
        let report = report.map(|rect| QueryRect {
            ll_x: rect.lx,
            ll_y: rect.ly,
            ur_x: rect.hx,
            ur_y: rect.hy,
        });
        let result = self
            .session
            .snap_ruler(&request, &key.1, key.2, details, report.as_slice())
            .map_err(|error| log::warn!("native ruler query failed: {error}"))
            .ok()?;
        result.found.then_some(Point32 {
            x: result.point.x,
            y: result.point.y,
        })
    }

    pub(super) fn shows_instance_details(&self, world: Rect32, canvas: Rect, zoom: f32) -> bool {
        let pixels_per_micron = super::world_to_screen_scale(world, canvas, zoom)
            * self.dbu_per_micron.unwrap_or(1000) as f32;
        zoom >= 4.0 && pixels_per_micron >= 8.0
    }

    pub(crate) fn select_at(
        &mut self,
        point: Point32,
        tolerance: i32,
        layers: &[LayerId],
        visible_categories: &[bool; 32],
    ) {
        let layers = layers
            .iter()
            .map(|layer| u64::from(*layer))
            .collect::<Vec<_>>();
        let selected = self.hit_test(point.x, point.y, tolerance, &layers, visible_categories);
        self.select_entity(selected, None);
    }

    pub(super) fn visible_entity_detail(
        &self,
        id: u64,
        layers: &[u64],
        visible_categories: &[bool; 32],
    ) -> Option<chip_view_backend::EntityDetail> {
        let detail = self.session.visible_entity_detail(
            id,
            layers,
            category_visibility_mask(visible_categories),
        );
        detail.found.then_some(detail)
    }

    pub(super) fn select_entity(
        &mut self,
        selected: Option<u64>,
        known_detail: Option<chip_view_backend::EntityDetail>,
    ) {
        if let Some(request) = &mut self.pending_marquee {
            request.mode = None;
        }
        self.marquee_status = None;
        let previous = self.canvas_selection();
        if selected != (previous.primary_id != u64::MAX).then_some(previous.primary_id)
            || !previous.area_ids.is_empty()
        {
            self.highlighted_connected_net = None;
            self.session.apply_canvas_selection(
                &selected.into_iter().collect::<Vec<_>>(),
                CanvasSelectionOperation::Primary,
                1,
                false,
            );
            self.selection_detail = known_detail.or_else(|| {
                selected.and_then(|id| {
                    let detail = self.session.entity_detail(id);
                    detail.found.then_some(detail)
                })
            });
            self.selection_connectivity = self.selection_detail.as_ref().map(|detail| {
                self.session
                    .selection_connectivity(detail.entity_id, MAX_SELECTION_ENDPOINT_LINES)
                    .map_err(|error| error.to_string())
            });
        }
    }

    fn update_overview_highlights(
        &mut self,
        viewport: ExactViewportKey,
        rect: &QueryRect,
        search_result_ids: &[u64],
        clock_tree_roles: &BTreeMap<u64, u8>,
    ) {
        // Keep the selected object first when the budget is exhausted.
        let selection = self.canvas_selection();
        let mut seen = BTreeSet::new();
        let selected_id = (selection.primary_id != u64::MAX).then_some(selection.primary_id);
        let ids = selected_id
            .into_iter()
            .chain(clock_tree_roles.keys().copied())
            .chain(selection.area_ids.iter().copied())
            .chain(search_result_ids.iter().copied())
            .filter(|id| id >> 60 != 5 && seen.insert(*id))
            .take(OVERVIEW_HIGHLIGHT_LIMIT)
            .collect::<Vec<_>>();
        let connected_net = self.highlighted_connected_net;
        if ids.is_empty() && connected_net.is_none() {
            self.overview_highlights = None;
            return;
        }
        let revision = self.session.revision();
        let key = OverviewHighlightsKey {
            viewport,
            ids,
            connected_net,
            revision,
        };
        if self
            .overview_highlights
            .as_ref()
            .is_some_and(|(cached, _)| cached == &key)
        {
            return;
        }
        self.overview_highlights = self
            .session
            .render_highlights(
                rect,
                &key.viewport.1,
                key.viewport.2,
                &key.ids,
                connected_net,
                OVERVIEW_HIGHLIGHT_LIMIT,
            )
            .map_err(|error| log::warn!("native overview highlight query failed: {error}"))
            .ok()
            .map(|batch| (key, batch));
    }

    pub(super) fn paint(
        &mut self,
        painter: &Painter,
        world: Rect32,
        canvas: Rect,
        zoom: f32,
        pan: Vec2,
        viewport: Rect32,
        visible_layers: &BTreeMap<LayerId, LayerStyle>,
        visible_categories: &[bool; 32],
        search_results: &BTreeSet<u64>,
        search_result_ids: &[u64],
        clock_tree_roles: &BTreeMap<u64, u8>,
        search_text: &str,
        search_mode: &str,
        search_text_has_focus: bool,
        search_text_gained_focus: bool,
        hover_nearest: Option<(u64, u64)>,
        sidebar_info_panel: Option<SidebarInfoPanel>,
        coordinate_unit: &str,
        reload_status: Option<&str>,
        use_overview: bool,
        dense_viewport: bool,
        level: u8,
        mut labels: Option<&mut ShapeLabelCollector>,
    ) -> usize {
        let bounds = [viewport.lx, viewport.ly, viewport.hx, viewport.hy];
        let started_at = self.trace_path.as_ref().map(|_| Instant::now());
        let mut query_ms = None;
        let key = exact_viewport_key(viewport, visible_layers, visible_categories);
        let selection = self.canvas_selection();
        let selected_id = (selection.primary_id != u64::MAX).then_some(selection.primary_id);
        let area_selection = selection.area_ids.iter().copied().collect::<BTreeSet<_>>();
        let query_rect = QueryRect {
            ll_x: viewport.lx,
            ll_y: viewport.ly,
            ur_x: viewport.hx,
            ur_y: viewport.hy,
        };

        let mut pin_ids = search_result_ids.to_vec();
        pin_ids.extend(
            clock_tree_roles
                .keys()
                .chain(area_selection.iter())
                .copied()
                .filter(|id| id >> 60 == 5),
        );
        pin_ids.sort_unstable();
        pin_ids.dedup();
        if let Some(selected) = selected_id {
            if !search_results.contains(&selected) {
                pin_ids.push(selected);
            }
        }
        if pin_ids.is_empty() {
            self.pin_highlights = None;
        } else if !self
            .pin_highlights
            .as_ref()
            .is_some_and(|(ids, _)| *ids == pin_ids)
        {
            let batch = self.session.render_pin_highlights(&pin_ids);
            self.pin_highlights = Some((pin_ids, batch));
        }
        let category_mask = key.2;
        if !use_overview && !dense_viewport {
            query_ms = self.update_exact_viewport(&query_rect, key.clone(), painter.ctx());
        } else if let Some(job) = &self.pending_exact {
            job.cancellation.cancel();
            loop {
                match job.receiver.try_recv() {
                    Ok(ExactViewportUpdate::Complete(..)) | Err(TryRecvError::Disconnected) => {
                        self.pending_exact = None;
                        break;
                    }
                    Err(TryRecvError::Empty) => break,
                    Ok(_) => {}
                }
            }
        }
        let exact_ready = self.exact.is_some() && self.exact_key.as_ref() == Some(&key);
        let dense_view = dense_viewport || (!use_overview && !exact_ready);
        if use_overview || dense_view {
            let category_mask = if visible_categories[..18].iter().all(|&visible| visible) {
                u32::MAX
            } else {
                category_mask
            };
            if self.overview_key != Some((bounds, level, category_mask, dense_view)) {
                let query_at = started_at.map(|_| Instant::now());
                let query_level = if dense_view { u8::MAX } else { level };
                self.overview = Some(self.session.query_overview_filtered(
                    &query_rect,
                    query_level,
                    category_mask,
                ));
                query_ms = query_at
                    .map(|at| query_ms.unwrap_or(0.0) + at.elapsed().as_secs_f64() * 1000.0);
                self.overview_key = Some((bounds, level, category_mask, dense_view));
            }
            self.update_overview_highlights(
                key.clone(),
                &query_rect,
                search_result_ids,
                clock_tree_roles,
            );
            let mut drawn = self.paint_overview(painter, world, canvas, zoom, pan, visible_layers);
            let pending = self
                .pending_exact
                .as_ref()
                .filter(|job| job.key == key && !job.cancellation.is_cancelled());
            let paint_pending = |batch: Option<&RenderBatch>| {
                batch.map_or(0, |batch| {
                    self.paint_batch(
                        batch,
                        painter,
                        world,
                        canvas,
                        zoom,
                        pan,
                        visible_layers,
                        visible_categories,
                        search_results,
                        clock_tree_roles,
                        selected_id,
                        &area_selection,
                        self.highlighted_connected_net,
                    )
                })
            };
            let preview_count = paint_pending(pending.and_then(|job| job.preview.as_ref()));
            let exact_prefix_count =
                paint_pending(pending.and_then(|job| job.exact_prefix.as_ref()));
            drawn += preview_count + exact_prefix_count;
            for batch in self
                .overview_highlights
                .iter()
                .map(|(_, batch)| batch)
                .chain(self.pin_highlights.iter().map(|(_, batch)| batch))
            {
                if let Some(labels) = labels.as_deref_mut() {
                    self.collect_labels(
                        batch,
                        labels,
                        world,
                        canvas,
                        zoom,
                        pan,
                        visible_layers,
                        visible_categories,
                        search_results,
                        selected_id,
                        true,
                    );
                }
                drawn += self.paint_batch(
                    batch,
                    painter,
                    world,
                    canvas,
                    zoom,
                    pan,
                    visible_layers,
                    visible_categories,
                    search_results,
                    clock_tree_roles,
                    selected_id,
                    &area_selection,
                    self.highlighted_connected_net,
                );
            }
            let tile_count = self.overview.as_ref().map_or(0, |batch| batch.tiles.len());
            let epoch = self
                .overview
                .as_ref()
                .map_or(0, |batch| batch.geometry_epoch);
            self.record_frame(
                viewport,
                zoom,
                0,
                preview_count,
                exact_prefix_count,
                tile_count,
                epoch,
                query_ms,
                started_at,
                sidebar_info_panel,
                coordinate_unit,
                reload_status,
                search_results,
                search_result_ids,
                search_text,
                search_mode,
                search_text_has_focus,
                search_text_gained_focus,
                hover_nearest,
            );
            return drawn;
        }

        self.overview = None;
        self.overview_key = None;
        self.overview_highlights = None;
        let pin_batch = self.pin_highlights.as_ref().map(|(_, batch)| batch);
        let detail_mask = category_mask & ((1 << 8) | (1 << 12));
        let details_visible = self.shows_instance_details(world, canvas, zoom) && detail_mask != 0;
        if details_visible {
            let detail_layers = visible_layers
                .keys()
                .copied()
                .map(u64::from)
                .collect::<Vec<_>>();
            if !self
                .instance_details
                .as_ref()
                .is_some_and(|(rect, layers, mask, _)| {
                    *rect == bounds && *layers == detail_layers && *mask == detail_mask
                })
            {
                self.instance_details = self
                    .query_instance_details(
                        viewport,
                        &detail_layers,
                        detail_mask,
                        INSTANCE_DETAIL_LIMIT,
                    )
                    .map(|batch| (bounds, detail_layers, detail_mask, batch));
            }
        } else {
            self.instance_details = None;
        }
        let instance_details = self.instance_details.as_ref().map(|(_, _, _, batch)| batch);
        if let Some(labels) = labels {
            for batch in pin_batch
                .into_iter()
                .chain(instance_details)
                .chain(self.exact.as_ref())
            {
                self.collect_labels(
                    batch,
                    labels,
                    world,
                    canvas,
                    zoom,
                    pan,
                    visible_layers,
                    visible_categories,
                    search_results,
                    selected_id,
                    false,
                );
            }
        }
        let drawn = self
            .exact
            .iter()
            .chain(instance_details)
            .chain(pin_batch)
            .map(|batch| {
                self.paint_batch(
                    batch,
                    painter,
                    world,
                    canvas,
                    zoom,
                    pan,
                    visible_layers,
                    visible_categories,
                    search_results,
                    clock_tree_roles,
                    selected_id,
                    &area_selection,
                    self.highlighted_connected_net,
                )
            })
            .sum();
        let (mut primitive_count, epoch) = self.exact.as_ref().map_or((0, 0), |batch| {
            (batch.primitives.len(), batch.geometry_epoch)
        });
        primitive_count += instance_details.map_or(0, |batch| batch.primitives.len());
        self.record_frame(
            viewport,
            zoom,
            primitive_count,
            0,
            0,
            0,
            epoch,
            query_ms,
            started_at,
            sidebar_info_panel,
            coordinate_unit,
            reload_status,
            search_results,
            search_result_ids,
            search_text,
            search_mode,
            search_text_has_focus,
            search_text_gained_focus,
            hover_nearest,
        );
        drawn
    }

    fn collect_labels(
        &self,
        batch: &RenderBatch,
        labels: &mut ShapeLabelCollector,
        world: Rect32,
        canvas: Rect,
        zoom: f32,
        pan: Vec2,
        visible_layers: &BTreeMap<LayerId, LayerStyle>,
        visible_categories: &[bool; 32],
        highlighted: &BTreeSet<u64>,
        selected_id: Option<u64>,
        selected_only: bool,
    ) {
        let scale = super::world_to_screen_scale(world, canvas, zoom);
        let mut priority = Vec::new();
        let mut candidates = Vec::new();
        for (index, primitive) in batch.primitives.iter().enumerate() {
            let selected = selected_id == Some(primitive.entity_id);
            if (selected_only && !selected)
                || !category_is_visible(primitive.drawing_category, visible_categories)
                || (primitive.layer != 0
                    && !u16::try_from(primitive.layer)
                        .is_ok_and(|id| visible_layers.contains_key(&id)))
            {
                continue;
            }
            let kind = match (
                primitive.kind,
                primitive.drawing_category,
                primitive.entity_id >> 60,
            ) {
                (2, 8, 5) => ShapeLabelKind::Pin,
                (2, 8, _) => ShapeLabelKind::IoPin,
                (2, 0..=2, _) => ShapeLabelKind::Instance,
                (1, 4..=6, _) => ShapeLabelKind::Net,
                (1, 16..=17, _) => ShapeLabelKind::Pdn,
                _ => continue,
            };
            let first = primitive.first_vertex as usize;
            let Some(end) = first.checked_add(primitive.vertex_count as usize) else {
                continue;
            };
            let Some(vertices) = batch.vertices.get(first..end) else {
                continue;
            };
            let Some((start, rest)) = vertices.split_first() else {
                continue;
            };
            let bounds = rest.iter().fold(
                Rect32 {
                    lx: start.x,
                    ly: start.y,
                    hx: start.x,
                    hy: start.y,
                },
                |rect, point| Rect32 {
                    lx: rect.lx.min(point.x),
                    ly: rect.ly.min(point.y),
                    hx: rect.hx.max(point.x),
                    hy: rect.hy.max(point.y),
                },
            );
            let mut anchor = world_to_screen_rect(bounds, world, canvas, zoom, pan);
            if primitive.kind == 1 {
                let half_width = primitive.width as f32 * scale * 0.5;
                if bounds.lx == bounds.hx {
                    anchor.min.x -= half_width;
                    anchor.max.x += half_width;
                }
                if bounds.ly == bounds.hy {
                    anchor.min.y -= half_width;
                    anchor.max.y += half_width;
                }
            }
            let visible = anchor.intersect(canvas);
            if !kind.eligible_in(selected, visible) {
                continue;
            }
            let entry = (index as u32, anchor, visible.area());
            if selected || highlighted.contains(&primitive.entity_id) {
                if priority.len() < LABEL_CANDIDATE_LIMIT {
                    priority.push(entry);
                }
            } else if candidates.len() < LABEL_CANDIDATE_LIMIT {
                candidates.push(entry);
            }
        }
        priority.extend(
            candidates
                .into_iter()
                .take(LABEL_CANDIDATE_LIMIT - priority.len()),
        );
        if priority.is_empty() {
            return;
        }
        let indices = priority.iter().map(|entry| entry.0).collect::<Vec<_>>();
        let positions = priority
            .into_iter()
            .map(|(index, anchor, area)| (index, (anchor, area)))
            .collect::<BTreeMap<_, _>>();
        for label in self.session.render_labels(batch, &indices) {
            let kind = match label.kind {
                0 => ShapeLabelKind::IoPin,
                1 => ShapeLabelKind::Pin,
                2 => ShapeLabelKind::Net,
                3 => ShapeLabelKind::Pdn,
                4 => ShapeLabelKind::Instance,
                _ => continue,
            };
            let text = label.text.trim();
            if text.is_empty() {
                continue;
            }
            let key = match kind {
                ShapeLabelKind::Pin | ShapeLabelKind::Instance => ShapeLabelKey::Owner {
                    owner_type: kind as u8,
                    owner_id: label.owner,
                },
                _ => ShapeLabelKey::Named {
                    kind,
                    text: text.to_owned(),
                },
            };
            let Some(&(anchor_rect, rank_area)) = positions.get(&label.primitive_index) else {
                continue;
            };
            let id = batch.primitives[label.primitive_index as usize].entity_id;
            labels.insert(ShapeLabelCandidate {
                key,
                anchor_rect,
                text: text.to_owned(),
                kind,
                rank_area,
                selected: selected_id == Some(id),
                highlighted: highlighted.contains(&id),
            });
        }
    }

    fn paint_batch(
        &self,
        batch: &RenderBatch,
        painter: &Painter,
        world: Rect32,
        canvas: Rect,
        zoom: f32,
        pan: Vec2,
        visible_layers: &BTreeMap<LayerId, LayerStyle>,
        visible_categories: &[bool; 32],
        search_results: &BTreeSet<u64>,
        clock_tree_roles: &BTreeMap<u64, u8>,
        selected_id: Option<u64>,
        area_selection: &BTreeSet<u64>,
        connected_net: Option<u64>,
    ) -> usize {
        let fallback_layout_style = super::layout_geometry_layer_style();
        let scale = super::world_to_screen_scale(world, canvas, zoom);
        let mut drawn = 0;
        let mut highlights = Vec::new();
        for primitive in &batch.primitives {
            if !category_is_visible(primitive.drawing_category, visible_categories) {
                continue;
            }
            let style = u16::try_from(primitive.layer)
                .ok()
                .and_then(|layer| visible_layers.get(&layer))
                .or_else(|| (primitive.layer == 0).then_some(&fallback_layout_style));
            let Some(style) = style else {
                continue;
            };
            let Some(points) = primitive_points(batch, primitive, world, canvas, zoom, pan) else {
                continue;
            };
            if clock_tree_roles.contains_key(&primitive.entity_id)
                || connected_net == Some(primitive.net)
                || selected_id == Some(primitive.entity_id)
                || area_selection.contains(&primitive.entity_id)
                || search_results.contains(&primitive.entity_id)
            {
                highlights.push((primitive, points, style));
            } else {
                paint_primitive(painter, primitive, &points, style, None, scale);
            }
            drawn += 1;
        }
        // Keep selected geometry above filled layout polygons in the same batch.
        for (primitive, points, style) in highlights {
            if let Some(role) = clock_tree_roles.get(&primitive.entity_id) {
                let color = if *role == 1 {
                    Color32::from_rgb(74, 222, 128)
                } else {
                    Color32::from_rgb(255, 166, 64)
                };
                paint_clock_tree_primitive(painter, primitive, &points, style, color, scale);
            } else {
                let accent = if selected_id != Some(primitive.entity_id)
                    && connected_net == Some(primitive.net)
                {
                    CONNECTED_NET_COLOR
                } else {
                    SELECTED_COLOR
                };
                paint_primitive(painter, primitive, &points, style, Some(accent), scale);
            }
        }
        drawn
    }

    fn paint_overview(
        &self,
        painter: &Painter,
        world: Rect32,
        canvas: Rect,
        zoom: f32,
        pan: Vec2,
        visible_layers: &BTreeMap<LayerId, LayerStyle>,
    ) -> usize {
        let Some(batch) = &self.overview else {
            return 0;
        };
        let fallback_layout_style = super::layout_geometry_layer_style();
        let mut drawn = 0;
        for tile in &batch.tiles {
            let cell_colors =
                composite_overview_cell_colors(tile, visible_layers, fallback_layout_style);
            for row in 0..16_usize {
                let mut column = 0;
                while column < 16 {
                    let Some(color) = cell_colors[row * 16 + column] else {
                        column += 1;
                        continue;
                    };
                    let first_column = column;
                    while column < 16 && cell_colors[row * 16 + column] == Some(color) {
                        column += 1;
                    }
                    let bounds = overview_occupancy_run_bounds(tile, row, first_column, column);
                    let rect = world_to_screen_rect(bounds, world, canvas, zoom, pan);
                    if rect.intersects(canvas) {
                        painter.rect_filled(rect, 0.0, color);
                        drawn += 1;
                    }
                }
            }
        }
        drawn
    }

    fn record_frame(
        &self,
        viewport: Rect32,
        zoom: f32,
        primitive_count: usize,
        preview_primitive_count: usize,
        exact_prefix_primitive_count: usize,
        overview_tile_count: usize,
        geometry_epoch: u64,
        query_ms: Option<f64>,
        started_at: Option<Instant>,
        sidebar_info_panel: Option<SidebarInfoPanel>,
        coordinate_unit: &str,
        reload_status: Option<&str>,
        search_results: &BTreeSet<u64>,
        search_result_ids: &[u64],
        search_text: &str,
        search_mode: &str,
        search_text_has_focus: bool,
        search_text_gained_focus: bool,
        hover_nearest: Option<(u64, u64)>,
    ) {
        let Some(path) = &self.trace_path else {
            return;
        };
        let selection = self.canvas_selection();
        let paint_ms = started_at.map(|at| at.elapsed().as_secs_f64() * 1000.0);
        let selected_detail = self.selected_detail_trace();
        let search_result_bounds: Vec<_> = search_result_ids
            .iter()
            .filter_map(|entity_id| {
                let detail = self.session.entity_detail(*entity_id);
                detail.found.then_some((
                    *entity_id,
                    [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y],
                ))
            })
            .collect();
        let search_bounds = search_result_bounds
            .iter()
            .map(|(_, bounds)| *bounds)
            .reduce(
                |[lx, ly, hx, hy], [other_lx, other_ly, other_hx, other_hy]| {
                    [
                        lx.min(other_lx),
                        ly.min(other_ly),
                        hx.max(other_hx),
                        hy.max(other_hy),
                    ]
                },
            );
        let frame = NativeCanvasFrame {
            design_bounds: [
                self.bounds.lx,
                self.bounds.ly,
                self.bounds.hx,
                self.bounds.hy,
            ],
            dbu_per_micron: self.dbu_per_micron,
            coordinate_unit,
            reload_status,
            viewport: [viewport.lx, viewport.ly, viewport.hx, viewport.hy],
            center: [
                (f64::from(viewport.lx) + f64::from(viewport.hx)) * 0.5,
                (f64::from(viewport.ly) + f64::from(viewport.hy)) * 0.5,
            ],
            zoom,
            primitive_count,
            preview_primitive_count,
            exact_prefix_primitive_count,
            overview_tile_count,
            overview_shape_count: self.overview.as_ref().map(|batch| {
                batch
                    .tiles
                    .iter()
                    .map(|tile| u64::from(tile.shape_count))
                    .sum()
            }),
            overview_level: self.overview_level(),
            geometry_epoch,
            edit_history: {
                let history = self.session.placement_history_stats();
                serde_json::json!({
                    "revision": history.revision,
                    "geometry_epoch": history.geometry_epoch,
                    "undo_transactions": history.undo_transactions,
                    "redo_transactions": history.redo_transactions,
                    "saved_instance_origins": history.saved_instance_origins,
                    "staged_slots": history.staged_slots,
                })
            },
            viewport_cache: (primitive_count > 0).then(|| {
                let stats = self.session.probe_spatial_stats();
                NativeViewportCacheTrace {
                    full_queries: stats.viewport_full_queries,
                    strip_queries: stats.viewport_strip_queries,
                    reuses: stats.viewport_reuses,
                    retained_windows: stats.viewport_retained_windows,
                    retained_candidates: stats.viewport_retained_candidates,
                    retained_candidate_bytes: stats.viewport_retained_candidate_bytes,
                    current: stats.viewport_cache_current,
                    revision: stats.revision,
                }
            }),
            query_ms,
            paint_ms,
            selected: (selection.primary_id != u64::MAX).then_some(selection.primary_id),
            marquee_enabled: self.marquee_enabled,
            marquee_mode: self.marquee.as_ref().map(|marquee| match marquee.mode {
                SelectionMode::Replace => "replace",
                SelectionMode::Add => "add",
                SelectionMode::Toggle => "toggle",
            }),
            marquee_bounds: self.marquee.as_ref().map(|marquee| {
                let rect = marquee.rect();
                [rect.lx, rect.ly, rect.hx, rect.hy]
            }),
            marquee_selected_ids: selection.area_ids.as_slice(),
            highlighted_connected_net: self.highlighted_connected_net,
            connected_net_visible_primitives: self.highlighted_connected_net.map_or(0, |net| {
                let batch = if self.overview.is_some() {
                    self.overview_highlights.as_ref().map(|(_, batch)| batch)
                } else {
                    self.exact.as_ref()
                };
                batch.map_or(0, |batch| {
                    batch
                        .primitives
                        .iter()
                        .filter(|primitive| primitive.net == net)
                        .count()
                })
            }),
            selected_detail,
            selection_panel_open: sidebar_info_panel == Some(SidebarInfoPanel::Selection),
            sidebar_info_panel,
            search_result_count: search_results.len(),
            search_result_ids: search_result_ids.to_vec(),
            search_result_bounds,
            search_bounds,
            search_text: search_text.to_string(),
            search_mode: search_mode.to_string(),
            search_text_has_focus,
            search_text_gained_focus,
            hover_entity_id: hover_nearest.map(|value| value.0),
            hover_distance_squared: hover_nearest.map(|value| value.1),
        };
        let Ok(json) = serde_json::to_vec(&frame) else {
            return;
        };
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = file.write_all(&json);
            let _ = file.write_all(b"\n");
        }
    }

    pub(crate) fn selected_detail_trace(&self) -> Option<NativeCanvasSelectedDetailTrace> {
        let detail = self.selected_detail()?;
        let connectivity = self.selected_connectivity().and_then(Result::ok);
        Some(NativeCanvasSelectedDetailTrace {
            entity_id: detail.entity_id,
            kind: detail.kind,
            layer: detail.layer,
            drawing_category: detail.drawing_category,
            owner_domain: detail.owner_domain,
            owner: detail.owner,
            net: detail.net,
            wire: detail.wire,
            source_path: detail.source_path,
            bounds: [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y],
            owner_name: detail.owner_name.clone(),
            connectivity_endpoint_count: connectivity.map(|value| value.total),
            connectivity_endpoints: connectivity.map(|value| {
                value
                    .endpoints
                    .iter()
                    .map(|endpoint| {
                        [
                            endpoint.net_name.clone(),
                            endpoint.instance_name.clone(),
                            endpoint.pin_name.clone(),
                            endpoint.master_name.clone(),
                        ]
                    })
                    .collect()
            }),
        })
    }
}

fn paint_clock_tree_primitive(
    painter: &Painter,
    primitive: &RenderPrimitive,
    points: &[Pos2],
    style: &LayerStyle,
    color: Color32,
    scale: f32,
) {
    let stroke = Stroke::new(3.0, color);
    match primitive.kind {
        1 if points.len() >= 2 => {
            paint_route(painter, primitive, [points[0], points[1]], stroke, scale);
        }
        2 if points.len() >= 4 => {
            painter.add(Shape::convex_polygon(
                points.to_vec(),
                Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), style.fill_alpha),
                stroke,
            ));
        }
        3 if points.len() >= 3 => {
            let fill =
                Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), style.fill_alpha);
            polygon::paint(painter, points, fill, stroke);
        }
        4 if !points.is_empty() => {
            painter.circle_filled(points[0], 4.0, color);
        }
        _ => {}
    }
}

#[derive(Serialize)]
struct NativeCanvasFrame<'a> {
    design_bounds: [i32; 4],
    dbu_per_micron: Option<u32>,
    coordinate_unit: &'a str,
    reload_status: Option<&'a str>,
    viewport: [i32; 4],
    center: [f64; 2],
    zoom: f32,
    primitive_count: usize,
    preview_primitive_count: usize,
    exact_prefix_primitive_count: usize,
    overview_tile_count: usize,
    overview_shape_count: Option<u64>,
    overview_level: Option<u8>,
    geometry_epoch: u64,
    edit_history: serde_json::Value,
    viewport_cache: Option<NativeViewportCacheTrace>,
    query_ms: Option<f64>,
    paint_ms: Option<f64>,
    selected: Option<u64>,
    marquee_enabled: bool,
    marquee_mode: Option<&'static str>,
    marquee_bounds: Option<[i32; 4]>,
    marquee_selected_ids: &'a [u64],
    highlighted_connected_net: Option<u64>,
    connected_net_visible_primitives: usize,
    selected_detail: Option<NativeCanvasSelectedDetailTrace>,
    selection_panel_open: bool,
    sidebar_info_panel: Option<SidebarInfoPanel>,
    search_result_count: usize,
    search_result_ids: Vec<u64>,
    search_result_bounds: Vec<(u64, [i32; 4])>,
    search_bounds: Option<[i32; 4]>,
    search_text: String,
    search_mode: String,
    search_text_has_focus: bool,
    search_text_gained_focus: bool,
    hover_entity_id: Option<u64>,
    hover_distance_squared: Option<u64>,
}

#[derive(Serialize)]
struct NativeViewportCacheTrace {
    full_queries: u64,
    strip_queries: u64,
    reuses: u64,
    retained_windows: u64,
    retained_candidates: u64,
    retained_candidate_bytes: u64,
    current: bool,
    revision: u64,
}

#[derive(Serialize)]
pub(crate) struct NativeCanvasSelectedDetailTrace {
    entity_id: u64,
    kind: u8,
    layer: u64,
    drawing_category: u8,
    owner_domain: u8,
    owner: u64,
    net: u64,
    wire: u64,
    source_path: u32,
    bounds: [i32; 4],
    owner_name: String,
    connectivity_endpoint_count: Option<u64>,
    connectivity_endpoints: Option<Vec<[String; 4]>>,
}

fn category_is_visible(category: u8, visibility: &[bool; 32]) -> bool {
    category >= 31 || visibility[usize::from(category)]
}

fn exact_layer_ids(visible_layers: &BTreeMap<LayerId, LayerStyle>) -> Vec<u64> {
    let mut layers = vec![0];
    layers.extend(
        visible_layers
            .keys()
            .map(|&layer| u64::from(layer))
            .filter(|&layer| layer != 0),
    );
    layers
}

fn exact_viewport_key(
    viewport: Rect32,
    layers: &BTreeMap<LayerId, LayerStyle>,
    categories: &[bool; 32],
) -> ExactViewportKey {
    (
        [viewport.lx, viewport.ly, viewport.hx, viewport.hy],
        exact_layer_ids(layers),
        category_visibility_mask(categories),
    )
}

fn category_visibility_mask(visibility: &[bool; 32]) -> u32 {
    visibility
        .iter()
        .enumerate()
        .fold(1 << 31, |mask, (category, visible)| {
            if *visible {
                mask | (1 << category)
            } else {
                mask
            }
        })
}

fn overview_occupancy_run_bounds(
    tile: &chip_view_backend::OverviewTile,
    row: usize,
    first_column: usize,
    end_column: usize,
) -> Rect32 {
    let width = i64::from(tile.ur_x) - i64::from(tile.ll_x);
    let height = i64::from(tile.ur_y) - i64::from(tile.ll_y);
    Rect32 {
        lx: (i64::from(tile.ll_x) + width * first_column as i64 / 16) as i32,
        ly: (i64::from(tile.ll_y) + height * row as i64 / 16) as i32,
        hx: (i64::from(tile.ll_x) + width * end_column as i64 / 16) as i32,
        hy: (i64::from(tile.ll_y) + height * (row as i64 + 1) / 16) as i32,
    }
}

fn composite_overview_cell_colors(
    tile: &chip_view_backend::OverviewTile,
    visible_layers: &BTreeMap<LayerId, LayerStyle>,
    fallback_layout_style: LayerStyle,
) -> [Option<Color32>; 256] {
    let mut cells = [[0.0_f32; 4]; 256];
    // CXX supplies the layer summaries in ascending layer ID order.
    for layer in &tile.layers {
        let style = u16::try_from(layer.layer)
            .ok()
            .and_then(|id| visible_layers.get(&id).copied())
            .or_else(|| (layer.layer == 0).then_some(fallback_layout_style));
        let Some(style) = style else { continue };
        let [r, g, b, a] = super::gpu_overview::overview_tile_rgba(style, layer.shape_count);
        let alpha = f32::from(a) / 255.0;
        let top = [
            f32::from(r) * alpha,
            f32::from(g) * alpha,
            f32::from(b) * alpha,
            f32::from(a),
        ];
        for (word_index, word) in layer.occupancy.iter().enumerate() {
            let mut occupied = *word;
            while occupied != 0 {
                let bit = occupied.trailing_zeros() as usize;
                for (under, over) in cells[word_index * 64 + bit].iter_mut().zip(top) {
                    *under = over + *under * (1.0 - alpha);
                }
                occupied &= occupied - 1;
            }
        }
    }
    cells.map(|color| {
        let [r, g, b, a] = color.map(|channel| channel.round() as u8);
        (a != 0).then(|| Color32::from_rgba_premultiplied(r, g, b, a))
    })
}

fn append_exact_chunk(prefix: &mut RenderBatch, mut layer: RenderBatch) {
    debug_assert_eq!(prefix.geometry_epoch, layer.geometry_epoch);
    let first_vertex = prefix.vertices.len() as u32;
    for primitive in &mut layer.primitives {
        primitive.first_vertex += first_vertex;
    }
    prefix.vertices.append(&mut layer.vertices);
    prefix.primitives.append(&mut layer.primitives);
}

fn query_exact_viewport(
    session: &BackendSession,
    rect: &QueryRect,
    layers: &[u64],
    category_mask: u32,
    cancellation: &ViewportCancellation,
) -> Option<RenderBatch> {
    session
        .query_exact_viewport(
            rect,
            layers,
            category_mask,
            EXACT_VIEW_VERTEX_LIMIT,
            cancellation,
        )
        .unwrap_or_else(|error| {
            log::warn!("Failed to query the exact viewport: {error}");
            None
        })
        .filter(within_exact_vertex_budget)
}

fn within_exact_vertex_budget(batch: &RenderBatch) -> bool {
    let marker_vertices = batch
        .primitives
        .iter()
        .filter(|primitive| primitive.kind == 4)
        .count()
        .saturating_mul(16);
    batch.vertices.len().saturating_add(marker_vertices) <= EXACT_VIEW_VERTEX_LIMIT
}

fn primitive_points(
    batch: &RenderBatch,
    primitive: &RenderPrimitive,
    world: Rect32,
    canvas: Rect,
    zoom: f32,
    pan: Vec2,
) -> Option<Vec<Pos2>> {
    let first = primitive.first_vertex as usize;
    let end = first.checked_add(primitive.vertex_count as usize)?;
    batch.vertices.get(first..end).map(|vertices| {
        vertices
            .iter()
            .map(|point| screen_point(*point, world, canvas, zoom, pan))
            .collect()
    })
}

fn screen_point(point: RenderVertex, world: Rect32, canvas: Rect, zoom: f32, pan: Vec2) -> Pos2 {
    world_to_screen_point(
        Point32 {
            x: point.x,
            y: point.y,
        },
        world,
        canvas,
        zoom,
        pan,
    )
}

fn paint_primitive(
    painter: &Painter,
    primitive: &RenderPrimitive,
    points: &[Pos2],
    style: &LayerStyle,
    highlight: Option<Color32>,
    scale: f32,
) {
    if primitive.kind == 2 && points.len() >= 4 && highlight.is_none() {
        rectangle_style::paint(
            painter,
            primitive,
            Rect::from_two_pos(points[0], points[2]),
            *style,
        );
        return;
    }
    let stroke = match highlight {
        Some(accent) => Stroke::new(2.0, accent),
        None => Stroke::new(
            f32::from(style.line_width_px.max(1)),
            color(style.frame_rgba),
        ),
    };
    let fill = highlight.map_or_else(
        || color(style.rgba),
        |accent| {
            Color32::from_rgba_unmultiplied(accent.r(), accent.g(), accent.b(), style.fill_alpha)
        },
    );
    match primitive.kind {
        1 if points.len() >= 2 => {
            paint_route(painter, primitive, [points[0], points[1]], stroke, scale);
        }
        2 if points.len() >= 4 => {
            painter.add(Shape::convex_polygon(points.to_vec(), fill, stroke));
        }
        3 if points.len() >= 3 => polygon::paint(painter, points, fill, stroke),
        4 if !points.is_empty() => {
            painter.circle_filled(points[0], 2.5, stroke.color);
        }
        _ => {}
    }
}

fn paint_route(
    painter: &Painter,
    primitive: &RenderPrimitive,
    [begin, end]: [Pos2; 2],
    mut stroke: Stroke,
    scale: f32,
) {
    if primitive.width != 0 {
        stroke.width = stroke
            .width
            .max(super::MIN_SHAPE_SCREEN_SIZE)
            .max(primitive.width.unsigned_abs() as f32 * scale);
    }
    if begin == end {
        painter.rect_filled(
            Rect::from_center_size(begin, Vec2::splat(stroke.width)),
            0.0,
            stroke.color,
        );
        return;
    }
    let direction = (end - begin).normalized();
    let begin = begin - direction * (primitive.begin_cap * f64::from(scale)) as f32;
    let end = end + direction * (primitive.end_cap * f64::from(scale)) as f32;
    painter.line_segment([begin, end], stroke);
}

fn color(rgba: [u8; 4]) -> Color32 {
    Color32::from_rgba_unmultiplied(rgba[0], rgba[1], rgba[2], rgba[3])
}

#[cfg(test)]
#[test]
fn native_exact_canvas_scales_route_width_with_zoom() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../crates/chip-view-backend/tests/fixtures");
    let scene = NativeCanvasScene::open(NativeCanvasSource::LefDef {
        lefs: vec![fixture.join("placed_pin.lef")],
        def: fixture.join("bus_search.def"),
    })
    .unwrap();
    let layer = scene
        .session
        .layer_catalog()
        .unwrap()
        .into_iter()
        .find(|layer| layer.name == "M1")
        .unwrap();
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 10_000,
        hy: 10_000,
    };
    let bounds = QueryRect {
        ll_x: 600,
        ll_y: 990,
        ur_x: 2200,
        ur_y: 1010,
    };
    let mut geometry = scene.session.query_render(&bounds, &[layer.id]);
    geometry.primitives.retain(|primitive| primitive.kind == 1);
    let expected_width = geometry.primitives[0].width as f32 * 0.1;
    assert!(expected_width > 2.0);
    let mut style = LayerStyle::default_for_layer(layer.id as u16, chip_display::ColorTheme::Vivid);
    style.line_width_px = 1;
    let layers = BTreeMap::from([(layer.id as u16, style)]);
    let canvas = Rect::from_min_size(Pos2::ZERO, Vec2::splat(1000.0));
    let ctx = eframe::egui::Context::default();
    let render = |zoom| {
        let out = ctx.run(Default::default(), |ctx| {
            scene.paint_batch(
                &geometry,
                &ctx.layer_painter(eframe::egui::LayerId::background()),
                world,
                canvas,
                zoom,
                Vec2::ZERO,
                &layers,
                &[true; 32],
                &BTreeSet::new(),
                &BTreeMap::new(),
                None,
                &BTreeSet::new(),
                None,
            );
        });
        out.shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::LineSegment { points, stroke } => Some((*points, stroke.width)),
                _ => None,
            })
            .unwrap()
    };
    let (points, width) = render(1.0);
    assert_eq!(width, expected_width);
    assert_eq!(render(2.0).1, 2.0 * expected_width);
    let centerline = primitive_points(
        &geometry,
        &geometry.primitives[0],
        world,
        canvas,
        1.0,
        Vec2::ZERO,
    )
    .unwrap();
    assert_eq!(points[0].x, centerline[0].x - expected_width / 2.0);
    assert_eq!(points[1].x, centerline[1].x + expected_width / 2.0);
}

#[cfg(test)]
#[test]
fn native_exact_canvas_preserves_concave_polygon_notch() {
    let points = [
        Pos2::new(10.0, 10.0),
        Pos2::new(40.0, 10.0),
        Pos2::new(40.0, 20.0),
        Pos2::new(20.0, 20.0),
        Pos2::new(20.0, 40.0),
        Pos2::new(10.0, 40.0),
    ];
    let mut reversed = points.to_vec();
    reversed.reverse();
    let primitive = RenderPrimitive {
        entity_id: 0,
        layer: 0,
        owner_domain: 0,
        owner: 0,
        net: 0,
        wire: 0,
        source_path: 0,
        drawing_category: 0,
        kind: 3,
        first_vertex: 0,
        vertex_count: 6,
        width: 0,
        flags: 0,
        begin_cap: 0.0,
        end_cap: 0.0,
    };
    let style = LayerStyle::default_for_layer(1, chip_display::ColorTheme::Vivid);
    let ctx = eframe::egui::Context::default();
    for outline in [&points[..], reversed.as_slice()] {
        let output = ctx.run(Default::default(), |ctx| {
            paint_primitive(
                &ctx.layer_painter(eframe::egui::LayerId::background()),
                &primitive,
                outline,
                &style,
                Some(SELECTED_COLOR),
                1.0,
            );
        });
        let fill = output
            .shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Mesh(mesh) => Some(mesh),
                _ => None,
            })
            .expect("a concave outline needs a triangle mesh");
        let covered_area: f32 = fill
            .indices
            .chunks_exact(3)
            .map(|face| {
                let a = fill.vertices[face[0] as usize].pos;
                let b = fill.vertices[face[1] as usize].pos;
                let c = fill.vertices[face[2] as usize].pos;
                ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)).abs() * 0.5
            })
            .sum();
        assert_eq!(covered_area, 500.0, "the 20 × 20 notch stays clear");
    }
}

#[cfg(test)]
#[test]
fn native_exact_canvas_hollow_rect_draws_only_its_frame() {
    let primitive = RenderPrimitive {
        entity_id: 0,
        layer: 1,
        owner_domain: 0,
        owner: 0,
        net: 0,
        wire: 0,
        source_path: 0,
        drawing_category: 31,
        kind: 2,
        first_vertex: 0,
        vertex_count: 4,
        width: 0,
        flags: 0,
        begin_cap: 0.0,
        end_cap: 0.0,
    };
    let points = [
        Pos2::new(10.0, 30.0),
        Pos2::new(30.0, 30.0),
        Pos2::new(30.0, 10.0),
        Pos2::new(10.0, 10.0),
    ];
    let mut style = LayerStyle::default_for_layer(1, chip_display::ColorTheme::Vivid);
    style.fill_pattern = chip_display::FillPattern::Hollow;
    style.rgba = [255, 0, 0, 255];
    let ctx = eframe::egui::Context::default();
    let output = ctx.run(Default::default(), |ctx| {
        paint_primitive(
            &ctx.layer_painter(eframe::egui::LayerId::background()),
            &primitive,
            &points,
            &style,
            None,
            1.0,
        );
    });
    assert!(output.shapes.iter().any(|shape| matches!(
        &shape.shape,
        Shape::Rect(rect) if rect.fill == Color32::TRANSPARENT && rect.stroke.width > 0.0
    )));
}

#[cfg(test)]
#[test]
fn native_overview_preserves_selected_route_highlight() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../crates/chip-view-backend/tests/fixtures");
    let mut scene = NativeCanvasScene::open(NativeCanvasSource::LefDef {
        def: fixtures.join("bus_search.def"),
        lefs: vec![fixtures.join("placed_pin.lef")],
    })
    .unwrap();
    let m1 = scene
        .session
        .layer_catalog()
        .unwrap()
        .into_iter()
        .find(|layer| layer.name == "M1")
        .unwrap()
        .id as LayerId;
    let style = LayerStyle::default_for_layer(m1, chip_display::ColorTheme::Vivid);
    let layers = BTreeMap::from([(m1, style)]);
    let enabled = [true; 32];
    scene.select_at(Point32 { x: 1500, y: 1000 }, 0, &[m1], &enabled);
    assert!(scene.selected_detail().is_some());
    let world = scene.bounds();
    let canvas = Rect::from_min_size(Pos2::ZERO, Vec2::splat(400.0));
    let ctx = eframe::egui::Context::default();
    let draw = |scene: &mut NativeCanvasScene, categories: &[bool; 32], color: Color32| {
        let output = ctx.run(Default::default(), |ctx| {
            scene.paint(
                &ctx.layer_painter(eframe::egui::LayerId::background()),
                world,
                canvas,
                0.5,
                Vec2::ZERO,
                world,
                &layers,
                categories,
                &BTreeSet::new(),
                &[],
                &BTreeMap::new(),
                "",
                "",
                false,
                false,
                None,
                None,
                "DBU",
                None,
                true,
                false,
                0,
                None,
            );
        });
        output.shapes.iter().any(|shape| {
            matches!(
                &shape.shape, Shape::LineSegment { stroke, .. } if stroke.color == color
            )
        })
    };
    assert!(draw(&mut scene, &enabled, SELECTED_COLOR));
    let mut hidden = enabled;
    hidden[4] = false;
    assert!(!draw(&mut scene, &hidden, SELECTED_COLOR));
    let net = scene.selected_detail().unwrap().net;
    scene.clear_selection();
    scene.toggle_connected_net(net);
    assert!(draw(&mut scene, &enabled, CONNECTED_NET_COLOR));
    assert!(!draw(&mut scene, &hidden, CONNECTED_NET_COLOR));
}

#[cfg(test)]
mod overview_occupancy_tests {
    use super::*;

    #[test]
    fn overview_composites_visible_layer_colors_once_per_occupied_cell() {
        let mut lower_occupancy = [0; 4];
        let mut upper_occupancy = [0; 4];
        for cell in [0, 1, 2] {
            lower_occupancy[cell / 64] |= 1 << (cell % 64);
        }
        for cell in [1, 2, 3] {
            upper_occupancy[cell / 64] |= 1 << (cell % 64);
        }
        let make_layer = |layer, shape_count, occupancy| chip_view_backend::OverviewLayer {
            layer,
            shape_count,
            ll_x: 0,
            ll_y: 0,
            ur_x: 100,
            ur_y: 100,
            occupancy,
        };
        let tile = chip_view_backend::OverviewTile {
            level: 0,
            ll_x: 0,
            ll_y: 0,
            ur_x: 1600,
            ur_y: 1600,
            occupied_ll_x: 0,
            occupied_ll_y: 0,
            occupied_ur_x: 100,
            occupied_ur_y: 100,
            shape_count: 2,
            covered_area: 0,
            occupancy: [0; 4],
            layers: vec![
                make_layer(1, 100, [1 << 10, 0, 0, 0]),
                make_layer(2, 100, [1 << 11, 0, 0, 0]),
                make_layer(3, 5, lower_occupancy),
                make_layer(7, 2, upper_occupancy),
                make_layer(8, 100, [1 << 12, 0, 0, 0]),
                make_layer(9, 1, [1 << 13, 0, 0, 0]),
                make_layer(10, 100, [1 << 14, 0, 0, 0]),
            ],
            geometry_epoch: 0,
        };
        let mut visible = BTreeMap::from([
            (
                3,
                LayerStyle {
                    rgba: [240, 30, 20, 255],
                    ..LayerStyle::default_for_layer(3, chip_display::ColorTheme::Vivid)
                },
            ),
            (
                7,
                LayerStyle {
                    rgba: [20, 40, 240, 255],
                    ..LayerStyle::default_for_layer(7, chip_display::ColorTheme::Vivid)
                },
            ),
        ]);
        for id in [1, 2, 8, 9] {
            visible.insert(
                id,
                LayerStyle::default_for_layer(id, chip_display::ColorTheme::Vivid),
            );
        }
        let colors = composite_overview_cell_colors(
            &tile,
            &visible,
            LayerStyle::default_for_layer(0, chip_display::ColorTheme::Vivid),
        );

        assert!(colors[13].is_some(), "sparse visible layer is retained");
        assert!(colors[14].is_none(), "hidden layer is excluded");
        let lower = colors[0].unwrap().to_array();
        let upper = colors[3].unwrap().to_array();
        let overlap = colors[1].unwrap().to_array();
        assert!(lower[0] > lower[2], "{lower:?}");
        assert!(upper[2] > upper[0], "{upper:?}");
        assert!(overlap[0] > 20 && overlap[2] > 20, "{overlap:?}");
        assert_eq!(lower[3], 114);
        assert_eq!(upper[3], 107);
        assert_eq!(overlap[3], 173);
        assert!(overlap[2] > overlap[0], "higher layer is painted on top");
    }
}
