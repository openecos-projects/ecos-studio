//! A revision is the complete set of inputs that determines the shared ground-plane region.
use crate::camera3d::OrbitCamera;
use egui::Vec2;

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Viewport {
    pub bounds: [i64; 4],
    pub size: Vec2,
    pub base_scale: f32,
    pub pan: [f64; 2],
    pub zoom: f32,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Mapping {
    pub origin: [i64; 2],
    pub divisor: f64,
    pub aspect: f32,
}
impl Mapping {
    fn center(self, v: Viewport, axis: usize) -> f64 {
        let relative =
            |index: usize| (i128::from(v.bounds[index]) - i128::from(self.origin[axis])) as f64;
        (relative(axis) + relative(axis + 2)) * 0.5
    }

    // For each corner of the visible rectangle, solve both perspective-frustum
    // inequalities at zoom one. All corner offsets scale linearly with zoom.
    fn unit_distance(self, v: Viewport, c: OrbitCamera) -> f32 {
        let half = v.size / (2.0 * v.base_scale * self.divisor as f32);
        let tan = (c.fov_y * 0.5).tan();
        let (sy, cy) = c.yaw.sin_cos();
        let (sp, cp) = c.pitch.sin_cos();
        let mut distance = f32::MIN_POSITIVE;
        for x in [-half.x, half.x] {
            for y in [-half.y, half.y] {
                let radial = x * cy + y * sy;
                let right = y * cy - x * sy;
                distance = distance
                    .max(radial * cp + (right.abs() / self.aspect).max((radial * sp).abs()) / tan);
            }
        }
        distance
    }
}

#[derive(Default)]
pub(super) struct SyncState {
    pub viewport: Option<Viewport>,
    applied: Option<(Viewport, Mapping, f32, f32)>,
}
impl SyncState {
    pub fn invalidate(&mut self) {
        self.applied = None;
    }

    pub fn apply_viewport(&mut self, m: Mapping, camera: &mut OrbitCamera) {
        let Some(v) = self.viewport else { return };
        let revision = (v, m, camera.pitch, camera.yaw);
        if self.applied == Some(revision) {
            return;
        }
        camera.target.x = ((m.center(v, 0) + v.pan[0]) / m.divisor) as f32;
        camera.target.y = ((m.center(v, 1) + v.pan[1]) / m.divisor) as f32;
        camera.target.z = 0.;
        camera.distance = m.unit_distance(v, *camera) / v.zoom;
        self.applied = Some(revision);
    }

    pub fn apply_orbit(&mut self, m: Mapping, camera: &mut OrbitCamera) -> Option<([f64; 2], f32)> {
        let mut v = self.viewport?;
        let distance = m.unit_distance(v, *camera);
        v.zoom = (distance / camera.distance).clamp(0.2, 256.);
        camera.distance = distance / v.zoom;
        camera.target.z = 0.;
        v.pan = [
            camera.target.x as f64 * m.divisor - m.center(v, 0),
            camera.target.y as f64 * m.divisor - m.center(v, 1),
        ];
        // Acknowledge the exact 2D state written by this 3D input before the next paint.
        self.applied = Some((v, m, camera.pitch, camera.yaw));
        self.viewport = Some(v);
        Some((v.pan, v.zoom))
    }
}

#[test]
fn camera_frames_all_four_corners_and_acknowledges_reverse_update() {
    let v = Viewport {
        bounds: [100, 100, 500, 300],
        size: egui::vec2(600., 330.),
        base_scale: 2.,
        pan: [10., -15.],
        zoom: 2.,
    };
    let m = Mapping {
        origin: [100, 100],
        divisor: 2.,
        aspect: 0.72,
    };
    let mut sync = SyncState {
        viewport: Some(v),
        ..Default::default()
    };
    let mut c = OrbitCamera::default();
    let angles = (c.yaw, c.pitch);
    sync.apply_viewport(m, &mut c);
    assert_eq!((c.target.x, c.target.y), (105., 42.5));
    assert_eq!((c.yaw, c.pitch), angles);
    for dx in [-37.5, 37.5] {
        for dy in [-20.625, 20.625] {
            let p =
                c.view_proj(m.aspect)
                    .transform_point([c.target.x + dx, c.target.y + dy, 0., 1.]);
            assert!(p[3] > 0. && p[0].abs().max(p[1].abs()) <= p[3] * 1.0001);
        }
    }
    c.distance *= 2.;
    c.target.x += 5.;
    assert_eq!(sync.apply_orbit(m, &mut c), Some(([20., -15.], 1.)));
    let expected = c;
    for _ in 0..100 {
        sync.apply_viewport(m, &mut c);
    }
    assert_eq!(c, expected);
}
