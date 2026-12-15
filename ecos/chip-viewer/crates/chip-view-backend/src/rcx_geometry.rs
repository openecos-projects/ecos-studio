//! Shared RCX geometry and canonical Net association for historical reports.
use crate::replay_spatial::{project_rcx_strokes, ReplayReportIndex, ReplayReportStroke};
use anyhow::Result;
use chipgeom_format::replay_analysis::Analysis;
use std::{collections::BTreeMap, sync::Arc};

#[derive(Default)]
pub struct RcxGeometry {
    pub views: Vec<Vec<Arc<Net>>>,
}

#[derive(Default)]
pub struct Net {
    pub bounds: Option<[i64; 4]>,
    strokes: Vec<ReplayReportStroke>,
    index: ReplayReportIndex,
}

impl Net {
    pub fn new(shapes: Vec<([i64; 4], u16)>, bounds: Option<[i64; 4]>) -> Self {
        let inputs: Vec<_> = shapes
            .iter()
            .map(|&(segment, layer)| ReplayReportStroke { layer, segment })
            .collect();
        let strokes = project_rcx_strokes(&inputs);
        let index = ReplayReportIndex::new(
            strokes
                .iter()
                .enumerate()
                .map(|(slot, stroke)| (slot, Some(stroke.layer), stroke.segment)),
        );
        Self {
            bounds,
            strokes,
            index,
        }
    }

    pub fn stroke_count(&self) -> usize {
        self.strokes.len()
    }

    pub fn visible_strokes(
        &self,
        viewport: impl FnMut(Option<u16>) -> Option<[i64; 4]>,
    ) -> impl Iterator<Item = ReplayReportStroke> + '_ {
        self.index
            .visible(viewport)
            .into_iter()
            .map(|slot| self.strokes[slot])
    }
}

impl RcxGeometry {
    pub fn load_legacy(session: &crate::LegacyReplaySession, data: &Analysis) -> Result<Self> {
        let mut nets = BTreeMap::<String, Arc<Net>>::new();
        let mut requests = BTreeMap::<String, Arc<Net>>::new();
        let mut overlay = Self::default();
        for view in &data.views {
            let mut geometries = Vec::new();
            if view.kind == "rcx" {
                for item in &view.items {
                    let name = item.nets.first().unwrap_or(&item.label);
                    if let Some(net) = requests.get(name) {
                        geometries.push(net.clone());
                        continue;
                    }
                    let geometry = session.net_geometry(name, usize::MAX)?;
                    let net = nets.entry(geometry.name).or_insert_with(|| {
                        Arc::new(Net::new(
                            geometry
                                .shapes
                                .into_iter()
                                .map(|shape| (shape.bounds.map(i64::from), shape.layer))
                                .collect(),
                            geometry
                                .has_bounds
                                .then_some(geometry.bounds.map(i64::from)),
                        ))
                    });
                    requests.insert(name.clone(), net.clone());
                    geometries.push(net.clone());
                }
            }
            overlay.views.push(geometries);
        }
        Ok(overlay)
    }

    pub fn load_native(session: &crate::BackendSession, data: &Analysis) -> Result<Self> {
        let mut names = BTreeMap::new();
        let mut requests = Vec::new();
        let mut views = Vec::with_capacity(data.views.len());
        for view in &data.views {
            let mut indices = Vec::new();
            if view.kind == "rcx" {
                for item in &view.items {
                    let name = item.nets.first().unwrap_or(&item.label);
                    let index = names.entry(name.as_str()).or_insert_with(|| {
                        requests.push(name.clone());
                        requests.len() - 1
                    });
                    indices.push(*index);
                }
            }
            views.push(indices);
        }

        let rows = session.resolve_replay_nets(&requests)?;
        anyhow::ensure!(
            rows.len() == requests.len(),
            "Invalid native RCX result count"
        );
        let mut nets = BTreeMap::new();
        let resolved = rows
            .into_iter()
            .map(|row| -> Result<_> {
                if let Some(net) = nets.get(&row.id) {
                    return Ok(Arc::clone(net));
                }
                let net = Net::new(
                    row.shapes
                        .into_iter()
                        .map(|shape| {
                            let b = shape.bounds;
                            Ok((
                                [b.ll_x, b.ll_y, b.ur_x, b.ur_y].map(i64::from),
                                shape.layer.try_into()?,
                            ))
                        })
                        .collect::<Result<Vec<_>>>()?,
                    row.has_bounds.then_some(row.bounds.map(i64::from)),
                );
                let net = Arc::new(net);
                nets.insert(row.id, net.clone());
                Ok(net)
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            views: views
                .into_iter()
                .map(|indices| {
                    indices
                        .into_iter()
                        .map(|index| resolved[index].clone())
                        .collect()
                })
                .collect(),
        })
    }

    pub fn bounds(&self, view: usize, item: usize) -> Option<[i64; 4]> {
        self.views.get(view)?.get(item)?.bounds
    }

    pub fn missing(&self, view: usize) -> usize {
        self.views.get(view).map_or(0, |nets| {
            nets.iter().filter(|n| n.stroke_count() == 0).count()
        })
    }
}
