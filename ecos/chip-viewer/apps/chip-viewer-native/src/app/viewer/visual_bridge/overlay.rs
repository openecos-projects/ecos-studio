use serde_json::json;

use super::{bbox_coordinates, Reply, VisualIpcError};
use crate::app::{
    contextual_map_focus_bbox, ActiveHeatmap, AnalysisTab, FocusTransition, LoadedViewer,
    PendingFocus,
};
use crate::map_data::{GeometryMapKind, MapCatalog, MapItem};
use crate::map_source::{MapKey, MapSource};
use crate::visual_ipc::protocol::OverlayKind;
use chipgeom_format::Rect32;
use std::path::PathBuf;

pub(super) struct OverlayRequest {
    pub(super) kind: OverlayKind,
    pub(super) layer: Option<String>,
    pub(super) focus_peak: bool,
    pub(super) selected: Option<MapKey>,
}

impl OverlayRequest {
    pub(super) fn poll(&mut self, viewer: &mut LoadedViewer) -> Option<Reply> {
        if self.kind == OverlayKind::None {
            viewer.clear_ipc_overlay();
            // Discovery automatically selects a default. Clear again once it completes.
            return viewer
                .analysis_loader
                .is_none()
                .then(|| Ok(json!({"active":false,"kind":self.kind})));
        }
        if let Some(key) = &self.selected {
            if viewer.selected_map_item.as_ref() != Some(key) {
                return Some(Err(VisualIpcError::new(
                    "overlay_superseded",
                    "The selected map changed while loading",
                )));
            }
            if viewer.map_loading.is_some() {
                return None;
            }
            let Some(heatmap) = &mut viewer.active_heatmap else {
                return Some(Err(VisualIpcError::new(
                    "overlay_load_failed",
                    viewer
                        .map_item_error
                        .as_deref()
                        .unwrap_or("Map is unavailable"),
                )));
            };
            let mut data = json!({"active":true,"kind":self.kind,"label":heatmap.title});
            if let Some((cell, bbox)) = self.focus_peak.then(|| select_peak(heatmap)).flatten() {
                data["peak_cell"] = json!(cell);
                data["peak_value"] = json!(heatmap.data.value(cell.0, cell.1));
                data["peak_bbox"] = json!(bbox_coordinates(bbox));
                viewer.selected_map_bbox = Some(bbox);
                viewer.pending_focus = Some(PendingFocus {
                    bbox: contextual_map_focus_bbox(bbox),
                    select_shape_id: None,
                    transition: FocusTransition::Animated,
                });
            }
            return Some(Ok(data));
        }
        if viewer.analysis_loader.is_some() {
            return None;
        }
        let item = viewer
            .map_catalog
            .as_ref()
            .and_then(|catalog| select_overlay(catalog, self.kind, self.layer.as_deref()));
        let Some((item, layout)) = item else {
            return Some(Err(overlay_not_found(
                viewer.map_catalog.as_ref(),
                self.kind,
                self.layer.as_deref(),
            )));
        };
        self.selected = Some(item.source.key());
        viewer.activate_map_item(&item, layout.as_deref());
        viewer.analysis_tab = AnalysisTab::Map;
        viewer.analysis_tab_user_selected = true;
        None
    }
}

impl LoadedViewer {
    fn clear_ipc_overlay(&mut self) {
        self.selected_map_item = None;
        self.active_heatmap = None;
        self.map_loading = None;
        self.selected_map_bbox = None;
        self.map_item_error = None;
    }
}

fn select_peak(heatmap: &mut ActiveHeatmap) -> Option<((usize, usize), Rect32)> {
    let (row, column) = *heatmap.data.top_peaks(heatmap.invert_threshold).first()?;
    let bbox = heatmap.data.bbox(row, column)?;
    heatmap.selected_cell = Some((row, column));
    Some(((row, column), bbox))
}

fn select_overlay(
    catalog: &MapCatalog,
    kind: OverlayKind,
    layer: Option<&str>,
) -> Option<(MapItem, Option<PathBuf>)> {
    let layer = layer
        .map(str::trim)
        .filter(|layer| !layer.is_empty())
        .map(str::to_ascii_lowercase);
    if let Some(item) = (kind == OverlayKind::Power && layer.is_none())
        .then(|| catalog.default_power_item())
        .flatten()
    {
        return Some(item);
    }
    catalog.categories.iter().find_map(|category| {
        let category_tags = format!("{} {}", category.id, category.label).to_ascii_lowercase();
        category
            .items
            .iter()
            .find(|item| {
                let stem = item
                    .source
                    .path()
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                let label = item.label.to_ascii_lowercase();
                let stem = stem.to_ascii_lowercase();
                if layer.as_ref().is_some_and(|layer| {
                    !matches_layer(&label, layer) && !matches_layer(&stem, layer)
                }) {
                    return false;
                }
                let tags = format!("{category_tags} {label} {stem}");
                let has = |aliases: &[&str]| {
                    tags.split(|c: char| !c.is_ascii_alphanumeric())
                        .any(|tag| aliases.contains(&tag))
                };
                match item.source {
                    MapSource::Ir { .. } | MapSource::Geometry(_, GeometryMapKind::Ir) => {
                        return kind == OverlayKind::IrDrop;
                    }
                    MapSource::Geometry(_, GeometryMapKind::Power) => {
                        return kind == OverlayKind::Power
                    }
                    MapSource::Csv(_) | MapSource::Geometry(_, GeometryMapKind::Grid) => {}
                }
                match kind {
                    OverlayKind::None | OverlayKind::IrDrop => false,
                    OverlayKind::Congestion => has(&["congestion", "egr", "overflow"]),
                    OverlayKind::Rudy => has(&["rudy"]),
                    OverlayKind::Density => has(&["density"]),
                    OverlayKind::Power => has(&["power"]),
                }
            })
            .map(|item| (item.clone(), category.layout_path.clone()))
    })
}

fn matches_layer(text: &str, layer: &str) -> bool {
    // Layer M1 is a distinct label from M10, including in file stems.
    text.match_indices(layer).any(|(start, matched)| {
        let end = start + matched.len();
        let before = text[..start].chars().next_back();
        let after = text[end..].chars().next();
        before.is_none_or(|ch| !ch.is_alphanumeric())
            && after.is_none_or(|ch| !ch.is_alphanumeric())
    })
}

fn overlay_not_found(
    catalog: Option<&MapCatalog>,
    kind: OverlayKind,
    layer: Option<&str>,
) -> VisualIpcError {
    let available = catalog
        .into_iter()
        .flat_map(|c| &c.categories)
        .flat_map(|c| &c.items)
        .map(|item| item.label.as_str())
        .collect::<Vec<_>>();
    VisualIpcError::new(
        "overlay_not_found",
        format!("No {kind:?} overlay matches layer {layer:?}. Available items: {available:?}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::map_data::{HeatmapData, MapCategory};
    use crate::visual_ipc::test_support::TestDir;
    use std::sync::Arc;

    const PEAK_BBOX: Rect32 = Rect32 {
        lx: 20,
        ly: 20,
        hx: 30,
        hy: 30,
    };

    fn heatmap(kind: GeometryMapKind) -> HeatmapData {
        HeatmapData::geometry(
            (1, 2),
            vec![Some(1.0), Some(7.0)],
            [
                (
                    (0, 0),
                    Rect32 {
                        lx: 10,
                        ly: 20,
                        hx: 20,
                        hy: 30,
                    },
                ),
                ((0, 1), PEAK_BBOX),
            ]
            .into(),
            kind,
            (1.0, 7.0),
        )
    }

    fn item(label: &str, source: MapSource) -> MapItem {
        MapItem {
            label: label.into(),
            source,
        }
    }

    fn category(id: &str, items: Vec<MapItem>) -> MapCategory {
        MapCategory {
            id: id.into(),
            label: id.into(),
            layout_path: None,
            items,
        }
    }

    #[test]
    fn selects_each_kind_across_csv_and_geometry_and_filters_layers() {
        let catalog = MapCatalog {
            categories: vec![
                category(
                    "egr_map",
                    vec![
                        item("Overflow M2", MapSource::Csv("overflow_m2.csv".into())),
                        item("Overflow M30", MapSource::Csv("overflow_m30.csv".into())),
                        item("Overflow", MapSource::Csv("overflow_m3.csv".into())),
                    ],
                ),
                category(
                    "geometry_rudy",
                    vec![item(
                        "Demand",
                        MapSource::Geometry("routing.gdisplay".into(), GeometryMapKind::Grid),
                    )],
                ),
                category(
                    "place_density_map",
                    vec![item(
                        "Utilization",
                        MapSource::Csv("utilization.csv".into()),
                    )],
                ),
                category(
                    "power_map",
                    vec![
                        item("Leakage power", MapSource::Csv("leakage.csv".into())),
                        item("Total power", MapSource::Csv("total_power_w.csv".into())),
                    ],
                ),
                category(
                    "geometry_VDD",
                    vec![item(
                        "VDD · M5",
                        MapSource::Geometry("rail.gdisplay".into(), GeometryMapKind::Ir),
                    )],
                ),
                category(
                    "ir_0",
                    vec![item(
                        "VSS · M6",
                        MapSource::Ir {
                            file: "ir_drop.json".into(),
                            view: 0,
                            layer: Some("M6".into()),
                            data: Arc::new(heatmap(GeometryMapKind::Ir)),
                        },
                    )],
                ),
            ],
            warnings: Vec::new(),
        };

        for (kind, layer, expected) in [
            (OverlayKind::Congestion, None, "Overflow M2"),
            (OverlayKind::Congestion, Some("m3"), "Overflow"),
            (OverlayKind::Rudy, None, "Demand"),
            (OverlayKind::Density, None, "Utilization"),
            (OverlayKind::Power, None, "Total power"),
            (OverlayKind::Power, Some("LEAKAGE"), "Leakage power"),
            (OverlayKind::IrDrop, Some("m5"), "VDD · M5"),
            (OverlayKind::IrDrop, Some("M6"), "VSS · M6"),
        ] {
            assert_eq!(
                select_overlay(&catalog, kind, layer).unwrap().0.label,
                expected
            );
        }
        assert!(select_overlay(&catalog, OverlayKind::None, None).is_none());
        assert!(select_overlay(&catalog, OverlayKind::Density, Some("M9")).is_none());
        let error = overlay_not_found(Some(&catalog), OverlayKind::Density, Some("M9"));
        assert_eq!(error.code, "overlay_not_found");
        assert!(error.message.contains("Utilization"));
    }

    #[test]
    fn focuses_peak_bbox_and_clears_the_active_overlay() {
        let root = TestDir::new();
        let mut viewer = super::super::tests::empty_viewer(&root.0);
        let key = MapKey::Geometry("density.gdisplay".into());
        viewer.selected_map_item = Some(key.clone());
        viewer.active_heatmap = Some(ActiveHeatmap::new(
            "Density".into(),
            heatmap(GeometryMapKind::Grid),
        ));
        let mut request = OverlayRequest {
            kind: OverlayKind::Density,
            layer: None,
            focus_peak: true,
            selected: Some(key),
        };
        assert_eq!(
            request.poll(&mut viewer).unwrap().unwrap(),
            json!({
                "active":true,"kind":"density","label":"Density","peak_cell":[0,1],
                "peak_value":7.0,"peak_bbox":[20,20,30,30]
            })
        );
        assert_eq!(
            viewer.active_heatmap.as_ref().unwrap().selected_cell,
            Some((0, 1))
        );
        assert_eq!(viewer.selected_map_bbox, Some(PEAK_BBOX));
        assert_eq!(
            viewer.pending_focus.unwrap().bbox,
            contextual_map_focus_bbox(PEAK_BBOX)
        );

        viewer.map_item_error = Some("previous error".into());
        viewer.map_loading = Some(std::sync::mpsc::channel().1);
        viewer.analysis_loader = None;
        request.kind = OverlayKind::None;
        assert_eq!(
            request.poll(&mut viewer).unwrap().unwrap(),
            json!({"active":false,"kind":"none"})
        );
        assert!(viewer.selected_map_item.is_none());
        assert!(viewer.selected_map_bbox.is_none());
        assert!(viewer.active_heatmap.is_none());
        assert!(viewer.map_item_error.is_none());
        assert!(viewer.map_loading.is_none());
    }
}
