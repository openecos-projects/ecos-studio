//! Absolute optical probes, independent of the renderer's projection and DB transforms.
use super::*;
use crate::app::tests::layer_state;
use crate::v2_fixture::{calibration as plate, rect};

const BACKGROUND: Rgba<u8> = Rgba([0, 0, 0, 255]);
const PPP: f32 = 2.0;

fn request(db: ChipViewDb) -> SceneRequest {
    let mut request = super::super::tests::Fixture::new().request(2.0, PPP);
    let key = &mut request.key;
    key.canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(960., 200.));
    key.world = rect(0, 0, 960, 200);
    key.pan = egui::vec2(40., -20.);
    key.viewport = rect(220, 40, 700, 140);
    key.grid_bounds = key.viewport;
    key.background = egui::Color32::BLACK;
    // Query only process layers: the instance body would fill the notch.
    request.layer_ids = vec![1, 2, 3];
    request.grid_layers = [(1, "M1"), (2, "V1"), (3, "M2")]
        .map(|(id, name)| {
            let mut layer = layer_state(id, true);
            layer.name = name.into();
            // Red, green, blue channels identify the winning layer even on AA strokes.
            layer.style.rgba = [0, 0, 0, 255];
            layer.style.rgba[usize::from(id - 1)] = 255;
            layer.style.fill_alpha = 255;
            layer.style.frame_alpha = 255;
            layer.style.line_width_px = 2;
            layer
        })
        .into();
    request.layers = LayerRenderIndex::new(&request.grid_layers);
    request.special_paths = Arc::new(SpecialInstancePaths::from_db(&db));
    request.zoom_rules = ZoomVisibilityRules::new(&db);
    request.data_bounds = db.stats().bbox;
    request.db = Arc::new(db);
    request
}

fn center(r: Rect32) -> Point32 {
    Point32 {
        x: (r.lx + r.hx) / 2,
        y: (r.ly + r.hy) / 2,
    }
}

// Fit = 1 point/DBU, zoom = 2, PNG = 2 pixels/point. The panned camera
// projects the world center (480, 100) to pixel (1040, 160), with Y up.
fn project(x: i32, y: i32) -> (u32, u32) {
    ((1040 + 4 * (x - 480)) as u32, (160 - 4 * (y - 100)) as u32)
}

fn pixel(image: &RgbaImage, x: i32, y: i32) -> Rgba<u8> {
    let (px, py) = project(x, y);
    *image.get_pixel(px, py)
}

fn assert_plate(image: &RgbaImage) {
    assert_eq!(image.dimensions(), (1920, 400));
    for (orient, [a, b, notch]) in plate::cells() {
        for arm in [a, b] {
            let p = center(arm);
            assert_ne!(
                pixel(image, p.x, p.y),
                BACKGROUND,
                "orient {orient}, arm {arm:?}"
            );
        }
        let p = center(notch);
        assert_eq!(
            pixel(image, p.x, p.y),
            BACKGROUND,
            "orient {orient}, notch {notch:?}"
        );
    }

    // At (408,70) both opaque wire hatches coincide outside the via. At
    // (400,64) both hatches have a gap, exposing the three stacked via X marks.
    let m1 = pixel(image, 322, 64);
    assert!(m1[0] > 0 && m1[1] == 0 && m1[2] == 0, "M1: {m1:?}");
    for (x, y) in [(408, 70), (400, 64)] {
        let c = pixel(image, x, y);
        assert!(
            c[2] > c[0] && c[2] > c[1],
            "M2 must win at ({x},{y}): {c:?}"
        );
    }
    // Check both sides of each edge, not just a point deep inside the wire.
    // Sample between hatch endpoints so their AA caps don't touch the probes.
    let (left, top) = project(280, 74);
    let (right, bottom) = project(520, 54);
    let (x, y) = project(322, 64);
    for (px, py, dx, dy) in [
        (left, y, -1, 0),
        (right - 1, y, 1, 0),
        (x, top, 0, -1),
        (x, bottom - 1, 0, 1),
    ] {
        assert_ne!(*image.get_pixel(px, py), BACKGROUND, "inside ({px},{py})");
        for step in 1..=2 {
            let ox = px.checked_add_signed(step * dx).unwrap();
            let oy = py.checked_add_signed(step * dy).unwrap();
            assert_eq!(*image.get_pixel(ox, oy), BACKGROUND, "outside ({ox},{oy})");
        }
    }
    // M2 [680,720] straddles the right edge at x=700. Follow a stripe to
    // the last column; clipping must not wrap it onto the opposite edge.
    assert!(pixel(image, 692, 64)[2] > 0);
    assert!(image.get_pixel(image.width() - 1, y - 1)[2] > 0);
    assert_eq!(*image.get_pixel(0, y - 1), BACKGROUND);
}

#[test]
fn calibration_plate_orientations_projection_and_z_order() {
    plate::pair(|v1, v2| {
        let flat = render_png_viewport(request(v1)).expect("render flat plate");
        let instanced = render_png_viewport(request(v2)).expect("render instanced plate");
        assert_plate(&flat);
        assert_plate(&instanced);
        for (x, y, expected) in flat.enumerate_pixels() {
            assert_eq!(instanced.get_pixel(x, y), expected, "v1/v2 pixel ({x},{y})");
        }
    });
}

// PNG export draws the base scene. As in the live viewer, composite the actual
// highlight painter afterwards. Use the hit geometry, not shape_parts(id): pins
// share the body's ID and the three via parts share one physical ID.
fn highlighted(mut request: SceneRequest, hit: &ResolvedPrimitive) -> RgbaImage {
    request.key.highlighted.insert(hit.shape_id);
    let key = request.key.clone();
    let mut image = render_png_viewport(request).expect("render highlighted base");
    let ctx = egui::Context::default();
    ctx.set_pixels_per_point(PPP);
    let output = ctx.run(
        egui::RawInput {
            screen_rect: Some(key.canvas),
            ..Default::default()
        },
        |ctx| {
            let painter = ctx
                .layer_painter(egui::LayerId::background())
                .with_clip_rect(key.canvas);
            assert!(paint_search_highlight_overlay(
                &painter,
                hit.geometry,
                key.world,
                key.canvas,
                key.zoom,
                key.pan
            ));
        },
    );
    let clip = egui::Rect::from_min_size(egui::Pos2::ZERO, key.canvas.size() * PPP);
    for shape in ctx.tessellate(output.shapes, PPP) {
        let Primitive::Mesh(mesh) = shape.primitive else {
            panic!("expected highlight mesh")
        };
        rasterize_mesh(
            &mesh,
            PPP,
            clip,
            None::<fn([f32; 2]) -> [u8; 4]>,
            &mut image,
        );
    }
    image
}

fn assert_highlight_diff(before: &RgbaImage, after: &RgbaImage, bbox: Rect32) {
    assert_eq!(before.dimensions(), after.dimensions());
    let (left, top) = project(bbox.lx, bbox.hy);
    let (right, bottom) = project(bbox.hx, bbox.ly);
    // Inside stroke on an outline expanded by 1.5 points, plus one AA pixel.
    const MARGIN: u32 = 4;
    let mut changed = 0;
    let (mut min_x, mut min_y) = before.dimensions();
    let (mut max_x, mut max_y) = (0, 0);
    for (x, y, old) in before.enumerate_pixels() {
        if after.get_pixel(x, y) == old {
            continue;
        }
        assert!(
            (left - MARGIN..right + MARGIN).contains(&x)
                && (top - MARGIN..bottom + MARGIN).contains(&y),
            "highlight outside {bbox:?} at pixel ({x},{y})"
        );
        changed += 1;
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + 1);
        max_y = max_y.max(y + 1);
    }
    assert!(changed > 0, "empty highlight for {bbox:?}");
    // A shifted outline may still fit inside the AA margin. Require all four
    // sides and the exact same center, using half-open pixel bounds.
    assert!(
        min_x <= left && min_y <= top && max_x >= right && max_y >= bottom,
        "incomplete highlight for {bbox:?}"
    );
    assert_eq!(
        (min_x + max_x, min_y + max_y),
        (left + right, top + bottom),
        "shifted highlight for {bbox:?}"
    );
}

#[test]
fn screen_pick_and_highlight_diff_round_trip() {
    plate::pair(|_, v2| {
        let full = request(v2);
        // Hide M2 for the cut in both the rendered scene and the hit stack.
        let mut cut = full.clone();
        cut.layer_ids = vec![1, 2];
        let all_layers = render_png_viewport(full.clone()).expect("render unselected plate");
        let lower_layers = render_png_viewport(cut.clone()).expect("render without M2");
        // Verify the crossing probe actually has M1 underneath the M2 hatch.
        assert!(pixel(&lower_layers, 408, 70)[0] > 0);
        // FE pin B and both via targets have independent, absolute world bounds.
        for (target, id, bbox, layer, owner, pin, mask) in [
            (
                PrimitiveRef::InstanceDetail {
                    inst_idx: 7,
                    local_rect_idx: 1,
                },
                12,
                rect(632, 120, 652, 132),
                1,
                OwnerType::InstancePinPortShape,
                Some("B"),
                0,
            ),
            (
                PrimitiveRef::ViaPart {
                    via_idx: 0,
                    local_rect_idx: 2,
                },
                4,
                rect(396, 56, 404, 72),
                3,
                OwnerType::Via,
                None,
                3,
            ),
            (
                PrimitiveRef::ViaPart {
                    via_idx: 0,
                    local_rect_idx: 1,
                },
                4,
                rect(398, 62, 402, 66),
                2,
                OwnerType::Via,
                None,
                2,
            ),
        ] {
            let (request, before) = if layer == 2 {
                (&cut, &lower_layers)
            } else {
                (&full, &all_layers)
            };
            let p = center(bbox);
            let (sx, sy) = project(p.x, p.y);
            let color = *before.get_pixel(sx, sy);
            assert_ne!(color, BACKGROUND, "{target:?} at ({sx},{sy})");
            if layer == 2 {
                assert!(
                    color[1] > color[0] && color[1] > color[2],
                    "V1 must win: {color:?}"
                );
            }
            let key = &request.key;
            let point = screen_to_world_point(
                egui::pos2(sx as f32 + 0.5, sy as f32 + 0.5) / PPP,
                key.world,
                key.canvas,
                key.zoom,
                key.pan,
            );
            assert_eq!(point, p, "inverse projection for {target:?}");
            let hits = request
                .db
                .pick_primitives_where(&request.layer_ids, point, 0.0, |_| true);
            let hit = hits.first().expect("expected a hit at projected center");
            assert_eq!(
                (
                    hit.primitive,
                    hit.shape_id,
                    hit.bbox,
                    hit.layer_id,
                    hit.owner_type,
                    request.db.primitive_name(hit),
                    hit.mask
                ),
                (target, id, bbox, layer, owner, pin, mask)
            );
            let after = highlighted(request.clone(), hit);
            assert_highlight_diff(before, &after, bbox);
        }
    });
}
