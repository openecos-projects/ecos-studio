use std::sync::Arc;

use crate::camera3d::OrbitCamera;
use crate::canvas_gpu::pack_rgba_u32;

pub const MAX_3D_INSTANCES: usize = 2_500_000;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Hash)]
pub enum ShadingStyle {
    #[default]
    Normal = 0,
    Cartoon = 1,
    Tech = 2,
    Iridescent = 3,
    Translucent = 4,
}

impl ShadingStyle {
    pub const ALL: &'static [ShadingStyle] = &[
        ShadingStyle::Normal,
        ShadingStyle::Cartoon,
        ShadingStyle::Tech,
        ShadingStyle::Iridescent,
        ShadingStyle::Translucent,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::Normal => "Normal",
            Self::Cartoon => "Cartoon",
            Self::Tech => "Tech",
            Self::Iridescent => "Iridescent",
            Self::Translucent => "Translucent",
        }
    }
}

#[repr(C, align(16))]
#[derive(Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub struct CanvasUniform3d {
    pub view_proj: [[f32; 4]; 4],
    pub camera_pos: [f32; 3],
    pub z_scale: f32,
    pub light_dir: [f32; 3],
    pub distance: f32,
    pub bg_color: [f32; 4],
    pub render_flags: u32,
    pub _pad_slice: u32,
    pub shading_mode: u32,
    pub time: f32,
    pub lighting_mode: u32,
    pub replay_full_layers_from: f32,
    pub replay_full_layers_to: f32,
    pub object_visibility_mask: u32,
    pub replay_classes_from: [f32; 4],
    pub replay_classes_to: [f32; 4],
    pub replay_band_from: [f32; 4],
    pub replay_band_to: [f32; 4],
    /// Layer transition fraction, DRC glare reduction, two unused components.
    pub replay_blend: [f32; 4],
    pub slice_min: [f32; 4],
    pub slice_max: [f32; 4],
    pub layer_visibility_mask: [u32; 4],
}

#[repr(C)]
#[derive(Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub struct GpuShapeInstance3d {
    pub rect_dbu: [i32; 4],
    pub z0: f32,
    pub z1: f32,
    pub fill_rgba: u32,
    pub material_params: u32,
    pub semantic_info: u32,
    pub flags: u32,
    pub _pad: [u32; 2],
    /// World-coordinate animation start; zero duration keeps static viewer behavior.
    pub from_rect: [f32; 4],
    pub animation: [f32; 4], // start, duration, mode (1 reveal, 2 move), reserved
}

impl CanvasUniform3d {
    pub fn from_camera(
        camera: OrbitCamera,
        aspect: f32,
        bg_color: [f32; 4],
        show_grid: bool,
        show_fog: bool,
        slice: crate::slice3d::SliceBounds,
        shading_style: ShadingStyle,
        lighting_preset: chip_display::LightingPreset,
        time: f32,
    ) -> Self {
        let view_proj = camera.view_proj(aspect);
        let light = match lighting_preset {
            chip_display::LightingPreset::Laboratory => {
                crate::camera3d::Vec3::new(0.0, 0.0, 1.0).normalized()
            }
            chip_display::LightingPreset::Dramatic => {
                crate::camera3d::Vec3::new(0.70, -0.45, 0.55).normalized()
            }
            chip_display::LightingPreset::Blueprint => {
                crate::camera3d::Vec3::new(0.20, -0.20, 0.95).normalized()
            }
            chip_display::LightingPreset::Softbox => {
                crate::camera3d::Vec3::new(0.35, -0.35, 0.85).normalized()
            }
            chip_display::LightingPreset::Studio => {
                crate::camera3d::Vec3::new(0.45, -0.25, 0.86).normalized()
            }
        };
        let mut flags = 0u32;
        if show_grid {
            flags |= 1;
        }
        if show_fog {
            flags |= 2;
        }
        Self {
            view_proj: view_proj.cols,
            camera_pos: camera.eye().to_array(),
            z_scale: camera.z_scale,
            light_dir: light.to_array(),
            distance: camera.distance,
            bg_color,
            render_flags: flags,
            _pad_slice: 0,
            shading_mode: shading_style as u32,
            time,
            lighting_mode: lighting_preset as u32,
            replay_full_layers_from: 1.,
            replay_full_layers_to: 1.,
            object_visibility_mask: u32::MAX,
            replay_classes_from: [1.0; 4],
            replay_classes_to: [1.0; 4],
            replay_band_from: [-f32::MAX, f32::MAX, 1.0, 1.0],
            replay_band_to: [-f32::MAX, f32::MAX, 1.0, 1.0],
            replay_blend: [0.0; 4],
            slice_min: slice.min,
            slice_max: slice.max,
            layer_visibility_mask: [u32::MAX; 4],
        }
    }
}

#[cfg(test)]
fn build_gpu_instances_3d(
    shapes: impl Iterator<
        Item = (
            chip_view_db::ShapeGeometry,
            chip_display::LayerStyle,
            f32,
            f32,
        ),
    >,
) -> Vec<GpuShapeInstance3d> {
    shapes
        .filter_map(|(geometry, style, z0, z1)| {
            pack_gpu_instance_3d(
                geometry,
                style,
                chip_display::LayerRole::Metal { level: 1 },
                z0,
                z1,
                0,
            )
        })
        .take(MAX_3D_INSTANCES)
        .collect()
}

pub(crate) fn pack_gpu_instance_3d(
    geometry: chip_view_db::ShapeGeometry,
    style: chip_display::LayerStyle,
    role: chip_display::LayerRole,
    z0: f32,
    z1: f32,
    extra_flags: u32,
) -> Option<GpuShapeInstance3d> {
    let (rect_dbu, flags) = geometry_to_instance(geometry)?;
    let material = chip_display::MaterialKind::from_role(role);
    let params = material.default_params();
    Some(GpuShapeInstance3d {
        rect_dbu,
        z0,
        z1: z1.max(z0 + 1.0),
        fill_rgba: pack_rgba_u32(layer_style_rgba_3d(&style, params.alpha)),
        material_params: chip_display::MaterialKind::pack_params(params),
        semantic_info: chip_display::MaterialKind::pack_semantic_info(
            role,
            material,
            0,
            style.layer_id,
        ),
        flags: flags | extra_flags,
        _pad: [0, 0],
        from_rect: [0.0; 4],
        animation: [0.0; 4],
    })
}

pub fn slab_instance(
    rect: chipgeom_format::Rect32,
    z0: f32,
    z1: f32,
    rgba: [u8; 4],
    material_params: u32,
    semantic_info: u32,
    flags: u32,
) -> GpuShapeInstance3d {
    GpuShapeInstance3d {
        rect_dbu: [rect.lx, rect.ly, rect.hx, rect.hy],
        z0,
        z1: z1.max(z0 + 1.0),
        fill_rgba: pack_rgba_u32(rgba),
        material_params,
        semantic_info,
        flags,
        _pad: [0, 0],
        from_rect: [0.0; 4],
        animation: [0.0; 4],
    }
}

pub fn layer_style_rgba_3d(style: &chip_display::LayerStyle, _alpha: f32) -> [u8; 4] {
    let rgb = if style.fill_alpha == 0 {
        [
            style.frame_rgba[0],
            style.frame_rgba[1],
            style.frame_rgba[2],
        ]
    } else {
        [style.rgba[0], style.rgba[1], style.rgba[2]]
    };
    [rgb[0], rgb[1], rgb[2], 255]
}

pub(crate) fn geometry_to_instance(
    geometry: chip_view_db::ShapeGeometry,
) -> Option<([i32; 4], u32)> {
    match geometry {
        chip_view_db::ShapeGeometry::Rect(rect) => {
            if rect.hx <= rect.lx || rect.hy <= rect.ly {
                return None;
            }
            Some(([rect.lx, rect.ly, rect.hx, rect.hy], 0))
        }
        chip_view_db::ShapeGeometry::Line(line) => Some((line_to_rect_dbu(line), 1)),
        chip_view_db::ShapeGeometry::Point(point) => {
            let half = 80;
            Some((
                [
                    point.point.x.saturating_sub(half),
                    point.point.y.saturating_sub(half),
                    point.point.x.saturating_add(half),
                    point.point.y.saturating_add(half),
                ],
                2,
            ))
        }
    }
}

fn line_to_rect_dbu(line: chipgeom_format::LinePayload) -> [i32; 4] {
    let width = line.width.abs().max(80);
    let half = (width / 2).max(40);
    if line.begin.y == line.end.y {
        let y = line.begin.y;
        [
            line.begin.x.min(line.end.x),
            y.saturating_sub(half),
            line.begin.x.max(line.end.x),
            y.saturating_add(half),
        ]
    } else if line.begin.x == line.end.x {
        let x = line.begin.x;
        [
            x.saturating_sub(half),
            line.begin.y.min(line.end.y),
            x.saturating_add(half),
            line.begin.y.max(line.end.y),
        ]
    } else {
        [
            line.begin.x.min(line.end.x).saturating_sub(half),
            line.begin.y.min(line.end.y).saturating_sub(half),
            line.begin.x.max(line.end.x).saturating_add(half),
            line.begin.y.max(line.end.y).saturating_add(half),
        ]
    }
}

pub const FLAG_GROUND_GRID: u32 = 4;
pub const FLAG_SELECTED: u32 = 8;
pub const FLAG_HIGHLIGHTED: u32 = 16;
pub const FLAG_REPLAY_FULL_LAYERS: u32 = 1024;
pub const RENDER_FLAG_IO_MACRO_EXEMPT_SLICE: u32 = 4;
pub const FLAG_REPLAY_CHANGED: u32 = 512;
pub const FLAG_OVERVIEW_SAMPLE: u32 = 2048;
pub const REPLAY_LAYER_SLOTS: u32 = 16;
pub const SHOW_OVERVIEW_TILES: u32 = 8;
pub const FLAG_OVERVIEW_TILE: u32 = 64;
pub const FLAG_CLOCK_TREE_PARENT: u32 = 128;
pub const FLAG_CLOCK_TREE_CHILD: u32 = 256;

pub fn ground_grid_instance(world: chipgeom_format::Rect32) -> GpuShapeInstance3d {
    let diag = die_diagonal(world);
    let pad = (diag * 2.5).max(100_000.0) as i32;
    GpuShapeInstance3d {
        rect_dbu: [
            world.lx.saturating_sub(pad),
            world.ly.saturating_sub(pad),
            world.hx.saturating_add(pad),
            world.hy.saturating_add(pad),
        ],
        z0: -2.0,
        z1: 0.0,
        fill_rgba: pack_rgba_u32([40, 45, 55, 255]),
        material_params: 0,
        semantic_info: 0,
        flags: FLAG_GROUND_GRID,
        _pad: [0, 0],
        from_rect: [0.0; 4],
        animation: [0.0; 4],
    }
}

const WGSL_SCENE_SHADER: &str = r#"
struct Uniform3d {
    view_proj: mat4x4<f32>,
    camera_pos: vec3<f32>,
    z_scale: f32,
    light_dir: vec3<f32>,
    distance: f32,
    bg_color: vec4<f32>,
    render_flags: u32,
    _pad_slice: u32,
    shading_mode: u32,
    time: f32,
    lighting_mode: u32,
    replay_full_layers_from:f32,
    replay_full_layers_to:f32,
    object_visibility_mask: u32,
    replay_classes_from: vec4<f32>,
    replay_classes_to: vec4<f32>,
    replay_band_from: vec4<f32>,
    replay_band_to: vec4<f32>,
    replay_blend: vec4<f32>,
    slice_min: vec4<f32>,
    slice_max: vec4<f32>,
    layer_visibility_mask: vec4<u32>,
};

struct Instance3d {
    rect_dbu: vec4<i32>,
    z0: f32,
    z1: f32,
    fill_rgba: u32,
    material_params: u32,
    semantic_info: u32,
    flags: u32,
    _pad0: u32,
    _pad1: u32,
    from_rect: vec4<f32>,
    animation: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u_scene: Uniform3d;
@group(0) @binding(1) var<storage, read> s_instances: array<Instance3d>;

struct VertexOutput {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) world_normal: vec3<f32>,
    @location(1) world_position: vec3<f32>,
    @location(2) @interpolate(flat) instance_idx: u32,
};

fn unpack_rgba(packed: u32) -> vec4<f32> {
    let r = f32(packed & 0xFFu) / 255.0;
    let g = f32((packed >> 8u) & 0xFFu) / 255.0;
    let b = f32((packed >> 16u) & 0xFFu) / 255.0;
    let a = f32((packed >> 24u) & 0xFFu) / 255.0;
    return vec4<f32>(r, g, b, a);
}

struct MaterialUnpacked {
    metalness: f32,
    roughness: f32,
    specular: f32,
    emission: f32,
    role_id: u32,
    material_kind: u32,
    layer_level: u32,
    layer_id: u32,
};

fn unpack_material(inst: Instance3d) -> MaterialUnpacked {
    var out: MaterialUnpacked;
    out.metalness = f32(inst.material_params & 0xFFu) / 255.0;
    out.roughness = f32((inst.material_params >> 8u) & 0xFFu) / 255.0;
    out.specular = f32((inst.material_params >> 16u) & 0xFFu) / 255.0;
    out.emission = f32((inst.material_params >> 24u) & 0xFFu) / 255.0;

    out.role_id = inst.semantic_info & 0xFFu;
    out.material_kind = (inst.semantic_info >> 8u) & 0xFFu;
    out.layer_level = (inst.semantic_info >> 16u) & 0xFFu;
    out.layer_id = (inst.semantic_info >> 24u) & 0xFFu;
    return out;
}

fn fresnel_schlick(cos_theta: f32, f0: vec3<f32>) -> vec3<f32> {
    return f0 + (vec3<f32>(1.0) - f0) * pow(clamp(1.0 - cos_theta, 0.0, 1.0), 5.0);
}

fn spectral_rainbow(t: f32) -> vec3<f32> {
    // Continuous visible spectrum mapping: Red -> Orange -> Gold -> Green -> Cyan -> Blue -> Violet -> Magenta
    let p = fract(t);
    let r = clamp(abs(p * 6.0 - 3.0) - 1.0, 0.0, 1.0);
    let g = clamp(2.0 - abs(p * 6.0 - 2.0), 0.0, 1.0);
    let b = clamp(2.0 - abs(p * 6.0 - 4.0), 0.0, 1.0);
    let rose = pow(sin(p * 3.14159), 2.0) * 0.12;
    return clamp(vec3<f32>(r, g, b) + vec3<f32>(rose * 0.6, 0.0, rose), vec3<f32>(0.0), vec3<f32>(1.0));
}

fn material_iridescence_weight(material_kind: u32) -> f32 {
    if material_kind == 7u { return 0.70; } // Passivation (strongest optical interference)
    if material_kind == 2u { return 0.35; } // Copper (broad gold -> violet -> blue)
    if material_kind == 3u || material_kind == 11u { return 0.28; } // Aluminum / RDL
    if material_kind == 5u { return 0.20; } // Poly
    if material_kind == 0u { return 0.12; } // Silicon
    if material_kind == 4u || material_kind == 6u { return 0.08; } // Tungsten / Via
    return 0.0;
}

struct LightingResult {
    key_diffuse: vec3<f32>,
    fill_diffuse: vec3<f32>,
    ambient_diffuse: vec3<f32>,
    key_specular: f32,
    rim_factor: f32,
};

fn compute_lighting(n: vec3<f32>, v: vec3<f32>, l_world: vec3<f32>, mode: u32, roughness: f32) -> LightingResult {
    var res: LightingResult;
    let n_dot_v = max(dot(n, v), 0.0);
    let spec_power = mix(24.0, 96.0, 1.0 - roughness);

    let key_dir = normalize(l_world);
    let key_ndotl = max(dot(n, key_dir), 0.0);

    let fill_dir = normalize(vec3<f32>(-key_dir.x * 0.5, -key_dir.y * 0.5, 0.85));
    let fill_ndotl = max(dot(n, fill_dir), 0.0);

    let h = normalize(key_dir + v);
    let n_dot_h = max(dot(n, h), 0.0);
    let spec = pow(n_dot_h, spec_power);

    let up = n.z * 0.5 + 0.5;

    let is_sidewall = 1.0 - max(n.z, 0.0);
    let rim_term = is_sidewall * pow(1.0 - n_dot_v, 2.5);

    if mode == 1u {
        res.key_diffuse = vec3<f32>(0.45 * key_ndotl);
        res.fill_diffuse = vec3<f32>(0.30 * fill_ndotl);
        res.ambient_diffuse = vec3<f32>(mix(0.70, 0.90, up));
        res.key_specular = spec * 0.15;
        res.rim_factor = 0.04 * rim_term;
    } else if mode == 2u {
        res.key_diffuse = vec3<f32>(1.00, 0.96, 0.92) * (0.80 * pow(key_ndotl, 1.1));
        res.fill_diffuse = vec3<f32>(0.85, 0.92, 1.00) * (0.35 * fill_ndotl);
        res.ambient_diffuse = vec3<f32>(mix(0.40, 0.60, up));
        res.key_specular = spec * 0.45;
        res.rim_factor = 0.20 * rim_term;
    } else if mode == 3u {
        res.key_diffuse = vec3<f32>(0.75, 0.92, 1.00) * (0.55 * key_ndotl);
        res.fill_diffuse = vec3<f32>(0.40, 0.65, 0.90) * (0.35 * fill_ndotl);
        res.ambient_diffuse = vec3<f32>(mix(0.55, 0.75, up)) * vec3<f32>(0.75, 0.9, 1.0);
        res.key_specular = spec * 0.35;
        res.rim_factor = 0.25 * rim_term;
    } else if mode == 4u {
        res.key_diffuse = vec3<f32>(1.00, 0.98, 0.95) * (0.50 * smoothstep(0.0, 0.8, key_ndotl));
        res.fill_diffuse = vec3<f32>(0.92, 0.96, 1.00) * (0.40 * fill_ndotl);
        res.ambient_diffuse = vec3<f32>(mix(0.65, 0.80, up));
        res.key_specular = spec * 0.25;
        res.rim_factor = 0.15 * rim_term;
    } else {
        let warm_key = vec3<f32>(1.00, 0.96, 0.90) * (0.65 * key_ndotl);
        let cool_fill = vec3<f32>(0.88, 0.94, 1.00) * (0.35 * fill_ndotl);
        res.key_diffuse = warm_key;
        res.fill_diffuse = cool_fill;
        res.ambient_diffuse = vec3<f32>(mix(0.60, 0.78, up));
        res.key_specular = spec * 0.35;
        res.rim_factor = 0.18 * rim_term;
    }
    return res;
}

@vertex
fn vs_main(
    @builtin(vertex_index) vertex_index: u32,
    @builtin(instance_index) instance_index: u32,
) -> VertexOutput {
    let face = vertex_index / 6u;
    let corner = vertex_index % 6u;

    var out: VertexOutput;
    out.instance_idx = instance_index;

    let inst = s_instances[instance_index];
    var face_normals = array<vec3<f32>, 6>(
        vec3<f32>(0.0, 0.0, -1.0),
        vec3<f32>(0.0, 0.0, 1.0),
        vec3<f32>(0.0, -1.0, 0.0),
        vec3<f32>(0.0, 1.0, 0.0),
        vec3<f32>(-1.0, 0.0, 0.0),
        vec3<f32>(1.0, 0.0, 0.0),
    );
    var face_uvs = array<vec2<f32>, 6>(
        vec2<f32>(0.0, 0.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(0.0, 0.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(0.0, 1.0),
    );

    let uv = face_uvs[corner];
    var min_xy = vec2<f32>(f32(inst.rect_dbu.x), f32(inst.rect_dbu.y));
    var max_xy = vec2<f32>(f32(inst.rect_dbu.z), f32(inst.rect_dbu.w));
    if inst.animation.y > 0.0 {
        let t = clamp((u_scene.time - inst.animation.x) / inst.animation.y, 0.0, 1.0);
        let f = t * t * (3.0 - 2.0 * t);
        min_xy = mix(inst.from_rect.xy, min_xy, f);
        max_xy = mix(inst.from_rect.zw, max_xy, f);
    }
    // Intersect the box before building its faces so cross-sections have caps.
    var lower = vec3<f32>(min_xy, inst.z0 * u_scene.z_scale);
    var upper = vec3<f32>(max_xy, inst.z1 * u_scene.z_scale);
    if !full_layers_enabled(inst) {
        lower=max(lower,u_scene.slice_min.xyz);
        upper=min(upper,u_scene.slice_max.xyz);
    }
    let slot = select(inst._pad0, inst._pad0 >> 16u,(u_scene.render_flags & 16u)!=0u);
    let hidden_layer = slot < 128u && (u_scene.layer_visibility_mask[(slot / 32u) % 4u] & (1u << (slot % 32u))) == 0u;
    let hidden_object = u_scene.object_visibility_mask != 0xffffffffu && inst._pad1 < 32u && (u_scene.object_visibility_mask & (1u << inst._pad1)) == 0u;
    let show_tiles=(u_scene.render_flags & 8u)!=0u;
    let hide_lod = (show_tiles && (inst.flags & 2048u)!=0u) || (!show_tiles && (inst.flags & 64u)!=0u);
    if hide_lod || hidden_object || (hidden_layer && !full_layers_enabled(inst)) || any(lower > upper) || (inst.flags & 4u) != 0u {
        out.clip_position = vec4<f32>(2.0, 2.0, 2.0, 1.0);
        out.world_normal = vec3<f32>(0.0, 0.0, 1.0);
        out.world_position = vec3<f32>(0.0);
        return out;
    }
    min_xy = lower.xy;
    max_xy = upper.xy;
    let z0 = lower.z;
    let z1 = upper.z;

    var position = vec3<f32>(0.0);
    if face == 0u {
        position = vec3<f32>(mix(min_xy.x, max_xy.x, uv.x), mix(min_xy.y, max_xy.y, 1.0 - uv.y), z0);
    } else if face == 1u {
        position = vec3<f32>(mix(min_xy.x, max_xy.x, uv.x), mix(min_xy.y, max_xy.y, uv.y), z1);
    } else if face == 2u {
        position = vec3<f32>(mix(min_xy.x, max_xy.x, uv.x), min_xy.y, mix(z0, z1, uv.y));
    } else if face == 3u {
        position = vec3<f32>(mix(max_xy.x, min_xy.x, uv.x), max_xy.y, mix(z0, z1, uv.y));
    } else if face == 4u {
        position = vec3<f32>(min_xy.x, mix(max_xy.y, min_xy.y, uv.x), mix(z0, z1, uv.y));
    } else {
        position = vec3<f32>(max_xy.x, mix(min_xy.y, max_xy.y, uv.x), mix(z0, z1, uv.y));
    }

    out.clip_position = u_scene.view_proj * vec4<f32>(position, 1.0);
    out.world_normal = face_normals[face];
    out.world_position = position;
    return out;
}

fn full_layers_enabled(inst: Instance3d) -> bool {
    return ((inst.flags & 1024u) != 0u) && ((u_scene.render_flags & 4u) != 0u);
}
fn replay_coverage(inst: Instance3d, classes: vec4<f32>, band: vec4<f32>) -> f32 {
    if full_layers_enabled(inst) { return 1.0; }
    let z = (inst.z0 + inst.z1) * 0.5;
    var coverage = 1.0;
    if z < band.x { coverage = band.z; }
    if z > band.y { coverage = band.w; }
    return coverage * classes[min(inst._pad1, 3u)];
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    let pixel_size_dbu = max(fwidth(in.world_position.x), fwidth(in.world_position.y));
    let inst = s_instances[in.instance_idx];
    let is_full_layers = full_layers_enabled(inst);
    var full_layer_luma = mix(u_scene.replay_full_layers_from, u_scene.replay_full_layers_to, u_scene.replay_blend.x);
    var coverage = mix(
        replay_coverage(inst, u_scene.replay_classes_from, u_scene.replay_band_from),
        replay_coverage(inst, u_scene.replay_classes_to, u_scene.replay_band_to),
        u_scene.replay_blend.x);
    // Reveal intervals identify changed routing even when touched flags are absent.
    let is_active_route = inst.animation.z == 1.0 && inst._pad1 == 2u;
    let reroute = u_scene.replay_blend.w;
    if reroute > 0.01 {
        if is_active_route {
            coverage = 1.0;
        } else if is_full_layers {
            full_layer_luma *= mix(1.0, 0.72, reroute);
        } else {
            coverage *= mix(1.0, 0.22, reroute);
        }
    }
    let staged_reveal = inst.animation.z == 1.0;
    let reveal_t = clamp((u_scene.time - inst.animation.x) / max(inst.animation.y, 0.0001), 0.0, 1.0);
    if staged_reveal && !is_full_layers {
        coverage *= smoothstep(0.0, 1.0, reveal_t);
    }
    // Coverage fade also removes depth samples, so hidden power metal cannot
    // occlude cells. Stable screen-space dithering needs neither sorted copies
    // of the scene nor a wall-clock animation; the target is supersampled.
    let bayer = array<f32, 16>(0.5, 8.5, 2.5, 10.5, 12.5, 4.5, 14.5, 6.5,
        3.5, 11.5, 1.5, 9.5, 15.5, 7.5, 13.5, 5.5);
    let pixel = vec2<u32>(in.clip_position.xy) % vec2<u32>(4u);
    if coverage <= bayer[pixel.y * 4u + pixel.x] / 16.0 { discard; }

    if ((inst.flags & 4u) != 0u) {
        discard;
    }

    // Allow rounding in perspective interpolation along the generated caps.
    let epsilon = max(abs(in.world_position) * 0.00000025, vec3<f32>(0.0001));
    if !is_full_layers && (any(in.world_position < u_scene.slice_min.xyz - epsilon)
        || any(in.world_position > u_scene.slice_max.xyz + epsilon)) {
        discard;
    }

    let mat = unpack_material(inst);
    let rgba = unpack_rgba(inst.fill_rgba);
    let albedo = rgba.rgb;
    let n = normalize(in.world_normal);
    let v = normalize(u_scene.camera_pos - in.world_position);
    let l_world = normalize(u_scene.light_dir);
    let n_dot_v = max(dot(n, v), 0.0);
    let is_sidewall = 1.0 - max(n.z, 0.0);

    let lighting = compute_lighting(n, v, l_world, u_scene.lighting_mode, mat.roughness);

    let is_via_mat = (mat.material_kind == 6u || mat.role_id == 2u || (mat.role_id >= 50u && mat.role_id <= 80u));
    let contact_ao = select(1.0, 0.82, is_via_mat && is_sidewall > 0.8);

    let feature_w_px = f32(inst.rect_dbu.z - inst.rect_dbu.x) / max(pixel_size_dbu, 1.0);
    let feature_h_px = f32(inst.rect_dbu.w - inst.rect_dbu.y) / max(pixel_size_dbu, 1.0);
    let min_feature_px = min(feature_w_px, feature_h_px);
    let freq_damp = smoothstep(1.0, 5.0, min_feature_px);

    let is_overview = (inst.flags & 64u) != 0u;
    let feature_fade = select(smoothstep(4.0, 12.0, min_feature_px), 0.0, is_overview);

    var bounds = vec4<f32>(inst.rect_dbu);
    if inst.animation.y > 0.0 {
        let t = clamp((u_scene.time - inst.animation.x) / inst.animation.y, 0.0, 1.0);
        bounds = mix(inst.from_rect, bounds, t * t * (3.0 - 2.0 * t));
    }
    let pos_xy = in.world_position.xy;
    let d_min = min(abs(pos_xy.x - bounds.x), abs(pos_xy.y - bounds.y));
    let d_max = min(abs(pos_xy.x - bounds.z), abs(pos_xy.y - bounds.w));
    let edge_dist_px = min(d_min, d_max) / max(pixel_size_dbu, 1.0);
    let bevel_edge = smoothstep(1.5, 0.0, edge_dist_px) * feature_fade * max(n.z, 0.0) * 0.08 * freq_damp;

    var color = albedo;
    var alpha = 1.0;

    if (u_scene.shading_mode == 0u) {
        let f0 = mix(vec3<f32>(0.04 * mat.specular), albedo, mat.metalness);
        let f_term = mix(f0, vec3<f32>(1.0), pow(1.0 - n_dot_v, 5.0) * is_sidewall * freq_damp);

        let total_diffuse = albedo * mix(1.0, 0.88, mat.metalness) * (lighting.key_diffuse + lighting.fill_diffuse + lighting.ambient_diffuse);
        let total_specular = (f_term * lighting.key_specular + vec3<f32>(lighting.rim_factor * (mat.metalness * 0.25 + 0.15))) * freq_damp;

        color = (total_diffuse * contact_ao + total_specular + albedo * bevel_edge) + vec3<f32>(mat.emission);
        alpha = 1.0;

    } else if (u_scene.shading_mode == 1u) {
        let n_dot_l = max(dot(n, l_world), 0.0);
        let cel_step = select(select(select(0.55, 0.80, n_dot_l > 0.15), 1.05, n_dot_l > 0.45), 1.30, n_dot_l > 0.75);

        let is_edge = n_dot_v < 0.26 && is_sidewall > 0.5 && freq_damp > 0.5;
        let edge_tint = albedo * 0.28;
        let base_cel = albedo * cel_step * contact_ao + vec3<f32>(max(n.z, 0.0) * 0.15);

        color = select(base_cel, edge_tint, is_edge);
        alpha = 1.0;

    } else if (u_scene.shading_mode == 2u) {
        var sem_color = albedo;
        if (mat.material_kind == 2u || mat.material_kind == 3u) {
            sem_color = vec3<f32>(0.0, 0.85, 1.0);
        } else if (mat.material_kind == 11u || mat.role_id >= 90u) {
            sem_color = vec3<f32>(1.0, 0.75, 0.15);
        } else if (mat.material_kind == 6u) {
            sem_color = vec3<f32>(0.15, 0.50, 1.0);
        } else if (mat.material_kind == 5u) {
            sem_color = vec3<f32>(0.85, 0.0, 1.0);
        } else if (mat.material_kind == 9u) {
            sem_color = vec3<f32>(0.0, 0.90, 0.45);
        } else if (mat.material_kind == 8u) {
            sem_color = vec3<f32>(1.0, 0.15, 0.25);
        }

        let edge_glow = pow(1.0 - n_dot_v, 2.0) * 1.5 * is_sidewall * freq_damp;
        let body_tint = sem_color * 0.75;

        color = body_tint + sem_color * edge_glow;
        alpha = mix(0.45, 0.95, clamp(edge_glow, 0.0, 1.0));

    } else if (u_scene.shading_mode == 3u) {
        // Continuous thin-film optical shift without cyclic rings
        let view_tilt = clamp(1.0 - n_dot_v, 0.0, 1.0);
        let fresnel_irid = pow(view_tilt, 2.4);

        let phase = view_tilt * 0.40 + in.world_position.z * 0.0008;

        let spectral_color = spectral_rainbow(phase);
        let irid_weight = material_iridescence_weight(mat.material_kind);
        let iridescence_strength = fresnel_irid * irid_weight * 0.38 * freq_damp;

        let f0 = mix(vec3<f32>(0.04 * mat.specular), albedo, mat.metalness);
        let f_term = mix(f0, vec3<f32>(1.0), pow(view_tilt, 5.0) * is_sidewall * freq_damp);

        let diffuse = albedo * mix(1.0, 0.88, mat.metalness) * (lighting.key_diffuse + lighting.fill_diffuse + lighting.ambient_diffuse);
        let specular = (f_term * lighting.key_specular + vec3<f32>(lighting.rim_factor * (mat.metalness * 0.25 + 0.15))) * freq_damp;
        let base_lit = (diffuse * contact_ao + specular + albedo * bevel_edge);

        let iridescent_lit = mix(albedo, spectral_color, 0.45) * (lighting.key_diffuse + lighting.ambient_diffuse) + specular;
        color = mix(base_lit, iridescent_lit, iridescence_strength) + vec3<f32>(mat.emission);
        alpha = 1.0;

    } else {
        let edge_glow = pow(1.0 - n_dot_v, 2.2) * 2.0 * is_sidewall * freq_damp;
        let emissive_core = albedo * 0.75;
        color = emissive_core + albedo * edge_glow;
        alpha = mix(0.60, 1.0, clamp(edge_glow * 0.5, 0.0, 1.0));
    }

    if ((inst.flags & 8u) != 0u) {
        // Selected: Cyan accent
        color = mix(color, vec3<f32>(0.25, 0.85, 1.00), 0.55);
    }
    if ((inst.flags & 16u) != 0u) {
        // Highlighted: Amber/Gold accent
        color = mix(color, vec3<f32>(1.00, 0.85, 0.20), 0.55);
    }
    if ((inst.flags & 128u) != 0u) {
        // Clock-tree parent/upstream: Green accent
        color = mix(color, vec3<f32>(0.29, 0.87, 0.50), 0.55);
    }
    if ((inst.flags & 256u) != 0u) {
        // Clock-tree child/downstream: Orange accent
        color = mix(color, vec3<f32>(1.00, 0.65, 0.25), 0.55);
    }

    if ((inst.flags & 512u) != 0u) {
        let highlight = mix(vec3<f32>(0.93, 0.70, 0.78), vec3<f32>(1.0, 0.69, 0.31), step(0.01, u_scene.replay_blend.z));
        if u_scene.replay_blend.z > 0.01 {
            let pulse = 0.88 + 0.12 * sin(u_scene.time * 6.28318);
            color = mix(color, highlight * pulse, 0.72);
        } else {
            color = mix(color, highlight, 0.7);
        }
    } else {
        color *= 1.0 - u_scene.replay_blend.z * select(1.0,0.35,full_layers_enabled(inst));
    }
    if staged_reveal {
        let t = reveal_t;
        if is_active_route {
            if reroute > 0.01 {
                color = mix(color, vec3<f32>(1.0, 0.78, 0.32), 0.32 * reroute);
            }
            if t > 0.0 && t < 1.0 {
                let growth = vec2<f32>(inst.rect_dbu.zw) - inst.from_rect.zw;
                let along_x = growth.x >= growth.y;
                let to_front = abs(pos_xy - bounds.zw);
                let distance = select(to_front.y, to_front.x, along_x);
                let front = 1.0 - smoothstep(0.0, max(pixel_size_dbu, 1.0) * 5.0, distance);
                let spark = sin(t * 3.14159265) * (1.0 - 0.35 * t);
                color = mix(color, vec3<f32>(0.48, 0.96, 1.0) * 1.18, spark * front * 0.62);
            }
        }
        if inst._pad1 == 3u {
            let spark = sin(t * 3.14159265) * (1.0 - 0.35 * t);
            color = mix(color, vec3<f32>(1.0, 0.84, 0.36) * 1.18, spark * 0.58);
        }
        alpha = 1.0;
    }
    if is_full_layers { color *= full_layer_luma; }
    color = clamp(color * (1.0 - u_scene.replay_blend.y), vec3<f32>(0.0), vec3<f32>(1.0));

    return vec4<f32>(color, alpha);
}
"#;

const WGSL_BLIT_SHADER: &str = r#"
@group(0) @binding(0) var color_tex: texture_2d<f32>;
@group(0) @binding(1) var color_samp: sampler;

struct VertexOutput {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32) -> VertexOutput {
    var positions = array<vec2<f32>, 6>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>(1.0, -1.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(-1.0, -1.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(-1.0, 1.0),
    );
    var uvs = array<vec2<f32>, 6>(
        vec2<f32>(0.0, 1.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(0.0, 1.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(0.0, 0.0),
    );
    var out: VertexOutput;
    out.clip_position = vec4<f32>(positions[vertex_index], 0.0, 1.0);
    out.uv = uvs[vertex_index];
    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4<f32> {
    return textureSample(color_tex, color_samp, in.uv);
}
"#;

const WGSL_GRID_SHADER: &str = r#"
struct Uniform3d {
    view_proj: mat4x4<f32>,
    camera_pos: vec3<f32>,
    z_scale: f32,
    light_dir: vec3<f32>,
    distance: f32,
    bg_color: vec4<f32>,
    render_flags: u32,
    _pad_slice: u32,
    shading_mode: u32,
    time: f32,
    lighting_mode: u32,
    replay_full_layers_from:f32,
    replay_full_layers_to:f32,
    object_visibility_mask: u32,
    replay_classes_from: vec4<f32>,
    replay_classes_to: vec4<f32>,
    replay_band_from: vec4<f32>,
    replay_band_to: vec4<f32>,
    replay_blend: vec4<f32>,
    slice_min: vec4<f32>,
    slice_max: vec4<f32>,
    layer_visibility_mask: vec4<u32>,
};

@group(0) @binding(0) var<uniform> u_scene: Uniform3d;

struct GridVertexInput {
    @location(0) position: vec2<f32>,
    @location(1) is_major: f32,
};

struct GridVertexOutput {
    @builtin(position) clip_position: vec4<f32>,
    @location(0) world_pos: vec2<f32>,
    @location(1) is_major: f32,
    @location(2) alpha_fade: f32,
};

@vertex
fn vs_grid(in: GridVertexInput) -> GridVertexOutput {
    var out: GridVertexOutput;

    // Adaptive power-of-two grid step based on camera distance
    let log_dist = log2(max(u_scene.distance, 100.0) * 0.05);
    let step_power = floor(log_dist);
    let grid_step = pow(2.0, step_power) * 100.0;

    // Toroidal looping: snap grid center to nearest (grid_step * 5.0) under camera
    let snapped_center = floor(u_scene.camera_pos.xy / (grid_step * 5.0)) * (grid_step * 5.0);
    let world_xy = snapped_center + in.position * grid_step;
    let world_pos = vec3<f32>(world_xy, -0.5);

    out.clip_position = u_scene.view_proj * vec4<f32>(world_pos, 1.0);
    out.world_pos = world_xy;
    out.is_major = in.is_major;

    // Radial horizon fade
    let dist_from_cam = length(world_xy - u_scene.camera_pos.xy);
    let max_radius = grid_step * 45.0;
    out.alpha_fade = 1.0 - smoothstep(max_radius * 0.45, max_radius, dist_from_cam);

    return out;
}

@fragment
fn fs_grid(in: GridVertexOutput) -> @location(0) vec4<f32> {
    if ((u_scene.render_flags & 1u) == 0u) {
        discard;
    }
    let base_color = select(vec3<f32>(0.22, 0.28, 0.38), vec3<f32>(0.38, 0.48, 0.62), in.is_major > 0.5);
    let alpha = select(0.28, 0.65, in.is_major > 0.5) * in.alpha_fade;

    if (alpha <= 0.005) {
        discard;
    }
    return vec4<f32>(base_color, alpha);
}
"#;

fn create_grid_vertex_buffer(device: &wgpu::Device) -> (wgpu::Buffer, u32) {
    let mut vertices: Vec<f32> = Vec::new();
    let half_lines = 50;

    for i in -half_lines..=half_lines {
        let coord = i as f32;
        let is_major = if i % 5 == 0 { 1.0_f32 } else { 0.0_f32 };
        let bound = half_lines as f32;

        // Horizontal line: [-bound, coord] -> [bound, coord]
        vertices.extend_from_slice(&[-bound, coord, is_major]);
        vertices.extend_from_slice(&[bound, coord, is_major]);

        // Vertical line: [coord, -bound] -> [coord, bound]
        vertices.extend_from_slice(&[coord, -bound, is_major]);
        vertices.extend_from_slice(&[coord, bound, is_major]);
    }

    let count = (vertices.len() / 3) as u32;
    use wgpu::util::DeviceExt;
    let buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Canvas 3D Grid VBO"),
        contents: bytemuck::cast_slice(&vertices),
        usage: wgpu::BufferUsages::VERTEX,
    });
    (buffer, count)
}

struct OffscreenTarget {
    color_view: wgpu::TextureView,
    msaa_color_view: wgpu::TextureView,
    msaa_depth_view: wgpu::TextureView,
    blit_bind_group: wgpu::BindGroup,
    width: u32,
    height: u32,
}

fn upload_matches(uploaded: Option<u64>, uploaded_count: u32, generation: u64, count: u32) -> bool {
    uploaded == Some(generation) && uploaded_count == count
}

struct CanvasGpu3dResources<const REPLAY: bool = false> {
    scene_pipeline: wgpu::RenderPipeline,
    grid_pipeline: wgpu::RenderPipeline,
    grid_vertex_buffer: wgpu::Buffer,
    grid_vertex_count: u32,
    grid_bind_group: wgpu::BindGroup,
    blit_pipeline: wgpu::RenderPipeline,
    blit_bind_group_layout: wgpu::BindGroupLayout,
    uniform_buffer: wgpu::Buffer,
    instance_buffer: wgpu::Buffer,
    scene_bind_group: wgpu::BindGroup,
    scene_bind_group_layout: wgpu::BindGroupLayout,
    sampler: wgpu::Sampler,
    overlay: Option<(
        std::sync::Weak<Vec<GpuShapeInstance3d>>,
        wgpu::BindGroup,
        u32,
    )>,
    uploaded_generation: Option<u64>,
    instance_count: u32,
    capacity: usize,
    offscreen: Option<OffscreenTarget>,
}

impl<const REPLAY: bool> CanvasGpu3dResources<REPLAY> {
    fn new(device: &wgpu::Device, target_format: wgpu::TextureFormat) -> Option<Self> {
        if device.limits().max_storage_buffers_per_shader_stage < 1 {
            log::warn!("GPU device lacks storage buffers; 3D GPU canvas disabled");
            return None;
        }
        let uniform_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Canvas 3D Uniform Buffer"),
            size: std::mem::size_of::<CanvasUniform3d>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let instance_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Canvas 3D Persistent Instance Buffer"),
            size: std::mem::size_of::<GpuShapeInstance3d>() as u64,
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let scene_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("WGSL_SCENE_3D_SHADER"),
            source: wgpu::ShaderSource::Wgsl(WGSL_SCENE_SHADER.into()),
        });
        let grid_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("WGSL_GRID_3D_SHADER"),
            source: wgpu::ShaderSource::Wgsl(WGSL_GRID_SHADER.into()),
        });
        let blit_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("WGSL_BLIT_3D_SHADER"),
            source: wgpu::ShaderSource::Wgsl(WGSL_BLIT_SHADER.into()),
        });
        let scene_bind_group_layout =
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("Canvas 3D Scene Bind Group Layout"),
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
        let scene_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Canvas 3D Scene Bind Group"),
            layout: &scene_bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: uniform_buffer.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: instance_buffer.as_entire_binding(),
                },
            ],
        });
        let grid_bind_group_layout =
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("Canvas 3D Grid Bind Group Layout"),
                entries: &[wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                }],
            });
        let grid_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Canvas 3D Grid Bind Group"),
            layout: &grid_bind_group_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform_buffer.as_entire_binding(),
            }],
        });
        let blit_bind_group_layout =
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("Canvas 3D Blit Bind Group Layout"),
                entries: &[
                    wgpu::BindGroupLayoutEntry {
                        binding: 0,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Texture {
                            sample_type: wgpu::TextureSampleType::Float { filterable: true },
                            view_dimension: wgpu::TextureViewDimension::D2,
                            multisampled: false,
                        },
                        count: None,
                    },
                    wgpu::BindGroupLayoutEntry {
                        binding: 1,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                        count: None,
                    },
                ],
            });
        let scene_pipeline_layout =
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("Canvas 3D Scene Pipeline Layout"),
                bind_group_layouts: &[&scene_bind_group_layout],
                push_constant_ranges: &[],
            });
        let grid_pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Canvas 3D Grid Pipeline Layout"),
            bind_group_layouts: &[&grid_bind_group_layout],
            push_constant_ranges: &[],
        });
        let blit_pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Canvas 3D Blit Pipeline Layout"),
            bind_group_layouts: &[&blit_bind_group_layout],
            push_constant_ranges: &[],
        });
        let scene_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Canvas 3D Scene Pipeline"),
            layout: Some(&scene_pipeline_layout),
            vertex: wgpu::VertexState {
                module: &scene_shader,
                entry_point: Some("vs_main"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &scene_shader,
                entry_point: Some("fs_main"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: wgpu::TextureFormat::Rgba8UnormSrgb,
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: Some(wgpu::Face::Back),
                unclipped_depth: false,
                polygon_mode: wgpu::PolygonMode::Fill,
                conservative: false,
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState {
                count: 4,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            multiview: None,
            cache: None,
        });
        let (grid_vertex_buffer, grid_vertex_count) = create_grid_vertex_buffer(device);
        let grid_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Canvas 3D Grid Pipeline"),
            layout: Some(&grid_pipeline_layout),
            vertex: wgpu::VertexState {
                module: &grid_shader,
                entry_point: Some("vs_grid"),
                buffers: &[wgpu::VertexBufferLayout {
                    array_stride: (3 * std::mem::size_of::<f32>()) as wgpu::BufferAddress,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &[
                        wgpu::VertexAttribute {
                            format: wgpu::VertexFormat::Float32x2,
                            offset: 0,
                            shader_location: 0,
                        },
                        wgpu::VertexAttribute {
                            format: wgpu::VertexFormat::Float32,
                            offset: (2 * std::mem::size_of::<f32>()) as wgpu::BufferAddress,
                            shader_location: 1,
                        },
                    ],
                }],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &grid_shader,
                entry_point: Some("fs_grid"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: wgpu::TextureFormat::Rgba8UnormSrgb,
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::LineList,
                strip_index_format: None,
                front_face: wgpu::FrontFace::Ccw,
                cull_mode: None,
                unclipped_depth: false,
                polygon_mode: wgpu::PolygonMode::Fill,
                conservative: false,
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: false,
                depth_compare: wgpu::CompareFunction::LessEqual,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState {
                count: 4,
                mask: !0,
                alpha_to_coverage_enabled: false,
            },
            multiview: None,
            cache: None,
        });
        let blit_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Canvas 3D Blit Pipeline"),
            layout: Some(&blit_pipeline_layout),
            vertex: wgpu::VertexState {
                module: &blit_shader,
                entry_point: Some("vs_main"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &blit_shader,
                entry_point: Some("fs_main"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: target_format,
                    blend: Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("Canvas 3D Sampler"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Linear,
            anisotropy_clamp: 16,
            ..Default::default()
        });
        Some(Self {
            scene_pipeline,
            grid_pipeline,
            grid_vertex_buffer,
            grid_vertex_count,
            grid_bind_group,
            blit_pipeline,
            blit_bind_group_layout,
            uniform_buffer,
            instance_buffer,
            scene_bind_group,
            scene_bind_group_layout,
            sampler,
            overlay: None,
            uploaded_generation: None,
            instance_count: 0,
            capacity: 1,
            offscreen: None,
        })
    }

    fn ensure_offscreen(&mut self, device: &wgpu::Device, width: u32, height: u32) {
        if self
            .offscreen
            .as_ref()
            .is_some_and(|target| target.width == width && target.height == height)
        {
            return;
        }
        let color = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Canvas 3D Color Resolve"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8UnormSrgb,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let msaa_color = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Canvas 3D Color MSAA"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 4,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8UnormSrgb,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let msaa_depth = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Canvas 3D Depth MSAA"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 4,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Depth32Float,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let color_view = color.create_view(&wgpu::TextureViewDescriptor::default());
        let msaa_color_view = msaa_color.create_view(&wgpu::TextureViewDescriptor::default());
        let msaa_depth_view = msaa_depth.create_view(&wgpu::TextureViewDescriptor::default());
        let blit_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Canvas 3D Blit Bind Group"),
            layout: &self.blit_bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&color_view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
            ],
        });
        self.offscreen = Some(OffscreenTarget {
            color_view,
            msaa_color_view,
            msaa_depth_view,
            blit_bind_group,
            width,
            height,
        });
    }

    fn ensure_scene(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        instances: &[GpuShapeInstance3d],
        key: u64,
    ) {
        let limit = (device.limits().max_storage_buffer_binding_size as u64)
            .min(device.limits().max_buffer_size) as usize
            / std::mem::size_of::<GpuShapeInstance3d>();
        let count = instances.len().min(MAX_3D_INSTANCES).min(limit);
        if upload_matches(
            self.uploaded_generation,
            self.instance_count,
            key,
            count as u32,
        ) {
            return;
        }
        let required = count.max(1);
        if required > self.capacity {
            self.capacity = required.next_power_of_two().min(limit);
            self.instance_buffer = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("Canvas 3D instance capacity"),
                size: (self.capacity * std::mem::size_of::<GpuShapeInstance3d>()) as u64,
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            self.scene_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("Canvas 3D resized instances"),
                layout: &self.scene_bind_group_layout,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: self.uniform_buffer.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: self.instance_buffer.as_entire_binding(),
                    },
                ],
            });
        }
        if count > 0 {
            queue.write_buffer(
                &self.instance_buffer,
                0,
                bytemuck::cast_slice(&instances[..count]),
            );
            self.instance_count = count as u32;
        } else {
            self.instance_count = 0;
        }
        self.uploaded_generation = Some(key);
    }
}

pub struct CanvasGpu3dCallback<const REPLAY: bool = false> {
    pub uniform: CanvasUniform3d,
    pub instances: Arc<Vec<GpuShapeInstance3d>>,
    pub instances_key: u64,
    pub overlay: Option<Arc<Vec<GpuShapeInstance3d>>>,
    pub target_pixels: [u32; 2],
    pub target_format: wgpu::TextureFormat,
}

impl<const REPLAY: bool> egui_wgpu::CallbackTrait for CanvasGpu3dCallback<REPLAY> {
    fn prepare(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        _screen_descriptor: &egui_wgpu::ScreenDescriptor,
        egui_encoder: &mut wgpu::CommandEncoder,
        callback_resources: &mut egui_wgpu::CallbackResources,
    ) -> Vec<wgpu::CommandBuffer> {
        if device.limits().max_storage_buffers_per_shader_stage < 1 {
            return Vec::new();
        }
        if callback_resources
            .get::<CanvasGpu3dResources<REPLAY>>()
            .is_none()
        {
            if let Some(res) = CanvasGpu3dResources::<REPLAY>::new(device, self.target_format) {
                callback_resources.insert(res);
            }
        }
        let Some(resources) = callback_resources.get_mut::<CanvasGpu3dResources<REPLAY>>() else {
            return Vec::new();
        };
        let width = self.target_pixels[0].max(1);
        let height = self.target_pixels[1].max(1);
        resources.ensure_offscreen(device, width, height);
        resources.ensure_scene(device, queue, &self.instances, self.instances_key);
        queue.write_buffer(
            &resources.uniform_buffer,
            0,
            bytemuck::bytes_of(&self.uniform),
        );
        let Some(offscreen) = resources.offscreen.as_ref() else {
            return Vec::new();
        };
        if let Some(instances) = self.overlay.as_ref().filter(|items| !items.is_empty()) {
            let source = Arc::downgrade(instances);
            if resources
                .overlay
                .as_ref()
                .is_none_or(|(old, _, _)| !old.ptr_eq(&source))
            {
                let count = instances.len().min(
                    device.limits().max_storage_buffer_binding_size as usize
                        / size_of::<GpuShapeInstance3d>(),
                );

                use wgpu::util::DeviceExt;
                let buffer = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                    label: Some("3D highlighted shapes"),
                    contents: bytemuck::cast_slice(&instances[..count]),
                    usage: wgpu::BufferUsages::STORAGE,
                });
                let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: None,
                    layout: &resources.scene_bind_group_layout,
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
                resources.overlay = Some((source, group, count as u32));
            }
        } else {
            resources.overlay = None;
        }
        {
            let mut pass = egui_encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Canvas 3D Scene Pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &offscreen.msaa_color_view,
                    resolve_target: Some(&offscreen.color_view),
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color {
                            r: self.uniform.bg_color[0] as f64,
                            g: self.uniform.bg_color[1] as f64,
                            b: self.uniform.bg_color[2] as f64,
                            a: self.uniform.bg_color[3] as f64,
                        }),
                        store: wgpu::StoreOp::Discard,
                    },
                })],
                depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                    view: &offscreen.msaa_depth_view,
                    depth_ops: Some(wgpu::Operations {
                        load: wgpu::LoadOp::Clear(1.0),
                        store: wgpu::StoreOp::Discard,
                    }),
                    stencil_ops: None,
                }),
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            if (self.uniform.render_flags & 1) != 0 {
                pass.set_pipeline(&resources.grid_pipeline);
                pass.set_bind_group(0, &resources.grid_bind_group, &[]);
                pass.set_vertex_buffer(0, resources.grid_vertex_buffer.slice(..));
                pass.draw(0..resources.grid_vertex_count, 0..1);
            }
            if let Some((_, group, count)) = &resources.overlay {
                pass.set_pipeline(&resources.scene_pipeline);
                pass.set_bind_group(0, group, &[]);
                pass.draw(6..36, 0..*count);
            }
            if resources.instance_count > 0 {
                pass.set_pipeline(&resources.scene_pipeline);
                pass.set_bind_group(0, &resources.scene_bind_group, &[]);
                pass.draw(6..36, 0..resources.instance_count);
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
        let Some(resources) = callback_resources.get::<CanvasGpu3dResources<REPLAY>>() else {
            return;
        };
        let Some(offscreen) = resources.offscreen.as_ref() else {
            return;
        };
        let clip = info.clip_rect_in_pixels();
        let clip_min_x = clip.left_px.max(0) as u32;
        let clip_min_y = clip.top_px.max(0) as u32;
        let clip_w = clip.width_px.max(0) as u32;
        let clip_h = clip.height_px.max(0) as u32;
        if clip_w == 0 || clip_h == 0 {
            return;
        }
        render_pass.set_scissor_rect(clip_min_x, clip_min_y, clip_w, clip_h);
        render_pass.set_pipeline(&resources.blit_pipeline);
        render_pass.set_bind_group(0, &offscreen.blit_bind_group, &[]);
        render_pass.draw(0..6, 0..1);
    }
}

pub fn die_diagonal(world: chipgeom_format::Rect32) -> f32 {
    let width = (world.hx - world.lx).max(1) as f32;
    let height = (world.hy - world.ly).max(1) as f32;
    width.hypot(height)
}

pub fn use_overview_slabs(camera: OrbitCamera, world: chipgeom_format::Rect32) -> bool {
    camera.distance > die_diagonal(world) * 3.5
}

#[cfg(test)]
fn overview_blend_factor(camera: OrbitCamera, world: chipgeom_format::Rect32) -> f32 {
    let diag = die_diagonal(world).max(1.0);
    let d_min = diag * 1.8;
    let d_max = diag * 4.2;
    let t = ((camera.distance - d_min) / (d_max - d_min).max(1.0)).clamp(0.0, 1.0);
    // Smoothstep curve for seamless perceptual crossfade
    t * t * (3.0 - 2.0 * t)
}

pub const OVERVIEW_INSTANCE_BUDGET: usize = 48_000;

pub fn overview_lod_level(camera: OrbitCamera, world: chipgeom_format::Rect32) -> u8 {
    let ratio = camera.distance / die_diagonal(world).max(1.0);
    if ratio > 6.0 {
        3
    } else if ratio > 3.0 {
        2
    } else {
        1
    }
}

pub fn tile_is_full_die(bbox: chipgeom_format::Rect32, world: chipgeom_format::Rect32) -> bool {
    let tile_w = i64::from((bbox.hx - bbox.lx).max(1));
    let tile_h = i64::from((bbox.hy - bbox.ly).max(1));
    let world_w = i64::from((world.hx - world.lx).max(1));
    let world_h = i64::from((world.hy - world.ly).max(1));
    tile_w.saturating_mul(tile_h) * 10 >= world_w.saturating_mul(world_h) * 7
}

pub fn choose_overview_lod(
    lods: impl IntoIterator<Item = (u8, usize, usize)>,
    budget: usize,
) -> Option<u8> {
    let mut fallback = None;
    for (lod, total, useful) in lods {
        if useful == 0 {
            continue;
        }
        fallback = Some(lod);
        if total <= budget {
            return Some(lod);
        }
    }
    fallback
}

pub fn hash_bbox_u32(bbox: chipgeom_format::Rect32) -> u32 {
    let mut h = 0x811c9dc5u32;
    for val in [bbox.lx, bbox.ly, bbox.hx, bbox.hy] {
        for b in val.to_le_bytes() {
            h ^= u32::from(b);
            h = h.wrapping_mul(0x01000193);
        }
    }
    h
}

pub fn overview_tile_rgba_3d(
    style: &chip_display::LayerStyle,
    bbox: chipgeom_format::Rect32,
    shape_count: u32,
) -> [u8; 4] {
    let [r, g, b, _] = layer_style_rgba_3d(style, 1.0);
    let log_count = (shape_count.max(1) as f32).log10().clamp(0.0, 4.0) / 4.0;
    let occupancy_boost = 0.38 + log_count * 0.62;

    // Spatial hash for deterministic floorplan hue & lightness micro-jitter
    let hash = hash_bbox_u32(bbox);
    let hue_jitter = ((hash & 0xFF) as f32 / 255.0 - 0.5) * 0.16;
    let light_jitter = (((hash >> 8) & 0xFF) as f32 / 255.0 - 0.5) * 0.10;

    let mut rf = (r as f32 / 255.0) * (occupancy_boost + light_jitter);
    let mut gf = (g as f32 / 255.0) * (occupancy_boost + light_jitter);
    let mut bf = (b as f32 / 255.0) * (occupancy_boost + light_jitter);

    // Subtle hue rotation to distinguish functional macro blocks
    if hue_jitter.abs() > 0.001 {
        let temp_r = rf;
        rf = (temp_r + gf * hue_jitter).max(0.0);
        gf = (gf + bf * hue_jitter).max(0.0);
        bf = (bf + temp_r * hue_jitter).max(0.0);
    }

    let alpha = (130.0 + log_count * 125.0).clamp(130.0, 255.0) as u8;
    [
        (rf.clamp(0.0, 1.0) * 255.0).round() as u8,
        (gf.clamp(0.0, 1.0) * 255.0).round() as u8,
        (bf.clamp(0.0, 1.0) * 255.0).round() as u8,
        alpha,
    ]
}

pub fn push_overview_tile_instance(
    instances: &mut Vec<GpuShapeInstance3d>,
    bbox: chipgeom_format::Rect32,
    shape_count: u32,
    z0: f32,
    z1: f32,
    style: &chip_display::LayerStyle,
    role: chip_display::LayerRole,
) -> bool {
    if shape_count == 0 || instances.len() >= MAX_3D_INSTANCES {
        return false;
    }
    if bbox.hx <= bbox.lx || bbox.hy <= bbox.ly {
        return false;
    }
    let mat = chip_display::MaterialKind::from_role(role);
    let params = mat.default_params();
    let material_params = chip_display::MaterialKind::pack_params(params);
    let semantic_info =
        chip_display::MaterialKind::pack_semantic_info(role, mat, 0, style.layer_id);
    instances.push(slab_instance(
        bbox,
        z0,
        z1,
        overview_tile_rgba_3d(style, bbox, shape_count),
        material_params,
        semantic_info,
        FLAG_OVERVIEW_TILE,
    ));
    true
}

/// Drop only the optional Replay viewport resources when it is closed.
pub fn release_replay_resources(resources: &mut egui_wgpu::CallbackResources) {
    resources.remove::<CanvasGpu3dResources<true>>();
}

#[cfg(test)]
pub(crate) fn render_offscreen_3d_rgba(
    instances: &[GpuShapeInstance3d],
    uniform: CanvasUniform3d,
    width: u32,
    height: u32,
) -> Option<(String, Vec<u8>)> {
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
    let mut resources =
        CanvasGpu3dResources::<false>::new(&device, wgpu::TextureFormat::Rgba8UnormSrgb)?;
    resources.ensure_offscreen(&device, width, height);
    resources.ensure_scene(&device, &queue, instances, 1);
    queue.write_buffer(&resources.uniform_buffer, 0, bytemuck::bytes_of(&uniform));
    let offscreen = resources.offscreen.as_ref()?;

    let blit_target = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("offscreen 3d blit target"),
        size: wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8UnormSrgb,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let blit_view = blit_target.create_view(&Default::default());
    let unpadded_bpr = width * 4;
    let padded_bpr = unpadded_bpr.div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT)
        * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
    let readback = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("offscreen 3d readback"),
        size: u64::from(padded_bpr) * u64::from(height),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("offscreen 3d scene pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &offscreen.msaa_color_view,
                resolve_target: Some(&offscreen.color_view),
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color {
                        r: uniform.bg_color[0] as f64,
                        g: uniform.bg_color[1] as f64,
                        b: uniform.bg_color[2] as f64,
                        a: uniform.bg_color[3] as f64,
                    }),
                    store: wgpu::StoreOp::Discard,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &offscreen.msaa_depth_view,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        if (uniform.render_flags & 1) != 0 {
            pass.set_pipeline(&resources.grid_pipeline);
            pass.set_bind_group(0, &resources.grid_bind_group, &[]);
            pass.set_vertex_buffer(0, resources.grid_vertex_buffer.slice(..));
            pass.draw(0..resources.grid_vertex_count, 0..1);
        }
        if resources.instance_count > 0 {
            pass.set_pipeline(&resources.scene_pipeline);
            pass.set_bind_group(0, &resources.scene_bind_group, &[]);
            pass.draw(6..36, 0..resources.instance_count);
        }
    }
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("offscreen 3d blit pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &blit_view,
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
        pass.set_pipeline(&resources.blit_pipeline);
        pass.set_bind_group(0, &offscreen.blit_bind_group, &[]);
        pass.draw(0..6, 0..1);
    }
    encoder.copy_texture_to_buffer(
        blit_target.as_image_copy(),
        wgpu::TexelCopyBufferInfo {
            buffer: &readback,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(padded_bpr),
                rows_per_image: Some(height),
            },
        },
        blit_target.size(),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generation_and_count_control_uploads() {
        assert!(!upload_matches(None, 0, 0, 0));
        assert!(upload_matches(Some(10), 2_500_000, 10, 2_500_000));
        assert!(!upload_matches(Some(10), 2, 11, 2));
        assert!(!upload_matches(Some(10), 2, 10, 1));
    }
    #[test]
    fn scene_and_grid_wgsl_match_the_aligned_uniform() {
        use std::mem::{align_of, offset_of, size_of};
        use wgpu::naga::{front::wgsl, valid, TypeInner};
        assert_eq!(align_of::<CanvasUniform3d>(), 16);
        assert_eq!(size_of::<CanvasUniform3d>() % 16, 0);
        for shader in [WGSL_SCENE_SHADER, WGSL_GRID_SHADER] {
            let module = wgsl::parse_str(shader).unwrap();
            valid::Validator::new(valid::ValidationFlags::all(), valid::Capabilities::all())
                .validate(&module)
                .unwrap();
            let uniform = module
                .types
                .iter()
                .find(|(_, ty)| ty.name.as_deref() == Some("Uniform3d"))
                .unwrap()
                .1;
            let TypeInner::Struct { members, span } = &uniform.inner else {
                panic!("expected a uniform struct");
            };
            assert_eq!(*span as usize, size_of::<CanvasUniform3d>());
            for (name, offset) in [
                (
                    "replay_full_layers_from",
                    offset_of!(CanvasUniform3d, replay_full_layers_from),
                ),
                (
                    "replay_full_layers_to",
                    offset_of!(CanvasUniform3d, replay_full_layers_to),
                ),
                ("slice_min", offset_of!(CanvasUniform3d, slice_min)),
                ("slice_max", offset_of!(CanvasUniform3d, slice_max)),
            ] {
                let member = members
                    .iter()
                    .find(|m| m.name.as_deref() == Some(name))
                    .unwrap();
                assert_eq!(member.offset as usize, offset);
                if name.starts_with("slice_") {
                    assert_eq!(offset % 16, 0);
                }
            }
        }
    }

    #[test]
    #[cfg_attr(not(feature = "render-pixel-tests"), ignore)]
    fn staged_reveal_preserves_background_at_uncovered_samples_in_both_draw_orders() {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
        let adapter = pollster::block_on(instance.request_adapter(&Default::default()))
            .expect("offscreen pixel test requires a graphics adapter");
        let (device, queue) =
            pollster::block_on(adapter.request_device(&Default::default(), None)).unwrap();
        let mut resources =
            CanvasGpu3dResources::<true>::new(&device, wgpu::TextureFormat::Rgba8UnormSrgb)
                .unwrap();
        const SIZE: u32 = 64;
        resources.ensure_offscreen(&device, SIZE, SIZE);
        let target = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("reveal regression resolve target"),
            size: wgpu::Extent3d {
                width: SIZE,
                height: SIZE,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8UnormSrgb,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let target_view = target.create_view(&Default::default());
        let mut uniform = CanvasUniform3d::from_camera(
            OrbitCamera::default(),
            1.0,
            [0.0; 4],
            false,
            false,
            crate::slice3d::Slice3d::default().bounds(Default::default(), 100.0),
            ShadingStyle::Cartoon,
            chip_display::LightingPreset::Laboratory,
            0.5,
        );
        uniform.view_proj = [
            [0.01, 0.0, 0.0, 0.0],
            [0.0, 0.01, 0.0, 0.0],
            [0.0, 0.0, 0.01, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ];
        uniform.z_scale = 1.0;
        let back = GpuShapeInstance3d {
            rect_dbu: [-100, -100, 100, 100],
            z0: 65.0,
            z1: 70.0,
            fill_rgba: pack_rgba_u32([0, 255, 0, 255]),
            material_params: 0,
            semantic_info: 0,
            flags: 0,
            _pad: [0, 0],
            from_rect: [0.0; 4],
            animation: [0.0; 4],
        };
        let front = GpuShapeInstance3d {
            z0: 10.0,
            z1: 15.0,
            fill_rgba: pack_rgba_u32([255, 0, 0, 255]),
            from_rect: [-100.0, -100.0, 100.0, 100.0],
            animation: [0.0, 1.0, 1.0, 0.0],
            ..back
        };
        let mut render = |instances: [GpuShapeInstance3d; 2], key, uniform: &CanvasUniform3d| {
            queue.write_buffer(&resources.uniform_buffer, 0, bytemuck::bytes_of(uniform));
            resources.ensure_scene(&device, &queue, &instances, key);
            let offscreen = resources.offscreen.as_ref().unwrap();
            let mut encoder = device.create_command_encoder(&Default::default());
            {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("revealing slab over opaque background"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &offscreen.msaa_color_view,
                        resolve_target: Some(&target_view),
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Discard,
                        },
                    })],
                    depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                        view: &offscreen.msaa_depth_view,
                        depth_ops: Some(wgpu::Operations {
                            load: wgpu::LoadOp::Clear(1.0),
                            store: wgpu::StoreOp::Discard,
                        }),
                        stencil_ops: None,
                    }),
                    ..Default::default()
                });
                pass.set_pipeline(&resources.scene_pipeline);
                pass.set_bind_group(0, &resources.scene_bind_group, &[]);
                pass.draw(0..36, 0..2);
            }
            let buffer = device.create_buffer(&wgpu::BufferDescriptor {
                label: None,
                size: u64::from(SIZE * SIZE * 4),
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            encoder.copy_texture_to_buffer(
                target.as_image_copy(),
                wgpu::TexelCopyBufferInfo {
                    buffer: &buffer,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(SIZE * 4),
                        rows_per_image: None,
                    },
                },
                target.size(),
            );
            queue.submit([encoder.finish()]);
            let (sender, receiver) = std::sync::mpsc::channel();
            buffer
                .slice(..)
                .map_async(wgpu::MapMode::Read, move |result| {
                    sender.send(result).unwrap()
                });
            device.poll(wgpu::Maintain::Wait);
            receiver.recv().unwrap().unwrap();
            let pixels = buffer.slice(..).get_mapped_range().to_vec();
            pixels
        };
        let front_first = render([front, back], 1, &uniform);
        let back_first = render([back, front], 2, &uniform);
        assert!(
            front_first == back_first,
            "staged reveal depends on draw order"
        );
        let row = (SIZE * SIZE / 2 * 4) as usize;
        let pixels = front_first[row + 16..row + 48].chunks_exact(4);
        assert!(pixels
            .clone()
            .any(|p| p[0] > 180 && p[1] < 150 && p[3] == 255));
        assert!(pixels
            .clone()
            .any(|p| p[1] > 180 && p[0] < 150 && p[3] == 255));
        assert!(pixels.clone().all(|p| p[0].max(p[1]) > 180 && p[3] == 255));

        // Update only uniforms across these draws. The red slab is in layer
        // slot 127, object category 4. Its green background is unmasked.
        let masked = [
            GpuShapeInstance3d {
                _pad: [127, 4],
                animation: [0.0; 4],
                ..front
            },
            GpuShapeInstance3d {
                _pad: [128, 32],
                ..back
            },
        ];
        let center = row + SIZE as usize * 2;
        for (layers, objects, visible) in [
            (u32::MAX, u32::MAX, true),
            (0, u32::MAX, false),
            (u32::MAX, 0, false),
        ] {
            uniform.layer_visibility_mask[3] = layers;
            uniform.object_visibility_mask = objects;
            let image = render(masked, 10, &uniform);
            assert_eq!(image[center] > image[center + 1], visible);
        }
        uniform.layer_visibility_mask = [u32::MAX; 4];
        uniform.object_visibility_mask = u32::MAX;

        // A flagged slab above the cut must survive both vertex clipping and
        // fragment coverage. The identical unflagged slab remains hidden.
        uniform.slice_max[2] = 5.;
        uniform.replay_classes_from = [0.; 4];
        uniform.replay_classes_to = [0.; 4];
        let flagged = GpuShapeInstance3d {
            flags: FLAG_REPLAY_FULL_LAYERS,
            ..back
        };
        for (key, policy, visible) in [(3, 0, false), (4, RENDER_FLAG_IO_MACRO_EXEMPT_SLICE, true)]
        {
            uniform.render_flags = policy;
            let image = render([flagged, front], key, &uniform);
            let center = &image[row + SIZE as usize * 2..][..3];
            assert_eq!(center[1] > 180, visible);
            assert!(center[0] < 150);
        }

        // Leave headroom for the lighting gain so both brightness levels are measurable.
        let slab = GpuShapeInstance3d {
            fill_rgba: pack_rgba_u32([0, 144, 0, 255]),
            ..flagged
        };
        let bright = render([slab, front], 5, &uniform);
        uniform.replay_full_layers_from = 0.70;
        uniform.replay_full_layers_to = 0.70;
        for (key, reroute) in [(6, 0.0), (7, 1.0)] {
            uniform.replay_blend[3] = reroute;
            let dim = render([slab, front], key, &uniform);
            // Sample every phase of the 4x4 Bayer pattern inside the slab.
            for y in 24..40 {
                for x in 24..40 {
                    let green = (y * SIZE as usize + x) * 4 + 1;
                    assert!(
                        dim[green] > 100 && bright[green].saturating_sub(dim[green]) > 10,
                        "pixel ({x}, {y}), reroute {reroute}: green {} -> {}",
                        bright[green],
                        dim[green]
                    );
                }
            }
        }
    }

    #[test]
    fn line_instances_use_axis_aligned_thickness() {
        let instances = build_gpu_instances_3d(std::iter::once((
            chip_view_db::ShapeGeometry::Line(chipgeom_format::LinePayload {
                begin: chipgeom_format::Point32 { x: 0, y: 10 },
                end: chipgeom_format::Point32 { x: 100, y: 10 },
                width: 8,
                flags: 0,
            }),
            chip_display::LayerStyle::default_for_layer(1, chip_display::ColorTheme::Vivid),
            0.0,
            100.0,
        )));
        assert_eq!(instances.len(), 1);
        assert_eq!(instances[0].rect_dbu[0], 0);
        assert_eq!(instances[0].rect_dbu[2], 100);
        assert!(instances[0].rect_dbu[3] > instances[0].rect_dbu[1]);
    }

    #[test]
    fn uniform_and_instance_layouts_are_aligned() {
        assert_eq!(std::mem::size_of::<CanvasUniform3d>() % 16, 0);
        assert_eq!(std::mem::size_of::<GpuShapeInstance3d>(), 80);
        assert_eq!(std::mem::size_of::<GpuShapeInstance3d>() % 16, 0);
    }

    #[test]
    fn three_d_fill_uses_opaque_tech_metal_color() {
        let style = chip_display::LayerStyle::default_for_metadata(
            1,
            "MET1",
            0,
            chip_display::ColorTheme::Vivid,
        );
        let rgba = layer_style_rgba_3d(&style, 1.0);
        assert_eq!(rgba[3], 255);
        assert_eq!(&rgba[..3], &style.rgba[..3]);
    }

    fn test_world() -> chipgeom_format::Rect32 {
        chipgeom_format::Rect32 {
            lx: 0,
            ly: 0,
            hx: 10_000,
            hy: 8_000,
        }
    }

    #[test]
    fn fit_camera_uses_overview_tiles_instead_of_close_shapes() {
        let world = test_world();
        let mut camera = OrbitCamera {
            distance: die_diagonal(world) * 5.0,
            ..Default::default()
        };
        assert!(use_overview_slabs(camera, world));
        assert_eq!(overview_lod_level(camera, world), 2);
        camera.distance = die_diagonal(world) * 0.4;
        assert!(!use_overview_slabs(camera, world));
        assert_eq!(overview_lod_level(camera, world), 1);
    }

    #[test]
    fn overview_lod_prefers_finer_tiles_and_skips_full_die_slabs() {
        let world = test_world();
        assert!(tile_is_full_die(world, world));
        assert!(!tile_is_full_die(
            chipgeom_format::Rect32 {
                lx: 100,
                ly: 100,
                hx: 400,
                hy: 400,
            },
            world,
        ));
        assert_eq!(
            choose_overview_lod([(0, 1_200, 1_200), (1, 80, 80), (3, 8, 0)], 48_000),
            Some(0)
        );
        assert_eq!(
            choose_overview_lod(
                [(0, 90_000, 90_000), (1, 12_000, 12_000), (3, 8, 8)],
                48_000
            ),
            Some(1)
        );
        assert_eq!(
            choose_overview_lod([(0, 8, 0), (1, 8, 0), (3, 8, 0)], 48_000),
            None
        );
    }

    #[test]
    fn overview_tiles_keep_snapshot_bboxes_not_full_die_slabs() {
        let world = test_world();
        let style = chip_display::LayerStyle::default_for_metadata(
            1,
            "MET1",
            0,
            chip_display::ColorTheme::Vivid,
        );
        let mut instances = Vec::new();
        let occupied = chipgeom_format::Rect32 {
            lx: 100,
            ly: 200,
            hx: 1_400,
            hy: 1_800,
        };
        assert!(push_overview_tile_instance(
            &mut instances,
            occupied,
            48,
            200.0,
            2_200.0,
            &style,
            chip_display::LayerRole::Metal { level: 1 },
        ));
        assert!(!push_overview_tile_instance(
            &mut instances,
            chipgeom_format::Rect32 {
                lx: 0,
                ly: 0,
                hx: 10,
                hy: 10,
            },
            0,
            200.0,
            2_200.0,
            &style,
            chip_display::LayerRole::Metal { level: 1 },
        ));
        assert_eq!(instances.len(), 1);
        assert_eq!(
            instances[0].rect_dbu,
            [occupied.lx, occupied.ly, occupied.hx, occupied.hy]
        );
        assert_ne!(
            instances[0].rect_dbu,
            [world.lx, world.ly, world.hx, world.hy]
        );
        assert!(instances[0].fill_rgba >> 24 >= 120);
    }

    #[test]
    fn denser_overview_tiles_use_higher_occupancy_brightness() {
        let style = chip_display::LayerStyle::default_for_metadata(
            2,
            "MET2",
            1,
            chip_display::ColorTheme::Vivid,
        );
        let bbox = chipgeom_format::Rect32 {
            lx: 0,
            ly: 0,
            hx: 1000,
            hy: 1000,
        };
        let sparse = overview_tile_rgba_3d(&style, bbox, 1);
        let dense = overview_tile_rgba_3d(&style, bbox, 10_000);
        assert!(dense[3] >= sparse[3]);
        assert!(dense[0] >= sparse[0] && dense[1] >= sparse[1] && dense[2] >= sparse[2]);
        assert!(dense[0] > sparse[0] || dense[1] > sparse[1] || dense[2] > sparse[2]);
    }

    #[test]
    #[cfg_attr(not(feature = "render-pixel-tests"), ignore)]
    fn test_canvas_3d_render_pass_execution_all_styles() {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
        let adapter =
            pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default()));
        let Some(adapter) = adapter else {
            return;
        };
        let device_result =
            pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor::default(), None));
        let Ok((device, queue)) = device_result else {
            return;
        };
        let Some(mut resources) =
            CanvasGpu3dResources::<false>::new(&device, wgpu::TextureFormat::Bgra8UnormSrgb)
        else {
            return;
        };
        resources.ensure_offscreen(&device, 800, 600);
        let instances = vec![
            GpuShapeInstance3d {
                rect_dbu: [0, 0, 1000, 1000],
                z0: 0.0,
                z1: 100.0,
                fill_rgba: pack_rgba_u32([255, 0, 0, 255]),
                material_params: 0,
                semantic_info: 0,
                flags: 0,
                _pad: [0, 0],
                from_rect: [0.0; 4],
                animation: [0.0; 4],
            },
            ground_grid_instance(chipgeom_format::Rect32 {
                lx: -5000,
                ly: -5000,
                hx: 5000,
                hy: 5000,
            }),
        ];
        resources.ensure_scene(&device, &queue, &instances, 1);

        for &shading_style in ShadingStyle::ALL {
            for &lighting_preset in chip_display::LightingPreset::ALL {
                let uniform = CanvasUniform3d::from_camera(
                    OrbitCamera::default(),
                    1.33,
                    [0.1, 0.1, 0.1, 1.0],
                    true,
                    true,
                    crate::slice3d::Slice3d::default().bounds(Default::default(), 100.0),
                    shading_style,
                    lighting_preset,
                    1.5,
                );
                queue.write_buffer(&resources.uniform_buffer, 0, bytemuck::bytes_of(&uniform));
                let offscreen = resources.offscreen.as_ref().unwrap();
                let mut encoder =
                    device.create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
                {
                    let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                        label: Some("Test Scene Pass"),
                        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                            view: &offscreen.msaa_color_view,
                            resolve_target: Some(&offscreen.color_view),
                            ops: wgpu::Operations {
                                load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                                store: wgpu::StoreOp::Discard,
                            },
                        })],
                        depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                            view: &offscreen.msaa_depth_view,
                            depth_ops: Some(wgpu::Operations {
                                load: wgpu::LoadOp::Clear(1.0),
                                store: wgpu::StoreOp::Discard,
                            }),
                            stencil_ops: None,
                        }),
                        timestamp_writes: None,
                        occlusion_query_set: None,
                    });
                    pass.set_pipeline(&resources.grid_pipeline);
                    pass.set_bind_group(0, &resources.grid_bind_group, &[]);
                    pass.set_vertex_buffer(0, resources.grid_vertex_buffer.slice(..));
                    pass.draw(0..resources.grid_vertex_count, 0..1);
                    pass.set_pipeline(&resources.scene_pipeline);
                    pass.set_bind_group(0, &resources.scene_bind_group, &[]);
                    pass.draw(6..36, 0..resources.instance_count);
                }
                queue.submit(Some(encoder.finish()));
            }
        }
    }

    #[test]
    fn overview_blend_factor_is_smooth_and_bounded() {
        let world = test_world();
        let mut camera = OrbitCamera::default();
        let diag = die_diagonal(world);
        camera.distance = diag * 1.0;
        assert_eq!(overview_blend_factor(camera, world), 0.0);
        camera.distance = diag * 3.0;
        let mid = overview_blend_factor(camera, world);
        assert!(mid > 0.0 && mid < 1.0);
        camera.distance = diag * 5.0;
        assert_eq!(overview_blend_factor(camera, world), 1.0);
    }

    #[test]
    #[cfg_attr(not(feature = "render-pixel-tests"), ignore)]
    fn test_grid_vbo_and_pipeline_creation() {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
        let adapter =
            pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default()));
        let Some(adapter) = adapter else {
            return;
        };
        let device_result =
            pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor::default(), None));
        let Ok((device, _queue)) = device_result else {
            return;
        };
        let Some(resources) =
            CanvasGpu3dResources::<false>::new(&device, wgpu::TextureFormat::Bgra8UnormSrgb)
        else {
            return;
        };
        assert_eq!(resources.grid_vertex_count, 404);
    }
}
