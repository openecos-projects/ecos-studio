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
        self.switch_to_2d_mode();

        let mut shape_id = None;
        let mut timing_selected = false;
        let mut net = highlight;
        let matched = match target.kind {
            FocusTargetKind::Bbox => None,
            FocusTargetKind::TimingPath => {
                let resolved = self.timing.as_mut().and_then(|timing| {
                    timing.focus_from_studio(target.id.as_deref(), name, &self.db)
                });
                timing_selected = resolved.is_some();
                if timing_selected {
                    self.analysis_tab = AnalysisTab::Timing;
                    self.analysis_tab_user_selected = true;
                }
                resolved.flatten()
            }
            FocusTargetKind::Drc => self.focus_studio_drc(index, name, bbox),
            FocusTargetKind::Antenna => self.focus_studio_antenna(index, name, bbox),
            FocusTargetKind::Net => {
                net = name.or(highlight);
                net.and_then(|net| self.focus_studio_net(net)).or_else(|| {
                    highlight
                        .filter(|highlight| Some(*highlight) != net)
                        .and_then(|highlight| self.focus_studio_net(highlight))
                })
            }
            FocusTargetKind::Instance => {
                let ids = name.map(|name| {
                    self.db
                        .query_owner_name_for_owner_types(name, &[OwnerType::InstanceBBox])
                });
                let shape = ids
                    .as_ref()
                    .and_then(|ids| ids.first())
                    .and_then(|id| self.db.find_shape(*id));
                shape_id = shape.map(|shape| shape.id);
                shape.map(|shape| shape.bbox)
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
        self.pending_focus = Some(PendingFocus {
            bbox,
            select_shape_id: shape_id,
            transition: FocusTransition::AnimatedWithHistory,
        });
        Ok(())
    }

    fn focus_studio_net(&mut self, name: &str) -> Option<Rect32> {
        self.highlight_net(name);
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
        bbox: Option<Rect32>,
    ) -> Option<Rect32> {
        self.analysis_tab = AnalysisTab::Drc;
        self.analysis_tab_user_selected = true;
        self.selected_antenna = None;
        let overlay = self.drc_overlay.as_mut()?;
        overlay.set_all_visible(true);
        let selected = index
            .and_then(|index| overlay.violations.get(index))
            .or_else(|| {
                name.and_then(|name| {
                    overlay
                        .violations
                        .iter()
                        .find(|violation| violation.drc_type.eq_ignore_ascii_case(name))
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
