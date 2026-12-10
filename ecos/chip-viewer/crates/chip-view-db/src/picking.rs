use super::*;

impl ChipViewDb {
    /// Hit-test live geometry in a spatially bounded aperture, topmost record first.
    pub fn pick_shapes_where(
        &self,
        layer_ids: &[u16],
        point: Point32,
        slop: f64,
        mut include: impl FnMut(&ShapeRecord) -> bool,
    ) -> Vec<ShapeId> {
        let slop = slop.max(0.0);
        let radius = slop.ceil() as i32;
        let bounds = Rect32 {
            lx: point.x.saturating_sub(radius),
            ly: point.y.saturating_sub(radius),
            hx: point.x.saturating_add(radius),
            hy: point.y.saturating_add(radius),
        };
        let shapes = self.snapshot.shapes();
        let mut indices = Vec::new();
        for &layer in layer_ids {
            indices.extend(
                self.layer_index
                    .spatial_candidate_indices(shapes, layer, bounds),
            );
        }
        indices.sort_unstable_by(|a, b| b.cmp(a));
        indices.dedup();
        indices
            .into_iter()
            .filter_map(|index| {
                let shape = &shapes[index];
                (shape.state == ShapeState::Alive as u8
                    && is_pickable_shape_kind(shape.kind)
                    && include(shape)
                    && hit(self.shape_geometry(shape), point, slop))
                .then_some(shape.id)
            })
            .collect()
    }
}

fn hit(geometry: ShapeGeometry, point: Point32, slop: f64) -> bool {
    let delta = |a: Point32, b: Point32| {
        (
            f64::from(a.x) - f64::from(b.x),
            f64::from(a.y) - f64::from(b.y),
        )
    };
    match geometry {
        ShapeGeometry::Line(line) => {
            let (dx, dy) = delta(line.end, line.begin);
            let (px, py) = delta(point, line.begin);
            let len2 = dx * dx + dy * dy;
            let t = if len2 == 0.0 {
                0.0
            } else {
                ((px * dx + py * dy) / len2).clamp(0.0, 1.0)
            };
            let radius = slop + 0.5 * f64::from(line.width.unsigned_abs());
            (px - dx * t).powi(2) + (py - dy * t).powi(2) <= radius * radius
        }
        ShapeGeometry::Rect(rect) => rect_distance_squared(rect, point) as f64 <= slop * slop,
        ShapeGeometry::Point(p) => {
            let (dx, dy) = delta(point, p.point);
            dx * dx + dy * dy <= slop * slop
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn picks_capsule_body_and_round_caps_with_slop() {
        let geometry = ShapeGeometry::Line(LinePayload {
            begin: Point32 { x: 0, y: 0 },
            end: Point32 { x: 100, y: 100 },
            width: 8,
            flags: 0,
        });
        assert!(!hit(geometry, Point32 { x: 0, y: 100 }, 6.0));
        assert!(hit(geometry, Point32 { x: 106, y: 108 }, 6.0));
        assert!(!hit(geometry, Point32 { x: 107, y: 108 }, 6.0));
        assert!(hit(geometry, Point32 { x: 48, y: 52 }, 0.0));
    }
}
