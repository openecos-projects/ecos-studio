use super::*;
use wgpu::util::DeviceExt;

#[test]
#[cfg_attr(not(feature = "render-pixel-tests"), ignore)]
fn gpu_pixels_preserve_patterns_and_cull_layers_at_large_coordinates() {
    let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
    let Some(adapter) =
        pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions::default()))
    else {
        eprintln!("Skipping pixel test: no graphics adapter");
        return;
    };
    let (device, queue) =
        pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor::default(), None))
            .unwrap();
    let resources = CanvasGpuResources::new(&device, wgpu::TextureFormat::Rgba8Unorm).unwrap();
    const ORIGIN: i32 = 1_800_000_000;
    let mut shapes: Vec<_> = (0..10)
        .map(|pattern| GpuShapeInstance {
            rect_dbu: [8 + pattern * 64, 8, 56 + pattern * 64, 56],
            fill_rgba: pack_rgba_u32([40, 160, 230, 180]),
            frame_rgba: pack_rgba_u32([230, 170, 30, 220]),
            pattern_bits: pattern as u32 | (31 << 18) | (127 << 24),
            width: 1.0,
        })
        .collect();
    shapes.push(GpuShapeInstance {
        rect_dbu: [600, 8, 608, 16],
        fill_rgba: pack_rgba_u32([40, 160, 230, 180]),
        frame_rgba: pack_rgba_u32([230, 170, 30, 220]),
        pattern_bits: 8 | (31 << 18) | (127 << 24),
        width: 1.0,
    });
    shapes.push(GpuShapeInstance {
        rect_dbu: [620, 8, 621, 16],
        fill_rgba: pack_rgba_u32([40, 160, 230, 180]),
        frame_rgba: 0,
        pattern_bits: 1 | (3 << 18) | (32 << 24),
        width: 0.0,
    });
    shapes.push(GpuShapeInstance {
        rect_dbu: [4, 16, 4, 32],
        fill_rgba: u32::MAX,
        frame_rgba: u32::MAX,
        pattern_bits: 1 | (1 << 16) | (31 << 18) | (127 << 24),
        width: 4.0,
    });
    for shape in &mut shapes {
        shape.rect_dbu = shape.rect_dbu.map(|coord| coord + ORIGIN);
    }
    let instances = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("pattern fixture"),
        contents: bytemuck::cast_slice(&shapes),
        usage: wgpu::BufferUsages::STORAGE,
    });
    let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout: &resources.bind_group_layout,
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: resources.uniform_buffer.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: instances.as_entire_binding(),
            },
        ],
    });
    let render = |interacting, layer_visibility_mask, visibility_mask, scale_px_per_dbu| {
        let uniform = CanvasUniform {
            layer_visibility_mask,
            world_center_dbu_i: [ORIGIN; 2],
            world_center_dbu_frac: [0.25; 2],
            canvas_center_px: [0.0, 64.0],
            scale_px_per_dbu,
            pixels_per_point: 1.0,
            pattern_min_size_px: PATTERN_MIN_SIZE_PX,
            min_shape_screen_size: MIN_SHAPE_SCREEN_SIZE,
            screen_size_px: [640.0, 64.0],
            is_interacting: interacting,
            global_alpha: 1.0,
            visibility_mask,
            show_context: 1,
            pattern_frame_fade_size_px: PATTERN_FRAME_FADE_SIZE_PX,
            reserved: [0; 3],
        };
        queue.write_buffer(&resources.uniform_buffer, 0, bytemuck::bytes_of(&uniform));
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: None,
            size: wgpu::Extent3d {
                width: 640,
                height: 64,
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
        let readback = device.create_buffer(&wgpu::BufferDescriptor {
            label: None,
            size: 640 * 64 * 4,
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&Default::default());
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: None,
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&resources.pipeline);
            pass.set_bind_group(0, &group, &[]);
            pass.draw(0..6, 0..shapes.len() as u32);
        }
        encoder.copy_texture_to_buffer(
            texture.as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: &readback,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(640 * 4),
                    rows_per_image: Some(64),
                },
            },
            texture.size(),
        );
        queue.submit([encoder.finish()]);
        let (send, receive) = std::sync::mpsc::channel();
        readback
            .slice(..)
            .map_async(wgpu::MapMode::Read, move |result| {
                send.send(result).unwrap();
            });
        device.poll(wgpu::Maintain::Wait);
        receive.recv().unwrap().unwrap();
        let pixels = readback.slice(..).get_mapped_range().to_vec();
        pixels
    };
    let all_layers = [u32::MAX; 4];
    let stationary = render(0.0, all_layers, u32::MAX, 1.0);
    let interacting = render(1.0, all_layers, u32::MAX, 1.0);
    assert!(stationary.iter().any(|byte| *byte != 0));
    let small_grid_pixel = (52 * 640 + 604) * 4;
    assert!(stationary[small_grid_pixel + 3] > 0);
    let alpha = |pixels: &[u8], x: usize, y: usize| pixels[(y * 640 + x) * 4 + 3];
    assert!(alpha(&stationary, 2, 40) > 0);
    assert_eq!(alpha(&stationary, 1, 40), 0);
    let zoomed = render(0.0, all_layers, u32::MAX, 2.0);
    assert!(alpha(&zoomed, 4, 16) > 0);
    assert_eq!(alpha(&zoomed, 2, 16), 0);
    assert!(alpha(&stationary, 619, 52) > 0);
    assert!(alpha(&stationary, 620, 52) > 0);
    assert_eq!(alpha(&stationary, 618, 52), 0);
    let hidden_layer = render(0.0, [u32::MAX, 0, u32::MAX, u32::MAX], u32::MAX, 1.0);
    let hidden_category = render(0.0, all_layers, !(1 << 3), 1.0);
    assert_eq!(hidden_layer, hidden_category);
    assert_eq!(alpha(&hidden_layer, 620, 52), 0);
    assert!(hidden_layer[small_grid_pixel + 3] > 0);
    let changed = stationary
        .chunks_exact(4)
        .zip(interacting.chunks_exact(4))
        .filter(|(before, during)| before != during)
        .count();
    assert_eq!(changed, 0, "interaction changed pattern pixels");
}

#[test]
fn shader_validates_and_matches_rust_buffer_layout() {
    use wgpu::naga::{front::wgsl, valid, TypeInner};

    let module = wgsl::parse_str(WGSL_CANVAS_SHADER).unwrap();
    valid::Validator::new(valid::ValidationFlags::all(), valid::Capabilities::all())
        .validate(&module)
        .unwrap();

    let layout = |name| {
        let (_, ty) = module
            .types
            .iter()
            .find(|(_, ty)| ty.name.as_deref() == Some(name))
            .unwrap();
        let TypeInner::Struct { members, span } = &ty.inner else {
            panic!("expected WGSL struct {name}");
        };
        (
            *span as usize,
            members
                .iter()
                .map(|member| member.offset as usize)
                .collect::<Vec<_>>(),
        )
    };
    use std::mem::{offset_of, size_of};
    assert_eq!(
        layout("CanvasUniform"),
        (
            size_of::<CanvasUniform>(),
            vec![
                offset_of!(CanvasUniform, layer_visibility_mask),
                offset_of!(CanvasUniform, world_center_dbu_i),
                offset_of!(CanvasUniform, world_center_dbu_frac),
                offset_of!(CanvasUniform, canvas_center_px),
                offset_of!(CanvasUniform, scale_px_per_dbu),
                offset_of!(CanvasUniform, pixels_per_point),
                offset_of!(CanvasUniform, pattern_min_size_px),
                offset_of!(CanvasUniform, min_shape_screen_size),
                offset_of!(CanvasUniform, screen_size_px),
                offset_of!(CanvasUniform, is_interacting),
                offset_of!(CanvasUniform, global_alpha),
                offset_of!(CanvasUniform, visibility_mask),
                offset_of!(CanvasUniform, show_context),
                offset_of!(CanvasUniform, pattern_frame_fade_size_px),
                offset_of!(CanvasUniform, reserved),
                offset_of!(CanvasUniform, reserved) + 4,
                offset_of!(CanvasUniform, reserved) + 8,
            ]
        )
    );
    assert_eq!(
        layout("GpuShapeInstance"),
        (
            size_of::<GpuShapeInstance>(),
            vec![
                offset_of!(GpuShapeInstance, rect_dbu),
                offset_of!(GpuShapeInstance, fill_rgba),
                offset_of!(GpuShapeInstance, frame_rgba),
                offset_of!(GpuShapeInstance, pattern_bits),
                offset_of!(GpuShapeInstance, width),
            ]
        )
    );
}

#[test]
fn integer_relative_dbu_matches_f64_near_large_view_centers() {
    for center in [
        [1_800_000_000.25, -1_900_000_000.75],
        [16_777_217.5, -16_777_217.5],
    ] {
        let (whole, fraction) = split_world_center(center);
        for axis in 0..2 {
            for delta in [-17, -1, 0, 1, 17] {
                let coord = whole[axis] + delta;
                let relative = (coord - whole[axis]) as f32 - fraction[axis];
                assert_eq!(f64::from(relative), f64::from(coord) - center[axis]);
            }
        }
    }

    for (coord, center) in [(i32::MAX, i32::MIN), (i32::MIN, i32::MAX)] {
        let distance = coord.wrapping_sub(center);
        assert!(((coord ^ center) & (coord ^ distance)) < 0);
        let relative = coord as f32 - center as f32;
        assert_eq!(relative, (f64::from(coord) - f64::from(center)) as f32);
    }
}

#[test]
fn line_instances_retain_physical_width_for_camera_zoom() {
    let line = chipgeom_format::LinePayload {
        begin: chipgeom_format::Point32 { x: 200, y: 700 },
        end: chipgeom_format::Point32 { x: 550, y: 700 },
        width: 80,
        flags: 0,
    };
    let style = chip_display::LayerStyle::default_for_layer(1, chip_display::ColorTheme::Foundry);
    let packed = pack_gpu_instance(chip_view_db::ShapeGeometry::Line(line), style, 0, false, 0);
    assert_eq!(
        (packed.rect_dbu, packed.width),
        ([200, 700, 550, 700], 80.0)
    );
}

#[test]
fn tile_size_scales_with_density_and_handles_extreme_bounds() {
    use chipgeom_format::Rect32;
    let die = Rect32 {
        lx: 0,
        ly: 0,
        hx: 1_300_000,
        hy: 1_300_000,
    };
    assert_eq!(gpu_tile_size_dbu(die, 500_000), 600_000);
    assert_eq!(gpu_tile_size_dbu(Rect32::default(), 1_000_000), 600_000);
    assert_eq!(
        gpu_tile_size_dbu(
            Rect32 {
                hx: 50_000,
                hy: 50_000,
                ..die
            },
            1_000_000
        ),
        600_000
    );
    assert_eq!(gpu_tile_size_dbu(die, 100_000_000), 120_000);
    assert_eq!(
        gpu_tile_size_dbu(
            Rect32 {
                lx: i32::MIN,
                hx: i32::MAX,
                ..die
            },
            15_462_057
        ),
        600_000
    );
    let size = gpu_tile_size_dbu(die, 15_462_057);
    assert!((180_000..182_000).contains(&size));
    let zoom = Rect32 {
        lx: 450_000,
        ly: 450_000,
        hx: 650_000,
        hy: 650_000,
    };
    assert_eq!(
        tile_coords_for_bbox(zoom, size),
        [(2, 2), (2, 3), (3, 2), (3, 3)]
    );
}
