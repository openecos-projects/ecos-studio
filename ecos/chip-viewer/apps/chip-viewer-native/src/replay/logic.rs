//! Logical synthesis snapshots, grouped by cell type; never presented as placement.
use super::report_stage::{panel, pill};
use crate::replay::console_style as palette;
use crate::replay::data::{read, Recording};
use egui::{Color32, RichText, Vec2};
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Default, Deserialize)]
pub struct Logic {
    cell_count: usize,
    net_count: usize,
    #[serde(default)]
    port_count: Option<usize>,
    #[serde(default)]
    area: Option<f64>,
    cell_types: BTreeMap<String, usize>,
    connections: Vec<Connection>,
}
#[derive(Deserialize)]
struct Connection {
    source: String,
    target: String,
    count: usize,
}

pub fn load(recording: &Recording) -> anyhow::Result<Option<Logic>> {
    let Some(index) = recording.scene.revision else {
        return Ok(None);
    };
    recording.manifest.frames[..=index]
        .iter()
        .rev()
        .find_map(|f| f.logical.as_ref())
        .map(|path| read(&recording.asset(path)?))
        .transpose()
}

impl Logic {
    pub fn show(
        &self,
        ui: &mut egui::Ui,
        frame: Option<&chipgeom_format::replay::Frame>,
        results: &[serde_json::Value],
        progress: f32,
    ) {
        let phase = frame.map_or("", |f| f.phase.as_str());
        let metric = |name: &str| frame.and_then(|f| f.metrics.get(name));
        let final_metric = |id: &str| {
            if phase != "final_netlist" {
                return None;
            }
            let metric = results.iter().find(|metric| metric["id"] == id)?;
            let value = metric["value"].as_number()?;
            let unit = if metric["unit"] == "um^2" {
                " µm²"
            } else {
                ""
            };
            Some(format!("{value}{unit}"))
        };
        let ports = self
            .port_count
            .or_else(|| {
                metric("ports")
                    .and_then(serde_json::Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok())
            })
            .map(|value| value.to_string())
            .or_else(|| final_metric("synthesis_port_count"));
        let area = self
            .area
            .or_else(|| metric("area").and_then(serde_json::Value::as_f64))
            .map(|value| value.to_string())
            .or_else(|| final_metric("synthesis_cell_area"));
        panel(ui, |ui| {
            ui.label(RichText::new("RTL-to-Gate Synthesis").size(28.0).strong());
            ui.add_space(8.0);
            ui.horizontal_wrapped(|ui| {
                ui.spacing_mut().item_spacing.x = 0.0;
                let stages = [
                    ("generic_synthesis", "Generic Synthesis"),
                    ("technology_mapping", "Technology Mapping"),
                    ("final_netlist", "Final Netlist"),
                ];
                let active = stages.iter().position(|(id, _)| *id == phase);
                for (index, (_, label)) in stages.into_iter().enumerate() {
                    let reached = active.is_some_and(|active| index <= active);
                    if index > 0 {
                        let (track, _) =
                            ui.allocate_exact_size(Vec2::new(26.0, 2.0), egui::Sense::hover());
                        ui.painter().rect_filled(
                            track,
                            1.0,
                            if reached {
                                palette::cyan()
                            } else {
                                palette::themed(Color32::from_rgb(44, 67, 82), palette::border())
                            },
                        );
                    }
                    pill(
                        ui,
                        label,
                        if reached {
                            palette::cyan()
                        } else {
                            palette::themed(Color32::GRAY, palette::muted())
                        },
                    );
                }
            });
        });
        ui.add_space(10.0);
        let count = |value: usize| {
            if progress >= 0.70 {
                value
            } else {
                (value as f64 * f64::from(ease_out(progress / 0.70))).round() as usize
            }
            .to_string()
        };
        let cells_count = count(self.cell_count);
        let nets_count = count(self.net_count);
        ui.columns(4, |columns| {
            for (column, (key, value)) in columns.iter_mut().zip([
                ("Cells", cells_count),
                ("Nets", nets_count),
                ("Ports", ports.unwrap_or_else(|| "Unavailable".into())),
                ("Area", area.unwrap_or_else(|| "Unavailable".into())),
            ]) {
                panel(column, |ui| {
                    palette::muted_label(ui, key);
                    ui.label(
                        RichText::new(value)
                            .size(22.0)
                            .strong()
                            .color(palette::cyan()),
                    );
                });
            }
        });
        ui.add_space(10.0);
        let mut cells: Vec<_> = self.cell_types.iter().collect();
        cells.sort_by_key(|(_, count)| std::cmp::Reverse(**count));
        let mut connections: Vec<_> = self.connections.iter().collect();
        connections.sort_by_key(|edge| std::cmp::Reverse(edge.count));
        ui.columns(2, |columns| {
            panel(&mut columns[0], |ui| {
                ui.heading("Top Cell Types");
                ui.add_space(6.0);
                let max = cells.first().map_or(1, |(_, count)| **count).max(1);
                for (i, (name, count)) in cells.iter().take(14).enumerate() {
                    let share = 100.0 * **count as f64 / self.cell_count.max(1) as f64;
                    row(
                        ui,
                        name,
                        &format!("{count} · {share:.1}%"),
                        **count as f32 / max as f32 * bar_growth(progress, i),
                        palette::cyan(),
                    );
                }
            });
            panel(&mut columns[1], |ui| {
                ui.heading("Top Interconnect Families");
                ui.add_space(6.0);
                let max = connections.first().map_or(1, |edge| edge.count).max(1);
                for (i, edge) in connections.iter().take(14).enumerate() {
                    row(
                        ui,
                        &format!("{} -> {}", edge.source, edge.target),
                        &edge.count.to_string(),
                        edge.count as f32 / max as f32 * bar_growth(progress, i),
                        palette::amber(),
                    );
                }
            });
        });
    }
}

fn ease_out(t: f32) -> f32 {
    1.0 - (1.0 - t).powi(3)
}

fn bar_growth(progress: f32, row: usize) -> f32 {
    ease_out(((progress * 1.35 - row as f32 * 0.025) / 0.65).clamp(0.0, 1.0))
}

fn row(ui: &mut egui::Ui, name: &str, value: &str, fraction: f32, color: Color32) {
    ui.horizontal(|ui| {
        let width = ui.available_width();
        ui.add_sized(
            [(width - 92.0).max(1.0), 18.0],
            egui::Label::new(RichText::new(name).monospace().size(12.0)).truncate(),
        )
        .on_hover_text(name);
        ui.label(RichText::new(value).monospace().size(12.0).color(color));
    });
    let (track, _) =
        ui.allocate_exact_size(Vec2::new(ui.available_width(), 4.0), egui::Sense::hover());
    let fill = egui::Rect::from_min_size(
        track.min,
        Vec2::new(track.width() * fraction, track.height()),
    );
    ui.painter().rect_filled(
        track,
        2,
        palette::themed(Color32::from_rgb(28, 51, 67), palette::obsidian()),
    );
    if fraction > 0.0 {
        ui.painter()
            .rect_filled(fill.expand(1.0), 2, color.gamma_multiply(0.22));
        ui.painter()
            .rect_filled(fill, 2, color.gamma_multiply(0.75));
    }
    ui.add_space(3.0);
}

#[test]
fn synthesis_cards_paint_the_report_surface_in_both_themes() {
    use crate::app::UiTheme;
    for (theme, visuals, surface) in [
        (UiTheme::Light, egui::Visuals::light(), Color32::WHITE),
        (
            UiTheme::Dark,
            egui::Visuals::dark(),
            Color32::from_rgb(12, 29, 45),
        ),
    ] {
        let ctx = egui::Context::default();
        ctx.set_visuals(visuals);
        palette::set_theme(theme);
        let output = ctx.run(Default::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                palette::style(ui);
                Logic::default().show(ui, None, &[], 1.0);
            });
        });
        // The stage header, four KPIs and both ranked lists share this surface.
        let cards = output.shapes.iter().filter(|shape| {
            matches!(&shape.shape, egui::Shape::Rect(rect)
                if rect.fill == surface && rect.stroke.color == palette::report_border())
        });
        assert_eq!(cards.count(), 7);
    }
}
