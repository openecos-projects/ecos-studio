// SPDX-License-Identifier: MulanPSL-2.0

use std::ops::ControlFlow;

use eccdb_format::{
    CellMasterPod, InstancePod, LayerPolygonPod, LayerRectPod, MasterTermPod, PointPod, RectPod,
};

use crate::{EccdbError, EccdbFile, LibMastersView, PodTableView, Result, TechViasView};

/// Orientation values shared with the EccDB design storage.
#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Orientation {
    N = 0,
    S = 1,
    E = 2,
    W = 3,
    FN = 4,
    FS = 5,
    FE = 6,
    FW = 7,
}

impl TryFrom<u8> for Orientation {
    type Error = EccdbError;

    fn try_from(value: u8) -> Result<Self> {
        use Orientation::*;
        [N, S, E, W, FN, FS, FE, FW]
            .get(value as usize)
            .copied()
            .ok_or(EccdbError::MalformedTable("orientation"))
    }
}

#[derive(Clone, Copy)]
struct Placement {
    origin: PointPod,
    orient: Orientation,
    width: i64,
    height: i64,
}

impl Placement {
    fn point(self, point: PointPod) -> Result<PointPod> {
        use Orientation::*;
        let (x, y) = (i64::from(point.x), i64::from(point.y));
        let (w, h) = (self.width, self.height);
        let (x, y) = match self.orient {
            N => (x, y),
            W => (h - y, x),
            S => (w - x, h - y),
            E => (y, w - x),
            FN => (w - x, y),
            FW => (y, x),
            FS => (x, h - y),
            FE => (h - y, w - x),
        };
        Ok(PointPod {
            x: i32::try_from(x + i64::from(self.origin.x))
                .map_err(|_| EccdbError::CoordinateOverflow)?,
            y: i32::try_from(y + i64::from(self.origin.y))
                .map_err(|_| EccdbError::CoordinateOverflow)?,
        })
    }

    fn rect(self, rect: RectPod) -> Result<RectPod> {
        // Orthogonal transforms preserve axis alignment. The two opposite
        // corners suffice to recover the normalized box.
        let a = self.point(PointPod {
            x: rect.xl,
            y: rect.yl,
        })?;
        let b = self.point(PointPod {
            x: rect.xh,
            y: rect.yh,
        })?;
        Ok(RectPod {
            xl: a.x.min(b.x),
            yl: a.y.min(b.y),
            xh: a.x.max(b.x),
            yh: a.y.max(b.y),
        })
    }
}

/// Transforms a local point about (0, 0) and translates it by the origin.
pub fn transform_point(point: PointPod, origin: PointPod, orient: Orientation) -> Result<PointPod> {
    Placement {
        origin,
        orient,
        width: 0,
        height: 0,
    }
    .point(point)
}

/// Transforms a local rectangle about (0, 0) and translates it by the origin.
pub fn transform_rect(rect: RectPod, origin: PointPod, orient: Orientation) -> Result<RectPod> {
    Placement {
        origin,
        orient,
        width: 0,
        height: 0,
    }
    .rect(rect)
}

#[derive(Debug, PartialEq, Eq)]
pub enum PlacedGeometry {
    Rectangle(LayerRectPod),
    Polygon {
        layer_id: u32,
        flags: u32,
        points: Vec<PointPod>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MasterGeometryKind {
    Pin,
    Obstruction,
}

#[derive(Debug, PartialEq, Eq)]
pub struct PlacedMasterPin {
    pub term_index: u32,
    pub geometry: Vec<PlacedGeometry>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct InstanceGeometry {
    pub pins: Vec<PlacedMasterPin>,
    pub obstructions: Vec<PlacedGeometry>,
}

impl EccdbFile {
    pub fn expand_instance_pins_obs(&self, instance_idx: u32) -> Result<InstanceGeometry> {
        let instances = self.instances()?;
        let instance = instances
            .records
            .get(instance_idx as usize)
            .ok_or(EccdbError::MalformedTable("instance index"))?;
        self.lib_masters()?.expand_instance(instance)
    }

    pub fn expand_tech_via(
        &self,
        via_idx: u32,
        origin: PointPod,
        orient: Orientation,
    ) -> Result<Vec<LayerRectPod>> {
        self.tech_vias()?.expand(via_idx, origin, orient)
    }
}

impl TechViasView<'_> {
    pub fn expand(
        &self,
        via_idx: u32,
        origin: PointPod,
        orient: Orientation,
    ) -> Result<Vec<LayerRectPod>> {
        let via = self
            .vias
            .get(via_idx as usize)
            .ok_or(EccdbError::MalformedTable("technology via index"))?;
        let boxes = self.rectangles.subrange(via.rect_first, via.rect_count)?;
        boxes
            .iter()
            .map(|rect| {
                Ok(LayerRectPod {
                    bbox: transform_rect(rect.bbox, origin, orient)?,
                    ..*rect
                })
            })
            .collect()
    }
}

impl LibMastersView<'_> {
    /// Transforms a point using the master dimension offsets of a placed instance.
    pub fn transform_master_point(
        &self,
        instance: &InstancePod,
        point: PointPod,
    ) -> Result<PointPod> {
        self.placement(instance)?.1.point(point)
    }

    pub fn transform_master_rect(&self, instance: &InstancePod, rect: RectPod) -> Result<RectPod> {
        self.placement(instance)?.1.rect(rect)
    }

    pub fn expand_instance(&self, instance: &InstancePod) -> Result<InstanceGeometry> {
        let (master, place) = self.placement(instance)?;
        let terms = self.terms.subrange(master.term_first, master.term_count)?;
        let mut pins = Vec::with_capacity(terms.len());
        for (index, term) in terms.iter().enumerate() {
            pins.push(PlacedMasterPin {
                term_index: master.term_first + index as u32,
                geometry: self.expand_geometry(
                    self.rectangles.subrange(term.rect_first, term.rect_count)?,
                    self.polygons
                        .subrange(term.polygon_first, term.polygon_count)?,
                    place,
                )?,
            });
        }
        let obstructions = self.expand_geometry(
            self.rectangles
                .subrange(master.obs_first, master.obs_count)?,
            self.polygons
                .subrange(master.polygon_first, master.polygon_count)?,
            place,
        )?;
        Ok(InstanceGeometry { pins, obstructions })
    }

    /// Visits placed pin and obstruction bounds with their layer IDs, without allocating.
    /// Empty polygons are skipped. Errors are returned before visiting any bounds.
    pub fn visit_instance_bounds(
        &self,
        instance: &InstancePod,
        mut visit: impl FnMut(u32, RectPod, MasterGeometryKind),
    ) -> Result<()> {
        self.try_visit_instance_bounds(instance, |layer, bounds, kind| {
            visit(layer, bounds, kind);
            ControlFlow::Continue(())
        })
        .map(|_| ())
    }

    /// Validates the full instance, then emits bounds until the visitor breaks.
    pub fn try_visit_instance_bounds(
        &self,
        instance: &InstancePod,
        mut visit: impl FnMut(u32, RectPod, MasterGeometryKind) -> ControlFlow<()>,
    ) -> Result<ControlFlow<()>> {
        let (master, place) = self.placement(instance)?;
        let terms = self.terms.subrange(master.term_first, master.term_count)?;
        for term in terms.iter() {
            let (rectangles, polygons) = self.term_geometry(term)?;
            self.validate_geometry_bounds(rectangles, polygons, place)?;
        }
        let obs_rectangles = self
            .rectangles
            .subrange(master.obs_first, master.obs_count)?;
        let obs_polygons = self
            .polygons
            .subrange(master.polygon_first, master.polygon_count)?;
        self.validate_geometry_bounds(obs_rectangles, obs_polygons, place)?;

        for term in terms.iter() {
            let (rectangles, polygons) = self.term_geometry(term)?;
            if self
                .try_visit_geometry_bounds(rectangles, polygons, place, |layer, bounds| {
                    visit(layer, bounds, MasterGeometryKind::Pin)
                })?
                .is_break()
            {
                return Ok(ControlFlow::Break(()));
            }
        }
        self.try_visit_geometry_bounds(obs_rectangles, obs_polygons, place, |layer, bounds| {
            visit(layer, bounds, MasterGeometryKind::Obstruction)
        })
    }

    /// Visits bounds for one terminal, using its zero-based offset within the master.
    /// Empty polygons are skipped. Errors are returned before visiting any bounds.
    pub fn visit_instance_term_bounds(
        &self,
        instance: &InstancePod,
        term_offset: u32,
        mut visit: impl FnMut(u32, RectPod),
    ) -> Result<()> {
        let (master, place) = self.placement(instance)?;
        let term = self
            .terms
            .subrange(master.term_first, master.term_count)?
            .get(term_offset as usize)
            .ok_or(EccdbError::MalformedTable("master terminal offset"))?;
        let (rectangles, polygons) = self.term_geometry(term)?;
        self.validate_geometry_bounds(rectangles, polygons, place)?;
        self.try_visit_geometry_bounds(rectangles, polygons, place, |layer, bounds| {
            visit(layer, bounds);
            ControlFlow::Continue(())
        })
        .map(|_| ())
    }

    fn term_geometry(
        &self,
        term: &MasterTermPod,
    ) -> Result<(
        PodTableView<'_, LayerRectPod>,
        PodTableView<'_, LayerPolygonPod>,
    )> {
        Ok((
            self.rectangles.subrange(term.rect_first, term.rect_count)?,
            self.polygons
                .subrange(term.polygon_first, term.polygon_count)?,
        ))
    }

    fn validate_geometry_bounds(
        &self,
        rectangles: PodTableView<'_, LayerRectPod>,
        polygons: PodTableView<'_, LayerPolygonPod>,
        place: Placement,
    ) -> Result<()> {
        self.try_visit_geometry_bounds(
            rectangles,
            polygons,
            place,
            |_, _| ControlFlow::Continue(()),
        )
        .map(|_| ())
    }

    fn try_visit_geometry_bounds(
        &self,
        rectangles: PodTableView<'_, LayerRectPod>,
        polygons: PodTableView<'_, LayerPolygonPod>,
        place: Placement,
        mut visit: impl FnMut(u32, RectPod) -> ControlFlow<()>,
    ) -> Result<ControlFlow<()>> {
        for rect in rectangles.iter() {
            if visit(rect.layer_id, place.rect(rect.bbox)?).is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        for polygon in polygons.iter() {
            let points = self.points.subrange(polygon.first, polygon.count)?;
            let mut points = points.iter();
            let Some(first) = points.next() else {
                continue;
            };
            let first = place.point(*first)?;
            let bounds = points.try_fold(
                RectPod {
                    xl: first.x,
                    yl: first.y,
                    xh: first.x,
                    yh: first.y,
                },
                |bounds, point| -> Result<_> {
                    let point = place.point(*point)?;
                    Ok(RectPod {
                        xl: bounds.xl.min(point.x),
                        yl: bounds.yl.min(point.y),
                        xh: bounds.xh.max(point.x),
                        yh: bounds.yh.max(point.y),
                    })
                },
            )?;
            if visit(polygon.layer_id, bounds).is_break() {
                return Ok(ControlFlow::Break(()));
            }
        }
        Ok(ControlFlow::Continue(()))
    }

    fn placement(&self, instance: &InstancePod) -> Result<(&CellMasterPod, Placement)> {
        let master = self
            .masters
            .get(instance.master_idx as usize)
            .ok_or(EccdbError::MalformedTable("instance master index"))?;
        let width = i64::from(master.bbox.xh) - i64::from(master.bbox.xl);
        let height = i64::from(master.bbox.yh) - i64::from(master.bbox.yl);
        if width < 0 || height < 0 {
            return Err(EccdbError::MalformedTable("master bounds"));
        }
        Ok((
            master,
            Placement {
                origin: PointPod {
                    x: instance.x,
                    y: instance.y,
                },
                orient: instance.orient.try_into()?,
                width,
                height,
            },
        ))
    }

    fn expand_geometry(
        &self,
        rectangles: PodTableView<'_, LayerRectPod>,
        polygons: PodTableView<'_, LayerPolygonPod>,
        place: Placement,
    ) -> Result<Vec<PlacedGeometry>> {
        let mut result = Vec::new();
        for rect in rectangles.iter() {
            result.push(PlacedGeometry::Rectangle(LayerRectPod {
                bbox: place.rect(rect.bbox)?,
                ..*rect
            }));
        }
        for polygon in polygons.iter() {
            let points = self
                .points
                .subrange(polygon.first, polygon.count)?
                .iter()
                .map(|point| place.point(*point))
                .collect::<Result<_>>()?;
            result.push(PlacedGeometry::Polygon {
                layer_id: polygon.layer_id,
                flags: polygon.flags,
                points,
            });
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use bytemuck::{cast_slice, Pod, Zeroable};

    use super::*;

    fn table<T: Pod>(rows: &[T]) -> PodTableView<'_, T> {
        PodTableView::from_bytes(cast_slice(rows), size_of::<T>()).unwrap()
    }

    fn rect(xl: i32, yl: i32, xh: i32, yh: i32) -> RectPod {
        RectPod { xl, yl, xh, yh }
    }

    fn placed_bounds(shape: &PlacedGeometry) -> Option<(u32, RectPod)> {
        match shape {
            PlacedGeometry::Rectangle(row) => Some((row.layer_id, row.bbox)),
            PlacedGeometry::Polygon {
                layer_id, points, ..
            } => {
                let xs = points.iter().map(|point| point.x);
                let ys = points.iter().map(|point| point.y);
                Some((
                    *layer_id,
                    rect(xs.clone().min()?, ys.clone().min()?, xs.max()?, ys.max()?),
                ))
            }
        }
    }

    #[test]
    fn instance_bounds_visitors_match_expansion_in_all_orientations() {
        let masters = [CellMasterPod {
            bbox: rect(-4, -5, 16, 25),
            term_first: 1,
            term_count: 2,
            obs_first: 2,
            obs_count: 1,
            polygon_first: 2,
            polygon_count: 1,
            ..CellMasterPod::zeroed()
        }];
        let terms = [
            MasterTermPod::zeroed(),
            MasterTermPod {
                rect_count: 1,
                polygon_count: 2,
                ..MasterTermPod::zeroed()
            },
            MasterTermPod {
                rect_first: 1,
                rect_count: 1,
                ..MasterTermPod::zeroed()
            },
        ];
        let rectangles = [
            LayerRectPod {
                bbox: rect(-1, 3, 2, 7),
                layer_id: 1,
                flags: 0,
            },
            LayerRectPod {
                bbox: rect(4, 2, 6, 8),
                layer_id: 2,
                flags: 0,
            },
            LayerRectPod {
                bbox: rect(10, 12, 13, 14),
                layer_id: 3,
                flags: 0,
            },
        ];
        let polygons = [
            LayerPolygonPod {
                layer_id: 4,
                first: 0,
                count: 3,
                flags: 0,
            },
            LayerPolygonPod {
                layer_id: 5,
                first: 3,
                count: 0,
                flags: 0,
            },
            LayerPolygonPod {
                layer_id: 6,
                first: 3,
                count: 3,
                flags: 0,
            },
        ];
        let points = [
            PointPod { x: 6, y: 9 },
            PointPod { x: -2, y: 5 },
            PointPod { x: 10, y: 1 },
            PointPod { x: 11, y: 10 },
            PointPod { x: 17, y: 10 },
            PointPod { x: 17, y: 19 },
        ];
        let library = LibMastersView {
            masters: table(&masters),
            terms: table(&terms),
            rectangles: table(&rectangles),
            polygons: table(&polygons),
            points: table(&points),
        };

        for orient in 0..=7 {
            let instance = InstancePod {
                x: -30,
                y: 50,
                orient,
                ..InstancePod::zeroed()
            };
            let expanded = library.expand_instance(&instance).unwrap();
            let mut expected = Vec::new();
            for (offset, pin) in expanded.pins.iter().enumerate() {
                let pin_bounds: Vec<_> = pin.geometry.iter().filter_map(placed_bounds).collect();
                let mut visited = Vec::new();
                library
                    .visit_instance_term_bounds(&instance, offset as u32, |layer, bounds| {
                        visited.push((layer, bounds));
                    })
                    .unwrap();
                assert_eq!(
                    visited, pin_bounds,
                    "orientation {orient}, terminal {offset}"
                );
                expected.extend(
                    pin_bounds
                        .into_iter()
                        .map(|(layer, bounds)| (layer, bounds, MasterGeometryKind::Pin)),
                );
            }
            expected.extend(
                expanded
                    .obstructions
                    .iter()
                    .filter_map(placed_bounds)
                    .map(|(layer, bounds)| (layer, bounds, MasterGeometryKind::Obstruction)),
            );
            let mut visited = Vec::new();
            library
                .visit_instance_bounds(&instance, |layer, bounds, kind| {
                    visited.push((layer, bounds, kind));
                })
                .unwrap();
            assert_eq!(visited, expected, "orientation {orient}");
            for stop_after in 1..=expected.len() {
                visited.clear();
                let flow = library
                    .try_visit_instance_bounds(&instance, |layer, bounds, kind| {
                        visited.push((layer, bounds, kind));
                        if visited.len() == stop_after {
                            ControlFlow::Break(())
                        } else {
                            ControlFlow::Continue(())
                        }
                    })
                    .unwrap();
                assert_eq!(flow, ControlFlow::Break(()));
                assert_eq!(visited, expected[..stop_after], "orientation {orient}");
            }
        }

        let mut invalid_terms = terms;
        invalid_terms[1].rect_first = u32::MAX;
        let library = LibMastersView {
            terms: table(&invalid_terms),
            ..library
        };
        let instance = InstancePod::zeroed();
        assert!(library.expand_instance(&instance).is_err());
        let mut visited = Vec::new();
        library
            .visit_instance_term_bounds(&instance, 1, |layer, bounds| {
                visited.push((layer, bounds));
            })
            .unwrap();
        assert_eq!(visited, [(2, rect(4, 2, 6, 8))]);
        assert!(library
            .visit_instance_term_bounds(&instance, 2, |_, _| unreachable!())
            .is_err());
    }

    #[test]
    fn instance_bounds_visitors_emit_nothing_before_a_late_geometry_error() {
        let masters = [CellMasterPod {
            bbox: rect(0, 0, 10, 10),
            term_count: 2,
            polygon_first: 1,
            polygon_count: 1,
            ..CellMasterPod::zeroed()
        }];
        let terms = [
            MasterTermPod {
                rect_count: 1,
                ..MasterTermPod::zeroed()
            },
            MasterTermPod {
                rect_first: 1,
                rect_count: 1,
                polygon_count: 1,
                ..MasterTermPod::zeroed()
            },
        ];
        let rectangles = [
            LayerRectPod {
                bbox: rect(1, 1, 2, 2),
                ..LayerRectPod::zeroed()
            },
            LayerRectPod {
                bbox: rect(3, 3, 4, 4),
                ..LayerRectPod::zeroed()
            },
        ];
        let polygons = [
            LayerPolygonPod {
                count: 2,
                ..LayerPolygonPod::zeroed()
            },
            LayerPolygonPod {
                first: 2,
                count: 1,
                ..LayerPolygonPod::zeroed()
            },
        ];
        let points = [
            PointPod { x: 5, y: 5 },
            PointPod { x: 6, y: 6 },
            PointPod { x: 7, y: 7 },
        ];
        let instance = InstancePod {
            x: 1,
            ..InstancePod::zeroed()
        };
        let library = LibMastersView {
            masters: table(&masters),
            terms: table(&terms),
            rectangles: table(&rectangles),
            polygons: table(&polygons),
            points: table(&points),
        };
        let mut visits = 0;
        library
            .visit_instance_bounds(&instance, |_, _, _| visits += 1)
            .unwrap();
        assert_eq!(visits, 4);

        let mut bad_terms = terms;
        bad_terms[1].rect_first = u32::MAX;
        let mut bad_points = points;
        bad_points[1].x = i32::MAX;
        for malformed in [
            LibMastersView {
                terms: table(&bad_terms),
                ..library
            },
            LibMastersView {
                points: table(&bad_points),
                ..library
            },
        ] {
            visits = 0;
            assert!(malformed
                .visit_instance_bounds(&instance, |_, _, _| visits += 1)
                .is_err());
            assert_eq!(visits, 0);
            assert!(malformed
                .visit_instance_term_bounds(&instance, 1, |_, _| visits += 1)
                .is_err());
            assert_eq!(visits, 0);
        }

        let malformed_obstruction = LibMastersView {
            points: table(&points[..2]),
            ..library
        };
        assert!(malformed_obstruction
            .visit_instance_bounds(&instance, |_, _, _| visits += 1)
            .is_err());
        assert_eq!(visits, 0);
        malformed_obstruction
            .visit_instance_term_bounds(&instance, 1, |_, _| visits += 1)
            .unwrap();
        assert_eq!(visits, 2);
    }
}
