//! Catalog chapters, stage navigation and the Replay command header.
use super::{console_style::*, layout::ViewMode, step_kind, Catalog, PlaybackMode, ReplayApp};
use egui::{pos2, vec2, Align, Color32, Layout, Rect, RichText, Ui, UiBuilder};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Chapter {
    Rtl,
    Floorplan,
    Placement,
    Clock,
    Routing,
    Signoff,
}

impl Chapter {
    const ALL: [Self; 6] = [
        Self::Rtl,
        Self::Floorplan,
        Self::Placement,
        Self::Clock,
        Self::Routing,
        Self::Signoff,
    ];

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Rtl => "RTL",
            Self::Floorplan => "Floorplan",
            Self::Placement => "Placement",
            Self::Clock => "Clock & Opt",
            Self::Routing => "Routing",
            Self::Signoff => "Signoff",
        }
    }

    pub(super) fn color(self) -> Color32 {
        match self {
            Self::Rtl => themed(Color32::from_rgb(56, 189, 248), cyan()),
            Self::Floorplan => themed(Color32::from_rgb(245, 158, 11), amber()),
            Self::Placement => themed(Color32::from_rgb(167, 139, 250), violet()),
            Self::Clock => themed(Color32::from_rgb(34, 211, 238), teal()),
            Self::Routing => themed(Color32::from_rgb(52, 211, 153), emerald()),
            Self::Signoff => themed(Color32::from_rgb(251, 113, 133), rose()),
        }
    }

    fn parse(name: &str) -> Option<Self> {
        Some(match step_kind(name).as_str() {
            "synthesis" => Self::Rtl,
            "prefloorplan" | "macroplacement" | "postfloorplan" | "pdn" => Self::Floorplan,
            "preplace" | "placement" | "diffopt" | "diffsizing" | "diffbuffering" => {
                Self::Placement
            }
            "cts" | "legalization" | "timingoptimization" => Self::Clock,
            "routing" | "filler" => Self::Routing,
            "lvs" | "drc" | "antennacheck" | "postroutelec" | "lec" | "rcx" | "sta"
            | "poweranalysis" | "emir" | "harden" => Self::Signoff,
            _ => return None,
        })
    }

    pub(super) fn catalog(catalog: &Catalog) -> Vec<Self> {
        let mut chapter = catalog
            .steps
            .iter()
            .find_map(|step| Self::parse(&step.name))
            .unwrap_or(Self::Rtl);
        catalog
            .steps
            .iter()
            .map(|step| {
                chapter = Self::parse(&step.name).unwrap_or(chapter);
                chapter
            })
            .collect()
    }
}

pub(super) fn stage_name(name: &str) -> String {
    let name = crate::step_name::token(name);
    match step_kind(name).as_str() {
        "macroplacement" => "Macro Placement",
        "placement" => "Placement",
        "routing" => "Routing",
        "prefloorplan" => "Pre Floorplan",
        "postfloorplan" => "Post Floorplan",
        "diffopt" => "Diff Opt",
        "diffsizing" => "Sizing",
        "legalization" => "Legalize",
        "timingoptimization" => "Timing Opt",
        "postroutelec" => "Post-route LEC",
        "cts" => "CTS",
        "pdn" => "PDN",
        "drc" => "DRC",
        "lvs" => "LVS",
        "rcx" => "RCX",
        "sta" => "STA",
        "lec" => return name.replacen("lec", "LEC", 1),
        "emir" => "EMIR",
        _ => return super::caption::title_case(name),
    }
    .into()
}

const DESIGN_BADGES_WIDTH: f32 = 420.0;
const COMMAND_CONTROLS_WIDTH: f32 = 485.0;
const HEADER_GAP: f32 = 10.0;

impl ReplayApp {
    pub(super) fn jump_to_step(&mut self, step: usize) {
        self.playing = false;
        self.select(step, self.starts[step], false);
    }

    pub(super) fn command_header(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("replay_console")
            .frame(panel().stroke(egui::Stroke::new(1.0, border())))
            .show(ctx, |ui| {
                style(ui);
                let stage = format!(
                    "{:02} · {}",
                    self.step + 1,
                    stage_name(&self.catalog.steps[self.step].name)
                );
                let chapter = self.chapters[self.step];
                let chapter_width = self.chapter_width(ui);
                let wide = ui.available_width()
                    >= DESIGN_BADGES_WIDTH
                        + chapter_width
                        + COMMAND_CONTROLS_WIDTH
                        + 2.0 * HEADER_GAP;
                if wide {
                    let (row, _) = ui.allocate_exact_size(
                        vec2(ui.available_width(), 24.0),
                        egui::Sense::hover(),
                    );
                    let left_bounds = Rect::from_min_max(
                        row.min,
                        pos2(row.left() + DESIGN_BADGES_WIDTH, row.bottom()),
                    );
                    let mut left = ui.new_child(
                        UiBuilder::new()
                            .max_rect(left_bounds)
                            .layout(Layout::left_to_right(Align::Center)),
                    );
                    self.design_badges(&mut left, &stage, chapter.color());

                    let controls = Rect::from_min_max(
                        pos2(row.right() - COMMAND_CONTROLS_WIDTH, row.top()),
                        row.max,
                    );
                    let start = (row.center().x - chapter_width / 2.0).clamp(
                        left_bounds.right() + HEADER_GAP,
                        (controls.left() - HEADER_GAP - chapter_width)
                            .max(left_bounds.right() + HEADER_GAP),
                    );
                    let center = Rect::from_min_max(
                        pos2(start, row.top()),
                        pos2(controls.left() - HEADER_GAP, row.bottom()),
                    );
                    let mut ribbon = ui.new_child(
                        UiBuilder::new()
                            .max_rect(center)
                            .layout(Layout::left_to_right(Align::Center)),
                    );
                    self.chapter_controls(&mut ribbon);

                    let mut right = ui.new_child(
                        UiBuilder::new()
                            .max_rect(controls)
                            .layout(Layout::left_to_right(Align::Center)),
                    );
                    self.command_controls(&mut right);
                } else {
                    ui.horizontal_wrapped(|ui| {
                        self.design_badges(ui, &stage, chapter.color());
                        self.command_controls(ui);
                    });
                    ui.horizontal_wrapped(|ui| self.chapter_controls(ui));
                }
                ui.horizontal_wrapped(|ui| {
                    ui.label(
                        RichText::new(chapter.name().to_uppercase())
                            .size(10.0)
                            .strong()
                            .color(chapter.color()),
                    );
                    for step in 0..self.chapters.len() {
                        if self.chapters[step] != chapter {
                            continue;
                        }
                        let entry = &self.catalog.steps[step];
                        let active = step == self.step;
                        let no_change =
                            entry.manifest.is_none() || self.plans[step].clips.is_empty();
                        let mut label = stage_name(&entry.name);
                        if no_change {
                            label += " ·";
                        }
                        if pill(
                            ui,
                            &label,
                            if active { chapter.color() } else { muted() },
                            active,
                        )
                        .on_hover_text(if no_change && !entry.reason.is_empty() {
                            &entry.reason
                        } else {
                            &entry.name
                        })
                        .clicked()
                        {
                            self.jump_to_step(step);
                        }
                    }
                });
            });
    }

    fn design_badges(&self, ui: &mut Ui, stage: &str, accent: Color32) {
        badge(ui, "ECOS REPLAY", cyan());
        let design = self
            .dashboard
            .as_ref()
            .map(|d| d.signoff.design.name.as_str())
            .filter(|name| !name.trim().is_empty())
            .or_else(|| self.catalog.workspace.file_name().and_then(|n| n.to_str()))
            .unwrap_or("Design");
        ui.allocate_ui(vec2(0.0, 22.0), |ui| {
            ui.set_max_width(138.0);
            badge(ui, design, text());
        })
        .response
        .on_hover_text(design);
        ui.allocate_ui(vec2(0.0, 22.0), |ui| {
            ui.set_max_width(160.0);
            badge(ui, stage, accent);
        })
        .response
        .on_hover_text(stage);
    }

    fn chapter_width(&self, ui: &Ui) -> f32 {
        Chapter::ALL
            .into_iter()
            .enumerate()
            .filter(|(_, chapter)| self.chapters.contains(chapter))
            .map(|(index, chapter)| {
                ui.painter()
                    .layout_no_wrap(
                        chapter_label(index, chapter),
                        egui::FontId::proportional(12.0),
                        text(),
                    )
                    .size()
                    .x
                    + 2.0 * ui.spacing().button_padding.x
                    + 11.0
            })
            .sum()
    }

    fn chapter_controls(&mut self, ui: &mut Ui) {
        let mut previous = false;
        let old_spacing = ui.spacing().item_spacing.x;
        ui.spacing_mut().item_spacing.x = 2.0;
        for (index, chapter) in Chapter::ALL.into_iter().enumerate() {
            let mut steps = self
                .chapters
                .iter()
                .enumerate()
                .filter(|(_, ch)| **ch == chapter);
            let Some((first, _)) = steps.next() else {
                continue;
            };
            let last = steps.next_back().map_or(first, |(i, _)| i);
            let active = self.chapters[self.step] == chapter;
            let done = last < self.step || last == self.step && self.complete;
            let accent = if active {
                chapter.color()
            } else if done {
                emerald()
            } else {
                muted()
            };
            if previous {
                let (r, _) = ui.allocate_exact_size(vec2(7.0, 22.0), egui::Sense::hover());
                ui.painter()
                    .hline(r.x_range(), r.center().y, egui::Stroke::new(1.0, border()));
            }
            previous = true;
            let response = pill(ui, &chapter_label(index, chapter), accent, active || done);
            let center = pos2(response.rect.left() + 10.0, response.rect.center().y);
            if done && !active {
                super::report_stage::paint_check(
                    ui.painter(),
                    Rect::from_center_size(center, vec2(11.0, 11.0)),
                    emerald(),
                );
            } else {
                ui.painter().circle_filled(center, 2.3, accent);
            }
            if response
                .on_hover_text("Jump to the first stage in this chapter")
                .clicked()
            {
                self.jump_to_step(first);
            }
        }
        ui.spacing_mut().item_spacing.x = old_spacing;
    }

    fn command_controls(&mut self, ui: &mut Ui) {
        self.export_menu(ui);
        ui.spacing_mut().item_spacing.x = 4.0;
        for (mode, name) in [
            (PlaybackMode::Cinema, "Cinema"),
            (PlaybackMode::Inspect, "Inspect"),
        ] {
            let selected = self.playback_mode == mode;
            if pill(ui, name, if selected { cyan() } else { muted() }, selected)
                .on_hover_text("Switch playback mode (C)")
                .clicked()
            {
                self.set_playback_mode(mode);
            }
        }
        ui.separator();
        for (mode, name, key) in [
            (ViewMode::TwoD, "2D", 1),
            (ViewMode::Split, "Split", 2),
            (ViewMode::ThreeD, "3D", 3),
        ] {
            let selected = self.effective_view_mode() == mode;
            let response = ui
                .add_enabled_ui(mode == ViewMode::TwoD || self.three_d_supported(), |ui| {
                    pill(ui, name, if selected { cyan() } else { muted() }, selected)
                })
                .inner;
            if response
                .on_hover_text(format!("{name} viewport ({key})"))
                .on_disabled_hover_text("3D needs a GPU with storage-buffer support")
                .clicked()
            {
                self.set_view_mode(mode);
            }
        }
        ui.separator();
        if pill(ui, "Fit", text(), false)
            .on_hover_text("Fit viewports (F)")
            .clicked()
        {
            self.fit_views();
        }
        if ui
            .add_enabled_ui(!self.show_harden_signoff(), |ui| {
                pill(ui, "Panel", text(), self.drawer_open)
            })
            .inner
            .on_hover_text("Toggle Live Telemetry (P)")
            .clicked()
        {
            self.drawer_open = !self.drawer_open;
        }
        ui.menu_button("Options", |ui| {
            if ui
                .checkbox(&mut self.smooth, "Animate captured changes")
                .changed()
                && self.recording.is_some()
            {
                self.refresh_animation_preference();
            }
        });
    }
    pub(super) fn refresh_animation_preference(&mut self) {
        self.invalidate_prefetch();
        self.pending = None;
        self.active_clip = None;
        self.select(self.step, self.position, self.completion_node_selected);
    }
}

fn chapter_label(index: usize, chapter: Chapter) -> String {
    // Reserve room for the painted status icon regardless of chapter state.
    format!("    {:02} {}", index + 1, chapter.name())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::data::Step;

    #[test]
    fn header_chapters_and_command_controls_fit_at_breakpoints() {
        use crate::replay::data::tests::Fixture;
        let fixture = Fixture::new();
        fixture.write(
            "catalog.json",
            serde_json::json!({
                "schema":"ecos.replay.catalog.v1", "workspace":fixture.0,
                "steps": (["synthesis", "pre_floorplan", "placement", "cts", "routing", "harden"]
                    .map(|name| serde_json::json!({"name":name, "seconds":1.0, "reason":"", "metrics":[], "nodes":[]})))
            }),
        );
        let mut app = ReplayApp::open(&fixture.0.join("catalog.json")).unwrap();
        let mut saw_one_row = false;
        let mut saw_wrapped = false;
        for (width, height) in [
            (1280.0, 720.0),
            (1320.0, 800.0),
            (1440.0, 900.0),
            (1600.0, 960.0),
        ] {
            let screen = Rect::from_min_size(egui::Pos2::ZERO, vec2(width, height));
            let ctx = egui::Context::default();
            let mut draw = || {
                ctx.run(
                    egui::RawInput {
                        screen_rect: Some(screen),
                        ..Default::default()
                    },
                    |ctx| app.command_header(ctx),
                )
            };
            let _ = draw(); // Let the top panel measure its height.
            let output = draw();
            let labels = [
                "ECOS REPLAY",
                "01 RTL",
                "02 Floorplan",
                "03 Placement",
                "04 Clock & Opt",
                "05 Routing",
                "06 Signoff",
                "Cinema",
                "Inspect",
                "2D",
                "Split",
                "3D",
                "Fit",
                "Panel",
                "Options",
            ];
            let mut rects = Vec::new();
            for label in labels {
                let (rect, clip) = output
                    .shapes
                    .iter()
                    .find_map(|shape| match &shape.shape {
                        egui::Shape::Text(text) if text.galley.text().trim() == label => Some((
                            text.galley.rect.translate(text.pos.to_vec2()),
                            shape.clip_rect,
                        )),
                        _ => None,
                    })
                    .unwrap_or_else(|| {
                        let painted: Vec<_> = output
                            .shapes
                            .iter()
                            .filter_map(|shape| match &shape.shape {
                                egui::Shape::Text(text) => Some(text.galley.text()),
                                _ => None,
                            })
                            .collect();
                        panic!("missing {label} at {width}: {painted:?}");
                    });
                assert!(
                    screen.contains_rect(rect) && clip.contains_rect(rect),
                    "{label} clipped at {width}: {rect:?}"
                );
                assert!(
                    rects.iter().all(|prior: &Rect| !prior.intersects(rect)),
                    "{label} overlaps at {width}: {rect:?}"
                );
                rects.push(rect);
            }
            let one_row = (rects[6].center().y - rects[7].center().y).abs() < 3.0;
            saw_one_row |= one_row;
            saw_wrapped |= !one_row;
        }
        assert!(saw_one_row && saw_wrapped);
    }

    #[test]
    fn placeopt_directories_share_replay_policies_with_persisted_names() {
        use crate::replay::{camera_plan::Preset, layer_focus, step_metrics};
        for (dir, name, chapter, label, metric) in [
            (
                "03_macro_placement_placeopt",
                "macro_placement",
                Chapter::Floorplan,
                "Macro Placement",
                "macro_count",
            ),
            (
                "05_placement_placeopt",
                "placement",
                Chapter::Placement,
                "Placement",
                "place_hpwl",
            ),
            (
                "06_cts_placeopt",
                "cts",
                Chapter::Clock,
                "CTS",
                "cts_buffer_count",
            ),
            (
                "07_routing_placeopt",
                "routing",
                Chapter::Routing,
                "Routing",
                "route_dr_total_wirelength",
            ),
            (
                "08_filler_ecc",
                "filler",
                Chapter::Routing,
                "Filler",
                "filler_count",
            ),
            (
                "10_legalization_dreamplace",
                "legalization",
                Chapter::Clock,
                "Legalize",
                "instance_count",
            ),
            (
                "11_timing_optimization_sizer",
                "timing_optimization",
                Chapter::Clock,
                "Timing Opt",
                "sta_setup_wns",
            ),
        ] {
            assert_eq!(Chapter::parse(dir), Some(chapter));
            assert_eq!(stage_name(dir), label);
            assert_eq!(
                Preset::for_phase(dir, "", false),
                Preset::for_phase(name, "", false)
            );
            assert_eq!(
                layer_focus::for_phase(dir, "", None),
                layer_focus::for_phase(name, "", None)
            );
            let rows = [serde_json::json!({"id":metric,"value":42})];
            assert_eq!(step_metrics::select(dir, &rows), rows);
        }
    }

    #[test]
    fn placeopt_chapters_follow_the_standard_17_step_chain() {
        let names = [
            "01_synthesis_yosys",
            "02_pre_floorplan_ecc",
            "03_macro_placement_ecc",
            "04_post_floorplan_ecc",
            "05_placement_placeopt",
            "06_cts_placeopt",
            "07_routing_placeopt",
            "08_filler_ecc",
            "09_lvs_ecc",
            "10_drc_ecc",
            "11_antenna_check_ecc",
            "12_post_route_lec_kepler_formal",
            "13_rcx_ecc",
            "14_sta_ecc",
            "15_power_analysis_ecc",
            "16_emir_ecc",
            "17_harden_ecc",
        ];
        assert_chapters(names, [1, 3, 1, 1, 2, 9]);
    }

    #[test]
    fn historical_flow_has_one_contiguous_segment_per_chapter() {
        let names = [
            "synthesis",
            "pre_floorplan",
            "macro_placement",
            "post_floorplan",
            "preplace",
            "placement",
            "diff_opt",
            "diff_sizing",
            "cts",
            "legalization",
            "timing_optimization",
            "routing",
            "filler",
            "lvs",
            "drc",
            "antenna_check",
            "post_route_lec",
            "rcx",
            "sta",
            "power_analysis",
            "emir",
            "harden",
        ];
        assert_chapters(names, [1, 3, 4, 3, 2, 9]);
    }

    fn assert_chapters<const N: usize>(names: [&str; N], sizes: [usize; 6]) {
        let catalog = Catalog {
            schema: "ecos.replay.catalog.v1".into(),
            workspace: Default::default(),
            steps: names
                .into_iter()
                .map(|name| Step {
                    name: name.into(),
                    seconds: 1.0,
                    manifest: None,
                    reason: String::new(),
                    metrics: Vec::new(),
                    nodes: Vec::new(),
                })
                .collect(),
        };
        let chapters = Chapter::catalog(&catalog);
        let segments: Vec<_> = chapters
            .chunk_by(|left, right| left == right)
            .map(|segment| (segment[0], segment.len()))
            .collect();
        assert_eq!(
            segments,
            Chapter::ALL.into_iter().zip(sizes).collect::<Vec<_>>()
        );
    }
}
