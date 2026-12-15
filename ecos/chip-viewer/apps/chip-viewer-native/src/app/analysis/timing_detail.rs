//! Selected timing path, stage navigator and delay chart.
use super::*;

fn stepper(ui: &mut egui::Ui, path: &TimingPath, selected: &mut Option<usize>) {
    use crate::app::viewer::Step;
    ui.horizontal(|ui| {
        let count = path.stages.len();
        if ui
            .add(egui::Button::new("‹").min_size(egui::vec2(22.0, 20.0)))
            .on_hover_text("Previous stage")
            .clicked()
        {
            *selected = Step::Previous.index(*selected, count);
        }
        if ui
            .add(egui::Button::new("›").min_size(egui::vec2(22.0, 20.0)))
            .on_hover_text("Next stage")
            .clicked()
        {
            *selected = Step::Next.index(*selected, count);
        }
        let text = selected.map_or_else(
            || format!("Stage delay · {count} stages"),
            |i| {
                format!(
                    "{}/{}  {}",
                    i + 1,
                    count,
                    timing_stage_full_pin(&path.stages[i])
                )
            },
        );
        ui.add(egui::Label::new(text).truncate());
    });
}

fn rows(
    ui: &mut egui::Ui,
    path: &TimingPath,
    selected: &mut Option<usize>,
    previous: Option<usize>,
) -> bool {
    let mut clicked = false;
    let height = ui.spacing().interact_size.y.max(20.0);
    let mut scroll = egui::ScrollArea::vertical()
        .id_salt(("timing_stages", &path.path_id))
        .auto_shrink([false, false]);
    if *selected != previous {
        scroll = scroll.vertical_scroll_offset(
            (selected.unwrap_or_default() as f32 * (height + ui.spacing().item_spacing.y)
                - ui.available_height() * 0.5)
                .max(0.0),
        );
    }
    scroll.show_rows(ui, height, path.stages.len(), |ui, range| {
        for i in range {
            let stage = &path.stages[i];
            let text = format!(
                "#{}  {}  {}",
                i + 1,
                format_timing_delay(stage.delay_ns),
                timing_stage_full_pin(stage)
            );
            if ui
                .add_sized(
                    [ui.available_width(), height],
                    egui::Button::new(egui::RichText::new(text).small())
                        .truncate()
                        .selected(*selected == Some(i)),
                )
                .on_hover_text(timing_stage_tooltip(i, stage, false))
                .clicked()
            {
                *selected = Some(i);
                clicked = true;
            }
        }
    });
    clicked
}

impl TimingPanelState {
    pub(super) fn timeline(&mut self, ui: &mut egui::Ui) -> Option<Rect32> {
        let path_index = self.selected_path?;
        let path = self.analysis.paths.get(path_index)?;
        let geometry = self.geometry.as_ref()?;
        let path_color = timing_path_color(path.analysis_type);
        let mut overlay_mode = self.overlay_mode;
        let mut selected_stage = self.selected_stage;
        let mut close = false;
        let mut fit_requested = false;
        let mut stage_focus = None;

        let max_delay_stage = path
            .stages
            .iter()
            .enumerate()
            .filter_map(|(index, stage)| stage.delay_ns.map(|delay| (index, delay.abs())))
            .max_by(|left, right| left.1.total_cmp(&right.1));

        ui.horizontal(|ui| {
            ui.strong("TIMING PATH");
            ui.colored_label(
                path_color,
                egui::RichText::new(format!("{:+.4} ns", path.slack_ns)).small(),
            );
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                close = ui
                    .small_button("×")
                    .on_hover_text("Close timing path")
                    .clicked();
                if ui
                    .add_enabled(
                        self.selected_bbox().is_some(),
                        egui::Button::new("Fit").small(),
                    )
                    .clicked()
                {
                    fit_requested = true;
                }
            });
        });
        if close {
            self.selected_path = None;
            self.selected_stage = None;
            self.geometry = None;
            return None;
        }
        ui.horizontal_wrapped(|ui| {
            ui.menu_button("Details", |ui| {
                path_details(ui, path, geometry, max_delay_stage);
            });
            for mode in [
                TimingOverlayMode::Routed,
                TimingOverlayMode::Simplified,
                TimingOverlayMode::Both,
            ] {
                if ui
                    .selectable_label(
                        overlay_mode == mode,
                        egui::RichText::new(mode.label()).color(match mode {
                            TimingOverlayMode::Routed => path_color,
                            TimingOverlayMode::Simplified => SIMPLIFIED_TIMING_COLOR,
                            TimingOverlayMode::Both => ecos_text_primary(),
                        }),
                    )
                    .clicked()
                {
                    overlay_mode = mode;
                }
            }
            ui.menu_button("Legend", |ui| {
                timing_color_legend(ui, path_color, "Routed");
                timing_color_legend(ui, SIMPLIFIED_TIMING_COLOR, "Simplified");
                timing_color_legend(ui, START_PIN_COLOR, "Start");
                timing_color_legend(ui, END_PIN_COLOR, "End");
                timing_color_legend(ui, STAGE_PIN_COLOR, "Stage");
                timing_color_legend(ui, MAX_DELAY_COLOR, "Max delay");
                timing_color_legend(ui, NEGATIVE_DELAY_COLOR, "Negative delay");
                timing_color_legend(ui, HIGHLIGHTED_ROUTE_COLOR, "Selected route");
                timing_color_legend(ui, HIGHLIGHTED_CONNECTION_COLOR, "Selected link");
                timing_color_legend(ui, LAUNCH_CLOCK_COLOR, "Launch clock route");
                timing_color_legend(ui, CAPTURE_CLOCK_COLOR, "Capture clock route");
            });
        });

        let stage_count = path.stages.len();
        if stage_count > 0 {
            let delays = path
                .stages
                .iter()
                .map(|stage| stage.delay_ns)
                .collect::<Vec<_>>();
            let scale = TimelineDelayScale::new(&delays);
            let graph_height = (ui.available_height() * 0.44).clamp(90.0, TIMELINE_GRAPH_HEIGHT);
            let previous = selected_stage;
            stepper(ui, path, &mut selected_stage);
            ui.add_space(3.0);
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 4.0;
                let (axis_rect, _) = ui.allocate_exact_size(
                    egui::vec2(TIMELINE_Y_AXIS_WIDTH, graph_height),
                    egui::Sense::hover(),
                );
                let axis_plot_top = axis_rect.top() + timing_labels::PLOT_TOP;
                let axis_plot_bottom =
                    axis_rect.bottom() - TIMELINE_AXIS_LABEL_HEIGHT - TIMELINE_VERTICAL_PADDING;
                paint_timeline_axis(
                    ui.painter_at(axis_rect),
                    axis_rect,
                    &scale,
                    axis_plot_top,
                    axis_plot_bottom,
                );

                egui::ScrollArea::horizontal()
                    .id_salt("chip_viewer_timing_delay_timeline")
                    .auto_shrink([false, false])
                    .max_height(graph_height)
                    .show(ui, |ui| {
                        let minimum_width = ui.available_width().max(180.0);
                        let spacing = ((minimum_width - TIMELINE_HORIZONTAL_PADDING * 2.0)
                            / stage_count.saturating_sub(1).max(1) as f32)
                            .max(TIMELINE_STAGE_SPACING);
                        let content_width = (stage_count.saturating_sub(1) as f32 * spacing
                            + TIMELINE_HORIZONTAL_PADDING * 2.0)
                            .max(minimum_width);
                        let (rect, _) = ui.allocate_exact_size(
                            egui::vec2(content_width, graph_height),
                            egui::Sense::hover(),
                        );
                        let painter = ui.painter_at(rect);
                        painter.rect_filled(rect, 6.0, egui::Color32::from_rgb(24, 26, 30));

                        let plot_top = rect.top() + timing_labels::PLOT_TOP;
                        let plot_bottom =
                            rect.bottom() - TIMELINE_AXIS_LABEL_HEIGHT - TIMELINE_VERTICAL_PADDING;
                        paint_timeline_grid(&painter, rect, &scale, plot_top, plot_bottom);
                        let node_pos = |stage_index: usize| {
                            egui::pos2(
                                rect.left()
                                    + TIMELINE_HORIZONTAL_PADDING
                                    + stage_index as f32 * spacing,
                                scale.y(delays[stage_index], plot_top, plot_bottom),
                            )
                        };

                        if let Some(index) = selected_stage.filter(|_| previous != selected_stage) {
                            ui.scroll_to_rect(
                                egui::Rect::from_center_size(
                                    node_pos(index),
                                    egui::vec2(24.0, 10.0),
                                ),
                                Some(egui::Align::Center),
                            );
                        }
                        let zero_y = scale.y(Some(0.0), plot_top, plot_bottom);
                        let visible = ui.clip_rect();
                        let first =
                            ((visible.left() - rect.left() - TIMELINE_HORIZONTAL_PADDING - 12.0)
                                / spacing) as usize;
                        let last = (((visible.right() - rect.left() + 12.0) / spacing).ceil()
                            as usize)
                            .min(stage_count);
                        for stage_index in first..last {
                            let stage = &path.stages[stage_index];
                            let point = node_pos(stage_index);
                            let selected = selected_stage == Some(stage_index);
                            let is_max =
                                max_delay_stage.is_some_and(|(index, _)| index == stage_index);
                            let bar_color =
                                timing_delay_segment_color(stage.delay_ns, is_max, path_color);
                            let bar_top = point.y.min(zero_y);
                            let bar_bottom = point.y.max(zero_y).max(bar_top + 1.5);
                            painter.rect_filled(
                                egui::Rect::from_min_max(
                                    egui::pos2(point.x - 3.5, bar_top),
                                    egui::pos2(point.x + 3.5, bar_bottom),
                                ),
                                1.5,
                                bar_color,
                            );
                            let marker_color = if selected {
                                SELECTED_PIN_COLOR
                            } else if stage_index == 0 {
                                START_PIN_COLOR
                            } else if stage_index + 1 == stage_count {
                                END_PIN_COLOR
                            } else {
                                STAGE_PIN_COLOR
                            };
                            let radius = if selected { 5.0 } else { 3.2 };
                            painter.circle_filled(
                                point,
                                radius + 1.5,
                                egui::Color32::from_black_alpha(230),
                            );
                            painter.circle_filled(point, radius, marker_color);
                            if selected {
                                painter.circle_stroke(
                                    point,
                                    radius + 2.5,
                                    egui::Stroke::new(2.0_f32, SELECTED_PIN_RING_COLOR),
                                );
                            }
                            let label_color = if selected {
                                egui::Color32::WHITE
                            } else {
                                ecos_text_secondary()
                            };
                            painter.text(
                                egui::pos2(point.x, rect.bottom() - 10.0),
                                egui::Align2::CENTER_CENTER,
                                format!("#{}", stage_index + 1),
                                egui::FontId::monospace(8.0),
                                label_color,
                            );
                            if selected || (is_max && selected_stage.is_none()) {
                                timing_labels::delay(
                                    &painter,
                                    rect,
                                    point.x,
                                    format_timing_delay(stage.delay_ns),
                                    if selected {
                                        HIGHLIGHTED_ROUTE_COLOR
                                    } else {
                                        MAX_DELAY_COLOR
                                    },
                                );
                            }
                            let node_rect = egui::Rect::from_min_max(
                                egui::pos2(point.x - 10.0, plot_top - 4.0),
                                egui::pos2(point.x + 10.0, rect.bottom() - 2.0),
                            );

                            let response = ui
                                .interact(
                                    node_rect,
                                    ui.id().with(("timing_delay_node", stage_index)),
                                    egui::Sense::click(),
                                )
                                .on_hover_text(timing_stage_tooltip(stage_index, stage, is_max));
                            if response.clicked() {
                                selected_stage = Some(stage_index);
                                stage_focus = timing_stage_focus_bbox(path, geometry, stage_index);
                            }
                        }
                    });
            });
            let row_click = rows(ui, path, &mut selected_stage, previous);
            if row_click || previous != selected_stage {
                stage_focus =
                    selected_stage.and_then(|i| timing_stage_focus_bbox(path, geometry, i));
            }
        }

        self.overlay_mode = overlay_mode;
        self.selected_stage = selected_stage;
        if let Some(bbox) = stage_focus {
            return Some(bbox);
        }
        if fit_requested {
            return self.selected_bbox();
        }
        None
    }
}

fn path_details(
    ui: &mut egui::Ui,
    path: &TimingPath,
    geometry: &TimingPathGeometry,
    max_delay_stage: Option<(usize, f64)>,
) {
    ui.set_max_width(300.0);
    ui.label(
        egui::RichText::new(format!(
            "{} · {} → {}",
            path.path_group,
            abbreviate_timing_name(&path.start_point, 42),
            abbreviate_timing_name(&path.end_point, 42)
        ))
        .small()
        .color(ecos_text_secondary()),
    )
    .on_hover_text(format!(
        "Start: {}\nEnd: {}",
        path.start_point, path.end_point
    ));
    if let Some((stage_index, delay_ns)) = max_delay_stage {
        ui.separator();
        ui.label(
            egui::RichText::new(format!(
                "max delay #{} {}",
                stage_index + 1,
                format_timing_delay(Some(delay_ns))
            ))
            .small()
            .strong()
            .color(MAX_DELAY_COLOR),
        );
    }

    ui.separator();
    ui.label(
        egui::RichText::new(format!(
            "{} routed shapes · {} nets",
            geometry.wire_shape_ids.len(),
            geometry.net_count
        ))
        .small()
        .color(ecos_text_secondary()),
    );
    if geometry.truncated_routed_shapes {
        ui.colored_label(
            ecos_warning(),
            format!("limited to {MAX_ROUTED_TIMING_SHAPES} shapes"),
        );
    }
    if geometry.missing_anchor_count > 0 {
        ui.colored_label(
            ecos_warning(),
            format!("{} stages without geometry", geometry.missing_anchor_count),
        );
    }
    if geometry.untrimmed_net_count > 0 {
        ui.colored_label(
            ecos_warning(),
            format!(
                "{} net routes could not be trimmed",
                geometry.untrimmed_net_count
            ),
        );
    }
    let clock_untrimmed = geometry
        .launch_clock_path
        .untrimmed_net_count
        .saturating_add(geometry.capture_clock_path.untrimmed_net_count);
    if clock_untrimmed > 0 {
        ui.colored_label(
            ecos_warning(),
            format!("{clock_untrimmed} clock routes could not be trimmed"),
        );
    }
    let launch_clock_path_missing = !path.launch_clock_virtual
        && path
            .launch_clock_path
            .as_ref()
            .is_none_or(|path| path.is_empty());
    let capture_clock_path_missing = !path.capture_clock_virtual
        && path
            .capture_clock_path
            .as_ref()
            .is_none_or(|path| path.is_empty());
    if launch_clock_path_missing || capture_clock_path_missing {
        let warning =
            "Clock route metadata is absent. Rerun STA with this ECC build to export clock paths.";
        ui.label(egui::RichText::new(warning).small().color(ecos_warning()));
    }

    timing_clock_labels(
        ui,
        &geometry.launch_clock,
        LAUNCH_CLOCK_COLOR,
        "Launch clock",
    );
    timing_clock_labels(
        ui,
        &geometry.capture_clock,
        CAPTURE_CLOCK_COLOR,
        "Capture clock",
    );
}
