//! Screen-space thresholds for switching between CXX overview and exact batches.

use super::*;

#[cfg(test)]
pub(super) const VIEW_TILE_BASE_SIZE_DBU: i64 = 4096;

/// Far-zoom entry point. Dense views can also use pixel-scale tiles
/// when their estimated visible shape count exceeds the physical pixel count.
pub(super) const VIEW_TILE_OVERVIEW_ENTER_ZOOM: f32 = 0.35;
/// Far-zoom exit point; density-driven overview remains active while
/// its estimated shape density is above the lower hysteresis bound.
pub(super) const VIEW_TILE_OVERVIEW_EXIT_ZOOM: f32 = 0.40;

/// Minimum on-screen edge length of a lod-3 tile for the overview summary
/// to be worth showing. Derivation: a 754k dbu die at lod 3 splits into a
/// roughly 23x23 tile grid, so on a ~1000px canvas at the 0.35 enter zoom
/// one tile is `0.35 * 32768 / 754000 * 1000 ~= 15px`. At 8px the
/// per-tile occupancy shading still reads as texture; below that the
/// summary flattens into blobs, and the exact path is cheap enough
/// anyway, so the threshold sits at 8px.
pub(super) const VIEW_TILE_MIN_SCREEN_PX: f32 = 8.0;
const PIXEL_OVERVIEW_ENTER_SHAPES_PER_PIXEL: f64 = 1.0;
const PIXEL_OVERVIEW_EXIT_SHAPES_PER_PIXEL: f64 = 0.5;
const LARGE_FIT_OVERVIEW_MAX_BASE_TILE_PX: f64 = 3.0;
const LARGE_FIT_OVERVIEW_EXIT_BASE_TILE_PX: f64 = 3.5;
const LARGE_FIT_OVERVIEW_ENTER_SHAPES: f64 = 2_000_000.0;
const LARGE_FIT_OVERVIEW_EXIT_SHAPES: f64 = 1_200_000.0;
const LARGE_FIT_OVERVIEW_ENTER_SHAPES_PER_PIXEL: f64 = 2.0;
const LARGE_FIT_OVERVIEW_EXIT_SHAPES_PER_PIXEL: f64 = 1.2;
const TARGET_OVERVIEW_TILE_SCREEN_PX: f64 = 16.0;
#[cfg(test)]
const MAX_TILE_REFERENCES_PER_SHAPE: u64 = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum CameraActivity {
    Settled,
    Interacting,
}

fn lod3_tile_screen_px(base_tile_size: i64, zoom: f32, world: Rect32, canvas: egui::Rect) -> f64 {
    base_tile_size as f64 * 8.0 * f64::from(world_to_screen_scale(world, canvas, zoom))
}

#[cfg(test)]
fn overview_tile_rect(tile: &chip_model::GeometryViewTileRecord, lod: u8) -> Rect32 {
    let tile_size = 4096_i64 << lod;
    let span_x = i64::from(tile.bbox.hx).div_euclid(tile_size)
        - i64::from(tile.bbox.lx).div_euclid(tile_size)
        + 1;
    let span_y = i64::from(tile.bbox.hy).div_euclid(tile_size)
        - i64::from(tile.bbox.ly).div_euclid(tile_size)
        + 1;
    if tile.shape_count == 1 && span_x.saturating_mul(span_y) as u64 > MAX_TILE_REFERENCES_PER_SHAPE
    {
        return tile.bbox;
    }
    let lx = i64::from(tile.tile_x) * tile_size;
    let ly = i64::from(tile.tile_y) * tile_size;
    let hx = lx + tile_size;
    let hy = ly + tile_size;
    Rect32 {
        lx: lx.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
        ly: ly.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
        hx: hx.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
        hy: hy.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
    }
}

fn estimated_visible_shapes(shape_count: usize, viewport: Rect32, world: Rect32) -> f64 {
    let width =
        (i64::from(viewport.hx.min(world.hx)) - i64::from(viewport.lx.max(world.lx))).max(0) as f64;
    let height =
        (i64::from(viewport.hy.min(world.hy)) - i64::from(viewport.ly.max(world.ly))).max(0) as f64;
    let world_width = (i64::from(world.hx) - i64::from(world.lx)).max(1) as f64;
    let world_height = (i64::from(world.hy) - i64::from(world.ly)).max(1) as f64;
    let visible_fraction = (width * height / (world_width * world_height)).clamp(0.0, 1.0);
    shape_count as f64 * visible_fraction
}

fn estimated_visible_shapes_per_pixel(
    shape_count: usize,
    viewport: Rect32,
    world: Rect32,
    canvas: egui::Rect,
    pixels_per_point: f32,
) -> f64 {
    let physical_pixels = f64::from(canvas.width().max(0.0))
        * f64::from(canvas.height().max(0.0))
        * f64::from(pixels_per_point.max(0.1)).powi(2);
    if physical_pixels == 0.0 {
        0.0
    } else {
        estimated_visible_shapes(shape_count, viewport, world) / physical_pixels
    }
}

fn base_tile_screen_px(
    base_tile_size: i64,
    zoom: f32,
    world: Rect32,
    canvas: egui::Rect,
    pixels_per_point: f32,
) -> f64 {
    base_tile_size as f64
        * f64::from(world_to_screen_scale(world, canvas, zoom))
        * f64::from(pixels_per_point.max(0.1))
}

pub(super) fn pixel_overview_lod(
    zoom: f32,
    world: Rect32,
    canvas: egui::Rect,
    pixels_per_point: f32,
    base_tile_size: i64,
) -> u8 {
    let tile_zero_screen_px = base_tile_size as f64
        * f64::from(world_to_screen_scale(world, canvas, zoom))
        * f64::from(pixels_per_point.max(0.1));
    if tile_zero_screen_px <= 0.0 {
        return 0;
    }
    (TARGET_OVERVIEW_TILE_SCREEN_PX / tile_zero_screen_px)
        .log2()
        .ceil()
        .clamp(0.0, 3.0) as u8
}

/// Shared 2D CPU/GPU predicate for the overview tile summary. The summary is
/// lossy, so enter overview only after the camera settles.
pub(super) fn should_use_view_tiles_for_state(
    overview_available: bool,
    has_draft: bool,
    edit_enabled: bool,
    zoom: f32,
    shape_count: usize,
    viewport: Rect32,
    world: Rect32,
    canvas: egui::Rect,
    pixels_per_point: f32,
    camera_activity: CameraActivity,
    base_tile_size: i64,
) -> bool {
    if !overview_available
        || has_draft
        || edit_enabled
        || camera_activity == CameraActivity::Interacting
    {
        return false;
    }
    if zoom > VIEW_TILE_OVERVIEW_ENTER_ZOOM {
        // Counts alone cannot distinguish a sparse wire grid from a solid layer.
        // Keep its geometry when even the finest summary cell spans multiple pixels.
        return base_tile_screen_px(base_tile_size, zoom, world, canvas, pixels_per_point) <= 1.0
            && estimated_visible_shapes_per_pixel(
                shape_count,
                viewport,
                world,
                canvas,
                pixels_per_point,
            ) >= PIXEL_OVERVIEW_ENTER_SHAPES_PER_PIXEL;
    }
    // Primary signal: lod-3 tiles resolve to visible pixels on this canvas.
    if lod3_tile_screen_px(base_tile_size, zoom, world, canvas)
        >= f64::from(VIEW_TILE_MIN_SCREEN_PX)
    {
        return true;
    }
    if estimated_visible_shapes_per_pixel(shape_count, viewport, world, canvas, pixels_per_point)
        >= PIXEL_OVERVIEW_ENTER_SHAPES_PER_PIXEL
    {
        return true;
    }
    // Legacy fallback of the old area heuristic: when the die is a tiny
    // speck the tiles drop below the pixel threshold, but painting a
    // handful of summary rectangles still beats streaming every shape.
    let viewport_width = (i64::from(viewport.hx) - i64::from(viewport.lx)).max(1);
    let viewport_height = (i64::from(viewport.hy) - i64::from(viewport.ly)).max(1);
    let world_width = (i64::from(world.hx) - i64::from(world.lx)).max(1);
    let world_height = (i64::from(world.hy) - i64::from(world.ly)).max(1);
    let viewport_area = viewport_width.saturating_mul(viewport_height);
    let world_area = world_width.saturating_mul(world_height).max(1);
    viewport_area >= world_area.saturating_mul(6)
}

/// Hysteresis latch for the 2D overview predicate. Entering requires the
/// full [`should_use_view_tiles_for_state`] test; once active the latch
/// stays engaged until the zoom rises past the exit zoom or a
/// precondition breaks, so zooming back and forth across a single boundary
/// does not thrash the two render paths. Keep an active overview during a gesture.
#[derive(Default)]
pub(super) struct ViewTileOverviewLatch {
    active: bool,
}

impl ViewTileOverviewLatch {
    pub(super) fn reset(&mut self) {
        self.active = false;
    }

    pub(super) fn update(
        &mut self,
        overview_available: bool,
        has_draft: bool,
        edit_enabled: bool,
        zoom: f32,
        shape_count: usize,
        viewport: Rect32,
        world: Rect32,
        canvas: egui::Rect,
        pixels_per_point: f32,
        camera_activity: CameraActivity,
        base_tile_size: i64,
    ) -> bool {
        if self.active {
            let preconditions = overview_available
                && !has_draft
                && !edit_enabled
                && camera_activity == CameraActivity::Settled;
            let dense = base_tile_screen_px(base_tile_size, zoom, world, canvas, pixels_per_point)
                <= 1.0
                && estimated_visible_shapes_per_pixel(
                    shape_count,
                    viewport,
                    world,
                    canvas,
                    pixels_per_point,
                ) >= PIXEL_OVERVIEW_EXIT_SHAPES_PER_PIXEL;
            if !preconditions || (zoom > VIEW_TILE_OVERVIEW_EXIT_ZOOM && !dense) {
                self.active = false;
            }
        } else if should_use_view_tiles_for_state(
            overview_available,
            has_draft,
            edit_enabled,
            zoom,
            shape_count,
            viewport,
            world,
            canvas,
            pixels_per_point,
            camera_activity,
            base_tile_size,
        ) {
            self.active = true;
        }
        self.active
    }
}

/// RGBA fill for an overview tile rectangle. Mirrors the CPU
/// `overview_tile_color` shading exactly so both render paths look the
/// same.
pub(super) fn overview_tile_rgba(style: LayerStyle, shape_count: u32) -> [u8; 4] {
    let occupancy = (shape_count.max(1) as f32).sqrt();
    let alpha = (96.0 + occupancy * 8.0).round().clamp(96.0, 224.0) as u8;
    [
        (f32::from(style.rgba[0]) * 0.72).round() as u8,
        (f32::from(style.rgba[1]) * 0.72).round() as u8,
        (f32::from(style.rgba[2]) * 0.72).round() as u8,
        alpha,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_world() -> Rect32 {
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 754_000,
            hy: 754_000,
        }
    }

    fn test_canvas() -> egui::Rect {
        egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1000.0, 800.0))
    }

    #[test]
    fn overview_enters_when_lod3_tiles_resolve_to_pixels() {
        let world = test_world();
        let canvas = test_canvas();
        let viewport = world;
        // At zoom 0.35 one lod-3 tile is ~15px on a 1000px canvas.
        assert!(should_use_view_tiles_for_state(
            true,
            false,
            false,
            0.35,
            500_000,
            viewport,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        // A sparse fitted view stays exact.
        assert!(!should_use_view_tiles_for_state(
            true,
            false,
            false,
            1.0,
            0,
            viewport,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        assert!(!should_use_view_tiles_for_state(
            true,
            false,
            false,
            1.0,
            1_000_000,
            viewport,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        assert!(!should_use_view_tiles_for_state(
            true,
            false,
            false,
            1.0,
            100_000,
            viewport,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
    }

    #[test]
    fn dense_filler_fit_uses_exact_geometry_even_after_far_overview() {
        let world = Rect32 {
            lx: -1,
            ly: -1,
            hx: 314_001,
            hy: 315_401,
        };
        let canvas = test_canvas();
        let mut latch = ViewTileOverviewLatch::default();
        let mut overview = |zoom| {
            latch.update(
                true,
                false,
                false,
                zoom,
                1_164_925,
                world,
                world,
                canvas,
                1.0,
                CameraActivity::Settled,
                VIEW_TILE_BASE_SIZE_DBU,
            )
        };
        assert!(!overview(1.0));
        assert!(overview(0.3));
        assert!(!overview(1.0));
    }

    #[test]
    fn large_soc_fit_zoom_enters_pixel_overview_for_millions_of_shapes() {
        let world = Rect32 {
            lx: 0,
            ly: 0,
            hx: 2_000_000,
            hy: 2_000_000,
        };
        let canvas = test_canvas();
        // 10M shapes on a 2M-dbu die at fit zoom (base tile ~= 1.64px <= 3.0px)
        assert!(should_use_view_tiles_for_state(
            2048,
            false,
            false,
            1.0,
            10_000_000,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
        ));
    }

    #[test]
    fn pixel_overview_lod_tracks_physical_tile_size() {
        let world = test_world();
        let canvas = test_canvas();
        assert_eq!(pixel_overview_lod(1.0, world, canvas, 1.0, 4096), 2);
        assert_eq!(pixel_overview_lod(0.25, world, canvas, 1.0, 4096), 3);
        assert_eq!(pixel_overview_lod(0.05, world, canvas, 1.0, 4096), 3);
    }

    #[test]
    fn regular_tile_uses_its_grid_cell_while_a_large_shape_keeps_its_bounds() {
        let regular = chip_model::GeometryViewTileRecord {
            tile_x: -1,
            tile_y: 2,
            shape_count: 20,
            bbox: Rect32 {
                lx: -10_000,
                ly: 8_192,
                hx: 30_000,
                hy: 9_000,
            },
            ..Default::default()
        };
        assert_eq!(
            overview_tile_rect(&regular, 0),
            Rect32 {
                lx: -4_096,
                ly: 8_192,
                hx: 0,
                hy: 12_288,
            }
        );

        let large = chip_model::GeometryViewTileRecord {
            shape_count: 1,
            bbox: Rect32 {
                hx: 500_000,
                ..regular.bbox
            },
            ..regular
        };
        assert_eq!(overview_tile_rect(&large, 0), large.bbox);
    }

    #[test]
    fn overview_stays_available_when_die_is_a_speck() {
        let world = test_world();
        let canvas = test_canvas();
        // Zoomed far out the tiles drop below the pixel threshold, but the
        // legacy area fallback keeps the summary instead of streaming
        // every shape.
        let viewport = Rect32 {
            lx: -2_000_000,
            ly: -2_000_000,
            hx: 3_000_000,
            hy: 3_000_000,
        };
        assert!(should_use_view_tiles_for_state(
            true,
            false,
            false,
            0.05,
            0,
            viewport,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
    }

    #[test]
    fn overview_rejects_missing_tiles_draft_and_edit() {
        let world = test_world();
        let canvas = test_canvas();
        for (available, draft, edit) in [
            (false, false, false),
            (true, true, false),
            (true, false, true),
        ] {
            assert!(!should_use_view_tiles_for_state(
                available,
                draft,
                edit,
                0.25,
                0,
                world,
                world,
                canvas,
                1.0,
                CameraActivity::Settled,
                VIEW_TILE_BASE_SIZE_DBU,
            ));
        }
    }

    #[test]
    fn latch_hysteresis_keeps_boundary_zoom_stable() {
        let world = test_world();
        let canvas = test_canvas();
        let mut latch = ViewTileOverviewLatch::default();

        // Enter at the enter zoom.
        assert!(latch.update(
            true,
            false,
            false,
            0.35,
            0,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        // Stay engaged across the enter zoom up to the exit zoom.
        assert!(latch.update(
            true,
            false,
            false,
            0.38,
            0,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        // Disengage past the exit zoom.
        assert!(!latch.update(
            true,
            false,
            false,
            0.41,
            0,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        // And re-entering needs the full predicate again.
        assert!(latch.update(
            true,
            false,
            false,
            0.30,
            0,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        // A draft while engaged disengages immediately.
        assert!(!latch.update(
            true,
            true,
            false,
            0.30,
            0,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        // Reset forces disengagement.
        latch.reset();
        assert!(!latch.update(
            true,
            false,
            false,
            0.38,
            0,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
    }

    #[test]
    fn pixel_overview_latch_uses_density_hysteresis_at_fit_zoom() {
        let world = Rect32 {
            lx: 0,
            ly: 0,
            hx: 8_000_000,
            hy: 8_000_000,
        };
        let canvas = test_canvas();
        let mut latch = ViewTileOverviewLatch::default();

        assert!(latch.update(
            true,
            false,
            false,
            1.0,
            1_000_000,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        assert!(latch.update(
            true,
            false,
            false,
            1.0,
            700_000,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        assert!(!latch.update(
            true,
            false,
            false,
            1.0,
            300_000,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
    }

    #[test]
    fn camera_interaction_retains_overview() {
        let world = Rect32 {
            lx: 0,
            ly: 0,
            hx: 8_000_000,
            hy: 8_000_000,
        };
        let canvas = test_canvas();
        let mut latch = ViewTileOverviewLatch::default();

        assert!(latch.update(
            true,
            false,
            false,
            1.0,
            1_000_000,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        assert!(!latch.update(
            true,
            false,
            false,
            1.0,
            1_000_000,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Interacting,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        assert!(!latch.update(
            true,
            false,
            false,
            1.0,
            1_000_000,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Interacting,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
        assert!(latch.update(
            true,
            false,
            false,
            1.0,
            1_000_000,
            world,
            world,
            canvas,
            1.0,
            CameraActivity::Settled,
            VIEW_TILE_BASE_SIZE_DBU,
        ));
    }

    #[test]
    fn overview_tile_rgba_matches_cpu_shading() {
        let style = LayerStyle::default_for_layer(1, chip_display::ColorTheme::Vivid);
        let [r, g, b, a] = overview_tile_rgba(style, 100);
        assert_eq!(
            [r, g, b],
            [
                (f32::from(style.rgba[0]) * 0.72).round() as u8,
                (f32::from(style.rgba[1]) * 0.72).round() as u8,
                (f32::from(style.rgba[2]) * 0.72).round() as u8,
            ]
        );
        assert!((96..=224).contains(&a));
    }
}
