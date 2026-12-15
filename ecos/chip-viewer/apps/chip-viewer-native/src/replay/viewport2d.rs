//! The same transform drives painting, culling and picking in the Replay canvas.
use egui::{Pos2, Rect, Vec2};

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Viewport2d {
    screen: Rect,
    center: [f64; 2],
    scale: f64,
}

impl Viewport2d {
    pub(super) fn new(screen: Rect, [lx, ly, hx, hy]: [i64; 4], pan: [f64; 2], scale: f32) -> Self {
        Self {
            screen,
            center: [
                (lx as f64 + hx as f64) / 2.0 + pan[0],
                (ly as f64 + hy as f64) / 2.0 + pan[1],
            ],
            scale: f64::from(scale),
        }
    }

    pub(super) fn pan(pan: &mut [f64; 2], delta: Vec2, scale: f32) {
        pan[0] -= f64::from(delta.x) / f64::from(scale);
        pan[1] += f64::from(delta.y) / f64::from(scale);
    }

    pub(super) fn anchor_zoom(
        pan: &mut [f64; 2],
        offset: Vec2,
        old_zoom: f32,
        zoom: f32,
        scale: f32,
    ) {
        Self::pan(pan, offset * (1.0 - zoom / old_zoom), scale);
    }

    pub(super) fn project(&self, x: i64, y: i64) -> Pos2 {
        let center = self.screen.center();
        Pos2::new(
            center.x + ((x as f64 - self.center[0]) * self.scale) as f32,
            center.y - ((y as f64 - self.center[1]) * self.scale) as f32,
        )
    }

    fn unproject(&self, pos: Pos2) -> [f64; 2] {
        let delta = pos - self.screen.center();
        [
            self.center[0] + f64::from(delta.x) / self.scale,
            self.center[1] - f64::from(delta.y) / self.scale,
        ]
    }

    pub(super) fn pick(&self, pos: Pos2) -> [i64; 2] {
        self.unproject(pos).map(|v| v.round() as i64)
    }

    pub(super) fn bounds(&self) -> [i64; 4] {
        self.padded_bounds(0.0)
    }

    pub(super) fn padded_bounds(&self, padding: f32) -> [i64; 4] {
        let screen = self.screen.expand(padding);
        let [lx, ly] = self.unproject(screen.left_bottom());
        let [hx, hy] = self.unproject(screen.right_top());
        [
            lx.floor() as i64,
            ly.floor() as i64,
            hx.ceil() as i64,
            hy.ceil() as i64,
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drag_moves_screen_geometry_and_picking_by_the_same_delta() {
        let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(400.0, 200.0));
        let bounds = [1000, 2000, 1200, 2100];
        let mut pan = [0.0; 2];
        let scale = 2.0;
        let before = Viewport2d::new(rect, bounds, pan, scale);
        let delta = egui::vec2(30.0, -12.0);
        Viewport2d::pan(&mut pan, delta, scale);
        assert_eq!(pan, [-15.0, -6.0]);
        let after = Viewport2d::new(rect, bounds, pan, scale);
        let p = after.project(1110, 2040);
        assert_eq!(p, before.project(1110, 2040) + delta);
        assert_eq!(after.pick(p), [1110, 2040]);
        assert_eq!(after.bounds(), [985, 1994, 1185, 2094]);
    }
}

#[test]
fn zoom_anchor_keeps_cursor_on_the_same_world_point() {
    let rect = Rect::from_min_size(Pos2::ZERO, egui::vec2(800., 500.));
    let cursor = egui::pos2(170., 410.);
    let bounds = [-100, 20, 100, 220];
    let mut pan = [20., 5.];
    let point = Viewport2d::new(rect, bounds, pan, 2.).pick(cursor);
    Viewport2d::anchor_zoom(&mut pan, cursor - rect.center(), 1., 256., 512.);
    assert_eq!(Viewport2d::new(rect, bounds, pan, 512.).pick(cursor), point);
}
