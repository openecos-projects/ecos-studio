//! Resolve the requested ECCDB authority on a worker. Nothing in the active
//! scene (including sidecars, epoch and edit freeze) changes on load failure.
use super::*;
use crate::ipc::protocol::SnapshotPaths;

pub(super) struct Request {
    id: Option<String>,
    result: Receiver<Result<PreparedViewer, String>>,
    step: Option<String>,
    sidecars: SnapshotPaths,
    changed: bool,
}

impl Bridge {
    pub(super) fn start_reload(
        &mut self,
        viewer: &mut LoadedViewer,
        step: Option<String>,
        mut paths: SnapshotPaths,
        reply_to: &mut Option<String>,
        ctx: &egui::Context,
    ) -> Result<(), String> {
        viewer.require_clean()?;
        if self.reload.is_some() {
            return Err("Snapshot reload already in progress".into());
        }
        let source = viewer
            .native_canvas
            .as_ref()
            .ok_or("No active ECCDB layout")?
            .source();
        let current = source.binary_authority_path().ok_or("No ECCDB authority")?;
        let path = paths.manifest.take().unwrap_or_else(|| current.clone());
        let changed =
            path != *current || step.as_ref().is_some_and(|s| Some(s) != self.step.as_ref());
        if viewer.edit_enabled && changed {
            return Err("Cannot change snapshots during a layout edit session".into());
        }
        if !path.is_absolute() || step.as_ref().is_some_and(|s| s.trim().is_empty()) {
            return Err("Expected an absolute ECCDB path and a valid step".into());
        }
        if [
            &paths.geometry_companion,
            &paths.drc_data,
            &paths.drc_statis,
            &paths.antenna_data,
            &paths.antenna_statis,
            &paths.lvs_data,
            &paths.map_root,
            &paths.sta_feature_dir,
        ]
        .into_iter()
        .flatten()
        .any(|path| !path.is_absolute())
        {
            return Err("Expected absolute Studio report paths".into());
        }
        let macro_edit = viewer.edit_enabled && !viewer.route_edit.is_workspace();
        let staging = macro_edit
            .then(|| viewer.macro_staging_path.clone())
            .flatten();
        let step = step.or_else(|| self.step.clone());
        let filters = changed.then(|| step.clone()).flatten();
        let companion = paths.geometry_companion.clone();
        let (tx, result) = mpsc::channel();
        let wake = ctx.clone();
        thread::Builder::new()
            .name("studio-snapshot".into())
            .spawn(move || {
                let open = || -> anyhow::Result<_> {
                    // The host resolves the complete input set on every refresh. A
                    // missing companion must drop its old bus and report declarations,
                    // even when the new EDB has exactly the same name.
                    anyhow::ensure!(
                        path.symlink_metadata()?.is_file(),
                        "Expected a regular ECCDB file"
                    );
                    let mut next = manifest_source::resolve_saved(&path, None)?;
                    if let NativeCanvasSource::Binary { files, .. } = &next {
                        for file in files {
                            anyhow::ensure!(
                                file.symlink_metadata()?.is_file(),
                                "Expected a regular ECCDB domain file"
                            );
                        }
                    }
                    if let Some(companion) = companion {
                        anyhow::ensure!(
                            companion.is_absolute() && companion.symlink_metadata()?.is_file(),
                            "Expected a regular companion file"
                        );
                        next = manifest_source::attach(companion, next, None, false)?;
                    }
                    let prepared = PreparedViewer::prepare_native(
                        next,
                        filters.as_deref(),
                        macro_edit,
                        staging.as_deref(),
                    )?;
                    let original = &prepared.snapshot_signature;
                    let current = snapshot_file_signature(original.files.keys().cloned());
                    anyhow::ensure!(
                        !snapshot_file_signature_changed(original, &current),
                        "Layout changed while opening the snapshot"
                    );
                    Ok(prepared)
                };
                let _ = tx.send(open().map_err(|e| format!("{e:#}")));
                wake.request_repaint();
            })
            .map_err(|e| e.to_string())?;
        viewer.studio_reloading = true;
        self.reload = Some(Request {
            id: reply_to.take(),
            result,
            step,
            sidecars: paths,
            changed,
        });
        Ok(())
    }

    pub(super) fn finish_reload(&mut self, viewer: &mut LoadedViewer, theme: UiTheme) {
        let Some(request) = self.reload.as_ref() else {
            return;
        };
        let result = match request.result.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => return,
            Err(mpsc::TryRecvError::Disconnected) => Err("ECCDB loader stopped".into()),
        };
        let request = self.reload.take().expect("pending reload");
        viewer.studio_reloading = false;
        // Recheck on the UI thread after the worker returns. A running flow's
        // own freeze is allowed. New edits or pending operations must win.
        let result = result.and_then(|mut prepared| {
            viewer.require_clean()?;
            if request.changed {
                self.step.clone_from(&request.step);
            }
            let paths = request.sidecars;
            viewer.analysis_paths = analysis_loader::AnalysisPaths {
                step: if request.changed {
                    request.step
                } else {
                    viewer.analysis_paths.step.clone()
                },
                drc_data: paths.drc_data,
                drc_stats: paths.drc_statis,
                antenna_data: paths.antenna_data,
                antenna_stats: paths.antenna_statis,
                lvs_data: paths.lvs_data,
                map_root: paths.map_root,
                ..Default::default()
            };
            viewer.timing_feature_dir = paths.sta_feature_dir;
            viewer.timing_feature_manifest = paths.geometry_companion;
            let filters = prepared.step_view.take();
            viewer.pending_focus = None;
            viewer.focus_animation = None;
            viewer.clear_route_preview();
            viewer.replace_db(prepared);
            viewer.studio_updating = false;
            viewer.reload_error = None;
            if request.changed {
                viewer.zoom = 1.;
                viewer.pan = egui::Vec2::ZERO;
                viewer.analysis_tab_user_selected = false;
                if let Some(filters) = filters {
                    viewer.object_visibility = filters.objects;
                    for layer in &mut viewer.layers {
                        layer.visible = filters.physical_layers.contains(&layer.layer_id);
                    }
                    if let Some(tree) = viewer
                        .clock_tree
                        .as_mut()
                        .filter(|_| filters.show_clock_tree)
                    {
                        tree.open_graph();
                    }
                } else {
                    viewer.object_visibility.set_all_visible(true);
                    for layer in &mut viewer.layers {
                        layer.visible = true;
                    }
                }
            }
            Ok(())
        });
        self.publish(viewer, theme);
        self.reply(request.id, result);
    }
}
