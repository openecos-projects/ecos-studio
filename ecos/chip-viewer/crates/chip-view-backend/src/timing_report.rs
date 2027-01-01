use chipgeom_format::replay_analysis::{Analysis, View};

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct TimingFile {
        path: Vec<u8>,
        label: String,
    }

    struct TimingOptionalNumber {
        present: bool,
        value: f64,
    }

    struct TimingReportStage {
        kind: String,
        pin: String,
        instance: String,
        cell: String,
        delay_ns: TimingOptionalNumber,
        arrival_ns: TimingOptionalNumber,
        transition: String,
    }

    struct TimingReportClock {
        virtual_clock: bool,
        source_pin: String,
        endpoint_pin: String,
        network_delay_ns: TimingOptionalNumber,
        has_path: bool,
        stages: Vec<TimingReportStage>,
    }

    struct TimingReportPath {
        source: usize,
        path_id: String,
        corner: String,
        hold: bool,
        path_group: String,
        start_point: String,
        end_point: String,
        launch_clock: String,
        capture_clock: String,
        check_type: String,
        slack_ns: f64,
        arrival_ns: TimingOptionalNumber,
        required_ns: TimingOptionalNumber,
        cppr_ns: TimingOptionalNumber,
        launch: TimingReportClock,
        capture: TimingReportClock,
        stages: Vec<TimingReportStage>,
    }

    struct TimingReportCorner {
        name: String,
        path_count: usize,
        violation_count: usize,
        setup_count: usize,
        hold_count: usize,
        worst_slack_ns: f64,
    }

    struct TimingReport {
        paths: Vec<TimingReportPath>,
        corners: Vec<TimingReportCorner>,
        errors: Vec<String>,
    }

    struct ReplayTimingRow {
        start_point: String,
        end_point: String,
        slack_ns: TimingOptionalNumber,
        hold: bool,
        details_json: String,
    }

    struct ReplayTimingView<'a> {
        timing: bool,
        corner: &'a str,
        path_count: usize,
    }

    struct ReplayTimingKey {
        setup: bool,
        slack: f64,
    }

    struct ReplayTimingGroup {
        views: Vec<usize>,
        path_order: Vec<usize>,
    }

    unsafe extern "C++" {
        include!("timing_report.h");
        fn load_timing_report(files: &[TimingFile]) -> Result<TimingReport>;
        fn read_replay_timing(path: &[u8]) -> Result<Vec<ReplayTimingRow>>;
        fn plan_replay_timing(
            views: &[ReplayTimingView<'_>],
            paths: &[ReplayTimingKey],
        ) -> Vec<ReplayTimingGroup>;
    }
}

pub use ffi::{
    load_timing_report, read_replay_timing, TimingFile, TimingOptionalNumber, TimingReportPath,
    TimingReportStage,
};

pub fn replay_corner_name(view: &View) -> &str {
    view.summary["corner"].as_str().unwrap_or_else(|| {
        view.label
            .rsplit_once(" · ")
            .filter(|(_, kind)| matches!(*kind, "setup" | "hold"))
            .map_or(view.label.as_str(), |(corner, _)| corner)
    })
}

/// Assemble Replay views using the CXX report order, without copying item payloads.
pub fn group_replay_timing(data: &mut Analysis) {
    let mut paths = Vec::new();
    let views: Vec<_> = data
        .views
        .iter()
        .map(|view| {
            let timing = view.kind == "timing";
            if timing {
                paths.extend(view.items.iter().map(|item| {
                    ffi::ReplayTimingKey {
                        setup: item.details["analysis_type"] == "setup",
                        slack: item.details["slack_ns"]
                            .as_f64()
                            .or(item.value)
                            .filter(|value| value.is_finite())
                            .unwrap_or(f64::INFINITY),
                    }
                }));
            }
            ffi::ReplayTimingView {
                timing,
                corner: if timing { replay_corner_name(view) } else { "" },
                path_count: if timing { view.items.len() } else { 0 },
            }
        })
        .collect();
    let plan = ffi::plan_replay_timing(&views, &paths);

    let mut views: Vec<_> = data.views.drain(..).map(Some).collect();
    data.views = plan
        .into_iter()
        .map(|group| {
            let mut sources = group.views.into_iter();
            let mut view = views[sources.next().expect("nonempty timing group")]
                .take()
                .expect("one group per input view");
            if view.kind != "timing" {
                return view;
            }
            view.label = replay_corner_name(&view).to_owned();
            view.summary["corner"] = view.label.clone().into();
            let mut items = Vec::with_capacity(group.path_order.len());
            items.extend(view.items.drain(..).map(Some));
            for source in sources {
                items.extend(
                    views[source]
                        .take()
                        .expect("one group per input view")
                        .items
                        .into_iter()
                        .map(Some),
                );
            }
            view.items.extend(
                group
                    .path_order
                    .into_iter()
                    .map(|index| items[index].take().expect("one position per timing path")),
            );
            view.summary["reported_paths"] = view.items.len().into();
            view
        })
        .collect();
}
