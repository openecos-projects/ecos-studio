use super::*;

#[derive(Clone, Default)]
pub(super) struct AnalysisPaths {
    pub(super) report_directory: Option<PathBuf>,
    pub(super) manifest: Option<PathBuf>,
    pub(super) overrides: ExplicitSidecarOverrides,
    pub(super) drc_data: Option<PathBuf>,
    pub(super) drc_companion: Option<PathBuf>,
    pub(super) timing_manifest: Option<PathBuf>,
    pub(super) drc_stats: Option<PathBuf>,
    pub(super) antenna_data: Option<PathBuf>,
    pub(super) antenna_stats: Option<PathBuf>,
    pub(super) lvs_data: Option<PathBuf>,
    pub(super) effective_reports: EffectiveReportPaths,
    pub(super) map_root: Option<PathBuf>,
    pub(super) step: Option<String>,
    pub(super) fallback_map_roots: [Option<PathBuf>; 2],
}

#[derive(Clone, Default)]
pub(super) struct EffectiveReportPaths {
    drc: Option<PathBuf>,
    antenna: Option<PathBuf>,
    lvs: Option<PathBuf>,
}

#[derive(Clone, Default)]
pub(super) struct ExplicitSidecarOverrides {
    pub(super) drc_data: bool,
    pub(super) antenna_data: bool,
    pub(super) antenna_stats: bool,
    pub(super) lvs_data: bool,
    pub(super) map_root: bool,
}

/// Sidecar paths supplied with a snapshot refresh. Omitted paths retain
/// explicit configuration and rediscover snapshot-owned data.
#[derive(Default)]
pub(super) struct SnapshotSidecars {
    pub(super) drc_data: Option<PathBuf>,
    pub(super) drc_stats: Option<PathBuf>,
    pub(super) antenna_data: Option<PathBuf>,
    pub(super) antenna_stats: Option<PathBuf>,
    pub(super) lvs_data: Option<PathBuf>,
    pub(super) sta_feature_dir: Option<PathBuf>,
    pub(super) map_root: Option<PathBuf>,
}

impl LoadedViewer {
    pub(super) fn apply_snapshot_sidecars(&mut self, paths: SnapshotSidecars) {
        let analysis = &mut self.analysis_paths;
        for (next, effective, selection) in [
            (
                paths.drc_data.as_deref(),
                analysis.effective_reports.drc.as_deref(),
                &mut self.selected_drc,
            ),
            (
                paths.antenna_data.as_deref(),
                analysis.effective_reports.antenna.as_deref(),
                &mut self.selected_antenna,
            ),
            (
                paths.lvs_data.as_deref(),
                analysis.effective_reports.lvs.as_deref(),
                &mut self.selected_lvs_group,
            ),
        ] {
            if next.is_some() && next != effective {
                *selection = None;
            }
        }
        for (current, overridden, next) in [
            (
                &mut analysis.drc_data,
                &mut analysis.overrides.drc_data,
                paths.drc_data,
            ),
            (
                &mut analysis.antenna_data,
                &mut analysis.overrides.antenna_data,
                paths.antenna_data,
            ),
            (
                &mut analysis.antenna_stats,
                &mut analysis.overrides.antenna_stats,
                paths.antenna_stats,
            ),
            (
                &mut analysis.lvs_data,
                &mut analysis.overrides.lvs_data,
                paths.lvs_data,
            ),
            (
                &mut analysis.map_root,
                &mut analysis.overrides.map_root,
                paths.map_root,
            ),
        ] {
            if next.is_some() {
                *current = next;
                *overridden = true;
            }
        }
        // DRC statistics have no manifest source.
        if paths.drc_stats.is_some() {
            analysis.drc_stats = paths.drc_stats;
        }
        if let Some(directory) = paths.sta_feature_dir {
            self.explicit_timing_feature = Some((directory, timing::TimingSource::Directory));
        }
    }
}

impl AnalysisPaths {
    pub(super) fn start_for_scene(
        &self,

        canvas: Option<&NativeCanvasScene>,
    ) -> (Option<AnalysisLoader>, Option<String>) {
        let Some(canvas) = canvas else {
            return (None, None);
        };
        let geometry_epoch = canvas.session().geometry_epoch();
        let source = canvas.source().primary_path();
        let mut paths = self.clone();
        paths.manifest = None;
        match canvas.source() {
            NativeCanvasSource::LefDef { .. } => {}
            NativeCanvasSource::Binary { .. } | NativeCanvasSource::Snapshot { .. } => {
                paths.manifest = Some(source.clone());
            }
            NativeCanvasSource::Manifest { metadata, .. } => {
                paths.manifest = Some(source.clone());
                paths.timing_manifest = Some(source.clone());
                if paths.owns_manifest_sidecar("drc") {
                    paths.drc_companion.clone_from(&metadata.drc);
                }
            }
        }
        let design = canvas.source().archive_path().cloned().map_or_else(
            || AnalysisDesign::NativeDesign(canvas.source().authority_path().clone()),
            AnalysisDesign::NativeArchive,
        );
        paths.set_fallback_map_roots(source);
        let (mut loader, error) = Self::loader_result(AnalysisLoader::start(paths, design));
        if let Some(loader) = &mut loader {
            loader.geometry_epoch = Some(geometry_epoch);
        }
        (loader, error)
    }

    fn set_fallback_map_roots(&mut self, source: &Path) {
        self.fallback_map_roots = [
            source
                .parent()
                .map(|parent| parent.join("ir"))
                .filter(|root| root.join("ir_drop.json").is_file()),
            crate::map_data::power_map_root(source),
        ];
    }

    fn loader_result(
        result: std::io::Result<Option<AnalysisLoader>>,
    ) -> (Option<AnalysisLoader>, Option<String>) {
        match result {
            Ok(loader) => (loader, None),
            Err(error) => (
                None,
                Some(format!("Failed to start analysis data loader: {error}")),
            ),
        }
    }

    fn owns_manifest_sidecar(&self, kind: &str) -> bool {
        let Some(step) = self.step.as_deref() else {
            return true;
        };
        let step = step.trim().to_ascii_lowercase();
        let name = step
            .split_once('_')
            .filter(|(prefix, _)| !prefix.is_empty() && prefix.bytes().all(|b| b.is_ascii_digit()))
            .map_or(step.as_str(), |(_, name)| name);
        if kind == "antenna" {
            let name = name
                .strip_suffix("_ecc")
                .unwrap_or(name)
                .replace([' ', '_', '-'], "");
            return matches!(name.as_str(), "antenna" | "antennacheck");
        }
        let owner = if kind == "timing" { "sta" } else { kind };
        name == owner
            || name
                .strip_prefix(owner)
                .is_some_and(|suffix| suffix.starts_with('_'))
    }

    fn discover_maps(&self, native_error: Option<String>) -> (Option<MapCatalog>, Option<String>) {
        let roots = self
            .map_root
            .iter()
            .chain(self.fallback_map_roots.iter().flatten());
        let mut root_error = None;
        for root in roots {
            match MapCatalog::discover(root) {
                Ok(catalog) if !catalog.is_empty() => return (Some(catalog), native_error),
                Ok(catalog) if !catalog.warnings.is_empty() => {
                    root_error.get_or_insert_with(|| catalog.warnings.join("; "));
                }
                Ok(_) => {}
                Err(error) => {
                    root_error.get_or_insert(error);
                }
            }
        }
        (None, root_error.or(native_error))
    }
}

struct AnalysisData {
    step_report: Option<step_report::StepReport>,
    drc_overlay: Option<DrcOverlay>,
    antenna_overlay: Option<AntennaOverlay>,
    lvs_analysis: Option<lvs::LvsAnalysis>,
    map_catalog: Option<MapCatalog>,
    map_catalog_error: Option<String>,
    timing_directory: Option<PathBuf>,
    timing_manifest: Option<PathBuf>,
    drc_load_error: Option<String>,
}

pub(super) enum AnalysisDesign {
    #[cfg(test)]
    None,

    NativeArchive(PathBuf),
    NativeDesign(PathBuf),
}

impl AnalysisData {
    fn load(mut paths: AnalysisPaths, design: &AnalysisDesign) -> Self {
        let mut timing_directory = None;
        let mut timing_manifest = paths.timing_manifest.clone();
        let native_authority = match design {
            #[cfg(test)]
            AnalysisDesign::None => None,
            AnalysisDesign::NativeArchive(path) | AnalysisDesign::NativeDesign(path) => {
                Some(path.as_path())
            }
        };
        let maps = paths
            .manifest
            .as_deref()
            .map(|manifest| crate::geometry_maps::assets_with_authority(manifest, native_authority))
            .transpose();
        let mut native_maps = Vec::new();
        let mut native_error = None;
        let mut drc_catalog_error = None;
        let expects_drc = paths.step.is_some() && paths.owns_manifest_sidecar("drc");
        match maps {
            Ok(Some(assets)) => {
                for (path, asset) in &assets {
                    match asset.metadata["kind"].as_str() {
                        Some(kind @ "drc")
                            if paths.drc_companion.is_none()
                                && paths.owns_manifest_sidecar(kind) =>
                        {
                            paths.drc_companion = Some(path.clone());
                        }
                        Some(kind @ "antenna") if paths.owns_manifest_sidecar(kind) => {
                            paths.antenna_data = Some(path.clone());
                        }
                        Some(kind @ "lvs")
                            if paths.owns_manifest_sidecar(kind) && !paths.overrides.lvs_data =>
                        {
                            paths.lvs_data = Some(path.clone());
                        }
                        Some(kind @ "timing") if paths.owns_manifest_sidecar(kind) => {
                            timing_manifest = paths.manifest.clone();
                            timing_directory = paths
                                .manifest
                                .as_deref()
                                .and_then(Path::parent)
                                .map(Path::to_path_buf);
                        }
                        _ => {}
                    }
                }
                native_maps = crate::geometry_maps::categories(
                    &assets,
                    native_authority.or_else(|| {
                        paths.manifest.as_deref().filter(|path| {
                            path.extension()
                                .is_some_and(|ext| ext.eq_ignore_ascii_case("edb"))
                        })
                    }),
                );
            }
            Ok(None) => {}
            Err(error) => {
                let error = format!("{error:#}");
                if expects_drc {
                    drc_catalog_error = Some(format!("Failed to read display catalog: {error}"));
                }
                native_error = Some(error);
            }
        }
        let (map_catalog, map_catalog_error) = if !native_maps.is_empty() {
            (
                Some(MapCatalog {
                    categories: native_maps,
                    warnings: Vec::new(),
                }),
                None,
            )
        } else {
            paths.discover_maps(native_error)
        };
        let has_drc_file = paths.drc_data.is_some() || paths.drc_companion.is_some();
        let (native_drc, mut drc_load_error) = match design {
            AnalysisDesign::NativeArchive(path) if !has_drc_file => match read_embedded_drc(path) {
                Ok(drc) => (drc, None),
                Err(err) => (None, Some(format!("Failed to read embedded DRC: {err:#}"))),
            },
            _ => (None, None),
        };
        let embedded_drc = match (!has_drc_file, design) {
            _ => native_drc.as_deref(),
        };
        let mut drc_overlay = DrcOverlay::load(
            paths.drc_data,
            paths.drc_companion,
            paths.drc_stats,
            embedded_drc,
        );
        if let Some(overlay) = &mut drc_overlay {
            if let Some(error) = drc_catalog_error {
                overlay.load_error = Some(
                    overlay
                        .load_error
                        .as_ref()
                        .map_or_else(|| error.clone(), |previous| format!("{previous}\n{error}")),
                );
            }
        } else if expects_drc && drc_load_error.is_none() {
            drc_load_error = drc_catalog_error
                .or_else(|| Some("No DRC report was published for this layout.".into()));
        }
        Self {
            drc_overlay,
            antenna_overlay: AntennaOverlay::load(paths.antenna_data, paths.antenna_stats),
            lvs_analysis: lvs::LvsAnalysis::load(paths.lvs_data),
            map_catalog,
            map_catalog_error,
            timing_directory,
            timing_manifest,
            drc_load_error,
        }
    }
}

fn read_embedded_drc(path: &Path) -> anyhow::Result<Option<Vec<chip_model::DrcViolation>>> {
    let path = path
        .to_str()
        .ok_or_else(|| anyhow::anyhow!("ECCDB snapshot path is not UTF-8"))?;
    let data = chip_view_backend::read_replay_drc(path)?;
    Ok(data.present.then(|| {
        data.violations
            .into_iter()
            .enumerate()
            .map(|(id, violation)| {
                let [lx, ly, hx, hy] = violation.bounds;
                chip_model::DrcViolation {
                    id,
                    drc_type: violation.kind,
                    layer: violation.layer,
                    bbox: Rect32 { lx, ly, hx, hy },
                    required_size: (violation.required_size >= 0)
                        .then_some(i64::from(violation.required_size)),
                    nets: violation.nets,
                    insts: Vec::new(),
                }
            })
            .collect()
    }))
}

pub(super) struct AnalysisLoader {
    pub(super) report_only: bool,
    receiver: Receiver<AnalysisData>,
    geometry_epoch: Option<u64>,
}

impl AnalysisLoader {
    pub(super) fn start(
        paths: AnalysisPaths,
        design: AnalysisDesign,
    ) -> std::io::Result<Option<Self>> {
        let may_have_embedded_drc = match &design {
            AnalysisDesign::NativeArchive(_) => true,

            _ => false,
        };
        if !may_have_embedded_drc
            && [
                &paths.manifest,
                &paths.drc_data,
                &paths.drc_companion,
                &paths.drc_stats,
                &paths.antenna_data,
                &paths.antenna_stats,
                &paths.lvs_data,
                &paths.map_root,
            ]
            .into_iter()
            .all(Option::is_none)
            && paths.fallback_map_roots.iter().all(Option::is_none)
        {
            return Ok(None);
        }
        let (sender, receiver) = mpsc::channel();
        thread::Builder::new()
            .name("chip-viewer-analysis".into())
            .spawn(move || {
                let _ = sender.send(AnalysisData::load(paths, &design));
            })?;
        Ok(Some(Self {
            receiver,
            geometry_epoch: None,
        }))
    }
}

impl LoadedViewer {
    pub(super) fn invalidate_layout_reports(&mut self) {
        let has_reports = self.analysis_loader.is_some()
            || self.drc_overlay.is_some()
            || self.antenna_overlay.is_some()
            || self.lvs_analysis.is_some();
        self.analysis_loader = None;
        if let Some(overlay) = &mut self.drc_overlay {
            overlay.invalidate_locations();
        }
        if let Some(overlay) = &mut self.antenna_overlay {
            overlay.invalidate_locations();
        }
        if let Some(analysis) = &mut self.lvs_analysis {
            analysis.invalidate_locations();
        }
        self.selected_drc = None;
        self.selected_antenna = None;
        self.selected_lvs_group = None;
        self.show_all_lvs = false;
        if has_reports {
            self.analysis_load_error = Some(
                "The layout changed after analysis data was loaded. Reload the analyzed layout or rerun analysis to view report locations.".into(),
            );
        }
    }

    pub(super) fn reload_snapshot_analysis(&mut self) {
        self.clock_tree = super::clock_tree::clock_tree_for_scene(self.native_canvas.as_ref());
        self.reload_analysis_reports();
    }

    pub(super) fn reload_analysis_reports(&mut self) {
        self.selected_drc = None;
        self.selected_antenna = None;
        self.selected_lvs_group = None;
        (self.analysis_loader, self.analysis_load_error) = self
            .analysis_paths
            .start_for_scene(self.native_canvas.as_ref());
        self.map_loading = None;
        self.map_requests = None;
        self.active_heatmap = None;
        self.map_catalog = None;
        self.map_source_geometry_epoch = self
            .native_canvas
            .as_ref()
            .map(|canvas| canvas.session().geometry_epoch());
        self.map_catalog_error = None;
        self.selected_map_item = None;
        self.previous_map_item = None;
        self.map_item_error = None;
        self.selected_map_bbox = None;
        self.drc_overlay = None;
        self.antenna_overlay = None;
        self.lvs_analysis = None;
        if let Some(loader) = self.analysis_loader.as_mut() {
            loader.selections = selections;
        } else {
            ReportSelections::default().restore(self);
        }
        self.refresh_timing();
        if !self.analysis_tab_user_selected && self.analysis_tab != AnalysisTab::Timing {
            self.analysis_tab = self.default_analysis_tab();
        }
    }

    pub(super) fn update_step_dock(&mut self) {
        if self.switching_analysis {
            if self.macro_staging.is_none() {
                self.left_dock_tab = Some(self.default_analysis_dock());
            }
            self.switching_analysis =
                self.analysis_loader.is_some() || self.timing_loading.is_some();
        }
    }

    pub(super) fn poll_analysis(&mut self, ctx: &egui::Context) {
        let Some(loader) = &self.analysis_loader else {
            return;
        };
        if loader
            .geometry_epoch
            .zip(self.native_canvas.as_ref())
            .is_some_and(|(epoch, canvas)| epoch != canvas.session().geometry_epoch())
        {
            self.invalidate_layout_reports();
            return;
        }
        let analysis = match loader.receiver.try_recv() {
            Ok(analysis) => analysis,
            Err(mpsc::TryRecvError::Empty) => {
                ctx.request_repaint_after(Duration::from_millis(25));
                return;
            }
            Err(mpsc::TryRecvError::Disconnected) => {
                self.analysis_loader = None;
                self.analysis_load_error =
                    Some("Analysis data loader stopped before returning results".into());
                ReportSelections::default().restore(self);
                self.update_step_dock();
                return;
            }
        };
        self.analysis_loader = None;
        self.analysis_load_error = analysis.drc_load_error;
        if self.timing.is_none() && self.timing_loading.is_none() {
            self.attach_timing_feature_dir(analysis.timing_directory, analysis.timing_manifest);
        }
        self.step_report = analysis.step_report;
        self.drc_overlay = analysis.drc_overlay;
        self.antenna_overlay = analysis.antenna_overlay;
        self.lvs_analysis = analysis.lvs_analysis;
        self.analysis_paths.effective_reports = EffectiveReportPaths {
            drc: self
                .drc_overlay
                .as_ref()
                .and_then(|overlay| overlay.data_path.clone()),
            antenna: self
                .antenna_overlay
                .as_ref()
                .and_then(|overlay| overlay.data_path.clone()),
            lvs: self
                .lvs_analysis
                .as_ref()
                .map(|report| report.data_path().to_path_buf()),
        };
        selections.restore(self);
        self.map_catalog = analysis.map_catalog;
        self.map_catalog_error = analysis.map_catalog_error;
        self.expanded_map_categories = self
            .map_catalog
            .as_ref()
            .and_then(|catalog| catalog.categories.first())
            .map(|category| BTreeSet::from([category.id.clone()]))
            .unwrap_or_default();
        if !self.analysis_tab_user_selected && self.analysis_tab != AnalysisTab::Timing {
            self.analysis_tab = self.default_analysis_tab();
        }
        let default_map = self.map_catalog.as_ref().and_then(|catalog| {
            catalog.default_power_item().or_else(|| {
                catalog
                    .categories
                    .iter()
                    .flat_map(|category| &category.items)
                    .find(|item| {
                        item.label.contains("All layers") || item.label == "total power [W]"
                    })
                    .map(|item| (item.clone(), None))
            })
        });
        if let Some((item, layout)) = default_map {
            self.activate_map_item(&item, layout.as_deref());
        }
        self.update_step_dock();
    }

    pub(super) fn default_analysis_tab(&self) -> AnalysisTab {
        if self.left_dock_tab == Some(LeftDockTab::Clock)
            && self.clock_tree.is_some()
            && self.analysis_tab_user_selected
        {
            AnalysisTab::ClockTree
        } else if self.drc_overlay.is_some() {
            AnalysisTab::Drc
        } else if self.lvs_analysis.is_some() {
            AnalysisTab::Lvs
        } else if self.antenna_overlay.is_some() {
            AnalysisTab::Antenna
        } else if self.map_catalog.is_none() && self.step_report.is_some() {
            AnalysisTab::Report
        } else if self.map_catalog.is_none() && self.clock_tree.is_some() {
            AnalysisTab::ClockTree
        } else if self.map_catalog.is_none() && self.timing.is_some() {
            AnalysisTab::Timing
        } else {
            AnalysisTab::Map
        }
    }
}

#[cfg(test)]
#[allow(dead_code)]
#[path = "../../../../../crates/eccdb-reader/tests/support/viewer_bundle.rs"]
mod binary_fixture;

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn write_native_sidecar(directory: &Path, kind: &str) {
        use chipgeom_format::display::{HEADER_SIZE, MAGIC, RECORDS, VERSION};
        let metadata = serde_json::to_vec(&serde_json::json!({
            "key": kind, "kind": kind, "label": kind,
        }))
        .unwrap();
        let mut asset = Vec::new();
        asset.extend(MAGIC);
        asset.extend(VERSION.to_le_bytes());
        asset.extend(RECORDS.to_le_bytes());
        asset.extend((metadata.len() as u32).to_le_bytes());
        asset.extend(0_u32.to_le_bytes()); // Fixed record size.
        asset.extend(0_u64.to_le_bytes()); // Number of records.
        asset.extend(((HEADER_SIZE + metadata.len()) as u64).to_le_bytes());
        asset.extend(metadata);
        asset.extend(0_u64.to_le_bytes()); // First and last index.
        fs::write(directory.join(format!("{kind}.gdisplay")), asset).unwrap();
    }

    #[test]
    fn native_drc_statistics_keep_locatable_display_findings() {
        use crate::app::tests::temp_snapshot_dir;
        use chipgeom_format::display::{HEADER_SIZE, MAGIC, RECORDS, VERSION};

        let output = temp_snapshot_dir("native_drc_sources");
        let design = output.join("design.edb");
        let feature = output.join("feature");
        let geometry = output.join("geometry");
        fs::create_dir_all(&feature).unwrap();
        fs::create_dir_all(&geometry).unwrap();
        let report = feature.join("drc.step.json");
        fs::write(
            &report,
            r#"{"drc":{"number":3,"distribution":{"Spacing":{"layers":{"M2":{"number":3}}}}}}"#,
        )
        .unwrap();
        let manifest = geometry.join("geometry.manifest");
        fs::write(&manifest, "display.drc=drc.gdisplay\n").unwrap();

        let metadata = br#"{"kind":"drc","key":"drc","label":"DRC"}"#;
        // MessagePack record in the format emitted by the ECC display writer.
        let finding = b"\x87\xa4type\xa7Spacing\xa5layer\xa2M2\xa3llx\x0a\xa3lly\x14\xa3urx\x1e\xa3ury\x28\xa3net\x91\xa2n1";
        let mut bytes = MAGIC.to_vec();
        for field in [VERSION, RECORDS, metadata.len() as u32, 0] {
            bytes.extend(field.to_le_bytes());
        }
        bytes.extend(1_u64.to_le_bytes());
        bytes.extend(((HEADER_SIZE + metadata.len() + finding.len()) as u64).to_le_bytes());
        bytes.extend(metadata);
        bytes.extend(finding);
        bytes.extend(0_u64.to_le_bytes());
        bytes.extend((finding.len() as u64).to_le_bytes());
        let display = geometry.join("drc.gdisplay");
        fs::write(&display, &bytes).unwrap();

        let display_manifest = output.join("display.manifest");
        fs::write(&display_manifest, "display.0000=geometry/drc.gdisplay\n").unwrap();
        let load_native_catalog = || {
            AnalysisData::load(
                AnalysisPaths {
                    manifest: Some(design.clone()),
                    step: Some("14_DRC_ecc".into()),
                    ..Default::default()
                },
                &AnalysisDesign::NativeDesign(design.clone()),
            )
        };
        let catalog_only = load_native_catalog();
        assert!(catalog_only.drc_load_error.is_none());
        assert_eq!(catalog_only.drc_overlay.unwrap().violations[0].nets, ["n1"]);
        fs::remove_file(display_manifest).unwrap();
        let companion_only = load_native_catalog();
        assert!(companion_only.drc_load_error.is_none());
        assert_eq!(
            companion_only.drc_overlay.unwrap().violations[0].nets,
            ["n1"]
        );
        fs::remove_file(&manifest).unwrap();
        let missing = load_native_catalog();
        assert!(missing.drc_overlay.is_none());
        assert!(missing.drc_load_error.unwrap().contains("No DRC report"));
        fs::write(&manifest, "display.drc=drc.gdisplay\n").unwrap();

        let load = || {
            AnalysisData::load(
                AnalysisPaths {
                    manifest: Some(manifest.clone()),
                    drc_data: Some(report.clone()),
                    step: Some("14_DRC_ecc".into()),
                    ..Default::default()
                },
                &AnalysisDesign::NativeDesign(design.clone()),
            )
            .drc_overlay
            .unwrap()
        };
        let overlay = load();
        assert_eq!(overlay.load_error, None);
        let bounds = Rect32 {
            lx: 10,
            ly: 20,
            hx: 30,
            hy: 40,
        };
        assert_eq!(overlay.total_count(), 3);
        let located: Vec<_> = overlay.intersecting(bounds).collect();
        assert_eq!(located.len(), 1);
        assert_eq!(located[0].bbox, bounds);
        assert_eq!(located[0].nets, ["n1"]);

        fs::write(&display, b"broken display").unwrap();
        let broken = load();
        assert_eq!(broken.total_count(), 3);
        assert!(broken.violations.is_empty());
        assert!(broken.load_error.unwrap().contains("drc.gdisplay"));

        fs::write(&manifest, "dbu_per_micron=1000\n").unwrap();
        let stats_only = load();
        assert_eq!(stats_only.load_error, None);
        assert_eq!(stats_only.total_count(), 3);
        assert!(stats_only.violations.is_empty());
        fs::remove_dir_all(output).unwrap();
    }

    #[test]
    fn native_v3_analysis_reads_embedded_drc() {
        let snapshot = binary_fixture::analysis_bundle(Some(2), 120);
        let loader = AnalysisLoader::start(
            AnalysisPaths::default(),
            AnalysisDesign::NativeArchive(snapshot.path().to_path_buf()),
        )
        .unwrap()
        .unwrap();
        let analysis = loader
            .receiver
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        assert_eq!(analysis.drc_load_error, None);
        let overlay = analysis.drc_overlay.unwrap();
        assert_eq!(overlay.load_error, None);
        assert_eq!(overlay.total_count(), 1);
        assert_eq!(overlay.violations[0].drc_type, "spacing");
    }

    fn save_native_analysis_design(directory: &Path) -> PathBuf {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../crates/chip-view-backend/tests/fixtures");
        let session = chip_view_backend::BackendSession::open_lef_def(
            &[fixtures.join("placed_pin.lef").to_str().unwrap().to_owned()],
            fixtures.join("placed_pin.def").to_str().unwrap(),
        )
        .unwrap();
        session
            .save_placement_snapshot(session.revision(), directory.to_str().unwrap())
            .unwrap();
        directory.join("design.edb")
    }

    #[test]
    fn manifest_sidecars_are_scoped_to_their_steps_and_available_to_standalone() {
        let root = crate::app::tests::temp_snapshot_dir("stage_analysis");
        let design = save_native_analysis_design(&root.join("archive"));
        let directory = design.parent().unwrap().join("geometry");
        fs::create_dir(&directory).unwrap();
        let manifest_path = directory.join("geometry.manifest");
        let mut manifest = String::from("dbu_per_micron=1000\ndrc=drc.json\n");
        fs::write(
            directory.join("drc.json"),
            r#"{"drc":{"number":0,"distribution":{}}}"#,
        )
        .unwrap();
        for kind in ["antenna", "lvs", "timing"] {
            write_native_sidecar(&directory, kind);
            manifest.push_str(&format!("display.{kind}={kind}.gdisplay\n"));
        }
        fs::write(&manifest_path, manifest).unwrap();
        let source = manifest_source::resolve(&manifest_path, None)
            .unwrap()
            .unwrap();
        let native = NativeCanvasScene::open(source).unwrap();
        for (step, expected) in [
            (None, [true; 4]),
            (Some("20_Harden_ecc"), [false; 4]),
            (Some("14_DRC_ecc"), [true, false, false, false]),
            (Some("antenna_check"), [false, true, false, false]),
            (Some("lvs"), [false, false, true, false]),
            (Some("STA_ecc"), [false, false, false, true]),
        ] {
            let mut paths = AnalysisPaths {
                step: step.map(str::to_owned),
                ..Default::default()
            };
            let (loader, error) = paths.start_for_scene(Some(&native));
            assert!(error.is_none());
            let data = loader
                .unwrap()
                .receiver
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
            assert_eq!(
                [
                    data.drc_overlay.is_some(),
                    data.antenna_overlay.is_some(),
                    data.lvs_analysis.is_some(),
                    data.timing_directory.is_some(),
                ],
                expected,
                "{step:?}"
            );
        }
        drop(native);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn empty_feature_map_root_falls_back_to_geometry_side_ir_and_power_maps() {
        let root = crate::app::tests::temp_snapshot_dir("fallback_analysis_maps");
        let directory = root.join("archive");
        let design = save_native_analysis_design(&directory);
        let source = manifest_source::resolve_saved(&design, None).unwrap();
        let native = NativeCanvasScene::open(source).unwrap();
        let feature = directory.join("feature");
        fs::create_dir(&feature).unwrap();
        let power = directory.join("power/power_map");
        fs::create_dir_all(&power).unwrap();
        fs::write(
            power.join("layout.csv"),
            "pixel_row,pixel_col,lx,ly,ux,uy\n",
        )
        .unwrap();
        fs::write(power.join("total_power.csv"), "0.1,0.2\n").unwrap();

        let paths = AnalysisPaths {
            map_root: Some(feature.clone()),
            ..Default::default()
        };
        let mut load = || {
            paths
                .start_for_scene(Some(&native))
                .0
                .unwrap()
                .receiver
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
        };
        let catalog = load().map_catalog.unwrap();
        assert_eq!(catalog.categories[0].id, "power_map");
        let ir = directory.join("ir");
        fs::create_dir(&ir).unwrap();
        let report = serde_json::json!({
            "schema": "ecos.emir.ir.v1",
            "coordinate_unit": "dbu",
            "dbu_per_micron": 1000,
            "views": [{"label": "VSS", "kind": "ir", "basis": "final", "unit": "V",
                "items": [{"value": 0.00001, "bboxes": [[2,3,2,3]], "details": {"layer": "MET1"}}]
            }]
        });
        fs::write(ir.join("ir_drop.json"), report.to_string()).unwrap();
        let catalog = load().map_catalog.unwrap();
        assert_eq!(catalog.categories[0].id, "ir_0");

        let density = feature.join("density_map");
        fs::create_dir(&density).unwrap();
        fs::write(density.join("density.csv"), "0.5,0.7\n").unwrap();
        let catalog = load().map_catalog.unwrap();
        assert_eq!(catalog.categories[0].id, "density_map");
        drop(native);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn analysis_report_is_parsed_and_delivered_through_background_channel() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock is after unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "chip-viewer-analysis-loader-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&directory).expect("create analysis loader fixture directory");
        let drc_path = directory.join("drc.json");
        fs::write(&drc_path, r#"{"drc":{"number":0,"distribution":{}}}"#)
            .expect("write DRC report fixture");
        let loader = AnalysisLoader::start(
            AnalysisPaths {
                drc_data: Some(drc_path),
                ..AnalysisPaths::default()
            },
            AnalysisDesign::None,
        )
        .expect("start analysis worker")
        .expect("DRC path requires a worker");
        let analysis = loader
            .receiver
            .recv_timeout(Duration::from_secs(5))
            .expect("receive analysis data");

        assert!(analysis
            .drc_overlay
            .as_ref()
            .is_some_and(|overlay| overlay.load_error.is_none() && overlay.total_count() == 0));
        assert!(analysis.antenna_overlay.is_none());
        assert!(analysis.lvs_analysis.is_none());
        assert!(analysis.map_catalog.is_none());
        assert!(analysis.map_catalog_error.is_none());
        fs::remove_dir_all(directory).expect("remove analysis loader fixture directory");
    }
}
