//! Replay SPEF membership on native routed geometry, shared across all corners.
use crate::replay::data::Recording;
use anyhow::{Context, Result};
use chipgeom_format::replay_analysis::Analysis;
use egui::{Color32, Painter, Pos2, Stroke};
use std::ops::Range;

pub const CORNER_SECONDS: f64 = 4.0;

#[derive(Default)]
pub struct RcxOverlay {
    geometry: chip_view_backend::rcx_geometry::RcxGeometry,
}

impl RcxOverlay {
    pub fn load(record: &Recording, data: &Analysis) -> Result<Self> {
        use chip_view_backend::rcx_geometry::RcxGeometry;
        if !data.views.iter().any(|v| v.kind == "rcx") {
            return Ok(Self::default());
        }
        let path = record
            .final_geometry_path()?
            .context("No recorded native geometry for RCX")?;
        let geometry = if crate::replay::data::is_native_snapshot(&path)? {
            RcxGeometry::load_native(record.native_snapshot(&path)?.as_ref(), data)?
        } else {
            RcxGeometry::load_legacy(record.legacy_snapshot(&path)?.as_ref(), data)?
        };
        Ok(Self { geometry })
    }

    pub fn bounds(&self, view: usize, item: usize) -> Option<[i64; 4]> {
        self.geometry.bounds(view, item)
    }

    pub fn missing(&self, view: usize) -> usize {
        self.geometry.missing(view)
    }

    pub fn paint(
        &self,
        painter: &Painter,
        project: impl Fn(i64, i64, Option<u16>) -> Option<Pos2>,
        view: usize,
        mut viewport: impl FnMut(Option<u16>) -> Option<[i64; 4]>,
        (values, cap_range): (
            &[chipgeom_format::replay_analysis::Item],
            Option<(f64, f64)>,
        ),
        progress: f32,
        selected: Option<usize>,
    ) {
        let Some(nets) = self.geometry.views.get(view) else {
            return;
        };
        let range = selected.map_or_else(
            || window(progress, nets.len()),
            |i| i..i.saturating_add(1).min(nets.len()),
        );
        let (minimum, maximum) = cap_range.unwrap_or_default();
        let span = (maximum - minimum).max(f64::EPSILON);
        let leading = range.end - range.len().div_ceil(8);
        let sweep = selected.is_none() && progress < 0.99;
        let mut layer_bounds = std::collections::BTreeMap::new();
        for i in range {
            let fraction =
                ((values[i].value.unwrap_or(minimum) - minimum) / span).clamp(0.0, 1.0) as f32;
            let color = cap_color(fraction);
            let fade = if selected.is_some() {
                1.0
            } else {
                let width = (nets.len() / 8).clamp(16, 512) as f32;
                let age = (progress.clamp(0.0, 1.0) * nets.len() as f32 - i as f32) / width;
                let entrance = (age / 0.15).clamp(0.0, 1.0);
                entrance * entrance * (3.0 - 2.0 * entrance) * (1.0 - age).clamp(0.0, 1.0)
            };
            let color = color.gamma_multiply(fade);
            for stroke in nets[i].visible_strokes(|layer| {
                *layer_bounds.entry(layer).or_insert_with(|| viewport(layer))
            }) {
                let [ax, ay, bx, by] = stroke.segment;
                let layer = Some(stroke.layer);
                if let (Some(a), Some(b)) = (project(ax, ay, layer), project(bx, by, layer)) {
                    if sweep && i >= leading {
                        let glow = Color32::from_rgba_unmultiplied(120, 245, 255, 85);
                        painter.line_segment([a, b], Stroke::new(3.2, glow.gamma_multiply(fade)));
                    }
                    painter.line_segment([a, b], Stroke::new(1.8, color));
                }
            }
        }
    }
}

pub(super) fn cap_color(fraction: f32) -> Color32 {
    Color32::from_rgb(
        (80.0 + 175.0 * fraction) as u8,
        (210.0 - 140.0 * fraction) as u8,
        150,
    )
}

// A bounded moving highlight avoids saturating large layouts or drawing every
// already visited net every frame. The base layout remains fully visible.
fn window(progress: f32, count: usize) -> Range<usize> {
    let end = ((progress.clamp(0.0, 1.0) * count as f32).ceil() as usize).min(count);
    end.saturating_sub((count / 8).clamp(16, 512))..end
}

#[cfg(test)]
mod tests {
    use super::*;
    use chip_view_backend::rcx_geometry::{Net, RcxGeometry};
    use std::{collections::BTreeMap, sync::Arc};
    #[test]
    fn captured_rcx_corners_share_geometry_without_opening_the_rust_database() {
        let (_fixture, _, record) = crate::replay::analysis::shared_scene_tests::shared_recording(
            chipgeom_format::Rect32 {
                lx: 0,
                ly: 0,
                hx: 10,
                hy: 10,
            },
        );
        let data: Analysis = serde_json::from_value(serde_json::json!({
            "schema":"ecos.replay.analysis.v1",
            "views":[
                {"label":"slow","kind":"rcx","basis":"final","items":[{"label":"data"}]},
                {"label":"fast","kind":"rcx","basis":"final","items":[{"label":"data"},{"label":"absent"}]}
            ]
        })).unwrap();
        let overlay = RcxOverlay::load(&record, &data).unwrap();
        assert_eq!(overlay.bounds(0, 0), Some([1, 2, 7, 8]));
        assert_eq!((overlay.missing(0), overlay.missing(1)), (0, 1));
        assert_eq!(overlay.geometry.views[0][0].stroke_count(), 3);
        assert!(Arc::ptr_eq(
            &overlay.geometry.views[0][0],
            &overlay.geometry.views[1][0]
        ));
    }

    #[test]
    #[ignore = "set ECOS_REPLAY_TEST_CATALOG to a newly generated Replay catalog"]
    fn real_rcx_nets_resolve_and_share_native_geometry_across_corners() {
        let path = std::env::var("ECOS_REPLAY_TEST_CATALOG").unwrap();
        let catalog: crate::replay::data::Catalog =
            crate::replay::data::read(std::path::Path::new(&path)).unwrap();
        let step = catalog
            .steps
            .iter()
            .find(|s| s.name.eq_ignore_ascii_case("rcx"))
            .unwrap();
        let record = Recording::open(&catalog.workspace, step.manifest.as_ref().unwrap()).unwrap();
        let data = crate::replay::analysis_data::load(&record).unwrap();
        assert_eq!(data.schema, "ecos.replay.analysis.v2");
        let overlay = RcxOverlay::load(&record, &data).unwrap();
        let mut unique = BTreeMap::<String, Arc<Net>>::new();
        for (index, view) in data.views.iter().enumerate() {
            assert_eq!(view.kind, "rcx");
            assert_eq!(
                overlay.missing(index),
                0,
                "{} has missing native nets",
                view.label
            );
            assert_eq!(view.items.len(), overlay.geometry.views[index].len());
            for (item, net) in view.items.iter().zip(&overlay.geometry.views[index]) {
                if let Some(previous) = unique.get(&item.label) {
                    assert!(Arc::ptr_eq(previous, net));
                } else {
                    unique.insert(item.label.clone(), net.clone());
                }
            }
        }
        println!(
            "RCX: {} corners, {} unique nets, {} native shapes shared across corners",
            data.views.len(),
            unique.len(),
            unique.values().map(|n| n.stroke_count()).sum::<usize>()
        );
        assert!(!unique.is_empty());
    }
    #[test]
    fn highlight_window_is_bounded_and_seekable() {
        assert_eq!(window(0.0, 8079), 0..0);
        assert_eq!(window(1.0, 8079), 7567..8079);
        assert_eq!(window(0.5, 100), 34..50);
        assert_eq!(window(1.0, 2), 0..2);
        assert_eq!(window(0.5, 0), 0..0);
    }
    #[test]
    fn retained_rcx_strokes_are_cropped_in_their_own_plane() {
        let net = Net::new(
            vec![([0, 0, 100, 4], 3), ([98, 0, 102, 100], 7)],
            Some([0, 0, 102, 100]),
        );
        let strokes: Vec<_> = net
            .visible_strokes(|layer| match layer {
                Some(3) => Some([40, 2, 60, 2]),
                Some(7) => Some([110, 0, 140, 100]),
                _ => None,
            })
            .collect();
        assert_eq!(strokes.len(), 1);
        assert_eq!(strokes[0].layer, 3);
        assert_eq!(strokes[0].segment, [0, 2, 100, 2]);
        assert_eq!(net.bounds, Some([0, 0, 102, 100]));
    }

    #[test]
    fn routed_highlights_keep_native_layers_in_both_projections() {
        let overlay = RcxOverlay {
            geometry: RcxGeometry {
                views: vec![vec![Arc::new(Net::new(
                    vec![([0, 0, 100, 4], 3), ([98, 0, 102, 100], 7)],
                    Some([0, 0, 102, 100]),
                ))]],
            },
        };
        let values = vec![Item::default()];
        for rotated in [false, true] {
            let calls = std::cell::RefCell::new(Vec::new());
            let ctx = egui::Context::default();
            let _ = ctx.run(Default::default(), |ctx| {
                overlay.paint(
                    &ctx.layer_painter(egui::LayerId::background()),
                    |x, y, layer| {
                        calls.borrow_mut().push((x, y, layer));
                        Some(Pos2::new(
                            x as f32,
                            y as f32
                                + if rotated {
                                    f32::from(layer.unwrap()) * 20.0
                                } else {
                                    0.0
                                },
                        ))
                    },
                    0,
                    |_| None,
                    (&values, None),
                    1.0,
                    None,
                )
            });
            assert_eq!(
                *calls.borrow(),
                [
                    (0, 2, Some(3)),
                    (100, 2, Some(3)),
                    (100, 0, Some(7)),
                    (100, 100, Some(7))
                ]
            );
        }
    }
    use chipgeom_format::replay_analysis::Item;
}
