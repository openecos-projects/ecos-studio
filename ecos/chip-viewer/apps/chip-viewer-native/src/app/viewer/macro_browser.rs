use super::*;
use crate::macro_staging::MacroPlacementView;

#[derive(Default)]
pub(in crate::app) struct MacroBrowser {
    query: String,
    filter: Filter,
    geometry: Option<GeometryDraft>,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Filter {
    #[default]
    All,
    Unplaced,
    Issues,
    Selected,
}

impl Filter {
    fn matches(
        self,
        query: &str,
        name: &str,
        master: &str,
        unplaced: bool,
        issue: bool,
        selected: bool,
    ) -> bool {
        (match self {
            Self::All => true,
            Self::Unplaced => unplaced,
            Self::Issues => issue,
            Self::Selected => selected,
        }) && (query.is_empty()
            || name.to_lowercase().contains(query)
            || master.to_lowercase().contains(query))
    }
}

#[derive(PartialEq)]
struct GeometrySource {
    name: String,
    bbox: Rect32,
    orient: MacroOrientation,
    unit: CoordinateUnit,
    scale: u32,
}
struct GeometryDraft {
    source: GeometrySource,
    x: String,
    y: String,
    orient: MacroOrientation,
}

fn coordinate(text: &str, scale: u32) -> Result<i32, &'static str> {
    let n = (text
        .trim()
        .parse::<f64>()
        .map_err(|_| "Enter a numeric coordinate")?
        * f64::from(scale))
    .round();
    if !(f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&n) {
        return Err("Coordinate outside DBU range");
    }
    Ok(n as i32)
}

impl GeometryDraft {
    fn new(source: GeometrySource) -> Self {
        let display = |v| (f64::from(v) / f64::from(source.scale)).to_string();
        Self {
            x: display(source.bbox.lx),
            y: display(source.bbox.ly),
            orient: source.orient,
            source,
        }
    }
    fn plan(
        &self,
        view: &MacroPlacementView,
        core: Option<Rect32>,
    ) -> Result<PlannedMacroMove, &'static str> {
        let lx = coordinate(&self.x, self.source.scale)?;
        let ly = coordinate(&self.y, self.source.scale)?;
        if self.orient != view.orient && !view.symmetry.allows_orientation(self.orient) {
            return Err("Orientation exceeds master symmetry");
        }
        let mut w = i64::from(view.bbox.hx) - i64::from(view.bbox.lx);
        let mut h = i64::from(view.bbox.hy) - i64::from(view.bbox.ly);
        if self.orient.swaps_bbox() != view.orient.swaps_bbox() {
            std::mem::swap(&mut w, &mut h);
        }
        let rect = Rect32 {
            lx,
            ly,
            hx: (i64::from(lx) + w)
                .try_into()
                .map_err(|_| "Width exceeds DBU range")?,
            hy: (i64::from(ly) + h)
                .try_into()
                .map_err(|_| "Height exceeds DBU range")?,
        };
        Ok(PlannedMacroMove {
            name: view.name.clone(),
            rect,
            orient: self.orient,
            staged: view.staged
                && !core
                    .is_some_and(|c| rect_fits_inside(view.bbox, c) || rect_fits_inside(rect, c)),
            placement_status: None,
        })
    }
}

impl LoadedViewer {
    pub(super) fn show_macro_browser(&mut self, ui: &mut egui::Ui) {
        let Some(staging) = &self.macro_staging else {
            return;
        };
        let mut rows: Vec<_> = self
            .macro_review
            .placed_shape_ids
            .iter()
            .filter_map(|(name, id)| {
                let bbox = staging
                    .placed_edits
                    .get(name)
                    .map(|e| e.rect)
                    .or_else(|| self.db.find_shape(*id).map(|s| s.bbox))?;
                Some((
                    MacroTarget::Placed(name.clone()),
                    self.macro_review
                        .masters
                        .get(name)
                        .map_or("", String::as_str),
                    bbox,
                    staging.orient_of(name),
                ))
            })
            .collect();
        rows.extend(staging.staged.iter().map(|e| {
            (
                MacroTarget::Staged(e.name.clone()),
                e.master.as_str(),
                e.rect,
                e.orient,
            )
        }));
        let dbu = self.db.snapshot().manifest().dbu_per_micron;
        let size_unit = effective_coordinate_unit(CoordinateUnit::Micron, dbu).label();
        let scale = f64::from(dbu.unwrap_or(1).max(1));
        let browser = &mut self.macro_browser;
        ui.add(
            egui::TextEdit::singleline(&mut browser.query)
                .hint_text("Filter macros...")
                .desired_width(f32::INFINITY),
        );
        ui.horizontal_wrapped(|ui| {
            for (filter, label) in [
                (Filter::All, "All"),
                (Filter::Unplaced, "Unplaced"),
                (Filter::Issues, "Issues"),
                (Filter::Selected, "Selected"),
            ] {
                ui.selectable_value(&mut browser.filter, filter, label);
            }
        });
        let unplaced: Vec<_> = rows
            .iter()
            .filter(|(t, ..)| staging.status_of(t.name()) == PlacementStatus::Unplaced)
            .map(|r| r.0.clone())
            .collect();
        let mut selection = None;
        let mut zoom = false;
        ui.horizontal_wrapped(|ui| {
            if !unplaced.is_empty() && ui.small_button("Select Unplaced").clicked() {
                selection = Some((unplaced, SelectionMode::Replace));
                zoom = true;
            }
            if ui
                .add_enabled(
                    !staging.selection.is_empty(),
                    egui::Button::new("Zoom Selected").small(),
                )
                .clicked()
            {
                zoom = true;
            }
        });
        let query = browser.query.trim().to_lowercase();
        rows.retain(|(target, master, ..)| {
            browser.filter.matches(
                &query,
                target.name(),
                master,
                staging.status_of(target.name()) == PlacementStatus::Unplaced,
                self.macro_review.issue(target.name()),
                staging.selection.contains(target),
            )
        });
        let padding = egui::vec2(5., 3.);
        let row_height = 2. * padding.y
            + ui.text_style_height(&egui::TextStyle::Body)
                .max(ui.spacing().interact_size.y)
            + ui.text_style_height(&egui::TextStyle::Small)
            + ui.spacing().item_spacing.y;
        egui::ScrollArea::vertical()
            .id_salt("macro_inventory")
            .max_height(145.)
            .auto_shrink([false, true])
            .show_rows(ui, row_height, rows.len(), |ui, range| {
                ui.style_mut().interaction.selectable_labels = false;
                for (target, master, bbox, orient) in &rows[range] {
                    let name = target.name();
                    let unplaced = staging.status_of(name) == PlacementStatus::Unplaced;
                    let issue = self.macro_review.issue(name);
                    let selected = staging.selection.contains(target);
                    let (label, color) = if issue {
                        ("Overlap", egui::Color32::LIGHT_RED)
                    } else if unplaced {
                        ("Unplaced", egui::Color32::GOLD)
                    } else {
                        ("Placed", egui::Color32::LIGHT_GREEN)
                    };
                    let (rect, row) = ui.allocate_exact_size(
                        egui::vec2(ui.available_width(), row_height),
                        egui::Sense::click(),
                    );
                    let row = row.on_hover_text(name);
                    let visuals = ui.style().interact_selectable(&row, selected);
                    let stroke = if selected {
                        egui::Stroke::new(1., ecos_accent())
                    } else {
                        visuals.bg_stroke
                    };
                    ui.painter().rect(
                        rect,
                        4,
                        visuals.weak_bg_fill,
                        stroke,
                        egui::StrokeKind::Inside,
                    );
                    let mut content = ui.new_child(
                        egui::UiBuilder::new()
                            .max_rect(rect.shrink2(padding))
                            .layout(egui::Layout::top_down(egui::Align::Min)),
                    );
                    content.set_clip_rect(content.clip_rect().intersect(rect));
                    content.horizontal(|ui| {
                        ui.add(
                            egui::Label::new(egui::RichText::new(label).color(color))
                                .selectable(false),
                        );
                        ui.add(
                            egui::Label::new(egui::RichText::new(orient.as_str()).small())
                                .selectable(false),
                        );
                        ui.add(
                            egui::Label::new(egui::RichText::new(name).strong())
                                .truncate()
                                .selectable(false),
                        );
                    });
                    let details = format!(
                        "{master}   {:.3} × {:.3} {size_unit}",
                        (f64::from(bbox.hx) - f64::from(bbox.lx)) / scale,
                        (f64::from(bbox.hy) - f64::from(bbox.ly)) / scale,
                    );
                    content.add(
                        egui::Label::new(egui::RichText::new(details).small())
                            .truncate()
                            .selectable(false),
                    );
                    if row.clicked() {
                        let mode = ui.input(|i| {
                            SelectionMode::for_click(
                                i.modifiers.shift,
                                i.modifiers.command || i.modifiers.ctrl,
                            )
                        });
                        selection = Some((vec![target.clone()], mode));
                        zoom = true;
                    }
                }
            });
        if let Some((targets, mode)) = selection {
            apply_selection(
                &mut self.macro_staging.as_mut().unwrap().selection,
                targets,
                mode,
            );
            self.sync_primary_macro_selection(None);
        }
        if zoom {
            if let Some(bbox) = self.selected_macro_bounds() {
                self.pending_focus = Some(PendingFocus {
                    bbox,
                    select_shape_id: self.selected,
                    transition: FocusTransition::Animated,
                });
                ui.ctx().request_repaint();
            }
        }
    }

    fn selected_macro_bounds(&self) -> Option<Rect32> {
        self.macro_staging
            .as_ref()?
            .selected_placement_views(&self.db)
            .iter()
            .map(|v| v.bbox)
            .reduce(|mut a, b| {
                a.include(b);
                a
            })
    }

    pub(super) fn direct_geometry_editor(&mut self, ui: &mut egui::Ui) {
        let Some(staging) = &self.macro_staging else {
            return;
        };
        let idle = self.macro_edit_idle();
        let views = staging.selected_placement_views(&self.db);
        let [view] = views.as_slice() else {
            self.macro_browser.geometry = None;
            return;
        };
        let dbu = self.db.snapshot().manifest().dbu_per_micron;
        let active_unit = effective_coordinate_unit(self.coordinate_unit, dbu);
        let unit = active_unit.label();
        let scale = match active_unit {
            CoordinateUnit::Dbu => 1,
            CoordinateUnit::Micron => dbu.unwrap_or(1).max(1),
        };
        let source = GeometrySource {
            name: view.name.clone(),
            bbox: view.bbox,
            orient: view.orient,
            unit: active_unit,
            scale,
        };
        if self
            .macro_browser
            .geometry
            .as_ref()
            .is_none_or(|d| d.source != source)
        {
            self.macro_browser.geometry = Some(GeometryDraft::new(source));
        }
        let draft = self.macro_browser.geometry.as_mut().unwrap();
        ui.separator();
        ui.strong("Direct Geometry");
        let width = (f64::from(view.bbox.hx) - f64::from(view.bbox.lx)) / f64::from(scale);
        let height = (f64::from(view.bbox.hy) - f64::from(view.bbox.ly)) / f64::from(scale);
        ui.small(format!(
            "{width} × {height} {unit} · {}",
            staging.status_of(&view.name).as_str()
        ));
        let enter = ui
            .horizontal(|ui| {
                let mut submitted = false;
                for (label, value) in [("X", &mut draft.x), ("Y", &mut draft.y)] {
                    ui.label(label);
                    let response = ui.add(egui::TextEdit::singleline(value).desired_width(64.));
                    submitted |=
                        response.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
                }
                submitted
            })
            .inner;
        egui::ComboBox::from_label("Orientation")
            .selected_text(draft.orient.def_alias())
            .show_ui(ui, |ui| {
                for orient in MacroOrientation::ALL {
                    ui.selectable_value(&mut draft.orient, orient, orient.def_alias());
                }
            });
        let plan = draft.plan(view, staging.core_rect);
        let clicked = ui
            .add_enabled(idle && plan.is_ok(), egui::Button::new("Apply"))
            .clicked();
        match plan {
            Ok(item) if idle && (clicked || enter) => self.apply_macro_moves(vec![item], None),
            Err(message) => {
                ui.colored_label(egui::Color32::LIGHT_RED, message);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::macro_history::HistoryAction;

    #[test]
    fn inventory_combines_text_with_status_and_selection() {
        let matches = |f: Filter, q: &str| f.matches(q, "top/RamA", "SRAM128", true, false, true);
        assert!(
            matches(Filter::All, "rama")
                && matches(Filter::Unplaced, "128")
                && matches(Filter::Selected, "")
        );
        assert!(!matches(Filter::All, "dsp") && !matches(Filter::Issues, "ram"));
        assert!(Filter::Issues.matches("ram", "ram", "", false, true, false));
    }

    #[test]
    fn clicking_truncated_hierarchical_name_opens_geometry_editor() {
        let name = "i_croc_soc/i_croc/gen_sram_bank_0/u_sram_macro_1024x64_instance_0";
        let (dir, mut viewer) = super::super::render_tests::stacked_rect_viewer();
        let manifest = dir.join("staging.json");
        let staging = serde_json::json!({
            "schema": 1,
            "dieArea": {"lx": 0, "ly": 0, "hx": 500, "hy": 500},
            "macros": [{"name": name, "widthDbu": 30, "heightDbu": 10}]
        });
        fs::write(&manifest, staging.to_string()).unwrap();
        viewer.edit_enabled = true;
        viewer.macro_staging = MacroStagingState::load(&manifest, &viewer.db);
        click_inventory_name(&mut viewer, name);
        assert!(viewer
            .macro_staging
            .as_ref()
            .unwrap()
            .selection
            .contains(&MacroTarget::Staged(name.into())));
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }

    fn click_inventory_name(viewer: &mut LoadedViewer, name: &str) {
        let ctx = egui::Context::default();
        let mut draw = |events| {
            ctx.run(
                egui::RawInput {
                    screen_rect: Some(egui::Rect::from_min_size(
                        egui::Pos2::ZERO,
                        egui::vec2(276., 500.),
                    )),
                    events,
                    ..Default::default()
                },
                |ctx| {
                    egui::CentralPanel::default().show(ctx, |ui| {
                        viewer.show_macro_browser(ui);
                        viewer.direct_geometry_editor(ui);
                    });
                },
            )
        };
        let frame = draw(vec![]);
        let pos = frame
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                egui::Shape::Text(t) if t.galley.text() == name => {
                    assert!(t.galley.elided);
                    Some(t.visual_bounding_rect().intersect(s.clip_rect).center())
                }
                _ => None,
            })
            .expect("visible hierarchical macro name");
        let button = |pressed| egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: egui::Modifiers::NONE,
        };
        draw(vec![egui::Event::PointerMoved(pos)]);
        let hits = ctx.interaction_snapshot(|snapshot| snapshot.contains_pointer.clone());
        let click_targets = hits
            .iter()
            .filter_map(|&id| ctx.read_response(id))
            .filter(|response| response.sense.senses_click())
            .count();
        assert_eq!(
            click_targets, 1,
            "only the card should claim clicks on its name"
        );
        draw(vec![button(true)]);
        let frame = draw(vec![button(false)]);
        for label in ["X", "Y", "Orientation"] {
            assert!(
                frame.shapes.iter().any(|s| matches!(&s.shape,
                    egui::Shape::Text(t) if t.galley.text() == label
                )),
                "missing geometry control {label}"
            );
        }
    }

    #[test]
    fn placed_inventory_click_keeps_the_global_name_index_cold() {
        let name = "top/subsystem/memory/gen_sram_bank_0/u_sram_macro_1024x64_instance_0";
        let (dir, mut viewer) = super::super::render_tests::stacked_rect_viewer();
        // Isolate selection from unrelated renderer index prewarming at startup.
        let snapshot = dir.join("placed");
        fs::create_dir(&snapshot).unwrap();
        viewer.db = Arc::new(crate::app::tests::cell_snapshot(
            &snapshot,
            &[(name, "RAM", crate::cell_style::CellKind::Macro)],
        ));
        viewer.edit_enabled = true;
        viewer.macro_staging = MacroStagingState::snapshot_inventory(&viewer.db);
        let shape = viewer.db.find_shape(1).unwrap();
        let bbox = shape.bbox;
        assert!(viewer.select_macro_at(Point32 { x: 1, y: 1 }, SelectionMode::Replace, 0));
        assert_eq!(viewer.selected, Some(1));
        assert!(!viewer.select_macro_at(Point32 { x: -1, y: -1 }, SelectionMode::Replace, 0));
        assert_eq!(viewer.selected, None);
        // The canvas lookup populated the cache. Clear it to exercise the
        // independent handoff from the completed background inventory.
        let staging = viewer.macro_staging.as_ref().unwrap();
        assert_eq!(staging.placed_shape_ids.borrow_mut().remove(name), Some(1));

        let ctx = egui::Context::default();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while viewer.macro_review.placed_shape_ids.is_empty() {
            assert!(
                std::time::Instant::now() < deadline,
                "inventory did not load"
            );
            let _ = ctx.run(Default::default(), |ctx| {
                egui::CentralPanel::default().show(ctx, |ui| {
                    viewer.paint_macro_review(ui.painter(), bbox, ui.max_rect());
                });
            });
            std::thread::yield_now();
        }
        assert_eq!(
            viewer
                .macro_staging
                .as_ref()
                .unwrap()
                .placed_shape_ids
                .borrow()
                .get(name),
            Some(&1)
        );
        click_inventory_name(&mut viewer, name);
        let staging = viewer.macro_staging.as_ref().unwrap();
        let views = staging.selected_placement_views(&viewer.db);
        assert_eq!(views.len(), 1);
        assert_eq!(views[0].name, name);
        assert_eq!(views[0].bbox, bbox);
        assert_eq!(
            views[0].symmetry,
            crate::macro_orient::MasterSymmetry::parse("X")
        );
        assert_eq!(viewer.selected_macro_bounds(), Some(bbox));
        assert_eq!(viewer.selected, Some(1));
        assert_eq!(viewer.db.memory_stats().index_bytes.name_index_bytes, 0);
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn numeric_edit_of_off_die_selection_frames_and_replays_exact_pose() {
        let (dir, mut viewer) = super::super::render_tests::stacked_rect_viewer();
        let manifest = dir.join("staged.json");
        fs::write(&manifest,r#"{"schema":1,"dieArea":{"lx":0,"ly":0,"hx":500,"hy":500},"macros":[{"name":"ram","widthDbu":30,"heightDbu":10}]}"#).unwrap();
        viewer.edit_enabled = true;
        let mut staging = MacroStagingState::load(&manifest, &viewer.db).unwrap();
        staging.selection.insert(MacroTarget::Staged("ram".into()));
        let view = staging.selected_placement_views(&viewer.db).pop().unwrap();
        assert!(view.bbox.lx < 0);
        let core = staging.core_rect;
        viewer.macro_staging = Some(staging);
        assert_eq!(viewer.selected_macro_bounds(), Some(view.bbox));
        let mut draft = GeometryDraft::new(GeometrySource {
            name: view.name.clone(),
            bbox: view.bbox,
            orient: view.orient,
            unit: CoordinateUnit::Micron,
            scale: 2000,
        });
        assert_eq!(coordinate(&draft.x, 2000), Ok(view.bbox.lx));
        for invalid in ["", "x", "inf", "NaN", "1e30"] {
            draft.x = invalid.into();
            assert!(draft.plan(&view, core).is_err());
        }
        draft.x = "-0.1235".into();
        draft.y = "0.02".into();
        draft.orient = MacroOrientation::R90;
        let item = draft.plan(&view, core).unwrap();
        let expected = Rect32 {
            lx: -247,
            ly: 40,
            hx: -237,
            hy: 70,
        };
        assert_eq!(coordinate("-247", 1), Ok(expected.lx));
        assert_eq!(item.rect, expected);
        viewer.apply_macro_moves(vec![item], None);
        assert_eq!(viewer.selected_macro_bounds(), Some(expected));
        for (action, bbox, orient) in [
            (HistoryAction::Undo, view.bbox, view.orient),
            (HistoryAction::Redo, expected, draft.orient),
        ] {
            viewer.run_macro_history(action);
            assert_eq!(viewer.selected_macro_bounds(), Some(bbox));
            assert_eq!(
                viewer.macro_staging.as_ref().unwrap().staged[0].orient,
                orient
            );
        }
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }
}
