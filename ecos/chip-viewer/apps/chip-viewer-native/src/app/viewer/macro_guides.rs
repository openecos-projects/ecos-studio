use super::*;

impl LoadedViewer {
    pub(super) fn update_macro_group_drag(&mut self, dx: i32, dy: i32, alt: bool, tolerance: f64) {
        let snap = if alt { None } else { self.macro_grid_snap() };
        let Some(staging) = &self.macro_staging else {
            return;
        };
        let Some(MacroCanvasInteraction::GroupDrag(drag)) = &mut self.macro_interaction else {
            return;
        };
        let selected: BTreeSet<_> = staging.selection.iter().map(MacroTarget::name).collect();
        let placed = self
            .macro_review
            .placed_shape_ids
            .iter()
            .filter(|(name, _)| !selected.contains(name.as_str()))
            .filter_map(|(name, id)| {
                staging
                    .placed_edits
                    .get(name)
                    .map(|e| e.rect)
                    .or_else(|| self.db.resolve_shape_id(*id).map(|s| s.bbox))
            });
        let staged = staging
            .staged
            .iter()
            .filter(|m| !selected.contains(m.name.as_str()))
            .map(|m| m.rect);
        let targets = staging
            .core_rect
            .into_iter()
            .chain(staging.die_rect)
            .chain(placed)
            .chain(staged);
        drag.update_guided(
            (dx, dy),
            staging.core_rect,
            snap,
            targets,
            (self.macro_toolbox_preferences.smart_guides && !alt).then_some(tolerance),
        );
    }

    pub(super) fn paint_alignment_guides(
        &self,
        drag: &MacroGroupDrag,
        painter: &egui::Painter,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        if let Some(bounds) = drag.bounds() {
            for (axis, guide) in drag.guides.iter().enumerate() {
                let Some((a, b)) = guide.and_then(|g| g.span(axis, bounds)) else {
                    continue;
                };
                let project = |v: [f64; 2]| {
                    let [cx, cy] = world_center_dbu(world);
                    let scale = world_to_screen_scale(world, canvas, self.zoom);
                    canvas.center()
                        + self.pan
                        + egui::vec2((v[0] - cx) as f32 * scale, (cy - v[1]) as f32 * scale)
                };
                let (a, b) = (project(a), project(b));
                let color = egui::Color32::from_rgb(56, 208, 223);
                if !canvas.intersects(egui::Rect::from_two_pos(a, b).expand(1.)) {
                    continue;
                }
                paint_dashed_line(
                    painter,
                    canvas.clamp(a),
                    canvas.clamp(b),
                    egui::Stroke::new(1., color),
                    5.,
                    3.,
                );
                let g = guide.unwrap();
                let text = format!(
                    "{} {} DBU",
                    if axis == 0 { "X" } else { "Y" },
                    g.anchor as f64 / 2.
                );
                let galley = painter.layout_no_wrap(text, egui::FontId::monospace(10.), color);
                let pos = canvas.clamp((a + b.to_vec2()) * 0.5);
                painter.rect_filled(
                    egui::Rect::from_min_size(pos, galley.size()).expand(2.),
                    3.,
                    egui::Color32::from_black_alpha(210),
                );
                painter.galley(pos, galley, color);
            }
        }
    }
}
