//! Solved IR samples -> bounded spatial maxima, shared by Map and Replay.
use crate::map_data::{ColormapMode, HeatmapData};
use anyhow::Result;
use chip_view_backend::ir_drop::{
    aggregate_ir_view, build_ir_reveal, load_ir, IrNetwork, IrReveal, IrRevealCell,
};
use chipgeom_format::{replay_analysis::View, Rect32};
use egui::{Align2, Color32, FontId, Pos2, Rect, Stroke};
use std::{collections::BTreeMap, path::Path, sync::Arc};

#[derive(Clone, Debug)]
pub struct IrDrop {
    pub all: Arc<HeatmapData>,
    pub layers: BTreeMap<String, Arc<HeatmapData>>,
    pub samples: usize,
}

impl IrDrop {
    pub fn from_view(view: &View) -> Result<Self> {
        Ok(Self::from_network(aggregate_ir_view(view)?))
    }

    fn from_network(network: IrNetwork) -> Self {
        let IrNetwork {
            grids,
            layer_names,
            samples,
            ..
        } = network;
        let layout = grids
            .cells
            .into_iter()
            .enumerate()
            .map(|(i, cell)| {
                let [lx, ly, hx, hy] = cell.bounds;
                (
                    (i / grids.columns, i % grids.columns),
                    Rect32 { lx, ly, hx, hy },
                )
            })
            .collect::<BTreeMap<_, _>>();
        let make = |values: Vec<f64>| {
            let matrix = values
                .chunks_exact(grids.columns)
                .map(|row| {
                    row.iter()
                        .map(|&value| value.is_finite().then_some(value))
                        .collect()
                })
                .collect();
            Arc::new(HeatmapData::ir_drop(
                matrix,
                layout.clone(),
                grids.maximum_mv,
            ))
        };
        Self {
            all: make(grids.all),
            layers: grids
                .layers
                .into_iter()
                .map(|grid| (layer_names[grid.layer].clone(), make(grid.values)))
                .collect(),
            samples,
        }
    }

    pub fn data(&self, layer: Option<&str>) -> &HeatmapData {
        layer
            .and_then(|name| self.layers.get(name))
            .unwrap_or(&self.all)
    }
}

pub fn load(root: &Path, path: &Path) -> Result<Vec<(String, IrDrop)>> {
    Ok(load_ir(root, path)?
        .into_iter()
        .map(|network| (network.label.clone(), IrDrop::from_network(network)))
        .collect())
}

pub(crate) fn prepare_reveal(data: &HeatmapData) -> IrReveal {
    let cells: Vec<_> = data
        .cells()
        .filter_map(|((row, column), b)| {
            Some(IrRevealCell {
                bounds: [b.lx, b.ly, b.hx, b.hy],
                millivolts: data.value(row, column)?,
            })
        })
        .collect();
    build_ir_reveal(&cells)
}

/// Spatial reveal of final values on the current visible plane.
pub(crate) fn paint(
    data: &HeatmapData,
    reveal: &IrReveal,
    viewport: Option<[i64; 4]>,
    painter: &egui::Painter,
    project: impl Fn(i64, i64) -> Option<Pos2>,
    progress: f32,
) {
    let Some(reveal) = reveal.as_ref() else {
        return;
    };
    let batch = reveal.query(
        &viewport.unwrap_or([
            i64::from(i32::MIN),
            i64::from(i32::MIN),
            i64::from(i32::MAX),
            i64::from(i32::MAX),
        ]),
        progress,
    );
    let span = data.max() - data.min();
    let mut mesh = egui::Mesh::default();
    for cell in batch.cells {
        let [lx, ly, hx, hy] = cell.bounds.map(i64::from);
        let value = if span.abs() <= f64::EPSILON {
            0.0
        } else {
            ((cell.millivolts - data.min()) / span).clamp(0.0, 1.0) as f32
        };
        let [r, g, blue, _] = ColormapMode::Inferno.sample(value);
        let color = Color32::from_rgba_unmultiplied(r, g, blue, 228);
        let start = mesh.vertices.len() as u32;
        let [Some(a), Some(b), Some(c), Some(d)] =
            [(lx, ly), (hx, ly), (hx, hy), (lx, hy)].map(|(x, y)| project(x, y))
        else {
            continue;
        };
        for point in [a, b, c, d] {
            mesh.colored_vertex(point, color);
        }
        mesh.add_triangle(start, start + 1, start + 2);
        mesh.add_triangle(start, start + 2, start + 3);
    }
    if !mesh.is_empty() {
        painter.add(egui::Shape::mesh(mesh));
    }
    if batch.has_peak {
        let [lx, ly, hx, hy] = batch.peak.bounds.map(i64::from);
        let x = (lx + hx).div_euclid(2);
        let y = (ly + hy).div_euclid(2);
        let millivolts = batch.peak.millivolts;
        if let Some(center) = project(x, y).filter(|p| painter.clip_rect().contains(*p)) {
            paint_peak(painter, center, format!("Peak {millivolts:.3} mV"), None);
        }
    }
}

pub(crate) fn paint_peak(painter: &egui::Painter, center: Pos2, text: String, avoid: Option<Rect>) {
    let phase = (painter.ctx().input(|input| input.time) / 1.45).fract() as f32;
    let amber = Color32::from_rgb(255, 209, 132);
    let white = Color32::from_rgb(255, 247, 227);
    let ink = Color32::from_rgb(29, 20, 23);
    painter.circle_stroke(
        center,
        6.0 + 8.0 * phase,
        Stroke::new(1.3, amber.gamma_multiply(0.76 * (1.0 - phase))),
    );
    painter.circle(center, 3.8, white, Stroke::new(1.2, ink));
    painter
        .ctx()
        .request_repaint_after(std::time::Duration::from_millis(33));

    let label = painter.layout_no_wrap(text, FontId::proportional(12.0), white);
    let size = label.size() + egui::vec2(14.0, 8.0);
    for (anchor, offset) in [
        (Align2::LEFT_CENTER, egui::vec2(17.0, 0.0)),
        (Align2::RIGHT_CENTER, egui::vec2(-17.0, 0.0)),
        (Align2::CENTER_BOTTOM, egui::vec2(0.0, -17.0)),
        (Align2::CENTER_TOP, egui::vec2(0.0, 17.0)),
    ] {
        let pill = anchor.anchor_size(center + offset, size);
        if painter.clip_rect().contains_rect(pill)
            && avoid.is_none_or(|area| !area.intersects(pill))
        {
            painter.rect(
                pill,
                8.0,
                ink,
                Stroke::new(1.0, amber.gamma_multiply(0.75)),
                egui::StrokeKind::Inside,
            );
            painter.galley(pill.center() - label.size() / 2.0, label, white);
            break;
        }
    }
}

pub fn legend(ui: &mut egui::Ui, data: &HeatmapData) {
    ui.small("Static IR result · maximum sample per cell");
    let (bar, _) =
        ui.allocate_exact_size(egui::vec2(ui.available_width(), 10.0), egui::Sense::hover());
    for i in 0..64 {
        let [r, g, b, _] = ColormapMode::Inferno.sample(i as f32 / 63.0);
        ui.painter().rect_filled(
            egui::Rect::from_min_max(
                egui::pos2(bar.left() + bar.width() * i as f32 / 64.0, bar.top()),
                egui::pos2(
                    bar.left() + bar.width() * (i + 1) as f32 / 64.0,
                    bar.bottom(),
                ),
            ),
            0.0,
            Color32::from_rgb(r, g, b),
        );
    }
    ui.small(format!("0 — {:.6} mV · brighter = larger drop", data.max()));
}

#[cfg(test)]
#[path = "ir_drop_tests.rs"]
mod tests;
