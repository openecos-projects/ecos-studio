//! Display-clock scrub track, playback controls and synchronized log feed.
use super::{
    console_style::*, flow_stepper::stage_name, log::ScrollAction, navigation::Direction,
    PlaybackMode, ReplayApp,
};
use egui::{pos2, vec2, Align, Color32, FontId, Layout, Rect, RichText, Sense, Stroke, Ui};

const LOG_STRIP_HEIGHT: f32 = 24.0;
const SEPARATOR_HEIGHT: f32 = 6.0;
const TIMELINE_HEIGHT: f32 = 28.0;
const CONTROLS_HEIGHT: f32 = 26.0;
const ROW_SPACING: f32 = 2.0;

impl ReplayApp {
    pub(super) fn transport_panel(&mut self, ctx: &egui::Context) -> [Rect; 4] {
        let expand = ctx.animate_bool(egui::Id::new("replay_log_expanded"), self.log_expanded);
        let log_height = 52.0 + 106.0 * expand;
        let frame = panel().stroke(Stroke::new(1.0, border()));
        // Bottom panels clip to their allocated rectangle on the first frame
        // and throughout height changes, so reserve space for every row.
        let height = frame.total_margin().sum().y
            + LOG_STRIP_HEIGHT
            + log_height
            + SEPARATOR_HEIGHT
            + TIMELINE_HEIGHT
            + CONTROLS_HEIGHT
            + 4.0 * ROW_SPACING;
        egui::TopBottomPanel::bottom("replay_transport")
            .exact_height(height)
            .frame(frame)
            .show(ctx, |ui| {
                style(ui);
                ui.spacing_mut().item_spacing.y = ROW_SPACING;
                let (strip, action) = self.log_strip(ui);
                let (rect, _) =
                    ui.allocate_exact_size(vec2(ui.available_width(), log_height), Sense::hover());
                let mut viewport = ui.new_child(egui::UiBuilder::new().max_rect(rect));
                viewport.set_clip_rect(ui.clip_rect().intersect(rect));
                viewport.set_height(log_height);
                let time = self.log_time();
                if self.log.show(&mut viewport, time, log_height, action) && expand == 0.0 {
                    paint_log_fade(&viewport, rect);
                }
                ui.add(egui::Separator::default().spacing(SEPARATOR_HEIGHT));
                let timeline = self.timeline(ui);
                let (row, groups) = self.playback_controls(ui);
                [
                    strip,
                    rect,
                    timeline,
                    groups.into_iter().fold(row, Rect::union),
                ]
            })
            .inner
    }

    pub(super) fn log_time(&self) -> u64 {
        let Some(record) = &self.recording else {
            return 0;
        };
        let manifest = &record.manifest;
        let plan = &self.plans[self.step];
        let local = self.position - self.starts[self.step];
        let (frame, clip) = self
            .pending
            .map_or((record.scene.revision, self.active_clip), |pending| {
                (Some(pending.frame), pending.clip)
            });
        if !self.camera_exact
            && self.playback_mode == PlaybackMode::Cinema
            && matches!(
                manifest.geometry_detail.as_deref(),
                Some("shared_geometry" | "report_only")
            )
        {
            // Some analysis stages start directly on the result hold. Use that
            // hold to expose observations over display time without moving the views.
            let process = if plan.process_seconds > 0.0 {
                plan.process_seconds
            } else {
                plan.result_hold()
            };
            if process > 0.0 {
                return interpolate_ns(0, manifest.duration_ns, local / process);
            }
        }
        if let Some(index) = clip {
            let clip = &plan.clips[index];
            let previous = clip
                .frame
                .checked_sub(1)
                .map_or(0, |i| manifest.frames[i].elapsed_ns);
            let end = manifest.frames[clip.frame].elapsed_ns;
            return interpolate_ns(
                previous,
                end,
                (local - clip.start) / (clip.end - clip.start),
            );
        }
        if self.complete {
            return manifest.duration_ns;
        }
        frame.map_or(0, |i| manifest.frames[i].elapsed_ns)
    }

    fn log_strip(&mut self, ui: &mut Ui) -> (Rect, ScrollAction) {
        let mut action = ScrollAction::Keep;
        let row = ui.allocate_ui_with_layout(
            vec2(ui.available_width(), LOG_STRIP_HEIGHT),
            Layout::left_to_right(Align::Center),
            |ui| {
                let label = format!(
                    "{} · LOG",
                    stage_name(&self.catalog.steps[self.step].name).to_uppercase()
                );
                ui.allocate_ui(vec2(0.0, 20.0), |ui| {
                    ui.set_max_width(180.0);
                    badge(ui, &label, self.chapters[self.step].color());
                });
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    let label = if self.log_expanded {
                        "Log −"
                    } else {
                        "Log +"
                    };
                    if pill(ui, label, cyan(), self.log_expanded)
                        .on_hover_text("Toggle recorded log (L)")
                        .clicked()
                    {
                        self.log_expanded = !self.log_expanded;
                    }
                    ui.with_layout(Layout::left_to_right(Align::Center), |ui| {
                        if self.log_expanded {
                            action = self.log.controls(ui);
                        } else if self.log.unsynchronized() {
                            muted_label(ui, "Unsynchronized log");
                        }
                    });
                });
            },
        );
        (row.response.rect, action)
    }

    fn timeline(&mut self, ui: &mut Ui) -> Rect {
        let (rect, response) = ui.allocate_exact_size(
            vec2(ui.available_width(), TIMELINE_HEIGHT),
            Sense::click_and_drag(),
        );
        let track = rect.shrink2(vec2(6.0, 0.0));
        let y = track.top() + 8.0;
        let x = |t: f64| {
            track.left() + (t / self.total.max(0.001)).clamp(0.0, 1.0) as f32 * track.width()
        };
        let thumb = x(self.position);
        let painter = ui.painter();
        let time_at = |px: f32| {
            f64::from(((px - track.left()) / track.width().max(1.0)).clamp(0.0, 1.0)) * self.total
        };
        let step_at = |time: f64| {
            self.starts
                .iter()
                .rposition(|start| *start <= time)
                .unwrap_or(0)
        };
        let hovered = response.hover_pos().map(|p| (p.x, step_at(time_at(p.x))));
        let mut chapter_spans = Vec::new();
        let mut nodes = Vec::new();
        for (i, step) in self.catalog.steps.iter().enumerate() {
            let chapter = self.chapters[i];
            let start = self.starts[i];
            let end = start + self.plans[i].seconds;
            let (left, right) = (x(start), x(end));
            let new_chapter = i == 0 || self.chapters[i - 1] != chapter;
            if new_chapter {
                chapter_spans.push((chapter, left, right));
            } else if let Some((_, _, x_end)) = chapter_spans.last_mut() {
                *x_end = right;
            }
            let color = chapter.color();
            if right > left {
                let shade = if hovered.is_some_and(|(_, step)| step == i) {
                    0.48
                } else {
                    0.25
                };
                let segment = Rect::from_min_max(pos2(left, y - 3.0), pos2(right, y + 3.0));
                painter.rect_filled(segment, 1, glass().lerp_to_gamma(color, shade));
                if thumb > left {
                    painter.rect_filled(
                        Rect::from_min_max(segment.min, pos2(right.min(thumb), segment.bottom())),
                        1,
                        color,
                    );
                }
            }
            if i > 0 && new_chapter {
                painter.vline(left, (y - 5.0)..=(y + 5.0), Stroke::new(1.5, obsidian()));
            }
            nodes.push((end, i, None, "Completed"));
            for node in &step.nodes {
                let time = start
                    + node
                        .sequence
                        .and_then(|frame| self.plans[i].display_at_frame(frame))
                        .unwrap_or_else(|| self.plans[i].display_at_source(node.seconds));
                nodes.push((time, i, Some((node.seconds, node.sequence)), &node.label));
            }
        }
        for (time, _, source, _) in &nodes {
            painter.circle_filled(
                pos2(x(*time), y),
                if source.is_none() { 2.2 } else { 1.1 },
                muted(),
            );
        }
        painter.circle_filled(pos2(thumb, y), 8.0, rose().gamma_multiply(0.23));
        painter.circle_filled(pos2(thumb, y), 4.5, rose());
        painter.circle_stroke(pos2(thumb, y), 4.5, Stroke::new(1.0, text()));
        for (chapter, left, right) in chapter_spans {
            let font = FontId::proportional(10.0);
            let galley =
                painter.layout_no_wrap(chapter.name().to_uppercase(), font, chapter.color());
            if right - left >= galley.size().x + 6.0 {
                painter.galley(
                    pos2((left + right - galley.size().x) * 0.5, y + 7.0),
                    galley,
                    chapter.color(),
                );
            }
        }
        let nearest = |px: f32| {
            nodes
                .iter()
                .filter(|(time, _, _, _)| (x(*time) - px).abs() <= 6.0)
                .min_by(|a, b| (x(a.0) - px).abs().total_cmp(&(x(b.0) - px).abs()))
        };
        // Overlapping zero-duration nodes remain individually reachable.
        let mut selection = None;
        response.context_menu(|ui| {
            egui::ScrollArea::vertical()
                .max_height(460.0)
                .show(ui, |ui| {
                    for &(time, step, source, label) in &nodes {
                        let name = &self.catalog.steps[step].name;
                        if ui
                            .button(format!("{} · {name} · {label}", timecode(time)))
                            .clicked()
                        {
                            selection = Some((time, step, source));
                            ui.close_menu();
                        }
                    }
                });
        });
        let mut scrub = None;
        if let Some(pos) = response
            .interact_pointer_pos()
            .filter(|_| response.dragged() || response.clicked())
        {
            if let Some(&(time, step, source, _)) = nearest(pos.x) {
                selection = Some((time, step, source));
            } else {
                let time = time_at(pos.x);
                scrub = Some((step_at(time), time));
            }
        }
        if let Some((px, step)) = hovered {
            let (time, step, stage) = nearest(px).map_or_else(
                || {
                    (
                        time_at(px),
                        step,
                        if step == self.step {
                            self.current_phase()
                        } else {
                            "Recorded progress".into()
                        },
                    )
                },
                |&(time, step, _, label)| (time, step, label.to_owned()),
            );
            response.on_hover_ui(|ui| {
                style(ui);
                ui.label(
                    RichText::new(format!(
                        "{} · {} · {stage}",
                        self.chapters[step].name(),
                        stage_name(&self.catalog.steps[step].name)
                    ))
                    .strong(),
                );
                ui.label(
                    RichText::new(format!("{} / {}", timecode(time), timecode(self.total)))
                        .monospace()
                        .color(muted()),
                );
            });
        }
        if let Some((time, step, source)) = selection {
            self.playing = false;
            self.select_node_frame(step, time, source);
        } else if let Some((step, time)) = scrub {
            self.playing = false;
            self.select(step, time, time >= self.total);
        }
        rect
    }

    fn playback_controls(&mut self, ui: &mut Ui) -> (Rect, [Rect; 3]) {
        let (row, _) =
            ui.allocate_exact_size(vec2(ui.available_width(), CONTROLS_HEIGHT), Sense::hover());
        let wide = row.width() >= 760.0;
        let mut left = ui.new_child(
            egui::UiBuilder::new()
                .max_rect(row)
                .layout(Layout::left_to_right(Align::Center)),
        );
        left.label(
            RichText::new(format!(
                "{} / {}",
                timecode(self.position),
                timecode(self.total)
            ))
            .monospace()
            .size(14.0)
            .strong()
            .color(text()),
        );
        if wide {
            let mode = match self.playback_mode {
                PlaybackMode::Cinema => "CINEMA",
                PlaybackMode::Inspect => "INSPECT",
            };
            badge(&mut left, mode, cyan());
        }
        let x = if wide {
            row.center().x - 104.0
        } else {
            left.min_rect().right() + 10.0
        };
        let mut middle = ui.new_child(
            egui::UiBuilder::new()
                .max_rect(Rect::from_min_max(pos2(x, row.top()), row.max))
                .layout(Layout::left_to_right(Align::Center)),
        );
        middle.spacing_mut().item_spacing.x = 3.0;
        if icon(
            &mut middle,
            Icon::Skip(Direction::Previous, true),
            "Previous step (Shift+Left)",
        ) {
            self.navigate_step(Direction::Previous);
        }
        if icon(
            &mut middle,
            Icon::Skip(Direction::Previous, false),
            "Previous subflow (Left)",
        ) {
            self.navigate_subflow(Direction::Previous);
        }
        if middle
            .small_button("[")
            .on_hover_text("Previous frame")
            .clicked()
        {
            self.step_frame(-1);
        }
        if middle
            .small_button("]")
            .on_hover_text("Next frame")
            .clicked()
        {
            self.step_frame(1);
        }
        middle.toggle_value(&mut self.looping, "Loop");
        if icon(
            &mut middle,
            Icon::Play(self.playing),
            "Play / pause (Space)",
        ) {
            self.toggle_playback();
        }
        if icon(
            &mut middle,
            Icon::Skip(Direction::Next, false),
            "Next subflow (Right)",
        ) {
            self.navigate_subflow(Direction::Next);
        }
        if icon(
            &mut middle,
            Icon::Skip(Direction::Next, true),
            "Next step (Shift+Right)",
        ) {
            self.navigate_step(Direction::Next);
        }
        if icon(&mut middle, Icon::Restart, "Restart step (R)") {
            self.restart_step();
        }
        let mut right = ui.new_child(
            egui::UiBuilder::new()
                .max_rect(Rect::from_min_max(
                    pos2(middle.min_rect().right() + 3.0, row.top()),
                    row.max,
                ))
                .layout(Layout::right_to_left(Align::Center)),
        );
        right.spacing_mut().item_spacing.x = 4.0;
        pill(&mut right, "?", muted(), false).on_hover_text(
            "Space  Play / pause\n[ / ]  Previous / next frame\nLeft / Right  Subflow\nShift+Left / Right  Stage\nHome / End  Start / end\nC  Cinema / Inspect\n1 / 2 / 3  2D / Split / 3D\nF  Fit\nP  Panel\nL  Log\nR  Restart stage\n+ / −  Playback speed",
        );
        let speeds = if wide {
            &[0.25, 8.0, 32.0, 64.0][..]
        } else {
            &[0.25, 0.5, 1.0, 2.0, 4.0, 8.0, 32.0, 64.0][..]
        };
        let speed = if wide && !speeds.contains(&self.speed) {
            "Speed".into()
        } else {
            format!("{}×", self.speed)
        };
        right.menu_button(speed, |ui| {
            for &speed in speeds {
                ui.selectable_value(&mut self.speed, speed, format!("{speed}×"));
            }
        });
        if wide {
            for speed in [4.0, 2.0, 1.0, 0.5] {
                let selected = speed == self.speed;
                if pill(
                    &mut right,
                    &format!("{speed}×"),
                    if selected { cyan() } else { muted() },
                    selected,
                )
                .clicked()
                {
                    self.speed = speed;
                }
            }
        }
        (row, [left.min_rect(), middle.min_rect(), right.min_rect()])
    }
}

fn interpolate_ns(start: u64, end: u64, fraction: f64) -> u64 {
    start + (((end - start) as f64 * fraction.clamp(0.0, 1.0)) as u64).min(end - start)
}

fn paint_log_fade(ui: &Ui, rect: Rect) {
    let mut mesh = egui::Mesh::default();
    let shade = obsidian().gamma_multiply(0.72);
    for (position, color) in [
        (rect.left_top(), shade),
        (rect.right_top(), shade),
        (rect.left_top() + vec2(0.0, 10.0), Color32::TRANSPARENT),
        (rect.right_top() + vec2(0.0, 10.0), Color32::TRANSPARENT),
    ] {
        mesh.colored_vertex(position, color);
    }
    mesh.add_triangle(0, 1, 2);
    mesh.add_triangle(2, 1, 3);
    ui.painter().add(mesh);
}

fn timecode(seconds: f64) -> String {
    let seconds = seconds.max(0.0) as u64;
    format!("{:02}:{:02}", seconds / 60, seconds % 60)
}

enum Icon {
    Skip(Direction, bool),
    Play(bool),
    Restart,
}

fn icon(ui: &mut Ui, icon: Icon, tooltip: &str) -> bool {
    let play = matches!(icon, Icon::Play(_));
    let response = ui
        .add_sized(
            [if play { 41.0 } else { 29.0 }, 24.0],
            egui::Button::new("")
                .fill(if play {
                    glass().lerp_to_gamma(teal(), 0.42)
                } else {
                    glass()
                })
                .stroke(Stroke::new(1.0, if play { teal() } else { border() }))
                .corner_radius(7),
        )
        .on_hover_text(tooltip);
    let painter = ui.painter();
    let center = response.rect.center();
    let color: Color32 = if response.hovered() || play {
        cyan()
    } else {
        text()
    };
    let triangle = |at: egui::Pos2, sign: f32, size: f32| {
        painter.add(egui::Shape::convex_polygon(
            vec![
                at + vec2(size * sign, 0.0),
                at + vec2(-size * sign, -size),
                at + vec2(-size * sign, size),
            ],
            color,
            Stroke::NONE,
        ));
    };
    match icon {
        Icon::Skip(direction, bar) => {
            let sign = if matches!(direction, Direction::Next) {
                1.0
            } else {
                -1.0
            };
            triangle(
                center + vec2(if bar { -2.0 * sign } else { -3.5 }, 0.0),
                sign,
                3.5,
            );
            if bar {
                painter.vline(
                    center.x + sign * 4.0,
                    (center.y - 5.0)..=(center.y + 5.0),
                    Stroke::new(1.4, color),
                );
            } else {
                triangle(center + vec2(3.5, 0.0), sign, 3.5);
            }
        }
        Icon::Play(false) => triangle(center, 1.0, 5.0),
        Icon::Play(true) => {
            for dx in [-2.75, 2.75] {
                painter.rect_filled(
                    Rect::from_center_size(center + vec2(dx, 0.0), vec2(2.4, 10.0)),
                    0,
                    color,
                );
            }
        }
        Icon::Restart => {
            let points = (0..=15)
                .map(|i| {
                    let a = 0.4 + 5.2 * i as f32 / 15.0;
                    center + vec2(a.cos(), a.sin()) * 5.0
                })
                .collect::<Vec<_>>();
            let tip = points[15];
            painter.add(egui::Shape::line(points, Stroke::new(1.3, color)));
            painter.line_segment([tip, tip + vec2(-3.9, 0.0)], Stroke::new(1.3, color));
            painter.line_segment([tip, tip + vec2(0.0, -3.9)], Stroke::new(1.3, color));
        }
    }
    response.clicked()
}

#[cfg(test)]
#[test]
fn playback_control_groups_fit_at_narrow_and_wide_breakpoints() {
    use super::data::tests::Fixture;
    let fixture = Fixture::new();
    fixture.write(
        "catalog.json",
        serde_json::json!({
            "schema":"ecos.replay.catalog.v1", "workspace":fixture.0,
            "steps":[{"name":"routing", "seconds":1.0, "reason":"", "metrics":[]}]
        }),
    );
    let mut app = ReplayApp::open(&fixture.0.join("catalog.json")).unwrap();
    app.speed = 64.0;
    for width in [600.0, 650.0, 700.0, 760.0, 1280.0] {
        let ctx = egui::Context::default();
        let screen = Rect::from_min_size(egui::Pos2::ZERO, vec2(width, 100.0));
        let _ = ctx.run(
            egui::RawInput {
                screen_rect: Some(screen),
                ..Default::default()
            },
            |ctx| {
                egui::CentralPanel::default()
                    .frame(egui::Frame::NONE)
                    .show(ctx, |ui| {
                        let (row, [left, middle, right]) = app.playback_controls(ui);
                        assert_eq!(row.width(), width);
                        for group in [left, middle, right] {
                            assert!(row.contains_rect(group), "{group:?} outside {row:?}");
                        }
                        assert!(
                            left.right() < middle.left() && middle.right() < right.left(),
                            "control groups overlap at {width}: {left:?} {middle:?} {right:?}"
                        );
                    });
            },
        );
    }
}
