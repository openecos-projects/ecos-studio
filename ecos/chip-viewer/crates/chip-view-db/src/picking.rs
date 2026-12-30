use super::*;

impl ChipViewDb {
    /// Hit-test the actual geometry, including individual via parts and cell details.
    /// Instanced snapshots draw layers in the supplied order, then flat shapes,
    /// compact wires, instance details and via parts in logical order;
    /// V1 retains its global snapshot order. Return the topmost hit first.
    pub fn pick_primitives_where(
        &self,
        layer_ids: &[u16],
        point: Point32,
        slop: f64,
        mut include: impl FnMut(&ResolvedPrimitive) -> bool,
    ) -> Vec<ResolvedPrimitive> {
        let slop = slop.max(0.0);
        let bounds = aperture(point, slop.ceil() as u32);
        let mut hits = Vec::new();
        for (i, &layer) in layer_ids.iter().enumerate().rev() {
            if layer_ids[i + 1..].contains(&layer) {
                continue;
            }
            let start = hits.len();
            self.for_each_pick_candidate(layer, bounds, |p| {
                if hit(p.geometry, point, slop) {
                    hits.push(p);
                }
            });
            if self.v2.is_some() {
                hits[start..]
                    .sort_unstable_by_key(|p| std::cmp::Reverse(p.primitive.logical_order()));
            }
        }
        if self.v2.is_none() {
            hits.sort_unstable_by_key(|p| std::cmp::Reverse(p.primitive.logical_order()));
        }
        hits.retain(|p| include(p));
        hits
    }

    fn for_each_pick_candidate(
        &self,
        layer: u16,
        bounds: Rect32,
        mut visit: impl FnMut(ResolvedPrimitive),
    ) {
        self.for_each_physical_ref(
            layer,
            bounds,
            PrimitiveDetailMode::FullDetail,
            |reference| {
                if let PrimitiveRef::FlatShape(i) = reference {
                    if !is_pickable_shape_kind(self.snapshot.shapes()[i].kind) {
                        return;
                    }
                }
                if let Some(p) = self
                    .resolve_primitive(reference)
                    .filter(|p| p.bbox.intersects(bounds))
                {
                    visit(p);
                }
            },
        );
    }

    /// Physical selection stack. Several visible rectangles can share one ID.
    pub fn pick_shapes_where(
        &self,
        layer_ids: &[u16],
        point: Point32,
        slop: f64,
        mut include: impl FnMut(&ShapeRecord) -> bool,
    ) -> Vec<ShapeId> {
        let mut seen = HashSet::new();
        self.pick_primitives_where(layer_ids, point, slop, |p| {
            self.primitive_record(p)
                .is_some_and(|shape| include(&shape))
        })
        .into_iter()
        .map(|p| p.shape_id)
        .filter(|&id| self.v2.is_none() || seen.insert(id))
        .collect()
    }

    pub(super) fn point_candidates(&self, layers: &[u16], bounds: Rect32) -> Vec<ShapeId> {
        if self.v2.is_none() {
            return self.query_layers_intersect(layers, bounds);
        }
        let mut ids = Vec::new();
        let mut seen = HashSet::new();
        for &layer in layers {
            let start = ids.len();
            self.for_each_pick_candidate(layer, bounds, |p| {
                if seen.insert(p.shape_id) {
                    ids.push(p.shape_id);
                }
            });
            ids[start..].sort_unstable();
        }
        ids
    }

    pub(super) fn nearest_primitive(
        &self,
        layers: &[u16],
        point: Point32,
        max_distance: Option<i32>,
    ) -> Option<NearestShape> {
        // Expand until the best distance fits inside the aperture. This also
        // bounds unqualified searches without flattening the entire design.
        let limit = max_distance.map_or(u32::MAX, |d| d.max(0) as u32);
        let mut radius = limit.min(16);
        loop {
            let mut best = None;
            let bounds = aperture(point, radius);
            for &layer in layers {
                self.for_each_pick_candidate(layer, bounds, |p| {
                    let key = (rect_distance_squared(p.bbox, point), layer, p.shape_id);
                    if best.is_none_or(|old| key < old) {
                        best = Some(key);
                    }
                });
            }
            if let Some((distance_squared, _, shape_id)) = best {
                if radius == u32::MAX || distance_squared <= u64::from(radius).pow(2) {
                    return Some(NearestShape {
                        shape_id,
                        distance_squared,
                    });
                }
            }
            if radius == limit {
                return None;
            }
            radius = radius.saturating_mul(2).min(limit);
        }
    }
}

pub(super) fn aperture(point: Point32, radius: u32) -> Rect32 {
    Rect32 {
        lx: point.x.saturating_sub_unsigned(radius),
        ly: point.y.saturating_sub_unsigned(radius),
        hx: point.x.saturating_add_unsigned(radius),
        hy: point.y.saturating_add_unsigned(radius),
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
