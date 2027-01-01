use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use chip_view_backend::timing_report::{
    load_timing_report, TimingFile, TimingOptionalNumber, TimingReportPath, TimingReportStage,
};

const MAX_TIMING_FILES: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimingAnalysisType {
    Setup,
    Hold,
}

impl TimingAnalysisType {
    pub fn label(self) -> &'static str {
        match self {
            Self::Setup => "setup",
            Self::Hold => "hold",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct TimingStage {
    pub kind: String,
    pub pin: String,
    pub instance: String,
    pub cell: String,
    pub delay_ns: Option<f64>,
    pub arrival_ns: Option<f64>,
    pub transition: String,
}

impl TimingStage {
    pub fn local_pin_name(&self) -> &str {
        self.pin
            .rsplit_once(':')
            .map_or(self.pin.as_str(), |(_, pin_name)| pin_name)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct TimingPath {
    pub path_id: String,
    pub corner: String,
    pub analysis_type: TimingAnalysisType,
    pub path_group: String,
    pub start_point: String,
    pub end_point: String,
    pub launch_clock: String,
    pub capture_clock: String,
    pub check_type: String,
    pub slack_ns: f64,
    pub arrival_ns: Option<f64>,
    pub required_ns: Option<f64>,
    pub cppr_ns: Option<f64>,
    pub launch_clock_network_delay_ns: Option<f64>,
    pub capture_clock_network_delay_ns: Option<f64>,
    pub launch_clock_virtual: bool,
    pub launch_clock_source_pin: Option<String>,
    pub launch_clock_endpoint_pin: Option<String>,
    pub launch_clock_path: Option<Vec<TimingStage>>,
    pub capture_clock_virtual: bool,
    pub capture_clock_source_pin: Option<String>,
    pub capture_clock_endpoint_pin: Option<String>,
    pub capture_clock_path: Option<Vec<TimingStage>>,
    pub stages: Vec<TimingStage>,
    pub source_file: PathBuf,
}

impl TimingPath {
    pub fn is_violation(&self) -> bool {
        self.slack_ns < 0.0
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct TimingCorner {
    pub name: String,
    pub path_count: usize,
    pub violation_count: usize,
    pub setup_count: usize,
    pub hold_count: usize,
    pub worst_slack_ns: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TimingAnalysis {
    pub feature_dir: PathBuf,
    pub corners: Vec<TimingCorner>,
    pub paths: Vec<TimingPath>,
    pub load_errors: Vec<String>,
    pub load_error: Option<String>,
}

impl TimingAnalysis {
    pub fn load(feature_dir: &Path) -> Self {
        Self::load_files(feature_dir, discover_timing_files(feature_dir))
    }

    pub fn load_files(feature_dir: &Path, files: Vec<PathBuf>) -> Self {
        let mut analysis = Self {
            feature_dir: feature_dir.to_path_buf(),
            corners: Vec::new(),
            paths: Vec::new(),
            load_errors: Vec::new(),
            load_error: None,
        };

        if files.is_empty() {
            analysis.load_error = Some(format!(
                "No STA timing_paths.json files found under {}",
                feature_dir.display()
            ));
            return analysis;
        }

        let sources = files
            .iter()
            .map(|path| TimingFile {
                path: path.as_os_str().as_encoded_bytes().to_vec(),
                label: path.display().to_string(),
            })
            .collect::<Vec<_>>();
        match load_timing_report(&sources) {
            Ok(report) => {
                analysis.load_errors = report.errors;
                analysis.paths = report
                    .paths
                    .into_iter()
                    .map(|path| {
                        let source = files[path.source].clone();
                        timing_path(path, source)
                    })
                    .collect();
                analysis.corners = report
                    .corners
                    .into_iter()
                    .map(|corner| TimingCorner {
                        name: corner.name,
                        path_count: corner.path_count,
                        violation_count: corner.violation_count,
                        setup_count: corner.setup_count,
                        hold_count: corner.hold_count,
                        worst_slack_ns: corner.worst_slack_ns,
                    })
                    .collect();
            }
            Err(error) => analysis.load_errors.push(error.to_string()),
        }
        if analysis.paths.is_empty() && analysis.load_error.is_none() {
            analysis.load_error = Some(if analysis.load_errors.is_empty() {
                "No timing paths in STA feature data".to_string()
            } else {
                format!(
                    "No usable STA timing data: {}",
                    analysis.load_errors.first().cloned().unwrap_or_default()
                )
            });
        }
        analysis
    }

    pub fn paths_for(&self, corner: &str, analysis_type: Option<TimingAnalysisType>) -> Vec<usize> {
        self.paths
            .iter()
            .enumerate()
            .filter(|(_, path)| {
                path.corner == corner && analysis_type.is_none_or(|kind| path.analysis_type == kind)
            })
            .map(|(index, _)| index)
            .collect()
    }
}

fn discover_timing_files(feature_dir: &Path) -> Vec<PathBuf> {
    let mut files = BTreeSet::new();
    if !feature_dir.is_dir() {
        return Vec::new();
    }
    let push_if_file = |directory: &Path, files: &mut BTreeSet<PathBuf>| {
        let candidate = directory.join("timing_paths.json");
        if candidate.is_file() {
            files.insert(candidate);
        }
    };
    push_if_file(feature_dir, &mut files);
    let Ok(entries) = fs::read_dir(feature_dir) else {
        return Vec::new();
    };
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let directory = entry.path();
        push_if_file(&directory, &mut files);
        let Ok(children) = fs::read_dir(&directory) else {
            continue;
        };
        for child in children.flatten() {
            if child.file_type().is_ok_and(|file_type| file_type.is_dir()) {
                push_if_file(&child.path(), &mut files);
            }
        }
    }
    files.into_iter().take(MAX_TIMING_FILES).collect()
}

fn number(value: TimingOptionalNumber) -> Option<f64> {
    value.present.then_some(value.value)
}

fn pin(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

fn timing_stages(stages: Vec<TimingReportStage>) -> Vec<TimingStage> {
    stages
        .into_iter()
        .map(|stage| TimingStage {
            kind: stage.kind,
            pin: stage.pin,
            instance: stage.instance,
            cell: stage.cell,
            delay_ns: number(stage.delay_ns),
            arrival_ns: number(stage.arrival_ns),
            transition: stage.transition,
        })
        .collect()
}

fn timing_path(path: TimingReportPath, source_file: PathBuf) -> TimingPath {
    TimingPath {
        path_id: path.path_id,
        corner: path.corner,
        analysis_type: if path.hold {
            TimingAnalysisType::Hold
        } else {
            TimingAnalysisType::Setup
        },
        path_group: path.path_group,
        start_point: path.start_point,
        end_point: path.end_point,
        launch_clock: path.launch_clock,
        capture_clock: path.capture_clock,
        check_type: path.check_type,
        slack_ns: path.slack_ns,
        arrival_ns: number(path.arrival_ns),
        required_ns: number(path.required_ns),
        cppr_ns: number(path.cppr_ns),
        launch_clock_network_delay_ns: number(path.launch.network_delay_ns),
        capture_clock_network_delay_ns: number(path.capture.network_delay_ns),
        launch_clock_virtual: path.launch.virtual_clock,
        launch_clock_source_pin: pin(path.launch.source_pin),
        launch_clock_endpoint_pin: pin(path.launch.endpoint_pin),
        launch_clock_path: path
            .launch
            .has_path
            .then(|| timing_stages(path.launch.stages)),
        capture_clock_virtual: path.capture.virtual_clock,
        capture_clock_source_pin: pin(path.capture.source_pin),
        capture_clock_endpoint_pin: pin(path.capture.endpoint_pin),
        capture_clock_path: path
            .capture
            .has_path
            .then(|| timing_stages(path.capture.stages)),
        stages: timing_stages(path.stages),
        source_file,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::data::tests::Fixture;

    fn parse_timing_file_text(path: &Path, text: &str) -> Result<Vec<TimingPath>, String> {
        let fixture = Fixture::new();
        let path = fixture.0.join(path);
        fs::write(&path, text).unwrap();
        let analysis = TimingAnalysis::load_files(&fixture.0, vec![path]);
        match analysis.load_error {
            Some(error) => Err(error),
            None => Ok(analysis.paths),
        }
    }

    fn timing_json(paths: &str) -> String {
        format!(
            r#"{{"schema_version":1,"corner":"MIN_m40/Cworst","path_limit":20,"paths":[{paths}]}}"#
        )
    }

    fn path_json(path_id: &str, analysis_type: &str, slack: f64) -> String {
        format!(
            r#"{{"path_id":"{path_id}","analysis_type":"{analysis_type}","path_group":"clk","start_point":"u0/Q","end_point":"u1/A","launch_clock":"clk","capture_clock":"clk","check_type":"{analysis_type}","slack_ns":{slack},"arrival_ns":2.0,"required_ns":1.0,"cppr_ns":0.0,"launch_clock_network_delay_ns":0.1,"capture_clock_network_delay_ns":0.2,"stages":[{{"kind":"cell_arc","pin":"u0:Q","instance":"u0","cell":"DFF","incremental_delay_ns":0.5,"arrival_ns":0.5,"transition":"rise"}}]}}"#
        )
    }

    #[test]
    fn parser_keeps_negative_zero_and_positive_slack_paths() {
        let json = timing_json(&format!(
            "{},{},{}",
            path_json("setup", "setup", -0.2),
            path_json("hold", "hold", 0.1),
            path_json("zero", "setup", 0.0)
        ));
        let paths = parse_timing_file_text(Path::new("timing_paths.json"), &json).unwrap();
        assert_eq!(
            paths
                .iter()
                .map(TimingPath::is_violation)
                .collect::<Vec<_>>(),
            [true, false, false]
        );
        assert_eq!(paths[0].analysis_type, TimingAnalysisType::Setup);
        assert_eq!(paths[0].stages[0].local_pin_name(), "Q");
    }

    fn write_timing_display(path: &Path, corner: &str, records: &[String]) {
        use chipgeom_format::display::{HEADER_SIZE, MAGIC, RECORDS, VERSION};

        let records: Vec<_> = records
            .iter()
            .map(|record| {
                let value: serde_json::Value = serde_json::from_str(record).unwrap();
                rmp_serde::to_vec_named(&value).unwrap()
            })
            .collect();
        let metadata = serde_json::json!({
            "kind": "timing",
            "key": format!("timing:{corner}"),
            "label": format!("{corner} timing paths"),
            "corner": corner,
        })
        .to_string();
        let index_start =
            HEADER_SIZE + metadata.len() + records.iter().map(Vec::len).sum::<usize>();
        let mut bytes = MAGIC.to_vec();
        bytes.extend(VERSION.to_le_bytes());
        bytes.extend(RECORDS.to_le_bytes());
        bytes.extend((metadata.len() as u32).to_le_bytes());
        bytes.extend(0_u32.to_le_bytes());
        bytes.extend((records.len() as u64).to_le_bytes());
        bytes.extend((index_start as u64).to_le_bytes());
        bytes.extend(metadata.as_bytes());
        for record in &records {
            bytes.extend(record);
        }
        let mut offset = 0_u64;
        bytes.extend(offset.to_le_bytes());
        for record in records {
            offset += record.len() as u64;
            bytes.extend(offset.to_le_bytes());
        }
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn timing_analysis_sorts_and_counts_all_slack_values_in_both_formats() {
        let root =
            std::env::temp_dir().join(format!("chip-viewer-timing-load-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let json = root.join("timing_paths.json");
        let display = root.join("timing.gdisplay");
        let clean_json = root.join("clean.json");
        let clean_display = root.join("clean.gdisplay");
        let records = [
            path_json("positive", "hold", 0.1),
            path_json("negative", "setup", -0.2),
            path_json("zero", "setup", 0.0),
        ];
        let clean_records = [records[0].clone(), records[2].clone()];
        fs::write(&json, timing_json(&records.join(","))).unwrap();
        fs::write(
            &clean_json,
            timing_json(&clean_records.join(",")).replace("MIN_m40/Cworst", "TYP_25/TYPICAL"),
        )
        .unwrap();
        write_timing_display(&display, "MIN_m40/Cworst", &records);
        write_timing_display(&clean_display, "TYP_25/TYPICAL", &clean_records);

        for files in [vec![json, clean_json], vec![display, clean_display]] {
            let analysis = TimingAnalysis::load_files(&root, files);
            assert_eq!(analysis.load_error, None);
            assert!(analysis.load_errors.is_empty());
            assert_eq!(
                analysis
                    .paths
                    .iter()
                    .map(|path| (path.slack_ns, path.is_violation()))
                    .collect::<Vec<_>>(),
                [
                    (-0.2, true),
                    (0.0, false),
                    (0.0, false),
                    (0.1, false),
                    (0.1, false)
                ]
            );
            assert_eq!(
                analysis.corners,
                [
                    TimingCorner {
                        name: "MIN_m40/Cworst".into(),
                        path_count: 3,
                        violation_count: 1,
                        setup_count: 2,
                        hold_count: 1,
                        worst_slack_ns: -0.2,
                    },
                    TimingCorner {
                        name: "TYP_25/TYPICAL".into(),
                        path_count: 2,
                        violation_count: 0,
                        setup_count: 1,
                        hold_count: 1,
                        worst_slack_ns: 0.0,
                    },
                ]
            );
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn replay_timing_display_keeps_type_order_and_raw_details() {
        let fixture = Fixture::new();
        let directory = fixture.0.join("attempts/a");
        let source = directory.join("sta.gdisplay");
        write_timing_display(
            &source,
            "fast",
            &[
                path_json("hold", "hold", -0.8),
                path_json("setup-first", "setup", 0.3),
                path_json("setup-second", "setup", -0.2),
            ],
        );
        fs::write(
            directory.join("geometry.manifest"),
            "schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\nmeta=m\nshapes=s\nowners=o\npayload=p\nnames=n\nname_index=i\nsidmap=a\nview=v\ndisplay.sta=sta.gdisplay\n",
        ).unwrap();
        fixture.write(
            "attempts/a/index.json",
            serde_json::json!({
                "schema":"ecos.replay.analysis.v2", "geometry_display":true, "views":[],
            }),
        );
        let mut recording = fixture.open();
        recording.manifest.analysis = Some("index.json".into());
        recording.manifest.final_geometry = Some("geometry.manifest".into());
        recording.manifest.step = "sta".into();
        let replay = crate::replay::analysis_data::load(&recording).unwrap();
        assert_eq!(replay.views.len(), 2);
        let setup = &replay.views[0];
        assert_eq!(setup.label, "fast · setup");
        assert_eq!(setup.items[0].details["path_id"], "setup-first");
        assert_eq!(setup.items[0].details["stages"][0]["pin"], "u0:Q");
        assert_eq!(setup.items[1].details["path_id"], "setup-second");
        assert_eq!(replay.views[1].label, "fast · hold");
        assert_eq!(replay.views[1].items[0].value, Some(-0.8));
    }

    #[test]
    fn parser_reads_optional_clock_paths() {
        let json = timing_json(
            r#"{"path_id":"clock-path","analysis_type":"setup","path_group":"clk","start_point":"rom_data_1","end_point":"ff:D","launch_clock":"VCLK_clk","capture_clock":"CLK_clk","check_type":"setup","slack_ns":-0.25,"launch_clock_virtual":true,"launch_clock_path":[],"capture_clock_source_pin":"clk","capture_clock_endpoint_pin":"ff:CK","capture_clock_path":[{"kind":"point","pin":"clk","instance":"","cell":"","transition":"rise"},{"kind":"clock_arc","pin":"ff:CK","instance":"ff","cell":"DFF","transition":"rise"}],"stages":[{"kind":"net_arc","pin":"ff:D","instance":"ff","cell":"DFF","incremental_delay_ns":0.2,"arrival_ns":1.0,"transition":"rise"}]}"#,
        );
        let paths = parse_timing_file_text(Path::new("timing_paths.json"), &json).unwrap();
        assert!(paths[0].launch_clock_virtual);
        assert_eq!(paths[0].launch_clock_path.as_deref(), Some(&[][..]));
        assert_eq!(paths[0].capture_clock_source_pin.as_deref(), Some("clk"));
        assert_eq!(
            paths[0].capture_clock_endpoint_pin.as_deref(),
            Some("ff:CK")
        );
        assert_eq!(paths[0].capture_clock_path.as_ref().unwrap().len(), 2);
    }

    #[test]
    fn parser_keeps_legacy_clock_fields_optional() {
        let paths = parse_timing_file_text(
            Path::new("timing_paths.json"),
            &timing_json(&path_json("legacy", "setup", -0.2)),
        )
        .unwrap();
        assert_eq!(paths[0].launch_clock_path, None);
        assert_eq!(paths[0].capture_clock_path, None);
    }

    #[test]
    fn parser_rejects_non_finite_stage_delay() {
        let json = timing_json(
            r#"{"path_id":"bad","analysis_type":"setup","path_group":"clk","start_point":"u0/Q","end_point":"u1/A","launch_clock":"clk","capture_clock":"clk","check_type":"setup","slack_ns":-0.2,"stages":[{"kind":"cell_arc","pin":"u0:Q","instance":"u0","cell":"DFF","incremental_delay_ns":1e999,"arrival_ns":0.5,"transition":"rise"}]}"#,
        );
        assert!(parse_timing_file_text(Path::new("timing_paths.json"), &json).is_err());
    }

    #[test]
    fn parser_accepts_port_point_without_cell() {
        let json = timing_json(
            r#"{"path_id":"port-path","analysis_type":"setup","path_group":"clk","start_point":"rom_data_1","end_point":"u1/A","launch_clock":"clk","capture_clock":"clk","check_type":"setup","slack_ns":-0.2,"stages":[{"kind":"point","pin":"rom_data_1","instance":"","cell":"","incremental_delay_ns":0.0,"arrival_ns":6.0,"transition":"rise"}]}"#,
        );
        let paths = parse_timing_file_text(Path::new("timing_paths.json"), &json).unwrap();
        assert_eq!(paths.len(), 1);
        assert_eq!(paths[0].stages[0].pin, "rom_data_1");
        assert!(paths[0].stages[0].cell.is_empty());
    }

    #[test]
    fn parser_accepts_output_port_net_arc_without_cell() {
        let json = timing_json(
            r#"{"path_id":"output-port","analysis_type":"hold","path_group":"clk","start_point":"u0:Q","end_point":"spi_mosi","launch_clock":"clk","capture_clock":"clk","check_type":"hold","slack_ns":0.1,"stages":[{"kind":"net_arc","pin":"spi_mosi","instance":"","cell":"","incremental_delay_ns":0.04,"arrival_ns":0.78,"transition":"rise"}]}"#,
        );
        let paths = parse_timing_file_text(Path::new("timing_paths.json"), &json).unwrap();
        let stage = &paths[0].stages[0];
        assert_eq!(stage.pin, "spi_mosi");
        assert_eq!(stage.delay_ns, Some(0.04));
        assert!(stage.instance.is_empty() && stage.cell.is_empty());
    }

    #[test]
    fn corners_are_summarized_from_kept_paths() {
        let fixture = Fixture::new();
        let report = fixture.0.join("timing_paths.json");
        let duplicate = fixture.0.join("duplicate.json");
        let corrupt = fixture.0.join("corrupt.json");
        fs::write(
            &report,
            timing_json(&format!(
                "{},{},{}",
                path_json("setup-a", "setup", -0.4),
                path_json("hold-a", "hold", -0.1),
                path_json("setup-b", "setup", -0.8)
            )),
        )
        .unwrap();
        fs::write(&duplicate, timing_json(&path_json("hold-a", "hold", -0.9))).unwrap();
        fs::write(
            &corrupt,
            timing_json(&format!(
                "{},{}",
                path_json("valid-before-invalid", "setup", -1.0),
                path_json("bad", "other", -0.1),
            )),
        )
        .unwrap();
        let analysis = TimingAnalysis::load_files(&fixture.0, vec![report, corrupt, duplicate]);
        assert!(analysis.load_error.is_none());
        assert_eq!(analysis.load_errors.len(), 2);
        assert_eq!(analysis.paths.len(), 3);
        assert_eq!(analysis.corners.len(), 1);
        assert_eq!(analysis.corners[0].violation_count, 3);
        assert_eq!(analysis.corners[0].setup_count, 2);
        assert_eq!(analysis.corners[0].hold_count, 1);
        assert_eq!(analysis.corners[0].worst_slack_ns, -0.8);
    }

    #[test]
    fn discovery_reads_two_feature_levels() {
        let root = std::env::temp_dir().join(format!(
            "chip-viewer-timing-discovery-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let nested = root.join("MIN_m40").join("Cworst");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("timing_paths.json"), "{}").unwrap();
        let files = discover_timing_files(&root);
        assert_eq!(files, vec![nested.join("timing_paths.json")]);
        fs::remove_dir_all(root).unwrap();
    }
}
