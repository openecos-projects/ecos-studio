//! Transient Replay accents projected onto the recorded die and IO pins.
use super::ReplayApp;
use egui::{Color32, Mesh, Painter, Pos2, Stroke};

impl ReplayApp {
    pub(super) fn pin_arrivals_active(&self) -> bool {
        self.reveal.active()
            && matches!(
                super::step_kind(&self.catalog.steps[self.displayed_step()].name).as_str(),
                "prefloorplan" | "postfloorplan"
            )
    }

    pub(super) fn paint_verification_sweep(
        &self,
        painter: &Painter,
        [lx, ly, hx, hy]: [i64; 4],
        project: impl Fn(i64, i64) -> Option<Pos2>,
    ) {
        if !matches!(
            super::step_kind(&self.catalog.steps[self.step].name).as_str(),
            "lvs" | "antennacheck"
        ) || self.signoff_gate().is_none()
            || self.completion_node_selected
        {
            return;
        }
        let plan = &self.plans[self.step];
        let local = self.position - self.starts[self.step];
        let p =
            ((local - plan.process_seconds) / plan.result_hold().max(0.001)).clamp(0.0, 1.0) as f32;
        if !(0.0..0.78).contains(&p) {
            return;
        }
        if self.playing {
            painter.ctx().request_repaint();
        }
        if p <= 0.0 {
            return;
        }
        let t = p / 0.78;
        let fraction = t * t * (3.0 - 2.0 * t);
        let width = hx.saturating_sub(lx);
        let x = lx.saturating_add((width as f64 * f64::from(fraction)).round() as i64);
        let tail = x.saturating_sub(width / 9).max(lx);
        let [Some(a), Some(b), Some(c), Some(d)] =
            [(tail, ly), (tail, hy), (x, hy), (x, ly)].map(|(x, y)| project(x, y))
        else {
            return;
        };
        let intensity = ((1.0 - t).min(t) * 8.0).min(1.0);
        let glow = Color32::from_rgba_unmultiplied(62, 243, 178, 48).gamma_multiply(intensity);
        let mut mesh = Mesh::default();
        mesh.colored_vertex(a, Color32::TRANSPARENT);
        mesh.colored_vertex(b, Color32::TRANSPARENT);
        mesh.colored_vertex(c, glow);
        mesh.colored_vertex(d, glow);
        mesh.add_triangle(0, 1, 2);
        mesh.add_triangle(0, 2, 3);
        painter.add(mesh);
        painter.line_segment([c, d], Stroke::new(5.0, glow));
        painter.line_segment(
            [c, d],
            Stroke::new(
                1.6,
                Color32::from_rgb(114, 255, 209).gamma_multiply(intensity),
            ),
        );
    }
}

pub(super) fn paint_pin_arrival(
    painter: &Painter,
    [lx, ly, hx, hy]: [i64; 4],
    fraction: f32,
    project: impl Fn(i64, i64) -> Option<Pos2>,
) {
    if fraction <= 0.05 || fraction >= 0.98 {
        return;
    }
    if let Some(center) = project(lx.midpoint(hx), ly.midpoint(hy))
        .filter(|point| painter.clip_rect().expand(8.0).contains(*point))
    {
        let alpha = (std::f32::consts::PI * fraction).sin();
        let cyan = Color32::from_rgb(105, 238, 255);
        painter.circle_filled(center, 2.5, cyan.gamma_multiply(alpha * 0.82));
        painter.circle_stroke(
            center,
            3.0 + 4.0 * fraction,
            Stroke::new(1.1, cyan.gamma_multiply(alpha * 0.50)),
        );
    }
}
