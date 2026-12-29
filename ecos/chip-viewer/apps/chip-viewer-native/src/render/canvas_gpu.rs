//! GPU-instanced canvas renderer implementation for Chip Viewer

#[cfg(test)]
#[path = "canvas_gpu_tests.rs"]
mod rendering_tests;

pub const PATTERN_MIN_SIZE_PX: f32 = chip_render::geometry2d::PATTERN_MIN_SIZE_PX;
pub const PATTERN_FRAME_FADE_SIZE_PX: f32 = chip_render::geometry2d::PATTERN_FRAME_FADE_SIZE_PX;
pub const MIN_SHAPE_SCREEN_SIZE: f32 = 2.0;
pub(crate) const MASKED_LAYER_SLOTS: u8 = 128;
/// Overflow layers are filtered during instance construction. Layout and
/// heatmap instances also use this unmasked slot.
pub(crate) const UNMASKED_LAYER_SLOT: u8 = MASKED_LAYER_SLOTS;

pub(crate) fn layer_slot_visible(mask: [u32; 4], slot: u8) -> bool {
    slot >= MASKED_LAYER_SLOTS || mask[usize::from(slot / 32)] & (1 << (slot % 32)) != 0
}

pub(crate) fn split_world_center(center: [f64; 2]) -> ([i32; 2], [f32; 2]) {
    let integral = center.map(|value| value as i32);
    let fractional = std::array::from_fn(|axis| (center[axis] - f64::from(integral[axis])) as f32);
    (integral, fractional)
}

/// Drawing-category sentinel packed for shapes without a category. The GPU
/// shader and CPU visible counting treat it as always visible so
/// uncategorized shapes stay drawn regardless of the visibility mask.
pub(crate) const UNCATEGORIZED_DRAWING_CATEGORY: u8 = 31;

#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub struct CanvasUniform {
    pub layer_visibility_mask: [u32; 4],
    pub world_center_dbu_i: [i32; 2],
    pub world_center_dbu_frac: [f32; 2],
    pub canvas_center_px: [f32; 2],
    pub scale_px_per_dbu: f32,
    pub pixels_per_point: f32,
    pub pattern_min_size_px: f32,
    pub min_shape_screen_size: f32,
    pub screen_size_px: [f32; 2],
    pub is_interacting: f32,
    pub global_alpha: f32,
    pub visibility_mask: u32,
    pub show_context: u32,
    pub pattern_frame_fade_size_px: f32,
    /// The first word stores the WGSL dim_factor as IEEE-754 bits. Zero keeps
    /// existing zero-initialized uniform producers at full brightness.
    pub reserved: [u32; 3],
}

impl CanvasUniform {
    pub(crate) fn with_dim_factor(mut self, factor: f32) -> Self {
        self.reserved[0] = factor.to_bits();
        self
    }

    pub(crate) fn shape_visible(&self, slot: u8, category: u8, context_only: bool) -> bool {
        layer_slot_visible(self.layer_visibility_mask, slot)
            && (category == UNCATEGORIZED_DRAWING_CATEGORY
                || self.visibility_mask & (1 << category) != 0)
            && (!context_only || self.show_context != 0)
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub struct GpuShapeInstance {
    pub rect_dbu: [i32; 4],
    pub fill_rgba: u32,
    pub frame_rgba: u32,
    pub pattern_bits: u32,
    /// Physical DBU diameter for lines and pixel frame width for rectangles.
    pub width: f32,
}

const MAX_GPU_TILE_SIZE_DBU: i32 = 600_000;
const MIN_GPU_TILE_SIZE_DBU: i32 = 120_000;

/// Choose one grid for the entire snapshot so panning and zooming can reuse buffers.
pub(crate) fn gpu_tile_size_dbu(bbox: chipgeom_format::Rect32, shape_count: usize) -> i32 {
    let width = f64::from(bbox.hx) - f64::from(bbox.lx);
    let height = f64::from(bbox.hy) - f64::from(bbox.ly);
    if shape_count <= 500_000
        || width <= 0.0
        || height <= 0.0
        || width.max(height) <= f64::from(MIN_GPU_TILE_SIZE_DBU)
    {
        return MAX_GPU_TILE_SIZE_DBU;
    }
    let target = (width * height * 300_000.0 / shape_count as f64).sqrt();
    (target.round() as i32).clamp(MIN_GPU_TILE_SIZE_DBU, MAX_GPU_TILE_SIZE_DBU)
}

pub fn tile_coords_for_bbox(bbox: chipgeom_format::Rect32, tile_size: i32) -> Vec<(i32, i32)> {
    if tile_size <= 0 {
        return vec![(0, 0)];
    }
    let min_tx = (bbox.lx as f64 / tile_size as f64).floor() as i32;
    let max_tx = (bbox.hx as f64 / tile_size as f64).floor() as i32;
    let min_ty = (bbox.ly as f64 / tile_size as f64).floor() as i32;
    let max_ty = (bbox.hy as f64 / tile_size as f64).floor() as i32;

    let mut tiles = Vec::new();
    for tx in min_tx..=max_tx {
        for ty in min_ty..=max_ty {
            tiles.push((tx, ty));
        }
    }
    tiles
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct GpuBufferKey {
    pub geometry_epoch: u64,
    pub tile_x: i32,
    pub tile_y: i32,
    pub zoom_tier: u8,
    /// Visibility of layers beyond the uniform mask. Zero if all layers fit.
    pub layer_visibility_hash: u64,
    pub object_visibility_bits: u32,
}

pub struct GpuCanvasState {
    pub enabled: bool,
    pub failed: bool,
    pub target_format: wgpu::TextureFormat,
}

impl GpuCanvasState {
    pub fn new_with_wgpu(has_wgpu: bool, target_format: wgpu::TextureFormat) -> Self {
        if !has_wgpu {
            return Self::cpu_only(target_format);
        }
        let env_var = std::env::var("ECOS_GPU_CANVAS").unwrap_or_else(|_| "1".to_string());
        let force_cpu = std::env::var("ECOS_FORCE_CPU")
            .ok()
            .map(|v| env_flag_requested(Some(&v)))
            .unwrap_or(false);
        let enabled = env_flag_requested(Some(&env_var)) && !force_cpu;
        Self {
            enabled,
            failed: false,
            target_format,
        }
    }

    pub fn cpu_only(target_format: wgpu::TextureFormat) -> Self {
        Self {
            enabled: false,
            failed: false,
            target_format,
        }
    }
}

pub fn env_flag_requested(value: Option<&str>) -> bool {
    value.is_some_and(|value| {
        ["1", "true", "yes", "on"]
            .iter()
            .any(|enabled| value.trim().eq_ignore_ascii_case(enabled))
    })
}

pub fn fill_pattern_id(pattern: chip_display::FillPattern) -> u32 {
    match pattern {
        chip_display::FillPattern::Hollow => 0,
        chip_display::FillPattern::Solid => 1,
        chip_display::FillPattern::SparseDots => 2,
        chip_display::FillPattern::DenseDots => 3,
        chip_display::FillPattern::DiagonalHatch => 4,
        chip_display::FillPattern::CrossHatch => 5,
        chip_display::FillPattern::HorizontalHatch => 6,
        chip_display::FillPattern::VerticalHatch => 7,
        chip_display::FillPattern::Grid => 8,
        chip_display::FillPattern::XMark => 9,
    }
}

pub fn pack_rgba_u32(rgba: [u8; 4]) -> u32 {
    u32::from_le_bytes(rgba)
}

pub const WGSL_CANVAS_SHADER: &str = r#"
struct CanvasUniform {
    layer_visibility_mask: vec4<u32>,
    world_center_dbu_i: vec2<i32>,
    world_center_dbu_frac: vec2<f32>,
    canvas_center_px: vec2<f32>,
    scale_px_per_dbu: f32,
    pixels_per_point: f32,
    pattern_min_size_px: f32,
    min_shape_screen_size: f32,
    screen_size_px: vec2<f32>,
    is_interacting: f32,
    global_alpha: f32,
    visibility_mask: u32,
    show_context: u32,
    pattern_frame_fade_size_px: f32,
    dim_factor: f32,
    reserved1: u32,
    reserved2: u32,
};

struct GpuShapeInstance {
    rect_dbu: vec4<i32>,
    fill_rgba: u32,
    frame_rgba: u32,
    pattern_bits: u32,
    width: f32,
};

@group(0) @binding(0) var<uniform> u_canvas: CanvasUniform;
@group(0) @binding(1) var<storage, read> s_instances: array<GpuShapeInstance>;

struct VertexOutput {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) local_uv: vec2<f32>,
    @location(1) rect_size_px: vec2<f32>,
    @location(2) @interpolate(flat) fill_premul: vec4<f32>,
    @location(3) @interpolate(flat) frame_premul: vec4<f32>,
    @location(4) @interpolate(flat) shape_and_pattern: u32,
    @location(5) @interpolate(flat) line_width_px: f32,
    @location(6) line_p1_px: vec2<f32>,
    @location(7) line_p2_px: vec2<f32>,
};

fn unpack_rgba(packed: u32) -> vec4<f32> {
    let r = f32(packed & 0xFFu) / 255.0;
    let g = f32((packed >> 8u) & 0xFFu) / 255.0;
    let b = f32((packed >> 16u) & 0xFFu) / 255.0;
    let a = f32((packed >> 24u) & 0xFFu) / 255.0;
    return vec4<f32>(r, g, b, a);
}

fn relative_dbu(position: i32, center: i32) -> f32 {
    // Integer subtraction preserves nearby DBUs even at large world offsets.
    // On signed overflow the distance is already too large to need unit precision.
    let relative = position - center;
    if ((position ^ center) & (position ^ relative)) < 0 {
        return f32(position) - f32(center);
    }
    return f32(relative);
}

fn screen_position(position: vec2<i32>) -> vec2<f32> {
    let relative = vec2<f32>(
        relative_dbu(position.x, u_canvas.world_center_dbu_i.x),
        relative_dbu(position.y, u_canvas.world_center_dbu_i.y)
    ) - u_canvas.world_center_dbu_frac;
    return u_canvas.canvas_center_px + vec2<f32>(relative.x, -relative.y) * u_canvas.scale_px_per_dbu;
}

fn layer_is_visible(slot: u32) -> bool {
    if slot >= 128u {
        return true;
    }
    return (u_canvas.layer_visibility_mask[slot / 32u] & (1u << (slot % 32u))) != 0u;
}

@vertex
fn vs_main(
    @builtin(vertex_index) vertex_index: u32,
    @builtin(instance_index) instance_index: u32,
) -> VertexOutput {
    let inst = s_instances[instance_index];
    let category = (inst.pattern_bits >> 18u) & 0x1Fu;
    // 31u mirrors UNCATEGORIZED_DRAWING_CATEGORY: uncategorized shapes stay
    // visible regardless of the mask. Cull hidden and zero-alpha instances
    // in the vertex stage so they never reach rasterization.
    if (category < 31u && (u_canvas.visibility_mask & (1u << category)) == 0u)
        || !layer_is_visible(inst.pattern_bits >> 24u)
        || ((inst.pattern_bits & (1u << 23u)) != 0u && u_canvas.show_context == 0u)
        || ((inst.fill_rgba >> 24u) == 0u && (inst.frame_rgba >> 24u) == 0u) {
        var culled: VertexOutput;
        culled.clip_position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        return culled;
    }

    var quad_positions = array<vec2<f32>, 6>(
        vec2<f32>(0.0, 0.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(0.0, 0.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(0.0, 1.0)
    );

    let unit_pos = quad_positions[vertex_index];
    let shape_type = (inst.pattern_bits >> 16u) & 0x3u;

    var width_px = inst.width;
    var screen_min: vec2<f32>;
    var screen_max: vec2<f32>;
    var line_p1_px = vec2<f32>(0.0);
    var line_p2_px = vec2<f32>(0.0);

    if shape_type == 0u {
        let lower = screen_position(inst.rect_dbu.xy);
        let upper = screen_position(inst.rect_dbu.zw);
        screen_min = vec2<f32>(lower.x, upper.y);
        screen_max = vec2<f32>(upper.x, lower.y);
        let expansion = max(vec2<f32>(u_canvas.min_shape_screen_size) - (screen_max - screen_min),
                            vec2<f32>(0.0)) * 0.5;
        screen_min -= expansion;
        screen_max += expansion;
    } else if shape_type == 1u {
        let p1_screen = screen_position(inst.rect_dbu.xy);
        let p2_screen = screen_position(inst.rect_dbu.zw);

        width_px = max(inst.width * u_canvas.scale_px_per_dbu, 1.0);
        let w = width_px * 0.5;
        screen_min = min(p1_screen, p2_screen) - vec2<f32>(w);
        screen_max = max(p1_screen, p2_screen) + vec2<f32>(w);

        // Pass line endpoints in quad-local pixel coordinates
        line_p1_px = p1_screen - screen_min;
        line_p2_px = p2_screen - screen_min;
    } else {
        let p_screen = screen_position(inst.rect_dbu.xy);
        let r = max(u_canvas.min_shape_screen_size, 2.0);
        screen_min = p_screen - vec2<f32>(r);
        screen_max = p_screen + vec2<f32>(r);
        line_p1_px = p_screen - screen_min; // center in quad-local coords
    }

    // Frustum-cull off-screen shapes before triangle assembly.
    let box_min = min(screen_min, screen_max);
    let box_max = max(screen_min, screen_max);
    if box_max.x < 0.0 || box_min.x > u_canvas.screen_size_px.x
        || box_max.y < 0.0 || box_min.y > u_canvas.screen_size_px.y {
        var culled: VertexOutput;
        culled.clip_position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        return culled;
    }

    let screen_pos = mix(screen_min, screen_max, unit_pos);
    let rect_size_px = abs(screen_max - screen_min);

    let fill_color = unpack_rgba(inst.fill_rgba);
    let fill_premul = vec4<f32>(fill_color.rgb * fill_color.a, fill_color.a);

    let frame_color = unpack_rgba(inst.frame_rgba);
    var frame_a = frame_color.a;
    if rect_size_px.x < u_canvas.pattern_frame_fade_size_px || rect_size_px.y < u_canvas.pattern_frame_fade_size_px {
        frame_a = min(frame_a, 112.0 / 255.0);
    }
    let frame_premul = vec4<f32>(frame_color.rgb * frame_a, frame_a);

    let ndc_x = (screen_pos.x / u_canvas.screen_size_px.x) * 2.0 - 1.0;
    let ndc_y = 1.0 - (screen_pos.y / u_canvas.screen_size_px.y) * 2.0;

    var out: VertexOutput;
    out.clip_position = vec4<f32>(ndc_x, ndc_y, 0.0, 1.0);
    out.local_uv = unit_pos;
    out.rect_size_px = rect_size_px;
    out.fill_premul = fill_premul;
    out.frame_premul = frame_premul;
    out.shape_and_pattern = inst.pattern_bits & 0x3FFFFu;
    out.line_width_px = width_px;
    out.line_p1_px = line_p1_px;
    out.line_p2_px = line_p2_px;
    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    let rect_px = in.rect_size_px;
    let pixel_pos = in.local_uv * rect_px;

    let pattern_id = in.shape_and_pattern & 0xFFFFu;
    let shape_type = (in.shape_and_pattern >> 16u) & 0x3u;
    let can_pattern = rect_px.x >= u_canvas.pattern_min_size_px && rect_px.y >= u_canvas.pattern_min_size_px;

    var is_filled = false;

    switch pattern_id {
            case 1u: {
                is_filled = true;
            }
            case 2u: {
                if can_pattern {
                    let mod_pos = fract((pixel_pos - vec2<f32>(2.0)) / 9.0) * 9.0;
                    if length(mod_pos - vec2<f32>(0.8)) < 0.8 {
                        is_filled = true;
                    }
                }
            }
            case 3u: {
                if can_pattern {
                    let mod_pos = fract((pixel_pos - vec2<f32>(2.0)) / 5.0) * 5.0;
                    if length(mod_pos - vec2<f32>(0.8)) < 0.8 {
                        is_filled = true;
                    }
                }
            }
            case 4u, 5u: {
                if can_pattern {
                    let d = pixel_pos.x + pixel_pos.y;
                    if fract(d / 8.0) * 8.0 < 1.0 {
                        is_filled = true;
                    }
                    if pattern_id == 5u {
                        let d2 = pixel_pos.x - pixel_pos.y;
                        if fract(d2 / 8.0) * 8.0 < 1.0 {
                            is_filled = true;
                        }
                    }
                }
            }
            case 6u, 7u, 8u: {
                if can_pattern {
                    if pattern_id == 6u || pattern_id == 8u {
                        if fract((pixel_pos.y - 4.0) / 10.0) * 10.0 < 1.0 {
                            is_filled = true;
                        }
                    }
                    if pattern_id == 7u || pattern_id == 8u {
                        if fract((pixel_pos.x - 4.0) / 10.0) * 10.0 < 1.0 {
                            is_filled = true;
                        }
                    }
                }
            }
            case 9u: {
                if can_pattern {
                    let inset = 1.5;
                    let inner_size = rect_px - vec2<f32>(inset * 2.0);
                    if inner_size.x > 0.0 && inner_size.y > 0.0 {
                        let p = pixel_pos - vec2<f32>(inset);
                        let len = length(inner_size);
                        let d1 = abs(p.y * inner_size.x - p.x * inner_size.y) / len;
                        let p2 = vec2<f32>(p.x, inner_size.y - p.y);
                        let d2 = abs(p2.y * inner_size.x - p2.x * inner_size.y) / len;
                        if (d1 < 0.75 || d2 < 0.75) && p.x >= 0.0 && p.x <= inner_size.x && p.y >= 0.0 && p.y <= inner_size.y {
                            is_filled = true;
                        }
                    }
                } else {
                    is_filled = true;
                }
            }
            default: {}
    }

    var out_rgb = vec3<f32>(0.0);
    var out_a = 0.0;

    if is_filled {
        out_rgb = in.fill_premul.rgb;
        out_a = in.fill_premul.a;
    }

    if rect_px.x >= u_canvas.min_shape_screen_size || rect_px.y >= u_canvas.min_shape_screen_size {
        let stroke_w = select(max(in.line_width_px, 1.0), 1.0, shape_type == 1u);
        var dist_to_edge = 0.0;
        if shape_type == 0u { // Rect
            dist_to_edge = min(min(pixel_pos.x, rect_px.x - pixel_pos.x), min(pixel_pos.y, rect_px.y - pixel_pos.y));
        } else if shape_type == 1u { // Line
            let pa = pixel_pos - in.line_p1_px;
            let ba = in.line_p2_px - in.line_p1_px;
            let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1.0e-12), 0.0, 1.0);
            let d = length(pa - ba * h);
            let radius = in.line_width_px * 0.5;
            dist_to_edge = radius - d;

            if dist_to_edge < 0.0 {
                is_filled = false; // Outside capsule
            }
        } else { // Point
            let d = length(pixel_pos - in.line_p1_px); // line_p1_px holds center
            let radius = max(u_canvas.min_shape_screen_size, 2.0) * 0.5; // smaller radius for point
            dist_to_edge = radius - d;

            if dist_to_edge < 0.0 {
                is_filled = false; // Outside circle
            }
        }

        if !is_filled {
            out_rgb = vec3<f32>(0.0);
            out_a = 0.0;
        }

        if dist_to_edge >= 0.0 && dist_to_edge <= stroke_w {
            let frame_a = in.frame_premul.a;
            out_rgb = in.frame_premul.rgb + out_rgb * (1.0 - frame_a);
            out_a = frame_a + out_a * (1.0 - frame_a);
        }
    }

    let final_a = out_a * u_canvas.global_alpha;
    if final_a <= 0.0 {
        discard;
    }

    let brightness = select(1.0, u_canvas.dim_factor, u_canvas.dim_factor > 0.0);
    return vec4<f32>(out_rgb * u_canvas.global_alpha * brightness, final_a);
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_scissors_partition_both_axes_inside_fractional_dpi_clip() {
        use chipgeom_format::Rect32;
        let viewport = egui::Rect::from_min_size(egui::pos2(13.3, 7.7), egui::vec2(200., 100.));
        let info = egui::PaintCallbackInfo {
            viewport,
            clip_rect: viewport.shrink(5.),
            pixels_per_point: 1.5,
            screen_size_px: [500, 300],
        };
        let uniform = CanvasUniform {
            canvas_center_px: [100., 50.],
            scale_px_per_dbu: 0.001,
            pixels_per_point: 1.5,
            screen_size_px: [200., 100.],
            world_center_dbu_i: [101, MAX_GPU_TILE_SIZE_DBU - 101],
            world_center_dbu_frac: [0.25, 0.75],
            ..bytemuck::Zeroable::zeroed()
        };
        let scissor = |tx, ty| {
            tile_scissor(
                &uniform,
                Some(Rect32 {
                    lx: tx * MAX_GPU_TILE_SIZE_DBU,
                    hx: (tx + 1) * MAX_GPU_TILE_SIZE_DBU,
                    ly: ty * MAX_GPU_TILE_SIZE_DBU,
                    hy: (ty + 1) * MAX_GPU_TILE_SIZE_DBU,
                }),
                &info,
            )
        };
        // Viewport origin (20,12); projected shared edges round to (170,87).
        assert_eq!(scissor(-1, 1), Some([27, 19, 143, 68]));
        assert_eq!(scissor(0, 1), Some([170, 19, 142, 68]));
        assert_eq!(scissor(-1, 0), Some([27, 87, 143, 67]));
        assert_eq!(scissor(0, 0), Some([170, 87, 142, 67]));
        assert_eq!(scissor(-2, 1), None);
        assert_eq!(scissor(0, 2), None);
    }

    #[test]
    fn gpu_canvas_env_flag_parsing() {
        for value in ["1", "true", "TRUE", "yes", "on"] {
            assert!(env_flag_requested(Some(value)));
        }
        for value in ["0", "false", "off", ""] {
            assert!(!env_flag_requested(Some(value)));
        }
        assert!(!env_flag_requested(None));
    }

    #[test]
    fn gpu_canvas_state_fallback_when_wgpu_unavailable() {
        let state = GpuCanvasState::new_with_wgpu(false, wgpu::TextureFormat::Bgra8Unorm);
        assert!(!state.enabled);
        assert!(!state.failed);

        let cpu_state = GpuCanvasState::cpu_only(wgpu::TextureFormat::Bgra8Unorm);
        assert!(!cpu_state.enabled);
        assert!(!cpu_state.failed);
    }

    #[test]
    fn test_tile_coords_single_tile() {
        let bbox = chipgeom_format::Rect32 {
            lx: 100,
            ly: 100,
            hx: 500,
            hy: 500,
        };
        let tiles = tile_coords_for_bbox(bbox, 1000);
        assert_eq!(tiles, vec![(0, 0)]);
    }

    #[test]
    fn test_tile_coords_straddle_boundary() {
        let bbox = chipgeom_format::Rect32 {
            lx: 800,
            ly: 800,
            hx: 1200,
            hy: 1200,
        };
        let tiles = tile_coords_for_bbox(bbox, 1000);
        assert_eq!(tiles, vec![(0, 0), (0, 1), (1, 0), (1, 1)]);
    }

    #[test]
    fn test_tile_coords_large_bbox() {
        let bbox = chipgeom_format::Rect32 {
            lx: 0,
            ly: 0,
            hx: 2500,
            hy: 1500,
        };
        let tiles = tile_coords_for_bbox(bbox, 1000);
        assert_eq!(tiles.len(), 6); // 3 x 2
    }

    #[test]
    fn fill_pattern_mapping_covers_all_patterns() {
        assert_eq!(fill_pattern_id(chip_display::FillPattern::Hollow), 0);
        assert_eq!(fill_pattern_id(chip_display::FillPattern::Solid), 1);
        assert_eq!(fill_pattern_id(chip_display::FillPattern::SparseDots), 2);
        assert_eq!(fill_pattern_id(chip_display::FillPattern::DenseDots), 3);
        assert_eq!(fill_pattern_id(chip_display::FillPattern::DiagonalHatch), 4);
        assert_eq!(fill_pattern_id(chip_display::FillPattern::CrossHatch), 5);
        assert_eq!(
            fill_pattern_id(chip_display::FillPattern::HorizontalHatch),
            6
        );
        assert_eq!(fill_pattern_id(chip_display::FillPattern::VerticalHatch), 7);
        assert_eq!(fill_pattern_id(chip_display::FillPattern::Grid), 8);
        assert_eq!(fill_pattern_id(chip_display::FillPattern::XMark), 9);
    }

    #[test]
    fn pack_rgba_u32_roundtrips_bytes() {
        let rgba = [0x12, 0x34, 0x56, 0x78];
        let packed = pack_rgba_u32(rgba);
        assert_eq!(packed.to_le_bytes(), rgba);
    }

    #[test]
    fn gpu_instances_pack_category_and_zoom_visibility_without_changing_stride() {
        let style = chip_display::LayerStyle::default_for_layer(1, chip_display::ColorTheme::Vivid);
        let instances = build_gpu_instances(
            [
                (
                    chip_view_db::ShapeGeometry::Rect(chipgeom_format::Rect32 {
                        lx: 0,
                        ly: 0,
                        hx: 10,
                        hy: 10,
                    }),
                    style,
                    3,
                    false,
                    127,
                ),
                (
                    chip_view_db::ShapeGeometry::Rect(chipgeom_format::Rect32 {
                        lx: 10,
                        ly: 0,
                        hx: 20,
                        hy: 10,
                    }),
                    style,
                    16,
                    true,
                    UNMASKED_LAYER_SLOT,
                ),
            ]
            .into_iter(),
        );

        assert_eq!(std::mem::size_of::<GpuShapeInstance>(), 32);
        assert_eq!(std::mem::size_of::<CanvasUniform>(), 96);
        assert_eq!(instances[0].pattern_bits >> 24, 127);
        assert_eq!(instances[1].pattern_bits >> 24, 128);
        assert_eq!((instances[0].pattern_bits >> 18) & 0x1f, 3);
        assert_eq!((instances[1].pattern_bits >> 18) & 0x1f, 16);
        assert_eq!((instances[0].pattern_bits >> 23) & 1, 0);
        assert_eq!((instances[1].pattern_bits >> 23) & 1, 1);
    }

    #[test]
    #[cfg_attr(not(feature = "render-pixel-tests"), ignore)]
    fn canvas_pipeline_accepts_visibility_uniforms() {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
        let Some(adapter) =
            pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default()))
        else {
            return;
        };
        let Ok((device, _queue)) =
            pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor::default(), None))
        else {
            return;
        };
        if device_supports_storage_buffers(&device) {
            assert!(
                CanvasGpuResources::new(&device, wgpu::TextureFormat::Bgra8UnormSrgb).is_some()
            );
        }
    }

    #[test]
    fn heatmap_texture_row_alignment_calculation() {
        let width = 20u32;
        let unpadded_bytes_per_row = (4 * width) as usize;
        let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT as usize;
        let padded_bytes_per_row = (unpadded_bytes_per_row + align - 1) & !(align - 1);
        assert_eq!(padded_bytes_per_row, 256);
        assert_eq!(padded_bytes_per_row % 256, 0);
    }
}

use wgpu::util::DeviceExt;

pub const MAX_CACHED_TILE_BUFFERS: usize = 128;
pub const MAX_CACHED_TILE_BYTES: usize = 512 * 1024 * 1024;

fn instances_per_binding(storage_limit: u32, buffer_limit: u64) -> usize {
    (u64::from(storage_limit).min(buffer_limit) / std::mem::size_of::<GpuShapeInstance>() as u64)
        as usize
}

#[test]
fn instance_binding_limit_uses_whole_instances_and_both_limits() {
    let stride = std::mem::size_of::<GpuShapeInstance>() as u32;
    assert_eq!(instances_per_binding(3 * stride - 1, u64::MAX), 2);
    assert_eq!(instances_per_binding(u32::MAX, u64::from(stride)), 1);
    assert_eq!(instances_per_binding(stride - 1, u64::MAX), 0);
}

pub struct GpuBufferCacheEntry {
    chunks: Vec<(wgpu::BindGroup, u32)>,
    count: usize,
    pub last_used_frame: u64,
}

pub struct CanvasGpuResources {
    pub pipeline: wgpu::RenderPipeline,
    pub bind_group_layout: wgpu::BindGroupLayout,
    pub uniform_buffer: wgpu::Buffer,
    pub instance_buffers: std::collections::HashMap<GpuBufferKey, GpuBufferCacheEntry>,
    last_uniform_bytes: Option<[u8; std::mem::size_of::<CanvasUniform>()]>,
    last_epoch: Option<u64>,
}

impl CanvasGpuResources {
    pub fn new(device: &wgpu::Device, render_format: wgpu::TextureFormat) -> Option<Self> {
        if device.limits().max_storage_buffers_per_shader_stage < 1 {
            log::warn!("GPU device lacks storage buffers; GPU canvas disabled");
            return None;
        }

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("WGSL_CANVAS_SHADER"),
            source: wgpu::ShaderSource::Wgsl(WGSL_CANVAS_SHADER.into()),
        });

        let bind_group_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Canvas Bind Group Layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Storage { read_only: true },
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Canvas Pipeline Layout"),
            bind_group_layouts: &[&bind_group_layout],
            push_constant_ranges: &[],
        });

        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Canvas Render Pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_main"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: render_format,
                    blend: Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                unclipped_depth: false,
                polygon_mode: wgpu::PolygonMode::Fill,
                conservative: false,
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState {
                count: 1,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            multiview: None,
            cache: None,
        });

        Some(Self::for_pass(device, pipeline, bind_group_layout))
    }

    fn for_pass(
        device: &wgpu::Device,
        pipeline: wgpu::RenderPipeline,
        bind_group_layout: wgpu::BindGroupLayout,
    ) -> Self {
        let uniform_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Canvas Uniform Buffer"),
            size: std::mem::size_of::<CanvasUniform>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        Self {
            pipeline,
            bind_group_layout,
            uniform_buffer,
            instance_buffers: std::collections::HashMap::new(),
            last_uniform_bytes: None,
            last_epoch: None,
        }
    }
}

pub fn device_supports_storage_buffers(device: &wgpu::Device) -> bool {
    device.limits().max_storage_buffers_per_shader_stage >= 1
}

fn tile_scissor(
    uniform: &CanvasUniform,
    tile: Option<chipgeom_format::Rect32>,
    info: &egui::PaintCallbackInfo,
) -> Option<[u32; 4]> {
    let clip = info.clip_rect_in_pixels();
    let (mut left, mut top) = (clip.left_px, clip.top_px);
    let (mut right, mut bottom) = (left + clip.width_px, top + clip.height_px);
    if let Some(tile) = tile {
        let vp = info.viewport_in_pixels();
        // screen_position in WGSL produces logical points. NDC maps those onto
        // egui-wgpu's rounded physical viewport, including its screen offset.
        let edge = |axis: usize, dbu: i32| {
            let center = uniform.world_center_dbu_i[axis];
            let relative = dbu
                .checked_sub(center)
                .map_or_else(|| dbu as f32 - center as f32, |delta| delta as f32)
                - uniform.world_center_dbu_frac[axis];
            let (delta, origin, extent) = if axis == 0 {
                (relative, vp.left_px, vp.width_px)
            } else {
                (-relative, vp.top_px, vp.height_px)
            };
            let point = uniform.canvas_center_px[axis] + delta * uniform.scale_px_per_dbu;
            (origin as f32 + point / uniform.screen_size_px[axis] * extent as f32).round() as i32
        };
        left = left.max(edge(0, tile.lx));
        right = right.min(edge(0, tile.hx));
        top = top.max(edge(1, tile.hy));
        bottom = bottom.min(edge(1, tile.ly));
    }
    (left < right && top < bottom).then(|| {
        [
            left as u32,
            top as u32,
            (right - left) as u32,
            (bottom - top) as u32,
        ]
    })
}

struct HighlightResources(CanvasGpuResources);

pub struct CanvasGpuCallback {
    pub highlight_pass: bool,
    pub tile_bbox: Option<chipgeom_format::Rect32>,
    pub uniform: CanvasUniform,
    pub instances: std::sync::Arc<Vec<GpuShapeInstance>>,
    pub buffer_key: GpuBufferKey,
    pub frame_counter: u64,
    pub target_format: wgpu::TextureFormat,
}

impl egui_wgpu::CallbackTrait for CanvasGpuCallback {
    fn prepare(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        _screen_descriptor: &egui_wgpu::ScreenDescriptor,
        _egui_encoder: &mut wgpu::CommandEncoder,
        callback_resources: &mut egui_wgpu::CallbackResources,
    ) -> Vec<wgpu::CommandBuffer> {
        if !device_supports_storage_buffers(device) {
            return Vec::new();
        }
        if callback_resources.get::<CanvasGpuResources>().is_none() {
            let Some(base) = CanvasGpuResources::new(device, self.target_format) else {
                return Vec::new();
            };
            callback_resources.insert(base);
        }
        let resources = if self.highlight_pass {
            if callback_resources.get::<HighlightResources>().is_none() {
                let base = callback_resources.get::<CanvasGpuResources>().unwrap();
                let overlay = CanvasGpuResources::for_pass(
                    device,
                    base.pipeline.clone(),
                    base.bind_group_layout.clone(),
                );
                callback_resources.insert(HighlightResources(overlay));
            }
            callback_resources
                .get_mut::<HighlightResources>()
                .map(|res| &mut res.0)
        } else {
            callback_resources.get_mut::<CanvasGpuResources>()
        };
        let Some(resources) = resources else {
            return Vec::new();
        };

        let uniform_bytes: [u8; std::mem::size_of::<CanvasUniform>()] =
            bytemuck::cast(self.uniform);
        if resources.last_uniform_bytes.as_ref() != Some(&uniform_bytes) {
            queue.write_buffer(&resources.uniform_buffer, 0, &uniform_bytes);
            resources.last_uniform_bytes = Some(uniform_bytes);
        }

        if self.instances.is_empty() {
            return Vec::new();
        }

        // Evict buffers from old geometry epochs only when the epoch advances.
        if resources.last_epoch != Some(self.buffer_key.geometry_epoch) {
            resources
                .instance_buffers
                .retain(|key, _| key.geometry_epoch == self.buffer_key.geometry_epoch);
            resources.last_epoch = Some(self.buffer_key.geometry_epoch);
        }

        if !resources.instance_buffers.contains_key(&self.buffer_key) {
            let mut cached_bytes = resources
                .instance_buffers
                .values()
                .map(|entry| entry.count as usize * std::mem::size_of::<GpuShapeInstance>())
                .sum::<usize>();
            let incoming_bytes = self.instances.len() * std::mem::size_of::<GpuShapeInstance>();
            while resources.instance_buffers.len() >= MAX_CACHED_TILE_BUFFERS
                || cached_bytes + incoming_bytes > MAX_CACHED_TILE_BYTES
            {
                let Some(oldest_key) = resources
                    .instance_buffers
                    .iter()
                    .filter(|(_, entry)| entry.last_used_frame < self.frame_counter)
                    .min_by_key(|(_, entry)| entry.last_used_frame)
                    .map(|(k, _)| *k)
                else {
                    break;
                };
                if let Some(oldest) = resources.instance_buffers.remove(&oldest_key) {
                    cached_bytes -= oldest.count as usize * std::mem::size_of::<GpuShapeInstance>();
                }
            }

            let limits = device.limits();
            let capacity = instances_per_binding(
                limits.max_storage_buffer_binding_size,
                limits.max_buffer_size,
            );
            if capacity == 0 {
                return Vec::new();
            }
            let chunks = self
                .instances
                .chunks(capacity)
                .map(|instances| {
                    let buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                        label: Some("Canvas Instance Buffer"),
                        contents: bytemuck::cast_slice(instances),
                        usage: wgpu::BufferUsages::STORAGE,
                    });

                    let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                        label: Some("Canvas Bind Group"),
                        layout: &resources.bind_group_layout,
                        entries: &[
                            wgpu::BindGroupEntry {
                                binding: 0,
                                resource: resources.uniform_buffer.as_entire_binding(),
                            },
                            wgpu::BindGroupEntry {
                                binding: 1,
                                resource: buffer.as_entire_binding(),
                            },
                        ],
                    });

                    (bind_group, instances.len() as u32)
                })
                .collect();
            resources.instance_buffers.insert(
                self.buffer_key,
                GpuBufferCacheEntry {
                    chunks,
                    count: self.instances.len(),
                    last_used_frame: self.frame_counter,
                },
            );
        } else {
            if let Some(entry) = resources.instance_buffers.get_mut(&self.buffer_key) {
                entry.last_used_frame = self.frame_counter;
            }
        }

        Vec::new()
    }

    fn paint(
        &self,
        info: egui::PaintCallbackInfo,
        render_pass: &mut wgpu::RenderPass<'static>,
        callback_resources: &egui_wgpu::CallbackResources,
    ) {
        let resources = if self.highlight_pass {
            callback_resources
                .get::<HighlightResources>()
                .map(|res| &res.0)
        } else {
            callback_resources.get::<CanvasGpuResources>()
        };
        let Some(resources) = resources else {
            return;
        };
        if let Some(entry) = resources.instance_buffers.get(&self.buffer_key) {
            if entry.count == 0 {
                return;
            }

            let Some([x, y, width, height]) = tile_scissor(&self.uniform, self.tile_bbox, &info)
            else {
                return;
            };
            render_pass.set_scissor_rect(x, y, width, height);
            render_pass.set_pipeline(&resources.pipeline);
            for (bind_group, count) in &entry.chunks {
                render_pass.set_bind_group(0, bind_group, &[]);
                render_pass.draw(0..6, 0..*count);
            }
        }
    }
}

#[inline]
pub fn pack_gpu_instance(
    geometry: chip_view_db::ShapeGeometry,
    style: chip_display::LayerStyle,
    category: u8,
    context_only: bool,
    layer_slot: u8,
) -> GpuShapeInstance {
    let (rect_dbu, shape_type) = match geometry {
        chip_view_db::ShapeGeometry::Rect(rect) => ([rect.lx, rect.ly, rect.hx, rect.hy], 0u32),
        chip_view_db::ShapeGeometry::Line(line) => {
            ([line.begin.x, line.begin.y, line.end.x, line.end.y], 1u32)
        }
        chip_view_db::ShapeGeometry::Point(point) => ([point.point.x, point.point.y, 0, 0], 2u32),
    };

    let mut fill_rgba = style.rgba;
    fill_rgba[3] = style.fill_alpha;

    let mut frame_rgba = style.frame_rgba;
    frame_rgba[3] = style.frame_alpha;

    let pattern_id = fill_pattern_id(style.fill_pattern);
    let pattern_bits = (shape_type << 16)
        | pattern_id
        | ((category as u32) << 18)
        | (u32::from(context_only) << 23)
        | (u32::from(layer_slot) << 24);

    GpuShapeInstance {
        rect_dbu,
        fill_rgba: pack_rgba_u32(fill_rgba),
        frame_rgba: pack_rgba_u32(frame_rgba),
        pattern_bits,
        width: match geometry {
            chip_view_db::ShapeGeometry::Line(line) => line.width.unsigned_abs() as f32,
            _ => f32::from(style.line_width_px),
        },
    }
}

#[cfg(test)]
pub fn build_gpu_instances(
    shapes: impl Iterator<
        Item = (
            chip_view_db::ShapeGeometry,
            chip_display::LayerStyle,
            u8,
            bool,
            u8,
        ),
    >,
) -> Vec<GpuShapeInstance> {
    let mut instances = Vec::with_capacity(shapes.size_hint().0);
    for (geometry, style, category, context_only, layer_slot) in shapes {
        instances.push(pack_gpu_instance(
            geometry,
            style,
            category,
            context_only,
            layer_slot,
        ));
    }
    instances
}

struct HeatmapGpuResources {
    canvas: CanvasGpuResources,
    // Only one map is active. A weak reference identifies its immutable
    // instance allocation without retaining data from a closed map.
    uploaded: std::sync::Weak<Vec<GpuShapeInstance>>,
    bind_group: Option<wgpu::BindGroup>,
}

pub struct HeatmapGpuCallback {
    pub uniform: CanvasUniform,
    pub instances: std::sync::Arc<Vec<GpuShapeInstance>>,
    pub target_format: wgpu::TextureFormat,
}

impl egui_wgpu::CallbackTrait for HeatmapGpuCallback {
    fn prepare(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        _screen_descriptor: &egui_wgpu::ScreenDescriptor,
        _egui_encoder: &mut wgpu::CommandEncoder,
        callback_resources: &mut egui_wgpu::CallbackResources,
    ) -> Vec<wgpu::CommandBuffer> {
        if !device_supports_storage_buffers(device) {
            return Vec::new();
        }
        if callback_resources.get::<HeatmapGpuResources>().is_none() {
            if let Some(res) = CanvasGpuResources::new(device, self.target_format) {
                callback_resources.insert(HeatmapGpuResources {
                    canvas: res,
                    uploaded: Default::default(),
                    bind_group: None,
                });
            }
        }
        let Some(resources_wrapper) = callback_resources.get_mut::<HeatmapGpuResources>() else {
            return Vec::new();
        };
        let resources = &resources_wrapper.canvas;

        queue.write_buffer(
            &resources.uniform_buffer,
            0,
            bytemuck::bytes_of(&self.uniform),
        );

        if self.instances.is_empty() {
            return Vec::new();
        }

        let current = std::sync::Arc::downgrade(&self.instances);
        if !current.ptr_eq(&resources_wrapper.uploaded) {
            let buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("Heatmap Instance Buffer"),
                contents: bytemuck::cast_slice(&self.instances),
                usage: wgpu::BufferUsages::STORAGE,
            });

            let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("Heatmap Bind Group"),
                layout: &resources.bind_group_layout,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: resources.uniform_buffer.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: buffer.as_entire_binding(),
                    },
                ],
            });

            resources_wrapper.bind_group = Some(bind_group);
            resources_wrapper.uploaded = current;
        }

        Vec::new()
    }

    fn paint(
        &self,
        info: egui::PaintCallbackInfo,
        render_pass: &mut wgpu::RenderPass<'static>,
        callback_resources: &egui_wgpu::CallbackResources,
    ) {
        let Some(resources_wrapper) = callback_resources.get::<HeatmapGpuResources>() else {
            return;
        };
        if let Some(bind_group) = &resources_wrapper.bind_group {
            let clip = info.clip_rect_in_pixels();
            let clip_min_x = clip.left_px.max(0) as u32;
            let clip_min_y = clip.top_px.max(0) as u32;
            let clip_w = clip.width_px.max(0) as u32;
            let clip_h = clip.height_px.max(0) as u32;

            if clip_w > 0 && clip_h > 0 {
                render_pass.set_scissor_rect(clip_min_x, clip_min_y, clip_w, clip_h);
            }

            render_pass.set_pipeline(&resources_wrapper.canvas.pipeline);
            render_pass.set_bind_group(0, bind_group, &[]);
            render_pass.draw(0..6, 0..self.instances.len() as u32);
        }
    }
}

#[test]
#[cfg_attr(not(feature = "render-pixel-tests"), ignore)]
fn large_highlight_pass_chunks_and_reuses_device_buffers() {
    use bytemuck::Zeroable;
    use egui_wgpu::CallbackTrait;
    let instance = wgpu::Instance::new(&Default::default());
    let Some(adapter) = pollster::block_on(instance.request_adapter(&Default::default())) else {
        eprintln!("Skipping highlight upload test: no graphics adapter");
        return;
    };
    let limits = wgpu::Limits {
        max_storage_buffer_binding_size: 65536,
        ..Default::default()
    };
    let (device, queue) = pollster::block_on(adapter.request_device(
        &wgpu::DeviceDescriptor {
            required_limits: limits,
            ..Default::default()
        },
        None,
    ))
    .unwrap();
    let key = GpuBufferKey {
        geometry_epoch: 1,
        tile_x: 0,
        tile_y: 0,
        zoom_tier: 0,
        layer_visibility_hash: 0,
        object_visibility_bits: 0,
    };
    let mut callback = CanvasGpuCallback {
        highlight_pass: true,
        tile_bbox: None,
        uniform: CanvasUniform::zeroed(),
        instances: std::sync::Arc::new(vec![GpuShapeInstance::zeroed(); 100_001]),
        buffer_key: key,
        frame_counter: 1,
        target_format: wgpu::TextureFormat::Rgba8Unorm,
    };
    let mut resources = egui_wgpu::CallbackResources::default();
    let screen = egui_wgpu::ScreenDescriptor {
        size_in_pixels: [640, 480],
        pixels_per_point: 1.0,
    };
    let mut encoder = device.create_command_encoder(&Default::default());
    let mut prepare = |callback: &CanvasGpuCallback,
                       resources: &mut egui_wgpu::CallbackResources| {
        callback.prepare(&device, &queue, &screen, &mut encoder, resources);
        let cache = &resources
            .get::<HighlightResources>()
            .unwrap()
            .0
            .instance_buffers;
        assert_eq!(cache.len(), 1);
        let entry = &cache[&callback.buffer_key];
        assert_eq!(entry.chunks.iter().map(|(_, n)| n).sum::<u32>(), 100_001);
        assert!(entry
            .chunks
            .iter()
            .all(|(_, n)| *n as usize * size_of::<GpuShapeInstance>() <= 65536));
        entry.chunks[0].0.clone()
    };
    let first = prepare(&callback, &mut resources);
    callback.frame_counter += 1;
    callback.uniform.canvas_center_px[0] += 1.0;
    assert_eq!(first, prepare(&callback, &mut resources));
    callback.buffer_key.geometry_epoch += 1;
    assert_ne!(first, prepare(&callback, &mut resources));
}

#[cfg(test)]
pub(crate) fn render_offscreen_2d_rgba(
    instances: &[GpuShapeInstance],
    uniform: CanvasUniform,
    width: u32,
    height: u32,
) -> Option<(String, Vec<u8>)> {
    use wgpu::util::DeviceExt;

    let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
    let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
        power_preference: wgpu::PowerPreference::HighPerformance,
        ..Default::default()
    }))?;
    let info = adapter.get_info();
    let adapter_desc = format!("{} ({:?}, {:?})", info.name, info.backend, info.device_type);
    let (device, queue) =
        pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor::default(), None))
            .ok()?;
    let resources = CanvasGpuResources::new(&device, wgpu::TextureFormat::Rgba8Unorm)?;
    queue.write_buffer(&resources.uniform_buffer, 0, bytemuck::bytes_of(&uniform));

    let max_per_chunk = instances_per_binding(
        device.limits().max_storage_buffer_binding_size,
        device.limits().max_buffer_size,
    );
    let mut chunks = Vec::new();
    for slice in instances.chunks(max_per_chunk.max(1)) {
        if slice.is_empty() {
            continue;
        }
        let buf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("offscreen 2d test chunk"),
            contents: bytemuck::cast_slice(slice),
            usage: wgpu::BufferUsages::STORAGE,
        });
        let bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &resources.bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: resources.uniform_buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: buf.as_entire_binding(),
                },
            ],
        });
        chunks.push((bg, slice.len() as u32));
    }

    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("offscreen 2d test target"),
        size: wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = texture.create_view(&Default::default());
    let unpadded_bpr = width * 4;
    let padded_bpr = unpadded_bpr.div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT)
        * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
    let readback = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("offscreen 2d readback"),
        size: u64::from(padded_bpr) * u64::from(height),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("offscreen 2d pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(&resources.pipeline);
        for (bg, count) in &chunks {
            pass.set_bind_group(0, bg, &[]);
            pass.draw(0..6, 0..*count);
        }
    }
    encoder.copy_texture_to_buffer(
        texture.as_image_copy(),
        wgpu::TexelCopyBufferInfo {
            buffer: &readback,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(padded_bpr),
                rows_per_image: Some(height),
            },
        },
        texture.size(),
    );
    queue.submit([encoder.finish()]);
    let (tx, rx) = std::sync::mpsc::channel();
    readback.slice(..).map_async(wgpu::MapMode::Read, move |r| {
        let _ = tx.send(r);
    });
    device.poll(wgpu::Maintain::Wait);
    rx.recv().ok()?.ok()?;
    let mapped = readback.slice(..).get_mapped_range();
    let mut out = Vec::with_capacity((unpadded_bpr * height) as usize);
    for row in 0..height as usize {
        let start = row * padded_bpr as usize;
        out.extend_from_slice(&mapped[start..start + unpadded_bpr as usize]);
    }
    Some((adapter_desc, out))
}
