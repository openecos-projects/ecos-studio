use super::*;
use crate::ipc::protocol::{FocusTarget, FocusTargetKind};

impl LoadedViewer {
    pub(super) fn focus_studio_target(&mut self, target: FocusTarget) -> Result<(), String> {
        let bbox = target.bbox.map(|[lx, ly, hx, hy]| Rect32 {
            lx: lx.min(hx),
            ly: ly.min(hy),
            hx: lx.max(hx),
            hy: ly.max(hy),
        });
        let name = target
            .name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty());
        let index = target.id.as_deref().and_then(|id| id.parse::<usize>().ok());
        let highlight = target
            .highlight_net
            .as_deref()
            .map(str::trim)
            .filter(|net| !net.is_empty());

        if matches!(
            target.kind,
            FocusTargetKind::Drc | FocusTargetKind::Antenna | FocusTargetKind::Lvs
        ) {
            self.activate_analysis_dock(LeftDockTab::Analysis);
        }
        let mut shape_id = None;
        let mut timing_selected = false;
        let mut net = highlight;
        let matched = match target.kind {
            FocusTargetKind::Bbox if bbox.is_none() && self.selected_map_item.is_some() => {
                self.stats.bbox
            }
            FocusTargetKind::Bbox => None,
            FocusTargetKind::ClockTree => {
                if self.clock_tree.is_none() {
                    return Err("Clock tree unavailable for this snapshot".into());
                }
                self.activate_analysis_dock(LeftDockTab::Clock);
                if bbox.is_none() && highlight.is_none() {
                    return Ok(());
                }
                None
            }
            FocusTargetKind::TimingPath => {
                self.activate_analysis_dock(LeftDockTab::Timing);
                let resolved = self.timing.as_mut().and_then(|timing| {
                    timing.focus_from_studio(target.id.as_deref(), name, &self.db)
                });
                timing_selected = resolved.is_some();
                resolved.flatten()
            }
            FocusTargetKind::Drc => {
                self.focus_studio_drc(index, name, target.layer.as_deref(), bbox)
            }
            FocusTargetKind::Antenna => self.focus_studio_antenna(index, name, bbox),
            FocusTargetKind::Net => {
                net = name.or(highlight);
                net.and_then(|net| self.focus_studio_net(net)).or_else(|| {
                    highlight
                        .filter(|highlight| Some(*highlight) != net)
                        .and_then(|highlight| self.focus_studio_net(highlight))
                })
            }
            FocusTargetKind::Instance | FocusTargetKind::Lvs => {
                let mut group_bounds = None;
                if target.kind == FocusTargetKind::Lvs {
                    self.analysis_tab = AnalysisTab::Lvs;
                    self.analysis_tab_user_selected = true;
                    if let Some((group, bounds)) = self
                        .lvs_analysis
                        .as_ref()
                        .and_then(|lvs| lvs.studio_group(index, name))
                    {
                        self.selected_lvs_group = Some(group);
                        group_bounds = Some(bounds);
                    }
                    net = name.or(net);
                }
                let ids = name.map(|name| {
                    self.db
                        .query_owner_name_for_owner_types(name, &[OwnerType::InstanceBBox])
                });
                let shape = ids
                    .as_ref()
                    .and_then(|ids| ids.first())
                    .and_then(|id| self.db.find_shape(*id));
                shape_id = shape.map(|shape| shape.id);
                group_bounds.or_else(|| shape.map(|shape| shape.bbox))
            }
        };
        let highlighted = if target.kind == FocusTargetKind::Net {
            None
        } else {
            net.and_then(|net| self.focus_studio_net(net))
        };
        let Some(bbox) = matched.or(bbox).or(highlighted) else {
            return if timing_selected {
                Ok(())
            } else {
                Err("No matching target or fallback bounds".into())
            };
        };
        if let Some(id) = shape_id {
            self.reveal_studio_shape(id);
        }
        self.layer_panel.sync_solo(&self.layers);
        self.apply_object_visibility();
        if self.view_mode == ViewMode::ThreeD {
            let [lx, ly, hx, hy] = bbox_array(bbox).map(|n| n as f32);
            self.camera_ctrl_3d.focus_xy(
                (lx + hx) * 0.5,
                (ly + hy) * 0.5,
                (hx - lx).max(hy - ly),
                self.layer_stack.height(),
            );
            self.view3d_fitted = true;
            self.selected = shape_id;
            return Ok(());
        }
        self.pending_focus = Some(PendingFocus {
            bbox,
            select_shape_id: shape_id,
            transition: FocusTransition::AnimatedWithHistory,
        });
        Ok(())
    }

    fn reveal_studio_shape(&mut self, id: ShapeId) {
        let Some(shape) = self.db.find_shape(id) else {
            return;
        };
        if let Some(layer) = self
            .layers
            .iter_mut()
            .find(|l| l.layer_id == shape.layer_id)
        {
            layer.visible = true;
        }
        if let Some(category) = self.db.owner_for_shape(shape).and_then(|owner| {
            drawing_category_for_owner_with_context(
                &self.db,
                owner,
                Some(&self.clock_drivers),
                &self.special_paths,
            )
        }) {
            self.object_visibility.set_category_visible(category, true);
        }
    }
    fn focus_studio_net(&mut self, name: &str) -> Option<Rect32> {
        self.highlight_net(name);
        let highlighted = std::mem::take(&mut self.net_selection.highlighted);
        for &id in &highlighted {
            self.reveal_studio_shape(id);
        }
        self.net_selection.highlighted = highlighted;
        self.net_selection
            .highlighted
            .iter()
            .filter_map(|&id| self.db.find_shape(id).map(|shape| shape.bbox))
            .reduce(|mut bounds, next| {
                bounds.include(next);
                bounds
            })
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
        let selected = name
            .and_then(|name| {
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
            .or_else(|| {
                index
                    .and_then(|i| overlay.violations.get(i))
                    .filter(|v| layer.is_none_or(|l| l.eq_ignore_ascii_case(&v.layer)))
            })
            .or_else(|| {
                bbox.and_then(|bbox| {
                    overlay
                        .violations
                        .iter()
                        .find(|violation| violation.bbox == bbox)
                })
            });
        self.selected_drc = selected.map(|violation| violation.id);
        if let Some(violation) = selected {
            reveal_physical_layer(&mut self.layers, &violation.layer);
            self.layer_panel.sync_solo(&self.layers);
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
            self.layer_panel.sync_solo(&self.layers);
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
