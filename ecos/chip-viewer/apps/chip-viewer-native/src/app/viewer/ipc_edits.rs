//! Authenticated main-process commands use the same ECCDB transaction and
//! discard actions as a local macro drag. No mutation is read from a file.
use super::*;

impl LoadedViewer {
    fn ipc_macro_session(
        &self,
        expected_version: u64,
    ) -> Result<Arc<chip_view_backend::BackendSession>, String> {
        if !self.edit_enabled
            || !self.can_sync_workspace()
            || self.macro_staging.is_none()
            || !matches!(
                self.analysis_paths.step.as_deref(),
                Some("pre_floorplan" | "macro_placement" | "preFloorplan" | "macroPlacement")
            )
        {
            return Err("A workspace macro edit session is required".into());
        }
        if self.layout_operation_pending()
            || self.studio_busy()
            || self.close_without_session_action
        {
            return Err("Wait for the current layout operation".into());
        }
        let canvas = self
            .native_canvas
            .as_ref()
            .ok_or("No native layout is open")?;
        let session = canvas.session();
        if expected_version > MAX_JAVASCRIPT_SAFE_INTEGER || session.revision() != expected_version
        {
            return Err("Stale layout revision".into());
        }
        Ok(session.clone())
    }

    pub(in crate::app) fn ipc_move_shape(
        &mut self,
        expected_version: u64,
        shape_id: u64,
        instance_name: &str,
        [lx, ly, hx, hy]: [i32; 4],
    ) -> Result<(), String> {
        let session = self.ipc_macro_session(expected_version)?;
        let detail = self
            .native_canvas
            .as_ref()
            .and_then(|canvas| canvas.selected_detail())
            .ok_or("Select a placed macro first")?;
        let selection = session.canvas_selection();
        if !detail.found
            || selection.truncated
            || self.macro_staging.as_ref().is_some_and(|s| {
                s.selection.iter().any(
                    |target| !matches!(target, MacroTarget::Placed(name) if name == instance_name),
                )
            })
            || selection.primary_id != detail.entity_id
            || !selection.area_ids.is_empty()
            || crate::app::studio_shape_id(detail) != Some(shape_id)
            || detail.owner_name != instance_name
            || instance_name.is_empty()
        {
            return Err("The selected macro does not match the requested shape".into());
        }
        let instance = session
            .placement_instance(instance_name)
            .map_err(|error| error.to_string())?
            .ok_or("Macro is unavailable")?;
        // kPlaced only. A remotely requested translation must never unlock a
        // FIXED/COVER instance or place an unplaced macro.
        const PLACED: u8 = 1;
        if instance.id != detail.entity_id || !instance.is_macro || instance.status != PLACED {
            return Err("Select a movable placed macro".into());
        }
        let before = instance.bounds;
        if lx >= hx || ly >= hy || (before.ll_x, before.ll_y) == (lx, ly) {
            return Err("Expected a new non-empty macro position".into());
        }
        let orient = crate::macro_orient::MacroOrientation::from_str(&instance.orientation)
            .ok_or("Unsupported macro orientation")?;
        // ECCDB checks the oriented master size, overlaps and containment in
        // DBU while applying this exact revision, just as for a canvas drag.
        let next = self.commit_native_macro_moves(
            &[PlannedMacroMove {
                name: instance.name.clone(),
                orient,
                rect: Rect32 { lx, ly, hx, hy },
                staged: false,
                placement_status: None,
            }],
            Some(expected_version),
        )?;
        if next == expected_version {
            return Err("The placement did not change".into());
        }
        // A focus command may have selected the canvas entity without updating
        // the macro toolbox. Keep the same object selected across discard.
        if let Some(staging) = &mut self.macro_staging {
            staging
                .selection
                .replace([MacroTarget::Placed(instance.name)]);
            self.sync_primary_macro_selection(None);
        }
        Ok(())
    }

    pub(in crate::app) fn ipc_discard_edits(
        &mut self,
        expected_version: u64,
    ) -> Result<(), String> {
        self.ipc_macro_session(expected_version)?;
        if !self.session_dirty {
            return Err("There are no unsaved layout edits".into());
        }
        self.discard_native_edits(expected_version, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace() -> (LoadedViewer, Arc<chip_view_backend::BackendSession>, u64) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        let source = NativeCanvasSource::LefDef {
            def: root.join("drag_macros.def"),
            lefs: vec![root.join("drag_macros.lef")],
        };
        let step = "pre_floorplan";
        let prepared = PreparedViewer::prepare_native(source, Some(step), true, None).unwrap();
        let mut viewer = LoadedViewer::new(
            chip_display::ColorTheme::Vivid,
            prepared,
            EditOptions {
                edit_enabled: true,
                edit_command_dir: Some("commands".into()),
                edit_result_dir: Some("results".into()),
                ..Default::default()
            },
            analysis_loader::AnalysisPaths {
                step: Some(step.into()),
                ..Default::default()
            },
            wgpu::TextureFormat::Bgra8UnormSrgb,
            crate::RenderMode::EguiOnly,
        );
        let canvas = viewer.native_canvas.as_mut().unwrap();
        let session = canvas.session().clone();
        let id = session.placement_instance("U0").unwrap().unwrap().id;
        canvas.select_entity(Some(id), None);
        let shape = crate::app::studio_shape_id(canvas.selected_detail().unwrap()).unwrap();
        (viewer, session, shape)
    }

    fn selected_bounds(viewer: &LoadedViewer) -> [i32; 4] {
        let detail = viewer
            .native_canvas
            .as_ref()
            .unwrap()
            .selected_detail()
            .unwrap();
        [detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y]
    }

    const BEFORE: [i32; 4] = [3000, 4000, 5000, 5000];
    const MOVED: [i32; 4] = [6000, 6000, 8000, 7000];

    #[test]
    fn move_and_discard_update_real_selection_and_invalidate_stale_revisions() {
        let (mut viewer, session, shape) = workspace();
        let revision = session.revision();
        assert_eq!(selected_bounds(&viewer), BEFORE);
        viewer.ipc_move_shape(revision, shape, "U0", MOVED).unwrap();
        let moved = session.revision();
        assert!(moved > revision);
        assert!(viewer.session_dirty);
        assert_eq!(selected_bounds(&viewer), MOVED);
        assert!(viewer.ipc_discard_edits(revision).is_err());
        assert_eq!(selected_bounds(&viewer), MOVED);
        assert!(viewer.session_dirty);
        viewer.ipc_discard_edits(moved).unwrap();
        assert!(session.revision() > moved);
        assert!(!viewer.session_dirty);
        assert_eq!(selected_bounds(&viewer), BEFORE);
        assert!(viewer.ipc_move_shape(revision, shape, "U0", MOVED).is_err());
        assert!(viewer.ipc_discard_edits(session.revision()).is_err());
    }

    #[test]
    fn fixed_macro_and_group_selection_are_not_remote_translation_targets() {
        let (mut viewer, session, shape) = workspace();
        let staging = viewer.macro_staging.as_mut().unwrap();
        staging.selection.replace([
            MacroTarget::Placed("U0".into()),
            MacroTarget::Placed("U1".into()),
        ]);
        let revision = session.revision();
        assert!(viewer.ipc_move_shape(revision, shape, "U0", MOVED).is_err());
        assert_eq!(session.revision(), revision);
        viewer
            .macro_staging
            .as_mut()
            .unwrap()
            .selection
            .replace([MacroTarget::Placed("U0".into())]);
        let placed = session.placement_instance("U0").unwrap().unwrap();
        let fixed_revision = session
            .apply_placements(
                revision,
                &[chip_view_backend::PlacementChange {
                    name: placed.name,
                    orientation: placed.orientation,
                    status: 2, // kFixed
                    status_only: true,
                    bounds: placed.bounds,
                }],
            )
            .unwrap();
        viewer.refresh_native_placement();
        assert!(viewer
            .ipc_move_shape(fixed_revision, shape, "U0", MOVED)
            .is_err());
        assert_eq!(session.revision(), fixed_revision);
        assert_eq!(session.placement_instance("U0").unwrap().unwrap().status, 2);
        assert_eq!(selected_bounds(&viewer), BEFORE);
    }

    #[test]
    fn invalid_selection_geometry_domain_and_frozen_session_cannot_mutate_layout() {
        let (mut viewer, session, shape) = workspace();
        let revision = session.revision();
        for (id, name, bbox) in [
            (shape + 1, "U0", MOVED),
            (shape, "U1", MOVED),
            (shape, "U0", BEFORE),
            (shape, "U0", [11000, 8000, 13000, 9000]),
            (shape, "U0", [-1, 4000, 1999, 5000]),
            (shape, "U0", [6000, 4000, 7000, 5000]),
            (shape, "U0", [i32::MIN, 4000, i32::MAX, 5000]),
        ] {
            assert!(viewer.ipc_move_shape(revision, id, name, bbox).is_err());
        }
        viewer.studio_reloading = true;
        assert!(viewer.ipc_move_shape(revision, shape, "U0", MOVED).is_err());
        viewer.studio_reloading = false;
        viewer.studio_updating = true;
        assert!(viewer.ipc_move_shape(revision, shape, "U0", MOVED).is_err());
        viewer.studio_updating = false;
        viewer.edit_enabled = false;
        assert!(viewer.ipc_move_shape(revision, shape, "U0", MOVED).is_err());
        viewer.edit_enabled = true;
        viewer.analysis_paths.step = Some("routing".into());
        assert!(viewer.ipc_move_shape(revision, shape, "U0", MOVED).is_err());
        assert_eq!(session.revision(), revision);
        assert!(!viewer.session_dirty);
        assert_eq!(selected_bounds(&viewer), BEFORE);
    }
}
