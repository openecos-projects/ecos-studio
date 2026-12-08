use super::*;

const BOOKMARK_LIMIT: usize = 64;
const BOOKMARK_NAME_LIMIT: usize = 80;
const BOOKMARK_NOTE_LIMIT: usize = 256;
const BOOKMARK_JSON_LIMIT: usize = 256 * 1024;
const HISTORY_LIMIT: usize = 64;
const WHEEL_COMMIT_SECONDS: f64 = 0.18;

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
struct BookmarkCamera3d {
    yaw: f32,
    pitch: f32,
    distance: f32,
    target: [f32; 3],
    z_scale: f32,
    fov_y: f32,
}

impl BookmarkCamera3d {
    fn valid(self) -> bool {
        self.yaw.is_finite()
            && self.pitch.abs() <= crate::camera3d::OrbitCamera::MAX_PITCH
            && self.distance.is_finite()
            && self.distance > 0.0
            && self.z_scale.is_finite()
            && self.z_scale > 0.0
            && self.fov_y > 0.0
            && self.fov_y < std::f32::consts::PI
            && self.target.iter().all(|x| x.is_finite())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
struct PlanCamera {
    zoom: f32,
    world_offset: [f32; 2],
}

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
struct CameraView {
    camera: PlanCamera,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    camera_3d: Option<BookmarkCamera3d>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    view_mode: Option<ViewMode>,
}

impl CameraView {
    fn plan(zoom: f32, world_offset: [f32; 2]) -> Self {
        Self {
            camera: PlanCamera { zoom, world_offset },
            camera_3d: None,
            view_mode: Some(ViewMode::TwoD),
        }
    }
    fn capture(world: Rect32, canvas: egui::Rect, zoom: f32, pan: egui::Vec2) -> Self {
        Self::plan(
            zoom,
            (pan / world_to_screen_scale(world, canvas, zoom)).into(),
        )
    }

    fn pan(self, world: Rect32, canvas: egui::Rect) -> egui::Vec2 {
        egui::Vec2::from(self.camera.world_offset)
            * world_to_screen_scale(world, canvas, self.camera.zoom)
    }
}

pub(super) fn text_input_focused(ctx: &egui::Context) -> bool {
    ctx.memory(|memory| memory.focused())
        .is_some_and(|id| egui::TextEdit::load_state(ctx, id).is_some())
}

pub(super) fn plain_shortcut(ui: &egui::Ui, key: egui::Key) -> bool {
    !text_input_focused(ui.ctx())
        && ui.input_mut(|input| {
            input.modifiers == egui::Modifiers::NONE
                && input.consume_key(egui::Modifiers::NONE, key)
        })
}

struct GoToDialog {
    unit: CoordinateUnit,
    x: String,
    y: String,
    error: Option<&'static str>,
    focus_x: bool,
}

fn parse_coordinate_input(
    x: &str,
    y: &str,
    unit: CoordinateUnit,
    dbu_per_micron: Option<u32>,
) -> Result<Point32, &'static str> {
    let (x, y) = if y.trim().is_empty() {
        x.split_once(',').unwrap_or((x, y))
    } else {
        (x, y)
    };
    let scale = match unit {
        CoordinateUnit::Dbu => 1.0,
        CoordinateUnit::Micron => dbu_per_micron
            .filter(|&scale| scale > 0)
            .map(f64::from)
            .ok_or("Micron units are unavailable for this layout")?,
    };
    let parse = |value: &str| {
        let value = value
            .trim()
            .parse::<f64>()
            .map_err(|_| "Enter valid X and Y coordinates")?;
        let dbu = (value * scale).round();
        if !(f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&dbu) {
            return Err("Coordinates exceed the supported DBU range");
        }
        Ok(dbu as i32)
    };
    Ok(Point32 {
        x: parse(x)?,
        y: parse(y)?,
    })
}

fn format_cursor_coordinate(point: Point32, unit: CoordinateUnit, dbu: Option<u32>) -> String {
    if let Some(scale) = dbu.filter(|&scale| scale > 0 && unit == CoordinateUnit::Micron) {
        let x = f64::from(point.x) / f64::from(scale);
        let y = f64::from(point.y) / f64::from(scale);
        format!("{x:.2}, {y:.2} µm")
    } else {
        format!("{}, {} DBU", point.x, point.y)
    }
}

#[derive(Default)]
pub(in crate::app) struct SidePanels {
    pub(in crate::app) left_collapsed: bool,
    pub(in crate::app) right_collapsed: bool,
}

impl SidePanels {
    pub(in crate::app) fn left_button(&mut self, ui: &mut egui::Ui, available: bool) {
        Self::dock_button(
            ui,
            "Explorer",
            egui::Key::OpenBracket,
            &mut self.left_collapsed,
            available,
        );
    }
    pub(in crate::app) fn right_button(&mut self, ui: &mut egui::Ui) {
        Self::dock_button(
            ui,
            "Layers & Objects",
            egui::Key::CloseBracket,
            &mut self.right_collapsed,
            true,
        );
    }
    fn dock_button(
        ui: &mut egui::Ui,
        label: &str,
        key: egui::Key,
        collapsed: &mut bool,
        available: bool,
    ) {
        let shortcuts = !text_input_focused(ui.ctx());
        let clicked = ui
            .add_enabled(available, egui::Button::new(label).selected(!*collapsed))
            .on_hover_text(if key == egui::Key::OpenBracket {
                "Alt+["
            } else {
                "Alt+]"
            })
            .clicked();
        if clicked
            || available
                && shortcuts
                && ui.input_mut(|input| {
                    input.modifiers == egui::Modifiers::ALT
                        && input.consume_key(egui::Modifiers::ALT, key)
                })
        {
            *collapsed = !*collapsed;
        }
    }
}

#[derive(Debug, PartialEq, serde::Deserialize, serde::Serialize)]
struct Bookmark {
    name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    note: String,
    #[serde(flatten)]
    view: CameraView,
}

impl Bookmark {
    fn valid(&self) -> bool {
        let view = &self.view;
        !self.name.trim().is_empty()
            && self.name.chars().count() <= BOOKMARK_NAME_LIMIT
            && self.note.chars().count() <= BOOKMARK_NOTE_LIMIT
            && (0.001..=50_000.0).contains(&view.camera.zoom)
            && view
                .camera
                .world_offset
                .iter()
                .all(|x| x.abs() <= u32::MAX as f32)
            && view.camera_3d.is_none_or(BookmarkCamera3d::valid)
            && (view.view_mode != Some(ViewMode::ThreeD) || view.camera_3d.is_some())
    }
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
    path: Option<PathBuf>,
    design: String,
    observed: Option<(CameraView, f64)>,
    history: Vec<CameraView>,
    cursor: usize,
    last_wheel_at: Option<f64>,
    pan_origin: Option<CameraView>,
    box_origin: Option<egui::Pos2>,
    box_outline: Option<egui::Rect>,
    bookmarks: Vec<Bookmark>,
    bookmark_name: String,
    bookmark_number: usize,
    bookmark_note: String,
    bookmark_import: Option<String>,
    bookmark_status: Option<String>,
    go_to: Option<GoToDialog>,
    coordinate_target: Option<Point32>,
    coordinate_toast: Option<(String, f64)>,
    action: Option<HistoryAction>,
}

impl Navigation {
    fn design_key(db: &ChipViewDb) -> String {
        let m = db.snapshot().manifest();
        m.design_name
            .clone()
            .filter(|s| !s.is_empty())
            .map(|name| format!("design/{name}"))
            .unwrap_or_else(|| {
                let path = m.path.canonicalize().unwrap_or_else(|_| m.path.clone());
                format!("manifest/{}", path.display())
            })
    }

    pub(super) fn load(dir: Option<&Path>, db: &ChipViewDb) -> Self {
        let mut nav = Self {
            path: dir.map(|d| d.join("bookmarks.json")),
            ..Default::default()
        };
        nav.switch_design(db);
        nav
    }

    pub(super) fn switch_design(&mut self, db: &ChipViewDb) {
        let design = Self::design_key(db);
        if self.design == design {
            return;
        }
        *self = Self {
            path: self.path.take(),
            design,
            ..Default::default()
        };
        if let Some(bookmarks) = self
            .path
            .as_deref()
            .and_then(|p| preferences::read::<Vec<Bookmark>>(p).ok())
            .and_then(|mut m| m.remove(&self.design))
        {
            if bookmarks.len() <= BOOKMARK_LIMIT && bookmarks.iter().all(Bookmark::valid) {
                self.bookmarks = bookmarks;
                self.bookmark_number = self.bookmarks.len();
            }
        }
    }

    fn persist(&self) -> Result<(), String> {
        if let Some(p) = &self.path {
            preferences::update(
                p,
                &self.design,
                (!self.bookmarks.is_empty()).then_some(&self.bookmarks),
            )
            .map_err(|e| format!("Could not save bookmarks: {e}"))?;
        }
        Ok(())
    }

    fn bookmarks_menu(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.add(
                egui::TextEdit::singleline(&mut self.bookmark_name)
                    .hint_text(format!("View {}", self.bookmark_number + 1))
                    .char_limit(BOOKMARK_NAME_LIMIT)
                    .desired_width(140.0),
            );
            if ui
                .add_enabled(
                    self.bookmarks.len() < BOOKMARK_LIMIT,
                    egui::Button::new("Save").small(),
                )
                .clicked()
            {
                self.action = Some(HistoryAction::SaveBookmark);
                self.bookmark_status = None;
            }
        });
        ui.add(
            egui::TextEdit::singleline(&mut self.bookmark_note)
                .hint_text("Optional note")
                .char_limit(BOOKMARK_NOTE_LIMIT)
                .desired_width(180.0),
        );
        let mut remove = None;
        let mut edited = false;
        egui::ScrollArea::vertical()
            .max_height(180.0)
            .show(ui, |ui| {
                for (index, bookmark) in self.bookmarks.iter_mut().enumerate() {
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
                                self.action = Some(HistoryAction::Bookmark(index));
                                ui.memory_mut(|memory| memory.close_popup());
                            }
                        });
                        edited |= ui
                            .add(
                                egui::TextEdit::singleline(&mut bookmark.note)
                                    .hint_text("Optional note")
                                    .char_limit(BOOKMARK_NOTE_LIMIT)
                                    .desired_width(180.0),
                            )
                            .changed();
                    });
                }
            });
        if let Some(index) = remove {
            self.bookmarks.remove(index);
            edited = true;
        }

        if edited {
            self.bookmark_status = self.persist().err();
        }
        ui.separator();
        ui.horizontal(|ui| {
            if ui.small_button("Copy JSON").clicked() {
                self.bookmark_status = Some(match self.export_bookmarks_json() {
                    Ok(json) => {
                        ui.ctx().copy_text(json);
                        "Copied bookmark JSON".into()
                    }
                    Err(error) => format!("Could not export bookmarks: {error}"),
                });
            }
            if ui.small_button("Import JSON").clicked() {
                self.bookmark_import = self.bookmark_import.is_none().then(String::new);
                self.bookmark_status = None;
            }
        });
        if let Some(input) = self.bookmark_import.as_mut() {
            ui.add(
                egui::TextEdit::multiline(input)
                    .hint_text("Paste bookmark JSON")
                    .char_limit(BOOKMARK_JSON_LIMIT)
                    .desired_width(260.0)
                    .desired_rows(4),
            );
            if ui.small_button("Merge bookmarks").clicked() {
                let input = self.bookmark_import.take().unwrap_or_default();
                self.bookmark_status = Some(match self.import_bookmarks_json(&input) {
                    Ok(count) => format!("Imported {count} new bookmarks"),
                    Err(error) => {
                        self.bookmark_import = Some(input);
                        error
                    }
                });
            }
        }
        if let Some(status) = &self.bookmark_status {
            ui.small(status);
        }
    }

    pub(super) fn cancel_pending_focus(&mut self) {
        self.action = None;
        self.coordinate_target = None;
        self.box_origin = None;
        self.box_outline = None;
    }

    fn record(&mut self, view: CameraView) {
        if self.history.get(self.cursor).is_some_and(|previous| {
            previous.camera_3d == view.camera_3d
                && previous.view_mode == view.view_mode
                && (previous.camera.zoom / view.camera.zoom - 1.0).abs() < 1e-5
                && (egui::Vec2::from(previous.camera.world_offset)
                    - egui::Vec2::from(view.camera.world_offset))
                .length()
                    < 0.01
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
        if self.bookmarks.len() >= BOOKMARK_LIMIT {
            return;
        }
        self.bookmark_number += 1;
        let entered = std::mem::take(&mut self.bookmark_name);
        let name = if entered.trim().is_empty() {
            format!("View {}", self.bookmark_number)
        } else {
            entered.trim().to_owned()
        };
        let note = std::mem::take(&mut self.bookmark_note);
        self.bookmarks.push(Bookmark {
            name,
            note,
            view: camera,
        });
        self.bookmark_status = self.persist().err();
    }

    fn export_bookmarks_json(&self) -> serde_json::Result<String> {
        serde_json::to_string_pretty(&self.bookmarks)
    }

    fn import_bookmarks_json(&mut self, input: &str) -> Result<usize, String> {
        if input.len() > BOOKMARK_JSON_LIMIT {
            return Err("Bookmark JSON is too large".into());
        }
        let imported: Vec<Bookmark> =
            serde_json::from_str(input).map_err(|err| format!("Invalid bookmark JSON: {err}"))?;
        if imported.len() > BOOKMARK_LIMIT {
            return Err(format!("Import up to {BOOKMARK_LIMIT} bookmarks at a time"));
        }
        if !imported.iter().all(Bookmark::valid) {
            return Err("Bookmark name, note, or camera is out of range".into());
        }
        let mut unique = Vec::new();
        for bookmark in imported {
            if !self.bookmarks.contains(&bookmark) && !unique.contains(&bookmark) {
                unique.push(bookmark);
            }
        }
        let count = unique.len();
        if self.bookmarks.len() + count > BOOKMARK_LIMIT {
            return Err(format!(
                "Delete bookmarks to make room (limit: {BOOKMARK_LIMIT})"
            ));
        }
        self.bookmarks.extend(unique);
        self.persist()?;
        Ok(count)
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
                let bookmark = self.bookmarks.get(index)?;
                let camera = CameraView {
                    view_mode: Some(bookmark.view.view_mode.unwrap_or(ViewMode::TwoD)),
                    ..bookmark.view
                };
                self.record(camera);
                Some(camera)
            }
            HistoryAction::SaveBookmark => {
                self.save_bookmark(current);
                None
            }
            HistoryAction::Fit => {
                let camera = CameraView::plan(1.0, [0.0; 2]);
                self.record(camera);
                Some(camera)
            }
            HistoryAction::Back | HistoryAction::Forward => None,
        }
    }
}

impl LoadedViewer {
    pub(in crate::app) fn navigation_toolbar(&mut self, ui: &mut egui::Ui) {
        ui.scope(|ui| {
            let nav = &mut self.navigation;
            if ui
                .add_enabled(nav.cursor > 0, egui::Button::new("‹"))
                .on_hover_text("View back (Alt+Left)")
                .clicked()
            {
                nav.action = Some(HistoryAction::Back);
            }
            if ui
                .add_enabled(nav.cursor + 1 < nav.history.len(), egui::Button::new("›"))
                .on_hover_text("View forward (Alt+Right)")
                .clicked()
            {
                nav.action = Some(HistoryAction::Forward);
            }
        });
        if ui
            .button("Go to")
            .on_hover_text("Go to Coordinate (G)")
            .clicked()
        {
            self.open_go_to();
        }
        ui.scope(|ui| {
            let nav = &mut self.navigation;
            let bookmarks = ui.button("Bookmarks").on_hover_text("Bookmarks (B)");
            let popup = egui::Id::new("chip-viewer-viewport-bookmarks");

            if bookmarks.clicked() || nav.go_to.is_none() && plain_shortcut(ui, egui::Key::B) {
                ui.memory_mut(|memory| memory.toggle_popup(popup));
            }
            egui::popup::popup_below_widget(
                ui,
                popup,
                &bookmarks,
                egui::popup::PopupCloseBehavior::CloseOnClickOutside,
                |ui| nav.bookmarks_menu(ui),
            );
        });
        if let Some((message, until)) = &self.navigation.coordinate_toast {
            let now = ui.input(|input| input.time);
            if now < *until {
                ui.scope(|ui| {
                    ui.set_max_width(150.0);
                    ui.add(
                        egui::Label::new(egui::RichText::new(message).small().monospace())
                            .truncate(),
                    )
                    .on_hover_text(message);
                });
                ui.ctx()
                    .request_repaint_after(Duration::from_secs_f64(until - now));
            }
        }
    }

    pub(super) fn open_go_to(&mut self) {
        self.shortcuts_overlay_visible = false;
        let dbu = self.db.snapshot().manifest().dbu_per_micron;
        self.navigation.go_to = Some(GoToDialog {
            unit: if self.coordinate_unit.is_available(dbu) {
                self.coordinate_unit
            } else {
                CoordinateUnit::Dbu
            },
            x: String::new(),
            y: String::new(),
            error: None,
            focus_x: true,
        });
    }

    pub(super) fn go_to_is_open(&self) -> bool {
        self.navigation.go_to.is_some()
    }

    pub(super) fn coordinate_dialog(&mut self, ctx: &egui::Context) {
        if self.go_to_is_open()
            && ctx.input_mut(|input| input.consume_key(egui::Modifiers::NONE, egui::Key::Escape))
        {
            self.close_go_to(ctx);
            return;
        }
        let Some(dialog) = self.navigation.go_to.as_mut() else {
            return;
        };
        let dbu = self.db.snapshot().manifest().dbu_per_micron;
        let enter =
            ctx.input_mut(|input| input.consume_key(egui::Modifiers::NONE, egui::Key::Enter));
        let mut open = true;
        egui::Window::new("Go to Coordinate")
            .open(&mut open)
            .collapsible(false)
            .resizable(false)
            .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    for unit in [CoordinateUnit::Micron, CoordinateUnit::Dbu] {
                        ui.add_enabled_ui(unit.is_available(dbu), |ui| {
                            ui.selectable_value(&mut dialog.unit, unit, unit.label());
                        });
                    }
                });
                ui.horizontal(|ui| {
                    ui.label("X");
                    let x = ui.add(egui::TextEdit::singleline(&mut dialog.x).desired_width(105.0));
                    if std::mem::take(&mut dialog.focus_x) {
                        x.request_focus();
                    }
                    ui.label("Y");
                    ui.add(egui::TextEdit::singleline(&mut dialog.y).desired_width(105.0));
                });
                if ui.button("Go").clicked() || enter {
                    match parse_coordinate_input(&dialog.x, &dialog.y, dialog.unit, dbu) {
                        Ok(point) => self.navigation.coordinate_target = Some(point),
                        Err(error) => dialog.error = Some(error),
                    }
                }
                if let Some(error) = dialog.error {
                    ui.colored_label(ecos_warning(), error);
                }
            });
        if !open || self.navigation.coordinate_target.is_some() {
            self.navigation.go_to = None;
            ctx.request_repaint();
        }
    }

    pub(super) fn close_go_to(&mut self, ctx: &egui::Context) {
        self.navigation.go_to = None;
        if let Some(id) = ctx.memory(|memory| memory.focused()) {
            ctx.memory_mut(|memory| memory.surrender_focus(id));
        }
    }

    pub(super) fn focus_coordinate_target(
        &mut self,
        ui: &egui::Ui,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        if !canvas.is_positive() {
            return;
        }
        let Some(point) = self.navigation.coordinate_target.take() else {
            return;
        };
        self.pending_focus = None;
        self.pan_drag.reset();
        if self.view_mode == ViewMode::ThreeD {
            let distance = self.camera_ctrl_3d.target.distance;
            self.camera_ctrl_3d.focus_xy(
                point.x as f32,
                point.y as f32,
                distance / 2.4,
                self.layer_stack.height(),
            );
            ui.ctx().request_repaint();
        } else {
            let pan = canvas.center()
                - world_to_screen_point(point, world, canvas, self.zoom, egui::Vec2::ZERO);
            self.record_camera(world, canvas);
            self.record_focus_target(world, canvas, self.zoom, pan);
            self.animate_camera(ui.ctx(), self.zoom, pan);
        }
    }

    pub(super) fn copy_cursor_coordinate(
        &mut self,
        ui: &egui::Ui,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        let point = ui
            .input(|input| input.pointer.hover_pos())
            .filter(|&pos| {
                canvas.is_positive() && canvas.contains(pos) && ui.rect_contains_pointer(canvas)
            })
            .and_then(|pos| match self.view_mode {
                ViewMode::TwoD => Some(screen_to_world_point(
                    pos, world, canvas, self.zoom, self.pan,
                )),
                ViewMode::ThreeD => self.hover_world_point_3d(pos, canvas),
            });
        let Some(point) = point else {
            return;
        };
        let text = format_cursor_coordinate(
            point,
            self.coordinate_unit,
            self.db.snapshot().manifest().dbu_per_micron,
        );
        ui.ctx().copy_text(text.clone());
        self.navigation.coordinate_toast =
            Some((format!("Copied {text}"), ui.input(|input| input.time) + 2.5));
        ui.ctx().request_repaint();
    }

    fn camera_view(&self, world: Rect32, canvas: egui::Rect) -> CameraView {
        let mut view = CameraView::capture(world, canvas, self.zoom, self.pan);
        view.view_mode = Some(self.view_mode);
        if self.view_mode == ViewMode::ThreeD {
            let c = self.camera_ctrl_3d.target;
            view.camera_3d = Some(BookmarkCamera3d {
                yaw: c.yaw,
                pitch: c.pitch,
                distance: c.distance,
                target: [c.target.x, c.target.y, c.target.z],
                z_scale: c.z_scale,
                fov_y: c.fov_y,
            });
        }
        view
    }

    pub(super) fn navigation_frame(&mut self, ui: &egui::Ui, world: Rect32, canvas: egui::Rect) {
        if self.view_mode == ViewMode::ThreeD && !self.view3d_fitted {
            self.ensure_3d_view(world, canvas);
        }
        let current = self.camera_view(world, canvas);
        if self.navigation.history.is_empty() {
            self.navigation.record(current);
        }
        let now = ui.input(|i| i.time);
        if self.view_mode == ViewMode::ThreeD && self.view3d_fitted {
            if self
                .navigation
                .observed
                .is_none_or(|(last, _)| last != current)
            {
                self.navigation.observed = Some((current, now));
                ui.ctx().request_repaint_after(Duration::from_millis(200));
            } else if self
                .navigation
                .observed
                .is_some_and(|(_, since)| now - since >= WHEEL_COMMIT_SECONDS)
            {
                self.navigation.record(current);
            }
        } else if self.view_mode == ViewMode::TwoD {
            if let Some((orbit, _)) = self.navigation.observed.take() {
                self.navigation.record(orbit);
                self.navigation.record(current);
            }
        }
        let mut action = self.navigation.action.take();
        for (key, alias, item) in [
            (
                egui::Key::OpenBracket,
                egui::Key::ArrowLeft,
                HistoryAction::Back,
            ),
            (
                egui::Key::CloseBracket,
                egui::Key::ArrowRight,
                HistoryAction::Forward,
            ),
        ] {
            if self.navigation.go_to.is_none()
                && (plain_shortcut(ui, key)
                    || !text_input_focused(ui.ctx())
                        && ui.input_mut(|input| {
                            input.modifiers == egui::Modifiers::ALT
                                && input.consume_key(egui::Modifiers::ALT, alias)
                        }))
            {
                action = Some(item);
            }
        }
        if current.view_mode == Some(ViewMode::ThreeD)
            && matches!(
                action,
                Some(HistoryAction::Back | HistoryAction::Bookmark(_))
            )
        {
            self.navigation.record(current);
        }
        if let Some(target) = action.and_then(|action| self.navigation.recall(action, current)) {
            self.pending_focus = None;
            self.pan_drag.reset();
            self.navigation.observed = None;
            if let Some(c) = target
                .camera_3d
                .filter(|_| target.view_mode == Some(ViewMode::ThreeD) && self.is_gpu_active())
            {
                self.switch_to_3d_mode();
                self.camera_ctrl_3d.target = crate::camera3d::OrbitCamera {
                    yaw: c.yaw,
                    pitch: c.pitch,
                    distance: c.distance,
                    target: crate::camera3d::Vec3::new(c.target[0], c.target[1], c.target[2]),
                    z_scale: c.z_scale,
                    fov_y: c.fov_y,
                };
                self.camera_ctrl_3d.snap_to_target();
                self.view3d_fitted = true;
                self.zoom = target.camera.zoom;
                self.pan = target.pan(world, canvas);
            } else {
                self.switch_to_2d_mode();
                self.animate_camera(ui.ctx(), target.camera.zoom, target.pan(world, canvas));
            }
        }
    }

    pub(super) fn queue_fit_view(&mut self) {
        if self.view_mode == ViewMode::ThreeD {
            self.view3d_fitted = false;
        } else {
            self.navigation.action = Some(HistoryAction::Fit);
        }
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
            && !(self.edit_enabled && self.macro_staging.is_some())
            && self.macro_interaction.is_none()
            && !pointer_over_popup
        {
            self.navigation.box_origin = origin.filter(|&position| canvas.contains(position));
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
    fn coordinates_parse_signed_pairs_units_and_dbu_boundaries() {
        assert_eq!(
            parse_coordinate_input(" -124.50, 88.25 ", "", CoordinateUnit::Micron, Some(1000)),
            Ok(Point32 {
                x: -124_500,
                y: 88_250
            })
        );
        assert_eq!(
            parse_coordinate_input("2147483647", "-2147483648", CoordinateUnit::Dbu, None),
            Ok(Point32 {
                x: i32::MAX,
                y: i32::MIN
            })
        );
        assert_eq!(
            parse_coordinate_input(" 1.25e-2 ", "-0.0125", CoordinateUnit::Micron, Some(200)),
            Ok(Point32 { x: 3, y: -3 })
        );
    }

    #[test]
    fn coordinates_reject_invalid_or_unrepresentable_values() {
        for (x, y) in [
            ("", ""),
            ("4", ""),
            ("pin", "5"),
            ("1,2,3", ""),
            ("1,2", "3"),
            ("NaN", "0"),
            ("1", "inf"),
            ("2147483648", "0"),
            ("0", "-2147483649"),
        ] {
            assert!(
                parse_coordinate_input(x, y, CoordinateUnit::Dbu, None).is_err(),
                "{x:?}, {y:?}"
            );
        }
        for dbu in [None, Some(0)] {
            assert!(parse_coordinate_input("1", "2", CoordinateUnit::Micron, dbu).is_err());
        }
        assert!(parse_coordinate_input("1e30", "0", CoordinateUnit::Micron, Some(1000)).is_err());
    }

    #[test]
    fn cursor_coordinate_uses_selected_units_with_dbu_fallback() {
        let point = Point32 {
            x: 124_500,
            y: -88_250,
        };
        assert_eq!(
            format_cursor_coordinate(point, CoordinateUnit::Micron, Some(1000)),
            "124.50, -88.25 µm"
        );
        assert_eq!(
            format_cursor_coordinate(point, CoordinateUnit::Dbu, Some(1000)),
            "124500, -88250 DBU"
        );
        assert_eq!(
            format_cursor_coordinate(point, CoordinateUnit::Micron, None),
            "124500, -88250 DBU"
        );
    }

    #[test]
    fn bookmarks_round_trip_with_notes_and_merge_unique_records() {
        let mut source = Navigation {
            bookmark_name: "Pad ring".into(),
            bookmark_note: "Check VDD pins".into(),
            ..Default::default()
        };
        source.save_bookmark(CameraView::plan(2.0, [-1.0, 1.0]));
        let json = source.export_bookmarks_json().unwrap();
        let mut target = Navigation::default();
        let legacy = r#"[{"name":"Start","camera":{"zoom":1.0,"world_offset":[0.0,0.0]}}]"#;
        assert_eq!(target.import_bookmarks_json(legacy), Ok(1));
        assert_eq!(target.bookmarks[0].note, "");
        assert_eq!(target.import_bookmarks_json(&json), Ok(1));
        assert_eq!(target.import_bookmarks_json(&json), Ok(0));
        assert_eq!(target.bookmarks[1..], source.bookmarks);
    }

    #[test]
    fn bookmark_import_rejects_invalid_or_oversized_data_atomically() {
        let mut nav = Navigation::default();
        let camera = CameraView::plan(1.0, [0.0; 2]);
        for _ in 0..BOOKMARK_LIMIT {
            nav.save_bookmark(camera);
        }
        let original = nav.export_bookmarks_json().unwrap();
        nav.save_bookmark(camera);
        for input in [
            "invalid JSON".into(),
            " ".repeat(BOOKMARK_JSON_LIMIT + 1),
            r#"[{"name":"New","camera":{"zoom":1.0,"world_offset":[0.0,0.0]}}]"#.into(),
            r#"[{"name":"New","camera":{"zoom":0.0,"world_offset":[0.0,0.0]}}]"#.into(),
        ] {
            assert!(nav.import_bookmarks_json(&input).is_err());
            assert_eq!(nav.export_bookmarks_json().unwrap(), original);
        }
    }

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
        for key in [egui::Key::CloseBracket, egui::Key::OpenBracket] {
            let ctx = egui::Context::default();
            let mut panels = SidePanels::default();
            let mut value = String::new();
            let event = egui::Event::Key {
                key,
                physical_key: None,
                pressed: true,
                repeat: false,
                modifiers: egui::Modifiers::ALT,
            };
            let input = || egui::RawInput {
                events: vec![event.clone()],
                modifiers: egui::Modifiers::ALT,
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
                    panels.left_button(ui, true);
                    panels.right_button(ui);
                    ui.add(egui::TextEdit::singleline(&mut value).id(id));
                });
            });
            assert!(!panels.right_collapsed && !panels.left_collapsed);
            ctx.memory_mut(|memory| memory.surrender_focus(id));
            let _ = ctx.run(input(), |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| {
                    panels.left_button(ui, true);
                    panels.right_button(ui)
                });
            });
            assert_eq!(panels.right_collapsed, key == egui::Key::CloseBracket);
            assert_eq!(panels.left_collapsed, key == egui::Key::OpenBracket);
        }
    }

    #[test]
    fn history_branches_and_bookmarks_recall_within_bounded_history() {
        let mut nav = Navigation::default();
        let view = |x| CameraView::plan(1.0, [x, 0.0]);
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

    #[test]
    fn brackets_recall_history_and_b_opens_bookmarks() {
        let (directory, mut viewer) = crate::app::tests::close_test_loaded_viewer("nav-shortcuts");
        let ctx = egui::Context::default();
        ctx.style_mut(|style| style.animation_time = 0.0);
        let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100.0, 100.0));
        let world = Rect32 {
            lx: 0,
            ly: 0,
            hx: 100,
            hy: 100,
        };
        viewer.record_camera(world, canvas);
        viewer.zoom = 2.0;
        viewer.record_camera(world, canvas);
        for (key, zoom) in [
            (egui::Key::OpenBracket, 1.0),
            (egui::Key::CloseBracket, 2.0),
            (egui::Key::B, 2.0),
        ] {
            let input = egui::RawInput {
                events: vec![egui::Event::Key {
                    key,
                    physical_key: None,
                    pressed: true,
                    repeat: false,
                    modifiers: egui::Modifiers::NONE,
                }],
                ..Default::default()
            };
            let _ = ctx.run(input, |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| {
                    viewer.navigation_frame(ui, world, canvas);
                    viewer.navigation_toolbar(ui);
                    if key == egui::Key::B {
                        let popup = egui::Id::new("chip-viewer-viewport-bookmarks");
                        assert!(ui.memory(|memory| memory.is_popup_open(popup)));
                    }
                });
            });
            assert_eq!(viewer.zoom, zoom);
        }
        drop(viewer);
        fs::remove_dir_all(directory).unwrap();
    }
}

#[test]
fn orbit_bookmark_restores_camera_history_and_design_scoped_preferences() {
    let (dir, mut viewer) = super::render_tests::stacked_rect_viewer();
    let (other_dir, other) = super::render_tests::stacked_rect_viewer();
    let config = Some(dir.as_path());
    viewer.navigation = Navigation::load(config, &viewer.db);
    viewer.gpu_canvas = Some(crate::canvas_gpu::GpuCanvasState {
        enabled: true,
        failed: false,
        target_format: wgpu::TextureFormat::Bgra8Unorm,
    });
    let world = viewer.stats.bbox.unwrap();
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(400., 300.));
    let plan = viewer.camera_view(world, canvas);
    viewer.switch_to_3d_mode();
    viewer.ensure_3d_view(world, canvas);
    viewer.camera_ctrl_3d.target.yaw = 1.2;
    viewer.camera_ctrl_3d.target.target.x = 987.;
    let orbit = viewer.camera_view(world, canvas);
    viewer.navigation.save_bookmark(orbit);
    let json = viewer.navigation.export_bookmarks_json().unwrap();
    assert!(json.contains("camera_3d"));
    viewer.navigation.switch_design(&other.db);
    assert!(viewer.navigation.bookmarks.is_empty());
    viewer.navigation.save_bookmark(plan);
    viewer.navigation = Navigation::load(config, &viewer.db);
    assert_eq!(viewer.navigation.bookmarks.len(), 1);
    assert_eq!(viewer.navigation.bookmarks[0].view, orbit);
    viewer.switch_to_2d_mode();
    viewer.navigation.record(plan);
    let ctx = egui::Context::default();
    for (action, expected) in [
        (HistoryAction::Bookmark(0), orbit),
        (HistoryAction::Back, plan),
        (HistoryAction::Forward, orbit),
    ] {
        viewer.navigation.action = Some(action);
        let _ = ctx.run(Default::default(), |ctx| {
            egui::CentralPanel::default()
                .show(ctx, |ui| viewer.navigation_frame(ui, world, canvas));
        });
        assert_eq!(viewer.camera_view(world, canvas), expected);
    }
    fs::write(dir.join("bookmarks.json"), b"{bad").unwrap();
    assert!(Navigation::load(config, &viewer.db).bookmarks.is_empty());
    drop((viewer, other));
    fs::remove_dir_all(dir).unwrap();
    fs::remove_dir_all(other_dir).unwrap();
}
