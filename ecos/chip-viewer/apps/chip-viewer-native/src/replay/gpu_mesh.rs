//! Keep immutable Replay meshes on the GPU across animation frames. Each slot
//! owns only its current mesh; changing scenes cannot accumulate GPU history.
use crate::replay::gpu_animation::{AnimatedMesh, VertexMotion};
use egui::{Mesh, Painter};
use std::sync::Arc;
use wgpu::util::DeviceExt;

#[derive(Clone, Copy)]
pub enum Slot {
    Base,
    MacroIo,
    Ghosts,
    Deleted,
    Highlights,
    Dynamic,
    DynamicHighlights,
}

pub fn paint(
    painter: &Painter,
    mesh: Arc<Mesh>,
    slot: Slot,
    format: Option<wgpu::TextureFormat>,
    opacity: f32,
) {
    if let Some(format) = format {
        painter.add(egui_wgpu::Callback::new_paint_callback(
            painter.ctx().screen_rect(),
            Draw {
                mesh,
                slot,
                format,
                opacity,
                animation: None,
                progress: 1.0,
            },
        ));
    } else if !mesh.is_empty() && opacity > 0.0 {
        let mut painter = painter.clone();
        painter.multiply_opacity(opacity);
        painter.add(egui::Shape::Mesh(mesh));
    }
}

pub fn paint_animated(
    painter: &Painter,
    mesh: &AnimatedMesh,
    slot: Slot,
    format: wgpu::TextureFormat,
    progress: f32,
) {
    painter.add(egui_wgpu::Callback::new_paint_callback(
        painter.ctx().screen_rect(),
        Draw {
            mesh: mesh.mesh.clone(),
            slot,
            format,
            opacity: 1.0,
            animation: Some(mesh.motion.clone()),
            progress,
        },
    ));
}

pub(super) fn release_resources(state: &egui_wgpu::RenderState) {
    state
        .renderer
        .write()
        .callback_resources
        .remove::<Resources>();
}

fn mesh_fits(mesh: &Mesh, max_buffer_size: u64) -> bool {
    std::mem::size_of_val(mesh.vertices.as_slice()) as u64 <= max_buffer_size
        && std::mem::size_of_val(mesh.indices.as_slice()) as u64 <= max_buffer_size
}

/// Sample complete triangles across the slot, remapping only their referenced vertices.
pub(super) fn fit_static(mesh: &mut Arc<Mesh>, limit: u64) -> bool {
    if mesh_fits(mesh, limit) {
        return false;
    }
    let budget = limit / (3 * std::mem::size_of::<egui::epaint::Vertex>().max(4)) as u64;
    let mut sampled = Mesh::with_texture(mesh.texture_id);
    if budget > 0 {
        let triangles = mesh.indices.chunks_exact(3);
        let stride = triangles.len().div_ceil(budget as usize).max(1);
        for triangle in triangles.step_by(stride) {
            for &index in triangle {
                sampled.indices.push(sampled.vertices.len() as u32);
                sampled.vertices.push(mesh.vertices[index as usize]);
            }
        }
    }
    *mesh = Arc::new(sampled);
    true
}

#[test]
fn oversized_static_slot_retains_valid_sampled_triangles() {
    let mut mesh = Mesh::default();
    for x in 0..8 {
        mesh.add_colored_rect(
            egui::Rect::from_min_size(egui::pos2(x as f32, 0.), egui::vec2(1., 1.)),
            egui::Color32::WHITE,
        );
    }
    let mut mesh = Arc::new(mesh);
    let limit = 6 * std::mem::size_of::<egui::epaint::Vertex>() as u64;
    assert!(fit_static(&mut mesh, limit));
    assert!(mesh.is_valid() && !mesh.is_empty() && mesh_fits(&mesh, limit));
    assert!(!fit_static(&mut mesh, limit));
}

fn motion_fits(
    mesh: &Mesh,
    motion: &[VertexMotion],
    max_buffer_size: u64,
    max_binding_size: usize,
) -> bool {
    let bytes = std::mem::size_of_val(motion);
    motion.len() >= mesh.vertices.len()
        && bytes <= max_binding_size
        && bytes as u64 <= max_buffer_size
}

pub(super) fn animation_fits(
    animated: &AnimatedMesh,
    max_buffer_size: u64,
    max_binding_size: usize,
) -> bool {
    animated.mesh.is_empty()
        || (mesh_fits(&animated.mesh, max_buffer_size)
            && motion_fits(
                &animated.mesh,
                &animated.motion,
                max_buffer_size,
                max_binding_size,
            ))
}

struct Draw {
    mesh: Arc<Mesh>,
    slot: Slot,
    format: wgpu::TextureFormat,
    opacity: f32,
    animation: Option<Arc<Vec<VertexMotion>>>,
    progress: f32,
}
struct Buffers {
    mesh: Arc<Mesh>,
    animation: Option<Arc<Vec<VertexMotion>>>,
    vertices: wgpu::Buffer,
    indices: wgpu::Buffer,
    uniform: wgpu::Buffer,
    group: wgpu::BindGroup,
}
struct Resources {
    format: wgpu::TextureFormat,
    pipeline: wgpu::RenderPipeline,
    layout: wgpu::BindGroupLayout,
    slots: [Option<Buffers>; 7],
}

impl Resources {
    fn new(device: &wgpu::Device, format: wgpu::TextureFormat) -> Self {
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("replay retained mesh"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::VERTEX,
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
            label: Some("replay retained mesh"),
            bind_group_layouts: &[&layout],
            push_constant_ranges: &[],
        });
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("replay retained mesh"),
            source: wgpu::ShaderSource::Wgsl(include_str!("gpu_mesh.wgsl").into()),
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("replay retained mesh"), layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader, entry_point: Some("vertex"), compilation_options: Default::default(),
                buffers: &[wgpu::VertexBufferLayout {
                    array_stride: std::mem::size_of::<egui::epaint::Vertex>() as u64,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &wgpu::vertex_attr_array![0 => Float32x2, 1 => Float32x2, 2 => Unorm8x4],
                }],
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader, entry_point: Some(if format.is_srgb() { "fragment_linear" } else { "fragment_gamma" }),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState { format, blend: Some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING), write_mask: wgpu::ColorWrites::ALL })],
            }),
            primitive: Default::default(), depth_stencil: None, multisample: Default::default(),
            multiview: None, cache: None,
        });
        Self {
            format,
            pipeline,
            layout,
            slots: std::array::from_fn(|_| None),
        }
    }
}

impl egui_wgpu::CallbackTrait for Draw {
    fn prepare(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        screen: &egui_wgpu::ScreenDescriptor,
        _: &mut wgpu::CommandEncoder,
        resources: &mut egui_wgpu::CallbackResources,
    ) -> Vec<wgpu::CommandBuffer> {
        let limits = device.limits();
        if self.mesh.is_empty()
            || self.opacity <= 0.0
            || screen.size_in_pixels.contains(&0)
            || !screen.pixels_per_point.is_finite()
            || screen.pixels_per_point <= 0.0
            || !mesh_fits(&self.mesh, limits.max_buffer_size)
            || self.animation.as_ref().is_some_and(|motion| {
                !motion_fits(
                    &self.mesh,
                    motion,
                    limits.max_buffer_size,
                    limits.max_storage_buffer_binding_size as usize,
                )
            })
        {
            if let Some(resources) = resources.get_mut::<Resources>() {
                resources.slots[self.slot as usize] = None;
            }
            return Vec::new();
        }
        if resources
            .get::<Resources>()
            .is_none_or(|cached| cached.format != self.format)
        {
            resources.insert(Resources::new(device, self.format));
        }
        let resources = resources.get_mut::<Resources>().unwrap();
        let slot = &mut resources.slots[self.slot as usize];
        if !slot.as_ref().is_some_and(|buffers| {
            Arc::ptr_eq(&buffers.mesh, &self.mesh)
                && match (&buffers.animation, &self.animation) {
                    (Some(cached), Some(current)) => Arc::ptr_eq(cached, current),
                    (None, None) => true,
                    _ => false,
                }
        }) {
            let vertices = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("replay mesh vertices"),
                contents: bytemuck::cast_slice(&self.mesh.vertices),
                usage: wgpu::BufferUsages::VERTEX,
            });
            let indices = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("replay mesh indices"),
                contents: bytemuck::cast_slice(&self.mesh.indices),
                usage: wgpu::BufferUsages::INDEX,
            });
            let uniform = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("replay mesh viewport"),
                size: 32,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            let dummy = [VertexMotion::default()];
            let animation = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("replay vertex animation"),
                contents: bytemuck::cast_slice(
                    self.animation.as_deref().map_or(&dummy[..], Vec::as_slice),
                ),
                usage: wgpu::BufferUsages::STORAGE,
            });
            let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("replay mesh viewport"),
                layout: &resources.layout,
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: uniform.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: animation.as_entire_binding(),
                    },
                ],
            });
            *slot = Some(Buffers {
                mesh: self.mesh.clone(),
                animation: self.animation.clone(),
                vertices,
                indices,
                uniform,
                group,
            });
        }
        let uniform = [
            screen.size_in_pixels[0] as f32 / screen.pixels_per_point,
            screen.size_in_pixels[1] as f32 / screen.pixels_per_point,
            self.opacity,
            self.progress,
            if self.animation.is_some() { 1.0 } else { 0.0 },
            0.0,
            0.0,
            0.0,
        ];
        queue.write_buffer(
            &slot.as_ref().unwrap().uniform,
            0,
            bytemuck::cast_slice(&uniform),
        );
        Vec::new()
    }

    fn paint(
        &self,
        _: egui::PaintCallbackInfo,
        pass: &mut wgpu::RenderPass<'static>,
        resources: &egui_wgpu::CallbackResources,
    ) {
        let Some(resources) = resources.get::<Resources>() else {
            return;
        };
        let Some(buffers) = &resources.slots[self.slot as usize] else {
            return;
        };
        pass.set_pipeline(&resources.pipeline);
        pass.set_bind_group(0, &buffers.group, &[]);
        pass.set_vertex_buffer(0, buffers.vertices.slice(..));
        pass.set_index_buffer(buffers.indices.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..buffers.mesh.indices.len() as u32, 0, 0..1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui_wgpu::CallbackTrait;

    #[test]
    fn animation_budget_checks_each_buffer_and_requires_motion_per_vertex() {
        let mut mesh = Mesh::default();
        mesh.add_colored_rect(
            egui::Rect::from_min_size(egui::Pos2::ZERO, egui::Vec2::splat(5.0)),
            egui::Color32::RED,
        );
        let vertex_bytes = std::mem::size_of_val(mesh.vertices.as_slice()) as u64;
        let mut animated = AnimatedMesh {
            motion: Arc::new(vec![VertexMotion::default(); mesh.vertices.len()]),
            mesh: Arc::new(mesh),
        };
        let motion_bytes = std::mem::size_of_val(animated.motion.as_slice());
        assert!(animation_fits(&animated, vertex_bytes, motion_bytes));
        assert!(!animation_fits(&animated, vertex_bytes - 1, motion_bytes));
        assert!(!animation_fits(&animated, vertex_bytes, motion_bytes - 1));
        Arc::make_mut(&mut animated.mesh).indices.resize(100, 0);
        assert!(!animation_fits(&animated, vertex_bytes, motion_bytes));
        animated.motion = Arc::new(vec![VertexMotion::default()]);
        assert!(!animation_fits(&animated, 1024, 1024));
    }

    #[test]
    fn gpu_mesh_upload_and_both_color_targets_validate() {
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
        let Some(adapter) = pollster::block_on(instance.request_adapter(&Default::default()))
        else {
            return;
        };
        let Ok((device, queue)) =
            pollster::block_on(adapter.request_device(&Default::default(), None))
        else {
            return;
        };
        let mut resources = egui_wgpu::CallbackResources::default();
        for format in [
            wgpu::TextureFormat::Bgra8Unorm,
            wgpu::TextureFormat::Bgra8UnormSrgb,
        ] {
            device.push_error_scope(wgpu::ErrorFilter::Validation);
            let mut mesh = Mesh::default();
            mesh.add_colored_rect(
                egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(20.0, 10.0)),
                egui::Color32::RED,
            );
            let mut draw = Draw {
                mesh: Arc::new(mesh),
                slot: Slot::Base,
                format,
                opacity: 0.5,
                animation: None,
                progress: 0.5,
            };
            let mut encoder = device.create_command_encoder(&Default::default());
            let screen = egui_wgpu::ScreenDescriptor {
                size_in_pixels: [200, 100],
                pixels_per_point: 2.0,
            };
            draw.prepare(&device, &queue, &screen, &mut encoder, &mut resources);
            let cached = resources.get::<Resources>().unwrap().slots[0]
                .as_ref()
                .unwrap();
            assert!(Arc::ptr_eq(&cached.mesh, &draw.mesh));
            assert_eq!(cached.indices.size(), 6 * 4);
            assert_eq!(resources.get::<Resources>().unwrap().format, format);
            // Render an interpolated move and inspect actual GPU pixels. The
            // rectangle moves right by 10 points at t=.5, with 2x pixel scaling.
            draw.animation = Some(Arc::new(vec![
                VertexMotion {
                    offset: [20.0, 0.0],
                    start: 0.0,
                    duration: -1.0,
                };
                draw.mesh.vertices.len()
            ]));
            draw.prepare(&device, &queue, &screen, &mut encoder, &mut resources);
            let texture = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("replay GPU pixel validation"),
                size: wgpu::Extent3d {
                    width: 200,
                    height: 100,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            let view = texture.create_view(&Default::default());
            {
                let mut pass = encoder
                    .begin_render_pass(&wgpu::RenderPassDescriptor {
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
                    })
                    .forget_lifetime();
                let rect = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100.0, 50.0));
                draw.paint(
                    egui::PaintCallbackInfo {
                        viewport: rect,
                        clip_rect: rect,
                        pixels_per_point: 2.0,
                        screen_size_px: [200, 100],
                    },
                    &mut pass,
                    &resources,
                );
            }
            let buffer = device.create_buffer(&wgpu::BufferDescriptor {
                label: None,
                size: 1024 * 100,
                usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            encoder.copy_texture_to_buffer(
                texture.as_image_copy(),
                wgpu::TexelCopyBufferInfo {
                    buffer: &buffer,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(1024),
                        rows_per_image: None,
                    },
                },
                texture.size(),
            );
            queue.submit([encoder.finish()]);
            let (sender, receiver) = std::sync::mpsc::channel();
            buffer
                .slice(..)
                .map_async(wgpu::MapMode::Read, move |result| {
                    sender.send(result).unwrap();
                });
            device.poll(wgpu::Maintain::Wait);
            receiver.recv().unwrap().unwrap();
            let bytes = buffer.slice(..).get_mapped_range();
            let pixel = |x: usize| &bytes[10 * 1024 + x * 4..10 * 1024 + x * 4 + 4];
            assert_eq!(pixel(5), &[0, 0, 0, 0]);
            let red = pixel(30);
            assert!(
                red[0] <= 1
                    && red[1] <= 1
                    && (126..=129).contains(&red[2])
                    && (126..=129).contains(&red[3]),
                "{format:?}: {red:?}"
            );
            assert_eq!(pixel(70), &[0, 0, 0, 0]);
            draw.animation = Some(Arc::new(Vec::new()));
            let mut encoder = device.create_command_encoder(&Default::default());
            draw.prepare(&device, &queue, &screen, &mut encoder, &mut resources);
            assert!(resources.get::<Resources>().unwrap().slots[0].is_none());
            draw.animation = None;
            let empty_screen = egui_wgpu::ScreenDescriptor {
                size_in_pixels: [0, 100],
                ..screen
            };
            draw.prepare(&device, &queue, &empty_screen, &mut encoder, &mut resources);
            assert!(resources.get::<Resources>().unwrap().slots[0].is_none());
            assert!(pollster::block_on(device.pop_error_scope()).is_none());
        }
    }
}
