use super::*;

#[derive(Default)]
pub(in crate::app) struct NetSelection {
    pub(super) highlighted: BTreeSet<ShapeId>,
    pub(super) generation: u64,
    pub(super) instances: Option<(u64, Arc<Vec<crate::canvas_gpu::GpuShapeInstance>>)>,
    active_net: Option<String>,
    trace: Option<NetTrace>,
    endpoint_filter: String,
    dim_background_on_highlight: bool,
    flylines: BTreeMap<String, bool>,
    flyline_override_epoch: u64,
}

impl NetSelection {
    pub(in crate::app) fn flyline_overrides(&self) -> &BTreeMap<String, bool> {
        &self.flylines
    }

    pub(in crate::app) fn flyline_override_epoch(&self) -> u64 {
        self.flyline_override_epoch
    }

    pub(in crate::app) fn set_flyline_override(&mut self, net: &str, shown: bool) {
        if self.flylines.get(net) != Some(&shown) {
            self.flylines.insert(net.to_owned(), shown);
            self.flyline_override_epoch += 1;
        }
    }

    pub(super) fn clear_highlight(&mut self) {
        self.active_net = None;
        self.trace = None;
        self.highlighted.clear();
    }

    pub(in crate::app) fn clear(&mut self) {
        self.clear_highlight();
        if !self.flylines.is_empty() {
            self.flylines.clear();
            self.flyline_override_epoch += 1;
        }
    }
}

impl LoadedViewer {
    pub(in crate::app) fn highlight_dim_factor(&self) -> f32 {
        if self.net_selection.dim_background_on_highlight && !self.highlighted.is_empty() {
            0.22
        } else {
            1.0
        }
    }

    pub(super) fn dim_control(&mut self, ui: &mut egui::Ui) {
        if self.view_mode == ViewMode::TwoD && !self.highlighted.is_empty() {
            ui.toggle_value(
                &mut self.net_selection.dim_background_on_highlight,
                "Dim others",
            );
        }
    }

    pub(in crate::app) fn highlight_net(&mut self, net: &str) {
        self.ensure_trace(net);
        self.net_selection.active_net = Some(net.to_owned());
        self.net_selection.highlighted = self.net_selection.trace.as_ref().unwrap().ids.clone();
        self.rebuild_highlights();
    }

    fn ensure_trace(&mut self, net: &str) {
        if self
            .net_selection
            .trace
            .as_ref()
            .is_none_or(|t| t.name != net || t.epoch != self.geometry_epoch)
        {
            self.net_selection.trace = Some(NetTrace::load(self, net));
            self.net_selection.endpoint_filter.clear();
        }
    }

    pub(super) fn active_trace(&mut self, ui: &mut egui::Ui) {
        self.dim_control(ui);
        if let Some(net) = self.net_selection.active_net.clone() {
            if ui.small_button("Clear highlight").clicked() {
                self.net_selection.clear_highlight();
                self.rebuild_highlights();
            } else {
                self.trace_card(ui, &net);
            }
        }
    }

    fn trace_card(&mut self, ui: &mut egui::Ui, net: &str) {
        self.ensure_trace(net);
        let trace = self.net_selection.trace.as_mut().unwrap();
        ui.strong(net);
        let length = match self
            .db
            .snapshot()
            .manifest()
            .dbu_per_micron
            .filter(|&n| n > 0)
        {
            Some(scale) => format!("{:.2} µm", trace.length / f64::from(scale)),
            None => format!("{:.1} DBU", trace.length),
        };
        ui.small(format!(
            "{length} · {} segments · {} vias · {} endpoints",
            trace.segments,
            trace.vias,
            trace.endpoints.len()
        ));
        ui.small(&trace.layer_text);
        if ui.small_button("Zoom to Net").clicked() {
            self.pending_focus = trace.bounds.map(|bbox| PendingFocus {
                bbox,
                select_shape_id: self.selected,
                transition: FocusTransition::AnimatedWithHistory,
            });
        }
        ui.collapsing("Endpoints", |ui| {
            ui.add(
                egui::TextEdit::singleline(&mut self.net_selection.endpoint_filter)
                    .hint_text("Filter pins"),
            );
            let filter = &self.net_selection.endpoint_filter;
            if trace.last_filter.as_ref() != Some(filter) {
                let needle = filter.to_lowercase();
                trace.matches = trace
                    .endpoints
                    .iter()
                    .enumerate()
                    .filter(|(_, (label, _))| {
                        needle.is_empty() || label.to_lowercase().contains(&needle)
                    })
                    .map(|(i, _)| i)
                    .take(101)
                    .collect();
                trace.last_filter = Some(filter.clone());
            }
            egui::ScrollArea::vertical()
                .id_salt("net-endpoints")
                .max_height(180.0)
                .show(ui, |ui| {
                    for (count, &index) in trace.matches.iter().enumerate() {
                        let (label, id) = &trace.endpoints[index];
                        if count == 100 {
                            ui.small("Filter to see more endpoints");
                            break;
                        }
                        if ui
                            .add_enabled(id.is_some(), egui::Button::new(label).small())
                            .clicked()
                        {
                            self.pending_focus =
                                id.and_then(|id| self.db.find_shape(id)).map(|shape| {
                                    PendingFocus {
                                        bbox: shape.bbox,
                                        select_shape_id: Some(shape.id),
                                        transition: FocusTransition::AnimatedWithHistory,
                                    }
                                });
                        }
                    }
                });
        });
    }

    pub(super) fn selection_coordinates(&self, ui: &mut egui::Ui, shape: &ShapeRecord) {
        let id = shape.layer_id;
        if let Some(layer) = self.layers.iter().find(|layer| layer.layer_id == id) {
            let name = &layer.name;
            info_panel_label(ui, format!("Layer {name} ({id})"));
        } else {
            info_panel_label(ui, format!("Layer {id}"));
        }
        let scale = self.db.snapshot().manifest().dbu_per_micron;
        let unit = effective_coordinate_unit(self.coordinate_unit, scale);
        let bbox = shape.bbox;
        let [lx, ly, hx, hy] = [bbox.lx, bbox.ly, bbox.hx, bbox.hy].map(|value| match unit {
            CoordinateUnit::Dbu => value.to_string(),
            CoordinateUnit::Micron => format_micron(value, scale),
        });
        info_panel_label(
            ui,
            format!("BBox ({lx}, {ly}) – ({hx}, {hy}) {}", unit.label()),
        );
    }

    pub(super) fn selection_net_controls(&mut self, ui: &mut egui::Ui, nets: BTreeSet<String>) {
        if let Some(net) = nets
            .first()
            .filter(|_| nets.len() == 1 && self.net_selection.active_net.is_none())
        {
            self.trace_card(ui, net);
        }
        let mut highlight = None;
        for net in nets.iter().take(1) {
            if nets.len() == 1 {
                highlight = self.net_controls(ui, net).then(|| net.clone());
            } else {
                ui.menu_button("Connected nets", |ui| {
                    egui::ScrollArea::vertical()
                        .max_height(220.0)
                        .show(ui, |ui| {
                            for net in &nets {
                                ui.push_id(net, |ui| {
                                    ui.label(net);
                                    if self.net_controls(ui, net) {
                                        highlight = Some(net.clone());
                                        ui.close_menu();
                                    }
                                });
                            }
                        });
                });
            }
        }
        if let Some(net) = highlight {
            self.highlight_net(&net);
        }
    }

    fn net_controls(&mut self, ui: &mut egui::Ui, net: &str) -> bool {
        let mut highlight = false;
        ui.horizontal_wrapped(|ui| {
            highlight = ui
                .small_button("Highlight Net")
                .on_hover_text(net)
                .clicked();
            if let Some(guide) = self
                .unrouted_net_guides
                .get()
                .and_then(|guides| guides.iter().find(|guide| guide.net_name == net))
            {
                let mut shown = self
                    .net_selection
                    .flylines
                    .get(net)
                    .copied()
                    .unwrap_or_else(|| {
                        self.object_visibility
                            .is_category_visible(net_kind_drawing_category(Some(&guide.net_kind)))
                    });
                if ui
                    .checkbox(&mut shown, "Toggle Flylines")
                    .on_hover_text(net)
                    .changed()
                {
                    self.net_selection.set_flyline_override(net, shown);
                }
            }
        });
        highlight
    }
}

#[derive(Default)]
struct NetTrace {
    name: String,
    epoch: u64,
    ids: BTreeSet<ShapeId>,
    bounds: Option<Rect32>,
    segments: usize,
    vias: usize,
    length: f64,
    layer_counts: BTreeMap<LayerId, usize>,
    layer_text: String,
    endpoints: Vec<(String, Option<ShapeId>)>,
    last_filter: Option<String>,
    matches: Vec<usize>,
}

impl NetTrace {
    fn include(&mut self, layer: LayerId, rect: Rect32) {
        *self.layer_counts.entry(layer).or_default() += 1;
        self.bounds.get_or_insert(rect).include(rect);
    }

    fn add_route(&mut self, geometry: ShapeGeometry, via: bool) {
        if via {
            self.vias += 1;
            return;
        }
        self.segments += 1;
        self.length += match geometry {
            ShapeGeometry::Line(line) => (f64::from(line.end.x) - f64::from(line.begin.x))
                .hypot(f64::from(line.end.y) - f64::from(line.begin.y)),
            ShapeGeometry::Rect(r) => {
                (f64::from(r.hx) - f64::from(r.lx)).max(f64::from(r.hy) - f64::from(r.ly))
            }
            ShapeGeometry::Point(_) => 0.0,
        };
    }

    fn load(viewer: &LoadedViewer, net: &str) -> Self {
        let db = &viewer.db;
        let mut trace = Self {
            name: net.to_owned(),
            epoch: viewer.geometry_epoch,
            ..Default::default()
        };
        for id in db.query_owner_name_for_owner_types(
            net,
            &[
                OwnerType::NetWireSegment,
                OwnerType::SpecialWireSegment,
                OwnerType::Via,
            ],
        ) {
            if let Some(shape) = db.find_shape(id).filter(|_| trace.ids.insert(id)) {
                trace.add_route(
                    db.shape_geometry(shape),
                    db.owner_for_shape(shape)
                        .is_some_and(|o| o.owner_type == OwnerType::Via as u8),
                );
            }
        }
        for ep in db.connectivity_for_net(net) {
            let instance = if ep.endpoint_type.eq_ignore_ascii_case("io") {
                ""
            } else {
                &ep.instance_name
            };
            let pins = db.query_endpoint_pin_name(instance, &ep.pin_name);
            let role = if ep.instance_name.is_empty() || ep.endpoint_type.eq_ignore_ascii_case("io")
            {
                "IO/Port"
            } else if ep.pin_direction.eq_ignore_ascii_case("INOUT") {
                "IO"
            } else if ep.pin_direction.eq_ignore_ascii_case("OUTPUT") {
                "Driver"
            } else if ep.pin_direction.eq_ignore_ascii_case("INPUT") {
                "Sink"
            } else {
                "Pin"
            };
            trace.endpoints.push((
                format!("{role}  {} {}", ep.instance_name, ep.pin_name),
                pins.first().copied(),
            ));
            trace.ids.extend(pins);
        }
        trace.endpoints.sort_unstable();
        let ids = std::mem::take(&mut trace.ids);
        for id in &ids {
            if let Some(shape) = db.find_shape(*id) {
                trace.include(shape.layer_id, shape.bbox);
            }
        }
        trace.ids = ids;
        trace.layer_text = trace
            .layer_counts
            .iter()
            .map(|(&id, count)| {
                let name = viewer
                    .layers
                    .iter()
                    .find(|l| l.layer_id == id)
                    .map_or_else(|| id.to_string(), |l| l.name.clone());
                format!("{name} {count}")
            })
            .collect::<Vec<_>>()
            .join(" · ");
        trace
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routed_lengths_layers_vias_and_focus_bounds() {
        let mut trace = NetTrace::default();
        let wire = Rect32 {
            lx: -10,
            ly: 0,
            hx: 10,
            hy: 2,
        };
        let via = Rect32 {
            lx: 8,
            ly: -2,
            hx: 12,
            hy: 2,
        };
        let diagonal = chipgeom_format::LinePayload {
            begin: Point32 { x: 10, y: 0 },
            end: Point32 { x: 13, y: 4 },
            ..Default::default()
        };
        for (id, geometry, bbox, is_via) in [
            (1, ShapeGeometry::Rect(wire), wire, false),
            (2, ShapeGeometry::Rect(via), via, true),
            (
                1,
                ShapeGeometry::Line(diagonal),
                Rect32 {
                    lx: 10,
                    ly: 0,
                    hx: 13,
                    hy: 4,
                },
                false,
            ),
        ] {
            trace.include(id, bbox);
            trace.add_route(geometry, is_via);
        }
        assert_eq!((trace.segments, trace.vias, trace.length), (2, 1, 25.0));
        assert_eq!(trace.layer_counts, BTreeMap::from([(1, 2), (2, 1)]));
        assert_eq!(
            trace.bounds,
            Some(Rect32 {
                lx: -10,
                ly: -2,
                hx: 13,
                hy: 4
            })
        );
    }

    #[test]
    fn highlights_reuse_instances_across_frames_and_dim_only_active_selections() {
        let (dir, mut viewer) = super::super::render_tests::stacked_rect_viewer();
        viewer.gpu_canvas = Some(crate::canvas_gpu::GpuCanvasState {
            enabled: true,
            failed: false,
            target_format: wgpu::TextureFormat::Bgra8Unorm,
        });
        let world = viewer.stats.bbox.unwrap();
        let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(400., 300.));
        let ctx = egui::Context::default();
        viewer.net_selection.dim_background_on_highlight = true;
        assert_eq!(viewer.highlight_dim_factor(), 1.0);
        viewer.net_selection.highlighted.insert(1);
        viewer.rebuild_highlights();
        let paint = |v: &mut LoadedViewer| {
            let _ = ctx.run(Default::default(), |ctx| {
                v.paint_gpu_highlights(
                    &ctx.layer_painter(egui::LayerId::background()),
                    canvas,
                    world,
                );
            });
            v.net_selection.instances.as_ref().unwrap().1.clone()
        };
        let buf = paint(&mut viewer);
        assert_eq!(buf.len(), 1);
        assert_eq!(
            f32::from_bits(
                viewer
                    .gpu_canvas_uniform(world, canvas, 1., false, [0; 4])
                    .reserved[0]
            ),
            0.22
        );
        viewer.zoom = 8.;
        viewer.net_selection.dim_background_on_highlight = false;
        assert_eq!(viewer.highlight_dim_factor(), 1.0);
        assert!(Arc::ptr_eq(&buf, &paint(&mut viewer)));
        viewer.net_selection.highlighted.insert(2);
        viewer.rebuild_highlights();
        assert_eq!(paint(&mut viewer).len(), 2);
        drop(viewer);
        fs::remove_dir_all(dir).unwrap();
    }
}
