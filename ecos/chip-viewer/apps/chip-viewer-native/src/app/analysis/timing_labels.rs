//! Delay callouts and canvas labels share measured, high-contrast text pills.
use eframe::egui::{self, Color32, FontId, Painter, Pos2, Rect, Vec2};

pub(super) const PLOT_TOP: f32 = 30.0;
const PADDING: Vec2 = egui::vec2(5.0, 2.0);

fn paint(painter: &Painter, rect: Rect, galley: std::sync::Arc<egui::Galley>, color: Color32) {
    painter.rect_filled(rect, 6.0, Color32::from_rgba_unmultiplied(6, 10, 18, 235));
    painter.galley(rect.center() - galley.size() * 0.5, galley, color);
}

fn delay_rect(graph: Rect, x: f32, size: Vec2) -> Rect {
    let half = (size.x * 0.5 + 2.0).min(graph.width() * 0.5);
    let x = x.clamp(graph.left() + half, graph.right() - half);
    Rect::from_center_size(egui::pos2(x, graph.top() + (PLOT_TOP - 10.0) * 0.5), size)
}

pub(super) fn delay(painter: &Painter, graph: Rect, x: f32, text: String, color: Color32) {
    let galley = painter.layout_no_wrap(text, FontId::monospace(10.0), color);
    let rect = delay_rect(graph, x, galley.size() + PADDING * 2.0);
    paint(painter, rect, galley, color);
}

pub(super) fn endpoints(painter: &Painter, canvas: Rect, labels: &[(Pos2, String, Color32)]) {
    let mut occupied: Vec<_> = labels
        .iter()
        .map(|(anchor, _, _)| Rect::from_center_size(*anchor, Vec2::splat(32.0)))
        .collect();
    for (anchor, label, color) in labels {
        let galley = painter.layout_no_wrap(label.clone(), FontId::monospace(10.0), *color);
        let size = galley.size() + PADDING * 2.0;
        let rect = endpoint_rect(*anchor, size, canvas, &occupied);
        occupied.push(rect.expand(2.0));
        paint(painter, rect, galley, *color);
    }
}

fn endpoint_rect(anchor: Pos2, size: Vec2, canvas: Rect, occupied: &[Rect]) -> Rect {
    // Launch and capture often share a source or coincide with data pins.
    // Try both sides and a few rows before clamping at a viewport edge.
    let dx = 19.0 + size.x * 0.5;
    for row in [-0.5, 0.5, -1.5, 1.5, -2.5, 2.5] {
        for x in [dx, -dx] {
            let center = anchor + egui::vec2(x, row * (size.y + 4.0));
            let rect = Rect::from_center_size(center, size);
            if canvas.contains_rect(rect) && !occupied.iter().any(|other| other.intersects(rect)) {
                return rect;
            }
        }
    }
    let center = canvas
        .shrink2((size * 0.5).min(canvas.size() * 0.5))
        .clamp(anchor);
    Rect::from_center_size(center, size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delay_pill_clears_selected_marker_even_at_graph_edges() {
        let graph = Rect::from_min_size(egui::pos2(55., 70.), egui::vec2(640., 96.));
        for x in [graph.left(), graph.center().x, graph.right()] {
            let rect = delay_rect(graph, x, egui::vec2(72., 18.));
            assert!(graph.contains_rect(rect));
            assert!(rect.bottom() < graph.top() + PLOT_TOP - 8.5);
        }
    }

    #[test]
    fn shared_clock_sources_have_separate_labels() {
        let canvas = Rect::from_min_size(Pos2::ZERO, egui::vec2(320., 200.));
        let size = egui::vec2(60., 16.);
        let first = endpoint_rect(canvas.center(), size, canvas, &[]);
        let second = endpoint_rect(canvas.center(), size, canvas, &[first]);
        assert!(!first.intersects(second));
        assert!(canvas.contains_rect(first) && canvas.contains_rect(second));
    }
}
