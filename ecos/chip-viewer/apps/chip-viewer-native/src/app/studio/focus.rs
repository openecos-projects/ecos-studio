use super::*;
use crate::ipc::protocol::{FocusTarget, FocusTargetKind};

// Wire IDs must round-trip through ECMAScript. Instance projections carry
// a high tag; expose their owner payload and validate it against the full
// selected entity, name and revision before accepting an edit.
pub(in crate::app) fn studio_shape_id(detail: &chip_view_backend::EntityDetail) -> Option<u64> {
    let id = if detail.entity_id >> 60 == 2 {
        detail.owner
    } else {
        detail.entity_id
    };
    (id <= MAX_JAVASCRIPT_SAFE_INTEGER).then_some(id)
}

impl LoadedViewer {
    pub(super) fn studio_selection(&self) -> Selection {
        let Some(canvas) = self.native_canvas.as_ref() else {
            return Selection::default();
        };
        let Some(d) = canvas.selected_detail() else {
            return Selection::default();
        };
        let layer = u16::try_from(d.layer).ok();
        let mut selection = Selection {
            shape_id: studio_shape_id(d),
            layer_id: layer,
            layer_name: self
                .layers
                .iter()
                .find(|l| Some(l.layer_id) == layer)
                .map(|l| l.name.clone()),
            bbox: Some([d.ll_x, d.ll_y, d.ur_x, d.ur_y]),
            owner_type: Some(d.owner_type.clone()),
            master_name: (!d.master_name.is_empty()).then(|| d.master_name.clone()),
            ..Default::default()
        };
        match d.owner_type.as_str() {
            "instance_bbox" | "instance_halo" | "obs" => {
                selection.instance_name = Some(d.owner_name.clone())
            }
            "net_wire_segment" | "special_wire_segment" | "via" => {
                selection.net_name = Some(d.owner_name.clone())
            }
            "instance_pin_port_shape" | "io_pin_port_shape" => {
                if let Some((instance, pin)) = d.owner_name.rsplit_once('/') {
                    selection.instance_name = Some(instance.into());
                    selection.pin_name = Some(pin.into());
                } else {
                    selection.pin_name = Some(d.owner_name.clone());
                }
                if let Some(endpoint) = canvas
                    .selected_connectivity()
                    .and_then(Result::ok)
                    .and_then(|c| {
                        c.endpoints.iter().find(|e| {
                            Some(e.pin_name.as_str()) == selection.pin_name.as_deref()
                                && selection.instance_name.as_deref().unwrap_or("")
                                    == e.instance_name
                        })
                    })
                {
                    selection.net_name = Some(endpoint.net_name.clone());
                }
            }
            _ => {}
        }
        selection
    }

    pub(super) fn focus_studio_target(&mut self, target: FocusTarget) -> Result<(), String> {
        let fallback = target.bbox.map(|[x, y, u, v]| Rect32 {
            lx: x.min(u),
            ly: y.min(v),
            hx: x.max(u),
            hy: y.max(v),
        });
        let name = target
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let index = target.id.as_deref().and_then(|s| s.parse().ok());
        let highlight = target.highlight_net.as_deref().filter(|s| !s.is_empty());
        let mut selected = None;
        let mut macro_target = None;
        let mut matched_path = false;
        use FocusTargetKind::*;
        let bounds = match target.kind {
            Bbox | Net => None,
            ClockTree => {
                let tree = self.clock_tree.as_mut().ok_or("Clock tree unavailable")?;
                tree.open_graph();
                self.analysis_tab = AnalysisTab::ClockTree;
                self.analysis_tab_user_selected = true;
                if fallback.is_none() && highlight.is_none() {
                    return Ok(());
                }
                None
            }
            TimingPath => {
                let found = self
                    .timing
                    .as_mut()
                    .and_then(|panel| panel.focus_from_studio(target.id.as_deref(), name));
                self.analysis_tab = AnalysisTab::Timing;
                self.analysis_tab_user_selected = true;
                matched_path = found.is_some();
                found.flatten()
            }
            Drc => self.focus_studio_drc(index, name, target.layer.as_deref(), fallback),
            Antenna => self.focus_studio_antenna(index, name, fallback),
            Lvs => {
                self.analysis_tab = AnalysisTab::Lvs;
                self.analysis_tab_user_selected = true;
                self.lvs_analysis
                    .as_ref()
                    .and_then(|l| l.studio_group(index, name))
                    .map(|(g, bbox)| {
                        self.selected_lvs_group = Some(g);
                        bbox
                    })
            }
            Instance => {
                let canvas = self.native_canvas.as_ref().ok_or("No active layout")?;
                if let Some(name) = name {
                    let instance = canvas
                        .session()
                        .placement_instance(name)
                        .map_err(|e| e.to_string())?;
                    if let Some(instance) = instance {
                        let detail = canvas.session().entity_detail(instance.id);
                        if detail.found && detail.owner_name == name {
                            if instance.is_macro {
                                macro_target = Some(MacroTarget::Placed(instance.name));
                            }
                            selected = Some(detail);
                        }
                    }
                }
                selected.as_ref().map(|d| Rect32 {
                    lx: d.ll_x,
                    ly: d.ll_y,
                    hx: d.ur_x,
                    hy: d.ur_y,
                })
            }
        };
        let net = if target.kind == Net {
            name.or(highlight)
        } else {
            highlight
        };
        let canvas = self.native_canvas.as_mut().ok_or("No active layout")?;
        let ids = net
            .map(|n| canvas.clock_tree_net_shapes(n))
            .unwrap_or_default();
        let Some(bbox) = bounds
            .or(fallback)
            .or_else(|| canvas.bounds_for_native_entities(&ids))
        else {
            if matched_path {
                return Ok(());
            }
            return Err("No matching target or fallback bounds".into());
        };
        if let Some(detail) = &selected {
            reveal_shape(&mut self.layers, &mut self.object_visibility, detail);
            self.sidebar_info_panel = Some(SidebarInfoPanel::Selection);
        }
        for id in ids.iter().take(1000) {
            reveal_shape(
                &mut self.layers,
                &mut self.object_visibility,
                &canvas.session().entity_detail(*id),
            );
        }
        if let Some(staging) = &mut self.macro_staging {
            staging.selection.replace(macro_target);
        }
        canvas.select_entity(selected.as_ref().map(|d| d.entity_id), selected);
        self.search_highlighted = ids;
        self.rebuild_highlights();
        self.switch_to_2d_mode();
        self.pending_focus = Some(PendingFocus {
            bbox,
            select_shape_id: None,
            transition: FocusTransition::Animated,
        });
        Ok(())
    }
    pub(super) fn set_studio_overlay(
        &mut self,
        kind: &str,
        name: Option<&str>,
        enabled: bool,
    ) -> Result<(), String> {
        self.analysis_tab = AnalysisTab::Map;
        self.analysis_tab_user_selected = true;
        if !enabled {
            self.map_loading = None;
            self.selected_map_item = None;
            self.selected_map_bbox = None;
            self.active_heatmap = None;
            return Ok(());
        }
        let kind = kind.to_ascii_lowercase();
        let found = self
            .map_catalog
            .as_ref()
            .and_then(|c| {
                if kind == "power" && name.is_none() {
                    if let Some(item) = c.default_power_item() {
                        return Some(item);
                    }
                }
                c.categories.iter().find_map(|category| {
                    let category_matches = category.id.to_ascii_lowercase().contains(&kind)
                        || category.label.to_ascii_lowercase().contains(&kind);
                    category
                        .items
                        .iter()
                        .find(|i| {
                            (category_matches || i.label.to_ascii_lowercase().contains(&kind))
                                && name.is_none_or(|n| {
                                    i.label.eq_ignore_ascii_case(n)
                                        || i.source
                                            .path()
                                            .file_stem()
                                            .and_then(|s| s.to_str())
                                            .is_some_and(|s| s.eq_ignore_ascii_case(n))
                                })
                        })
                        .map(|i| (i.clone(), category.layout_path.clone()))
                })
            })
            .ok_or("Requested map is unavailable")?;
        self.switch_to_2d_mode();
        self.activate_map_item(&found.0, found.1.as_deref());
        Ok(())
    }
    fn focus_studio_drc(
        &mut self,
        index: Option<usize>,
        name: Option<&str>,
        layer: Option<&str>,
        bbox: Option<Rect32>,
    ) -> Option<Rect32> {
        self.analysis_tab = AnalysisTab::Drc;
        self.analysis_tab_user_selected = true;
        self.selected_antenna = None;
        let overlay = self.drc_overlay.as_mut()?;
        overlay.set_all_visible(true);
        let selected = index
            .and_then(|i| overlay.violations.get(i))
            .filter(|v| layer.is_none_or(|l| l.eq_ignore_ascii_case(&v.layer)))
            .or_else(|| {
                bbox.and_then(|bbox| {
                    overlay.violations.iter().find(|v| {
                        v.bbox == bbox && layer.is_none_or(|l| l.eq_ignore_ascii_case(&v.layer))
                    })
                })
            })
            .or_else(|| {
                name.and_then(|name| {
                    let mut hits = overlay.violations.iter().filter(|v| {
                        v.drc_type.eq_ignore_ascii_case(name)
                            && layer.is_none_or(|l| l.eq_ignore_ascii_case(&v.layer))
                    });

                    let first = hits.next()?;
                    let mut previous = Some(first.id) == self.selected_drc;
                    for hit in hits {
                        if previous {
                            return Some(hit);
                        }
                        previous = Some(hit.id) == self.selected_drc;
                    }
                    Some(first)
                })
            });
        self.selected_drc = selected.map(|violation| violation.id);
        if let Some(violation) = selected {
            reveal_physical_layer(&mut self.layers, &violation.layer);
        }
        selected.map(|violation| violation.bbox)
    }

    fn focus_studio_antenna(
        &mut self,
        index: Option<usize>,
        name: Option<&str>,
        bbox: Option<Rect32>,
    ) -> Option<Rect32> {
        self.analysis_tab = AnalysisTab::Antenna;
        self.analysis_tab_user_selected = true;
        self.selected_drc = None;
        let overlay = self.antenna_overlay.as_mut()?;
        overlay.set_all_visible(true);
        let selected = index
            .and_then(|index| overlay.violations.get(index))
            .or_else(|| {
                name.and_then(|name| {
                    overlay.violations.iter().find(|violation| {
                        violation.antenna_type.eq_ignore_ascii_case(name)
                            || violation
                                .nets
                                .iter()
                                .chain(&violation.insts)
                                .any(|candidate| candidate == name)
                    })
                })
            })
            .or_else(|| {
                bbox.and_then(|bbox| {
                    overlay
                        .violations
                        .iter()
                        .find(|violation| violation.bbox == bbox)
                })
            });
        self.selected_antenna = selected.map(|violation| violation.id);
        if let Some(violation) = selected {
            reveal_physical_layer(&mut self.layers, &violation.layer);
        }
        selected.map(|violation| violation.bbox)
    }
}

fn reveal_physical_layer(layers: &mut [LayerUiState], name: &str) {
    for layer in layers {
        if layer.name.eq_ignore_ascii_case(name) {
            layer.visible = true;
        }
    }
}
fn reveal_shape(
    layers: &mut [LayerUiState],
    objects: &mut ObjectVisibility,
    d: &chip_view_backend::EntityDetail,
) {
    if let Some(layer) = layers.iter_mut().find(|l| u64::from(l.layer_id) == d.layer) {
        layer.visible = true;
    }
    if let Some(category) = DrawingCategory::ALL.get(d.drawing_category as usize) {
        objects.set_category_visible(*category, true);
    }
}
