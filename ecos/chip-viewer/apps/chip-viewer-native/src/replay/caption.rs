//! Concise descriptions of what is actually visible at the current sample.
use super::{clock_evolution::ClockCompareView, ReplayApp};
use crate::replay::console_style as palette;
use egui::{Color32, FontId, Rect};

#[path = "caption_metrics.rs"]
pub(super) mod metrics;

impl ReplayApp {
    pub(super) fn current_phase(&self) -> String {
        if let Some(frame) = self.retained_display() {
            return frame.phase.clone();
        }
        if let Some(scan) = self
            .analysis
            .drc_scan()
            .filter(|_| self.complete && self.pending.is_none())
        {
            return self.analysis.drc.caption(scan);
        }
        if let Some((index, label)) = self.maps.selected.zip(self.maps.selected_label()) {
            let progress = if let Some(filter) = &self.plans[self.step].cinema {
                filter
                    .maps
                    .iter()
                    .position(|clip| clip.index == index)
                    .map(|pos| (pos + 1, filter.maps.len(), filter.maps[pos].label.as_str()))
            } else {
                Some((index + 1, self.maps.len(), label))
            };
            return match progress {
                Some((pos, total, label)) if total > 1 => format!("Map {pos}/{total} · {label}"),
                _ => format!("Map · {label}"),
            };
        }
        if let Some((kind, label)) = self.analysis.selected_description() {
            return self.analysis_phase(kind, label);
        }
        if self.maps.selected.is_none()
            && self.analysis.selected.is_none()
            && self.clock_progress().is_some()
        {
            let step = super::step_kind(&self.catalog.steps[self.step].name);
            if let Some(headline) = clock_headline(self.clock_compare_view, &step) {
                return headline.into();
            }
        }
        if self.complete {
            if let Some(milestone) = self.plans[self.step]
                .cinema
                .as_ref()
                .and_then(|f| f.milestone)
            {
                return milestone.into();
            }
            return "Completed result".into();
        }
        self.recording
            .as_ref()
            .and_then(|r| {
                r.scene
                    .revision
                    .map(|i| phase_headline(&r.manifest.frames, i))
            })
            .unwrap_or_else(|| "Recorded progress".into())
    }

    fn analysis_phase(&self, kind: &str, label: &str) -> String {
        let unit = match kind {
            "timing" | "rcx" => "Corner",
            "power" => "View",
            "ir" => "Rail",
            _ => return label.to_owned(),
        };
        let progress = self.plans[self.step]
            .cinema
            .as_ref()
            .and_then(|filter| {
                view_progress(
                    filter
                        .views
                        .iter()
                        .filter(|view| view.kind == kind)
                        .map(|view| view.label.as_str()),
                    label,
                )
            })
            .or_else(|| {
                view_progress(
                    self.analysis
                        .report_views()
                        .iter()
                        .filter(|view| view.kind == kind)
                        .map(|view| view.label.as_str()),
                    label,
                )
            });
        if let Some((position, total)) = progress.filter(|(_, total)| *total > 1) {
            return format!("{unit} {position}/{total} · {label}");
        }
        label.to_owned()
    }

    pub(super) fn paint_caption(&self, ui: &mut egui::Ui, rect: Rect) -> Rect {
        // Analysis overlays need the measured rectangle before they paint.
        // Keep the card on top of their dimming and geometry passes.
        let layer = ui.layer_id();
        let hud_layer = egui::LayerId::new(layer.order, ui.id().with("replay_caption"));
        ui.ctx().set_sublayer(layer, hud_layer);
        let mut hud_ui = ui.new_child(
            egui::UiBuilder::new()
                .id_salt("replay_caption")
                .max_rect(rect)
                .layer_id(hud_layer),
        );
        hud_ui.set_clip_rect(ui.clip_rect().intersect(rect));
        let ui = &hud_ui;
        let compact_hud = self.drawer_open && !self.show_harden_signoff();
        let mut text = self.caption_text();
        if !compact_hud {
            if let Some(summary) = self.analysis.ir_summary() {
                text.push_str(&format!(" · {summary}"));
            }
        }
        let max_width = (rect.width() - 32.0).clamp(80.0, if compact_hud { 380.0 } else { 470.0 });
        let painter = ui.painter().with_clip_rect(rect);
        let title = (!compact_hud).then(|| {
            painter.layout(
                format!(
                    "{} / {}",
                    crate::step_name::token(&self.catalog.steps[self.displayed_step()].name),
                    if self.displayed_complete() {
                        "RESULT"
                    } else {
                        "REPLAY"
                    }
                ),
                FontId::proportional(13.0),
                palette::themed(Color32::from_rgb(180, 198, 215), palette::muted()),
                max_width - 20.0,
            )
        });
        let phase = painter.layout(
            self.current_phase(),
            FontId::proportional(if compact_hud { 15.5 } else { 17.0 }),
            palette::themed(Color32::from_rgb(229, 236, 244), palette::text()),
            max_width - 20.0,
        );
        let detail = painter.layout(
            text,
            FontId::proportional(if compact_hud { 11.5 } else { 12.0 }),
            palette::themed(Color32::from_rgb(111, 223, 209), palette::teal()),
            max_width - 20.0,
        );
        let sizing = self.sizing_frame().and_then(sizing_badge);
        let sizing_badge = sizing.is_some();
        let badge = sizing
            .or_else(|| self.routing_frame().and_then(routing_badge))
            .map(|(text, clean)| {
                let (ink, fill) = if clean {
                    (
                        palette::report_success(),
                        palette::themed(Color32::from_rgb(12, 48, 43), palette::glass()),
                    )
                } else if sizing_badge {
                    (
                        palette::amber(),
                        palette::themed(Color32::from_rgb(55, 38, 22), palette::glass()),
                    )
                } else {
                    (
                        palette::amber(),
                        palette::themed(Color32::from_rgb(75, 32, 30), palette::glass()),
                    )
                };
                let padding = if clean { 34.0 } else { 18.0 };
                (
                    painter.layout(
                        text,
                        FontId::proportional(13.0),
                        ink,
                        max_width - 20.0 - padding,
                    ),
                    ink,
                    fill,
                    clean,
                    padding,
                )
            });
        let width = if compact_hud {
            let badge_width = badge
                .as_ref()
                .map_or(0.0, |(text, _, _, _, padding)| text.size().x + padding);
            (phase.size().x.max(detail.size().x).max(badge_width) + 20.0)
                .clamp(120.0_f32.min(max_width), max_width)
        } else {
            max_width
        };
        let origin = rect.left_top() + egui::vec2(12.0, 12.0);
        let badge_height = if sizing_badge {
            0.0
        } else {
            badge
                .as_ref()
                .map_or(0.0, |(text, ..)| text.size().y + 12.0)
        };
        let header_height = title.as_ref().map_or(16.0, |text| text.size().y + 24.0);
        let range = self
            .retained_display()
            .is_none()
            .then(|| {
                self.analysis
                    .active_cap_range()
                    .map(|(min, max)| (min, max, self.analysis.active_cap_unit()))
                    .or_else(|| self.maps.active_range().map(|(min, max)| (min, max, None)))
            })
            .flatten();
        let height = header_height
            + phase.size().y
            + detail.size().y
            + badge_height
            + range.map_or(0.0, |(_, _, unit)| if unit.is_some() { 39.0 } else { 26.0 });
        let show_metrics = !compact_hud
            && !self.completion_results.metrics.is_empty()
            && self.complete
            && self.pending.is_none()
            && self.error.is_empty()
            && self
                .recording
                .as_ref()
                .is_some_and(|r| !r.manifest.diagnostic_only);
        let extra = if show_metrics {
            metrics::height(&self.completion_results.metrics) + 8.0
        } else {
            0.0
        };
        let card = Rect::from_min_size(origin, egui::vec2(width, height + extra));
        if compact_hud {
            painter.rect(
                card,
                7.0,
                palette::themed(
                    Color32::from_rgba_unmultiplied(11, 17, 24, 175),
                    palette::glass(),
                ),
                egui::Stroke::new(1.0, super::console_style::border()),
                egui::StrokeKind::Inside,
            );
        } else {
            painter.rect_filled(
                card,
                6.0,
                palette::themed(Color32::from_black_alpha(155), palette::glass()),
            );
        }
        let mut at = origin + egui::vec2(10.0, 6.0);
        for galley in title.into_iter().chain([phase, detail]) {
            let h = galley.size().y;
            painter.galley(at, galley, Color32::WHITE);
            at.y += h + 4.0;
        }
        if let Some((text, ink, fill, clean, padding)) = badge {
            if sizing_badge {
                at = card.left_bottom() + egui::vec2(0.0, 6.0);
            }
            let pill = Rect::from_min_size(at, text.size() + egui::vec2(padding, 6.0));
            painter.rect_filled(pill, 8.0, fill);
            painter.rect_stroke(
                pill,
                8.0,
                egui::Stroke::new(1.0, ink.gamma_multiply(0.62)),
                egui::StrokeKind::Inside,
            );
            painter.galley(at + egui::vec2(9.0, 3.0), text, ink);
            if clean {
                let icon = Rect::from_center_size(
                    egui::pos2(pill.right() - 14.0, pill.center().y),
                    egui::Vec2::splat(11.0),
                );
                super::report_stage::paint_check(&painter, icon, ink);
            }
        }
        if let Some((min, max, unit)) = range {
            let strip = Rect::from_min_size(
                egui::pos2(card.left() + 10.0, origin.y + height - 25.0),
                egui::vec2(width - 20.0, 6.0),
            );
            if unit.is_some() {
                painter.text(
                    strip.left_top() - egui::vec2(0.0, 3.0),
                    egui::Align2::LEFT_BOTTOM,
                    "Capacitance",
                    FontId::proportional(11.0),
                    super::console_style::text(),
                );
            }
            for step in 0..32 {
                let left = step as f32 / 32.0;
                let right = (step + 1) as f32 / 32.0;
                let t = (left + right) * 0.5;
                let color = if unit.is_some() {
                    super::rcx::cap_color(t)
                } else {
                    let [r, g, b, _] = crate::map_data::ColormapMode::Turbo.sample(t);
                    Color32::from_rgb(r, g, b)
                };
                painter.rect_filled(
                    Rect::from_min_max(
                        egui::pos2(strip.left() + strip.width() * left, strip.top()),
                        egui::pos2(strip.left() + strip.width() * right, strip.bottom()),
                    ),
                    0.0,
                    color,
                );
            }
            let mut endpoints = format!("{min:.2} — {max:.2}");
            if min != max && format!("{min:.2}") == format!("{max:.2}") {
                endpoints = format!("{min:.2e} — {max:.2e}");
            }
            if let Some(unit) = unit.filter(|unit| !unit.is_empty()) {
                endpoints.push(' ');
                endpoints.push_str(unit);
            }
            painter.text(
                strip.center_bottom() + egui::vec2(0.0, 3.0),
                egui::Align2::CENTER_TOP,
                endpoints,
                FontId::monospace(11.0),
                super::console_style::text(),
            );
        }
        if show_metrics {
            let metric_rect = Rect::from_min_size(
                origin + egui::vec2(10.0, height),
                egui::vec2(width - 20.0, extra),
            );
            metrics::paint(
                ui,
                metric_rect.intersect(rect),
                &self.completion_results.metrics,
            );
        }
        if let Some(badge) = self.signoff_gate() {
            let ink = palette::report_success();
            let text = painter.layout_no_wrap(badge.into(), FontId::proportional(16.0), ink);
            let size = text.size() + egui::vec2(44.0, 12.0);
            let gate = Rect::from_min_size(egui::pos2(card.left(), card.bottom() + 10.0), size);
            painter.rect_filled(gate.expand(3.0), 14, ink.gamma_multiply(0.19));
            painter.rect_filled(
                gate,
                12,
                palette::themed(Color32::from_rgb(12, 48, 43), palette::glass()),
            );
            painter.rect_stroke(
                gate,
                12,
                egui::Stroke::new(1.0, ink),
                egui::StrokeKind::Inside,
            );
            let icon = Rect::from_center_size(
                egui::pos2(gate.left() + 16.0, gate.center().y),
                egui::Vec2::splat(15.0),
            );
            super::report_stage::paint_check(&painter, icon, ink);
            painter.galley(gate.min + egui::vec2(29.0, 6.0), text, ink);
        }
        card.intersect(rect)
    }

    fn sizing_frame(&self) -> Option<&chipgeom_format::replay::Frame> {
        if self.displayed_complete()
            || !matches!(
                super::step_kind(&self.catalog.steps[self.displayed_step()].name).as_str(),
                "diffopt" | "diffsizing" | "timingoptimization" | "placement" | "preplace"
            )
        {
            return None;
        }
        let record = self.displayed_recording()?;
        record.manifest.frames.get(record.scene.revision?)
    }

    pub(super) fn signoff_gate(&self) -> Option<&'static str> {
        if !self.complete || self.pending.is_some() || !self.error.is_empty() {
            return None;
        }
        let filter = self.plans[self.step].cinema.as_ref()?;
        let badge = filter.gate?;
        self.analysis
            .clean_gate_ready(&self.catalog.steps[self.step].name)
            .then_some(badge)
    }
    pub(super) fn caption_text(&self) -> String {
        if let Some(frame) = self.retained_display() {
            return frame.caption.clone();
        }
        if !self.error.is_empty() {
            return self.error.clone();
        }
        if self.pending.is_some() {
            return "Loading this sample's recorded geometry…".into();
        }
        if self.complete
            && self.plans[self.step]
                .cinema
                .as_ref()
                .is_some_and(|f| f.milestone.is_some())
        {
            return "Original floorplan retained".into();
        }
        if self.complete && !self.analysis.error.is_empty() {
            return self.analysis.error.clone();
        }
        if self.maps.selected.is_some() {
            return "Spatial heatmap aligned to the completed layout".into();
        }
        if let Some((kind, _)) = self.analysis.selected_description() {
            return match kind {
                "timing" => "Parallel paths along routed wires and vias".into(),
                "power" => "Per-instance power mapped to physical layout positions".into(),
                "ir" => "Static IR map · spatial reveal · brighter = larger drop".into(),
                "rcx" => {
                    "SPEF extraction result replay · native nets · color = net capacitance".into()
                }
                _ => "Recorded analysis results at their physical locations".into(),
            };
        }
        if self.complete && self.clock_overlay.len() > 0 {
            return if super::step_kind(&self.catalog.steps[self.step].name) == "filler" {
                "Clock wavefront follows recorded wires and vias"
            } else {
                "Clock wavefront follows recorded root-to-sink connectivity"
            }
            .into();
        }
        if self.motion.active() {
            return "Recorded cell positions · interpolated movement and trails".into();
        }
        if let Some(frame) = self.routing_frame() {
            let label = self.reveal.label();
            let detail = if self.reveal.active() && !label.is_empty() {
                let label = label.split_once(" · ").map_or_else(
                    || label.to_owned(),
                    |(group, layer)| format!("{} · {layer}", title_case(group)),
                );
                if self.reroute_spotlight() {
                    format!("Rip-up & reroute · {label}")
                } else {
                    format!("Building · {label}")
                }
            } else {
                describe("routing", &frame.phase, false).into()
            };
            if let Some(n) = frame
                .metrics
                .get("routed_nets")
                .and_then(serde_json::Value::as_u64)
            {
                return format!("{detail} · {n} routed nets");
            }
            return detail;
        }
        if self.reveal.active() {
            return format!(
                "{} · staged reveal of captured changes",
                self.reveal.label()
            );
        }
        let frame = self
            .recording
            .as_ref()
            .and_then(|r| r.scene.revision.map(|i| &r.manifest.frames[i]));
        describe(
            &self.catalog.steps[self.step].name,
            frame.map_or("", |f| f.phase.as_str()),
            self.complete,
        )
        .into()
    }
}

fn clock_headline(view: ClockCompareView, step: &str) -> Option<&'static str> {
    Some(match view {
        ClockCompareView::PreCts => "Clock Network · Pre-CTS",
        ClockCompareView::PostCts => "Clock Tree · Post-CTS",
        ClockCompareView::PostRoute => "Clock Tree · Post-Route",
        ClockCompareView::Auto => match step {
            "cts" => "Clock Evolution · Pre-CTS → Post-CTS",
            "filler" => "Clock Wavefront · Post-Route",
            "postfloorplan" => "Clock Network · Pre-CTS",
            _ => return None,
        },
    })
}

fn sizing_badge(frame: &chipgeom_format::replay::Frame) -> Option<(String, bool)> {
    if let Some(count) = frame
        .metrics
        .get("accepted_count")
        .and_then(serde_json::Value::as_u64)
    {
        return Some((format!("Sized {count} cells"), false));
    }
    let label = match frame.phase.as_str() {
        "final_sizing_applied" => "Sizing Applied",
        "design_repair_complete" => "Design Repair",
        "hold_repair_complete" => "Hold Repair",
        "legalization_complete" => "Legalized",
        _ => return None,
    };
    Some((label.into(), true))
}

fn routing_badge(frame: &chipgeom_format::replay::Frame) -> Option<(String, bool)> {
    let stage = match frame.phase.as_str() {
        "detailed_route_iteration" => "Detailed Route",
        "detailed_route_final" => "DR Final",
        "routing_check_complete" => "Routing Check",
        _ => return None,
    };
    let count = frame.metrics.get("violations")?.as_u64()?;
    let stage = frame
        .metrics
        .get("iteration")
        .and_then(serde_json::Value::as_u64)
        .map_or_else(
            || stage.to_owned(),
            |iteration| format!("DR Iter {iteration}"),
        );
    let noun = if count == 1 {
        "violation"
    } else {
        "violations"
    };
    Some((format!("{stage} · {count} {noun}"), count == 0))
}

fn view_progress<'a>(
    labels: impl Iterator<Item = &'a str>,
    selected: &str,
) -> Option<(usize, usize)> {
    let mut position = None;
    let mut total = 0;
    for label in labels {
        total += 1;
        if position.is_none() && label == selected {
            position = Some(total);
        }
    }
    position.map(|position| (position, total))
}

fn describe(step: &str, phase: &str, complete: bool) -> &'static str {
    if complete {
        return match super::step_kind(step).as_str() {
            "macroplacement" => "Recorded macro placement result",
            "lvs" => "Layout compared against the schematic netlist",
            "drc" => "Recorded design-rule review by routing layer",
            "antennacheck" => "Recorded antenna-rule results on the routed layout",
            "rcx" => "Extracted parasitics aligned to the routed layout",
            "sta" => "Recorded setup and hold paths on routed geometry",
            "poweranalysis" => "Recorded power results on placed instances",
            "emir" => "Recorded supply-rail voltage drop and current-density results",
            "harden" => "Final chip layout and recorded deliverables",
            _ => "Completed layout · captured final geometry",
        };
    }
    let phase = phase.to_ascii_lowercase();
    if phase.contains("pdn") || phase.contains("power_grid") {
        return "Power network geometry revealed by metal layer";
    }
    if phase.contains("tap") {
        return "Tap cells revealed in captured spatial batches";
    }
    if phase.contains("io") && phase.contains("place") {
        return "IO pins positioned around the design boundary";
    }
    if phase.contains("core") || phase.contains("die") {
        return "Die and core boundaries establish the physical floorplan";
    }
    match super::step_kind(step).as_str() {
        "synthesis" => "Recorded logical structure and synthesis results",
        "prefloorplan" | "postfloorplan" | "macroplacement" => {
            "Floorplan boundaries, cells and physical infrastructure"
        }
        "preplace" | "placement" | "legalization" => {
            "Captured placement changes and cell positions"
        }
        "diffopt" | "diffsizing" | "timingoptimization" => {
            "Cell sizing and buffering changes committed by the tool"
        }
        "cts" => "Clock cell insertion and placement changes",
        "routing" => "Routing regions, metal wires and vias at captured algorithm nodes",
        "filler" => "Filler insertion revealed in spatial batches",
        "rcx" => "Recorded parasitic extraction observations",
        "sta" => "Timing analysis observations; paths appear with completed results",
        "poweranalysis" => "Power analysis observations; heatmaps appear with completed results",
        "drc" | "lvs" | "antennacheck" | "postroutelec" | "emir" => {
            "Recorded checks and physical analysis results"
        }
        "harden" => "Final design geometry and delivery results",
        _ => "Recorded geometry changes for this workspace step",
    }
}

fn phase_headline(frames: &[chipgeom_format::replay::Frame], index: usize) -> String {
    let frame = &frames[index];
    let iteration = || {
        frame
            .metrics
            .get("iteration")
            .and_then(serde_json::Value::as_u64)
    };
    match frame.phase.as_str() {
        "pre_optimizer_step" => {
            let sample = frames[..=index]
                .iter()
                .filter(|f| f.phase == frame.phase && f.subflow == frame.subflow)
                .count();
            iteration().map_or_else(
                || format!("Global Placement · Sample {sample}"),
                |n| format!("Global Placement · Iteration {n}"),
            )
        }
        "detailed_route_iteration" => iteration().map_or_else(
            || "Detailed Routing · Iteration".into(),
            |n| format!("Detailed Routing · Pass {n}"),
        ),
        "detailed_route_final" => {
            if frame
                .metrics
                .get("violations")
                .and_then(serde_json::Value::as_u64)
                == Some(0)
            {
                "Detailed Routing · Converged".into()
            } else {
                "Detailed Routing · Final Pass".into()
            }
        }
        "pdn_complete" => "Power Grid · Completed Network".into(),
        "stripes" => "Power Grid · Metal Stripes".into(),
        "rails" => "Power Grid · Standard Cell Rails".into(),
        "well_taps" => "Floorplan · Well Tap Array".into(),
        "die_core_rows" => "Floorplan · Die, Core & Rows".into(),
        "filler_row" => "Filler Insertion · Spatial Sweep".into(),
        "sizing_committed" => "Placement · Cell Sizing Committed".into(),
        "topology_refresh_complete" => "Placement · Netlist Topology Sync".into(),
        "patternRoute" => "Global Routing · Pattern Routes".into(),
        phase => title_case(phase),
    }
}

pub(super) fn title_case(text: &str) -> String {
    text.split(['_', '-', ' '])
        .filter(|word| !word.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            let first = chars.next().unwrap();
            format!("{}{}", first.to_uppercase(), chars.as_str())
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn clock_headlines_follow_manual_views_and_auto_stage() {
        for (view, step, expected) in [
            (
                ClockCompareView::Auto,
                "postfloorplan",
                "Clock Network · Pre-CTS",
            ),
            (
                ClockCompareView::Auto,
                "cts",
                "Clock Evolution · Pre-CTS → Post-CTS",
            ),
            (
                ClockCompareView::Auto,
                "filler",
                "Clock Wavefront · Post-Route",
            ),
            (
                ClockCompareView::PreCts,
                "filler",
                "Clock Network · Pre-CTS",
            ),
            (ClockCompareView::PostCts, "filler", "Clock Tree · Post-CTS"),
            (
                ClockCompareView::PostRoute,
                "filler",
                "Clock Tree · Post-Route",
            ),
        ] {
            assert_eq!(clock_headline(view, step), Some(expected));
        }
        assert_eq!(clock_headline(ClockCompareView::Auto, "routing"), None);
    }

    #[test]
    fn directory_captions_follow_the_recorded_step() {
        for (name, directory) in [
            ("macro_placement", "03_macro_placement_placeopt"),
            ("placement", "05_placement_placeopt"),
            ("cts", "06_cts_placeopt"),
            ("routing", "07_routing_placeopt"),
            ("timing_optimization", "11_timing_optimization_sizer"),
        ] {
            assert_eq!(describe(directory, "", false), describe(name, "", false));
        }
    }

    #[test]
    fn sizer_badges_use_recorded_counts_and_milestones() {
        let mut frame: chipgeom_format::replay::Frame = serde_json::from_value(json!({
            "sequence": 0, "elapsed_ns": 0, "checkpoint": false, "path": "frame.json",
            "phase": "sizing_iteration", "subflow": "sizer", "state_domain": "algorithm_state",
            "metrics": {"accepted_count": 14}
        }))
        .unwrap();
        assert_eq!(sizing_badge(&frame), Some(("Sized 14 cells".into(), false)));
        frame.metrics.clear();
        assert_eq!(sizing_badge(&frame), None);
        for (phase, label) in [
            ("final_sizing_applied", "Sizing Applied"),
            ("design_repair_complete", "Design Repair"),
            ("hold_repair_complete", "Hold Repair"),
            ("legalization_complete", "Legalized"),
        ] {
            frame.phase = phase.into();
            assert_eq!(sizing_badge(&frame), Some((label.into(), true)));
        }
    }

    #[test]
    fn routing_badge_uses_only_captured_metrics() {
        let mut frame: chipgeom_format::replay::Frame = serde_json::from_value(json!({
            "sequence": 0, "elapsed_ns": 0, "checkpoint": false, "path": "frame.json",
            "phase": "detailed_route_iteration", "subflow": "run routing", "state_domain": "algorithm_state",
            "metrics": {"iteration": 1, "violations": 192, "routed_nets": 10405}
        })).unwrap();
        assert_eq!(
            routing_badge(&frame),
            Some(("DR Iter 1 · 192 violations".into(), false))
        );
        frame.metrics.insert("iteration".into(), 5.into());
        frame.metrics.insert("violations".into(), 0.into());
        frame.phase = "detailed_route_final".into();
        assert_eq!(
            routing_badge(&frame),
            Some(("DR Iter 5 · 0 violations".into(), true))
        );
        frame.metrics.remove("iteration");
        frame.phase = "routing_check_complete".into();
        assert_eq!(
            routing_badge(&frame),
            Some(("Routing Check · 0 violations".into(), true))
        );
        frame.metrics.remove("violations");
        assert_eq!(routing_badge(&frame), None);
    }
}
