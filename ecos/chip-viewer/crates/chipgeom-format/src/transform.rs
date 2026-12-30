//! Integer DBU transforms for the orientation codes in GeometryTransform.h.

use crate::{Point32, Rect32};

/// Canonical name for a snapshot placement orientation.
#[must_use]
pub fn orient_name(orient: u8) -> Option<&'static str> {
    ["R0", "R90", "R180", "R270", "MX", "MY", "MX90", "MY90"]
        .get(usize::from(orient))
        .copied()
}

/// Order both pairs of rectangle coordinates, preserving degenerate rectangles.
#[must_use]
pub fn normalize_rect(rect: Rect32) -> Rect32 {
    Rect32 {
        lx: rect.lx.min(rect.hx),
        ly: rect.ly.min(rect.hy),
        hx: rect.lx.max(rect.hx),
        hy: rect.ly.max(rect.hy),
    }
}

/// Orient a master-local point and translate it by the placement, not the master origin.
#[must_use]
pub fn transform_instance_point(
    p: Point32,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    orient: u8,
) -> Point32 {
    let (px, py) = (i64::from(p.x), i64::from(p.y));
    let (w, h) = (i64::from(width), i64::from(height));
    let (tx, ty) = match orient {
        1 => (h - py, px),
        2 => (w - px, h - py),
        3 => (py, w - px),
        4 => (px, h - py),
        5 => (w - px, py),
        6 => (py, px),
        7 => (h - py, w - px),
        _ => (px, py), // R0 and the C++ default case.
    };
    // Narrow only after translation: a reflected coordinate can exceed i32 en route.
    Point32 {
        x: (tx + i64::from(x)) as i32,
        y: (ty + i64::from(y)) as i32,
    }
}

/// Return the world bounds of a master-local rectangle.
#[must_use]
pub fn transform_instance_rect(
    local: Rect32,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    orient: u8,
) -> Rect32 {
    // Each output axis depends on only one input axis, so opposite corners
    // cover all extrema even when the source rectangle is reversed.
    let transform =
        |px, py| transform_instance_point(Point32 { x: px, y: py }, x, y, width, height, orient);
    let a = transform(local.lx, local.ly);
    let b = transform(local.hx, local.hy);
    normalize_rect(Rect32 {
        lx: a.x,
        ly: a.y,
        hx: b.x,
        hy: b.y,
    })
}

/// Orient a via rectangle about its local origin and translate it to the via anchor.
#[must_use]
pub fn transform_via_rect(local: Rect32, x: i32, y: i32, orient: u8) -> Rect32 {
    transform_instance_rect(local, x, y, 0, 0, orient)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orientation_names_follow_snapshot_codes() {
        assert_eq!(
            (0..=8).filter_map(orient_name).collect::<Vec<_>>(),
            ["R0", "R90", "R180", "R270", "MX", "MY", "MX90", "MY90"]
        );
        assert_eq!(orient_name(u8::MAX), None);
    }

    fn rect(lx: i32, ly: i32, hx: i32, hy: i32) -> Rect32 {
        Rect32 { lx, ly, hx, hy }
    }

    #[test]
    fn all_orientations_match_asymmetric_master_and_via_bounds() {
        let local = rect(7, 11, 2, -3);
        assert_eq!(normalize_rect(local), rect(2, -3, 7, 11));
        let cases = [
            (
                (102, -53),
                rect(102, -53, 107, -39),
                rect(102, -53, 107, -39),
            ),
            (
                (123, -48),
                rect(109, -48, 123, -43),
                rect(89, -48, 103, -43),
            ),
            ((128, -27), rect(123, -41, 128, -27), rect(93, -61, 98, -47)),
            ((97, -22), rect(97, -27, 111, -22), rect(97, -57, 111, -52)),
            (
                (102, -27),
                rect(102, -41, 107, -27),
                rect(102, -61, 107, -47),
            ),
            ((128, -53), rect(123, -53, 128, -39), rect(93, -53, 98, -39)),
            ((97, -48), rect(97, -48, 111, -43), rect(97, -48, 111, -43)),
            (
                (123, -22),
                rect(109, -27, 123, -22),
                rect(89, -57, 103, -52),
            ),
        ];
        for (orient, ((x, y), instance, via)) in (0..=7).zip(cases) {
            let point = Point32 { x: 2, y: -3 };
            assert_eq!(
                transform_instance_point(point, 100, -50, 30, 20, orient),
                Point32 { x, y },
                "orient {orient}"
            );
            assert_eq!(
                transform_instance_rect(local, 100, -50, 30, 20, orient),
                instance,
                "orient {orient}"
            );
            assert_eq!(
                transform_via_rect(local, 100, -50, orient),
                via,
                "orient {orient}"
            );
        }
    }

    #[test]
    fn reflection_can_exceed_i32_before_placement() {
        let p = Point32 {
            x: i32::MIN,
            y: -10,
        };
        assert_eq!(
            transform_instance_point(p, i32::MIN, -10, 9, i32::MAX, 2),
            Point32 { x: 9, y: i32::MAX }
        );
        assert_eq!(transform_instance_point(p, 0, 0, 9, 10, 255), p);
    }
}
