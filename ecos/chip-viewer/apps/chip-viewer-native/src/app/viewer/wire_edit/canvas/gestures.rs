use super::geometry::{orthogonal_push, shifted};
use super::*;

impl Drag {
    pub(super) fn updated(&self, at: [i32; 2]) -> WireObject {
        let mut object = self.object.clone();
        let delta = [
            i64::from(at[0]) - i64::from(self.origin[0]),
            i64::from(at[1]) - i64::from(self.origin[1]),
        ];
        match &mut object {
            WireObject::Via(v) => {
                for (axis, d) in delta.into_iter().enumerate() {
                    v.at[axis] = shifted(v.at[axis], d);
                }
            }
            WireObject::Wire(w) if w.points.len() >= 2 => {
                if let Some(index) = self.handle {
                    let adjacent = if index == 0 { 1 } else { index - 1 };
                    let axis = usize::from(w.points[index][0] == w.points[adjacent][0]);
                    w.points[index][axis] = shifted(w.points[index][axis], delta[axis]);
                } else {
                    let segment = w
                        .points
                        .windows(2)
                        .min_by_key(|s| {
                            (0..2)
                                .map(|i| {
                                    let v = self.origin[i]
                                        .clamp(s[0][i].min(s[1][i]), s[0][i].max(s[1][i]));
                                    u64::from(self.origin[i].abs_diff(v))
                                })
                                .sum::<u64>()
                        })
                        .unwrap();
                    let axis = usize::from(segment[0][1] == segment[1][1]);
                    for p in &mut w.points {
                        p[axis] = shifted(p[axis], delta[axis]);
                    }
                }
            }
            _ => {}
        }
        object
    }
}

impl LoadedViewer {
    fn add_domain(&self) -> Option<&'static str> {
        let kind = self.db.editable_net_kind_for_name(&self.wire_tools.net)?;
        if matches!(kind, "power" | "ground") {
            Some("pdn")
        } else if self.edit_domain != crate::EditDomain::Pdn {
            Some("net")
        } else {
            None
        }
    }
    pub(super) fn wire_at(&self, points: Vec<[i32; 2]>) -> Option<OverlayWire> {
        let t = &self.wire_tools;
        let domain = self.add_domain()?;
        let layer = self
            .db
            .snapshot()
            .layer_metadata()
            .iter()
            .find(|l| l.name == t.layer)?;
        Some(OverlayWire {
            net: t.net.clone(),
            domain: domain.into(),
            layer: t.layer.clone(),
            points,
            status: t.status.to_lowercase(),
            width: if domain == "pdn" {
                t.width.max(1)
            } else {
                layer.width.max(1)
            },
        })
    }
    pub(super) fn via_at(&self, at: [i32; 2]) -> Option<OverlayVia> {
        let t = &self.wire_tools;
        let domain = self.add_domain()?;
        if t.via_master.is_empty()
            && (t.layer.is_empty() || t.to_layer.is_empty() || t.layer == t.to_layer)
        {
            return None;
        }
        let mut via = OverlayVia {
            domain: domain.into(),
            net: t.net.clone(),
            at,
            from_layer: t.layer.clone(),
            to_layer: t.to_layer.clone(),
            via_master: t.via_master.clone(),
            rows: t.rows.max(1),
            cols: t.cols.max(1),
            size: [t.width.max(1); 2],
            status: t.status.to_lowercase(),
        };
        self.normalize_via(&mut via);
        Some(via)
    }
    pub(super) fn normalize_via(&self, via: &mut OverlayVia) {
        let rule = self
            .db
            .via_metadata()
            .iter()
            .filter(|r| {
                if via.via_master.is_empty() {
                    r.bottom_layer == via.from_layer && r.top_layer == via.to_layer
                } else {
                    r.name == via.via_master || r.master_name == via.via_master
                }
            })
            .max_by_key(|r| r.is_default);
        if let Some(r) = rule {
            via.from_layer.clone_from(&r.bottom_layer);
            via.to_layer.clone_from(&r.top_layer);
            let dim = |n: u32, cut: i32, spacing: i32, e: i32| {
                (i128::from(n) * i128::from(cut.max(1))
                    + i128::from(n.saturating_sub(1)) * i128::from(spacing.max(0))
                    + 2 * i128::from(e.max(0)))
                .clamp(1, i128::from(i32::MAX)) as i32
            };
            via.size = [
                dim(
                    via.cols,
                    r.cut_width,
                    r.cut_spacing_x,
                    r.enclosure_bottom_x.max(r.enclosure_top_x),
                ),
                dim(
                    via.rows,
                    r.cut_height,
                    r.cut_spacing_y,
                    r.enclosure_bottom_y.max(r.enclosure_top_y),
                ),
            ];
        }
    }
    fn finish_wire(&mut self) {
        if self.wire_tools.points.len() < 2 {
            self.last_edit_result =
                Some("Click at least two wire vertices, or press Esc to cancel".into());
        } else if let Some(w) = self.wire_at(self.wire_tools.points.clone()) {
            self.wire_tools.secondary_selection.clear();
            let id = self.wires.add_wire(w);
            self.wire_tools.selected = Some(WirePick::Wire(id));
            self.select_shape(None);
            self.wire_tools.points.clear();
        } else {
            self.last_edit_result = Some("Choose a target net and routing layer".into());
        }
        self.wire_changed();
    }

    pub(in crate::app) fn wire_shortcuts(&mut self, ui: &egui::Ui) {
        if !self.edit_domain.is_wire() {
            return;
        }
        self.ensure_wire_tool_defaults();
        if self.view_mode != ViewMode::TwoD
            || navigation::text_input_focused(ui.ctx())
            || self.close_confirmation_visible
            || self.go_to_is_open()
        {
            return;
        }
        let hit = |m, k| ui.input_mut(|i| i.consume_key(m, k));
        let plain = egui::Modifiers::NONE;
        if !self.wire_can_mutate() {
            return;
        }
        // Plain M is the existing Move tool in a writable wire session.
        if ui.input(|i| i.modifiers == egui::Modifiers::SHIFT)
            && hit(egui::Modifiers::SHIFT, egui::Key::M)
        {
            self.minimap.toggle();
            ui.ctx().request_repaint();
            return;
        }
        if hit(
            egui::Modifiers::COMMAND | egui::Modifiers::SHIFT,
            egui::Key::Z,
        ) || hit(egui::Modifiers::COMMAND, egui::Key::Y)
        {
            self.wires.redo();
        } else if hit(egui::Modifiers::COMMAND, egui::Key::Z) {
            if self.wire_tools.points.is_empty() {
                self.wires.undo();
            } else {
                self.wire_tools.points.pop();
            }
        } else if hit(plain, egui::Key::Escape) {
            self.wire_tools.points.clear();
            self.wire_tools.drag = None;
            self.wire_tools.tool = WireTool::Select;
        } else if self.wire_tools.tool == WireTool::Draw && hit(plain, egui::Key::Enter) {
            self.finish_wire();
        } else if hit(plain, egui::Key::Delete) || hit(plain, egui::Key::Backspace) {
            self.wire_delete();
        } else if hit(plain, egui::Key::F) {
            self.wire_toggle_fixed();
        } else {
            for (k, t) in [
                (egui::Key::S, WireTool::Select),
                (egui::Key::W, WireTool::Draw),
                (egui::Key::V, WireTool::Via),
                (egui::Key::M, WireTool::Move),
            ] {
                if hit(plain, k) {
                    if self.wire_tools.tool != t {
                        self.wire_tools.points.clear();
                    }
                    self.wire_tools.tool = t;
                    self.ruler_tool.enabled = false;
                }
            }
            if self.wire_tools.selected.is_some() && self.wire_tools.tool == WireTool::Move {
                let pitch = self.wire_pitch();
                for (k, dx, dy) in [
                    (egui::Key::ArrowLeft, -pitch[0], 0),
                    (egui::Key::ArrowRight, pitch[0], 0),
                    (egui::Key::ArrowUp, 0, pitch[1]),
                    (egui::Key::ArrowDown, 0, -pitch[1]),
                ] {
                    if hit(plain, k) {
                        if let Some(mut object) = self.wire_selected_object() {
                            let translate = |p: &mut [i32; 2]| {
                                p[0] = p[0].saturating_add(dx);
                                p[1] = p[1].saturating_add(dy);
                            };
                            match &mut object {
                                WireObject::Via(v) => translate(&mut v.at),
                                WireObject::Wire(w) => w.points.iter_mut().for_each(translate),
                            }
                            self.wire_apply_object(object);
                        }
                    }
                }
            }
        }
        self.wire_changed();
    }
    pub(in crate::app) fn wire_pointer(
        &mut self,
        ui: &egui::Ui,
        r: &egui::Response,
        world: Rect32,
        canvas: egui::Rect,
        layers: &[LayerId],
        over: bool,
    ) {
        if !self.edit_domain.is_wire() || self.ruler_tool.enabled {
            self.wire_tools.placement_drag = None;
            self.wire_tools.hover = None;
            return;
        }
        let pos = ui.input(|i| i.pointer.interact_pos().or(i.pointer.hover_pos()));
        let slop = (6.0
            / (world_to_screen_scale(world, canvas, self.zoom) * ui.ctx().pixels_per_point()))
        .ceil()
        .max(1.0) as i32;
        let snap = |s: &Self, pos| {
            let p = screen_to_world_point(pos, world, canvas, s.zoom, s.pan);
            s.wire_snap([p.x, p.y], slop, ui.input(|i| i.modifiers.alt))
        };
        self.wire_tools.hover = pos
            .filter(|_| over && self.wire_tools.tool != WireTool::Select && self.wire_can_mutate())
            .map(|p| snap(self, p));
        if !self.wire_can_mutate() {
            self.wire_tools.drag = None;
        }
        let tool = if self.wire_can_mutate() {
            self.wire_tools.tool
        } else {
            WireTool::Select
        };
        if over
            && matches!(tool, WireTool::Select | WireTool::Move)
            && !navigation::text_input_focused(ui.ctx())
            && ui.input_mut(|i| i.consume_key(egui::Modifiers::NONE, egui::Key::Tab))
        {
            if let Some(pos) = pos {
                self.wire_pick(pos, world, canvas, layers, slop, true);
            }
        }
        let primary = egui::PointerButton::Primary;
        if tool != WireTool::Select
            && over
            && ui.input(|i| i.pointer.delta() != egui::Vec2::ZERO || i.pointer.any_click())
        {
            ui.ctx().request_repaint();
        }

        // egui clears press_origin on release. Keep both coordinate systems for
        // the rubber band, screen-space click tolerance, and snapped first vertex.
        let mut drag_start = None;
        let mut place_on_release = false;
        if matches!(tool, WireTool::Draw | WireTool::Via) && r.dragged_by(primary) {
            if self.wire_tools.placement_drag.is_none() {
                self.wire_tools.placement_drag = ui
                    .input(|i| i.pointer.press_origin())
                    .filter(|p| canvas.contains(*p))
                    .map(|p| (p, snap(self, p)));
            }
        } else if let Some(((origin, start), end)) = self
            .wire_tools
            .placement_drag
            .take()
            .zip(pos)
            .filter(|_| r.drag_stopped_by(primary))
        {
            let twitch = origin.distance(end) < 6.0;
            place_on_release = tool == WireTool::Draw || (tool == WireTool::Via && twitch);
            if !twitch && self.wire_tools.points.is_empty() {
                drag_start = Some(start);
            }
        }
        if tool == WireTool::Draw
            && over
            && (r.double_clicked_by(primary) || r.triple_clicked_by(primary))
            && self
                .wire_tools
                .last_vertex_click
                .zip(pos)
                .is_some_and(|(a, b)| a.distance(b) < 6.0)
            && self.wire_tools.points.len() >= 2
        {
            self.finish_wire();
        } else if (over && r.clicked_by(primary)) || place_on_release {
            if let Some(pos) = pos {
                match tool {
                    WireTool::Select | WireTool::Move => {
                        let previous = self.wire_tools.selected;
                        self.wire_pick(pos, world, canvas, layers, slop, false);
                        if ui.input(|i| i.modifiers.shift) {
                            if let Some(p) = previous.filter(|p| {
                                Some(*p) != self.wire_tools.selected
                                    && !self.wire_tools.secondary_selection.contains(p)
                            }) {
                                self.wire_tools.secondary_selection.push(p);
                            }
                            self.wire_tools
                                .secondary_selection
                                .retain(|p| Some(*p) != self.wire_tools.selected);
                        } else {
                            self.wire_tools.secondary_selection.clear();
                        }
                    }
                    WireTool::Draw => {
                        if self.add_domain().is_some() && !self.wire_tools.layer.is_empty() {
                            let at = self.wire_tools.hover.unwrap_or_else(|| snap(self, pos));
                            let vertical = self.active_vertical();
                            if let Some(start) = drag_start {
                                self.wire_tools.points.push(start);
                            }
                            orthogonal_push(&mut self.wire_tools.points, at, vertical);
                            self.wire_tools.last_vertex_click = (!place_on_release).then_some(pos);
                        } else {
                            self.last_edit_result =
                                Some("Choose a target net and routing layer".into());
                        }
                    }
                    WireTool::Via => {
                        let at = self.wire_tools.hover.unwrap_or_else(|| snap(self, pos));
                        if let Some(v) = self.via_at(at) {
                            self.wire_tools.secondary_selection.clear();
                            let id = self.wires.add_via(v);
                            self.wire_tools.selected = Some(WirePick::Via(id));
                            self.select_shape(None);
                        } else {
                            self.last_edit_result =
                                Some("Choose a target net and via master or layer pair".into());
                        }
                    }
                }
            }
        }
        if tool == WireTool::Draw && over && r.secondary_clicked() {
            self.finish_wire();
        }
        if tool == WireTool::Move && r.drag_started_by(egui::PointerButton::Primary) {
            if let Some(start) = ui
                .input(|i| i.pointer.press_origin())
                .filter(|p| canvas.contains(*p))
            {
                self.wire_tools.last_pick = None;
                self.wire_tools.secondary_selection.clear();
                self.wire_pick(start, world, canvas, layers, slop, false);
                if let Some(object) = self.wire_selected_object() {
                    let origin = snap(self, start);
                    let raw = screen_to_world_point(start, world, canvas, self.zoom, self.pan);
                    let handle = match &object {
                        WireObject::Wire(w) => [0, w.points.len().saturating_sub(1)]
                            .into_iter()
                            .find(|&i| {
                                w.points.get(i).is_some_and(|p| {
                                    p[0].abs_diff(raw.x) <= slop as u32
                                        && p[1].abs_diff(raw.y) <= slop as u32
                                })
                            }),
                        _ => None,
                    };
                    self.wire_tools.drag = Some(Drag {
                        origin,
                        object,
                        handle,
                    });
                }
            }
        }
        if r.drag_stopped_by(egui::PointerButton::Primary) {
            if let Some(drag) = self.wire_tools.drag.take() {
                if let Some(at) = self.wire_tools.hover {
                    self.wire_apply_object(drag.updated(at));
                }
            }
        }
        self.wire_changed();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn horizontal_wire() -> OverlayWire {
        OverlayWire {
            points: vec![[5, 40], [75, 40]],
            width: 8,
            status: "routed".into(),
            ..Default::default()
        }
    }

    #[test]
    fn body_drags_translate_across_axis_and_endcap_drags_stretch_along_axis() {
        let drag = Drag {
            origin: [33, 40],
            handle: None,
            object: WireObject::Wire(horizontal_wire()),
        };
        let WireObject::Wire(moved) = drag.updated([56, 55]) else {
            panic!()
        };
        assert_eq!(moved.points, [[5, 55], [75, 55]]);
        let endcap = Drag {
            origin: [75, 40],
            handle: Some(1),
            ..drag
        };
        let WireObject::Wire(stretched) = endcap.updated([56, 55]) else {
            panic!()
        };
        assert_eq!(stretched.points, [[5, 40], [56, 40]]);
    }

    #[test]
    fn flow_running_blocks_keyboard_and_property_mutations() {
        let (dir, mut viewer) = crate::app::tests::close_test_loaded_viewer("wire-tool-lock");
        viewer.configure_domain(crate::EditDomain::Routing);
        let id = viewer.wires.add_wire(horizontal_wire());
        viewer.wire_tools.selected = Some(WirePick::Wire(id));
        viewer.readonly_while_running = true;
        viewer.wire_delete();
        viewer.wire_toggle_fixed();
        assert_eq!(viewer.wires.wire(id), Some(&horizontal_wire()));
        viewer.readonly_while_running = false;
        viewer.wire_toggle_fixed();
        assert_eq!(viewer.wires.wire(id).unwrap().status, "fixed");
        viewer.wire_delete();
        assert_eq!(viewer.wires.wire(id), None);
        assert!(!viewer.session_dirty);
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }
}
