use super::*;

const HISTORY_LIMIT: usize = 64;
const WHEEL_COMMIT_SECONDS: f64 = 0.18;

#[derive(Clone, Copy, Debug, PartialEq)]
struct CameraView {
    zoom: f32,
    world_offset: egui::Vec2,
}

impl CameraView {
    fn capture(world: Rect32, canvas: egui::Rect, zoom: f32, pan: egui::Vec2) -> Self {
        Self {
            zoom,
            world_offset: pan / world_to_screen_scale(world, canvas, zoom),
        }
    }

    fn pan(self, world: Rect32, canvas: egui::Rect) -> egui::Vec2 {
        self.world_offset * world_to_screen_scale(world, canvas, self.zoom)
    }
}

pub(super) fn text_input_focused(ctx: &egui::Context) -> bool {
    ctx.memory(|memory| memory.focused())
        .is_some_and(|id| egui::TextEdit::load_state(ctx, id).is_some())
}

#[derive(Default)]
pub(in crate::app) struct SidePanels {
    pub(in crate::app) left_collapsed: bool,
    pub(in crate::app) right_collapsed: bool,
}

impl SidePanels {
    pub(in crate::app) fn controls(&mut self, ui: &mut egui::Ui, has_left: bool) {
        let shortcuts = !text_input_focused(ui.ctx());
        for (label, key, collapsed, available) in [
            (
                "Layers & Query",
                egui::Key::CloseBracket,
                &mut self.right_collapsed,
                true,
            ),
            (
                "Analysis & Tools",
                egui::Key::OpenBracket,
                &mut self.left_collapsed,
                has_left,
            ),
        ] {
            let clicked = ui
                .add_enabled(
                    available,
                    egui::Button::new(label).small().selected(!*collapsed),
                )
                .clicked();
            if clicked
                || available
                    && shortcuts
                    && ui.input_mut(|input| {
                        input.modifiers == egui::Modifiers::NONE
                            && input.consume_key(egui::Modifiers::NONE, key)
                    })
            {
                *collapsed = !*collapsed;
            }
        }
    }
}

struct Bookmark {
    name: String,
    camera: CameraView,
}

#[derive(Clone, Copy)]
enum HistoryAction {
    Back,
    Forward,
    Bookmark(usize),
    SaveBookmark,
    Fit,
}

#[derive(Default)]
pub(in crate::app) struct Navigation {
    history: Vec<CameraView>,
    cursor: usize,
    last_wheel_at: Option<f64>,
    pan_origin: Option<CameraView>,
    box_origin: Option<egui::Pos2>,
    box_outline: Option<egui::Rect>,
    bookmarks: Vec<Bookmark>,
    bookmark_name: String,
    bookmark_number: usize,
    action: Option<HistoryAction>,
}

impl Navigation {
    pub(super) fn cancel_pending_focus(&mut self) {
        self.action = None;
        self.box_origin = None;
        self.box_outline = None;
    }

    fn record(&mut self, view: CameraView) {
        if self.history.get(self.cursor).is_some_and(|previous| {
            (previous.zoom / view.zoom - 1.0).abs() < 1e-5
                && (previous.world_offset - view.world_offset).length() < 0.01
        }) {
            return;
        }
        self.history.truncate(self.cursor + 1);
        if self.history.len() == HISTORY_LIMIT {
            self.history.remove(0);
        }
        self.history.push(view);
        self.cursor = self.history.len() - 1;
    }

    fn save_bookmark(&mut self, camera: CameraView) {
        self.bookmark_number += 1;
        let entered = std::mem::take(&mut self.bookmark_name);
        let name = if entered.trim().is_empty() {
            format!("View {}", self.bookmark_number)
        } else {
            entered.trim().to_owned()
        };
        self.bookmarks.push(Bookmark { name, camera });
    }

    fn recall(&mut self, action: HistoryAction, current: CameraView) -> Option<CameraView> {
        self.last_wheel_at = None;
        match action {
            HistoryAction::Back if self.cursor > 0 => {
                self.cursor -= 1;
                self.history.get(self.cursor).copied()
            }
            HistoryAction::Forward if self.cursor + 1 < self.history.len() => {
                self.cursor += 1;
                self.history.get(self.cursor).copied()
            }
            HistoryAction::Bookmark(index) => {
                let camera = self.bookmarks.get(index)?.camera;
                self.record(camera);
                Some(camera)
            }
            HistoryAction::SaveBookmark => {
                self.save_bookmark(current);
                None
            }
            HistoryAction::Fit => {
                let camera = CameraView {
                    zoom: 1.0,
                    world_offset: egui::Vec2::ZERO,
                };
                self.record(camera);
                Some(camera)
            }
            HistoryAction::Back | HistoryAction::Forward => None,
        }
    }
}

impl LoadedViewer {
    pub(in crate::app) fn navigation_toolbar(&mut self, ui: &mut egui::Ui) {
        ui.add_enabled_ui(self.view_mode == ViewMode::TwoD, |ui| {
            let nav = &mut self.navigation;
            if ui
                .add_enabled(nav.cursor > 0, egui::Button::new("←").small())
                .on_hover_text("View back (Alt+Left)")
                .clicked()
            {
                nav.action = Some(HistoryAction::Back);
            }
            if ui
                .add_enabled(
                    nav.cursor + 1 < nav.history.len(),
                    egui::Button::new("→").small(),
                )
                .on_hover_text("View forward (Alt+Right)")
                .clicked()
            {
                nav.action = Some(HistoryAction::Forward);
            }
            ui.menu_button("Bookmarks", |ui| {
                ui.horizontal(|ui| {
                    ui.add(
                        egui::TextEdit::singleline(&mut nav.bookmark_name)
                            .hint_text(format!("View {}", nav.bookmark_number + 1))
                            .desired_width(105.0),
                    );
                    if ui.small_button("Save").clicked() {
                        nav.action = Some(HistoryAction::SaveBookmark);
                    }
                });
                let mut remove = None;
                egui::ScrollArea::vertical()
                    .max_height(180.0)
                    .show(ui, |ui| {
                        for (index, bookmark) in nav.bookmarks.iter().enumerate() {
                            ui.push_id(index, |ui| {
                                ui.horizontal(|ui| {
                                    if ui
                                        .small_button("×")
                                        .on_hover_text("Delete bookmark")
                                        .clicked()
                                    {
                                        remove = Some(index);
                                    }
                                    if ui.button(&bookmark.name).clicked() {
                                        nav.action = Some(HistoryAction::Bookmark(index));
                                        ui.close_menu();
                                    }
                                });
                            });
                        }
                    });
                if let Some(index) = remove {
                    nav.bookmarks.remove(index);
                }
            });
        });
    }

    fn camera_view(&self, world: Rect32, canvas: egui::Rect) -> CameraView {
        CameraView::capture(world, canvas, self.zoom, self.pan)
    }

    pub(super) fn navigation_frame(&mut self, ui: &egui::Ui, world: Rect32, canvas: egui::Rect) {
        let current = self.camera_view(world, canvas);
        if self.navigation.history.is_empty() {
            self.navigation.record(current);
        }
        let mut action = self.navigation.action.take();
        if !text_input_focused(ui.ctx()) {
            for (key, item) in [
                (egui::Key::ArrowLeft, HistoryAction::Back),
                (egui::Key::ArrowRight, HistoryAction::Forward),
            ] {
                if ui.input_mut(|input| input.consume_key(egui::Modifiers::ALT, key)) {
                    action = Some(item);
                }
            }
        }
        if let Some(target) = action.and_then(|action| self.navigation.recall(action, current)) {
            self.pending_focus = None;
            self.pan_drag.reset();
            self.animate_camera(ui.ctx(), target.zoom, target.pan(world, canvas));
        }
    }

    pub(super) fn queue_fit_view(&mut self) {
        self.navigation.action = Some(HistoryAction::Fit);
    }

    pub(super) fn record_focus_target(
        &mut self,
        world: Rect32,
        canvas: egui::Rect,
        zoom: f32,
        pan: egui::Vec2,
    ) {
        self.navigation.last_wheel_at = None;
        self.navigation
            .record(CameraView::capture(world, canvas, zoom, pan));
    }

    pub(super) fn record_camera(&mut self, world: Rect32, canvas: egui::Rect) {
        self.navigation.last_wheel_at = None;
        self.navigation.record(self.camera_view(world, canvas));
    }

    pub(super) fn record_wheel(&mut self, ui: &egui::Ui, world: Rect32, canvas: egui::Rect) {
        let now = ui.input(|input| input.time);
        let camera = self.camera_view(world, canvas);
        let nav = &mut self.navigation;
        if nav
            .last_wheel_at
            .is_some_and(|last| now - last < WHEEL_COMMIT_SECONDS)
        {
            nav.history[nav.cursor] = camera;
        } else {
            nav.record(camera);
        }
        nav.last_wheel_at = Some(now);
    }

    pub(super) fn begin_pan_history(&mut self, world: Rect32, canvas: egui::Rect) {
        self.navigation.last_wheel_at = None;
        self.navigation.pan_origin = Some(self.camera_view(world, canvas));
    }

    pub(super) fn commit_pan_history(&mut self, world: Rect32, canvas: egui::Rect) {
        if let Some(origin) = self.navigation.pan_origin.take() {
            self.navigation.record(origin);
            self.record_camera(world, canvas);
        }
    }

    pub(super) fn animate_camera(&mut self, ctx: &egui::Context, zoom: f32, pan: egui::Vec2) {
        if focus_animation_enabled(ctx) {
            let now = ctx.input(|input| input.time);
            self.focus_animation = Some(FocusAnimation::new(now, self.zoom, self.pan, zoom, pan));
        } else {
            self.focus_animation = None;
            (self.zoom, self.pan) = (zoom, pan);
        }
    }

    pub(super) fn box_zoom(
        &mut self,
        ui: &egui::Ui,
        response: &egui::Response,
        world: Rect32,
        canvas: egui::Rect,
        pointer_over_popup: bool,
    ) -> bool {
        self.navigation.box_outline = None;
        let (shift, origin, pointer, escape) = ui.input(|input| {
            (
                input.modifiers == egui::Modifiers::SHIFT,
                input.pointer.press_origin(),
                input.pointer.latest_pos(),
                input.key_pressed(egui::Key::Escape),
            )
        });
        if escape {
            self.navigation.box_origin = None;
            return false;
        }
        if response.drag_started_by(egui::PointerButton::Primary)
            && shift
            && !self.ruler_tool.enabled
            && self.macro_interaction.is_none()
            && !pointer_over_popup
        {
            self.navigation.box_origin = origin.filter(|&position| {
                if !canvas.contains(position) {
                    return false;
                }
                if self.macro_staging.is_none() {
                    return true;
                }
                let point = screen_to_world_point(position, world, canvas, self.zoom, self.pan);
                let tolerance = edit_pick_tolerance_dbu(world, canvas, self.zoom);
                self.macro_hit_at(point, tolerance).is_none()
            });
            if self.navigation.box_origin.is_some() {
                self.focus_animation = None;
            }
        }
        let Some(origin) = self.navigation.box_origin else {
            return false;
        };
        let rect =
            pointer.map(|end| egui::Rect::from_two_pos(origin, end.clamp(canvas.min, canvas.max)));
        if response.drag_stopped_by(egui::PointerButton::Primary)
            || !ui.input(|input| input.pointer.primary_down())
        {
            self.navigation.box_origin = None;
            if let Some((zoom, pan)) =
                rect.and_then(|rect| box_zoom_camera(rect, world, canvas, self.zoom, self.pan))
            {
                self.record_camera(world, canvas);
                self.navigation
                    .record(CameraView::capture(world, canvas, zoom, pan));
                self.animate_camera(ui.ctx(), zoom, pan);
            }
            return true;
        }
        self.navigation.box_outline = rect;
        true
    }

    pub(super) fn paint_box_zoom(&self, painter: &egui::Painter) {
        if let Some(rect) = self.navigation.box_outline {
            for [a, b] in [
                [rect.left_top(), rect.right_top()],
                [rect.right_top(), rect.right_bottom()],
                [rect.right_bottom(), rect.left_bottom()],
                [rect.left_bottom(), rect.left_top()],
            ] {
                paint_dashed_line(
                    painter,
                    a,
                    b,
                    egui::Stroke::new(1.0, ecos_accent()),
                    5.0,
                    3.0,
                );
            }
        }
    }
}

fn box_zoom_camera(
    rect: egui::Rect,
    world: Rect32,
    canvas: egui::Rect,
    zoom: f32,
    pan: egui::Vec2,
) -> Option<(f32, egui::Vec2)> {
    if rect.size().min_elem() < 6.0 {
        return None;
    }
    let factor = (canvas.width() / rect.width()).min(canvas.height() / rect.height());
    let next_zoom = (zoom * factor).clamp(0.001, 50_000.0);
    let ratio = world_to_screen_scale(world, canvas, next_zoom)
        / world_to_screen_scale(world, canvas, zoom);
    Some((next_zoom, (pan + (canvas.center() - rect.center())) * ratio))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn box_zoom_centers_and_fits_dragged_area() {
        let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(400.0, 200.0));
        let world = Rect32 {
            lx: 0,
            ly: 0,
            hx: 400,
            hy: 200,
        };
        let rect = egui::Rect::from_min_size(egui::pos2(100.0, 30.0), egui::vec2(100.0, 50.0));
        assert_eq!(
            box_zoom_camera(rect, world, canvas, 2.0, egui::vec2(3.0, 4.0)),
            Some((8.0, egui::vec2(212.0, 196.0)))
        );
        assert_eq!(
            box_zoom_camera(rect.with_max_x(105.0), world, canvas, 1.0, egui::Vec2::ZERO),
            None
        );
    }

    #[test]
    fn sidebar_shortcut_ignores_brackets_typed_into_a_text_edit() {
        let ctx = egui::Context::default();
        let mut panels = SidePanels::default();
        let mut value = String::new();
        let key = egui::Event::Key {
            key: egui::Key::CloseBracket,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: egui::Modifiers::NONE,
        };
        let input = || egui::RawInput {
            events: vec![key.clone()],
            ..Default::default()
        };
        let id = egui::Id::new("test-navigation-input");
        let _ = ctx.run(Default::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                ui.add(egui::TextEdit::singleline(&mut value).id(id))
                    .request_focus();
            });
        });
        let _ = ctx.run(input(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                panels.controls(ui, true);
                ui.add(egui::TextEdit::singleline(&mut value).id(id));
            });
        });
        assert!(!panels.right_collapsed);
        ctx.memory_mut(|memory| memory.surrender_focus(id));
        let _ = ctx.run(input(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| panels.controls(ui, true));
        });
        assert!(panels.right_collapsed);
    }

    #[test]
    fn history_branches_and_bookmarks_recall_within_bounded_history() {
        let mut nav = Navigation::default();
        let view = |x| CameraView {
            zoom: 1.0,
            world_offset: egui::vec2(x, 0.0),
        };
        nav.record(view(0.0));
        nav.recall(HistoryAction::SaveBookmark, view(0.0));
        assert_eq!(nav.bookmarks[0].name, "View 1");
        nav.record(view(1.0));
        assert_eq!(nav.recall(HistoryAction::Back, view(1.0)), Some(view(0.0)));
        assert_eq!(
            nav.recall(HistoryAction::Forward, view(0.0)),
            Some(view(1.0))
        );
        for i in 2..100 {
            nav.record(view(i as f32));
        }
        assert_eq!(nav.history.len(), HISTORY_LIMIT);
        assert_eq!(
            nav.recall(HistoryAction::Bookmark(0), view(99.0)),
            Some(view(0.0))
        );
        nav.recall(HistoryAction::Back, view(0.0));
        nav.record(view(100.0));
        assert_eq!(nav.recall(HistoryAction::Forward, view(100.0)), None);
    }
}
