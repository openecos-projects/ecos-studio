use super::*;

use crate::macro_flylines::{FlylineKind, FlylineReview, MacroNets, Pose};
use crate::macro_history::HistoryAction;
use crate::macro_keepouts::{Halo, Keepouts};
use crate::macro_orient::MacroOrientation;
use crate::macro_staging::is_block_master;

#[derive(Default)]
pub(in crate::app) struct MacroReview {
    db: std::sync::Weak<ChipViewDb>,
    pending_review: Option<Receiver<MacroReview>>,
    pending_nets: Option<(BTreeSet<String>, Receiver<MacroNets>)>,
    placed: BTreeMap<String, Pose>,
    pub(super) masters: BTreeMap<String, String>,
    pub(super) placed_shape_ids: BTreeMap<String, ShapeId>,
    keepouts: Keepouts,
    selection: BTreeSet<String>,
    nets: MacroNets,
    evaluation: Option<ReviewEvaluation>,
}

struct ReviewEvaluation {
    waiting_for_nets: bool,
    live: BTreeMap<String, Pose>,
    baseline: BTreeMap<String, Pose>,
    placed: BTreeSet<String>,
    flylines: FlylineReview,
    overlaps: Vec<Rect32>,
    issues: BTreeSet<String>,
}

fn strict_overlap(a: Rect32, b: Rect32) -> bool {
    a.lx < b.hx && b.lx < a.hx && a.ly < b.hy && b.ly < a.hy
}

impl MacroReview {
    pub(super) fn issue(&self, name: &str) -> bool {
        self.evaluation
            .as_ref()
            .is_some_and(|e| e.issues.contains(name))
    }

    pub(super) fn issue_count(&self) -> usize {
        self.evaluation.as_ref().map_or(0, |e| e.issues.len())
    }

    fn poll_nets(&mut self, selection: &BTreeSet<String>) -> bool {
        let mut nets_updated = false;
        if let Some((requested, rx)) = &self.pending_nets {
            match rx.try_recv() {
                Ok(nets) => {
                    if requested == selection {
                        self.nets = nets;
                        self.selection = selection.clone();
                        nets_updated = true;
                    }
                    self.pending_nets = None;
                }
                Err(mpsc::TryRecvError::Empty) => {}
                Err(_) => self.pending_nets = None,
            }
        }
        nets_updated
    }

    fn load(db: &Arc<ChipViewDb>, orientations: BTreeMap<String, MacroOrientation>) -> Self {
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
        let primitives = (0..db.snapshot().shapes().len())
            .map(|index| PrimitiveRef::FlatShape(index))
            .chain(db.instanced_refs())
            .filter_map(|reference| db.resolve_primitive(reference));
        for primitive in primitives {
            let owner = &primitive.owner_ref;
            match Some(primitive.owner_type) {
                Some(OwnerType::Blockage) if primitive.layer_id == LAYOUT_GEOMETRY_LAYER => {
                    review.keepouts.blockages.push(primitive.bbox);
                }
                Some(OwnerType::InstanceBBox) => {
                    let Some(name) = db.primitive_name(&primitive) else {
                        continue;
                    };
                    let is_macro = orientations.contains_key(name)
                        || db
                            .snapshot()
                            .name_by_id(owner.name_id)
                            .and_then(OwnerLocalInfo::parse)
                            .is_some_and(|local| {
                                local
                                    .field("master")
                                    .is_some_and(|master| block_masters.contains(master))
                            });
                    if is_macro {
                        if let Some(master) = db
                            .snapshot()
                            .name_by_id(owner.name_id)
                            .and_then(OwnerLocalInfo::parse)
                            .and_then(|local| local.field("master").map(str::to_owned))
                        {
                            review.masters.insert(name.to_owned(), master);
                        }
                        review
                            .placed_shape_ids
                            .insert(name.to_owned(), primitive.shape_id);
                        review.placed.insert(
                            name.to_owned(),
                            Pose {
                                rect: primitive.bbox,
                                orient: orientations
                                    .get(name)
                                    .copied()
                                    .unwrap_or(MacroOrientation::R0),
                            },
                        );
                    }
                }
                Some(OwnerType::InstanceHalo) => {
                    if let Some(name) = db.primitive_name(&primitive) {
                        review.keepouts.halos.push(Halo {
                            name: name.to_owned(),
                            rect: primitive.bbox,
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
        let review = &mut self.macro_review;
        if !review.db.ptr_eq(&Arc::downgrade(&self.db)) {
            let mut orientations = staging.orient_by_name.clone();
            orientations.extend(
                staging
                    .placed_edits
                    .iter()
                    .map(|(name, edit)| (name.clone(), edit.snapshot_orient)),
            );
            let db = self.db.clone();
            let ctx = painter.ctx().clone();
            let (tx, rx) = mpsc::channel();
            *review = MacroReview {
                db: Arc::downgrade(&db),
                pending_review: Some(rx),
                ..Default::default()
            };
            thread::spawn(move || {
                let _ = tx.send(MacroReview::load(&db, orientations));
                ctx.request_repaint();
            });
        }
        if let Some(rx) = &review.pending_review {
            match rx.try_recv() {
                Ok(loaded) => {
                    staging
                        .placed_shape_ids
                        .borrow_mut()
                        .clone_from(&loaded.placed_shape_ids);
                    *review = loaded;
                }
                Err(mpsc::TryRecvError::Empty) => return,
                Err(_) => {
                    *review = Default::default();
                    return;
                }
            }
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
        let nets_updated = review.poll_nets(&selection);
        let selection_changed = selection != review.selection;
        if selection_changed && review.pending_nets.is_none() {
            let mut pin_poses = current;
            pin_poses.extend(
                review
                    .placed
                    .iter()
                    .map(|(name, pose)| (name.clone(), *pose)),
            );
            let db = self.db.clone();
            let staged = staging.staged.iter().map(|e| e.name.clone()).collect();
            let requested = selection.clone();
            let ctx = painter.ctx().clone();
            let (tx, rx) = mpsc::channel();
            review.pending_nets = Some((requested.clone(), rx));
            thread::spawn(move || {
                let _ = tx.send(MacroNets::load(&db, &staged, &requested, &pin_poses));
                ctx.request_repaint();
            });
        }
        if nets_updated
            || review.evaluation.as_ref().is_none_or(|last| {
                last.waiting_for_nets != selection_changed
                    || last.live != live
                    || last.baseline != baseline
                    || last.placed != placed
            })
        {
            let flylines = if selection_changed {
                Default::default()
            } else {
                review.nets.review(&review.selection, &live, &baseline)
            };
            let overlaps = review.keepouts.overlaps(
                live.iter().filter(|(name, _)| placed.contains(*name)),
                &live,
            );
            let mut issues = BTreeSet::new();
            let mut bodies: Vec<_> = live
                .iter()
                .filter(|(name, _)| placed.contains(*name))
                .collect();
            bodies.sort_unstable_by_key(|(_, p)| p.rect.lx);
            for (i, (name, pose)) in bodies.iter().enumerate() {
                if overlaps.iter().any(|r| strict_overlap(pose.rect, *r)) {
                    issues.insert((*name).clone());
                }
                for (other, b) in bodies[i + 1..]
                    .iter()
                    .take_while(|(_, p)| p.rect.lx < pose.rect.hx)
                {
                    if strict_overlap(pose.rect, b.rect) {
                        issues.insert((*name).clone());
                        issues.insert((*other).clone());
                    }
                }
            }
            review.evaluation = Some(ReviewEvaluation {
                waiting_for_nets: selection_changed,
                live,
                baseline,
                placed,
                flylines,
                overlaps,
                issues,
            });
            painter.ctx().request_repaint();
        }

        let review = &self.macro_review;
        let Some(evaluation) = &review.evaluation else {
            return;
        };
        if !self
            .object_visibility
            .instances
            .is_visible(crate::instance_visibility::InstanceClass::Macro)
        {
            return;
        }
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
                .and_then(|id| self.db.resolve_shape_id(*id))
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

#[test]
fn stale_flyline_results_do_not_replace_the_current_selection() {
    let (tx, rx) = mpsc::channel();
    let requested = BTreeSet::from(["old".to_owned()]);
    let current = BTreeSet::from(["new".to_owned()]);
    let mut review = MacroReview {
        pending_nets: Some((requested.clone(), rx)),
        ..Default::default()
    };
    assert!(!review.poll_nets(&current));
    assert!(review.pending_nets.is_some());
    tx.send(Default::default()).unwrap();
    assert!(!review.poll_nets(&current));
    assert!(review.pending_nets.is_none());
    assert!(review.selection.is_empty());
    let (tx, rx) = mpsc::channel();
    review.pending_nets = Some((current.clone(), rx));
    tx.send(Default::default()).unwrap();
    assert!(review.poll_nets(&current));
    assert_eq!(review.selection, current);
}
