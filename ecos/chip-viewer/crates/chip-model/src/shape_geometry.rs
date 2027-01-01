use std::mem::size_of;

use bytemuck::Pod;

use crate::{LinePayload, PointPayload, RectPayload, ShapeGeometry, ShapeKind, ShapeRecord};

/// Decodes shape geometry stored in a backend-specific representation.
pub trait ShapeGeometryProvider: Send + Sync {
    fn geometry(&self, shape: &ShapeRecord) -> ShapeGeometry;
}

/// Geometry access borrowed once for a batch of records. The packed case
/// reads the shared POD payload types directly from the source byte slice.
#[derive(Clone, Copy)]
pub enum ShapeGeometryView<'a> {
    BoundingBoxes,
    PackedPayloads(&'a [u8]),
    Provider(&'a dyn ShapeGeometryProvider),
}

impl ShapeGeometryView<'_> {
    #[inline]
    pub fn geometry(self, shape: &ShapeRecord) -> ShapeGeometry {
        match self {
            Self::BoundingBoxes => ShapeGeometry::Rect(shape.bbox),
            Self::PackedPayloads(payloads) => shape_geometry_from_payload(shape, payloads),
            Self::Provider(provider) => provider.geometry(shape),
        }
    }
}

#[inline]
fn shape_geometry_from_payload(shape: &ShapeRecord, payload_bytes: &[u8]) -> ShapeGeometry {
    if shape.kind == ShapeKind::Line as u8 {
        decode_shape_payload::<LinePayload>(shape, payload_bytes)
            .map(ShapeGeometry::Line)
            .unwrap_or(ShapeGeometry::Rect(shape.bbox))
    } else if shape.kind == ShapeKind::Point as u8 {
        decode_shape_payload::<PointPayload>(shape, payload_bytes)
            .map(ShapeGeometry::Point)
            .unwrap_or(ShapeGeometry::Rect(shape.bbox))
    } else if shape.kind == ShapeKind::Rect as u8 {
        decode_shape_payload::<RectPayload>(shape, payload_bytes)
            .map(|payload| ShapeGeometry::Rect(payload.rect))
            .unwrap_or(ShapeGeometry::Rect(shape.bbox))
    } else {
        ShapeGeometry::Rect(shape.bbox)
    }
}

fn decode_shape_payload<T: Pod>(shape: &ShapeRecord, payload_bytes: &[u8]) -> Option<T> {
    let begin = usize::try_from(shape.payload_offset).ok()?;
    let size = shape.payload_size as usize;
    let end = begin.checked_add(size)?;
    if size != size_of::<T>() || end > payload_bytes.len() {
        return None;
    }
    Some(bytemuck::pod_read_unaligned(payload_bytes.get(begin..end)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Point32, Rect32, ShapeId, ShapeState};

    fn shape(id: ShapeId, layer_id: u16) -> ShapeRecord {
        ShapeRecord {
            id,
            layer_id,
            kind: ShapeKind::Rect as u8,
            state: ShapeState::Alive as u8,
            bbox: Rect32 {
                lx: 0,
                ly: 0,
                hx: 10,
                hy: 10,
            },
            ..ShapeRecord::default()
        }
    }

    #[test]
    fn shape_geometry_decodes_line_payload_when_size_matches() {
        let payload = LinePayload {
            begin: Point32 { x: 1, y: 2 },
            end: Point32 { x: 30, y: 40 },
            width: 5,
            flags: 7,
        };
        let mut payload_bytes = vec![0xaa, 0xbb, 0xcc, 0xdd];
        payload_bytes.extend_from_slice(bytemuck::bytes_of(&payload));
        let shape = ShapeRecord {
            kind: ShapeKind::Line as u8,
            payload_offset: 4,
            payload_size: size_of::<LinePayload>() as u32,
            bbox: Rect32 {
                lx: 0,
                ly: 0,
                hx: 1,
                hy: 1,
            },
            ..shape(1, 1)
        };

        assert_eq!(
            ShapeGeometryView::PackedPayloads(&payload_bytes).geometry(&shape),
            ShapeGeometry::Line(payload)
        );
    }

    #[test]
    fn shape_geometry_decodes_point_payload_when_size_matches() {
        let payload = PointPayload {
            point: Point32 { x: 11, y: 22 },
            symbol_id: 3,
            flags: 4,
        };
        let mut payload_bytes = vec![0xaa, 0xbb];
        payload_bytes.extend_from_slice(bytemuck::bytes_of(&payload));
        let shape = ShapeRecord {
            kind: ShapeKind::Point as u8,
            payload_offset: 2,
            payload_size: size_of::<PointPayload>() as u32,
            ..shape(2, 1)
        };

        assert_eq!(
            ShapeGeometryView::PackedPayloads(&payload_bytes).geometry(&shape),
            ShapeGeometry::Point(payload)
        );
    }

    #[test]
    fn shape_geometry_falls_back_to_bbox_for_missing_or_bad_payload() {
        let bbox = Rect32 {
            lx: 10,
            ly: 20,
            hx: 30,
            hy: 40,
        };
        let bad_size = ShapeRecord {
            kind: ShapeKind::Line as u8,
            payload_offset: 0,
            payload_size: 3,
            bbox,
            ..shape(3, 1)
        };
        let bad_offset = ShapeRecord {
            kind: ShapeKind::Point as u8,
            payload_offset: 100,
            payload_size: size_of::<PointPayload>() as u32,
            bbox,
            ..shape(4, 1)
        };

        assert_eq!(
            ShapeGeometryView::PackedPayloads(&[1, 2, 3]).geometry(&bad_size),
            ShapeGeometry::Rect(bbox)
        );
        assert_eq!(
            ShapeGeometryView::PackedPayloads(&[1, 2, 3]).geometry(&bad_offset),
            ShapeGeometry::Rect(bbox)
        );
    }
}
