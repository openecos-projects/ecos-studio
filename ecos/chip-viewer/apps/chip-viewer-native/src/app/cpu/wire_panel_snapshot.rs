//! Opt-in full-window rendering test using the software mesh rasterizer.
use super::rasterize_mesh;
use crate::app::{ChipViewerApp, ViewerState};
use eframe::App;
use egui::{epaint::Primitive, Color32, ColorImage, ImageData, TextureId};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

#[test]
#[ignore = "requires ECOS_WIRE_TEST_MANIFEST and ECOS_WIRE_TEST_PNG"]
fn headless_wire_panel_snapshot() {
    let manifest = PathBuf::from(std::env::var_os("ECOS_WIRE_TEST_MANIFEST").unwrap());
    let output = PathBuf::from(std::env::var_os("ECOS_WIRE_TEST_PNG").unwrap());
    let mut app = ChipViewerApp::open(
        manifest,
        crate::EditDomain::Routing,
        false,
        None,
        None,
        false,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        wgpu::TextureFormat::Rgba8Unorm,
        crate::RenderMode::EguiOnly,
        None,
    );
    let ctx = egui::Context::default();
    let mut frame = eframe::Frame::_new_kittest();
    let mut textures: HashMap<TextureId, ColorImage> = HashMap::new();
    let viewport = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(1440., 900.));
    let start = Instant::now();
    let mut loaded_at = None;
    loop {
        assert!(start.elapsed() < Duration::from_secs(60));
        let frame_output = ctx.run(
            egui::RawInput {
                screen_rect: Some(viewport),
                ..Default::default()
            },
            |ctx| app.update(ctx, &mut frame),
        );
        for (id, delta) in frame_output.textures_delta.set {
            let patch = match delta.image {
                ImageData::Color(image) => Arc::unwrap_or_clone(image),
                ImageData::Font(font) => ColorImage {
                    size: font.size,
                    pixels: font.srgba_pixels(None).collect(),
                },
            };
            if let Some([x, y]) = delta.pos {
                let image = textures.get_mut(&id).unwrap();
                for (row, src) in patch.pixels.chunks_exact(patch.size[0]).enumerate() {
                    let offset = (y + row) * image.size[0] + x;
                    image.pixels[offset..offset + src.len()].copy_from_slice(src);
                }
            } else {
                textures.insert(id, patch);
            }
        }
        match &app.state {
            ViewerState::Error(e) => panic!("{e}"),
            ViewerState::Loaded(_) => {
                loaded_at.get_or_insert_with(Instant::now);
            }
            _ => {}
        }
        if loaded_at.is_some_and(|t: Instant| t.elapsed() > Duration::from_secs(3)) {
            let mut raster = image::RgbaImage::from_pixel(1440, 900, image::Rgba([0, 0, 0, 255]));
            for clipped in ctx.tessellate(frame_output.shapes, frame_output.pixels_per_point) {
                let Primitive::Mesh(mesh) = clipped.primitive else {
                    continue;
                };
                let texture = textures.get(&mesh.texture_id);
                rasterize_mesh(
                    &mesh,
                    1.,
                    viewport.intersect(clipped.clip_rect),
                    Some(|uv: [f32; 2]| {
                        texture
                            .map_or(Color32::WHITE, |texture| {
                                let [x, y] = std::array::from_fn(|i| {
                                    ((uv[i] * texture.size[i] as f32) as usize)
                                        .min(texture.size[i] - 1)
                                });
                                texture[(x, y)]
                            })
                            .to_array()
                    }),
                    &mut raster,
                );
            }
            raster.save(output).unwrap();
            break;
        }
        for id in frame_output.textures_delta.free {
            textures.remove(&id);
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}
