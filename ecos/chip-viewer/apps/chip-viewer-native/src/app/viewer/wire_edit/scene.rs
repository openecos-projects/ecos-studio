use crate::app::viewer::*;
use crate::canvas_gpu3d::{pack_gpu_instance_3d, GpuShapeInstance3d, MAX_3D_INSTANCES};
use crate::wires::{OverlayVia, OverlayWire};
use chipgeom_reader::ViaMetadata;

fn rect([lx, ly, hx, hy]: [i32; 4]) -> Rect32 {
    Rect32 { lx, ly, hx, hy }
}

fn limited(value: i64) -> i32 {
    value.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

/// A via array is centered on its insertion point. Use the LEF cut-to-cut
/// spacing and individual lower/upper enclosures from the snapshot sidecar.
fn via_rects(via: &OverlayVia, rule: &ViaMetadata, mut emit: impl FnMut(&str, Rect32)) {
    let [x, y] = via.at.map(i64::from);
    let cols = i64::from(via.cols.max(1));
    let rows = i64::from(via.rows.max(1));
    let cut_w = i64::from(rule.cut_width.max(1));
    let cut_h = i64::from(rule.cut_height.max(1));
    let pitch_x = cut_w + i64::from(rule.cut_spacing_x.max(0));
    let pitch_y = cut_h + i64::from(rule.cut_spacing_y.max(0));
    let w = cut_w.saturating_add((cols - 1).saturating_mul(pitch_x));
    let h = cut_h.saturating_add((rows - 1).saturating_mul(pitch_y));
    let lx = x - w / 2;
    let ly = y - h / 2;
    let enclosure = |dx: i32, dy: i32| {
        let dx = i64::from(dx.max(0));
        let dy = i64::from(dy.max(0));
        rect(
            [
                lx - dx,
                ly - dy,
                lx.saturating_add(w).saturating_add(dx),
                ly.saturating_add(h).saturating_add(dy),
            ]
            .map(limited),
        )
    };
    emit(
        &rule.bottom_layer,
        enclosure(rule.enclosure_bottom_x, rule.enclosure_bottom_y),
    );
    emit(
        &rule.top_layer,
        enclosure(rule.enclosure_top_x, rule.enclosure_top_y),
    );
    // Bound work for large generated arrays. Their cut-plane envelope has the
    // same physical extent as the individual cuts.
    if rows.saturating_mul(cols) > 4096 {
        emit(&rule.cut_layer, enclosure(0, 0));
        return;
    }
    for row in 0..rows {
        for col in 0..cols {
            let left = lx + col * pitch_x;
            let bottom = ly + row * pitch_y;
            emit(
                &rule.cut_layer,
                rect([left, bottom, left + cut_w, bottom + cut_h].map(limited)),
            );
        }
    }
}

impl LoadedViewer {
    pub(in crate::app::viewer) fn sync_wire_suppression(&mut self) {
        if self.wire_scene_revision == self.wires.revision() {
            return;
        }
        self.wire_scene_revision = self.wires.revision();
        if self.special_paths.wire_shapes == self.wires.suppressed_shapes {
            return;
        }
        // The same immutable filter is captured by CPU requests, tile workers,
        // and 3D scene builds. Old workers can finish without publishing stale tiles.
        Arc::make_mut(&mut self.special_paths)
            .wire_shapes
            .clone_from(&self.wires.suppressed_shapes);
        self.geometry_epoch = self.geometry_epoch.wrapping_add(1);
        self.gpu_tile_worker
            .set_shape_filter(self.special_paths.clone());
        self.gpu_3d_worker.reset();
    }

    pub(super) fn for_via_rects(
        &self,
        via: &OverlayVia,
        mut emit: impl FnMut(&LayerUiState, Rect32),
    ) {
        let layer = |name: &str| self.layers.iter().find(|l| l.name == name);
        let mut paint = |name: &str, bounds| {
            if let Some(info) = layer(name).filter(|l| l.visible) {
                emit(info, bounds);
            }
        };
        let rules = self.db.via_metadata();
        if let Some(rule) = rules.iter().find(|rule| {
            !via.via_master.is_empty()
                && (rule.name == via.via_master || rule.master_name == via.via_master)
        }) {
            via_rects(via, rule, paint);
            return;
        }
        if let Some((from, to)) = layer(&via.from_layer).zip(layer(&via.to_layer)) {
            let (mut bottom, top) = if from.order <= to.order {
                (from, to)
            } else {
                (to, from)
            };
            while bottom.order < top.order {
                let next = self
                    .layers
                    .iter()
                    .filter(|l| {
                        l.order > bottom.order
                            && l.order <= top.order
                            && (l.layer_type.eq_ignore_ascii_case("routing") || l.name == top.name)
                    })
                    .min_by_key(|l| l.order)
                    .unwrap_or(top);
                if let Some(rule) = rules
                    .iter()
                    .filter(|rule| rule.bottom_layer == bottom.name && rule.top_layer == next.name)
                    .max_by_key(|rule| rule.is_default)
                {
                    via_rects(via, rule, &mut paint);
                } else {
                    paint(&bottom.name, rect(via.bbox()));
                    paint(&next.name, rect(via.bbox()));
                }
                bottom = next;
            }
            return;
        }
        paint(&via.from_layer, rect(via.bbox()));
        paint(&via.to_layer, rect(via.bbox()));
    }

    pub(super) fn wire_layer(&self, wire: &OverlayWire) -> Option<&LayerUiState> {
        let category = match self.db.editable_net_kind_for_name(&wire.net) {
            Some("ground") => DrawingCategory::PdnGround,
            Some("power") => DrawingCategory::PdnPower,
            Some("clock") => DrawingCategory::NetClock,
            Some("other") => DrawingCategory::NetOther,
            _ if wire.domain == "pdn" => DrawingCategory::PdnPower,
            _ => DrawingCategory::NetSignal,
        };
        if !self.object_visibility.is_category_visible(category) {
            return None;
        }
        self.layers
            .iter()
            .find(|l| l.visible && l.name == wire.layer)
    }

    fn for_wire_rects(&self, mut emit: impl FnMut(&LayerUiState, Rect32, bool)) {
        for wire in self.wires.overlay_wires.values() {
            if let Some(layer) = self.wire_layer(wire) {
                for bbox in wire.rects() {
                    emit(layer, rect(bbox), wire.status == "fixed");
                }
            }
        }
        if self.object_visibility.vias {
            for via in self.wires.overlay_vias.values() {
                self.for_via_rects(via, |layer, bbox| emit(layer, bbox, via.status == "fixed"));
            }
        }
    }

    pub(in crate::app::viewer) fn paint_wire_overlays(
        &self,
        painter: &egui::Painter,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        let screen = |bounds| world_to_screen_rect(bounds, world, canvas, self.zoom, self.pan);
        self.for_wire_rects(|layer, bounds, fixed| {
            let r = screen(bounds);
            if r.intersects(canvas) {
                let [red, green, blue, _] = layer.style.rgba;
                let color = egui::Color32::from_rgba_unmultiplied(red, green, blue, 200);
                painter.rect_filled(r, 0., color);
                painter.rect_stroke(
                    r,
                    0.,
                    egui::Stroke::new(
                        if fixed { 1.5 } else { 0.75 },
                        color.lerp_to_gamma(egui::Color32::WHITE, 0.6),
                    ),
                    egui::StrokeKind::Inside,
                );
            }
        });
        for warning in self.wires.local_shorts(Some(&self.db)) {
            painter.rect_stroke(
                screen(rect(warning.bbox)),
                0.,
                egui::Stroke::new(2., ecos_warning()),
                egui::StrokeKind::Outside,
            );
        }
    }

    pub(super) fn paint_wire_via_preview(
        &self,
        via: &OverlayVia,
        painter: &egui::Painter,
        world: Rect32,
        canvas: egui::Rect,
    ) {
        self.for_via_rects(via, |layer, bounds| {
            let r = world_to_screen_rect(bounds, world, canvas, self.zoom, self.pan);
            let [red, green, blue, _] = layer.style.rgba;
            painter.rect_filled(
                r,
                0.,
                egui::Color32::from_rgba_unmultiplied(red, green, blue, 100),
            );
            painter.rect_stroke(
                r,
                0.,
                egui::Stroke::new(1., egui::Color32::WHITE),
                egui::StrokeKind::Inside,
            );
        });
    }

    pub(in crate::app) fn append_wire_overlay_3d(&self, instances: &mut Vec<GpuShapeInstance3d>) {
        self.for_wire_rects(|layer, bounds, _fixed| {
            if instances.len() >= MAX_3D_INSTANCES {
                return;
            }
            if let Some(band) = self.layer_stack.band(layer.layer_id) {
                let role = LayerRole::from_metadata(&layer.name, &layer.layer_type);
                instances.extend(pack_gpu_instance_3d(
                    ShapeGeometry::Rect(bounds),
                    layer.style,
                    role,
                    band.z0,
                    band.z1,
                    0,
                ));
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_and_undoing_snapshot_wire_updates_base_and_overlay_independently() {
        use crate::app::viewer::render_tests::stacked_rect_viewer;
        use crate::wires::{OverlayWire, Target};
        let (dir, mut viewer) = stacked_rect_viewer();
        viewer.object_visibility.set_all_visible(true);
        let layer = viewer.layers[0].name.clone();
        let original = OverlayWire {
            domain: "net".into(),
            net: "data".into(),
            layer: layer.clone(),
            status: "routed".into(),
            width: 10,
            points: vec![[0, 5], [100, 5]],
        };
        let id = viewer.wires.track_wire(
            Target {
                shape_id: 1,
                net: "data".into(),
                layer,
                bbox: [0, 0, 100, 100],
            },
            original.clone(),
        );
        viewer.wires.edit_wire(
            id,
            OverlayWire {
                points: vec![[0, 55], [100, 55]],
                ..original
            },
        );
        viewer.sync_wire_suppression();
        let shape = viewer.db.find_shape(1).unwrap();
        assert!(viewer.special_paths.suppressed(&viewer.db, shape));
        let mut boxes = vec![];
        viewer.for_wire_rects(|_, bounds, _| boxes.push(bounds));
        // Regular route segments extend half a width past both endpoints.
        assert_eq!(boxes, [rect([-5, 50, 105, 60])]);
        let mut instances = vec![];
        viewer.append_wire_overlay_3d(&mut instances);
        assert_eq!(instances.len(), 1);
        assert_eq!(
            (instances[0].rect_dbu, instances[0].z0, instances[0].z1),
            ([-5, 50, 105, 60], 0., 40.)
        );
        viewer.wires.undo();
        viewer.sync_wire_suppression();
        assert!(!viewer
            .special_paths
            .suppressed(&viewer.db, viewer.db.find_shape(1).unwrap()));
        let mut instances = vec![];
        viewer.append_wire_overlay_3d(&mut instances);
        assert!(instances.is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn two_by_three_array_uses_dbu_spacing_and_asymmetric_enclosures() {
        let via = OverlayVia {
            at: [10, 20],
            rows: 2,
            cols: 3,
            ..Default::default()
        };
        let rule = ViaMetadata {
            bottom_layer: "M3".into(),
            top_layer: "M4".into(),
            cut_layer: "V34".into(),
            cut_width: 4,
            cut_height: 3,
            cut_spacing_x: 2,
            cut_spacing_y: 5,
            enclosure_bottom_x: 1,
            enclosure_bottom_y: 2,
            enclosure_top_x: 3,
            enclosure_top_y: 1,
            ..Default::default()
        };
        let mut boxes = Vec::new();
        via_rects(&via, &rule, |layer, bounds| {
            boxes.push((layer.to_owned(), bounds));
        });
        assert_eq!(
            boxes,
            [
                ("M3".to_owned(), rect([1, 13, 19, 28])),
                ("M4".to_owned(), rect([-1, 14, 21, 27])),
                ("V34".to_owned(), rect([2, 15, 6, 18])),
                ("V34".to_owned(), rect([8, 15, 12, 18])),
                ("V34".to_owned(), rect([14, 15, 18, 18])),
                ("V34".to_owned(), rect([2, 23, 6, 26])),
                ("V34".to_owned(), rect([8, 23, 12, 26])),
                ("V34".to_owned(), rect([14, 23, 18, 26])),
            ]
        );
    }
}
