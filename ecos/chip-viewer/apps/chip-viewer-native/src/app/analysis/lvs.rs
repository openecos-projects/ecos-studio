use std::path::PathBuf;

use chip_model::Rect32;
use eframe::egui;

use super::{
    contextual_map_focus_bbox, ecos_accent, ecos_text_primary, ecos_text_secondary, ecos_warning,
    info_panel_label, section_heading, FocusTransition, LoadedViewer, PendingFocus,
};

pub(super) struct LvsAnalysis {
    filter: String,
    type_filter: Option<String>,
    data_path: PathBuf,
    run_state: Option<String>,
    summary_counts: Vec<(String, usize)>,
    connectivity: Vec<LvsConnectivityAnomaly>,
    entities: Vec<LvsEntityAnomaly>,
    groups: Vec<LvsFaultGroup>,
    bbox: Option<Rect32>,
    geometry: chip_view_backend::LvsGeometryHandle,
    load_error: Option<String>,
}

pub(super) enum LvsSidebarAction {
    ToggleShowAll,
    Highlight(String),
    Select(usize),
}

#[derive(Debug, PartialEq)]
struct LvsConnectivityAnomaly {
    name: String,
    total: usize,
    open: usize,
    open_percentage: f64,
    short: usize,
    short_percentage: f64,
}

#[derive(Debug, PartialEq)]
struct LvsEntityAnomaly {
    entity: String,
    def_count: i64,
    netlist_count: i64,
    difference: i64,
}

#[derive(Debug, PartialEq)]
struct LvsFaultGroup {
    violation_type: String,
    net: String,
    component_count: usize,
    component_examples: Vec<usize>,
    terminal_count: usize,
    shape_count: usize,
    bbox: Option<Rect32>,
    terminal_examples: Vec<String>,
}

impl LvsAnalysis {
    pub(super) fn invalidate_locations(&mut self) {
        self.bbox = None;
        self.geometry = chip_view_backend::LvsGeometryHandle::null();
        for group in &mut self.groups {
            group.bbox = None;
        }
    }

    pub(super) fn load(data_path: Option<PathBuf>) -> Option<Self> {
        let data_path = data_path?;
        let report = data_path
            .to_str()
            .ok_or_else(|| "LVS report path is not UTF-8".to_owned())
            .and_then(|path| chip_view_backend::load_lvs(path).map_err(|error| error.to_string()));
        Some(match report {
            Ok(report) => Self {
                data_path,
                run_state: report.has_run_state.then_some(report.run_state),
                connectivity: report
                    .connectivity
                    .into_iter()
                    .map(|row| LvsConnectivityAnomaly {
                        name: row.name,
                        total: row.total,
                        open: row.open,
                        open_percentage: row.open_percentage,
                        short: row.short_count,
                        short_percentage: row.short_percentage,
                    })
                    .collect(),
                entities: report
                    .entities
                    .into_iter()
                    .map(|row| LvsEntityAnomaly {
                        entity: row.entity,
                        def_count: row.def_count,
                        netlist_count: row.netlist_count,
                        difference: row.difference,
                    })
                    .collect(),
                groups: report
                    .groups
                    .into_iter()
                    .map(|row| LvsFaultGroup {
                        violation_type: row.violation_type,
                        net: row.net,
                        component_count: row.component_count,
                        component_examples: row.component_examples,
                        terminal_count: row.terminal_count,
                        shape_count: row.shape_count,
                        bbox: row.has_bbox.then(|| rect32(row.bbox)),
                        terminal_examples: row.terminal_examples,
                    })
                    .collect(),
                bbox: report.has_bbox.then(|| rect32(report.bbox)),
                geometry: report.geometry,
                load_error: None,
            },
            Err(error) => Self::failed(data_path, error),
        })
    }

    fn failed(data_path: PathBuf, load_error: String) -> Self {
        Self {
            filter: String::new(),
            type_filter: None,
            data_path,
            run_state: None,
            summary_counts: Vec::new(),
            connectivity: Vec::new(),
            entities: Vec::new(),
            groups: Vec::new(),
            bbox: None,
            geometry: chip_view_backend::LvsGeometryHandle::null(),
            load_error: Some(load_error),
        }
    }

    pub(super) fn anomaly_count(&self) -> usize {
        self.connectivity.len() + self.entities.len() + self.groups.len()
    }

    pub(super) fn shape_rects(&self, viewport: Rect32, group: Option<usize>) -> Vec<Rect32> {
        self.geometry.as_ref().map_or_else(Vec::new, |geometry| {
            geometry
                .intersecting(
                    &[viewport.lx, viewport.ly, viewport.hx, viewport.hy],
                    group.unwrap_or(usize::MAX),
                )
                .into_iter()
                .map(|rect| rect32(rect.bounds))
                .collect()
        })
    }

    pub(super) fn all_bbox(&self) -> Option<Rect32> {
        self.bbox
    }

    fn ensure_filtered_groups(&mut self) -> &[usize] {
        let key = (
            self.filter.clone(),
            self.type_filter.clone(),
            self.groups.len(),
        );
        if self.cached_filter_key.as_ref() != Some(&key) {
            let query = self.filter.trim().to_lowercase();
            self.cached_filtered_indices.clear();
            self.cached_filtered_indices.extend(
                self.groups
                    .iter()
                    .enumerate()
                    .filter(|(_, g)| {
                        self.type_filter
                            .as_ref()
                            .is_none_or(|kind| kind == &g.violation_type)
                            && (query.is_empty()
                                || g.violation_type.to_lowercase().contains(&query)
                                || g.net.to_lowercase().contains(&query))
                    })
                    .map(|(i, _)| i),
            );
            self.cached_filter_key = Some(key);
        }
        &self.cached_filtered_indices
    }

    fn sidebar(
        &mut self,
        ui: &mut egui::Ui,
        selected_group: Option<usize>,
        show_all: bool,
    ) -> Option<LvsSidebarAction> {
        let mut action = None;
        ui.horizontal(|ui| {
            section_heading(ui, "LVS ANOMALIES");
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let label = if show_all { "Hide All" } else { "Show All" };
                if ui
                    .add_enabled(self.bbox.is_some(), egui::Button::new(label).small())
                    .clicked()
                {
                    action = Some(LvsSidebarAction::ToggleShowAll);
                }
                ui.label(
                    egui::RichText::new(format!("{} findings", self.anomaly_count()))
                        .small()
                        .color(ecos_text_secondary()),
                );
            });
        });

        if let Some(error) = &self.load_error {
            ui.add_space(6.0);
            ui.colored_label(ecos_warning(), error);
            info_panel_label(ui, self.data_path.display().to_string());
            return None;
        }

        if self
            .run_state
            .as_deref()
            .is_some_and(|state| !state.eq_ignore_ascii_case("success"))
        {
            ui.add_space(6.0);
            ui.colored_label(
                ecos_warning(),
                format!(
                    "LVS run state: {}",
                    self.run_state.as_deref().unwrap_or("unknown")
                ),
            );
        }

        if self.anomaly_count() == 0 {
            super::clean_card(ui, "LVS Clean · 0 anomalies");
            if let Some(state) = &self.run_state {
                ui.small(state);
            }
            ui.horizontal_wrapped(|ui| {
                for (name, count) in &self.summary_counts {
                    ui.small(format!("{name} {count}"));
                }
            });
            return None;
        }

        ui.horizontal(|ui| {
            section_heading(ui, "LVS ANOMALIES");
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let label = if show_all { "Hide All" } else { "Show All" };
                if ui
                    .add_enabled(!self.groups.is_empty(), egui::Button::new(label).small())
                    .clicked()
                {
                    action = Some(LvsSidebarAction::ToggleShowAll);
                }
                ui.label(
                    egui::RichText::new(format!("{} findings", self.anomaly_count()))
                        .small()
                        .color(ecos_text_secondary()),
                );
            });
        });

        ui.small(format!(
            "Connectivity {} · Entity diffs {} · Fault groups {}",
            self.connectivity.len(),
            self.entities.len(),
            self.groups.len()
        ));
        if !self.groups.is_empty() {
            super::filter_input(ui, &mut self.filter, "Filter type or net");
            ui.horizontal_wrapped(|ui| {
                ui.selectable_value(&mut self.type_filter, None, "All");
                for kind in &self.distinct_types {
                    ui.selectable_value(&mut self.type_filter, Some(kind.clone()), kind);
                }
            });
        }
        self.ensure_filtered_groups();
        ui.horizontal(|ui| {
            if !self.groups.is_empty() {
                let indices = &self.cached_filtered_indices;
                if let Some(step) = super::viewer::Step::buttons(ui, !indices.is_empty()) {
                    let cursor = indices.iter().position(|i| Some(*i) == selected_group);
                    if let Some(i) = step.index(cursor, indices.len()) {
                        action = Some(LvsSidebarAction::Select(indices[i]));
                    }
                }
            }
        });
        if !self.connectivity.is_empty() {
            ui.add_space(6.0);
            section_heading(ui, "CONNECTIVITY");
            for anomaly in &self.connectivity {
                lvs_connectivity_card(ui, anomaly);
                ui.add_space(4.0);
            }
        }
        if !self.entities.is_empty() {
            ui.add_space(6.0);
            section_heading(ui, "ENTITY DIFFERENCES");
            for anomaly in &self.entities {
                lvs_entity_card(ui, anomaly);
                ui.add_space(4.0);
            }
        }
        if !self.groups.is_empty() {
            ui.add_space(6.0);
            section_heading(ui, "FAULT GROUPS");
            let row_height = 114.0;
            let count = self.cached_filtered_indices.len();
            egui::ScrollArea::vertical()
                .id_salt("chip_viewer_lvs_scroll")
                .auto_shrink([false, false])
                .show_rows(ui, row_height, count, |ui, range| {
                    for &group_index in &self.cached_filtered_indices[range] {
                        let group = &self.groups[group_index];
                        if let Some(request) = lvs_fault_group_card(
                            ui,
                            group,
                            group_index,
                            selected_group == Some(group_index),
                        ) {
                            action = Some(request);
                        }
                        ui.add_space(6.0);
                    }
                });
        }
        action
    }
}

impl LoadedViewer {
    pub(super) fn lvs_sidebar(&mut self, ui: &mut egui::Ui) {
        let selected_group = self.selected_lvs_group;
        let show_all = self.show_all_lvs;
        let action = self
            .lvs_analysis
            .as_mut()
            .and_then(|analysis| analysis.sidebar(ui, selected_group, show_all));
        match action {
            Some(LvsSidebarAction::ToggleShowAll) => {
                self.show_all_lvs = !self.show_all_lvs;
                self.selected_lvs_group = None;
                if self.show_all_lvs {
                    if let Some(bbox) = self
                        .lvs_analysis
                        .as_ref()
                        .and_then(|analysis| analysis.all_bbox())
                    {
                        self.pending_focus = Some(PendingFocus {
                            bbox: contextual_map_focus_bbox(bbox),
                            select_shape_id: None,
                            transition: FocusTransition::Animated,
                        });
                    }
                }
            }
            Some(LvsSidebarAction::Highlight(net)) => self.highlight_net(&net),
            Some(LvsSidebarAction::Select(index)) => {
                self.selected_lvs_group = Some(index);
                self.show_all_lvs = false;
                if let Some(bbox) = self
                    .lvs_analysis
                    .as_ref()
                    .and_then(|a| a.groups[index].bbox)
                {
                    self.pending_focus = Some(PendingFocus {
                        bbox: contextual_map_focus_bbox(bbox),
                        select_shape_id: None,
                        transition: FocusTransition::Animated,
                    });
                }
            }
            None => {}
        }
    }
}

fn lvs_connectivity_card(ui: &mut egui::Ui, anomaly: &LvsConnectivityAnomaly) {
    egui::Frame::NONE
        .fill(ui.visuals().faint_bg_color)
        .corner_radius(8)
        .inner_margin(egui::Margin::same(8))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.label(
                egui::RichText::new(&anomaly.name)
                    .strong()
                    .color(ecos_text_primary()),
            );
            ui.label(
                egui::RichText::new(format!("of {} objects", anomaly.total))
                    .small()
                    .color(ecos_text_secondary()),
            );
            ui.horizontal_wrapped(|ui| {
                if anomaly.open > 0 {
                    ui.colored_label(
                        ecos_warning(),
                        format!("Open {} ({:.2}%)", anomaly.open, anomaly.open_percentage),
                    );
                }
                if anomaly.short > 0 {
                    ui.colored_label(
                        ecos_warning(),
                        format!("Short {} ({:.2}%)", anomaly.short, anomaly.short_percentage),
                    );
                }
            });
        });
}

fn lvs_entity_card(ui: &mut egui::Ui, anomaly: &LvsEntityAnomaly) {
    egui::Frame::NONE
        .fill(ui.visuals().faint_bg_color)
        .corner_radius(8)
        .inner_margin(egui::Margin::same(8))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new(&anomaly.entity)
                        .strong()
                        .color(ecos_text_primary()),
                );
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.colored_label(ecos_accent(), format!("{:+}", anomaly.difference));
                });
            });
            ui.label(
                egui::RichText::new(format!(
                    "DEF {} / netlist {}",
                    anomaly.def_count, anomaly.netlist_count
                ))
                .small()
                .color(ecos_text_secondary()),
            );
        });
}

fn lvs_fault_group_card(
    ui: &mut egui::Ui,
    group: &LvsFaultGroup,
    group_index: usize,
    selected: bool,
) -> Option<LvsSidebarAction> {
    let mut focus_requested = None;
    egui::Frame::NONE
        .fill(ui.visuals().faint_bg_color)
        .stroke(if selected {
            egui::Stroke::new(1.5, ecos_accent())
        } else {
            egui::Stroke::NONE
        })
        .corner_radius(8)
        .inner_margin(egui::Margin::same(8))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.label(
                    egui::RichText::new(&group.violation_type)
                        .strong()
                        .color(ecos_text_primary()),
                );
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let button = ui.add_enabled(group.bbox.is_some(), egui::Button::new("Focus"));
                    if button.clicked() {
                        focus_requested = Some(LvsSidebarAction::Select(group_index));
                    }
                });
            });
            ui.label(
                egui::RichText::new(format!("Net {}", group.net))
                    .small()
                    .color(ecos_text_secondary()),
            );
            let components = component_summary(&group.component_examples, group.component_count);
            let summary = format!(
                "{} terminals · {} shapes · component IDs: {}",
                group.terminal_count, group.shape_count, components
            );
            let label = ui.label(
                egui::RichText::new(summary)
                    .small()
                    .color(ecos_text_secondary()),
            );
            if !group.terminal_examples.is_empty() {
                label.on_hover_text(group.terminal_examples.join("\n"));
            }
        });
    focus_requested
}

fn component_summary(examples: &[usize], count: usize) -> String {
    if examples.is_empty() {
        return "none".to_owned();
    }
    let visible = examples
        .iter()
        .map(usize::to_string)
        .collect::<Vec<_>>()
        .join(", ");
    let hidden = count.saturating_sub(examples.len());
    if hidden == 0 {
        visible
    } else {
        format!("{visible} +{hidden} more")
    }
}

fn rect32([lx, ly, hx, hy]: [i32; 4]) -> Rect32 {
    Rect32 { lx, ly, hx, hy }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn load_test_report(json: &str) -> LvsAnalysis {
        let directory = super::super::tests::temp_snapshot_dir("lvs-cxx");
        let path = directory.join("lvs.step.json");
        std::fs::write(&path, json).unwrap();
        let analysis = LvsAnalysis::load(Some(path)).unwrap();
        std::fs::remove_dir_all(directory).unwrap();
        assert!(analysis.load_error.is_none(), "{:?}", analysis.load_error);
        analysis
    }

    const LVS_SAMPLE: &str = r#"{
        "run": {"state": "Success", "runtime_seconds": 12.0},
        "entity": [
            {"entity": "Instance", "def": 10, "netlist": 12, "difference": 2},
            {"entity": "Net", "def": 8, "netlist": 8, "difference": 0}
        ],
        "connectivity": [
            {"connectivity": "Routing", "total": 8, "open": {"count": 0, "percentage": 0}, "short": {"count": 0, "percentage": 0}},
            {"connectivity": "Power VDD", "total": 10, "open": {"count": 2, "percentage": 20.0}, "short": {"count": 1, "percentage": 10.0}}
        ],
        "violations": [
            {"type": "PowerOpenVDD", "net": "VDD", "components": [3], "terminals": ["U1/VDD", "U2/VDD"], "shapes": [{"rect": [10, 20, 30, 40]}, {"rect": [20, 30, 50, 60]}]},
            {"type": "PowerOpenVDD", "net": "VDD", "components": [4], "terminals": ["U3/VDD"], "shapes": [{"rect": [0, 5, 5, 15]}]}
        ]
    }"#;

    #[test]
    fn parses_only_lvs_anomalies_and_aggregates_fault_groups() {
        let parsed = load_test_report(LVS_SAMPLE);

        assert_eq!(parsed.run_state.as_deref(), Some("Success"));
        assert_eq!(
            parsed.entities,
            vec![LvsEntityAnomaly {
                entity: "Instance".to_string(),
                def_count: 10,
                netlist_count: 12,
                difference: 2,
            }]
        );
        assert_eq!(
            parsed.connectivity,
            vec![LvsConnectivityAnomaly {
                name: "Power VDD".to_string(),
                total: 10,
                open: 2,
                open_percentage: 20.0,
                short: 1,
                short_percentage: 10.0,
            }]
        );
        assert_eq!(
            parsed.groups,
            vec![LvsFaultGroup {
                violation_type: "PowerOpenVDD".to_string(),
                net: "VDD".to_string(),
                component_count: 2,
                component_examples: vec![3, 4],
                terminal_count: 3,
                shape_count: 3,
                bbox: Some(Rect32 {
                    lx: 0,
                    ly: 5,
                    hx: 50,
                    hy: 60,
                }),
                terminal_examples: vec![
                    "U1/VDD".to_string(),
                    "U2/VDD".to_string(),
                    "U3/VDD".to_string(),
                ],
            }]
        );
    }

    #[test]
    fn clean_lvs_report_has_no_anomalies() {
        let parsed = load_test_report(
            r#"{
                "run": {"state": "Success"},
                "entity": [{"entity": "Net", "def": 8, "netlist": 8, "difference": 0}],
                "connectivity": [{"connectivity": "Routing", "total": 8, "open": {"count": 0, "percentage": 0}, "short": {"count": 0, "percentage": 0}}],
                "violations": []
            }"#,
        );

        assert!(parsed.entities.is_empty());
        assert!(parsed.connectivity.is_empty());
        assert!(parsed.groups.is_empty());
    }

    #[test]
    fn fault_group_summaries_are_bounded() {
        let parsed = load_test_report(
            r#"{
                "violations": [{
                    "type": "PowerOpenVDD",
                    "net": "VDD",
                    "components": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
                    "terminals": ["U1/VDD", "U2/VDD", "U3/VDD", "U4/VDD", "U5/VDD"],
                    "shapes": []
                }]
            }"#,
        );

        let group = &parsed.groups[0];
        assert_eq!(group.terminal_count, 5);
        assert_eq!(group.terminal_examples, vec!["U1/VDD", "U2/VDD", "U3/VDD"]);
        assert_eq!(
            component_summary(&group.component_examples, group.component_count),
            "1, 2, 3, 4, 5, 6, 7, 8 +2 more"
        );
    }

    #[test]
    fn all_anomaly_shapes_cover_every_fault_group() {
        let analysis = load_test_report(
            r#"{
                "violations": [
                    {
                        "type": "PowerOpenVDD",
                        "net": "VDD",
                        "shapes": [{"rect": [0, 0, 10, 10]}, {"rect": [20, 20, 30, 30]}]
                    },
                    {
                        "type": "PowerOpenVSS",
                        "net": "VSS",
                        "shapes": [{"rect": [100, 100, 110, 110]}]
                    }
                ]
            }"#,
        );
        assert_eq!(
            analysis.shape_rects(rect32([0, 0, 110, 110]), None).len(),
            3
        );
        let viewport = rect32([3, 3, 104, 104]);
        assert_eq!(
            analysis.shape_rects(viewport, Some(1)),
            [rect32([100, 100, 110, 110])]
        );
        assert_eq!(analysis.shape_rects(rect32([0, 0, 35, 35]), None).len(), 2);
        assert!(analysis.shape_rects(viewport, Some(9)).is_empty());
        assert_eq!(
            analysis.all_bbox(),
            Some(Rect32 {
                lx: 0,
                ly: 0,
                hx: 110,
                hy: 110,
            })
        );
    }

    #[test]
    fn lvs_display_shares_decoding_but_preserves_replay_records() {
        use crate::replay::data::tests::Fixture;
        use chipgeom_format::display::{HEADER_SIZE, MAGIC, RECORDS, VERSION};
        let fixture = Fixture::new();
        let directory = fixture.0.join("attempts/a");
        let path = directory.join("lvs.gdisplay");
        let metadata = br#"{"key":"lvs","kind":"lvs","label":"LVS","entity":[{"entity":"Net","def":3,"netlist":2}]}"#;
        let records = [
            serde_json::json!({
                "type":"Open", "net":"VDD", "instance":"U0",
                "components":[9,5,9], "terminals":["U0/VDD",null,"U1/VDD"],
                "shapes":[{"rect":[20,30,10,15]}],
            }),
            serde_json::json!({
                "type":"Open", "net":"VDD", "instance":["U2"], "components":[3,5],
                "terminals":["U2/VDD","U3/VDD"], "shapes":[{"rect":[0,0,8,9]}],
            }),
        ]
        .map(|row| rmp_serde::to_vec_named(&row).unwrap());
        let mut bytes = MAGIC.to_vec();
        for field in [VERSION, RECORDS, metadata.len() as u32, 0] {
            bytes.extend(field.to_le_bytes());
        }
        bytes.extend(2_u64.to_le_bytes());
        let data_size = records.iter().map(Vec::len).sum::<usize>();
        bytes.extend(((HEADER_SIZE + metadata.len() + data_size) as u64).to_le_bytes());
        bytes.extend(metadata);
        for record in &records {
            bytes.extend(record);
        }
        for offset in [0, records[0].len(), data_size] {
            bytes.extend((offset as u64).to_le_bytes());
        }
        std::fs::write(&path, &bytes).unwrap();

        let analysis = LvsAnalysis::load(Some(path.clone())).unwrap();
        assert!(analysis.load_error.is_none(), "{:?}", analysis.load_error);
        assert_eq!(analysis.entities[0].difference, 1);
        assert_eq!(analysis.groups.len(), 1);
        assert_eq!(analysis.groups[0].component_examples, [3, 5, 9]);
        assert_eq!(analysis.groups[0].terminal_count, 5);
        assert_eq!(
            analysis.groups[0].terminal_examples,
            ["U0/VDD", "U1/VDD", "U2/VDD"]
        );
        assert_eq!(analysis.all_bbox(), Some(rect32([0, 0, 20, 30])));
        assert_eq!(
            analysis.shape_rects(rect32([10, 15, 11, 16]), Some(0))[0],
            rect32([10, 15, 20, 30])
        );
        std::fs::write(
            directory.join("geometry.manifest"),
            "schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\nmeta=m\nshapes=s\nowners=o\npayload=p\nnames=n\nname_index=i\nsidmap=a\nview=v\ndisplay.lvs=lvs.gdisplay\n",
        ).unwrap();
        fixture.write(
            "attempts/a/index.json",
            serde_json::json!({
                "schema": "ecos.replay.analysis.v2", "geometry_display": true, "views": [],
            }),
        );
        let mut recording = fixture.open();
        recording.manifest.analysis = Some("index.json".into());
        recording.manifest.final_geometry = Some("geometry.manifest".into());
        recording.manifest.step = "lvs".into();
        let replay = crate::replay::analysis_data::load(&recording).unwrap();
        assert_eq!(replay.views.len(), 1);
        let items = &replay.views[0].items;
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].instances, ["U0"]);
        assert_eq!(items[0].bboxes[0], [20, 30, 10, 15]);
        assert_eq!(items[1].instances, ["U2"]);
        assert_eq!(items[0].details["terminals"][2], "U1/VDD");

        bytes.pop();
        std::fs::write(&path, bytes).unwrap();
        let invalid = LvsAnalysis::load(Some(path.clone())).unwrap();
        assert!(invalid.load_error.is_some());
        let replay = crate::replay::analysis_data::load(&recording).unwrap();
        assert!(replay.views.is_empty());
        assert!(replay
            .unavailable
            .iter()
            .any(|error| error.contains("lvs.gdisplay")));
    }
}
