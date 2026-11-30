//! Concise descriptions of what is actually visible at the current sample.
use super::ReplayApp;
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

    pub(super) fn paint_caption(&self, ui: &egui::Ui, rect: Rect) -> Rect {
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
                    self.catalog.steps[self.displayed_step()].name,
                    if self.displayed_complete() {
                        "RESULT"
                    } else {
                        "REPLAY"
                    }
                ),
                FontId::proportional(13.0),
                Color32::from_rgb(180, 198, 215),
                max_width - 20.0,
            )
        });
        let phase = painter.layout(
            self.current_phase(),
            FontId::proportional(if compact_hud { 15.5 } else { 17.0 }),
            Color32::from_rgb(229, 236, 244),
            max_width - 20.0,
        );
        let detail = painter.layout(
            text,
            FontId::proportional(if compact_hud { 11.5 } else { 12.0 }),
            Color32::from_rgb(111, 223, 209),
            max_width - 20.0,
        );
        let badge = self
            .routing_frame()
            .and_then(routing_badge)
            .map(|(text, clean)| {
                let (ink, fill) = if clean {
                    (super::report_stage::EMERALD, Color32::from_rgb(12, 48, 43))
                } else {
                    (super::report_stage::AMBER, Color32::from_rgb(75, 32, 30))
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
        let badge_height = badge
            .as_ref()
            .map_or(0.0, |(text, ..)| text.size().y + 12.0);
        let header_height = title.as_ref().map_or(16.0, |text| text.size().y + 24.0);
        let range = self
            .retained_display()
            .is_none()
            .then(|| self.maps.active_range())
            .flatten();
        let height = header_height
            + phase.size().y
            + detail.size().y
            + badge_height
            + range.map_or(0.0, |_| 26.0);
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
                Color32::from_rgba_unmultiplied(11, 17, 24, 175),
                egui::Stroke::new(1.0, super::console_style::BORDER),
                egui::StrokeKind::Inside,
            );
        } else {
            painter.rect_filled(card, 6.0, Color32::from_black_alpha(155));
        }
        let mut at = origin + egui::vec2(10.0, 6.0);
        for galley in title.into_iter().chain([phase, detail]) {
            let h = galley.size().y;
            painter.galley(at, galley, Color32::WHITE);
            at.y += h + 4.0;
        }
        if let Some((text, ink, fill, clean, padding)) = badge {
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
        if let Some((min, max)) = range {
            let strip = Rect::from_min_size(
                egui::pos2(card.left() + 10.0, origin.y + height - 25.0),
                egui::vec2(width - 20.0, 6.0),
            );
            for step in 0..32 {
                let left = step as f32 / 32.0;
                let right = (step + 1) as f32 / 32.0;
                let [r, g, b, _] =
                    crate::map_data::ColormapMode::Turbo.sample((left + right) * 0.5);
                painter.rect_filled(
                    Rect::from_min_max(
                        egui::pos2(strip.left() + strip.width() * left, strip.top()),
                        egui::pos2(strip.left() + strip.width() * right, strip.bottom()),
                    ),
                    0.0,
                    Color32::from_rgb(r, g, b),
                );
            }
            let mut endpoints = format!("{min:.2} — {max:.2}");
            if min != max && format!("{min:.2}") == format!("{max:.2}") {
                endpoints = format!("{min:.2e} — {max:.2e}");
            }
            painter.text(
                strip.center_bottom() + egui::vec2(0.0, 3.0),
                egui::Align2::CENTER_TOP,
                endpoints,
                FontId::monospace(11.0),
                super::console_style::TEXT,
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
            let text = painter.layout_no_wrap(
                badge.into(),
                FontId::proportional(16.0),
                super::report_stage::EMERALD,
            );
            let size = text.size() + egui::vec2(44.0, 12.0);
            let gate = Rect::from_min_size(egui::pos2(card.left(), card.bottom() + 10.0), size);
            painter.rect_filled(
                gate.expand(3.0),
                14,
                super::report_stage::EMERALD.gamma_multiply(0.19),
            );
            painter.rect_filled(gate, 12, Color32::from_rgb(12, 48, 43));
            painter.rect_stroke(
                gate,
                12,
                egui::Stroke::new(1.0, super::report_stage::EMERALD),
                egui::StrokeKind::Inside,
            );
            let icon = Rect::from_center_size(
                egui::pos2(gate.left() + 16.0, gate.center().y),
                egui::Vec2::splat(15.0),
            );
            super::report_stage::paint_check(&painter, icon, super::report_stage::EMERALD);
            painter.galley(
                gate.min + egui::vec2(29.0, 6.0),
                text,
                super::report_stage::EMERALD,
            );
        }
        card
    }

    fn signoff_gate(&self) -> Option<&'static str> {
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
            return if self.catalog.steps[self.step]
                .name
                .eq_ignore_ascii_case("filler")
            {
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
        "diffsizing" | "timingoptimization" => {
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
