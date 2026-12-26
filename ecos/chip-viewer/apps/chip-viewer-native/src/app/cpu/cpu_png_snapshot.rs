use super::*;
use egui::epaint::{Mesh, Primitive, Vertex};
use image::{Rgba, RgbaImage};

/// Rasterize the exact 2D scene at an independent resolution without window chrome.
pub(in crate::app) fn render_png_viewport(mut request: SceneRequest) -> Result<RgbaImage, String> {
    let size = request.key.canvas.size();
    let pixels_per_point = (1920.0 / size.x)
        .min(1080.0 / size.y)
        .max(request.key.pixels_per_point)
        .min(4096.0 / size.max_elem());
    request.key.canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, size);
    request.key.screen_size =
        [size.x, size.y].map(|side| (side * pixels_per_point).round().max(1.0) as u32);
    request.key.pixels_per_point = pixels_per_point;
    request.overlay_labels.clear();
    request.glow = true;
    request.key.tessellation.prerasterized_discs = false;
    request.tessellator = egui::epaint::Tessellator::new(
        pixels_per_point,
        request.key.tessellation,
        request.key.font_texture_size,
        vec![],
    );
    let mut scene = builder::build_with_workers(&request, &|| true, builder::worker_count())
        .ok_or("Could not prepare the viewport geometry")?;
    // Live rendering draws uncached parameterized grids after the base scene.
    // A screenshot has no live overlay pass; emit those same lines exactly once.
    if !request.key.cache_overlays
        && request.db.grid_metadata().iter().any(|grid| {
            parameterized_grid_is_visible(
                grid,
                &request.grid_layers,
                request.key.visibility,
                request.key.zoom,
            )
        })
    {
        let (grids, _) =
            overlays::build(&request, || true).ok_or("Could not prepare the viewport grids")?;
        scene.meshes.extend(grids);
    }
    let [width, height] = request.key.screen_size;
    #[cfg(target_os = "linux")]
    if let Ok(Some(mut raster)) = offscreen_snapshot(&scene, &request) {
        image::imageops::flip_vertical_in_place(&mut raster);
        return Ok(raster);
    }
    let mut raster = RgbaImage::from_pixel(width, height, Rgba(request.key.background.to_array()));
    rasterize_meshes(&scene, pixels_per_point, &mut raster);
    Ok(raster)
}

#[cfg(target_os = "linux")]
fn offscreen_snapshot(
    scene: &CpuScene,
    request: &SceneRequest,
) -> Result<Option<RgbaImage>, String> {
    let mut renderer = offscreen::OffscreenRenderer::new("")?;
    let [width, height] = request.key.screen_size;
    Ok(renderer
        .rasterize_initial_seeds(scene, request, || true)?
        .and_then(|(pixels, _)| RgbaImage::from_raw(width, height, pixels)))
}

fn rasterize_meshes(scene: &CpuScene, scale: f32, raster: &mut RgbaImage) {
    let extent = egui::Rect::from_min_size(
        egui::Pos2::ZERO,
        egui::vec2(raster.width() as f32, raster.height() as f32),
    );
    for primitive in &scene.meshes {
        let Primitive::Mesh(mesh) = &primitive.primitive else {
            continue;
        };
        let rect = primitive.clip_rect;
        let clip = extent.intersect(egui::Rect::from_min_max(rect.min * scale, rect.max * scale));
        let sample = scene.pattern_textures.repeat_sampler(mesh.texture_id);
        rasterize_mesh(mesh, scale, clip, sample, raster);
    }
}

fn rasterize_mesh(
    mesh: &Mesh,
    scale: f32,
    clip: egui::Rect,
    sample: Option<impl Fn([f32; 2]) -> [u8; 4]>,
    raster: &mut RgbaImage,
) {
    let cross = |a: egui::Vec2, b: egui::Vec2| a.x * b.y - a.y * b.x;
    for triangle in mesh.indices.chunks_exact(3) {
        let mut vertices: [Vertex; 3] =
            std::array::from_fn(|i| mesh.vertices[triangle[i] as usize]);
        let mut points = vertices.map(|vertex| vertex.pos * scale);
        let mut area = cross(points[1] - points[0], points[2] - points[0]);
        if area < 0.0 {
            points.swap(1, 2);
            vertices.swap(1, 2);
            area = -area;
        }
        if !(area > 0.0 && area.is_finite()) {
            continue;
        }
        let bounds = egui::Rect::from_points(&points).intersect(clip);
        if !bounds.is_positive() {
            continue;
        }
        let colors = vertices.map(|vertex| vertex.color.to_array().map(f32::from));
        let edges = [(1, 2), (2, 0), (0, 1)].map(|(a, b)| {
            let delta = points[b] - points[a];
            let inclusive = delta.y < 0.0 || (delta.y == 0.0 && delta.x > 0.0);
            (points[a], delta, inclusive)
        });
        for y in (bounds.min.y - 0.5).ceil().max(0.0) as u32..(bounds.max.y - 0.5).ceil() as u32 {
            for x in (bounds.min.x - 0.5).ceil().max(0.0) as u32..(bounds.max.x - 0.5).ceil() as u32
            {
                let pixel = egui::pos2(x as f32 + 0.5, y as f32 + 0.5);
                let weights = edges.map(|(start, delta, _)| cross(delta, pixel - start));
                if weights
                    .iter()
                    .zip(edges)
                    .any(|(&weight, (_, _, inclusive))| {
                        weight < 0.0 || (weight == 0.0 && !inclusive)
                    })
                {
                    continue;
                }
                let weights = weights.map(|weight| weight / area);
                let mut source: [f32; 4] = std::array::from_fn(|channel| {
                    colors[0][channel] * weights[0]
                        + colors[1][channel] * weights[1]
                        + colors[2][channel] * weights[2]
                });
                if let Some(sample) = &sample {
                    let uv = vertices[0].uv.to_vec2() * weights[0]
                        + vertices[1].uv.to_vec2() * weights[1]
                        + vertices[2].uv.to_vec2() * weights[2];
                    for (channel, mask) in source.iter_mut().zip(sample([uv.x, uv.y])) {
                        *channel *= f32::from(mask) / 255.0;
                    }
                }
                let pixel = raster.get_pixel_mut(x, y);
                let remaining = 1.0 - source[3] / 255.0;
                for (target, source) in pixel.0.iter_mut().zip(source) {
                    *target = (source + f32::from(*target) * remaining).round() as u8;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_rasterizes_a_viewport_at_hd_with_background() {
        let fixture = super::super::tests::Fixture::new();
        let mut request = fixture.request(1.0, 1.0);
        let background = egui::Color32::from_rgb(250, 251, 253);
        request.key.background = background;
        let screenshot = render_png_viewport(request).unwrap();
        assert_eq!(screenshot.dimensions(), (1350, 1080));
        assert_eq!(screenshot.get_pixel(0, 0).0, background.to_array());
        assert!(screenshot
            .pixels()
            .any(|pixel| pixel.0 != background.to_array()));
    }

    #[test]
    fn paired_snapshots_match_pixels_with_overlapping_pin_obs_wire_and_via() {
        crate::v2_fixture::pair(|flat, instanced| {
            let fixture = super::super::tests::Fixture::new();
            let request_for = |db: ChipViewDb| {
                let mut request = fixture.request(1.5, 1.0);
                request.layer_ids = vec![0, 1, 2, 3];
                request.grid_layers = (1..=3)
                    .map(|id| crate::app::tests::layer_state(id, true))
                    .collect();
                request.grid_layers[0].name = "M1".into();
                request.layers = LayerRenderIndex::new(&request.grid_layers);
                request.zoom_rules = ZoomVisibilityRules::new(&db);
                request.special_paths = Arc::new(SpecialInstancePaths::from_db(&db));
                request.data_bounds = db.stats().bbox;
                request.db = Arc::new(db);
                request.key.cache_overlays = false;
                request
            };
            let flat = request_for(flat);
            let instanced = request_for(instanced);
            #[cfg(target_os = "linux")]
            for zoom in [1.0, 1.25, 3.0] {
                let commands = |request: &SceneRequest| {
                    let mut request = request.clone();
                    request.key.zoom = zoom;
                    request.key.viewport = Rect32 {
                        lx: 350,
                        ly: 350,
                        hx: 550,
                        hy: 550,
                    };
                    let mut commands = Vec::new();
                    builder::build_command_stream(&request, &|| true, |packet| {
                        if let builder::PaintPacket::Commands(chunk) = packet {
                            commands.extend(chunk);
                        }
                        true
                    })
                    .unwrap();
                    assert!(!commands.is_empty());
                    commands
                };
                assert_eq!(commands(&flat), commands(&instanced));
            }
            let render = |mut request: SceneRequest| {
                let labels = builder::collect_labels(&request, &|| true).unwrap();
                assert!(!labels.is_empty());
                if request.db.snapshot().is_instanced() {
                    request.key.selected = Some(4);
                    assert!(!builder::promoted(&request).is_empty());
                    request.key.selected = None;
                    #[cfg(target_os = "linux")]
                    {
                        let seed = builder::build_ui_initial_scene(&request).unwrap();
                        request.initial_scene = Some(Arc::new(seed));
                        let refined =
                            builder::build_initial_scene_with_budget(&request, &|| true, &|| true)
                                .unwrap();
                        assert!(
                            refined.covers_initial_records(request.initial_scene.as_ref().unwrap())
                        );
                    }
                }
                render_png_viewport(request).unwrap()
            };
            let expected = render(flat);
            let actual = render(instanced);
            assert!(actual
                .pixels()
                .any(|p| p.0 != egui::Color32::BLACK.to_array()));
            assert_eq!(actual.dimensions(), expected.dimensions());
            assert_eq!(
                actual
                    .pixels()
                    .zip(expected.pixels())
                    .filter(|(a, b)| a != b)
                    .count(),
                0
            );
        });
    }

    #[test]
    fn software_raster_fills_shared_edges_once_and_clips() {
        let mut mesh = Mesh::default();
        let color = egui::Color32::from_rgba_premultiplied(128, 128, 128, 128);
        mesh.add_colored_rect(
            egui::Rect::from_min_max(egui::Pos2::ZERO, egui::pos2(4.0, 4.0)),
            color,
        );
        let mut raster = RgbaImage::from_pixel(4, 4, Rgba([0, 0, 0, 255]));
        let clip = egui::Rect::from_min_max(egui::pos2(1.0, 1.0), egui::pos2(3.0, 3.0));
        rasterize_mesh(
            &mesh,
            1.0,
            clip,
            None::<fn([f32; 2]) -> [u8; 4]>,
            &mut raster,
        );
        assert_eq!(raster.get_pixel(0, 0).0, [0, 0, 0, 255]);
        for y in 1..3 {
            for x in 1..3 {
                assert_eq!(raster.get_pixel(x, y).0, [128, 128, 128, 255]);
            }
        }
    }
}

#[cfg(test)]
#[path = "cpu_calibration_tests.rs"]
mod calibration;

#[cfg(test)]
#[path = "wire_panel_snapshot.rs"]
mod wire_panel_snapshot;

#[cfg(test)]
mod real_golden_tests {
    use super::*;

    #[test]
    #[ignore = "requires paired real v1/v2 geometry manifests"]
    fn golden_real_v1_vs_v2_pixel_diff() {
        let v1_path = std::env::var("ECOS_V1_MANIFEST")
            .expect("ECOS_V1_MANIFEST must point to the v1 geometry manifest");
        let v2_path = std::env::var("ECOS_V2_MANIFEST")
            .expect("ECOS_V2_MANIFEST must point to the v2 geometry manifest");
        let v1 = Arc::new(ChipViewDb::open(v1_path).expect("open v1 geometry manifest"));
        let v2 = Arc::new(ChipViewDb::open(v2_path).expect("open v2 geometry manifest"));
        let fixture = super::super::tests::Fixture::new();
        let world = v1
            .stats()
            .bbox
            .expect("v1 manifest must contain a design bounding box");
        assert_eq!(v2.stats().bbox, Some(world), "v1/v2 design bounds differ");
        let width = i64::from(world.hx) - i64::from(world.lx);
        let height = i64::from(world.hy) - i64::from(world.ly);
        let center_x = (i64::from(world.lx) + i64::from(world.hx)) / 2;
        let center_y = (i64::from(world.ly) + i64::from(world.hy)) / 2;
        let viewports = [
            ("Full Die Overview", 1, world),
            (
                "Mid Zoom 1/4 Die",
                4,
                viewport(center_x, center_y, width / 4, height / 4),
            ),
            (
                "Close-up 1/20 Die",
                20,
                viewport(center_x, center_y, width / 20, height / 20),
            ),
        ];
        let output_dir = std::env::var_os("ECOS_GOLDEN_OUT_DIR").map(std::path::PathBuf::from);
        for (name, zoom, bounds) in viewports {
            let render = |db: Arc<ChipViewDb>| {
                let mut request = fixture.request(1.0, 1.0);
                request.db = db;
                request.key.zoom = zoom as f32;
                request.key.world = world;
                request.key.viewport = bounds;
                request.key.grid_bounds = bounds;
                request.key.canvas =
                    egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(1280.0, 720.0));
                request.data_bounds = Some(world);
                request.layer_ids = request
                    .db
                    .layer_catalog()
                    .iter()
                    .map(|l| l.layer_id)
                    .collect();
                request.layers = LayerRenderIndex::new(
                    &request
                        .db
                        .layer_catalog()
                        .iter()
                        .map(|l| crate::app::tests::layer_state(l.layer_id, true))
                        .collect::<Vec<_>>(),
                );
                request.zoom_rules = ZoomVisibilityRules::new(&request.db);
                request.special_paths = Arc::new(SpecialInstancePaths::from_db(&request.db));
                request
            };
            let old = render_png_viewport(render(v1.clone())).expect("render v1 viewport");
            let new = render_png_viewport(render(v2.clone())).expect("render v2 viewport");
            assert!(old.width() > 0 && old.height() > 0);
            assert_eq!(new.dimensions(), old.dimensions());
            let mut diff_pixels = 0u64;
            let mut max_channel_diff = 0u8;
            let mut sum = 0u64;
            for (a, b) in old.pixels().zip(new.pixels()) {
                let mut pixel_differs = false;
                for (&x, &y) in a.0.iter().zip(&b.0) {
                    let diff = x.abs_diff(y);
                    max_channel_diff = max_channel_diff.max(diff);
                    sum += u64::from(diff);
                    pixel_differs |= diff != 0;
                }
                diff_pixels += u64::from(pixel_differs);
            }
            let total_pixels = u64::from(old.width()) * u64::from(old.height());
            let diff_ratio = diff_pixels as f64 / total_pixels as f64;
            let mean_abs_diff = sum as f64 / (total_pixels * 4) as f64;
            println!("{name}: dims={}x{}, total_pixels={total_pixels}, diff_pixels={diff_pixels}, diff_ratio={diff_ratio:.8}, max_channel_diff={max_channel_diff}, mean_abs_diff={mean_abs_diff:.8}", old.width(), old.height());
            if let Some(dir) = &output_dir {
                std::fs::create_dir_all(dir).expect("create golden output directory");
                let slug = name.to_ascii_lowercase().replace([' ', '/'], "_");
                old.save(dir.join(format!("{slug}_v1.png")))
                    .expect("save v1 golden image");
                new.save(dir.join(format!("{slug}_v2.png")))
                    .expect("save v2 golden image");
            }
            assert!(diff_ratio < 0.005, "{name}: v1/v2 pixel diff ratio {diff_ratio:.8} is >= 0.005 ({diff_pixels}/{total_pixels} pixels, max channel diff {max_channel_diff}, mean absolute diff {mean_abs_diff:.8})");
        }
    }

    fn viewport(cx: i64, cy: i64, width: i64, height: i64) -> Rect32 {
        let half_w = (width / 2).max(1);
        let half_h = (height / 2).max(1);
        Rect32 {
            lx: (cx - half_w).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
            ly: (cy - half_h).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
            hx: (cx + half_w).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
            hy: (cy + half_h).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
        }
    }
}
