//! V2 grid expansion follows GeometryBuilder's grid_reference_bounds and make_grid_line.
use std::collections::BTreeMap;
use std::ops::Range;

use chipgeom_format::{LayerId, LinePayload, OwnerRef, OwnerType, Point32, Rect32, ShapeState};
use chipgeom_reader::GeometrySnapshot;

use crate::{normalize_rect, PrimitiveRef};

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
#[repr(u32)]
enum Axis {
    X = 1,
    Y = 2,
}

#[derive(Debug)]
pub(crate) struct GridLine {
    pub layer_id: LayerId,
    pub kind: OwnerType,
    axis: Axis,
    coordinate: i32,
    span: (i32, i32),
    width: i32,
    grid: u32,
    layer: u32,
    index: u32,
}

impl GridLine {
    pub fn owner(&self) -> OwnerRef {
        let (path0, path1, path2) = if self.kind == OwnerType::TrackGrid {
            (self.layer, self.index, self.axis as u32)
        } else {
            (self.index, self.axis as u32, 0)
        };
        OwnerRef {
            owner_type: self.kind as u8,
            owner_id: self.grid.into(),
            path0,
            path1,
            path2,
            ..Default::default()
        }
    }

    pub fn payload(&self) -> LinePayload {
        let point = |v| match self.axis {
            Axis::X => Point32 {
                x: self.coordinate,
                y: v,
            },
            Axis::Y => Point32 {
                x: v,
                y: self.coordinate,
            },
        };
        LinePayload {
            begin: point(self.span.0),
            end: point(self.span.1),
            width: self.width,
            flags: 0,
        }
    }

    fn radius(&self) -> i32 {
        self.width / 2 + self.width % 2
    }

    pub fn bbox(&self) -> Rect32 {
        // GeometryStore::add_line expands BOTH axes, including the end caps.
        let line = self.payload();
        let r = self.radius();
        Rect32 {
            lx: line.begin.x.saturating_sub(r),
            ly: line.begin.y.saturating_sub(r),
            hx: line.end.x.saturating_add(r),
            hy: line.end.y.saturating_add(r),
        }
    }
}

/// Coordinate-sorted v2 lines. Indices into this table are snapshot-local GridLine references.
#[derive(Debug, Default)]
pub struct SynthesizedGrids {
    pub(crate) lines: Vec<GridLine>,
    groups: BTreeMap<(LayerId, Axis), (Range<usize>, i32)>,
}

impl SynthesizedGrids {
    pub(crate) const fn empty() -> Self {
        Self {
            lines: Vec::new(),
            groups: BTreeMap::new(),
        }
    }

    /// V1 already stores these lines as flat shapes.
    pub fn from_snapshot(snapshot: &GeometrySnapshot) -> Self {
        let mut result = Self::empty();
        if !snapshot.is_instanced() || snapshot.grid_metadata().is_empty() {
            return result;
        }
        let mut core = None;
        let mut die = None;
        for shape in snapshot.shapes() {
            if shape.state != ShapeState::Alive as u8
                || (shape.bbox.lx == shape.bbox.hx && shape.bbox.ly == shape.bbox.hy)
            {
                continue;
            }
            let Some(owner) = snapshot.owners().get(shape.owner_index as usize) else {
                continue;
            };
            match OwnerType::from_raw(owner.owner_type) {
                Some(OwnerType::Die) => {
                    die = Some(shape.bbox);
                    break;
                }
                Some(OwnerType::Core) => core = Some(shape.bbox),
                _ => {}
            }
        }
        let Some(bounds) = die.or(core).map(normalize_rect) else {
            return result;
        };
        let layers: BTreeMap<_, _> = snapshot
            .layer_metadata()
            .iter()
            .map(|l| (l.name.as_str(), l.layer_id))
            .collect();
        for grid in snapshot.grid_metadata() {
            if grid.step <= 0 {
                continue;
            }
            let (axis, span) = match grid.direction.as_str() {
                "x" | "X" => (Axis::X, (bounds.ly, bounds.hy)),
                "y" | "Y" => (Axis::Y, (bounds.lx, bounds.hx)),
                _ => continue,
            };
            let (kind, width, count) = match grid.grid_type.as_str() {
                "track" => (
                    OwnerType::TrackGrid,
                    grid.width.max(1),
                    grid.layer_names.len().max(1),
                ),
                "gcell" => (OwnerType::GCellGrid, 1, 1),
                _ => continue,
            };
            for layer in 0..count {
                let layer_id = if kind == OwnerType::GCellGrid {
                    0
                } else {
                    grid.layer_names
                        .get(layer)
                        .and_then(|name| layers.get(name.as_str()))
                        .copied()
                        .unwrap_or(0)
                };
                for index in 0..grid.count {
                    let value = i128::from(grid.start) + i128::from(index) * i128::from(grid.step);
                    if value > i128::from(i32::MAX) {
                        break;
                    }
                    let Ok(coordinate) = i32::try_from(value) else {
                        continue;
                    };
                    result.lines.push(GridLine {
                        layer_id,
                        kind,
                        axis,
                        coordinate,
                        span,
                        width,
                        grid: grid.index,
                        layer: layer as u32,
                        index,
                    });
                }
            }
        }
        result
            .lines
            .sort_unstable_by_key(|l| (l.layer_id, l.axis, l.coordinate, l.grid, l.layer, l.index));
        let mut start = 0;
        for group in result
            .lines
            .chunk_by(|a, b| (a.layer_id, a.axis) == (b.layer_id, b.axis))
        {
            let end = start + group.len();
            let radius = group.iter().map(GridLine::radius).max().unwrap_or_default();
            result
                .groups
                .insert((group[0].layer_id, group[0].axis), (start..end, radius));
            start = end;
        }
        result
    }

    pub(crate) fn line(&self, index: u32) -> Option<&GridLine> {
        self.lines.get(index as usize)
    }

    pub(crate) fn candidate_ranges(&self, layer: LayerId, bbox: Rect32) -> [Range<usize>; 2] {
        [
            (Axis::X, bbox.lx, bbox.hx, bbox.ly, bbox.hy),
            (Axis::Y, bbox.ly, bbox.hy, bbox.lx, bbox.hx),
        ]
        .map(|(axis, lo, hi, cross_lo, cross_hi)| {
            let Some((range, radius)) = self.groups.get(&(layer, axis)) else {
                return 0..0;
            };
            let lines = &self.lines[range.clone()];
            let (a, b) = lines[0].span;
            if a.saturating_sub(*radius) > cross_hi || b.saturating_add(*radius) < cross_lo {
                return 0..0;
            }
            let start = lines.partition_point(|l| l.coordinate < lo.saturating_sub(*radius));
            let end = lines.partition_point(|l| l.coordinate <= hi.saturating_add(*radius));
            range.start + start..range.start + end
        })
    }

    pub(crate) fn query(&self, layer: LayerId, bbox: Rect32) -> impl Iterator<Item = PrimitiveRef> {
        self.candidate_ranges(layer, bbox)
            .into_iter()
            .flatten()
            .map(|i| PrimitiveRef::GridLine(i as u32))
    }

    pub(crate) fn bytes(&self) -> usize {
        self.lines.capacity() * size_of::<GridLine>()
            + self.groups.len() * size_of::<((LayerId, Axis), (Range<usize>, i32))>()
    }
}
