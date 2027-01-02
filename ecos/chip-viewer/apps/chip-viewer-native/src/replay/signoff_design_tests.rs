use super::*;
use crate::replay::data::tests::Fixture;
use serde_json::json;
fn put(f: &Fixture, path: &str, v: Value) {
    std::fs::create_dir_all(f.0.join(path).parent().unwrap()).unwrap();
    f.write(path, v);
}
fn value<'a>(report: &'a DesignReport, label: &str) -> &'a str {
    &report
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|f| f.label == label)
        .unwrap()
        .value
}
#[test]
fn builds_cli_sections_without_text_reports_and_preserves_unknowns() {
    let f = Fixture::new();
    put(
        &f,
        "21_harden_ecc/analysis/qor_metrics.json",
        json!({"metrics":[{"id":"die_area","value":1234.5}]}),
    );
    put(
        &f,
        "21_harden_ecc/feature/Harden.db.json",
        json!({"die_area":9999,"Design Layout":{"core_area":1000,"core_usage":0.4},"Instances":{"total":{"num":42}}}),
    );
    put(
        &f,
        "place_dreamplace/feature/place.json",
        json!({"die_area":5555}),
    );
    let flow = json!({"steps":[{"name":"harden","tool":"ecc","directory":"21_harden_ecc","runtime":"0:2:3","peak memory (mb)":256,"state":"Success"},{"name":"place","tool":"dreamplace"}]});
    let snapshot =
        json!({"parameters":{"design":"gcd","top_module":"gcd","pdk":"ics55","clock_period":10}});
    let mut identity = DesignSummary::default();
    let report = load(&f.0, Some(&flow), Some(&snapshot), &mut identity);
    assert_eq!(
        (&identity.name, report.sections.len(), report.error.as_str()),
        (&"gcd".to_owned(), 8, "")
    );
    assert_eq!(value(&report, "Die Area"), "1,234.50 µm² (0.0012 mm²)");
    assert_eq!(value(&report, "Core Utilization"), "40 %");
    assert_eq!(value(&report, "Total Instances"), "42");
    assert_eq!(value(&report, "Target Clock Period"), "10 ns");
    assert_eq!(value(&report, "Achieved Fmax"), "—");
    assert_eq!(value(&report, "Critical Path Delay"), "—");
    assert_eq!(value(&report, "Hold Slack (WNS / TNS)"), "— / —");
    assert_eq!(value(&report, "DRC Status"), "UNRUN");
    assert_eq!(value(&report, "Total Runtime"), "2m 3s");
    assert!(!f.0.join("signoff").exists());
}
#[test]
fn configured_corners_roll_up_and_ipw_units_match_cli() {
    let f = Fixture::new();
    put(
        &f,
        "config/sta_ecc.json",
        json!({"liberty":[{"corner":"MIN","temperature":"-40.00"}],"signoff":[{"MIN":["Cbest","RCbest"]}]}),
    );
    put(
        &f,
        "18_sta_ecc/analysis/qor_metrics.json",
        json!({"corners":{"MIN_m40/Cbest":{"summary":{"hold":{"wns":-0.1}}}}}),
    );
    put(
        &f,
        "18_sta_ecc/feature/MIN_m40/Cbest/qor_summary.json",
        json!({"summary":{"setup":{"wns":2,"tns":0,"nvp":0},"hold":{"tns":-0.2,"nvp":2}}}),
    );
    put(
        &f,
        "18_sta_ecc/feature/MIN_m40/RCbest/qor_summary.json",
        json!({"summary":{"setup":{"wns":1,"tns":0,"nvp":0}}}),
    );
    put(
        &f,
        "18_sta_ecc/feature/STALE/qor_summary.json",
        json!({"setup_wns":-999}),
    );
    put(&f, "19_power_analysis_ecc/report/unused.json", json!({}));
    std::fs::write(
        f.0.join("19_power_analysis_ecc/report/power_analysis.rpt"),
        "Total Dynamic Power = 500 uW\nCell Leakage Power = 20 nW\nTotal 40 µW 0.2 mW 20 nW 510 μW\n",
    )
    .unwrap();
    let report = load(
        &f.0,
        Some(
            &json!({"steps":[{"name":"sta","tool":"ecc","directory":"18_sta_ecc"},{"name":"power_analysis","tool":"ecc","directory":"19_power_analysis_ecc"}]}),
        ),
        Some(&json!({"parameters":{"clock_period":10}})),
        &mut DesignSummary::default(),
    );
    assert_eq!(report.sections[3].rows.len(), 2);
    assert_eq!(report.sections[3].rows[0].last().unwrap(), "FAIL");
    assert_eq!(value(&report, "Setup Slack (WNS / TNS)"), "1 ns / 0 ns");
    assert_eq!(
        value(&report, "Hold Slack (WNS / TNS)"),
        "-0.10 ns / -0.20 ns"
    );
    assert_eq!(value(&report, "Violating Endpoints (Setup/Hold)"), "0 / 2");
    assert_eq!(value(&report, "Dynamic Power"), "0.50 mW");
    assert_eq!(value(&report, "Total Power"), "0.51 mW");
}
#[test]
fn ics55_v2_discovers_and_summarizes_all_thirteen_signoff_corners() {
    let f = Fixture::new();
    put(
        &f,
        "config/sta_ecc.json",
        json!({
            "liberty": [
                {"corner":"MAX","temperature":125},
                {"corner":"WCL","temperature":-40},
                {"corner":"TYP","temperature":25},
                {"corner":"MIN","temperature":-40},
                {"corner":"ML","temperature":125}
            ],
            "signoff": [{
                "MAX":["Cworst","RCworst"], "WCL":["Cworst","RCworst"],
                "TYP":["TYPICAL"], "MIN":["Cworst","RCworst","Cbest","RCbest"],
                "ML":["Cworst","RCworst","Cbest","RCbest"]
            }]
        }),
    );
    let mut names = [
        "MAX_125/Cworst",
        "MAX_125/RCworst",
        "WCL_m40/Cworst",
        "WCL_m40/RCworst",
        "TYP_25/TYPICAL",
        "MIN_m40/Cworst",
        "MIN_m40/RCworst",
        "MIN_m40/Cbest",
        "MIN_m40/RCbest",
        "ML_125/Cworst",
        "ML_125/RCworst",
        "ML_125/Cbest",
        "ML_125/RCbest",
    ];
    for name in names {
        let setup = if name == "WCL_m40/RCworst" { -2 } else { 1 };
        let hold = if name == "ML_125/RCbest" { -1 } else { 1 };
        put(
            &f,
            &format!("18_sta_ecc/feature/{name}/qor_summary.json"),
            json!({"summary":{
                "setup":{"wns":setup,"tns":setup.min(0),"nvp":u8::from(setup < 0)},
                "hold":{"wns":hold,"tns":hold.min(0),"nvp":u8::from(hold < 0)}
            }}),
        );
    }
    let flow = json!({"steps":[{"name":"sta","directory":"18_sta_ecc","tool":"ecc"}]});
    let report = load(&f.0, Some(&flow), None, &mut DesignSummary::default());
    let rows = &report.sections[3].rows;
    names.sort_unstable();
    assert_eq!(
        rows.iter().map(|r| r[0].as_str()).collect::<Vec<_>>(),
        names
    );
    assert_eq!(rows.iter().filter(|r| r[5] == "PASS").count(), 11);
    assert_eq!(value(&report, "Setup Slack (WNS / TNS)"), "-2 ns / -2 ns");
    assert_eq!(value(&report, "Hold Slack (WNS / TNS)"), "-1 ns / -1 ns");
    assert_eq!(value(&report, "Violating Endpoints (Setup/Hold)"), "1 / 1");
}

#[test]
fn malformed_metrics_do_not_hide_available_sections() {
    let f = Fixture::new();
    put(&f, "Harden_ecc/analysis/qor_metrics.json", json!({}));
    std::fs::write(f.0.join("Harden_ecc/analysis/qor_metrics.json"), "broken").unwrap();
    put(
        &f,
        "Harden_ecc/feature/Harden.db.json",
        json!({"die_area":2000}),
    );
    let flow = json!({"steps":[{"name":"Harden","tool":"ecc"}]});
    let report = load(&f.0, Some(&flow), None, &mut DesignSummary::default());
    assert!(report.error.contains("Invalid signoff JSON"));
    assert_eq!(value(&report, "Die Area"), "2,000 µm² (0.0020 mm²)");
}
#[cfg(unix)]
#[test]
fn rejects_artifact_symlinks_outside_workspace() {
    let f = Fixture::new();
    let outside = Fixture::new();
    put(&outside, "metric.json", json!({"die_area":9999}));
    std::fs::create_dir_all(f.0.join("Harden_ecc/analysis")).unwrap();
    std::os::unix::fs::symlink(
        outside.0.join("metric.json"),
        f.0.join("Harden_ecc/analysis/qor_metrics.json"),
    )
    .unwrap();
    let flow = json!({"steps":[{"name":"Harden","tool":"ecc"}]});
    let report = load(&f.0, Some(&flow), None, &mut DesignSummary::default());
    assert_eq!(value(&report, "Die Area"), "—");
}
#[test]
#[ignore = "requires ECOS_SIGNOFF_TEST_WORKSPACE; reads existing workspace without writes"]
fn existing_workspace_design_is_complete_and_read_only() {
    fn inventory(
        root: &Path,
    ) -> std::collections::BTreeMap<PathBuf, (u64, Option<std::time::SystemTime>)> {
        let mut result = std::collections::BTreeMap::new();
        let mut pending = vec![root.to_path_buf()];
        while let Some(path) = pending.pop() {
            let meta = std::fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                pending.extend(std::fs::read_dir(path).unwrap().map(|e| e.unwrap().path()));
            } else {
                result.insert(path, (meta.len(), meta.modified().ok()));
            }
        }
        result
    }
    let root = PathBuf::from(std::env::var("ECOS_SIGNOFF_TEST_WORKSPACE").unwrap());
    let before = inventory(&root);
    let dashboard = crate::replay::dashboard::Dashboard::load(&root, &[]);
    assert_eq!(
        before,
        inventory(&root),
        "reading cards must not write workspace files"
    );
    assert!(
        dashboard.signoff.details.design_error.is_empty(),
        "{}",
        dashboard.signoff.details.design_error
    );
    let report = DesignReport {
        sections: dashboard.signoff.details.design,
        paths: vec![],
        error: String::new(),
    };
    assert_eq!(report.sections.len(), 8);
    assert!(!report.sections[3].rows.is_empty());
    for label in [
        "Die Area",
        "Core Area",
        "Total Instances",
        "Total Power",
        "Target Clock Period",
        "Routed Wirelength",
    ] {
        assert_ne!(value(&report, label), "—", "{label}");
    }
    for section in report.sections {
        for f in section.fields {
            println!("{} = {}", f.label, f.value);
        }
    }
}

#[test]
fn cts_report_prefers_clock_cell_count_and_preserves_analysis_metrics() {
    let f = Fixture::new();
    let flow = json!({"steps":[{"name":"cts","tool":"ecc","directory":null,"info":{"peak memory (mb)":512}}]});
    put(
        &f,
        "cts_ecc/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"clock_buffers","value":9},{"id":"cts_buffer_count","value":3},
            {"id":"clock_inverter_count","value":2},{"id":"skew_ps","display_name":"Clock Skew","value":4}
        ]}),
    );
    put(
        &f,
        "cts_ecc/feature/raw.json",
        json!({"metrics":[],"clock_cell_count":99}),
    );
    let report = load(&f.0, Some(&flow), None, &mut DesignSummary::default());
    assert_eq!(value(&report, "Clock Buffers"), "99 (—)");
    assert_eq!(value(&report, "Clock Skew"), "4 ps");
    assert_eq!(value(&report, "Peak Memory Usage"), "512 MB");
}

#[test]
fn clock_buffers_fall_back_to_available_counts_in_alias_priority_order() {
    let flow = json!({"steps":[{"name":"cts","tool":"ecc"}]});
    for (metrics, expected) in [
        (
            json!([
                {"id":"clock_buffers","value":9},
                {"id":"cts_buffer_count","value":3},
                {"id":"clock_inverter_count","value":2}
            ]),
            "5 (—)",
        ),
        (json!([{"id":"clock_buffers","value":9}]), "9 (—)"),
        (json!([{"id":"clock_inverter_count","value":2}]), "2 (—)"),
    ] {
        let f = Fixture::new();
        put(
            &f,
            "cts_ecc/analysis/qor_metrics.json",
            json!({"metrics":metrics}),
        );
        let report = load(&f.0, Some(&flow), None, &mut DesignSummary::default());
        assert_eq!(value(&report, "Clock Buffers"), expected, "{metrics}");
    }
}

#[test]
fn placeopt_signoff_reads_indexed_physical_metrics() {
    let f = Fixture::new();
    put(
        &f,
        "05_placement_placeopt/analysis/qor_metrics.json",
        json!({"core_utilization":0.41,"instance_count":40}),
    );
    put(
        &f,
        "06_cts_placeopt/analysis/qor_metrics.json",
        json!({"core_utilization":0.45,"instance_count":45}),
    );
    put(
        &f,
        "07_routing_placeopt/analysis/qor_metrics.json",
        json!({"instance_count":48}),
    );
    let flow = json!({"steps":[
        {"name":"placement","tool":"placeopt","directory":"05_placement_placeopt"},
        {"name":"cts","tool":"placeopt","directory":"06_cts_placeopt"},
        {"name":"routing","tool":"placeopt","directory":"07_routing_placeopt"}
    ]});
    let report = load(&f.0, Some(&flow), None, &mut DesignSummary::default());
    assert_eq!(value(&report, "Core Utilization"), "45 %");
    assert_eq!(value(&report, "Total Instances"), "48");
}

#[test]
fn sta_corners_outrank_conflicting_placeopt_estimates() {
    let f = Fixture::new();
    put(
        &f,
        "config/sta_ecc.json",
        json!({"liberty":[{"corner":"MIN","temperature":"-40.00"}],"signoff":[{"MIN":["Cbest"]}]}),
    );
    // Corner-only STA (no aggregate sta_setup_wns / sta_hold_wns) with failing slacks
    put(
        &f,
        "18_sta_ecc/feature/MIN_m40/Cbest/qor_summary.json",
        json!({"summary":{"setup":{"wns":-0.3,"tns":-1.5,"nvp":4},"hold":{"wns":-0.1,"tns":-0.2,"nvp":2}}}),
    );
    // Conflicting positive PlaceOpt estimates on routing
    put(
        &f,
        "07_routing_placeopt/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"placeopt_setup_wns_ns","value":0.5},
            {"id":"placeopt_setup_tns_ns","value":0.0},
            {"id":"placeopt_hold_wns_ns","value":0.4},
            {"id":"placeopt_hold_tns_ns","value":0.0},
            {"id":"placeopt_gr_overflow","value":3.0}
        ]}),
    );
    let flow = json!({"steps":[
        {"name":"routing","tool":"placeopt","directory":"07_routing_placeopt"},
        {"name":"sta","tool":"ecc","directory":"18_sta_ecc"}
    ]});
    let report = load(
        &f.0,
        Some(&flow),
        Some(&json!({"parameters":{"clock_period":10}})),
        &mut DesignSummary::default(),
    );
    let setup_field = report
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|field| field.label == "Setup Slack (WNS / TNS)")
        .unwrap();
    let hold_field = report
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|field| field.label == "Hold Slack (WNS / TNS)")
        .unwrap();
    assert_eq!(setup_field.value, "-0.30 ns / -1.50 ns");
    assert_eq!(setup_field.note, "VIOLATION");
    assert_eq!(hold_field.value, "-0.10 ns / -0.20 ns");
    assert_eq!(hold_field.note, "VIOLATION");
    assert_eq!(value(&report, "Global Route Overflow"), "3");

    // Without STA, PlaceOpt estimates provide the fallback timing summary.
    let pre_sta_flow =
        json!({"steps":[{"name":"routing","tool":"placeopt","directory":"07_routing_placeopt"}]});
    let pre_sta = load(
        &f.0,
        Some(&pre_sta_flow),
        Some(&json!({"parameters":{"clock_period":10}})),
        &mut DesignSummary::default(),
    );
    assert_eq!(value(&pre_sta, "Setup Slack (WNS / TNS)"), "0.50 ns / 0 ns");
    assert_eq!(value(&pre_sta, "Hold Slack (WNS / TNS)"), "0.40 ns / 0 ns");
}

#[test]
fn feature_only_sta_aggregates_outrank_placeopt_and_placeopt_outranks_post_synthesis() {
    // Case 1: Feature-only sta.step.json (no qor_metrics.json, no corner files)
    // still beats positive PlaceOpt routing observations.
    let f1 = Fixture::new();
    put(
        &f1,
        "18_sta_ecc/feature/sta.step.json",
        json!({
            "sta": {
                "signoff_metrics": {
                    "setup": {"worst_wns_ns": -0.45, "worst_tns_ns": -2.1, "violation_count": 5},
                    "hold": {"worst_wns_ns": -0.15, "worst_tns_ns": -0.35, "violation_count": 2}
                }
            }
        }),
    );
    put(
        &f1,
        "07_routing_placeopt/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"placeopt_setup_wns_ns","value":0.5},
            {"id":"placeopt_setup_tns_ns","value":0.0},
            {"id":"placeopt_hold_wns_ns","value":0.4},
            {"id":"placeopt_hold_tns_ns","value":0.0}
        ]}),
    );
    let flow1 = json!({"steps":[
        {"name":"routing","tool":"placeopt","directory":"07_routing_placeopt"},
        {"name":"sta","tool":"ecc","directory":"18_sta_ecc"}
    ]});
    let report1 = load(
        &f1.0,
        Some(&flow1),
        Some(&json!({"parameters":{"clock_period":10}})),
        &mut DesignSummary::default(),
    );
    let setup1 = report1
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|field| field.label == "Setup Slack (WNS / TNS)")
        .unwrap();
    let hold1 = report1
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|field| field.label == "Hold Slack (WNS / TNS)")
        .unwrap();
    assert_eq!(setup1.value, "-0.45 ns / -2.10 ns");
    assert_eq!(setup1.note, "VIOLATION");
    assert_eq!(hold1.value, "-0.15 ns / -0.35 ns");
    assert_eq!(hold1.note, "VIOLATION");
    assert_eq!(value(&report1, "Violating Endpoints (Setup/Hold)"), "5 / 2");

    // Case 2: Pre-STA workspace with positive POST_SYNTHESIS timing and negative
    // routing PlaceOpt slack surfaces the newer routing PlaceOpt slack.
    let f2 = Fixture::new();
    put(
        &f2,
        "01_synthesis_yosys/feature/post_synthesis/qor_summary.json",
        json!({"summary":{"setup":{"wns":0.8,"tns":0.0,"nvp":0},"hold":{"wns":0.6,"tns":0.0,"nvp":0}}}),
    );
    put(
        &f2,
        "07_routing_placeopt/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"placeopt_setup_wns_ns","value":-0.25},
            {"id":"placeopt_setup_tns_ns","value":-1.1},
            {"id":"placeopt_hold_wns_ns","value":0.05},
            {"id":"placeopt_hold_tns_ns","value":0.0}
        ]}),
    );
    let flow2 = json!({"steps":[
        {"name":"synthesis","tool":"yosys","directory":"01_synthesis_yosys"},
        {"name":"routing","tool":"placeopt","directory":"07_routing_placeopt"}
    ]});
    let report2 = load(
        &f2.0,
        Some(&flow2),
        Some(&json!({"parameters":{"clock_period":10}})),
        &mut DesignSummary::default(),
    );
    let setup2 = report2
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|field| field.label == "Setup Slack (WNS / TNS)")
        .unwrap();
    assert_eq!(setup2.value, "-0.25 ns / -1.10 ns");
    assert_eq!(setup2.note, "VIOLATION");
}

#[test]
fn sta_published_corners_and_flow_states_govern_timing_precedence_and_qor_counts() {
    // 1. Authoritative empty sta_published_corners.json blocks leftover positive
    // corner files from overriding failing PlaceOpt routing estimates.
    let f1 = Fixture::new();
    put(
        &f1,
        "config/sta_ecc.json",
        json!({"liberty":[{"corner":"MIN","temperature":"-40.00"}],"signoff":[{"MIN":["Cbest"]}]}),
    );
    put(
        &f1,
        "14_sta_ecc/feature/sta_published_corners.json",
        json!({"schema_version": 1, "corners": []}),
    );
    put(
        &f1,
        "14_sta_ecc/feature/MIN_m40/Cbest/qor_summary.json",
        json!({"summary":{"setup":{"wns":2.5,"tns":0.0,"nvp":0},"hold":{"wns":1.5,"tns":0.0,"nvp":0}}}),
    );
    put(
        &f1,
        "07_routing_placeopt/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"placeopt_setup_wns_ns","value":-0.4},
            {"id":"placeopt_setup_tns_ns","value":-1.8},
            {"id":"placeopt_hold_wns_ns","value":-0.05},
            {"id":"placeopt_hold_tns_ns","value":-0.1}
        ]}),
    );
    let flow1 = json!({"steps":[
        {"name":"routing","tool":"placeopt","directory":"07_routing_placeopt","state":"Success"},
        {"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success"}
    ]});
    let report1 = load(&f1.0, Some(&flow1), None, &mut DesignSummary::default());
    assert!(report1.sections[3].rows.is_empty());
    let setup1 = report1
        .sections
        .iter()
        .flat_map(|s| &s.fields)
        .find(|field| field.label == "Setup Slack (WNS / TNS)")
        .unwrap();
    assert_eq!(setup1.value, "-0.40 ns / -1.80 ns");
    assert_eq!(setup1.note, "VIOLATION");

    // 2. Published failing corner is discovered even without config/sta_ecc.json
    // or sta.step.json, and outranks positive PlaceOpt estimates.
    let f2 = Fixture::new();
    put(
        &f2,
        "14_sta_ecc/feature/sta_published_corners.json",
        json!({"schema_version": 1, "corners": ["WCL_m40/RCworst"]}),
    );
    put(
        &f2,
        "14_sta_ecc/feature/WCL_m40/RCworst/qor_summary.json",
        json!({"summary":{"setup":{"wns":-0.35,"tns":-2.0,"nvp":7},"hold":{"wns":0.2,"tns":0.0,"nvp":0}}}),
    );
    put(
        &f2,
        "07_routing_placeopt/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"placeopt_setup_wns_ns","value":0.6},
            {"id":"placeopt_setup_tns_ns","value":0.0}
        ]}),
    );
    let flow2 = json!({"steps":[
        {"name":"routing","tool":"placeopt","directory":"07_routing_placeopt","state":"Success"},
        {"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success"}
    ]});
    let report2 = load(&f2.0, Some(&flow2), None, &mut DesignSummary::default());
    assert_eq!(report2.sections[3].rows.len(), 1);
    assert_eq!(report2.sections[3].rows[0][0], "WCL_m40/RCworst");
    assert_eq!(
        value(&report2, "Setup Slack (WNS / TNS)"),
        "-0.35 ns / -2 ns"
    );
    assert_eq!(value(&report2, "Violating Endpoints (Setup/Hold)"), "7 / 0");

    // 3. Unsuccessful STA step excludes stale STA QoR & corner artifacts so
    // current PlaceOpt routing results take precedence.
    let f3 = Fixture::new();
    put(
        &f3,
        "14_sta_ecc/feature/sta_published_corners.json",
        json!({"schema_version": 1, "corners": ["MIN_m40/Cbest"]}),
    );
    put(
        &f3,
        "14_sta_ecc/feature/MIN_m40/Cbest/qor_summary.json",
        json!({"summary":{"setup":{"wns":2.0,"tns":0.0,"nvp":0},"hold":{"wns":1.0,"tns":0.0,"nvp":0}}}),
    );
    put(
        &f3,
        "14_sta_ecc/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"sta_setup_wns","value":2.0},
            {"id":"sta_setup_violation_count","value":0}
        ]}),
    );
    put(
        &f3,
        "07_routing_placeopt/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"placeopt_setup_wns_ns","value":-0.22},
            {"id":"placeopt_setup_tns_ns","value":-0.88}
        ]}),
    );
    let flow3 = json!({"steps":[
        {"name":"routing","tool":"placeopt","directory":"07_routing_placeopt","state":"Success"},
        {"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Failed"}
    ]});
    let report3 = load(&f3.0, Some(&flow3), None, &mut DesignSummary::default());
    assert!(report3.sections[3].rows.is_empty());
    assert_eq!(
        value(&report3, "Setup Slack (WNS / TNS)"),
        "-0.22 ns / -0.88 ns"
    );

    // 4. QoR-only STA workspace resolves canonical sta_{setup,hold}_violation_count.
    let f4 = Fixture::new();
    put(
        &f4,
        "14_sta_ecc/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"sta_setup_wns","value":-0.18},
            {"id":"sta_setup_tns","value":-1.2},
            {"id":"sta_hold_wns","value":-0.04},
            {"id":"sta_hold_tns","value":-0.09},
            {"id":"sta_setup_violation_count","value":12},
            {"id":"sta_hold_violation_count","value":3}
        ]}),
    );
    let flow4 = json!({"steps":[
        {"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success"}
    ]});
    let report4 = load(&f4.0, Some(&flow4), None, &mut DesignSummary::default());
    assert_eq!(
        value(&report4, "Setup Slack (WNS / TNS)"),
        "-0.18 ns / -1.20 ns"
    );
    assert_eq!(
        value(&report4, "Hold Slack (WNS / TNS)"),
        "-0.04 ns / -0.09 ns"
    );
    assert_eq!(
        value(&report4, "Violating Endpoints (Setup/Hold)"),
        "12 / 3"
    );
}

#[test]
fn report_only_published_sta_corners_handle_unavailable_freq_and_prefer_summary() {
    for freq_col in ["~", "450MHz"] {
        let f = Fixture::new();
        put(
            &f,
            "14_sta_ecc/feature/sta_published_corners.json",
            json!({"schema_version": 1, "corners": ["WCL_m40/RCworst"]}),
        );
        let report_path =
            f.0.join("14_sta_ecc/report/WCL_m40/RCworst/qor_summary.rpt");
        std::fs::create_dir_all(report_path.parent().unwrap()).unwrap();
        std::fs::write(
            &report_path,
            format!(
                "clk     1.0 0 0 {freq_col} +0.2  0    0\nSummary 1.0 0 0 {freq_col} -0.3 -0.3  1\n"
            ),
        )
        .unwrap();
        put(
            &f,
            "07_routing_placeopt/analysis/qor_metrics.json",
            json!({"metrics":[
                {"id":"placeopt_setup_wns_ns","value":1.5},
                {"id":"placeopt_setup_tns_ns","value":0.0},
                {"id":"placeopt_hold_wns_ns","value":0.5},
                {"id":"placeopt_hold_tns_ns","value":0.0}
            ]}),
        );
        let flow = json!({"steps":[
            {"name":"routing","tool":"placeopt","directory":"07_routing_placeopt","state":"Success"},
            {"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success"}
        ]});
        let report = load(&f.0, Some(&flow), None, &mut DesignSummary::default());
        assert_eq!(report.sections[3].rows.len(), 1, "freq={freq_col}");
        let hold = report
            .sections
            .iter()
            .flat_map(|s| &s.fields)
            .find(|field| field.label == "Hold Slack (WNS / TNS)")
            .unwrap();
        assert_eq!(hold.value, "-0.30 ns / -0.30 ns", "freq={freq_col}");
        assert_eq!(hold.note, "VIOLATION", "freq={freq_col}");
        assert_eq!(
            value(&report, "Violating Endpoints (Setup/Hold)"),
            "0 / 1",
            "freq={freq_col}"
        );
    }
}

#[cfg(unix)]
#[test]
fn symlinked_in_workspace_sta_published_manifest_is_ignored() {
    let f = Fixture::new();
    put(
        &f,
        "config/sta_ecc.json",
        json!({"liberty":[{"corner":"MIN","temperature":"-40.00"}],"signoff":[{"MIN":["Cbest"]}]}),
    );
    put(
        &f,
        "14_sta_ecc/feature/MIN_m40/Cbest/qor_summary.json",
        json!({"summary":{"setup":{"wns":-0.25,"tns":-1.0,"nvp":3},"hold":{"wns":0.1,"tns":0.0,"nvp":0}}}),
    );
    put(
        &f,
        "unrelated/empty_manifest.json",
        json!({"schema_version": 1, "corners": []}),
    );
    std::os::unix::fs::symlink(
        f.0.join("unrelated/empty_manifest.json"),
        f.0.join("14_sta_ecc/feature/sta_published_corners.json"),
    )
    .unwrap();
    let flow = json!({"steps":[
        {"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success"}
    ]});
    let report = load(&f.0, Some(&flow), None, &mut DesignSummary::default());
    assert_eq!(report.sections[3].rows.len(), 1);
    assert_eq!(
        value(&report, "Setup Slack (WNS / TNS)"),
        "-0.25 ns / -1 ns"
    );
}

#[test]
fn step_state_projection_reconciles_digest_matching_ledgers_and_matches_python_digest() {
    let steps = vec![
        json!({"name":"routing","tool":"placeopt","directory":"07_routing_placeopt","state":"Success","peak memory (mb)":256.5}),
        json!({"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success","info":{"execution":{"run_id":"r1"}}}),
    ];
    assert_eq!(
        metrics::step_results_digest(&steps),
        "sha256:4e179857df5ee9a4cc48ef83d186112560ed4ef8f1e1e082c4efb5e7c0bb32b5"
    );

    // Digest-matching ledger with old Success + current Incomplete state.json excludes stale STA.
    let f = Fixture::new();
    put(
        &f,
        "14_sta_ecc/analysis/qor_metrics.json",
        json!({"metrics":[{"id":"sta_setup_wns","value":2.0},{"id":"sta_setup_tns","value":0.0}]}),
    );
    put(
        &f,
        "14_sta_ecc/state.json",
        json!({"schema_version":1,"step":"sta","tool":"ecc","state":"Incomplete"}),
    );
    put(
        &f,
        "07_routing_placeopt/analysis/qor_metrics.json",
        json!({"metrics":[
            {"id":"placeopt_setup_wns_ns","value":-0.31},
            {"id":"placeopt_setup_tns_ns","value":-1.4}
        ]}),
    );
    let digest = metrics::step_results_digest(&steps);
    let matching_flow = json!({"schema_version":3,"step_results_digest":digest,"steps":steps});
    let report = load(
        &f.0,
        Some(&matching_flow),
        None,
        &mut DesignSummary::default(),
    );
    assert_eq!(
        value(&report, "Setup Slack (WNS / TNS)"),
        "-0.31 ns / -1.40 ns"
    );

    // Externally edited ledger (digest mismatch) ignores state.json and keeps ledger Success.
    let mismatch_flow = json!({"schema_version":3,"step_results_digest":"sha256:0000","steps":matching_flow["steps"]});
    let report_mismatch = load(
        &f.0,
        Some(&mismatch_flow),
        None,
        &mut DesignSummary::default(),
    );
    assert_eq!(
        value(&report_mismatch, "Setup Slack (WNS / TNS)"),
        "2 ns / 0 ns"
    );

    // Stale Success in state.json never resurrects a Failed ledger step.
    let f2 = Fixture::new();
    put(
        &f2,
        "14_sta_ecc/analysis/qor_metrics.json",
        json!({"metrics":[{"id":"sta_setup_wns","value":2.0}]}),
    );
    put(
        &f2,
        "14_sta_ecc/state.json",
        json!({"schema_version":1,"step":"sta","tool":"ecc","state":"Success"}),
    );
    let failed_steps =
        vec![json!({"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Failed"})];
    let failed_flow = json!({
        "schema_version": 3,
        "step_results_digest": metrics::step_results_digest(&failed_steps),
        "steps": failed_steps
    });
    let report_failed = load(
        &f2.0,
        Some(&failed_flow),
        None,
        &mut DesignSummary::default(),
    );
    assert_eq!(value(&report_failed, "Setup Slack (WNS / TNS)"), "— / —");

    // Python float canonicalization: 1e-5, 0.00001, 128.00, 1.28e2 match Python json.dumps.
    let float_steps_a = vec![
        json!({"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success","peak memory (mb)":1e-5}),
    ];
    let float_steps_b = vec![
        json!({"name":"sta","tool":"ecc","directory":"14_sta_ecc","state":"Success","peak memory (mb)":0.00001}),
    ];
    assert_eq!(
        metrics::step_results_digest(&float_steps_a),
        metrics::step_results_digest(&float_steps_b)
    );
    let sci_steps = vec![
        json!({"name":"cts","tool":"placeopt","directory":"06_cts_placeopt","state":"Success","peak memory (mb)":1.28e2,"info":{"execution":{"run_id":"r2"},"other":"ignored"}}),
    ];
    assert_eq!(
        metrics::step_results_digest(&sci_steps),
        "sha256:9284f696243aeea5195d2f18f3ef1ed1dad3917a67088d7ecf2caff8a9ae3d57"
    );
    // Exact IEEE round-half-to-even tie-breaking matches Python json.dumps (1.0000076293945312).
    let tie_steps = vec![
        json!({"name":"cts","tool":"placeopt","directory":"06_cts_placeopt","state":"Success","peak memory (mb)":f64::from_bits(0x3ff0_0008_0000_0000)}),
    ];
    assert_eq!(
        metrics::step_results_digest(&tie_steps),
        "sha256:72add340114c2d1ff57155e46413dfb1ed0d2456519014b6a1461243f03143c0"
    );

    // Reconciled flow propagates to Section 8 execution rows, Dashboard QoR freshness, and Harden state.
    let f3 = Fixture::new();
    let dash_steps =
        vec![json!({"name":"harden","tool":"ecc","directory":"17_harden_ecc","state":"Success"})];
    let dash_flow = json!({
        "schema_version": 3,
        "step_results_digest": metrics::step_results_digest(&dash_steps),
        "steps": dash_steps
    });
    put(&f3, "home/flow.json", dash_flow.clone());
    put(
        &f3,
        "home/qor_report.json",
        json!({"flow_steps":{"harden":"Success"},"scalar_summary":{"final_score":95.0,"status":"pass"}}),
    );
    put(
        &f3,
        "17_harden_ecc/state.json",
        json!({"schema_version":1,"step":"harden","tool":"ecc","state":"Incomplete"}),
    );
    let dash_report = load(&f3.0, Some(&dash_flow), None, &mut DesignSummary::default());
    assert_eq!(dash_report.sections[7].rows[0][4], "Incomplete");
    let dashboard = crate::replay::dashboard::Dashboard::load(&f3.0, &[]);
    assert_eq!(dashboard.signoff.design.harden_state, "Incomplete");
    assert_eq!(dashboard.score, None);
}
