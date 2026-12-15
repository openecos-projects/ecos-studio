//! A cached die overview with independent, captured pointer gestures.
use super::*;
use egui::{pos2, vec2, Color32, Pos2, Rect, Vec2};

mod raster;

const HEADER: f32 = 20.0;
const DRAG: f32 = 5.0;
const MIN_MARKER: f32 = 8.0;

#[derive(Default)]
pub(in crate::app) struct Minimap {
    collapsed: bool,
    captured: bool,
    drag: Option<Pos2>,
    cache: raster::Cache,
    macro_edit_rev: u64,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Layout {
    bounds: Rect32,
    outer: Rect,
    body: Rect,
}

impl Layout {
    fn new(canvas: Rect, popup: Option<Rect>, bounds: Rect32, collapsed: bool) -> Option<Self> {
        let bottom = popup.map_or(canvas.bottom(), |p| p.top().min(canvas.bottom())) - 10.0;
        let corner = pos2(canvas.right() - 10.0, bottom);
        let available = corner - canvas.min - vec2(10.0, HEADER + 10.0);
        if available.x < 44.0 || available.y < 0.0 {
            return None;
        }
        let size = if collapsed || available.y < 24.0 || available.x < 100.0 {
            Vec2::ZERO
        } else {
            let limit = available.min(vec2(208.0, 168.0));
            let scale = world_to_screen_scale(bounds, Rect::from_min_size(Pos2::ZERO, limit), 1.0);
            vec2(
                (i64::from(bounds.hx) - i64::from(bounds.lx)).max(1) as f32,
                (i64::from(bounds.hy) - i64::from(bounds.ly)).max(1) as f32,
            ) * scale
        };
        let width = if size == Vec2::ZERO {
            44.0
        } else {
            size.x.max(100.0)
        };
        let outer = Rect::from_min_max(corner - vec2(width, size.y + HEADER), corner);
        let body = Rect::from_center_size(outer.center_bottom() - vec2(0.0, size.y * 0.5), size);
        Some(Self {
            outer,
            body,
            bounds,
        })
    }

    fn camera(self, selection: Rect, world: Rect32, canvas: Rect, zoom: f32) -> (f32, Vec2) {
        let point =
            screen_to_world_point(selection.center(), self.bounds, self.body, 1.0, Vec2::ZERO);
        let zoom = if selection.size().length() < DRAG {
            zoom
        } else {
            let map_scale = world_to_screen_scale(self.bounds, self.body, 1.0);
            let fit =
                (canvas.width() / selection.width()).min(canvas.height() / selection.height());
            (fit * 0.96 * map_scale / world_to_screen_scale(world, canvas, 1.0))
                .clamp(0.001, 50_000.0)
        };
        let pan = canvas.center() - world_to_screen_point(point, world, canvas, zoom, Vec2::ZERO);
        (zoom, pan)
    }

    fn marker(self, viewport: Rect32) -> (Rect, bool) {
        let projected = world_to_screen_rect(viewport, self.bounds, self.body, 1.0, Vec2::ZERO);
        let clipped = projected.intersect(self.body);
        let size = clipped
            .size()
            .max(Vec2::splat(MIN_MARKER))
            .min(self.body.size());
        let half = size * 0.5;
        let center = clipped.center().clamp(
            self.body.min + half,
            (self.body.max - half).max(self.body.min + half),
        );
        (
            Rect::from_center_size(center, size),
            projected.size().min_elem() < MIN_MARKER,
        )
    }
}

impl Minimap {
    pub(super) fn macros_changed(&mut self) {
        self.macro_edit_rev = self.macro_edit_rev.wrapping_add(1);
    }

    pub(super) fn toggle(&mut self) {
        self.collapsed = !self.collapsed;
        self.drag = None;
    }

    // egui clears press_origin on release. Retain ownership through the release
    // frame, including Escape and gestures which finish outside the overlay.
    pub(super) fn capture(&mut self, ui: &egui::Ui, map: Option<Layout>) -> bool {
        let Some(map) = map else {
            self.drag = None;
            self.captured = false;
            return false;
        };
        let (over, started, down) = ui.input(|i| {
            let pointer = &i.pointer;
            (
                pointer.hover_pos().is_some_and(|p| map.outer.contains(p)),
                pointer
                    .press_origin()
                    .is_some_and(|p| map.outer.contains(p))
                    || pointer.button_pressed(egui::PointerButton::Primary)
                        && pointer
                            .interact_pos()
                            .is_some_and(|p| map.outer.contains(p)),
                pointer.any_down(),
            )
        });
        let blocked = over || started || self.captured;
        self.captured = (self.captured || started) && down;
        if self.drag.is_some()
            && ui.input_mut(|i| i.consume_key(egui::Modifiers::NONE, egui::Key::Escape))
        {
            self.drag = None;
        }
        blocked
    }
}

impl LoadedViewer {
    pub(super) fn minimap_rect(
        &self,
        canvas: Rect,
        popup: Option<Rect>,
        world: Rect32,
    ) -> Option<Layout> {
        if self.view_mode != ViewMode::TwoD {
            return None;
        }
        Layout::new(
            canvas,
            popup,
            self.stats.die_bbox.unwrap_or(world),
            self.minimap.collapsed,
        )
    }

    pub(super) fn minimap_shortcut(&mut self, ui: &egui::Ui) {
        if self.view_mode == ViewMode::TwoD && navigation::plain_shortcut(ui, egui::Key::M) {
            self.minimap.toggle();
            ui.ctx().request_repaint();
        }
    }

    pub(super) fn minimap_button(&mut self, ui: &mut egui::Ui) {
        if self.view_mode == ViewMode::TwoD
            && ui
                .add(
                    egui::Button::new("Map")
                        .small()
                        .selected(!self.minimap.collapsed),
                )
                .on_hover_text(if self.wire_can_mutate() {
                    "Toggle layout navigator (Shift+M)"
                } else {
                    "Toggle layout navigator (M)"
                })
                .clicked()
        {
            self.minimap.toggle();
            ui.ctx().request_repaint();
        }
    }

    pub(super) fn paint_minimap(
        &mut self,
        ui: &mut egui::Ui,
        map: Layout,
        world: Rect32,
        canvas: Rect,
        viewport: Rect32,
        layers_hash: u64,
    ) {
        let painter = ui.painter_at(canvas);
        let outer = map.outer;
        let header = outer.with_max_y(outer.top() + HEADER);
        painter.rect_filled(outer, 5.0, ecos_panel());
        let id = ui.make_persistent_id("layout_minimap");
        let expanded = map.body.is_positive();
        let toggle = if expanded {
            header.with_min_x(header.right() - 22.0)
        } else {
            header
        };
        let button = |rect: Rect, label: &str, tip: &str| {
            let response = ui
                .interact(rect, id.with(label), egui::Sense::click())
                .on_hover_cursor(egui::CursorIcon::PointingHand)
                .on_hover_text(tip);
            painter.text(
                rect.center(),
                egui::Align2::CENTER_CENTER,
                label,
                egui::FontId::proportional(12.0),
                if response.hovered() {
                    ecos_accent()
                } else {
                    ecos_text_primary()
                },
            );
            response.clicked()
        };
        if button(
            toggle,
            if expanded { "−" } else { "Map" },
            "Toggle navigator",
        ) {
            self.minimap.toggle();
            ui.ctx().request_repaint();
        }
        if expanded {
            painter.text(
                header.left_center() + vec2(7.0, 0.0),
                egui::Align2::LEFT_CENTER,
                "Map",
                egui::FontId::proportional(12.0),
                ecos_text_secondary(),
            );
            let fit = button(
                header
                    .with_max_x(toggle.left())
                    .with_min_x(toggle.left() - 30.0),
                "Fit",
                "Fit die",
            );
            if let Some(texture) = self.minimap_texture(ui.ctx(), map, layers_hash) {
                painter.image(
                    texture,
                    map.body,
                    Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
                    Color32::WHITE,
                );
            }
            let (marker, deep) = map.marker(viewport);
            let ink = if ui.visuals().dark_mode {
                Color32::from_rgb(109, 224, 255)
            } else {
                Color32::from_rgb(0, 82, 169)
            };
            let pen = painter.with_clip_rect(map.body);
            pen.rect_filled(marker, 0.0, ink.gamma_multiply(0.13));
            pen.rect_stroke(marker, 0.0, (2.5, ecos_panel()), egui::StrokeKind::Inside);
            pen.rect_stroke(marker, 0.0, (1.4, ink), egui::StrokeKind::Inside);
            if deep {
                for axis in [Vec2::X, -Vec2::X, Vec2::Y, -Vec2::Y] {
                    let start = marker.center() + axis * (marker.size() * 0.5 + Vec2::splat(2.0));
                    pen.line_segment([start, start + axis * 6.0], (1.0, ink));
                }
            }
            let response = ui
                .interact(map.body, id.with("body"), egui::Sense::click_and_drag())
                .on_hover_cursor(egui::CursorIcon::Crosshair);
            let (pressed, released, pos) = ui.input(|i| {
                (
                    i.pointer.primary_pressed(),
                    i.pointer.primary_released(),
                    i.pointer.interact_pos(),
                )
            });
            if pressed && response.contains_pointer() {
                self.minimap.drag = pos.filter(|p| map.body.contains(*p));
            }
            let selection = self.minimap.drag.zip(pos).map(|(a, b)| {
                let end = b.clamp(map.body.min, map.body.max);
                Rect::from_two_pos(if a.distance(end) < DRAG { end } else { a }, end)
            });
            let target = if fit || (response.double_clicked() && self.minimap.drag.is_some()) {
                Some(map.body)
            } else if released {
                selection
            } else {
                if let Some(rect) = selection.filter(|r| r.size().length() >= DRAG) {
                    pen.extend(egui::Shape::dashed_line(
                        &[
                            rect.left_top(),
                            rect.right_top(),
                            rect.right_bottom(),
                            rect.left_bottom(),
                            rect.left_top(),
                        ],
                        (1.5, ink),
                        4.0,
                        3.0,
                    ));
                }
                None
            };
            if released || !ui.input(|i| i.pointer.primary_down()) {
                self.minimap.drag = None;
            }
            if let Some(rect) = target {
                let (zoom, pan) = map.camera(rect, world, canvas, self.zoom);
                self.record_camera(world, canvas);
                self.record_focus_target(world, canvas, zoom, pan);
                self.animate_camera(ui.ctx(), zoom, pan);
                ui.ctx().request_repaint();
            }
        }
        painter.rect_stroke(outer, 5.0, (1.0, ecos_border()), egui::StrokeKind::Inside);
    }
}

#[cfg(test)]
mod tests;
