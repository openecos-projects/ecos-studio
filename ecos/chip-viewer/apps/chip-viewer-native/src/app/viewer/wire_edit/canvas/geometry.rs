use super::*;

pub(super) fn orthogonal_push(points: &mut Vec<[i32; 2]>, p: [i32; 2], vertical: bool) {
    if let Some(&last) = points.last() {
        if last == p {
            return;
        }
        if last[0] != p[0] && last[1] != p[1] {
            points.push(if vertical {
                [last[0], p[1]]
            } else {
                [p[0], last[1]]
            });
        }
    }
    points.push(p);
}
pub(super) fn shifted(v: i32, delta: i64) -> i32 {
    (i64::from(v) + delta).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}
fn nearest_track(value: i32, start: i64, step: i64, count: u32) -> i32 {
    let idx = ((f64::from(value) - start as f64) / step as f64)
        .round()
        .clamp(0.0, f64::from(count - 1)) as i64;
    start
        .saturating_add(idx.saturating_mul(step))
        .clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}
fn around(p: [i32; 2], slop: i32) -> Rect32 {
    Rect32 {
        lx: p[0].saturating_sub(slop),
        ly: p[1].saturating_sub(slop),
        hx: p[0].saturating_add(slop),
        hy: p[1].saturating_add(slop),
    }
}

impl LoadedViewer {
    pub(super) fn active_vertical(&self) -> bool {
        self.db.snapshot().layer_metadata().iter().any(|l| {
            l.name == self.wire_tools.layer && l.direction.eq_ignore_ascii_case("vertical")
        })
    }
    pub(super) fn wire_pitch(&self) -> [i32; 2] {
        let grid = self
            .db
            .snapshot()
            .manifest()
            .manufacture_grid
            .unwrap_or(1)
            .max(1);
        self.db
            .snapshot()
            .layer_metadata()
            .iter()
            .find(|l| self.wire_tools.snap_track && l.name == self.wire_tools.layer)
            .map_or([grid; 2], |l| [l.pitch_x.max(grid), l.pitch_y.max(grid)])
    }
    pub(super) fn wire_snap(&self, raw: [i32; 2], slop: i32, bypass: bool) -> [i32; 2] {
        if bypass {
            return raw;
        }
        let grid = self
            .db
            .snapshot()
            .manifest()
            .manufacture_grid
            .unwrap_or(1)
            .max(1);
        let mut snapped = raw.map(|v| {
            (f64::from(v) / f64::from(grid))
                .round()
                .mul_add(f64::from(grid), 0.0) as i32
        });
        if !self.wire_tools.snap_track {
            return snapped;
        }
        let mut best = [u32::MAX; 2];
        for track in self.db.grid_metadata().iter().filter(|g| {
            g.grid_type.eq_ignore_ascii_case("track")
                && g.step > 0
                && g.count > 0
                && g.layer_names.contains(&self.wire_tools.layer)
        }) {
            let axis = match track.direction.as_str() {
                "x" | "X" => 0,
                "y" | "Y" => 1,
                _ => continue,
            };
            let coord = nearest_track(raw[axis], track.start, track.step, track.count);
            let dist = raw[axis].abs_diff(coord);
            if dist < best[axis] {
                snapped[axis] = coord;
                best[axis] = dist;
            }
        }
        let Some(layer) = self.layers.iter().find(|l| l.name == self.wire_tools.layer) else {
            return snapped;
        };
        let bounds = around(raw, slop);
        let mut nearest = None;
        for shape in
            self.db
                .query_layer_primitives(layer.layer_id, bounds, PrimitiveDetailMode::FullDetail)
        {
            let owner = &shape.owner_ref;
            if matches!(
                OwnerType::from_raw(owner.owner_type),
                Some(
                    OwnerType::InstancePinPortShape
                        | OwnerType::IoPinPortShape
                        | OwnerType::PinPortShape
                )
            ) {
                let b = shape.bbox;
                let center = [b.lx.midpoint(b.hx), b.ly.midpoint(b.hy)];
                let dist = f64::from(center[0]) - f64::from(raw[0]);
                let dy = f64::from(center[1]) - f64::from(raw[1]);
                let dsq = dist * dist + dy * dy;
                if dsq <= f64::from(slop).powi(2) && nearest.is_none_or(|(d, _)| dsq < d) {
                    nearest = Some((dsq, center));
                }
            }
        }
        if self.wire_tools.tool == WireTool::Via {
            let metal = |name: &str| {
                let mut boxes = Vec::new();
                if let Some(layer) = self.layers.iter().find(|l| l.name == name) {
                    for shape in self.db.query_layer_primitives(
                        layer.layer_id,
                        bounds,
                        PrimitiveDetailMode::FullDetail,
                    ) {
                        if self.wires.suppressed_shapes.contains(&shape.shape_id) {
                            continue;
                        }
                        let o = &shape.owner_ref;
                        let is_target_wire = matches!(
                            OwnerType::from_raw(o.owner_type),
                            Some(OwnerType::NetWireSegment | OwnerType::SpecialWireSegment)
                        ) && self.db.owner_name(o)
                            == Some(self.wire_tools.net.as_str());
                        if is_target_wire {
                            let b = shape.bbox;
                            boxes.push([b.lx, b.ly, b.hx, b.hy]);
                        }
                    }
                }
                for w in self
                    .wires
                    .overlay_wires
                    .values()
                    .filter(|w| w.layer == name && w.net == self.wire_tools.net)
                {
                    boxes.extend(w.rects().filter(|b| {
                        b[0] <= bounds.hx
                            && b[1] <= bounds.hy
                            && b[2] >= bounds.lx
                            && b[3] >= bounds.ly
                    }));
                }
                boxes
            };
            let master = self.db.via_metadata().iter().find(|v| {
                !self.wire_tools.via_master.is_empty()
                    && (v.name == self.wire_tools.via_master
                        || v.master_name == self.wire_tools.via_master)
            });
            let top = metal(master.map_or(&self.wire_tools.to_layer, |v| &v.top_layer));
            for a in metal(master.map_or(&self.wire_tools.layer, |v| &v.bottom_layer)) {
                for b in &top {
                    let (lx, ly, hx, hy) = (
                        a[0].max(b[0]),
                        a[1].max(b[1]),
                        a[2].min(b[2]),
                        a[3].min(b[3]),
                    );
                    if lx > hx || ly > hy {
                        continue;
                    }
                    let center = [lx.midpoint(hx), ly.midpoint(hy)];
                    let dist = (f64::from(center[0]) - f64::from(raw[0])).powi(2)
                        + (f64::from(center[1]) - f64::from(raw[1])).powi(2);
                    if nearest.is_none_or(|(d, _)| dist < d) {
                        nearest = Some((dist, center));
                    }
                }
            }
        }
        nearest.map_or(snapped, |(_, p)| p)
    }

    pub(super) fn wire_pick(
        &mut self,
        pos: egui::Pos2,
        world: Rect32,
        canvas: egui::Rect,
        layers: &[LayerId],
        slop: i32,
        cycle: bool,
    ) {
        let p = screen_to_world_point(pos, world, canvas, self.zoom, self.pan);
        let hit = |b: [i32; 4]| {
            p.x >= b[0].saturating_sub(slop)
                && p.x <= b[2].saturating_add(slop)
                && p.y >= b[1].saturating_sub(slop)
                && p.y <= b[3].saturating_add(slop)
        };
        let mut hits = Vec::new();
        for (&id, w) in self.wires.overlay_wires.iter().rev() {
            if self.wire_layer(w).is_some() && w.rects().any(hit) {
                hits.push((w.layer != self.wire_tools.layer, WirePick::Wire(id), None));
            }
        }
        for (&id, v) in self.wires.overlay_vias.iter().rev() {
            if !self.object_visibility.vias {
                continue;
            }
            let mut present = false;
            let mut active = false;
            self.for_via_rects(v, |layer, b| {
                if hit([b.lx, b.ly, b.hx, b.hy]) {
                    present = true;
                    active |= layer.name == self.wire_tools.layer;
                }
            });
            if present {
                hits.push((!active, WirePick::Via(id), None));
            }
        }
        let active = self
            .layers
            .iter()
            .find(|l| l.name == self.wire_tools.layer)
            .map(|l| l.layer_id);
        for p in self.pick_shape_stack_at(pos, world, canvas, layers, slop) {
            if !self.wires.suppressed_shapes.contains(&p.shape_id) {
                hits.push((
                    Some(p.layer_id) != active,
                    WirePick::Snapshot(p.shape_id),
                    Some(p.primitive),
                ));
            }
        }
        hits.sort_by_key(|(inactive, ..)| *inactive);
        let repeat = self
            .wire_tools
            .last_pick
            .is_some_and(|old| old.distance(pos) <= 1.0);
        let ix = if cycle || repeat {
            hits.iter()
                .position(|(_, p, reference)| {
                    Some(*p) == self.wire_tools.selected && *reference == self.selected_primitive
                })
                .map_or(0, |i| (i + 1) % hits.len())
        } else {
            0
        };
        self.wire_tools.last_pick = Some(pos);
        self.wire_tools.selected = hits.get(ix).map(|(_, p, _)| *p);
        self.selected_primitive = hits.get(ix).and_then(|(_, _, reference)| *reference);
        self.selected = match self.wire_tools.selected {
            Some(WirePick::Snapshot(id)) => Some(id),
            _ => None,
        };
        if let Some(object) = self.wire_selected_object() {
            let (net, pdn) = match object {
                WireObject::Wire(w) => (w.net, w.domain == "pdn"),
                WireObject::Via(v) => (v.net, v.domain == "pdn"),
            };
            if (self.wire_tools.filter == "Power" && !pdn)
                || (self.wire_tools.filter == "Signal" && pdn)
            {
                self.wire_tools.filter = "All".into();
            }
            self.wire_tools.net = net;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bends_and_bounded_track_snap() {
        let mut points = vec![[0, 0]];
        orthogonal_push(&mut points, [10, 20], false);
        orthogonal_push(&mut points, [10, 20], true);
        assert_eq!(points, [[0, 0], [10, 0], [10, 20]]);
        assert_eq!(nearest_track(120, 5, 10, 10), 95);
        assert_eq!(nearest_track(-100, 5, 10, 10), 5);
    }

    #[test]
    fn slop_picks_active_layer_first_and_repeated_click_cycles_overlays() {
        let (dir, mut v) = crate::app::tests::close_test_loaded_viewer("wire-overlay-cycle");
        v.configure_domain(crate::EditDomain::Routing);
        v.layers = (1..=2)
            .map(|i| {
                let mut l = crate::app::tests::layer_state(i, true);
                l.name = format!("M{i}");
                l.order = u32::from(i);
                l
            })
            .collect();
        v.wire_tools.layer = "M1".into();
        let mut w = OverlayWire {
            points: vec![[2, 10], [80, 10]],
            width: 2,
            net: "clk".into(),
            layer: "M1".into(),
            domain: "net".into(),
            status: "fixed".into(),
        };
        let bottom = v.wires.add_wire(w.clone());
        w.layer = "M2".into();
        let top = v.wires.add_wire(w);
        let world = Rect32 {
            lx: 0,
            ly: 0,
            hx: 100,
            hy: 100,
        };
        let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100., 100.));
        let pos = world_to_screen_point(Point32 { x: 50, y: 17 }, world, canvas, v.zoom, v.pan);
        v.wire_pick(pos, world, canvas, &[], 6, false);
        assert_eq!(v.wire_tools.selected, Some(WirePick::Wire(bottom)));
        v.wire_pick(pos, world, canvas, &[], 6, false);
        assert_eq!(v.wire_tools.selected, Some(WirePick::Wire(top)));
        v.wire_pick(pos, world, canvas, &[], 6, true);
        assert_eq!(v.wire_tools.selected, Some(WirePick::Wire(bottom)));
        v.wire_pick(pos, world, canvas, &[], 5, false);
        assert_eq!(v.wire_tools.selected, None);
        drop(v);
        fs::remove_dir_all(dir).unwrap();
    }
}
