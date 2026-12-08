use super::*;

use crate::macro_flylines::{FlylineKind, FlylineReview, MacroNets, Pose};
use crate::macro_history::HistoryAction;
use crate::macro_keepouts::{Halo, Keepouts};
use crate::macro_orient::MacroOrientation;
use crate::macro_staging::is_block_master;

#[derive(Default)]
pub(in crate::app) struct MacroReview {
    db: std::sync::Weak<ChipViewDb>,
    placed: BTreeMap<String, Pose>,
    placed_shape_ids: BTreeMap<String, ShapeId>,
    keepouts: Keepouts,
    selection: BTreeSet<String>,
    nets: MacroNets,
    evaluation: Option<ReviewEvaluation>,
}

struct ReviewEvaluation {
    live: BTreeMap<String, Pose>,
    baseline: BTreeMap<String, Pose>,
    placed: BTreeSet<String>,
    flylines: FlylineReview,
    overlaps: Vec<Rect32>,
}

impl MacroReview {
    fn load(db: &Arc<ChipViewDb>, staging: &MacroStagingState) -> Self {
        let mut review = Self {
            db: Arc::downgrade(db),
            ..Self::default()
        };
        let block_masters = db
            .master_metadata()
            .iter()
            .filter(|master| is_block_master(master))
            .map(|master| master.name.as_str())
            .collect::<BTreeSet<_>>();
        for shape in db.snapshot().shapes() {
            if shape.state != ShapeState::Alive as u8 {
                continue;
            }
            let Some(owner) = db.owner_for_shape(shape) else {
                continue;
            };
            match OwnerType::from_raw(owner.owner_type) {
                Some(OwnerType::Blockage) if shape.layer_id == LAYOUT_GEOMETRY_LAYER => {
                    review.keepouts.blockages.push(shape.bbox);
                }
                Some(OwnerType::InstanceBBox) => {
                    let Some(name) = db.owner_name(owner) else {
                        continue;
                    };
                    let is_macro = staging.orient_by_name.contains_key(name)
                        || db
                            .owner_local_name(owner)
                            .and_then(chip_view_db::OwnerLocalInfo::parse)
                            .is_some_and(|local| {
                                local
                                    .field("master")
                                    .is_some_and(|master| block_masters.contains(master))
                            });
                    if is_macro {
                        review.placed_shape_ids.insert(name.to_owned(), shape.id);
                        review.placed.insert(
                            name.to_owned(),
                            Pose {
                                rect: shape.bbox,
                                orient: staging.placed_edits.get(name).map_or_else(
                                    || staging.orient_of(name),
                                    |edit| edit.snapshot_orient,
                                ),
                            },
                        );
                    }
                }
                Some(OwnerType::InstanceHalo) => {
                    if let Some(name) = db.owner_name(owner) {
                        review.keepouts.halos.push(Halo {
                            name: name.to_owned(),
                            rect: shape.bbox,
                            pose: None,
                        });
                    }
                }
                _ => {}
            }
        }
        for halo in &mut review.keepouts.halos {
            halo.pose = review.placed.get(&halo.name).copied();
        }
        review
    }
}

impl LoadedViewer {
    pub(super) fn paint_macro_review(
        &mut self,
        painter: &egui::Painter,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        let Some(staging) = self.macro_staging.as_ref().filter(|_| self.edit_enabled) else {
            return;
        };
        if !self
            .object_visibility
            .instances
            .is_visible(crate::instance_visibility::InstanceClass::Macro)
        {
            return;
        }
        let review = &mut self.macro_review;
        if !review.db.ptr_eq(&Arc::downgrade(&self.db)) {
            *review = MacroReview::load(&self.db, staging);
        }

        let mut current = review.placed.clone();
        for name in staging.orient_by_name.keys() {
            if let Some(pose) = current.get_mut(name) {
                pose.orient = staging.orient_of(name);
                if let Some(edit) = staging.placed_edits.get(name) {
                    pose.rect = edit.rect;
                }
            }
        }
        let mut placed = current.keys().cloned().collect::<BTreeSet<_>>();
        for entry in &staging.staged {
            current.insert(
                entry.name.clone(),
                Pose {
                    rect: entry.rect,
                    orient: entry.orient,
                },
            );
            if staging.status_of(&entry.name) != PlacementStatus::Unplaced {
                placed.insert(entry.name.clone());
            }
        }

        let mut selection = staging
            .selection
            .iter()
            .map(|target| target.name().to_owned())
            .collect::<BTreeSet<_>>();
        let mut live = current.clone();
        let mut preview = |name: &str, rect, orient| {
            if current.contains_key(name) {
                selection.insert(name.to_owned());
                live.insert(name.to_owned(), Pose { rect, orient });
                placed.insert(name.to_owned());
            }
        };
        let dragging =
            match self.macro_interaction.as_ref() {
                Some(MacroCanvasInteraction::GroupDrag(drag)) => {
                    for item in drag.preview() {
                        preview(&item.name, item.rect, item.orient);
                    }
                    true
                }
                Some(MacroCanvasInteraction::Marquee(_)) | None => {
                    if let Some((draft, name, orient)) = self.draft.as_ref().and_then(|draft| {
                        Some((draft, draft.instance_name.as_ref()?, draft.orient?))
                    }) {
                        preview(name, draft.requested_bbox, orient);
                        true
                    } else {
                        false
                    }
                }
            };
        let mut baseline = current.clone();
        if !dragging {
            if let Some(pending) = &self.pending_macro_history {
                for item in &pending.preview {
                    preview(&item.name, item.rect, item.orient);
                }
                for item in &pending.preview {
                    if item.placement_status == Some(PlacementStatus::Unplaced) {
                        placed.remove(&item.name);
                    }
                }
                restore_baseline(&mut baseline, &pending.before);
            } else if let Some(change) = self.macro_history.peek(HistoryAction::Undo) {
                restore_baseline(&mut baseline, &change.before);
            }
        }
        let selection_changed = selection != review.selection;
        if selection_changed {
            let mut pin_poses = current;
            pin_poses.extend(
                review
                    .placed
                    .iter()
                    .map(|(name, pose)| (name.clone(), *pose)),
            );
            review.nets = MacroNets::load(&self.db, staging, &selection, &pin_poses);
            review.selection = selection;
        }
        if selection_changed
            || review.evaluation.as_ref().is_none_or(|last| {
                last.live != live || last.baseline != baseline || last.placed != placed
            })
        {
            let flylines = review.nets.review(&review.selection, &live, &baseline);
            let overlaps = review.keepouts.overlaps(
                live.iter().filter(|(name, _)| placed.contains(*name)),
                &live,
            );
            review.evaluation = Some(ReviewEvaluation {
                live,
                baseline,
                placed,
                flylines,
                overlaps,
            });
            painter.ctx().request_repaint();
        }

        let review = &self.macro_review;
        let Some(evaluation) = &review.evaluation else {
            return;
        };
        let screen_rect = |rect| world_to_screen_rect(rect, world, canvas, self.zoom, self.pan);
        if let Some(pending) = &self.pending_macro_history {
            for item in &pending.preview {
                let rect = screen_rect(item.rect);
                if rect.is_positive() && rect.intersects(canvas) {
                    painter.rect_stroke(
                        rect,
                        0.0,
                        egui::Stroke::new(1.5, ecos_accent()),
                        egui::StrokeKind::Inside,
                    );
                }
            }
        }
        for rect in &evaluation.overlaps {
            let rect = screen_rect(*rect);
            if rect.intersects(canvas) {
                let warning = egui::Color32::from_rgb(255, 156, 38);
                painter.rect_filled(rect, 0.0, warning.gamma_multiply(0.25));
                painter.rect_stroke(
                    rect,
                    0.0,
                    egui::Stroke::new(1.5, warning),
                    egui::StrokeKind::Inside,
                );
            }
        }
        for (name, pose) in &evaluation.live {
            if review
                .placed_shape_ids
                .get(name)
                .and_then(|id| self.db.find_shape(*id))
                .is_some_and(|shape| !self.shape_is_visible(shape))
            {
                continue;
            }
            paint_pin_one(painter, screen_rect(pose.rect), pose.orient);
        }
        for line in &evaluation.flylines.lines {
            let project = |[x, y]: [f64; 2]| {
                world_to_screen_point(
                    Point32 {
                        x: x.round() as i32,
                        y: y.round() as i32,
                    },
                    world,
                    canvas,
                    self.zoom,
                    self.pan,
                )
            };
            let points = [project(line.from), project(line.to)];
            let color = match line.kind {
                FlylineKind::Macro => egui::Color32::from_rgb(88, 221, 255),
                FlylineKind::Io => egui::Color32::from_rgb(232, 147, 255),
            };
            painter.line_segment(
                points,
                egui::Stroke::new(2.5, egui::Color32::from_black_alpha(145)),
            );
            painter.line_segment(points, egui::Stroke::new(1.2, color));
        }
    }

    pub(super) fn macro_review_status(&self, ui: &mut egui::Ui) {
        let Some(review) = self.macro_review.evaluation.as_ref() else {
            return;
        };
        let metrics = &review.flylines;
        if metrics.measured_nets > 0 {
            let distance = |value: f64| {
                format_distance_i64(
                    value.round() as i64,
                    self.coordinate_unit,
                    self.db.snapshot().manifest().dbu_per_micron,
                )
            };
            let hpwl = distance(metrics.hpwl);
            let delta_dbu = metrics.delta.round();
            let delta = distance(delta_dbu);
            let sign = if delta_dbu > 0.0 { "+" } else { "" };
            let color = if delta_dbu < 0.0 {
                egui::Color32::from_rgb(76, 190, 116)
            } else if delta_dbu > 0.0 {
                egui::Color32::from_rgb(248, 113, 113)
            } else {
                ecos_text_secondary()
            };
            ui.horizontal_wrapped(|ui| {
                ui.label(format!("HPWL {hpwl}")).on_hover_text("Estimated HPWL of nets connected to the selected macros. Missing pin geometry uses instance centers when available.");
                ui.colored_label(color, format!("ΔHPWL {sign}{delta}"));
            });
        }
        if !review.overlaps.is_empty() {
            let count = review.overlaps.len();
            ui.colored_label(ecos_warning(), format!("{count} halo / blockage overlaps"));
        }
    }
}

fn restore_baseline(
    baseline: &mut BTreeMap<String, Pose>,
    previous: &crate::macro_history::PlacementSnapshot,
) {
    for (name, item) in previous {
        if let Some(pose) = baseline.get_mut(name) {
            *pose = Pose {
                rect: item.rect,
                orient: item.orient,
            };
        }
    }
}

fn paint_pin_one(painter: &egui::Painter, rect: egui::Rect, orient: MacroOrientation) {
    let size = (rect.width().min(rect.height()) * 0.3).min(11.0);
    if size < 2.0 || !rect.intersects(painter.clip_rect()) {
        return;
    }
    let [x, y] = orient.pin_one_corner();
    let x_dir = -x.signum() as f32;
    let y_dir = y.signum() as f32;
    let corner = egui::pos2(
        rect.center().x + x as f32 * rect.width(),
        rect.center().y - y as f32 * rect.height(),
    ) + egui::vec2(x_dir, y_dir);
    // Unequal master-space legs distinguish orientations that share a corner.
    let leg = |axis, length| {
        let [x, y] = orient.orient_point(axis);
        egui::vec2(x as f32, -y as f32) * length
    };
    painter.add(egui::Shape::convex_polygon(
        vec![
            corner,
            corner + leg([1.0, 0.0], size),
            corner + leg([0.0, 1.0], size * 0.6),
        ],
        egui::Color32::from_rgb(255, 225, 129),
        egui::Stroke::new(1.0, egui::Color32::from_rgb(42, 31, 9)),
    ));
}
