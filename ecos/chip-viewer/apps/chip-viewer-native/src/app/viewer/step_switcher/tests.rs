use super::*;
use crate::app::tests::{close_test_loaded_viewer, temp_snapshot_dir, write_empty_snapshot};

fn manifest(root: &Path, name: &str) -> PathBuf {
    let file = root.join(name).join(MANIFEST);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(&file, "").unwrap();
    file
}

#[test]
fn catalog_orders_numbered_steps_numerically_and_skips_hidden_steps() {
    let root = temp_snapshot_dir("numbered_steps");
    let names = [
        "02_pre_floorplan_ecc",
        "10_routing_ecc",
        "13_drc_ecc",
        "20_harden_ecc",
    ];
    for n in names
        .into_iter()
        .rev()
        .chain([".hidden", "101_future", "9_other"])
    {
        manifest(&root, n);
    }
    let catalog = StepCatalog::discover(&root.join(names[2]).join(MANIFEST));
    assert_eq!(catalog.current().unwrap().label, "13 · DRC");
    assert_eq!(
        catalog
            .steps
            .iter()
            .map(|s| s.dir_name.as_str())
            .collect::<Vec<_>>(),
        [
            names[0],
            "9_other",
            names[1],
            names[2],
            names[3],
            "101_future"
        ]
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn unnumbered_catalog_orders_flow_then_unknown_names() {
    let root = temp_snapshot_dir("unnumbered_steps");
    let names = [
        "place_dreamplace",
        "CTS_ecc",
        "route_ecc",
        "drc_ecc",
        "Harden_ecc",
        "alpha",
        "zeta",
    ];
    for n in names.into_iter().rev() {
        manifest(&root, n);
    }
    let catalog = StepCatalog::discover(&root.join(names[1]).join(MANIFEST));
    assert_eq!(
        catalog
            .steps
            .iter()
            .map(|s| s.dir_name.as_str())
            .collect::<Vec<_>>(),
        names
    );
    for (raw, label) in [
        ("07_cts_ecc", "07 · CTS"),
        ("14_antenna_check_ecc", "14 · Antenna Check"),
        ("17_sta_ecc", "17 · STA"),
        ("18_power_analysis_ecc", "18 · Power Analysis"),
        ("19_emir_ecc", "19 · EMIR"),
        ("20_harden_ecc", "20 · Harden"),
        ("timing_optimization_sizer", "Timing Optimization"),
    ] {
        assert_eq!(step_name(raw).2, label);
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn checklist_priority_and_capabilities() {
    for (counts, status) in [
        ([2, 1, 1, 0], Some(Status::Blocked)),
        ([2, 0, 1, 0], Some(Status::Warning)),
        ([2, 0, 0, 1], Some(Status::Warning)),
        ([2, 0, 0, 0], Some(Status::Pass)),
        ([0; 4], None),
    ] {
        let [passed, blocked, attention, unavailable] = counts;
        let checklist_json = serde_json::json!({
            "summary": {"passed": passed, "blocked": blocked, "attention": attention, "unavailable": unavailable}
        });
        assert_eq!(checklist(&checklist_json.to_string()), status);
    }
    let manifest = [
        "drc=x",
        "clock_tree_meta=x",
        "display.timing=x",
        "display.ir=x",
        "display.lvs=x",
        "display.antenna=x",
        "display.report=x",
    ]
    .join("\n");
    assert_eq!(
        badges(&manifest, None),
        ["ANT", "CTS", "DRC", "LVS", "MAP", "RPT", "STA"]
    );
}

#[test]
fn switch_commits_analysis_configuration_only_on_success_and_guards_dirty_edits() {
    let (root, mut viewer) = close_test_loaded_viewer("switch_steps");
    let path = manifest(&root, "13_drc_ecc");
    let catalog = StepCatalog::discover(&path);
    let entry = catalog.current().unwrap();
    viewer.analysis_paths.step = Some("old".into());
    viewer.analysis_paths.overrides.drc_data = true;
    viewer.analysis_paths.drc_data = Some(root.join("old.json"));
    viewer.explicit_timing_feature = Some((root.clone(), timing::TimingSource::Directory));
    viewer.session_dirty = true;
    viewer.switch_to_step(entry);
    assert!(viewer.pending_reload.is_none());
    viewer.session_dirty = false;
    let wait = |viewer: &mut LoadedViewer| {
        let deadline = Instant::now() + Duration::from_secs(15);
        while viewer.pending_reload.is_some() {
            assert!(Instant::now() < deadline);
            viewer.poll_reload();
            thread::sleep(Duration::from_millis(2));
        }
    };
    viewer.switch_to_step(entry);
    wait(&mut viewer);
    assert_eq!(viewer.analysis_paths.step.as_deref(), Some("old"));
    assert!(viewer.explicit_timing_feature.is_some());
    write_empty_snapshot(path.parent().unwrap(), false);
    viewer.switch_to_step(entry);
    wait(&mut viewer);
    assert_eq!(viewer.analysis_paths.step.as_deref(), Some("13_drc_ecc"));
    assert!(viewer.analysis_paths.drc_data.is_none() && !viewer.analysis_paths.overrides.drc_data);
    assert!(viewer.explicit_timing_feature.is_none());
    assert_eq!(viewer.left_dock_tab, Some(LeftDockTab::Query));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn step_handoff_preserves_matching_cameras_and_reselects_the_analysis_dock() {
    let (root, mut viewer) = close_test_loaded_viewer("step_camera_analysis");
    viewer.edit_enabled = false;
    let path = manifest(&root, "13_drc_ecc");
    let geometry = path.parent().unwrap();
    write_empty_snapshot(geometry, false);
    fs::write(
        geometry.join("drc.json"),
        r#"{"drc":{"number":0,"distribution":{}}}"#,
    )
    .unwrap();
    let mut text = fs::read_to_string(&path).unwrap();
    text.push_str("\ndrc=drc.json\n");
    fs::write(&path, text).unwrap();
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 400,
        hy: 200,
    };
    let mut prepared = PreparedViewer::from(ChipViewDb::open(&path).unwrap());
    prepared.stats.bbox = Some(world);
    viewer.stats.bbox = Some(world);
    viewer.pan = egui::vec2(-48., 16.);
    viewer.zoom = 6.;
    viewer.view3d_fitted = true;
    viewer.camera_ctrl_3d.target.distance = 800.;
    viewer.camera_ctrl_3d.target.yaw = 0.9;
    let orbit = viewer.camera_ctrl_3d.target;
    viewer.left_dock_tab = Some(LeftDockTab::Query);
    viewer.replace_step(prepared, "13_drc_ecc", Default::default());
    let deadline = Instant::now() + Duration::from_secs(10);
    let ctx = egui::Context::default();
    while viewer.analysis_loader.is_some() {
        assert!(Instant::now() < deadline);
        viewer.poll_analysis(&ctx);
        thread::sleep(Duration::from_millis(2));
    }
    assert!(viewer.drc_overlay.is_some());
    assert_eq!(viewer.analysis_tab, AnalysisTab::Drc);
    assert_eq!(viewer.left_dock_tab, Some(LeftDockTab::Analysis));
    assert!(viewer.view3d_fitted);
    assert_eq!(viewer.camera_ctrl_3d.target, orbit);
    assert_eq!((viewer.zoom, viewer.pan), (6., egui::vec2(-48., 16.)));

    let lec = manifest(&root, "15_post_route_lec");
    write_empty_snapshot(lec.parent().unwrap(), false);
    fs::write(
        root.join("15_post_route_lec/checklist.json"),
        r#"{"status":"pass","checklist":[]}"#,
    )
    .unwrap();
    viewer.replace_step(
        PreparedViewer::from(ChipViewDb::open(&lec).unwrap()),
        "15_post_route_lec",
        Default::default(),
    );
    while viewer.analysis_loader.is_some() {
        assert!(Instant::now() < deadline);
        viewer.poll_analysis(&ctx);
        thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(viewer.analysis_tab, AnalysisTab::Report);
    assert!(viewer.has_analysis_panel());
    assert_eq!(viewer.left_dock_tab, Some(LeftDockTab::Analysis));

    let filler = manifest(&root, "11_filler_ecc");
    write_empty_snapshot(filler.parent().unwrap(), false);
    for (keep, hx) in [(false, 400), (true, 800)] {
        let mut prepared = PreparedViewer::from(ChipViewDb::open(&filler).unwrap());
        prepared.stats.bbox = Some(Rect32 { hx, ..world });
        viewer.keep_camera_on_step_switch = keep;
        viewer.view3d_fitted = true;
        viewer.replace_step(prepared, "11_filler_ecc", Default::default());
        assert!(!viewer.view3d_fitted);
        assert!(viewer.drc_overlay.is_none());
        assert_eq!(viewer.left_dock_tab, Some(LeftDockTab::Query));
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn clean_step_switch_applies_supplied_edit_domain_after_reload() {
    let (root, mut viewer) = close_test_loaded_viewer("switch-wire-domain");
    viewer.step_catalog = StepCatalog::discover(&manifest(&root, "05_place_ecc"));
    // Published by ECC after the original catalog was built.
    let path = manifest(&root, "10_routing_ecc");
    write_empty_snapshot(path.parent().unwrap(), false);
    let switch = |viewer: &mut LoadedViewer| {
        viewer.request_studio_step(
            "routing",
            &path,
            Default::default(),
            Some(crate::EditDomain::Routing),
        )
    };
    assert!(switch(&mut viewer).unwrap_err().contains("Save or Discard"));
    viewer.session_dirty = false;
    switch(&mut viewer).unwrap();
    assert_eq!(viewer.edit_domain, crate::EditDomain::Macro);
    let deadline = Instant::now() + Duration::from_secs(10);
    while viewer.pending_reload.is_some() {
        viewer.poll_reload();
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(viewer.edit_domain, crate::EditDomain::Routing);
    assert!(viewer.macro_staging.is_none());
    assert_eq!(viewer.left_dock_tab, Some(LeftDockTab::WireEdit));
    assert!(viewer.navigation_guard().is_ok());
    drop(viewer);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn placeopt_catalog_uses_step_names_without_tool_suffixes() {
    let root = temp_snapshot_dir("placeopt_steps");
    let rows = [
        (
            "03_macro_placement_placeopt",
            "macro_placement",
            "03 · Macro Placement",
        ),
        ("05_placement_placeopt", "placement", "05 · Placement"),
        ("06_cts_placeopt", "cts", "06 · CTS"),
        ("07_routing_placeopt", "routing", "07 · Routing"),
        ("08_filler_ecc", "filler", "08 · Filler"),
        ("17_harden_ecc", "harden", "17 · Harden"),
    ];
    for (dir, _, _) in rows.into_iter().rev() {
        manifest(&root, dir);
    }
    let catalog = StepCatalog::discover(&root.join(rows[2].0).join(MANIFEST));
    assert_eq!(
        catalog
            .steps
            .iter()
            .map(|s| (s.dir_name.as_str(), s.step.as_str(), s.label.as_str()))
            .collect::<Vec<_>>(),
        rows
    );
    fs::remove_dir_all(root).unwrap();
}
