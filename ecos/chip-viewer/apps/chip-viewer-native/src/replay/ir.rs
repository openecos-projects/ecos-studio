//! Network views keep a fixed voltage scale while the completed map is revealed.
use crate::ir_drop::{prepare_reveal, IrDrop};
use chip_view_backend::ir_drop::IrReveal;
use chipgeom_format::replay_analysis::Analysis;
use std::collections::BTreeMap;

struct IrOverlay {
    map: IrDrop,
    all: IrReveal,
    layers: BTreeMap<String, IrReveal>,
}

impl IrOverlay {
    fn new(map: IrDrop) -> Self {
        let all = prepare_reveal(&map.all);
        let layers = map
            .layers
            .iter()
            .map(|(name, data)| (name.clone(), prepare_reveal(data)))
            .collect();
        Self { map, all, layers }
    }
}

#[derive(Default)]
pub struct IrOverlays {
    maps: BTreeMap<usize, IrOverlay>,
    errors: BTreeMap<usize, String>,
    layers: BTreeMap<usize, Option<String>>,
    previous: Option<usize>,
    crossfade: f32,
}

impl IrOverlays {
    pub fn load(data: &Analysis, record: &super::data::Recording) -> Self {
        let mut overlays = Self::default();
        let frozen_assets = std::cell::OnceCell::new();
        for (index, view) in data
            .views
            .iter()
            .enumerate()
            .filter(|(_, v)| v.kind == "ir")
        {
            let map = (|| -> anyhow::Result<IrDrop> {
                let Some(network) = view.summary["geometry_network"].as_str() else {
                    return IrDrop::from_view(view);
                };
                let assets = frozen_assets
                    .get_or_init(|| -> anyhow::Result<_> {
                        let path = record
                            .final_geometry_path()?
                            .ok_or_else(|| anyhow::anyhow!("Missing IR geometry"))?;
                        crate::geometry_maps::frozen_report_assets(&path)
                    })
                    .as_ref()
                    .map_err(|error| anyhow::anyhow!("{error:#}"))?;
                let mut all = None;
                let mut layers = BTreeMap::new();
                for (_, asset) in &assets.assets {
                    if asset.metadata["kind"] != "ir" || asset.metadata["network"] != network {
                        continue;
                    }
                    let data = std::sync::Arc::new(crate::geometry_maps::decode_grid(asset)?);
                    match asset.metadata["layer"].as_str().unwrap_or("") {
                        "" => all = Some(data),
                        name => {
                            layers.insert(name.to_owned(), data);
                        }
                    }
                }
                Ok(IrDrop {
                    all: all.ok_or_else(|| anyhow::anyhow!("Missing IR all-layer grid"))?,
                    layers,
                    samples: view.summary["nodes"].as_u64().unwrap_or(0) as usize,
                })
            })();
            match map {
                Ok(map) => {
                    overlays.maps.insert(index, IrOverlay::new(map));
                }
                Err(error) => {
                    overlays
                        .errors
                        .insert(index, format!("IR heatmap unavailable: {error:#}"));
                }
            }
        }
        overlays
    }

    pub(super) fn map(&self, index: usize) -> Option<&IrDrop> {
        self.maps.get(&index).map(|overlay| &overlay.map)
    }

    pub fn controls(&mut self, ui: &mut egui::Ui, index: usize) -> bool {
        let Some(map) = self.maps.get(&index).map(|overlay| &overlay.map) else {
            if let Some(error) = self.errors.get(&index) {
                ui.small(error);
            }
            return false;
        };
        let layer = self.layers.entry(index).or_default();
        let previous = layer.clone();
        egui::ComboBox::from_id_salt(("ir_layer", index))
            .selected_text(layer.as_deref().unwrap_or("All layers"))
            .show_ui(ui, |ui| {
                ui.selectable_value(layer, None, "All layers");
                for name in map.layers.keys() {
                    ui.selectable_value(layer, Some(name.clone()), name);
                }
            });
        ui.small(format!(
            "{} solved nodes · spatial reveal · 4 s",
            map.samples
        ));
        crate::ir_drop::legend(ui, map.data(layer.as_deref()));
        previous != *layer
    }

    pub(super) fn select(&mut self, current: Option<usize>, previous: Option<usize>, elapsed: f64) {
        self.previous = previous.filter(|index| {
            Some(*index) != current
                && self.maps.contains_key(index)
                && current.is_some_and(|current| self.maps.contains_key(&current))
        });
        let t = (elapsed / 0.20).clamp(0.0, 1.0) as f32;
        self.crossfade = t * t * (3.0 - 2.0 * t);
    }

    pub fn paint(
        &self,
        painter: &egui::Painter,
        viewport: Option<[i64; 4]>,
        project: impl Fn(i64, i64) -> Option<egui::Pos2>,
        index: usize,
        progress: f32,
    ) {
        let paint = |index, opacity, progress| {
            if let Some(overlay) = self.maps.get(&index) {
                let layer = self.layers.get(&index).and_then(|v| v.as_deref());
                let mut painter = painter.clone();
                painter.multiply_opacity(opacity);
                let reveal = layer
                    .and_then(|name| overlay.layers.get(name))
                    .unwrap_or(&overlay.all);
                crate::ir_drop::paint(
                    overlay.map.data(layer),
                    reveal,
                    viewport,
                    &painter,
                    &project,
                    progress,
                );
            }
        };
        if let Some(previous) = self.previous.filter(|_| self.crossfade < 1.0) {
            paint(previous, 1.0 - self.crossfade, 1.0);
            paint(index, self.crossfade, progress);
        } else {
            paint(index, 1.0, progress);
        }
    }

    pub(super) fn available(&self, index: usize) -> bool {
        self.maps.contains_key(&index)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unavailable_network_keeps_the_other_networks() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let data = serde_json::from_value(serde_json::json!({
            "schema": "ecos.replay.analysis.v2",
            "views": [
                {"kind":"ir", "label":"VDD", "basis":"final", "unit":"V", "items":[],
                 "summary":{"geometry_network":"VDD"}},
                {"kind":"ir", "label":"VSS", "basis":"final", "unit":"V", "items":[
                    {"bboxes":[[2,3,2,3]], "value":0.001, "details":{"layer":"M1"}}
                ]}
            ]
        }))
        .unwrap();
        let overlays = IrOverlays::load(&data, &fixture.open());
        assert!(!overlays.available(0));
        assert!(overlays.errors.contains_key(&0));
        assert_eq!(overlays.map(1).unwrap().samples, 1);
        assert_eq!(overlays.map(1).unwrap().all.max(), 1.0);
    }
}
