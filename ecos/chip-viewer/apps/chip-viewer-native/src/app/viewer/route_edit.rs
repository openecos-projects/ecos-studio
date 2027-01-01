use super::*;

#[derive(Clone, Copy)]
struct RouteMovePreview {
    source: u64,
    revision: u64,
    delta: [i32; 2],
    bounds: Rect32,
}

#[derive(Default)]
pub(in crate::app) struct NativeRouteEdit {
    pub(super) workspace: bool,
    pub(super) pdn_only: bool,
    selected: Option<u64>,
    delta: [i32; 2],
    preview: Option<RouteMovePreview>,
    error: Option<String>,
}

impl NativeRouteEdit {
    pub(in crate::app) fn for_step(step: Option<&str>) -> Self {
        Self {
            workspace: matches!(step, Some("post_floorplan" | "routing" | "filler")),
            pdn_only: step == Some("post_floorplan"),
            ..Self::default()
        }
    }

    pub(in crate::app) fn is_workspace(&self) -> bool {
        self.workspace
    }
}

impl LoadedViewer {
    fn editable_route_source(&self) -> Option<u64> {
        let detail = self.native_canvas.as_ref()?.selected_detail()?;
        // Tag 1 is a live compact Wire handle. Net-owned projected VIA values
        // have their own source identity and are not editable Wire primitives.
        (detail.found
            && detail.entity_id >> 60 == 1
            && detail.owner_domain == 1
            && detail.wire != u64::MAX
            && matches!(detail.kind, 1 | 2)
            && (!self.route_edit.pdn_only
                || self
                    .native_canvas
                    .as_ref()?
                    .session()
                    .is_special_route(detail.entity_id)
                    .ok()?))
        .then_some(detail.entity_id)
    }

    fn route_edit_session(&self) -> Result<Arc<chip_view_backend::BackendSession>, String> {
        if !self.edit_enabled {
            return Err("Open the layout in edit mode to move a Wire".into());
        }
        let canvas = self
            .native_canvas
            .as_ref()
            .ok_or("No native layout is open")?;
        if !self.route_edit.workspace {
            let output = self.native_save_snapshot.as_ref().ok_or(
                "Wire moves require a standalone ECCDB save destination (--native-save-snapshot)",
            )?;
            if !canvas.source().is_native_save_target(output) {
                return Err(
                    "Choose an ECCDB output different from the LEF, DEF, or three-domain input"
                        .into(),
                );
            }
        }
        if self.layout_operation_pending() {
            return Err("Wait for the current edit to finish".into());
        }
        Ok(canvas.session().clone())
    }

    pub(super) fn begin_route_drag(
        &mut self,
        point: Point32,
        tolerance: i32,
        layers: &[LayerId],
    ) -> Option<CanvasDragMode> {
        let source = self.editable_route_source()?;
        let session = self.route_edit_session().ok()?;
        let layers: Vec<_> = layers.iter().copied().map(u64::from).collect();
        let hit = self.native_canvas.as_ref()?.hit_test(
            point.x,
            point.y,
            tolerance,
            &layers,
            &self.visible_category_mask(),
        )?;
        if hit != source {
            return None;
        }
        self.clear_route_preview();
        self.route_edit.error = None;
        self.last_edit_result = None;
        Some(CanvasDragMode::RouteMove {
            source,
            revision: session.revision(),
        })
    }

    pub(super) fn update_route_drag(
        &mut self,
        source: u64,
        revision: u64,
        delta: [i32; 2],
        release: bool,
    ) {
        let result = (|| {
            if self.editable_route_source() != Some(source)
                || self
                    .native_canvas
                    .as_ref()
                    .is_none_or(|canvas| canvas.session().revision() != revision)
            {
                return Err("Layout or selection changed during Wire drag".into());
            }
            if !self.route_edit.preview.is_some_and(|preview| {
                preview.source == source && preview.revision == revision && preview.delta == delta
            }) {
                self.preview_route_move(delta)?;
            }
            if release {
                self.apply_route_move()?;
            }
            Ok::<_, String>(())
        })();
        if let Err(error) = result {
            self.clear_route_preview();
            self.route_edit.error = Some(error.clone());
            self.last_edit_result = Some(format!("Wire move rejected: {error}"));
        }
    }

    pub(super) fn preview_route_move(&mut self, delta: [i32; 2]) -> Result<(), String> {
        self.route_edit.preview = None;
        let session = self.route_edit_session()?;
        let source = self
            .editable_route_source()
            .ok_or("Select a Wire segment or VIA")?;
        let revision = session.revision();
        let bounds = session
            .preview_route_translation(revision, source, delta[0], delta[1])
            .map_err(|error| error.to_string())?;
        self.route_edit.delta = delta;
        self.route_edit.selected = Some(source);
        self.route_edit.error = None;
        self.route_edit.preview = Some(RouteMovePreview {
            source,
            revision,
            delta,
            bounds: Rect32 {
                lx: bounds.ll_x,
                ly: bounds.ll_y,
                hx: bounds.ur_x,
                hy: bounds.ur_y,
            },
        });
        Ok(())
    }

    pub(super) fn apply_route_move(&mut self) -> Result<(), String> {
        let session = self.route_edit_session()?;
        let preview = self
            .route_edit
            .preview
            .take()
            .ok_or("Preview the Wire move first")?;
        if self.editable_route_source() != Some(preview.source)
            || self.route_edit.delta != preview.delta
        {
            return Err("The selection or displacement changed; preview the move again".into());
        }
        let revision = session
            .apply_route_translation(
                preview.revision,
                preview.source,
                preview.delta[0],
                preview.delta[1],
            )
            .map_err(|error| error.to_string())?;
        self.route_edit.error = None;
        if revision != preview.revision {
            self.session_dirty = !self.route_edit.workspace || session.has_route_changes();
            self.refresh_native_placement();
            if let Some(canvas) = &mut self.native_canvas {
                canvas.select_entity(Some(preview.source), None);
            }
            self.last_edit_result = Some(format!(
                "Moved Wire by ({}, {}) DBU. Save or Discard to finish.",
                preview.delta[0], preview.delta[1],
            ));
        } else {
            self.last_edit_result = Some("Wire displacement is zero; layout unchanged".into());
        }
        Ok(())
    }

    pub(in crate::app) fn clear_route_preview(&mut self) {
        self.route_edit.preview = None;
    }

    pub(super) fn route_edit_panel(&mut self, ui: &mut egui::Ui) {
        if !self.edit_enabled {
            return;
        }
        let source = self.editable_route_source();
        if self.route_edit.selected != source {
            self.route_edit.selected = source;
            self.route_edit.preview = None;
            self.route_edit.error = None;
        }
        let Some(source) = source else { return };
        ui.label(egui::RichText::new("Move Wire").strong());
        if !self.route_edit.workspace && self.native_save_snapshot.is_none() {
            info_panel_label(
                ui,
                "Wire moves require a standalone ECCDB save destination.",
            );
            ui.separator();
            return;
        }
        ui.label("Drag the selected segment or VIA to move it. Esc cancels.");
        let mut inputs = [egui::Rect::NOTHING; 2];
        for (axis, label) in ["DX (DBU)", "DY (DBU)"].into_iter().enumerate() {
            ui.horizontal(|ui| {
                ui.label(label);
                let response =
                    ui.add(egui::DragValue::new(&mut self.route_edit.delta[axis]).speed(1));
                inputs[axis] = response.rect;
                if response.changed() {
                    self.route_edit.preview = None;
                    self.route_edit.error = None;
                }
            });
        }
        let mut actions = [egui::Rect::NOTHING; 3];
        ui.horizontal(|ui| {
            let preview = ui.button("Preview move");
            actions[0] = preview.rect;
            if preview.clicked() {
                if let Err(error) = self.preview_route_move(self.route_edit.delta) {
                    self.route_edit.error = Some(error);
                }
            }
            let apply = ui.add_enabled(
                self.route_edit.preview.is_some(),
                egui::Button::new("Apply"),
            );
            actions[1] = apply.rect;
            if apply.clicked() {
                if let Err(error) = self.apply_route_move() {
                    self.route_edit.error = Some(error);
                }
            }
            let cancel = ui.button("Cancel");
            actions[2] = cancel.rect;
            if cancel.clicked() {
                self.route_edit.preview = None;
                self.route_edit.error = None;
            }
        });
        if let Some(preview) = self.route_edit.preview {
            let bounds = preview.bounds;
            info_panel_label(
                ui,
                format!(
                    "Preview: ({}, {}) – ({}, {})",
                    bounds.lx, bounds.ly, bounds.hx, bounds.hy,
                ),
            );
        }
        if let Some(error) = &self.route_edit.error {
            ui.colored_label(egui::Color32::from_rgb(248, 113, 113), error);
        }
        trace_route_edit(|| {
            serde_json::json!({
                "event": "controls", "source": source,
                "inputs": inputs.map(screen_bounds), "actions": actions.map(screen_bounds),
                "error": self.route_edit.error,
            })
        });
        ui.separator();
    }

    pub(super) fn paint_route_preview(
        &self,
        painter: &egui::Painter,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        let preview = self
            .route_edit
            .preview
            .filter(|preview| self.editable_route_source() == Some(preview.source));
        if let Some(preview) = preview {
            let screen = world_to_screen_rect(preview.bounds, world, canvas, self.zoom, self.pan);
            painter.rect_stroke(
                screen.expand(2.0),
                0.0,
                egui::Stroke::new(2.0, ecos_accent()),
                egui::StrokeKind::Inside,
            );
            let label = painter.layout_no_wrap(
                "Wire move preview".into(),
                egui::FontId::proportional(12.0),
                ecos_accent(),
            );
            let origin = screen.left_top() - egui::vec2(0.0, 4.0 + label.size().y);
            let origin = origin.min(canvas.max - label.size()).max(canvas.min);
            painter.galley(origin, label, ecos_accent());
        }
        let detail = self
            .native_canvas
            .as_ref()
            .and_then(|canvas| canvas.selected_detail());
        trace_route_edit(|| {
            let drag = match &self.macro_interaction {
                Some(MacroCanvasInteraction::GroupDrag(drag)) => Some(drag),
                _ => None,
            };
            serde_json::json!({
                "macro_selection": self.macro_staging.as_ref().map(|staging|
                    staging.selection.iter().map(|target| target.name()).collect::<Vec<_>>()),
                "macro_preview": drag.map(|drag| drag.preview().iter().map(|item|
                    (&item.name, [item.rect.lx, item.rect.ly, item.rect.hx, item.rect.hy])).collect::<Vec<_>>()),
                "macro_error": drag.and_then(|drag| drag.error()),
                "event": "canvas", "canvas": screen_bounds(canvas), "world": world,
                "zoom": self.zoom, "pan": [self.pan.x, self.pan.y],
                "source": detail.map(|detail| detail.entity_id),
                "kind": detail.map(|detail| detail.kind),
                "bounds": detail.map(|detail| [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y]),
                "preview": preview.map(|preview| preview.bounds),
                "revision": self.native_canvas.as_ref().map(|canvas| canvas.session().revision()),
                "geometry_epoch": self.native_canvas.as_ref().map(|canvas| canvas.session().geometry_epoch()),
                "dirty": self.session_dirty, "status": self.last_edit_result,
                "selection_panel_open": self.sidebar_info_panel == Some(SidebarInfoPanel::Selection),
            })
        });
    }
}

fn screen_bounds(rect: egui::Rect) -> [f32; 4] {
    [rect.min.x, rect.min.y, rect.max.x, rect.max.y]
}

pub(super) fn trace_session_controls(save: egui::Rect, discard: egui::Rect) {
    trace_route_edit(|| {
        serde_json::json!({
            "event": "session_controls", "save": screen_bounds(save), "discard": screen_bounds(discard),
        })
    });
}

pub(super) fn trace_popup_close(close: egui::Rect) {
    trace_route_edit(|| {
        serde_json::json!({
            "event": "popup_close", "close": screen_bounds(close),
        })
    });
}

fn trace_route_edit(value: impl FnOnce() -> serde_json::Value) {
    let Some(path) = std::env::var_os("ECOS_NATIVE_WIRE_EDIT_TRACE") else {
        return;
    };
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let value = value();
        let _ = writeln!(file, "{value}");
    }
}
