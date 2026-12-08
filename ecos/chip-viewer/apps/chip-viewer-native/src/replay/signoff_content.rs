//! Sectioned design, quality and checklist bodies.
use super::{widgets::*, SignoffSummary};
use crate::replay::console_style as palette;
use crate::replay::dashboard::signoff_report::{Check, Field, Section};
use std::collections::BTreeMap;

pub fn design(ui: &mut egui::Ui, s: &SignoffSummary) {
    if !s.details.design_error.is_empty() {
        notice(
            ui,
            "Design details unavailable",
            &s.details.design_error,
            "unavailable",
        );
    }
    if s.details.design.is_empty() {
        return;
    }
    let fields: Vec<_> = s.details.design.iter().flat_map(|s| &s.fields).collect();
    let find = |name: &str| fields.iter().find(|f| f.label == name).copied();
    let get = |name: &str| find(name).map_or("N/A", |f| f.value.as_str());
    heading(ui, "01  PHYSICAL & AREA");
    for name in [
        "Die Area",
        "Core Area",
        "Standard Cell Area",
        "Core Utilization",
        "Total Instances",
        "Sequential / Comb. Cells",
    ] {
        if let Some(f) = find(name) {
            report_field(ui, f);
        }
    }
    row(
        ui,
        "IO pins / nets",
        &format!("{} / {}", get("IO Pins"), get("Total Nets")),
        primary(),
    );
    heading(ui, "02  TIMING & CLOCK");
    for name in [
        "Target Clock Period",
        "Achieved Fmax",
        "Setup Slack (WNS / TNS)",
        "Hold Slack (WNS / TNS)",
        "Critical Path Delay",
        "Violating Endpoints (Setup/Hold)",
    ] {
        if let Some(f) = find(name) {
            report_field(ui, f);
        }
    }
    row(
        ui,
        "Clock depth / buffers",
        &format!("{} / {}", get("Clock Tree Depth"), get("Clock Buffers")),
        primary(),
    );
    if let Some(corners) = s
        .details
        .design
        .iter()
        .find(|s| !s.rows.is_empty() && s.columns.first().is_some_and(|c| c == "Corner"))
    {
        let passed = corners
            .rows
            .iter()
            .filter(|r| r.last().is_some_and(|v| v == "PASS"))
            .count();
        row(
            ui,
            "Multi-corner timing",
            &format!("{passed} / {} PASS", corners.rows.len()),
            if passed == corners.rows.len() {
                teal()
            } else {
                amber()
            },
        );
    }
    heading(ui, "03  ROUTING & POWER");
    for name in ["Routed Wirelength", "HPWL"] {
        if let Some(f) = find(name) {
            report_field(ui, f);
        }
    }
    row(
        ui,
        "Vias / route overflow",
        &format!("{} / {}", get("Via Count"), get("Global Route Overflow")),
        primary(),
    );
    row(ui, "Total power", get("Total Power"), teal());
    row(
        ui,
        "Dynamic / leakage",
        &format!("{} / {}", get("Dynamic Power"), get("Leakage Power")),
        primary(),
    );
    heading(ui, "04  VERIFICATION & EXECUTION");
    for name in [
        "DRC Status",
        "LVS Status",
        "Total Runtime",
        "Peak Memory Usage",
    ] {
        if let Some(f) = find(name) {
            report_field(ui, f);
        }
    }
    heading(ui, "05  FULL DESIGN REPORT");
    for section in &s.details.design {
        if section.fields.is_empty() {
            continue;
        }
        heading(ui, &section.title);
        for f in &section.fields {
            report_field(ui, f);
        }
    }
    for section in &s.details.design {
        if section.rows.is_empty() {
            continue;
        }
        heading(ui, &section.title);
        report_table(ui, section);
    }
}
fn report_field(ui: &mut egui::Ui, f: &Field) {
    let tone = if f.note == "PASS" || f.note == "TIMING MET" {
        teal()
    } else if matches!(f.note.as_str(), "FAIL" | "VIOLATION") {
        red()
    } else {
        primary()
    };
    row(ui, &f.label, &f.value, tone);
    if let Some(frequency) = f.note.strip_prefix("Target freq:") {
        row(ui, "Target freq", frequency.trim(), primary());
    }
}
fn report_table(ui: &mut egui::Ui, table: &Section) {
    // A record layout keeps all columns readable even in narrow cards. The
    // first column identifies the record; remaining columns keep their labels.
    for (index, values) in table.rows.iter().enumerate() {
        ui.push_id(index, |ui| {
            egui::Frame::NONE
                .fill(palette::themed(
                    egui::Color32::from_rgb(17, 41, 58),
                    palette::obsidian(),
                ))
                .corner_radius(5)
                .inner_margin(9)
                .show(ui, |ui| {
                    text(ui, &values[0], 17.0, cyan());
                    for (label, value) in table.columns.iter().zip(values).skip(1) {
                        row(
                            ui,
                            label,
                            value,
                            if matches!(label.as_str(), "State" | "Status") {
                                color(value)
                            } else {
                                primary()
                            },
                        );
                    }
                });
            ui.add_space(7.0);
        });
    }
}

pub fn qor(ui: &mut egui::Ui, s: &SignoffSummary) {
    row(ui, "Profile", &s.details.profile, primary());
    notice(
        ui,
        "Physical feasibility",
        &s.qor.gate_summary,
        &s.qor.feasibility_status,
    );
    heading(ui, "01  QUALITY BREAKDOWN");
    if s.details.quality.is_empty() {
        text(ui, "Quality breakdown unavailable", 16.0, secondary());
    }
    for q in &s.details.quality {
        row(
            ui,
            &q.label,
            &q.score
                .map_or_else(|| "N/A".into(), |v| format!("{v:.1} / 100")),
            color(&q.state),
        );
        if let Some(score) = q.score {
            ui.add(
                egui::ProgressBar::new(score as f32 / 100.0)
                    .fill(color(&q.state))
                    .desired_height(5.0),
            );
        } else {
            ui.add(
                egui::ProgressBar::new(0.0)
                    .fill(secondary())
                    .desired_height(5.0),
            );
        }
        text(ui, value(&q.state), 14.0, color(&q.state));
        if q.label == "Power" && q.score.is_none() {
            text(
                ui,
                "Power score unavailable; check the report's power budget and evidence.",
                15.0,
                secondary(),
            );
        }
        ui.add_space(8.0);
    }
    heading(ui, "02  EVIDENCE QUALITY");
    for e in &s.details.evidence {
        row(
            ui,
            &e.label,
            &e.value,
            if e.label == "Evidence state" {
                color(&e.value)
            } else {
                primary()
            },
        );
    }
    heading(ui, "03  DIAGNOSES");
    if s.details.diagnoses.is_empty() {
        text(ui, "No diagnoses recorded", 16.0, secondary());
    }
    for d in &s.details.diagnoses {
        notice(ui, &d.title, &d.explanation, &d.state);
        text(
            ui,
            &format!("Diagnosis confidence: {}", value(&d.confidence)),
            14.0,
            secondary(),
        );
    }
    heading(ui, "04  PRIORITIZED ACTIONS");
    let mut actions: Vec<_> = s
        .details
        .diagnoses
        .iter()
        .flat_map(|d| &d.actions)
        .collect();
    actions.sort_by(|a, b| a.label.cmp(&b.label));
    if actions.is_empty() {
        text(ui, "No intervention hypotheses recorded", 16.0, secondary());
    }
    for (index, a) in actions.iter().enumerate() {
        text(ui, &format!("{}. {}", index + 1, a.label), 15.0, cyan());
        text(ui, &a.value, 16.0, primary());
        text(ui, &a.note, 14.0, secondary());
        ui.add_space(9.0);
    }
    heading(ui, "05  PHYSICAL SIGNOFF GATES");
    for g in &s.details.gates {
        row(
            ui,
            &g.label.replace("GATE_", "").replace('_', " "),
            &g.value,
            color(&g.value),
        );
        text(ui, &g.note, 14.0, secondary());
    }
    let notes: Vec<_> = s.details.quality.iter().flat_map(|q| &q.notes).collect();
    if !notes.is_empty() {
        heading(ui, "06  REPORT COMPATIBILITY");
        for note in notes {
            text(ui, note, 16.0, secondary());
        }
    }
}

fn check_color(c: &Check) -> egui::Color32 {
    color(c.display_state())
}
fn group_counts(checks: &[&Check]) -> [usize; 4] {
    let mut counts = [0; 4];
    for c in checks {
        let index = if c.is_blocked() {
            2
        } else if c.display_state() == "pass" {
            0
        } else if c.display_state() == "unavailable" {
            3
        } else {
            1
        };
        counts[index] += 1;
    }
    counts
}
pub fn checklist(ui: &mut egui::Ui, s: &SignoffSummary) {
    let c = &s.checklist;
    let columns = if ui.available_width() >= 440.0 { 4 } else { 2 };
    ui.columns(columns, |cols| {
        for (i, (label, number, tone)) in [
            ("PASSED", c.passed, teal()),
            ("ATTENTION", c.attention, amber()),
            ("BLOCKED", c.blocked, red()),
            ("UNAVAILABLE", c.unavailable, secondary()),
        ]
        .into_iter()
        .enumerate()
        {
            let ui = &mut cols[i % columns];
            let frame = egui::Frame::NONE
                .fill(palette::themed(
                    egui::Color32::from_rgb(20, 43, 61),
                    palette::obsidian(),
                ))
                .corner_radius(6)
                .inner_margin(8);
            let width = ui.available_width() - frame.total_margin().sum().x;
            frame.show(ui, |ui| {
                ui.set_width(width);
                text(ui, &count(number), 26.0, tone);
                text(ui, &label.to_ascii_lowercase(), 12.0, primary());
            });
            ui.add_space(5.0);
        }
    });
    heading(ui, "01  REQUIRES REVIEW");
    let attention: Vec<_> = s
        .details
        .checks
        .iter()
        .filter(|c| c.needs_review())
        .collect();
    if attention.is_empty() {
        text(
            ui,
            if s.details.checks.is_empty() {
                "Checklist details unavailable"
            } else {
                "No recorded checks require review"
            },
            16.0,
            secondary(),
        );
    }
    for c in attention {
        notice(
            ui,
            &format!("{} / {}", c.step, c.title),
            &c.summary,
            c.display_state(),
        );
    }
    heading(ui, "02  CHECKS BY STEP");
    text(
        ui,
        "Passed / Attention / Blocked / Unavailable",
        14.0,
        secondary(),
    );
    let mut groups: BTreeMap<&str, Vec<&Check>> = BTreeMap::new();
    for c in &s.details.checks {
        groups.entry(&c.step).or_default().push(c);
    }
    for (name, checks) in &groups {
        let [pass, attention, blocked, unavailable] = group_counts(checks);
        row(
            ui,
            name,
            &format!("{pass} / {attention} / {blocked} / {unavailable}"),
            if blocked > 0 {
                red()
            } else if attention + unavailable > 0 {
                amber()
            } else {
                teal()
            },
        );
    }
    heading(ui, "03  HARDEN DELIVERABLES");
    let deliveries: Vec<_> = s
        .details
        .checks
        .iter()
        .filter(|c| c.step.eq_ignore_ascii_case("harden") && c.category == "artifact")
        .collect();
    if deliveries.is_empty() {
        text(ui, "No Harden artifacts recorded", 16.0, secondary());
    }
    for c in deliveries {
        row(ui, &c.title, c.display_state(), check_color(c));
    }
    heading(
        ui,
        &format!("04  FULL CHECKLIST · {} ITEMS", s.details.checks.len()),
    );
    text(
        ui,
        &format!("Revision: {}", value(&s.details.revision)),
        14.0,
        secondary(),
    );
    for (i, c) in s.details.checks.iter().enumerate() {
        ui.push_id(i, |ui| {
            ui.add_space(10.0);
            text(ui, &format!("{} / {}", c.step, c.category), 14.0, cyan());
            row(ui, &c.title, c.display_state(), check_color(c));
            text(ui, &c.summary, 15.0, secondary());
            for e in &c.evidence {
                text(ui, &format!("Evidence: {e}"), 14.0, secondary());
            }
            ui.separator();
        });
    }
}
