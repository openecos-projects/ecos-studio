use crate::app::viewer::*;
use crate::EditDomain;

pub(super) fn metal(layer: &LayerUiState) -> bool {
    layer.layer_type.eq_ignore_ascii_case("routing")
}

pub(super) fn power(kind: &str) -> bool {
    matches!(kind, "power" | "ground")
}

pub(super) fn net_matches(kind: &str, filter: &str) -> bool {
    match filter {
        "Power" => power(kind),
        "Signal" => !power(kind),
        _ => true,
    }
}

impl LoadedViewer {
    pub(super) fn ensure_wire_tool_defaults(&mut self) {
        let tools = &mut self.wire_tools;
        if self.edit_domain == EditDomain::Pdn && tools.filter != "Power" {
            tools.filter = "Power".into();
        }
        let mut kind = self.db.editable_net_kind_for_name(&tools.net);
        if tools.net.is_empty() || kind.is_none_or(|kind| !net_matches(kind, &tools.filter)) {
            tools.net.clear();
            let known_empty = tools
                .empty_net_scope
                .as_ref()
                .is_some_and(|(epoch, filter)| {
                    *epoch == self.snapshot_epoch && *filter == tools.filter
                });
            kind = None;
            if !known_empty {
                if let Some(net) = self
                    .db
                    .editable_net_metadata()
                    .iter()
                    .find(|net| net_matches(&net.kind, &tools.filter))
                {
                    tools.net.clone_from(&net.name);
                    kind = Some(net.kind.as_str());
                } else {
                    tools.empty_net_scope = Some((self.snapshot_epoch, tools.filter.clone()));
                }
            }
        }
        if tools.layer.is_empty() {
            if let Some(layer) = self.layers.iter().find(|l| metal(l)) {
                tools.layer.clone_from(&layer.name);
                tools.width = layer.width.max(1);
            }
        }
        let layer = self.layers.iter().find(|l| l.name == tools.layer);
        if tools.via_master.is_empty()
            && (tools.to_layer.is_empty() || tools.to_layer == tools.layer)
        {
            tools.to_layer = self
                .layers
                .iter()
                .filter(|l| metal(l) && l.name != tools.layer)
                .min_by_key(|l| layer.map_or(0, |a| a.order.abs_diff(l.order)))
                .map(|l| l.name.clone())
                .unwrap_or_default();
        }
        if !kind.is_some_and(power) {
            tools.width = layer.map_or(1, |l| l.width.max(1));
        }
    }

    pub(in crate::app) fn configure_domain(&mut self, domain: EditDomain) {
        self.edit_domain = domain;
        self.edit_enabled = domain == EditDomain::Macro;
        if !self.edit_enabled {
            self.macro_staging = None;
            self.manifest_macro_mode = false;
        }
        if domain.is_wire() {
            self.ensure_wire_tool_defaults();
            self.left_dock_tab = Some(LeftDockTab::WireEdit);
            self.switching_analysis = false;
            set_layer_visibility(&mut self.layers, true);
            for category in [
                DrawingCategory::PdnPower,
                DrawingCategory::PdnGround,
                DrawingCategory::Vias,
            ] {
                self.object_visibility.set_category_visible(category, true);
            }
            if domain == EditDomain::Routing {
                for category in [
                    DrawingCategory::NetSignal,
                    DrawingCategory::NetClock,
                    DrawingCategory::NetOther,
                ] {
                    self.object_visibility.set_category_visible(category, true);
                }
            }
        }
    }

    pub(in crate::app) fn has_unsaved_edits(&self) -> bool {
        self.session_dirty
            || self.draft.is_some()
            || self.wires.is_dirty()
            || !self.wire_tools.points.is_empty()
    }

    pub(in crate::app::viewer) fn navigation_guard(&self) -> Result<(), String> {
        if self.has_unsaved_edits() {
            return Err(
                "Save or Discard your layout edits before comparing or switching steps".into(),
            );
        }
        if self.pending_edit.is_some()
            || self.pending_session_action.is_some()
            || self.pending_reload.is_some()
            || self.macro_queue_busy()
        {
            return Err("Wait for the current layout operation to finish".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::tests::close_test_loaded_viewer;

    #[test]
    fn wire_domains_enable_layout_visibility_and_select_without_dirtying_snapshot() {
        for domain in [EditDomain::Routing, EditDomain::Pdn] {
            let (directory, mut viewer) = close_test_loaded_viewer(domain.name());
            viewer.session_dirty = false;
            viewer.object_visibility.set_all_visible(false);
            viewer.configure_domain(domain);
            assert_eq!(
                viewer.wire_tools.tool,
                super::super::canvas::WireTool::Select
            );
            assert!(viewer.macro_staging.is_none());
            assert!(viewer.navigation_guard().is_ok());
            for category in [
                DrawingCategory::PdnPower,
                DrawingCategory::PdnGround,
                DrawingCategory::Vias,
            ] {
                assert!(viewer.object_visibility.is_category_visible(category));
            }
            if domain == EditDomain::Routing {
                for category in [
                    DrawingCategory::NetSignal,
                    DrawingCategory::NetClock,
                    DrawingCategory::NetOther,
                ] {
                    assert!(viewer.object_visibility.is_category_visible(category));
                }
            }
            viewer.wire_tools.points.push([1, 2]);
            assert!(viewer
                .navigation_guard()
                .unwrap_err()
                .contains("Save or Discard"));
            drop(viewer);
            fs::remove_dir_all(directory).unwrap();
        }
    }
}
