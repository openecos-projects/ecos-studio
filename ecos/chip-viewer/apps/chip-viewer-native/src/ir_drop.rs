//! Solved IR samples -> bounded spatial maxima, shared by Map and Replay.
use crate::map_data::{ColormapMode, HeatmapData};
use anyhow::{ensure, Context, Result};
use chipgeom_format::{replay_analysis::View, Rect32};
use egui::{Align2, Color32, FontId, Pos2, Rect, Stroke};
use serde::Deserialize;
use std::{collections::BTreeMap, path::Path, sync::Arc};

#[derive(Deserialize)]
struct Document {
    schema: String,
    coordinate_unit: String,
    dbu_per_micron: u32,
    #[serde(default)]
    geometry_manifest_sha256: Option<String>,
    views: Vec<View>,
}

#[derive(Clone, Debug)]
pub struct IrDrop {
    pub all: Arc<HeatmapData>,
    pub layers: BTreeMap<String, Arc<HeatmapData>>,
    pub samples: usize,
}

impl IrDrop {
    pub fn from_view(view: &View) -> Result<Self> {
        ensure!(
            view.kind == "ir" && view.unit == "V" && view.basis == "final",
            "Unsupported IR sample units or basis"
        );
        ensure!(!view.items.is_empty(), "No IR samples recorded");
        let mut samples = Vec::with_capacity(view.items.len());
        let mut bounds = [i32::MAX, i32::MAX, i32::MIN, i32::MIN];
        let mut maximum = 0.0_f64;
        for item in &view.items {
            let value = item.value.context("Missing IR drop")? * 1000.0;
            ensure!(value.is_finite() && value >= 0.0, "Invalid IR drop");
            let [b] = item.bboxes.as_slice() else {
                anyhow::bail!("IR sample must have one position")
            };
            ensure!(b[0] == b[2] && b[1] == b[3], "IR sample must be a point");
            let x = i32::try_from(b[0]).context("IR X exceeds DBU range")?;
            let y = i32::try_from(b[1]).context("IR Y exceeds DBU range")?;
            let layer = item.details["layer"]
                .as_str()
                .filter(|s| !s.is_empty())
                .context("Missing IR layer")?;
            bounds = [
                bounds[0].min(x),
                bounds[1].min(y),
                bounds[2].max(x),
                bounds[3].max(y),
            ];
            maximum = maximum.max(value);
            samples.push((x, y, layer, value));
        }
        // Exclusive upper edges include the last node, including single-point nets.
        let [lx, ly, hx, hy] = bounds;
        let hx = hx.checked_add(1).context("IR X bounds overflow")?;
        let hy = hy.checked_add(1).context("IR Y bounds overflow")?;
        let width = i64::from(hx) - i64::from(lx);
        let height = i64::from(hy) - i64::from(ly);
        let pitch = ((width.max(height) + 31) / 32).max(1);
        let cols = ((width + pitch - 1) / pitch) as usize;
        let rows = ((height + pitch - 1) / pitch) as usize;
        let mut layout = BTreeMap::new();
        for row in 0..rows {
            for col in 0..cols {
                layout.insert(
                    (row, col),
                    Rect32 {
                        lx: (i64::from(lx) + width * col as i64 / cols as i64) as i32,
                        hx: (i64::from(lx) + width * (col + 1) as i64 / cols as i64) as i32,
                        ly: (i64::from(ly) + height * (rows - row - 1) as i64 / rows as i64) as i32,
                        hy: (i64::from(ly) + height * (rows - row) as i64 / rows as i64) as i32,
                    },
                );
            }
        }
        let mut grids = BTreeMap::<String, Vec<Vec<Option<f64>>>>::new();
        let mut all = vec![vec![None::<f64>; cols]; rows];
        for (x, y, layer, value) in samples {
            // Invert the integer partition above, including exact cell edges.
            let col = (((i64::from(x) - i64::from(lx) + 1) * cols as i64 - 1) / width) as usize;
            let bottom_row =
                (((i64::from(y) - i64::from(ly) + 1) * rows as i64 - 1) / height) as usize;
            let row = rows - 1 - bottom_row;
            let grid = grids
                .entry(layer.to_owned())
                .or_insert_with(|| vec![vec![None; cols]; rows]);
            grid[row][col] = Some(grid[row][col].map_or(value, |old| old.max(value)));
            all[row][col] = Some(all[row][col].map_or(value, |old| old.max(value)));
        }
        let make = |values| Arc::new(HeatmapData::ir_drop(values, layout.clone(), maximum));
        Ok(Self {
            all: make(all),
            layers: grids
                .into_iter()
                .map(|(name, grid)| (name, make(grid)))
                .collect(),
            samples: view.items.len(),
        })
    }

    pub fn data(&self, layer: Option<&str>) -> &HeatmapData {
        layer
            .and_then(|name| self.layers.get(name))
            .unwrap_or(&self.all)
    }
}

pub fn load(root: &Path, path: &Path) -> Result<Vec<(String, IrDrop)>> {
    let document: Document = serde_json::from_slice(&crate::map_data::read_map_file(root, path)?)?;
    if let Some(sha256) = document.geometry_manifest_sha256 {
        use sha2::{Digest, Sha256};
        let snapshot = root
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let manifest =
            crate::map_data::read_map_file(snapshot, &snapshot.join("geometry.manifest"))?;
        ensure!(
            format!("{:x}", Sha256::digest(&manifest)) == sha256,
            "IR geometry manifest checksum mismatch"
        );
    }
    ensure!(
        document.schema == "ecos.emir.ir.v1"
            && document.coordinate_unit == "dbu"
            && document.dbu_per_micron > 0,
        "Unsupported IR spatial schema or units"
    );
    document
        .views
        .iter()
        .map(|view| Ok((view.label.clone(), IrDrop::from_view(view)?)))
        .collect()
}

/// Spatial reveal of final values. It does not animate voltage magnitudes.
pub fn paint(
    data: &HeatmapData,
    painter: &egui::Painter,
    project: impl Fn(i64, i64) -> Option<Pos2>,
    progress: f32,
) {
    let cells: Vec<_> = data
        .cells()
        .filter_map(|((r, c), b)| Some((b, data.normalized_value(r, c)?, data.value(r, c)?)))
        .collect();
    let count = (cells.len() as f32 * progress.clamp(0.0, 1.0)).ceil() as usize;
    // Compare the solved values before colormap normalization or rounding.
    let peak = cells
        .iter()
        .enumerate()
        .max_by(|(_, a), (_, b)| a.2.total_cmp(&b.2))
        .filter(|(index, _)| *index < count);
    let mut mesh = egui::Mesh::default();
    for &(b, value, _) in cells.iter().take(count) {
        let [r, g, blue, _] = ColormapMode::Inferno.sample(value);
        let color = Color32::from_rgba_unmultiplied(r, g, blue, 228);
        let start = mesh.vertices.len() as u32;
        let [Some(a), Some(b), Some(c), Some(d)] =
            [(b.lx, b.ly), (b.hx, b.ly), (b.hx, b.hy), (b.lx, b.hy)]
                .map(|(x, y)| project(x.into(), y.into()))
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
    if let Some((_, (b, _, millivolts))) = peak {
        let x = (i64::from(b.lx) + i64::from(b.hx)).div_euclid(2);
        let y = (i64::from(b.ly) + i64::from(b.hy)).div_euclid(2);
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
