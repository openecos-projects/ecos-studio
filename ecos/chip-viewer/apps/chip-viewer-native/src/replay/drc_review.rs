//! A layer-ordered review of frozen DRC results, not simulated tool timestamps.
use super::{
    data::Recording,
    index::SceneIndex,
    layer_focus::{self, RoutingLayer, Style, Transition},
    viewport2d::Viewport2d,
};
use chip_view_backend::replay_spatial::{
    build_replay_drc_index, ReplayDrcBounds, ReplayDrcIndex, ReplayDrcItem, ReplayDrcQuery,
    ReplayLayerCatalog,
};
use chipgeom_format::replay_analysis::Item;
use egui::{Color32, Pos2, Rect, Stroke};
use std::{cell::RefCell, collections::BTreeMap, sync::Arc};

#[derive(Clone, Copy, Debug)]
pub struct Scan {
    pub layer: usize,
    pub height: f32,
    pub transition: Transition,
    pub restoring: bool,
}

impl Scan {
    pub(super) fn glare_reduction(self) -> f32 {
        let fraction = if self.restoring {
            1.0 - self.transition.fraction
        } else if self.layer == 0 {
            self.transition.fraction
        } else {
            1.0
        };
        0.30 * fraction
    }
}

impl super::ReplayApp {
    pub(super) fn drc_scan_3d(&self) -> Option<Scan> {
        if self.view3d.auto_layers
            && self.complete
            && self.pending.is_none()
            && !self.completion_node_selected
        {
            self.analysis.drc_scan()
        } else {
            None
        }
    }
}

pub(super) enum MarkerViewport<'a> {
    Layout([i64; 4]),
    Planes(&'a mut dyn FnMut(Option<u16>) -> Option<[i64; 4]>),
}

pub struct DrcReview {
    pub layers: Vec<RoutingLayer>,
    catalog: ReplayLayerCatalog,
    items: BTreeMap<usize, ReplayDrcIndex>,
    mesh: RefCell<Option<LayerMesh>>,
}

impl Default for DrcReview {
    fn default() -> Self {
        Self {
            layers: Vec::new(),
            catalog: ReplayLayerCatalog::null(),
            items: BTreeMap::new(),
            mesh: RefCell::new(None),
        }
    }
}

struct LayerMesh {
    key: (usize, Viewport2d),
    mesh: Arc<egui::Mesh>,
    limited: bool,
}

pub fn duration(layer_count: usize) -> f64 {
    if layer_count == 0 {
        return super::plan::MAP_SECONDS;
    }
    (layer_count as f64 * 0.9).clamp(2.0, 10.0) + 1.0
}

impl DrcReview {
    pub fn open(record: &Recording) -> anyhow::Result<Self> {
        let (layers, catalog) = layer_focus::routing_catalog(record)?;
        Ok(Self {
            layers,
            catalog,
            ..Self::default()
        })
    }
    pub fn scan(&self, progress: f32) -> Option<Scan> {
        if self.layers.is_empty() || progress >= 1.0 {
            return None;
        }
        let seconds = f64::from(progress.max(0.0)) * duration(self.layers.len());
        let sweep = duration(self.layers.len()) - 1.0;
        let slot = sweep / self.layers.len() as f64;
        let index = ((seconds / slot) as usize).min(self.layers.len() - 1);
        let layer = &self.layers[index];
        // Include the connecting cut interval, without exposing the next metal.
        let lower = if index == 0 {
            layer.z0
        } else {
            self.layers[index - 1].z1 + 0.01
        };
        const BELOW_SCAN: f32 = 0.12;
        let focused = Style {
            full_layers: 0.70,
            classes: [0.25, 0.12, 1.0, 1.0],
            band: [lower, layer.z1, BELOW_SCAN, 0.0],
        };
        if seconds >= sweep {
            return Some(Scan {
                layer: index,
                height: layer.z1,
                transition: Transition::between(
                    focused,
                    Style::default(),
                    ((seconds - sweep) / 0.5) as f32,
                ),
                restoring: true,
            });
        }
        let previous = if index == 0 {
            Style::default()
        } else {
            let prior = &self.layers[index - 1];
            Style {
                full_layers: 0.70,
                classes: focused.classes,
                band: [
                    if index < 2 {
                        prior.z0
                    } else {
                        self.layers[index - 2].z1 + 0.01
                    },
                    prior.z1,
                    BELOW_SCAN,
                    0.0,
                ],
            }
        };
        let fraction = ((seconds - index as f64 * slot) / (slot * 0.4).min(0.3)) as f32;
        let start_z = if index == 0 {
            layer.z0
        } else {
            self.layers[index - 1].z1
        };
        Some(Scan {
            layer: index,
            height: start_z + (layer.z1 - start_z) * layer_focus::smooth(fraction),
            transition: Transition::between(previous, focused, fraction),
            restoring: false,
        })
    }

    pub(super) fn set_items<'a>(
        &mut self,
        view: usize,
        items: impl IntoIterator<Item = (&'a Item, &'a [[i64; 4]])>,
    ) {
        let empty_catalog;
        let catalog = if let Some(catalog) = self.catalog.as_ref() {
            catalog
        } else {
            empty_catalog = layer_focus::layer_catalog([]);
            empty_catalog.as_ref().expect("empty layer catalog")
        };
        let layers: Vec<_> = self.layers.iter().map(|layer| layer.id).collect();
        let items: Vec<_> = items
            .into_iter()
            .map(|(item, bounds)| {
                let layer = item
                    .details
                    .get("layer")
                    .or_else(|| item.details.get("layer_name"))
                    .or_else(|| item.details.get("layer_id"));
                ReplayDrcItem {
                    layer_name: layer
                        .and_then(|layer| layer.as_str())
                        .unwrap_or_default()
                        .into(),
                    layer_id: layer
                        .and_then(|layer| layer.as_u64())
                        .and_then(|id| u16::try_from(id).ok())
                        .map_or(u32::MAX, u32::from),
                    bounds: bounds
                        .iter()
                        .map(|&rect| ReplayDrcBounds { rect })
                        .collect(),
                }
            })
            .collect();
        self.items
            .insert(view, build_replay_drc_index(&items, catalog, &layers));
    }

    pub fn paint_items(
        &self,
        painter: &egui::Painter,
        project: &impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
        view: usize,
        progress: f32,
        selected: Option<usize>,
        viewport: MarkerViewport<'_>,
    ) {
        let Some(index) = self.items.get(&view).and_then(|index| index.as_ref()) else {
            return;
        };
        let active_layer = self
            .scan(progress)
            .filter(|scan| !scan.restoring)
            .map_or(u32::MAX, |scan| u32::from(self.layers[scan.layer].id));
        let paint = |layer, bounds: Option<[i64; 4]>, show_unassigned| {
            for marker in index.markers(&ReplayDrcQuery {
                viewport: bounds.unwrap_or_default(),
                clip_to_viewport: bounds.is_some(),
                selected_item: selected.unwrap_or(usize::MAX),
                active_layer: layer,
                show_unassigned,
            }) {
                let [lx, ly, hx, hy] = marker.bounds;
                let layer = u16::try_from(marker.layer_id).ok();
                let [Some(p0), Some(p1), Some(p2), Some(p3)] = [
                    project(lx, ly, layer),
                    project(hx, ly, layer),
                    project(hx, hy, layer),
                    project(lx, hy, layer),
                ] else {
                    continue;
                };
                painter.add(egui::Shape::closed_line(
                    vec![p0, p1, p2, p3],
                    Stroke::new(1.8, Color32::from_rgb(255, 100, 113)),
                ));
            }
        };
        match viewport {
            MarkerViewport::Layout(bounds) => paint(active_layer, Some(bounds), true),
            MarkerViewport::Planes(bounds_for_layer) => {
                for layer in &self.layers {
                    let id = u32::from(layer.id);
                    if active_layer == u32::MAX || id == active_layer {
                        paint(id, bounds_for_layer(Some(layer.id)), false);
                    }
                }
            }
        }
    }

    pub(super) fn paint_2d(
        &self,
        painter: &egui::Painter,
        transform: Viewport2d,
        scene: &SceneIndex,
        scan: Scan,
    ) {
        if scan.restoring {
            return;
        }
        let layer = &self.layers[scan.layer];
        let key = (scan.layer, transform);
        let mut cached = self.mesh.borrow_mut();
        if cached.as_ref().is_none_or(|m| m.key != key) {
            let mut mesh = egui::Mesh::default();
            let (boxes, limited) =
                scene.routing_layer_bounds(transform.bounds(), &self.catalog, layer.id, 80_000);
            for b in boxes {
                let r = Rect::from_two_pos(
                    transform.project(b[0], b[1]),
                    transform.project(b[2], b[3]),
                );
                mesh.add_colored_rect(r.expand(0.35), Color32::from_rgb(89, 204, 232));
            }
            *cached = Some(LayerMesh {
                key,
                mesh: Arc::new(mesh),
                limited,
            });
        }
        let mesh = cached.as_ref().unwrap();
        painter.add(egui::Shape::Mesh(mesh.mesh.clone()));
        if mesh.limited {
            painter.text(
                painter.clip_rect().left_bottom() + egui::vec2(8.0, -8.0),
                egui::Align2::LEFT_BOTTOM,
                "Layer overview · zoom to inspect",
                egui::FontId::proportional(11.0),
                Color32::GRAY,
            );
        }
    }

    pub(super) fn paint_layer_strip(&self, painter: &egui::Painter, canvas: Rect, scan: Scan) {
        let first = scan.layer.saturating_sub(9);
        let layers = self.layers.iter().enumerate().skip(first).take(10);
        let capacity = (canvas.width() - 24.0).max(0.0);
        let muted = Color32::from_rgb(145, 167, 188);
        let cyan = Color32::from_rgb(95, 240, 255);
        let emerald = super::report_stage::EMERALD;
        for size in [12.0, 10.0, 8.0] {
            let gap = size * 1.1;
            let entries: Vec<_> = layers
                .clone()
                .map(|(index, layer)| {
                    let color = if index < scan.layer || scan.restoring {
                        emerald
                    } else if index == scan.layer {
                        cyan
                    } else {
                        muted
                    };
                    let name = painter.layout_no_wrap(
                        layer.name.clone(),
                        egui::FontId::monospace(size),
                        color,
                    );
                    let mark_width = if color == muted { 0.0 } else { size };
                    (name, color, mark_width)
                })
                .collect();
            let width: f32 = entries
                .iter()
                .map(|(name, _, mark)| name.size().x + mark)
                .sum();
            let width = width + gap * entries.len().saturating_sub(1) as f32;
            if width > capacity || entries.is_empty() {
                continue;
            }
            let height = entries[0].0.size().y;
            let pill = Rect::from_center_size(
                egui::pos2(canvas.center().x, canvas.bottom() - 28.0),
                egui::vec2(width + 16.0, height + 8.0),
            );
            painter.rect(
                pill,
                9.0,
                Color32::from_rgba_unmultiplied(9, 22, 34, 218),
                Stroke::new(1.0, Color32::from_rgb(57, 110, 135)),
                egui::StrokeKind::Inside,
            );
            let mut x = pill.left() + 8.0;
            let y = pill.center().y;
            for (i, (name, color, mark_width)) in entries.into_iter().enumerate() {
                if i > 0 {
                    painter.circle_filled(egui::pos2(x + gap * 0.5, y), 1.05, muted);
                    x += gap;
                }
                let name_width = name.size().x;
                painter.galley(egui::pos2(x, y - height * 0.5), name, color);
                x += name_width;
                let center = egui::pos2(x + mark_width * 0.6, y);
                if color == emerald {
                    let bounds = Rect::from_center_size(center, egui::Vec2::splat(size * 0.75));
                    super::report_stage::paint_check(painter, bounds, color);
                } else if color == cyan {
                    painter.circle_filled(center, size * 0.20, color);
                }
                x += mark_width;
            }
            break;
        }
    }

    pub fn caption(&self, scan: Scan) -> String {
        if scan.restoring {
            "DRC result review · restoring all layers".into()
        } else {
            format!(
                "DRC layer review · {} · {}/{}",
                self.layers[scan.layer].name,
                scan.layer + 1,
                self.layers.len()
            )
        }
    }
}

#[cfg(test)]
#[path = "drc_review_tests.rs"]
mod tests;
