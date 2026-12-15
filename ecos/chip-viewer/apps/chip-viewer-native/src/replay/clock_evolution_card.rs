use super::{ClockCompareView, ClockStageSummary, Histogram, BIN_COUNT};
use crate::replay::{console_style::*, ReplayApp};
use egui::{pos2, vec2, Align2, FontId, Rect, RichText, Sense, Shape, Stroke, Ui};

impl ReplayApp {
    pub(in crate::replay) fn clock_evolution_card(&mut self, ui: &mut Ui) {
        if self.clock_tree.is_none()
            || !matches!(
                super::super::step_kind(&self.catalog.steps[self.step].name).as_str(),
                "cts" | "filler"
            )
        {
            return;
        }
        let stages = self.clock_stages();
        if stages.is_empty() {
            return;
        }
        let mut choice = self.clock_compare_view;
        card().show(ui, |ui| {
            ui.set_width(ui.available_width());
            heading(ui, "CLOCK TREE EVOLUTION");
            ui.add_space(4.0);
            ui.horizontal_wrapped(|ui| {
                ui.spacing_mut().item_spacing.x = 4.0;
                if pill(ui, "Auto", cyan(), choice == ClockCompareView::Auto).clicked() {
                    choice = ClockCompareView::Auto;
                }
                for stage in stages {
                    let preview = ClockCompareView::from(stage.kind);
                    let ready = preview != ClockCompareView::PostRoute || self.clock_load.is_none();
                    if ui
                        .add_enabled_ui(ready, |ui| {
                            pill(ui, stage.label, stage.kind.card_color(), choice == preview)
                        })
                        .inner
                        .clicked()
                    {
                        choice = preview;
                    }
                }
            });
            ui.add_space(7.0);
            egui::ScrollArea::horizontal()
                .id_salt("clock_evolution_grid")
                .show(ui, |ui| metrics(ui, stages));
            ui.add_space(8.0);
            if let Some(histogram) = &self.clock_evolution.comparison.histograms[stages.len() - 1] {
                histogram.paint(ui);
            } else {
                ui.label(
                    RichText::new("Topology summary (no timing arrivals recorded)")
                        .size(11.0)
                        .color(muted()),
                );
            }
        });
        if self.clock_compare_view != choice {
            self.clock_compare_view = choice;
            if choice != ClockCompareView::Auto {
                self.playing = false;
            }
        }
        ui.add_space(6.0);
    }
}

fn timing_text(value: Option<f64>) -> String {
    value.map_or_else(|| "—".into(), |v| format!("{v:.3}"))
}

fn skew_delta(delta: f64) -> egui::Label {
    egui::Label::new(
        RichText::new(format!("Δ {delta:+.2}"))
            .size(9.0)
            .monospace(),
    )
    .wrap_mode(egui::TextWrapMode::Extend)
}

fn metric_value(text: String) -> egui::Label {
    egui::Label::new(RichText::new(text).size(10.0).monospace())
        .wrap_mode(egui::TextWrapMode::Extend)
}

fn metrics(ui: &mut Ui, stages: &[ClockStageSummary]) -> Rect {
    egui::Grid::new("clock_evolution_metrics")
        .spacing(vec2(4.0, 4.0))
        .min_col_width(0.0)
        .striped(true)
        .show(ui, |ui| {
            for name in ["Stage", "Depth", "Buf", "Skew", "Max (ns)"] {
                ui.label(RichText::new(name).size(10.0).strong().color(muted()));
            }
            ui.end_row();
            let mut previous_skew = None;
            for stage in stages {
                ui.vertical(|ui| {
                    ui.spacing_mut().item_spacing.y = 0.0;
                    ui.add(
                        egui::Label::new(
                            RichText::new(stage.label)
                                .size(10.0)
                                .strong()
                                .color(stage.kind.card_color()),
                        )
                        .wrap_mode(egui::TextWrapMode::Extend),
                    )
                    .on_hover_text(format!(
                        "{} sinks\nMin arrival {} ns\nMax slew {} ns",
                        stage.sinks,
                        timing_text(stage.min_arrival_ns),
                        timing_text(stage.max_slew_ns),
                    ));
                    if stage.skew_ns.is_none() {
                        ui.add(
                            egui::Label::new(
                                RichText::new("Topology only").size(9.0).color(muted()),
                            )
                            .wrap_mode(egui::TextWrapMode::Extend),
                        );
                    }
                });
                ui.add(metric_value(stage.max_level.to_string()));
                ui.add(metric_value(stage.buffers.to_string()));
                ui.vertical(|ui| {
                    ui.spacing_mut().item_spacing.y = 1.0;
                    ui.add(metric_value(timing_text(stage.skew_ns)))
                        .on_hover_text(if stage.skew_ns.is_some() {
                            "Sink skew (ns)"
                        } else {
                            "Topology only"
                        });
                    if let Some((current, previous)) = stage.skew_ns.zip(previous_skew) {
                        let delta = current - previous;
                        let color = if delta < 0.0 {
                            emerald()
                        } else if delta > 0.0 {
                            amber()
                        } else {
                            muted()
                        };
                        egui::Frame::NONE
                            .fill(glass().lerp_to_gamma(color, 0.15))
                            .corner_radius(3)
                            .inner_margin(egui::Margin::symmetric(2, 0))
                            .show(ui, |ui| {
                                ui.visuals_mut().override_text_color = Some(color);
                                ui.add(skew_delta(delta))
                                    .on_hover_text("Skew change from the previous stage (ns)");
                            });
                    }
                });
                ui.add(metric_value(timing_text(stage.max_arrival_ns)))
                    .on_hover_text("Maximum sink arrival (ns)");
                ui.end_row();
                previous_skew = stage.skew_ns;
            }
        })
        .response
        .rect
}

impl Histogram {
    fn paint(&self, ui: &mut Ui) {
        ui.label(
            RichText::new("Sink latency · arrival records")
                .size(11.0)
                .strong()
                .color(text()),
        );
        let (rect, _) = ui.allocate_exact_size(vec2(ui.available_width(), 88.0), Sense::hover());
        let chart = Rect::from_min_max(rect.min + vec2(1.0, 8.0), rect.max - vec2(1.0, 17.0));
        let painter = ui.painter();
        painter.rect_filled(chart, 4.0, obsidian());
        let peak = self
            .series
            .iter()
            .flat_map(|(_, bins)| bins)
            .copied()
            .max()
            .unwrap_or(1);
        for fraction in [0.5, 1.0] {
            let y = chart.top() + chart.height() * fraction;
            painter.hline(chart.x_range(), y, Stroke::new(1.0, border()));
        }
        for (kind, bins) in &self.series {
            let mut path = Vec::with_capacity(BIN_COUNT * 2 + 2);
            path.push(chart.left_bottom());
            for (index, &count) in bins.iter().enumerate() {
                let step = chart.width() / BIN_COUNT as f32;
                let left = chart.left() + index as f32 * step;
                let top = chart.bottom() - (chart.height() - 4.0) * count as f32 / peak as f32;
                if count > 0 {
                    painter.rect_filled(
                        Rect::from_min_max(pos2(left, top), pos2(left + step, chart.bottom())),
                        0.0,
                        kind.card_color().gamma_multiply(0.18),
                    );
                }
                path.extend([pos2(left, top), pos2(left + step, top)]);
            }
            path.push(chart.right_bottom());
            painter.add(Shape::line(path, Stroke::new(1.5, kind.card_color())));
        }
        let axis_label = |value: f64, x, align| {
            painter.text(
                pos2(x, rect.bottom()),
                align,
                format!("{value:.3} ns"),
                FontId::monospace(10.0),
                muted(),
            );
        };
        if self.min_ns == self.max_ns {
            axis_label(self.min_ns, chart.center().x, Align2::CENTER_BOTTOM);
        } else {
            axis_label(self.min_ns, chart.left(), Align2::LEFT_BOTTOM);
            axis_label(self.max_ns, chart.right(), Align2::RIGHT_BOTTOM);
        }
        ui.horizontal_wrapped(|ui| {
            for (kind, _) in &self.series {
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = 4.0;
                    let (swatch, _) = ui.allocate_exact_size(vec2(9.0, 2.0), Sense::hover());
                    ui.painter().rect_filled(swatch, 1.0, kind.card_color());
                    ui.label(
                        RichText::new(kind.label())
                            .size(10.0)
                            .color(kind.card_color()),
                    );
                });
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_metrics_fit_inside_a_260_point_drawer() {
        use super::super::ClockStageKind;
        let stages = [
            ClockStageKind::PreCts,
            ClockStageKind::PostCts,
            ClockStageKind::PostRoute,
        ]
        .into_iter()
        .enumerate()
        .map(|(i, kind)| ClockStageSummary {
            kind,
            step_index: i,
            label: kind.label(),
            sinks: 12345,
            buffers: 7890,
            max_level: 12,
            min_arrival_ns: Some(0.001),
            max_arrival_ns: Some(12.345),
            skew_ns: (i > 0).then_some(1.133 / i.max(1) as f64),
            max_slew_ns: Some(0.567),
            sink_arrivals_ns: Vec::new(),
            flyline_overlay: None,
            attempt: String::new(),
            publication: None,
        })
        .collect::<Vec<_>>();
        for stages in [&stages[..2], &stages[..]] {
            let ctx = egui::Context::default();
            let drawer = Rect::from_min_size(egui::Pos2::ZERO, vec2(260.0, 720.0));
            let mut inner = Rect::NOTHING;
            let mut grid = Rect::NOTHING;
            let mut draw = || {
                ctx.run(
                    egui::RawInput {
                        screen_rect: Some(drawer),
                        ..Default::default()
                    },
                    |ctx| {
                        egui::CentralPanel::default()
                            .frame(panel())
                            .show(ctx, |ui| {
                                card().show(ui, |ui| {
                                    inner = ui.available_rect_before_wrap();
                                    grid = metrics(ui, stages);
                                });
                            });
                    },
                )
            };
            let _ = draw();
            let output = draw();
            assert!(
                inner.contains_rect(grid),
                "grid {grid:?} outside card {inner:?}"
            );
            for label in ["Max (ns)", "1.133", "12.345"] {
                let text = output
                    .shapes
                    .iter()
                    .find_map(|shape| match &shape.shape {
                        Shape::Text(text) if text.galley.text() == label => Some(text),
                        _ => None,
                    })
                    .unwrap_or_else(|| panic!("missing {label}"));
                assert!(
                    !text.galley.elided && text.galley.rows.len() == 1,
                    "{label}"
                );
                assert!(
                    inner.contains_rect(text.galley.rect.translate(text.pos.to_vec2())),
                    "{label}"
                );
            }
        }
    }

    #[test]
    fn skew_delta_keeps_its_sign_and_stays_on_one_line_in_a_narrow_cell() {
        let ctx = egui::Context::default();
        let _ = ctx.run(Default::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                ui.allocate_ui(egui::vec2(15.0, 32.0), |ui| {
                    ui.set_width(15.0);
                    let (_, galley, _) = skew_delta(-0.127).layout_in_ui(ui);
                    assert_eq!(galley.text(), "Δ -0.13");
                    assert_eq!(galley.rows.len(), 1);
                });
            });
        });
    }
}
