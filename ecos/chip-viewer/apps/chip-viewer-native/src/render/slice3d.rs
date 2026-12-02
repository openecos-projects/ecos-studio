use chipgeom_format::Rect32;

use crate::camera3d::Vec3;

/// Fractions of the die (X/Y) and physical layer stack (Z).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Slice3d {
    pub x: SliceRange,
    pub y: SliceRange,
    pub z: SliceRange,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct SliceRange {
    min: f32,
    max: f32,
}

impl Default for SliceRange {
    fn default() -> Self {
        Self { min: 0.0, max: 1.0 }
    }
}

impl SliceRange {
    pub fn ratios(self) -> [f32; 2] {
        [self.min, self.max]
    }

    pub fn set_min(&mut self, value: f32) {
        if value.is_finite() {
            self.min = value.clamp(0.0, self.max);
        }
    }

    pub fn set_max(&mut self, value: f32) {
        if value.is_finite() {
            self.max = value.clamp(self.min, 1.0);
        }
    }

    fn bounds(self, start: f32, end: f32) -> (f32, f32) {
        let interpolate = |ratio| start + (end - start) * ratio;
        let min = if self.min == 0.0 {
            -f32::MAX
        } else {
            interpolate(self.min)
        };
        let max = if self.max == 1.0 {
            f32::MAX
        } else {
            interpolate(self.max)
        };
        (min, max)
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct SliceBounds {
    pub min: [f32; 4],
    pub max: [f32; 4],
}

impl Slice3d {
    pub fn bounds(self, die: Rect32, scaled_stack_height: f32) -> SliceBounds {
        let (x0, x1) = self.x.bounds(die.lx as f32, die.hx as f32);
        let (y0, y1) = self.y.bounds(die.ly as f32, die.hy as f32);
        let (z0, z1) = self.z.bounds(0.0, scaled_stack_height);
        SliceBounds {
            min: [x0, y0, z0, 0.0],
            max: [x1, y1, z1, 0.0],
        }
    }
}

impl SliceBounds {
    pub fn clip_box(self, min: Vec3, max: Vec3) -> Option<(Vec3, Vec3)> {
        let min = Vec3::new(
            min.x.max(self.min[0]),
            min.y.max(self.min[1]),
            min.z.max(self.min[2]),
        );
        let max = Vec3::new(
            max.x.min(self.max[0]),
            max.y.min(self.max[1]),
            max.z.min(self.max[2]),
        );
        (min.x <= max.x && min.y <= max.y && min.z <= max.z).then_some((min, max))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slice_clamps_bounds_and_preserves_the_other_handle() {
        let mut range = SliceRange::default();
        range.set_max(0.75);
        range.set_min(1.5);
        assert_eq!(range.ratios(), [0.75, 0.75]);
        range.set_max(-1.0);
        range.set_min(f32::NAN);
        assert_eq!(range.ratios(), [0.75, 0.75]);
        range.set_min(-1.0);
        range.set_max(2.0);
        assert_eq!(range, SliceRange::default());
    }

    #[test]
    fn default_slice_keeps_geometry_outside_the_die_and_stack() {
        let min = Vec3::new(-1.0, -1.0, -1.0);
        let max = Vec3::new(1000.0, 1000.0, 1000.0);
        assert_eq!(
            Slice3d::default()
                .bounds(Rect32::default(), 10.0)
                .clip_box(min, max),
            Some((min, max))
        );
    }
}
