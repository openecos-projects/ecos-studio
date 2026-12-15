//! Retained static geometry and compact dynamic meshes for Replay's 2D canvas.
use super::cell_style::CellKind;
use crate::replay::{index::SceneIndex, motion::Motion, reveal::Reveal};
use chip_view_backend::replay_spatial::ReplayPaintGeometry;
use chipgeom_format::replay::{Object, Scene};
use egui::{Color32, Mesh, Pos2, Rect};
use std::sync::Arc;

type Key = (Rect, [i64; 4], u32, [f64; 2], Option<usize>, Color32);

pub(super) const CHANGED_ACCENT: Color32 = Color32::from_rgb(255, 157, 185);

#[derive(Default)]
pub struct CanvasCache {
    pub key: Option<Key>,
    pub macro_io: Arc<Mesh>,
    pub base: Arc<Mesh>,
    pub highlights: Arc<Mesh>,
    pub dynamic: Vec<AnimatedObject>,
    pub ghosts: Arc<Mesh>,
    pub deleted: Arc<Mesh>,
    pub animation: crate::replay::gpu_animation::Animation,
    pub gpu_animated: bool,
    pub static_truncated: bool,
}

pub struct AnimatedObject {
    pub id: String,
    pub object: Arc<Object>,
    pub geometry: ReplayPaintGeometry,
    pub accent: Option<Color32>,
}

impl CanvasCache {
    #[cfg(test)]
    pub fn prepare(
        &mut self,
        key: Key,
        scene: &Scene,
        index: &SceneIndex,
        motion: &Motion,
        reveal: &Reveal,
        viewport: [i64; 4],
        focused: bool,
        project: &impl Fn(i64, i64) -> Pos2,
        scale: f32,
    ) {
        self.prepare_with_style(
            key,
            scene,
            index,
            motion,
            reveal,
            viewport,
            focused,
            project,
            scale,
            &Default::default(),
            Default::default(),
        );
    }
    pub fn prepare_with_style(
        &mut self,
        key: Key,
        scene: &Scene,
        index: &SceneIndex,
        motion: &Motion,
        reveal: &Reveal,
        viewport: [i64; 4],
        focused: bool,
        project: &impl Fn(i64, i64) -> Pos2,
        scale: f32,
        catalog: &super::macro_io::MacroIoCatalog,
        clocks: Arc<std::collections::HashSet<String>>,
    ) {
        let classifier = super::cell_style::CellClassifier::new(
            catalog.macro_masters.clone(),
            catalog.io_masters.clone(),
            clocks,
        );
        let mut special = Mesh::default();
        let mut detail_count = 0;
        let mut detail_colors = std::collections::HashMap::new();
        let mut base = Mesh::default();
        let mut highlights = Mesh::default();
        // Resolve subpixel static vias as pixel coverage at full-chip scale.
        // Exact DBU geometry remains available when zoom/focus changes the key.
        let mut via_coverage = std::collections::HashMap::<(i32, i32), f32>::new();
        self.dynamic.clear();
        let show_tracks = f32::from_bits(key.2) >= 2.0 || focused;
        index.visit_paint(viewport, show_tracks, |id, object, geometry| {
            let accent = (matches!(object.kind.as_str(), "instance" | "macro")
                && scene.touched.contains(id))
            .then_some(key.5);
            if motion.contains(id) || reveal.contains(id) {
                self.dynamic.push(AnimatedObject {
                    id: id.to_owned(),
                    object: object.clone(),
                    geometry: *geometry,
                    accent,
                });
            } else {
                if object.kind == "via" {
                    let [lx, ly, hx, hy] = geometry.bbox;
                    let bounds = Rect::from_two_pos(project(lx, ly), project(hx, hy));
                    if bounds.width() < 1.0 && bounds.height() < 1.0 {
                        let center = bounds.center();
                        *via_coverage
                            .entry((center.x.floor() as i32, center.y.floor() as i32))
                            .or_default() += bounds.area();
                        return;
                    }
                }
                paint_geometry_in_view(
                    &mut base,
                    &mut highlights,
                    object,
                    geometry,
                    geometry.bbox,
                    accent,
                    1.0,
                    project,
                    scale,
                    key.0,
                );
                if cell_kind.is_some_and(CellKind::is_macro_or_io) && detail_count < 80_000 {
                    if let Some(shapes) = catalog.resolve_shapes(object) {
                        for ([x, y, hx, hy], s) in shapes {
                            let r = Rect::from_two_pos(project(x, y), project(hx, hy));
                            let min = if s.is_pin { 0.75 } else { 0.5 };
                            if !r.intersects(key.0) || r.width().max(r.height()) < min {
                                continue;
                            }
                            let color =
                                detail_colors
                                    .entry((s.layer_id, s.is_pin))
                                    .or_insert_with(|| {
                                        let [r, g, b, a] =
                                            super::cell_style::special_detail_rgba_2d(
                                                s.layer_id,
                                                &s.layer_name,
                                                s.is_pin,
                                            );
                                        Color32::from_rgba_unmultiplied(r, g, b, a)
                                    });
                            special.add_colored_rect(r, *color);
                            detail_count += 1;
                            if detail_count == 80_000 {
                                break;
                            }
                        }
                    }
                }
            }
        });
        // Accumulate in constant time, then keep deterministic mesh order.
        let mut via_pixels: Vec<_> = via_coverage.into_iter().collect();
        via_pixels.sort_unstable_by_key(|(pixel, _)| *pixel);
        for ((x, y), coverage) in via_pixels {
            base.add_colored_rect(
                Rect::from_min_size(Pos2::new(x as f32, y as f32), egui::Vec2::splat(1.0)),
                Color32::from_rgb(255, 211, 112).gamma_multiply(coverage.min(1.0)),
            );
        }
        let color = Color32::from_rgb(245, 121, 101);
        let mut ghosts = Mesh::default();
        for object in &reveal.ghosts {
            let [lx, ly, hx, hy] = object.bbox;
            let rect = Rect::from_two_pos(project(lx, ly), project(hx, hy));
            if rect.intersects(key.0) {
                outline(&mut ghosts, rect, 1.0, color, 1.0);
            }
        }
        let mut deleted = Mesh::default();
        for object in scene.deleted.values() {
            let [lx, ly, hx, hy] = object.bbox;
            let rect = Rect::from_two_pos(project(lx, ly), project(hx, hy));
            if rect.intersects(key.0) {
                outline(&mut deleted, rect, 1.2, color, 1.0);
                line(
                    &mut deleted,
                    rect.left_top(),
                    rect.right_bottom(),
                    1.2,
                    color,
                );
                line(
                    &mut deleted,
                    rect.left_bottom(),
                    rect.right_top(),
                    1.2,
                    color,
                );
            }
        }
        self.ghosts = Arc::new(ghosts);
        self.deleted = Arc::new(deleted);
        self.macro_io = Arc::new(special);
        self.base = Arc::new(base);
        self.highlights = Arc::new(highlights);
        self.key = Some(key);
    }
}

pub fn paint_object(
    mesh: &mut Mesh,
    highlights: &mut Mesh,
    item: &AnimatedObject,
    motion: &Motion,
    reveal: &Reveal,
    project: &impl Fn(i64, i64) -> Pos2,
    scale: f32,
    viewport: Rect,
) {
    let fraction = reveal.fraction(&item.id);
    if fraction <= 0.0 {
        return;
    }
    paint_geometry_in_view(
        mesh,
        highlights,
        &item.object,
        &item.geometry,
        motion.bounds(&item.id, Reveal::bounds_at(&item.object, fraction)),
        item.accent,
        fraction,
        project,
        scale,
        viewport,
    );
}

fn paint_geometry_in_view(
    mesh: &mut Mesh,
    highlights: &mut Mesh,
    object: &Object,
    geometry: &ReplayPaintGeometry,
    [x1, y1, x2, y2]: [i64; 4],
    accent: Option<Color32>,
    fraction: f32,
    project: &impl Fn(i64, i64) -> Pos2,
    scale: f32,
    viewport: Rect,
) {
    let bounds = Rect::from_two_pos(project(x1, y1), project(x2, y2));
    if !bounds.intersects(viewport) {
        return;
    }
    let color = match object.kind.as_str() {
        "instance" | "macro" => cell_kind.unwrap_or(CellKind::Logic).color_2d(),
        "pdn" => Color32::from_rgb(177, 143, 88),
        "wire" => layer_color(&object.layer),
        "via" => Color32::from_rgb(255, 211, 112),
        "pin" => Color32::from_rgb(112, 219, 198),
        "row" => Color32::from_rgb(36, 64, 54),
        "track_grid" => Color32::from_rgb(75, 89, 105),
        "die" => Color32::from_rgb(131, 193, 234),
        "core" => Color32::from_rgb(218, 175, 107),
        "access_candidate" => Color32::from_rgba_unmultiplied(120, 170, 255, 110),
        "route_patch" => Color32::from_rgb(230, 160, 235),
        "access_point" => Color32::from_rgb(255, 190, 90),
        _ => Color32::from_rgb(70, 147, 129),
    }
    .gamma_multiply(fraction);
    if matches!(object.kind.as_str(), "access_point" | "access_candidate") {
        mesh.add_colored_rect(
            Rect::from_center_size(project(x1, y1), egui::vec2(3.0, 3.0)),
            color,
        );
        return;
    }
    if matches!(object.kind.as_str(), "die" | "core") {
        outline(mesh, bounds, 1.5, color, fraction);
        return;
    }
    if geometry.has_segment {
        let [begin_x, begin_y, end_x, end_y] = geometry.segment;
        let width = geometry.width * scale;
        let display_width = width.max(0.7);
        let color = if object.kind == "pdn" && width > 0.0 {
            color.gamma_multiply(width / display_width)
        } else {
            color
        };
        line(
            mesh,
            project(begin_x, begin_y),
            project(end_x, end_y),
            display_width,
            color,
        );
        return;
    }
    if let Some(vertices) = object
        .attributes
        .get("polygon")
        .and_then(|value| value.as_array())
    {
        let points = vertices
            .iter()
            .map(|point| {
                let [x, y] = point.as_array()?.as_slice() else {
                    return None;
                };
                Some(project(x.as_i64()?, y.as_i64()?))
            })
            .collect::<Option<Vec<_>>>();
        if let Some(points) = points {
            crate::app::canvas_polygon::append_fill(mesh, points, color);
            if let Some(accent) = accent {
                outline(
                    highlights,
                    bounds,
                    1.2,
                    accent.gamma_multiply(fraction),
                    1.0,
                );
            }
            return;
        }
    }
    if !matches!(object.kind.as_str(), "row" | "halo") {
        mesh.add_colored_rect(bounds, color);
    }
    if let Some(accent) = accent {
        outline(
            highlights,
            bounds,
            1.2,
            accent.gamma_multiply(fraction),
            1.0,
        );
    } else if matches!(object.kind.as_str(), "row" | "halo" | "instance" | "macro") {
        if matches!(cell_kind, Some(CellKind::Decap | CellKind::Filler))
            && bounds.width().min(bounds.height()) < 4.
        {
            return;
        }
        let width = if cell_kind.is_some_and(CellKind::is_macro_or_io) {
            1.
        } else {
            0.5
        };
        outline(
            mesh,
            bounds,
            width,
            if cell_kind.is_some() {
                color.linear_multiply(0.85)
            } else {
                color
            },
            1.0,
        );
    }
}

fn line(mesh: &mut Mesh, start: Pos2, end: Pos2, width: f32, color: Color32) {
    if start == end {
        mesh.add_colored_rect(
            Rect::from_center_size(start, egui::vec2(width, width)),
            color,
        );
        return;
    }
    let normal = (end - start).normalized().rot90() * (width / 2.0);
    let base = mesh.vertices.len() as u32;
    for point in [start - normal, start + normal, end - normal, end + normal] {
        mesh.colored_vertex(point, color);
    }
    mesh.add_triangle(base, base + 1, base + 2);
    mesh.add_triangle(base + 1, base + 2, base + 3);
}

fn outline(mesh: &mut Mesh, rect: Rect, width: f32, color: Color32, fraction: f32) {
    if rect.width().min(rect.height()) <= width * 2.0 {
        mesh.add_colored_rect(rect, color);
        return;
    }
    let r = rect.shrink(width / 2.0);
    let corners = [
        r.left_top(),
        r.right_top(),
        r.right_bottom(),
        r.left_bottom(),
        r.left_top(),
    ];
    let mut remaining = 2.0 * (r.width() + r.height()) * fraction;
    for points in corners.windows(2) {
        let edge = points[1] - points[0];
        let length = edge.length();
        if remaining <= 0.0 {
            break;
        }
        line(
            mesh,
            points[0],
            points[0] + edge * (remaining / length.max(0.001)).min(1.0),
            width,
            color,
        );
        remaining -= length;
    }
}

fn layer_color(layer: &str) -> Color32 {
    const COLORS: [Color32; 6] = [
        Color32::from_rgb(73, 183, 217),
        Color32::from_rgb(239, 126, 101),
        Color32::from_rgb(144, 194, 104),
        Color32::from_rgb(204, 144, 220),
        Color32::from_rgb(232, 192, 93),
        Color32::from_rgb(93, 145, 232),
    ];
    let index = layer
        .parse::<usize>()
        .unwrap_or_else(|_| layer.bytes().map(usize::from).sum());
    COLORS[index % COLORS.len()]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn subpixel_power_lines_preserve_signal_color_underneath() {
        let pdn: Object = serde_json::from_value(json!({
            "kind": "pdn",
            "bbox": [0, 8, 100, 12],
            "segment": {"begin": [0, 10], "end": [100, 10], "width": 4}
        }))
        .unwrap();
        let geometry = ReplayPaintGeometry {
            slot: 0,
            bbox: pdn.bbox,
            has_segment: true,
            segment: [0, 10, 100, 10],
            width: 4.0,
        };
        let viewport = Rect::from_min_max(Pos2::ZERO, Pos2::new(100.0, 100.0));
        let paint = |scale| {
            let mut mesh = Mesh::default();
            paint_geometry_in_view(
                &mut mesh,
                &mut Mesh::default(),
                &pdn,
                &geometry,
                geometry.bbox,
                None,
                1.0,
                &|x, y| Pos2::new(x as f32 * scale, y as f32 * scale),
                scale,
                viewport,
            );
            mesh
        };
        let color = Color32::from_rgb(177, 143, 88);
        for (scale, expected) in [(0.0875, color.gamma_multiply(0.5)), (1.0, color)] {
            let mesh = paint(scale);
            assert_eq!(mesh.vertices.len(), 4);
            assert!(mesh.vertices.iter().all(|vertex| vertex.color == expected));
        }
    }

    #[test]
    fn tiny_vias_accumulate_coverage_in_deterministic_pixel_order() {
        let scene = Scene {
            objects: serde_json::from_value(json!({
                "a":{"kind":"via","bbox":[10,10,12,12]},
                "b":{"kind":"via","bbox":[12,10,14,12]},
                "c":{"kind":"via","bbox":[25,10,27,12]}
            }))
            .unwrap(),
            ..Default::default()
        };
        let index = SceneIndex::build(&scene, &Motion::default());
        let rect = Rect::from_min_max(Pos2::ZERO, Pos2::new(100.0, 100.0));
        let mut cache = CanvasCache::default();
        for _ in 0..3 {
            cache.prepare(
                (
                    rect,
                    [0, 0, 100, 100],
                    1.0_f32.to_bits(),
                    [0.0; 2],
                    None,
                    CHANGED_ACCENT,
                ),
                &scene,
                &index,
                &Motion::default(),
                &Reveal::default(),
                [0, 0, 100, 100],
                false,
                &|x, y| Pos2::new(x as f32 / 10.0, y as f32 / 10.0),
                0.1,
            );
            let mut expected = Mesh::default();
            let color = Color32::from_rgb(255, 211, 112);
            for (x, coverage) in [(1.0, 0.08), (2.0, 0.04)] {
                expected.add_colored_rect(
                    Rect::from_min_size(Pos2::new(x, 1.0), egui::Vec2::splat(1.0)),
                    color.gamma_multiply(coverage),
                );
            }
            assert_eq!(*cache.base, expected);
        }
    }

    #[test]
    fn retained_mesh_excludes_moving_objects_and_never_mutates_scene() {
        let before: Scene = Scene {
            objects: serde_json::from_value(json!({
                "die":{"kind":"die","bbox":[0,0,100,100]},
                "a":{"kind":"instance","bbox":[0,0,10,10]},
                "wire":{"kind":"wire","bbox":[0,40,100,45]}
            }))
            .unwrap(),
            revision: Some(0),
            ..Default::default()
        };
        let mut after = before.clone();
        Arc::make_mut(Arc::make_mut(&mut after.objects).get_mut("a").unwrap()).bbox =
            [20, 0, 30, 10];
        after.revision = Some(1);
        let frames = (0..2)
            .map(|i| {
                serde_json::from_value(json!({
                    "sequence":i,"elapsed_ns":i,"phase":"pre_optimizer_step","subflow":"place",
                    "state_domain":"algorithm_state","path":"f","checkpoint":false
                }))
                .unwrap()
            })
            .collect::<Vec<_>>();
        let mut motion = Motion::default();
        motion.begin(&before, &after, &frames);
        let reveal = Reveal::default();
        let index = SceneIndex::build(&after, &motion);
        let mut cache = CanvasCache::default();
        let rect = Rect::from_min_max(Pos2::ZERO, Pos2::new(100.0, 100.0));
        let key = (
            rect,
            [0, 0, 100, 100],
            1.0_f32.to_bits(),
            [0.0; 2],
            Some(1),
            CHANGED_ACCENT,
        );
        cache.prepare(
            key,
            &after,
            &index,
            &motion,
            &reveal,
            [0, 0, 100, 100],
            false,
            &|x, y| Pos2::new(x as f32, y as f32),
            1.0,
        );
        assert_eq!(
            cache
                .dynamic
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            vec!["a"]
        );
        assert!(Arc::ptr_eq(&cache.dynamic[0].object, &after.objects["a"]));
        assert!(cache.base.is_valid() && !cache.base.is_empty());
        assert_eq!(before.objects["a"].bbox, [0, 0, 10, 10]);
        assert_eq!(after.objects["a"].bbox, [20, 0, 30, 10]);
        let mut mesh = Mesh::default();
        line(&mut mesh, Pos2::ZERO, Pos2::ZERO, 1.0, Color32::WHITE);
        assert!(mesh.vertices.iter().all(|v| v.pos.is_finite()));
    }
}

#[cfg(test)]
#[test]
fn standalone_mesh_keeps_pad_detail_and_cell_palette() {
    use crate::replay::macro_io::*;
    use serde_json::json;
    let mut cat = MacroIoCatalog::default();
    Arc::make_mut(&mut cat.io_masters).insert("PAD".into());
    let mut scene = Scene::default();
    for (i, (master, name)) in [
        ("FILL1", ""),
        ("DECAP1", ""),
        ("TAPX1", ""),
        ("NAND2", ""),
        ("DFFX1", ""),
        ("BUFX1", ""),
        ("ICG", ""),
        ("PAD", "pad"),
    ]
    .into_iter()
    .enumerate()
    {
        let x = i as i64 * 10;
        Arc::make_mut(&mut scene.objects).insert(
            format!("inst:{i}"),
            Arc::new(
                serde_json::from_value(
                    json!({"kind":"instance","master":master,"name":name,"bbox":[x,0,x+8,8]}),
                )
                .unwrap(),
            ),
        );
    }
    cat.instances.insert(
        "pad".into(),
        SpecialInstanceGeometry {
            kind: SpecialKind::IoCell,
            master: "PAD".into(),
            snapshot_bbox: [0, 0, 8, 8],
            snapshot_orient: None,
            shapes: [false, true]
                .into_iter()
                .map(|is_pin| SpecialDetailShape {
                    rel_bbox: [1, 1, 6, 6],
                    layer_id: 2,
                    layer_name: "M2".into(),
                    area: 25,
                    is_pin,
                })
                .collect(),
        },
    );
    let motion = Motion::default();
    let index = SceneIndex::build(&scene, &motion);
    let mut cache = CanvasCache::default();
    let rect = Rect::from_min_max(Pos2::ZERO, Pos2::new(100., 100.));
    cache.prepare_with_style(
        (
            rect,
            [0, 0, 100, 100],
            1f32.to_bits(),
            [0.; 2],
            None,
            CHANGED_ACCENT,
        ),
        &scene,
        &index,
        &motion,
        &Reveal::default(),
        [0, 0, 100, 100],
        false,
        &|x, y| Pos2::new(x as f32, y as f32),
        1.,
        &cat,
        Default::default(),
    );
    let meta = super::scene3d::Metadata {
        layers: Default::default(),
        stack: chip_display::heuristic_layer_stack([]),
        origin: [0; 2],
        divisor: 1.,
        units: None,
    };
    let s = super::scene3d::Scene3d::build_with_details(
        &scene,
        &motion,
        &Reveal::default(),
        Arc::new(meta),
        100,
        &cat,
        Default::default(),
        &|| true,
    )
    .unwrap();
    let mut previous = 0.;
    for (i, kind) in CellKind::LEGEND[..7].iter().rev().enumerate() {
        assert!(cache
            .base
            .vertices
            .iter()
            .any(|v| v.color == kind.color_2d()));
        let gpu = &s.instances[s
            .ids
            .iter()
            .position(|id| *id == Some(format!("inst:{i}")))
            .unwrap()];
        assert_eq!(
            gpu.fill_rgba,
            crate::canvas_gpu::pack_rgba_u32(kind.rgba_3d())
        );
        assert_eq!((gpu.z0, gpu.z1), kind.z_band_3d());
        assert!(previous < gpu.z1 && gpu.z1 < 300.);
        previous = gpu.z1;
    }
    assert!(!cache
        .base
        .vertices
        .iter()
        .any(|v| v.color == CellKind::IoCell.color_2d()));
    for alpha in [115, 235] {
        assert!(cache.macro_io.vertices.iter().any(|v| v.color.a() == alpha));
    }
    assert!(cache
        .macro_io
        .vertices
        .iter()
        .any(|v| v.color == CellKind::IoCell.color_2d()));
}
