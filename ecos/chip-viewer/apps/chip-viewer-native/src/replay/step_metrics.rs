//! Select step-specific metrics and supplement missing values from feature reports.
use crate::replay::data::{read, within, Recording};
use serde_json::{json, Value};
use std::{path::Path, sync::mpsc};

pub fn prepare(
    workspace: &Path,
    manifest: &Path,
    step: &str,
    attempt: &str,
) -> mpsc::Receiver<Vec<Value>> {
    let (sender, receiver) = mpsc::channel();
    let workspace = workspace.to_owned();
    let manifest = manifest.to_owned();
    let step = step.to_owned();
    let attempt = attempt.to_owned();
    std::thread::spawn(move || {
        let result = (|| -> anyhow::Result<Vec<Value>> {
            anyhow::ensure!(
                !step.is_empty() && !step.contains(['/', '\\']) && !step.contains(".."),
                "Invalid Replay step name"
            );
            let record = Recording::open(&workspace, &manifest)?;
            anyhow::ensure!(
                record.manifest.attempt_id == attempt,
                "Replay attempt changed"
            );
            let mut metrics = record.manifest.result_metrics.clone();
            let legacy =
                !record.manifest.results_frozen && record.manifest.result_feature_files.is_empty();
            let files = if legacy {
                let owner = record
                    .current_pointer()
                    .ancestors()
                    .nth(4)
                    .ok_or_else(|| anyhow::anyhow!("No feature owner"))?;
                let step = crate::step_name::token(&step);
                [format!("{step}.db.json"), format!("{step}.step.json")]
                    .iter()
                    .filter_map(|name| within(&workspace, &owner.join("feature").join(name)).ok())
                    .collect::<Vec<_>>()
            } else {
                record
                    .manifest
                    .result_feature_files
                    .iter()
                    .map(|path| record.asset(path))
                    .collect::<anyhow::Result<Vec<_>>>()?
            };
            for path in files {
                if legacy {
                    let started = record
                        .manifest
                        .capture_started_fs_ns
                        .or(record.manifest.started_at_unix_ns);
                    let modified = path.metadata()?.modified()?;
                    let published = manifest.metadata()?.modified()?;
                    let stamp = modified.duration_since(std::time::UNIX_EPOCH)?.as_nanos();
                    if modified > published || started.is_none_or(|start| stamp < u128::from(start))
                    {
                        continue;
                    }
                }
                let feature: Value = read(&path)?;
                supplement(&mut metrics, &feature, &path.to_string_lossy());
            }
            record.check_current()?;
            Ok(select(&step, &metrics))
        })();
        let _ = sender.send(result.unwrap_or_default());
    });
    receiver
}
fn supplement(metrics: &mut Vec<Value>, feature: &Value, source: &str) {
    for (id, name, pointer, unit) in [
        ("die_area", "Die area", "/Design Layout/die_area", "um²"),
        ("core_area", "Core area", "/Design Layout/core_area", "um²"),
        (
            "core_utilization",
            "Core utilization",
            "/Design Layout/core_usage",
            "ratio",
        ),
        (
            "instance_count",
            "Instances",
            "/Design Statis/num_instances",
            "count",
        ),
        (
            "io_pin_count",
            "IO pins",
            "/Design Statis/num_iopins",
            "count",
        ),
        (
            "pdn_net_count",
            "Power nets",
            "/Design Statis/num_pdn",
            "count",
        ),
        ("macro_count", "Macros", "/Instances/macros/num", "count"),
        ("macro_area", "Macro area", "/Instances/macros/area", "um²"),
        (
            "filler_count",
            "Filler cells",
            "/Instances/fillers/num",
            "count",
        ),
        (
            "filler_area",
            "Filler area",
            "/Instances/fillers/area",
            "um²",
        ),
        (
            "instance_area",
            "Instance area",
            "/Instances/total/area",
            "um²",
        ),
        (
            "execution_seconds",
            "Execution time",
            "/run/runtime_seconds",
            "s",
        ),
        ("peak_memory_mb", "Peak memory", "/run/peak_memory_mb", "MB"),
    ] {
        if metrics.iter().any(|m| m["id"] == id) {
            continue;
        }
        if let Some(value) = feature
            .pointer(pointer)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
        {
            metrics.push(json!({"id":id,"display_name":name,"value":value,"unit":unit,"source":{"kind":"feature","path":source,"selector":pointer}}));
        }
    }
}
pub fn select(step: &str, metrics: &[Value]) -> Vec<Value> {
    let ids: &[&str] = match super::step_kind(step).as_str() {
        "synthesis" => &[
            "synthesis_cell_area",
            "synthesis_cell_count",
            "synthesis_port_count",
            "synthesis_wire_count",
        ],
        "prefloorplan" => &["die_area", "core_area", "core_utilization", "io_pin_count"],
        "macroplacement" => &["macro_count", "macro_area", "core_utilization", "core_area"],
        "postfloorplan" => &[
            "die_area",
            "core_area",
            "io_pin_count",
            "pdn_net_count",
            "core_utilization",
        ],
        "placement" => &[
            "place_hpwl",
            "place_grwl",
            "placeopt_setup_wns_ns",
            "placeopt_setup_tns_ns",
            "placeopt_hold_wns_ns",
            "placeopt_gr_overflow",
            "place_congestion_egr_overflow_total",
            "place_congestion_egr_overflow_max",
            "place_rudy_utilization_max",
            "instance_count",
            "core_utilization",
        ],
        "preplace" | "diffsizing" | "diffopt" | "diffbuffering" | "timingoptimization" => &[
            "sta_setup_wns",
            "sta_setup_tns",
            "instance_area",
            "instance_count",
            "core_utilization",
        ],
        "legalization" => &["instance_count", "instance_area", "core_utilization"],
        "cts" => &[
            "cts_worst_optimized_skew_ns",
            "cts_worst_max_insertion_latency_ns",
            "cts_buffer_count",
            "clock_wirelength",
            "placeopt_setup_wns_ns",
            "placeopt_hold_wns_ns",
            "clock_count",
            "cts_buffer_area",
            "cts_clock_tree_max_level",
            "cts_skew",
            "cts_insertion_delay",
            "instance_count",
            "core_utilization",
        ],
        "routing" => &[
            "route_dr_total_wirelength",
            "route_dr_total_via_count",
            "route_dr_total_violation_count",
            "route_dr_total_patch_count",
            "route_la_total_overflow",
            "route_wirelength",
            "route_via_count",
            "placeopt_gr_overflow",
            "placeopt_setup_wns_ns",
            "placeopt_hold_wns_ns",
            "placeopt_pre_dr_setup_wns_ns",
            "instance_count",
            "core_utilization",
        ],
        "filler" => &[
            "filler_count",
            "filler_area",
            "instance_count",
            "core_utilization",
        ],
        "sta" => &[
            "sta_setup_wns",
            "sta_setup_tns",
            "sta_hold_wns",
            "sta_hold_tns",
            "sta_frequency_mhz",
            "sta_corner_count",
        ],
        "poweranalysis" => &[
            "power_analysis_total_uw",
            "power_analysis_dynamic_uw",
            "power_analysis_internal_uw",
            "power_analysis_switching_uw",
            "power_analysis_leakage_uw",
        ],
        "rcx" => &[
            "rcx_spef_file_count",
            "rcx_missing_corner_count",
            "rcx_spef_parse_failure_count",
            "rcx_worst_total_capacitance_ff",
            "rcx_worst_total_resistance_ohm",
        ],
        "drc" => &["drc_count"],
        "lvs" => &["lvs_count"],
        "antennacheck" => &["antenna_violation_count", "antenna_count"],
        "lec" | "postroutelec" => &["equivalence"],
        "emir" => &["emir_max_ir_drop", "emir_violation_count"],
        "harden" => &[
            "harden_gds_exists",
            "harden_lef_exists",
            "harden_lib_exists",
            "harden_artifact_missing_count",
        ],
        _ => &[],
    };
    let valid = |m: &&Value| {
        m["value"].as_f64().is_some_and(f64::is_finite)
            || m["value"].as_str().is_some_and(|s| !s.is_empty())
            || m["value"].is_boolean()
    };
    let mut selected = Vec::new();
    if super::step_kind(step) == "poweranalysis"
        && !metrics.iter().any(|m| m["id"] == "power_analysis_total_uw")
    {
        let value = |id: &str| {
            metrics
                .iter()
                .find(|m| m["id"] == id && m["unit"] == "uW")
                .and_then(|m| m["value"].as_f64())
                .filter(|v| v.is_finite())
        };
        if let (Some(dynamic), Some(leakage)) = (
            value("power_analysis_dynamic_uw"),
            value("power_analysis_leakage_uw"),
        ) {
            selected.push(json!({"id":"power_analysis_total_uw","display_name":"Total power","value":dynamic+leakage,"unit":"uW","source":{"kind":"derived","formula":"dynamic_uw + leakage_uw"}}));
        }
    }
    for id in ids {
        if let Some(metric) = metrics.iter().find(|m| m["id"] == *id).filter(valid) {
            selected.push(metric.clone());
        }
    }
    if ids.is_empty() {
        selected.extend(
            metrics
                .iter()
                .filter(|m| m["step_role"] == "primary")
                .filter(valid)
                .take(6)
                .cloned(),
        );
    }
    if selected.is_empty() {
        for id in ["execution_seconds", "peak_memory_mb"] {
            if let Some(m) = metrics.iter().find(|m| m["id"] == id).filter(valid) {
                selected.push(m.clone());
            }
        }
    }
    selected.truncate(6);
    selected
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_feature_reports_require_the_expected_attempt_and_capture_window() {
        use crate::replay::data::tests::Fixture;
        use std::{
            fs,
            time::{Duration, UNIX_EPOCH},
        };

        let fixture = Fixture::new();
        let manifest = "step/output/geometry/replay/attempts/a/manifest.json";
        let pointer = "step/output/geometry/replay/manifest.json";
        fs::create_dir_all(fixture.0.join(manifest).parent().unwrap()).unwrap();
        fs::create_dir_all(fixture.0.join("step/feature")).unwrap();
        fs::copy(fixture.0.join("manifest.json"), fixture.0.join(pointer)).unwrap();
        let mut contents: Value = read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
        contents["capture_started_fs_ns"] = json!(10_000_000_000u64);
        let feature = "step/feature/preFloorplan.db.json";
        fixture.write(feature, json!({"Design Layout":{"die_area":37}}));
        let stamp = |name: &str, time: u64| {
            fs::File::options()
                .write(true)
                .open(fixture.0.join(name))
                .unwrap()
                .set_modified(UNIX_EPOCH + Duration::from_secs(time))
                .unwrap();
        };
        let metrics = |step, attempt| {
            prepare(&fixture.0, &fixture.0.join(manifest), step, attempt)
                .recv_timeout(Duration::from_secs(2))
                .unwrap()
        };
        fixture.write(manifest, contents.clone());
        stamp(manifest, 20);
        stamp(feature, 15);
        assert_eq!(metrics("preFloorplan", "a")[0]["value"], 37.0);
        assert!(metrics("preFloorplan", "b").is_empty());
        for name in [
            "../preFloorplan",
            "dir/preFloorplan",
            "dir\\preFloorplan",
            "a..b",
        ] {
            assert!(metrics(name, "a").is_empty());
        }
        for time in [9, 21] {
            stamp(feature, time);
            assert!(metrics("preFloorplan", "a").is_empty());
        }

        contents["results_frozen"] = json!(true);
        fixture.write(manifest, contents);
        stamp(manifest, 20);
        stamp(feature, 15);
        assert!(metrics("preFloorplan", "a").is_empty());
    }

    #[test]
    fn sta_and_route_do_not_pick_generic_primary_clock_area() {
        let metrics = vec![
            json!({"id":"clock_area","value":7,"step_role":"primary"}),
            json!({"id":"sta_setup_wns","value":-0.2}),
            json!({"id":"route_dr_total_via_count","value":12}),
        ];
        assert_eq!(select("sta", &metrics), vec![metrics[1].clone()]);
        assert_eq!(select("route", &metrics), vec![metrics[2].clone()]);
    }
    #[test]
    fn missing_features_are_not_zero_and_canonical_metrics_win() {
        let mut metrics = vec![json!({"id":"core_area","value":99})];
        supplement(
            &mut metrics,
            &json!({"Design Layout":{"core_area":20,"die_area":30}}),
            "fixture",
        );
        assert_eq!(
            select("preFloorplan", &metrics)
                .iter()
                .map(|m| m["value"].as_f64().unwrap())
                .collect::<Vec<_>>(),
            [30.0, 99.0]
        );
    }

    #[test]
    fn placeopt_placement_cts_and_routing_select_canonical_and_placeopt_metrics() {
        let ids = |step: &str, metrics: &[Value]| -> Vec<String> {
            select(step, metrics)
                .into_iter()
                .filter_map(|m| m["id"].as_str().map(str::to_owned))
                .collect()
        };

        let placement_metrics = vec![
            json!({"id":"place_hpwl","value":1200.0}),
            json!({"id":"placeopt_setup_wns_ns","value":-0.15}),
            json!({"id":"placeopt_setup_tns_ns","value":-1.2}),
            json!({"id":"placeopt_hold_wns_ns","value":0.05}),
            json!({"id":"placeopt_gr_overflow","value":4.0}),
            json!({"id":"core_utilization","value":0.62}),
        ];
        assert_eq!(
            ids("05_placement_placeopt", &placement_metrics),
            vec![
                "place_hpwl",
                "placeopt_setup_wns_ns",
                "placeopt_setup_tns_ns",
                "placeopt_hold_wns_ns",
                "placeopt_gr_overflow",
                "core_utilization",
            ]
        );

        let cts_metrics = vec![
            json!({"id":"cts_worst_optimized_skew_ns","value":0.04}),
            json!({"id":"cts_worst_max_insertion_latency_ns","value":0.32}),
            json!({"id":"cts_buffer_count","value":42.0}),
            json!({"id":"clock_wirelength","value":890.5}),
            json!({"id":"placeopt_setup_wns_ns","value":-0.08}),
            json!({"id":"placeopt_hold_wns_ns","value":0.02}),
            json!({"id":"clock_count","value":1.0}),
        ];
        assert_eq!(
            ids("06_cts_placeopt", &cts_metrics),
            vec![
                "cts_worst_optimized_skew_ns",
                "cts_worst_max_insertion_latency_ns",
                "cts_buffer_count",
                "clock_wirelength",
                "placeopt_setup_wns_ns",
                "placeopt_hold_wns_ns",
            ]
        );

        let placeopt_cts_only = vec![
            json!({"id":"placeopt_setup_wns_ns","value":-0.08}),
            json!({"id":"placeopt_hold_wns_ns","value":0.02}),
            json!({"id":"clock_count","value":1.0}),
            json!({"id":"core_utilization","value":0.64}),
        ];
        assert_eq!(
            ids("06_cts_placeopt", &placeopt_cts_only),
            vec![
                "placeopt_setup_wns_ns",
                "placeopt_hold_wns_ns",
                "clock_count",
                "core_utilization",
            ]
        );

        let routing_metrics = vec![
            json!({"id":"route_wirelength","value":4500.0}),
            json!({"id":"route_via_count","value":912.0}),
            json!({"id":"placeopt_gr_overflow","value":0.0}),
            json!({"id":"placeopt_setup_wns_ns","value":-0.03}),
            json!({"id":"placeopt_hold_wns_ns","value":0.04}),
            json!({"id":"placeopt_pre_dr_setup_wns_ns","value":-0.05}),
        ];
        assert_eq!(
            ids("07_routing_placeopt", &routing_metrics),
            vec![
                "route_wirelength",
                "route_via_count",
                "placeopt_gr_overflow",
                "placeopt_setup_wns_ns",
                "placeopt_hold_wns_ns",
                "placeopt_pre_dr_setup_wns_ns",
            ]
        );
    }
}
