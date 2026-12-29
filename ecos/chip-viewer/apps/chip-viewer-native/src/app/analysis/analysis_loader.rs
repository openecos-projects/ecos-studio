use super::*;

#[derive(Clone, Default)]
pub(super) struct AnalysisPaths {
    pub(super) report_directory: Option<PathBuf>,
    pub(super) manifest: Option<PathBuf>,
    pub(super) overrides: ExplicitSidecarOverrides,
    pub(super) drc_data: Option<PathBuf>,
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
    pub(super) fn start_for(
        &mut self,
        db: &ChipViewDb,
    ) -> (Option<AnalysisLoader>, Option<String>) {
        let mut paths = self.clone();
        let manifest = db.snapshot().manifest();
        paths.report_directory = step_report::step_directory(&manifest.path).map(Path::to_owned);
        let has_sibling_timing = paths.owns_manifest_sidecar("timing")
            && manifest.path.with_file_name("timing_paths.json").is_file();
        paths.manifest =
            (!manifest.display.is_empty() || has_sibling_timing).then(|| manifest.path.clone());
        if paths.owns_manifest_sidecar("drc") && !paths.overrides.drc_data {
            paths.drc_data = manifest.drc.clone().or(paths.drc_data);
        }
        self.effective_reports.drc.clone_from(&paths.drc_data);
        // Keep paths discovered by the previous worker until the new worker resolves them.
        if paths.overrides.antenna_data || self.effective_reports.antenna.is_none() {
            self.effective_reports
                .antenna
                .clone_from(&paths.antenna_data);
        }
        if paths.overrides.lvs_data || self.effective_reports.lvs.is_none() {
            self.effective_reports.lvs.clone_from(&paths.lvs_data);
        }
        paths.fallback_map_roots = [
            manifest
                .path
                .parent()
                .map(|parent| parent.join("ir"))
                .filter(|root| root.join("ir_drop.json").is_file()),
            crate::map_data::power_map_root(&manifest.path),
        ];
        match AnalysisLoader::start(paths) {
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
}

impl AnalysisData {
    fn load(mut paths: AnalysisPaths) -> Self {
        let manifest_directory = paths.manifest.as_deref().map(|manifest| {
            manifest
                .parent()
                .filter(|parent| !parent.as_os_str().is_empty())
                .unwrap_or_else(|| Path::new("."))
        });
        let mut timing_directory = manifest_directory
            .filter(|directory| {
                paths.owns_manifest_sidecar("timing")
                    && directory.join("timing_paths.json").is_file()
            })
            .map(Path::to_path_buf);
        let maps = paths
            .manifest
            .as_deref()
            .map(crate::geometry_maps::assets)
            .transpose();
        let mut native_maps = Vec::new();
        let mut native_error = None;
        match maps {
            Ok(Some(assets)) => {
                for (path, asset) in &assets {
                    match asset.metadata["kind"].as_str() {
                        Some(kind @ "antenna")
                            if paths.owns_manifest_sidecar(kind)
                                && !paths.overrides.antenna_data =>
                        {
                            paths.antenna_data = Some(path.clone());
                        }
                        Some(kind @ "lvs")
                            if paths.owns_manifest_sidecar(kind) && !paths.overrides.lvs_data =>
                        {
                            paths.lvs_data = Some(path.clone());
                        }
                        Some(kind @ "timing") if paths.owns_manifest_sidecar(kind) => {
                            timing_directory = manifest_directory.map(Path::to_path_buf);
                        }
                        _ => {}
                    }
                }
                native_maps = crate::geometry_maps::categories(&assets);
            }
            Ok(None) => {}
            Err(error) => native_error = Some(error.to_string()),
        }
        let (map_catalog, map_catalog_error) =
            if !native_maps.is_empty() && !paths.overrides.map_root {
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
        Self {
            step_report: paths
                .report_directory
                .as_deref()
                .and_then(step_report::StepReport::load),
            drc_overlay: DrcOverlay::load(paths.drc_data, paths.drc_stats),
            antenna_overlay: if paths.overrides.antenna_stats || paths.antenna_data.is_some() {
                AntennaOverlay::load(paths.antenna_data, paths.antenna_stats)
            } else {
                None
            },
            lvs_analysis: lvs::LvsAnalysis::load(paths.lvs_data),
            map_catalog,
            map_catalog_error,
            timing_directory,
        }
    }
}

#[cfg(test)]
#[derive(Debug, PartialEq, Eq)]
pub(super) struct TestAnalysisSummary {
    pub(super) drc_count: Option<usize>,
    pub(super) drc_error: Option<String>,
    pub(super) antenna_count: Option<usize>,
    pub(super) antenna_error: Option<String>,
    pub(super) lvs_anomalies: Option<usize>,
    pub(super) map_count: usize,
    pub(super) map_error: Option<String>,
    pub(super) has_timing_dir: bool,
    pub(super) has_step_report: bool,
}

#[cfg(test)]
pub(super) fn load_analysis_summary_for_test(
    step: Option<&str>,
    db: &ChipViewDb,
) -> TestAnalysisSummary {
    let mut paths = AnalysisPaths {
        step: step.map(str::to_owned),
        ..AnalysisPaths::default()
    };
    let manifest = db.snapshot().manifest();
    paths.report_directory = step_report::step_directory(&manifest.path).map(Path::to_owned);
    let has_sibling_timing = paths.owns_manifest_sidecar("timing")
        && manifest.path.with_file_name("timing_paths.json").is_file();
    paths.manifest =
        (!manifest.display.is_empty() || has_sibling_timing).then(|| manifest.path.clone());
    if paths.owns_manifest_sidecar("drc") {
        paths.drc_data = manifest.drc.clone();
    }
    paths.fallback_map_roots = [
        manifest
            .path
            .parent()
            .map(|parent| parent.join("ir"))
            .filter(|root| root.join("ir_drop.json").is_file()),
        crate::map_data::power_map_root(&manifest.path),
    ];
    let data = AnalysisData::load(paths);
    TestAnalysisSummary {
        drc_count: data.drc_overlay.as_ref().map(|o| o.violations.len()),
        drc_error: data.drc_overlay.and_then(|o| o.load_error),
        antenna_count: data.antenna_overlay.as_ref().map(|o| o.violations.len()),
        antenna_error: data.antenna_overlay.and_then(|o| o.load_error),
        lvs_anomalies: data.lvs_analysis.as_ref().map(|l| l.anomaly_count()),
        map_count: data
            .map_catalog
            .as_ref()
            .map_or(0, |c| c.categories.iter().map(|cat| cat.items.len()).sum()),
        map_error: data.map_catalog_error,
        has_timing_dir: data.timing_directory.is_some(),
        has_step_report: data.step_report.is_some(),
    }
}

pub(super) struct AnalysisLoader {
    pub(super) report_only: bool,
    receiver: Receiver<AnalysisData>,
    selections: ReportSelections,
}

impl AnalysisLoader {
    pub(super) fn start(paths: AnalysisPaths) -> std::io::Result<Option<Self>> {
        let report_only = [
            &paths.manifest,
            &paths.drc_data,
            &paths.drc_stats,
            &paths.antenna_data,
            &paths.antenna_stats,
            &paths.lvs_data,
            &paths.map_root,
        ]
        .into_iter()
        .all(Option::is_none)
            && paths.fallback_map_roots.iter().all(Option::is_none);
        if report_only && paths.report_directory.is_none() {
            return Ok(None);
        }
        let (sender, receiver) = mpsc::channel();
        thread::Builder::new()
            .name("chip-viewer-analysis".into())
            .spawn(move || {
                let _ = sender.send(AnalysisData::load(paths));
            })?;
        Ok(Some(Self {
            report_only,
            receiver,
            selections: ReportSelections::default(),
        }))
    }
}

#[derive(Default)]
struct ReportSelections {
    drc: Option<DrcViolation>,
    antenna: Option<AntennaViolation>,
    lvs: Option<(String, String)>,
}

impl ReportSelections {
    fn capture(viewer: &LoadedViewer) -> Self {
        Self {
            drc: viewer
                .selected_drc
                .and_then(|id| viewer.drc_overlay.as_ref()?.violations.get(id))
                .cloned(),
            antenna: viewer
                .selected_antenna
                .and_then(|id| viewer.antenna_overlay.as_ref()?.violations.get(id))
                .cloned(),
            lvs: viewer
                .selected_lvs_group
                .and_then(|index| viewer.lvs_analysis.as_ref()?.group_key(index)),
        }
    }

    fn retain_active(&mut self, viewer: &LoadedViewer) {
        if viewer.selected_drc.is_none() {
            self.drc = None;
        }
        if viewer.selected_antenna.is_none() {
            self.antenna = None;
        }
        if viewer.selected_lvs_group.is_none() {
            self.lvs = None;
        }
    }

    fn restore(mut self, viewer: &mut LoadedViewer) {
        self.retain_active(viewer);
        viewer.selected_drc = self.drc.and_then(|selected| {
            viewer
                .drc_overlay
                .as_ref()?
                .violations
                .iter()
                .find(|violation| violation.same_finding(&selected))
                .map(|violation| violation.id)
        });
        viewer.selected_antenna = self.antenna.and_then(|selected| {
            viewer
                .antenna_overlay
                .as_ref()?
                .violations
                .iter()
                .find(|violation| violation.same_finding(&selected))
                .map(|violation| violation.id)
        });
        viewer.selected_lvs_group = self
            .lvs
            .and_then(|key| viewer.lvs_analysis.as_ref()?.find_group(&key));
    }
}

impl LoadedViewer {
    pub(super) fn reset_report_selections_for_manifest(&mut self) {
        self.analysis_paths.effective_reports = EffectiveReportPaths::default();
        self.analysis_loader = None;
        self.selected_drc = None;
        self.selected_antenna = None;
        self.selected_lvs_group = None;
    }

    pub(super) fn refresh_display_data(&mut self) {
        // A superseded loader owns the identities captured before the overlays were dropped.
        let mut selections = self.analysis_loader.take().map_or_else(
            || ReportSelections::capture(self),
            |loader| loader.selections,
        );
        selections.retain_active(self);
        (self.analysis_loader, self.analysis_load_error) = self.analysis_paths.start_for(&self.db);
        self.map_loading = None;
        self.active_heatmap = None;
        self.map_catalog = None;
        self.map_catalog_error = None;
        self.violations = viewer::ViolationBrowsers::default();
        self.step_report = None;
        self.map_filter.clear();
        self.drc_overlay = None;
        self.antenna_overlay = None;
        self.lvs_analysis = None;
        if let Some(loader) = self.analysis_loader.as_mut() {
            loader.selections = selections;
        } else {
            ReportSelections::default().restore(self);
        }
        self.refresh_timing();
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
        let selections = self.analysis_loader.take().unwrap().selections;
        if let Some(directory) = analysis
            .timing_directory
            .filter(|_| self.explicit_timing_feature.is_none())
        {
            self.start_timing_load(directory, timing::TimingSource::Discover);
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
pub(super) fn write_native_sidecar(directory: &Path, kind: &str) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn manifest_sidecars_are_scoped_to_their_steps_and_available_to_standalone() {
        use crate::app::tests::{temp_snapshot_dir, write_empty_snapshot};
        let directory = temp_snapshot_dir("stage_analysis");
        write_empty_snapshot(&directory, false);
        let manifest_path = directory.join("geometry.manifest");
        let mut manifest = fs::read_to_string(&manifest_path).unwrap();
        manifest.push_str("\ndrc=drc.json\n");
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
        let db = ChipViewDb::open(&manifest_path).unwrap();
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
            let (loader, error) = paths.start_for(&db);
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
        drop(db);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn empty_feature_map_root_falls_back_to_geometry_side_ir_and_power_maps() {
        use crate::app::tests::{temp_snapshot_dir, write_empty_snapshot};
        let directory = temp_snapshot_dir("fallback_analysis_maps");
        write_empty_snapshot(&directory, false);
        let manifest_path = directory.join("geometry.manifest");
        let mut manifest = fs::read_to_string(&manifest_path).unwrap();
        manifest.push_str("dbu_per_micron=1000\n");
        fs::write(&manifest_path, &manifest).unwrap();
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

        let db = ChipViewDb::open(directory.join("geometry.manifest")).unwrap();
        let mut paths = AnalysisPaths {
            map_root: Some(feature.clone()),
            ..Default::default()
        };
        let mut load = || {
            paths
                .start_for(&db)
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
        use sha2::{Digest, Sha256};
        let digest = format!("{:x}", Sha256::digest(manifest.as_bytes()));
        let report = serde_json::json!({
            "schema": "ecos.emir.ir.v1",
            "coordinate_unit": "dbu",
            "dbu_per_micron": 1000,
            "geometry_manifest_sha256": digest,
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
        drop(db);
        fs::remove_dir_all(directory).unwrap();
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
        let loader = AnalysisLoader::start(AnalysisPaths {
            drc_data: Some(drc_path),
            ..AnalysisPaths::default()
        })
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
