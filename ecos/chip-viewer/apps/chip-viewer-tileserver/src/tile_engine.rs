use crate::{
    cache::{CachedTile, TileCache},
    raster::RgbaCanvas,
    snapshot_pool::{Fingerprint, SnapshotEntry, SnapshotPool},
    visibility::{detail_mode, ALL_VIS_MASK, DEFAULT_VIS_MASK},
    ApiError,
};
use chip_display::{ColorTheme, FillPattern, LayerStyle};
use chip_render::geometry2d::GeometryPass;
use chip_view_db::{LayerSummary, QueryPrefixLimits, ResolvedPrimitive, ShapeGeometry};
use chipgeom_format::{OwnerType, Point32, Rect32};
use emath::{pos2, vec2, Rect};
use std::{path::Path, sync::Arc};

pub const TILE_SIZE: u32 = 512;
pub(crate) const LARGE_LAYER: usize = 32_768;
pub(crate) const LAYOUT_GEOMETRY_LAYER: u16 = 0;
const LAYOUT_GEOMETRY_RGB: [u8; 3] = [148, 148, 148];
const LAYOUT_GEOMETRY_MAX_FILL_ALPHA: u8 = 48;
const LAYOUT_GEOMETRY_MAX_FRAME_ALPHA: u8 = 128;
const RENDER_VERSION: u32 = 4;
const MAX_VIEW_RECORDS: usize = 65_536;
const EXACT_RESULTS: usize = 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TileQuality {
    Lod,
    Exact,
    Preview,
}

impl TileQuality {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lod => "lod",
            Self::Exact => "exact",
            Self::Preview => "preview",
        }
    }
}

#[derive(Debug)]
pub struct TileResult {
    pub png: Vec<u8>,
    pub quality: TileQuality,
    pub layer_ready: bool,
}

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
pub struct TileAddress {
    z: u8,
    x: u32,
    y: u32,
}

impl TileAddress {
    pub fn new(z: u8, x: u32, y: u32) -> Result<Self, ApiError> {
        if z > 20 || x >= 1 << z || y >= 1 << z {
            return Err(ApiError::bad("tile coordinates are outside the zoom grid"));
        }
        Ok(Self { z, x, y })
    }
}

#[derive(Hash)]
pub(crate) struct TileKey {
    render_version: u32,
    fingerprint: Fingerprint,
    theme: ColorTheme,
    layer: u16,
    address: TileAddress,
    visibility_mask: u32,
    legacy_visibility: bool,
}

#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct WorldBounds {
    pub lx: f64,
    pub ly: f64,
    pub hx: f64,
    pub hy: f64,
}

impl WorldBounds {
    pub fn from_snapshot(entry: &SnapshotEntry) -> Self {
        let bounds = entry
            .stats
            .die_bbox
            .or(entry.stats.bbox)
            .unwrap_or_default();
        let [lx, ly, hx, hy] = [bounds.lx, bounds.ly, bounds.hx, bounds.hy].map(f64::from);
        let half_span = ((hx - lx).max(hy - ly).max(1.0) * 1.02 / 2.0).ceil();
        let center_x = (lx + hx) / 2.0;
        let center_y = (ly + hy) / 2.0;
        Self {
            lx: center_x - half_span,
            ly: center_y - half_span,
            hx: center_x + half_span,
            hy: center_y + half_span,
        }
    }

    pub fn max_zoom(self) -> u8 {
        (self.span() / f64::from(TILE_SIZE))
            .log2()
            .ceil()
            .clamp(6.0, 18.0) as u8
    }

    fn span(self) -> f64 {
        self.hx - self.lx
    }

    pub fn tile(self, address: TileAddress) -> Self {
        let span = self.span() / f64::from(1u32 << address.z);
        let lx = self.lx + f64::from(address.x) * span;
        let hy = self.hy - f64::from(address.y) * span;
        Self {
            lx,
            ly: hy - span,
            hx: lx + span,
            hy,
        }
    }

    fn query_bbox(self) -> Rect32 {
        Rect32 {
            lx: self.lx.floor() as i32,
            ly: self.ly.floor() as i32,
            hx: self.hx.ceil() as i32,
            hy: self.hy.ceil() as i32,
        }
    }

    fn project_rect(self, bbox: Rect32) -> Rect {
        let scale = f64::from(TILE_SIZE) / self.span();
        Rect::from_min_max(
            pos2(
                ((f64::from(bbox.lx) - self.lx) * scale) as f32,
                ((self.hy - f64::from(bbox.hy)) * scale) as f32,
            ),
            pos2(
                ((f64::from(bbox.hx) - self.lx) * scale) as f32,
                ((self.hy - f64::from(bbox.ly)) * scale) as f32,
            ),
        )
    }
}

pub struct TileEngine {
    cache: TileCache,
}

impl TileEngine {
    pub fn new(max_bytes: usize, disk: Option<&Path>) -> std::io::Result<Self> {
        Ok(Self {
            cache: TileCache::new(max_bytes, disk)?,
        })
    }

    pub fn cached_tiles(&self) -> usize {
        self.cache.len()
    }

    pub fn render(
        &self,
        pool: &SnapshotPool,
        entry: &Arc<SnapshotEntry>,
        theme: ColorTheme,
        layer: u16,
        address: TileAddress,
    ) -> Result<TileResult, ApiError> {
        self.render_with_visibility(pool, entry, theme, layer, address, None)
    }

    pub fn render_with_visibility(
        &self,
        pool: &SnapshotPool,
        entry: &Arc<SnapshotEntry>,
        theme: ColorTheme,
        layer: u16,
        address: TileAddress,
        vis: Option<u32>,
    ) -> Result<TileResult, ApiError> {
        let visibility_mask = vis.unwrap_or(DEFAULT_VIS_MASK) & ALL_VIS_MASK;
        // Omitted masks keep the original zoom-dependent context layers.
        let legacy_visibility = vis.is_none();
        let vis = vis.map(|_| visibility_mask);
        let allow_overview =
            legacy_visibility || entry.visibility.allows_overview(layer, visibility_mask);
        let (position, summary) = entry
            .layer(layer)
            .ok_or_else(|| ApiError::new(404, "layer not found"))?;
        let key = TileKey {
            render_version: RENDER_VERSION,
            fingerprint: entry.fingerprint.clone(),
            theme,
            layer,
            address,
            visibility_mask,
            legacy_visibility,
        };
        if let Some(tile) = self.cache.get(&key) {
            return Ok(TileResult {
                png: tile.png.clone(),
                quality: tile.quality,
                layer_ready: entry.is_layer_spatial_ready(layer),
            });
        }
        let world = WorldBounds::from_snapshot(entry);
        let tile = world.tile(address);
        // GeometryPass can expand subpixel geometry by up to two pixels.
        let margin = tile.span() * 2.0 / f64::from(TILE_SIZE);
        let bbox = WorldBounds {
            lx: tile.lx - margin,
            ly: tile.ly - margin,
            hx: tile.hx + margin,
            hy: tile.hy + margin,
        }
        .query_bbox();
        let zero_lod_pixels = 4096.0 * f64::from(TILE_SIZE) / tile.span();
        let large_layer = summary.shape_count > LARGE_LAYER;
        let prefer_lod = allow_overview
            && large_layer
            && (zero_lod_pixels < 16.0
                || (summary.shape_count > EXACT_RESULTS && tile.span() > world.span() / 4.0));
        let lod = (16.0 / zero_lod_pixels).log2().ceil().clamp(0.0, 3.0) as u8;
        let style = layer_style(position, summary, theme);
        let make_canvas = || {
            RgbaCanvas::new(TILE_SIZE, TILE_SIZE)
                .with_pattern_origin(address.x * TILE_SIZE, address.y * TILE_SIZE)
        };
        let mut canvas = make_canvas();
        let mut layer_ready = entry.is_layer_spatial_ready(layer);
        let mut quality = TileQuality::Exact;

        if allow_overview && (prefer_lod || !layer_ready && large_layer) {
            pool.trigger_view_prewarm(entry);
        }
        let mode = detail_mode(vis);
        let visible = |p: &ResolvedPrimitive| {
            vis.map_or_else(
                || is_visible_in_tile(Some(p.owner_type), address.z),
                |mask| entry.visibility.allows_primitive(&entry.db, p, mask),
            )
        };
        let overview =
            prefer_lod.then(|| draw_overview(&mut canvas, entry, tile, layer, lod, &style));
        if overview == Some(Overview::Complete) {
            quality = TileQuality::Lod;
        } else if legacy_visibility || entry.visibility.has_visible_shapes(layer, visibility_mask) {
            // A cold overview must not force a full wire index build, even if a
            // detailed request has already warmed the spatial index independently.
            let cold_view = overview == Some(Overview::Cold);
            if !layer_ready && !cold_view {
                if large_layer {
                    pool.trigger_layer_spatial_prewarm(entry, layer);
                } else {
                    entry.db.prewarm_layer_spatial_index(layer);
                    layer_ready = entry.is_layer_spatial_ready(layer);
                }
            }
            let exact = if layer_ready && !cold_view && !canvas.exhausted() {
                entry.db.try_query_layer_primitives_prefix(
                    layer,
                    bbox,
                    mode,
                    QueryPrefixLimits {
                        max_results: EXACT_RESULTS,
                        max_candidates: 120_000,
                    },
                    visible,
                )
            } else {
                None
            };
            if let Some(primitives) = exact {
                if overview == Some(Overview::Partial) {
                    canvas = make_canvas();
                }
                draw_primitives(&mut canvas, tile, &style, primitives);
            } else {
                if allow_overview && large_layer && overview.is_none() {
                    draw_overview(&mut canvas, entry, tile, layer, lod, &style);
                }
                if canvas.exhausted() {
                    canvas = make_canvas();
                }
                let budget = if layer_ready { 24_000 } else { 16_000 };
                let sample = entry
                    .db
                    .query_layer_primitives_sample(layer, bbox, mode, budget);
                draw_primitives(
                    &mut canvas,
                    tile,
                    &style,
                    sample.into_iter().filter(visible),
                );
                quality = TileQuality::Preview;
            }
        }
        if canvas.exhausted() {
            quality = TileQuality::Preview;
        }
        let png = canvas.encode_png().map_err(|_| ApiError::internal())?;
        if quality != TileQuality::Preview {
            self.cache.insert(
                &key,
                Arc::new(CachedTile {
                    png: png.clone(),
                    quality,
                }),
            );
        }
        Ok(TileResult {
            png,
            quality,
            layer_ready,
        })
    }
}

pub(crate) fn layer_style(position: usize, layer: &LayerSummary, theme: ColorTheme) -> LayerStyle {
    LayerStyle::default_for_metadata_with_type(
        layer.layer_id,
        &layer.name,
        &layer.layer_type,
        position,
        theme,
    )
}

pub(crate) fn is_grid_owner(owner_type: Option<OwnerType>) -> bool {
    matches!(
        owner_type,
        Some(OwnerType::TrackGrid | OwnerType::GCellGrid)
    )
}

fn is_visible_in_tile(owner_type: Option<OwnerType>, zoom: u8) -> bool {
    !is_grid_owner(owner_type)
        && (zoom >= 2 || !matches!(owner_type, Some(OwnerType::Row | OwnerType::Obs)))
}

fn owner_texture_style(
    mut style: LayerStyle,
    fill_alpha: u8,
    frame_alpha: u8,
    fill_pattern: FillPattern,
    line_width_px: u8,
) -> LayerStyle {
    style.rgba[3] = fill_alpha;
    style.frame_rgba[3] = frame_alpha;
    style.fill_alpha = fill_alpha;
    style.frame_alpha = frame_alpha;
    style.fill_pattern = fill_pattern;
    style.line_width_px = line_width_px;
    style
}

fn style_for_shape(style: LayerStyle, owner_type: Option<OwnerType>) -> LayerStyle {
    let mut style = match owner_type {
        Some(OwnerType::Die | OwnerType::Core | OwnerType::Row) => {
            let mut style = if owner_type == Some(OwnerType::Row) {
                owner_texture_style(style, 0, 46, FillPattern::Hollow, 1)
            } else {
                owner_texture_style(style, 0, 170, FillPattern::Hollow, 2)
            };
            let [r, g, b, _] = style.rgba;
            style.frame_rgba = [r, g, b, style.frame_alpha];
            style
        }
        Some(OwnerType::Obs) => owner_texture_style(style, 52, 190, FillPattern::CrossHatch, 1),
        Some(OwnerType::Via) => owner_texture_style(style, 48, 220, FillPattern::XMark, 1),
        Some(OwnerType::PinPortShape | OwnerType::InstancePinPortShape) => {
            owner_texture_style(style, 64, 215, FillPattern::Grid, 2)
        }
        Some(OwnerType::IoPinPortShape) => LayerStyle {
            rgba: [245, 190, 32, 104],
            frame_rgba: [255, 222, 89, 232],
            fill_alpha: 104,
            frame_alpha: 232,
            fill_pattern: FillPattern::CrossHatch,
            line_width_px: 2,
            ..style
        },
        Some(OwnerType::NetWireSegment) => {
            let fill_alpha = style.fill_alpha.max(56);
            let frame_alpha = style.frame_alpha.max(210);
            let line_width_px = style.line_width_px;
            owner_texture_style(
                style,
                fill_alpha,
                frame_alpha,
                FillPattern::DiagonalHatch,
                line_width_px,
            )
        }
        Some(OwnerType::SpecialWireSegment) => {
            owner_texture_style(style, 76, 235, FillPattern::Grid, 2)
        }
        Some(OwnerType::InstanceBBox) => owner_texture_style(style, 64, 172, FillPattern::Solid, 1),
        Some(OwnerType::Blockage) => {
            owner_texture_style(style, 66, 220, FillPattern::CrossHatch, 1)
        }
        Some(OwnerType::Fill) => owner_texture_style(style, 42, 150, FillPattern::SparseDots, 1),
        Some(OwnerType::Region) => {
            owner_texture_style(style, 36, 180, FillPattern::VerticalHatch, 1)
        }
        Some(OwnerType::Slot) => {
            owner_texture_style(style, 48, 190, FillPattern::HorizontalHatch, 1)
        }
        _ => style,
    };
    if style.layer_id == LAYOUT_GEOMETRY_LAYER {
        let [r, g, b] = LAYOUT_GEOMETRY_RGB;
        style.fill_alpha = style.fill_alpha.min(LAYOUT_GEOMETRY_MAX_FILL_ALPHA);
        style.frame_alpha = style.frame_alpha.min(LAYOUT_GEOMETRY_MAX_FRAME_ALPHA);
        style.rgba = [r, g, b, style.fill_alpha];
        style.frame_rgba = [r, g, b, style.frame_alpha];
    }
    if owner_type == Some(OwnerType::InstanceHalo) {
        style = LayerStyle {
            rgba: [255, 140, 0, 38],
            frame_rgba: [255, 140, 0, 156],
            fill_alpha: 38,
            frame_alpha: 156,
            fill_pattern: FillPattern::HorizontalHatch,
            line_width_px: 1,
            ..style
        };
    }
    style
}

#[derive(PartialEq, Eq)]
enum Overview {
    Cold,
    Empty,
    Partial,
    Complete,
}

fn draw_overview(
    canvas: &mut RgbaCanvas,
    entry: &SnapshotEntry,
    tile: WorldBounds,
    layer: u16,
    preferred: u8,
    style: &LayerStyle,
) -> Overview {
    let bbox = tile.query_bbox();
    let db = &entry.db;
    let mut nearby = match db.try_query_view_tiles(preferred, layer, bbox) {
        Some(tiles) => tiles,
        None if db.snapshot().is_instanced() => return Overview::Cold,
        None => db.query_view_tiles(preferred, layer, bbox),
    };
    for lod in (0..=3).rev().filter(|&lod| lod != preferred) {
        if !nearby.is_empty() {
            break;
        }
        nearby = db.query_view_tiles(lod, layer, bbox);
    }
    if nearby.is_empty() {
        return Overview::Empty;
    }
    let count = nearby.len();
    let stride = count.div_ceil(MAX_VIEW_RECORDS).max(1);
    for record in nearby.into_iter().step_by(stride) {
        canvas.overview(
            tile.project_rect(record.bbox),
            style.rgba,
            record.shape_count,
        );
        if canvas.exhausted() {
            return Overview::Partial;
        }
    }
    if count > MAX_VIEW_RECORDS {
        Overview::Partial
    } else {
        Overview::Complete
    }
}

fn draw_primitives(
    canvas: &mut RgbaCanvas,
    tile: WorldBounds,
    style: &LayerStyle,
    primitives: impl IntoIterator<Item = ResolvedPrimitive>,
) {
    // Rebase integer geometry before GeometryPass converts to f32 so high-zoom
    // tiles retain DBU precision even far from the design's origin.
    let cx = (tile.lx + tile.hx) / 2.0;
    let cy = (tile.ly + tile.hy) / 2.0;
    let origin = Point32 {
        x: cx.round() as i32,
        y: cy.round() as i32,
    };
    let half_span = (tile.span() / 2.0).ceil() as i32;
    let half_span = half_span.max(1);
    let scale = f64::from(TILE_SIZE) / tile.span();
    let pass = GeometryPass::new(
        Rect32 {
            lx: -half_span,
            ly: -half_span,
            hx: half_span,
            hy: half_span,
        },
        Rect::from_min_size(pos2(0.0, 0.0), vec2(TILE_SIZE as f32, TILE_SIZE as f32)),
        (f64::from(half_span) * 2.0 / tile.span()) as f32,
        vec2(
            ((f64::from(origin.x) - cx) * scale) as f32,
            ((cy - f64::from(origin.y)) * scale) as f32,
        ),
    );
    let shift = |point: Point32| Point32 {
        x: point.x.saturating_sub(origin.x),
        y: point.y.saturating_sub(origin.y),
    };
    for primitive in primitives {
        if canvas.exhausted() {
            break;
        }
        let owner_type = Some(primitive.owner_type);
        let geometry = match primitive.geometry {
            ShapeGeometry::Rect(rect) => ShapeGeometry::Rect(Rect32 {
                lx: rect.lx.saturating_sub(origin.x),
                ly: rect.ly.saturating_sub(origin.y),
                hx: rect.hx.saturating_sub(origin.x),
                hy: rect.hy.saturating_sub(origin.y),
            }),
            ShapeGeometry::Line(mut line) => {
                line.begin = shift(line.begin);
                line.end = shift(line.end);
                ShapeGeometry::Line(line)
            }
            ShapeGeometry::Point(mut point) => {
                point.point = shift(point.point);
                ShapeGeometry::Point(point)
            }
        };
        pass.draw(geometry, &style_for_shape(*style, owner_type), canvas);
    }
}
