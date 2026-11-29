// SPDX-License-Identifier: MulanPSL-2.0

use eccdb_format::{CellMasterPod, InstancePod, LayerPolygonPod, LayerRectPod, PointPod, RectPod};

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
