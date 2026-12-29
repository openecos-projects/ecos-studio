use anyhow::{bail, Context, Result};
use chipgeom_format::{Point32, Rect32};

pub(crate) fn normalize_rect(r: Rect32) -> Rect32 {
    Rect32 {
        lx: r.lx.min(r.hx),
        ly: r.ly.min(r.hy),
        hx: r.lx.max(r.hx),
        hy: r.ly.max(r.hy),
    }
}

pub(crate) fn transform_instance_point(
    p: Point32,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    orient: u8,
) -> Result<Point32> {
    let (a, b) = (i64::from(p.x), i64::from(p.y));
    let (w, h) = (i64::from(width), i64::from(height));

    let (tx, ty) = match orient {
        0 => (a, b),
        1 => (h - b, a),
        2 => (w - a, h - b),
        3 => (b, w - a),
        4 => (a, h - b),
        5 => (w - a, b),
        6 => (b, a),
        7 => (h - b, w - a),
        _ => bail!("invalid placement orientation {orient}"),
    };

    Ok(Point32 {
        x: i32::try_from(tx + i64::from(x)).context("transformed x coordinate overflows i32")?,
        y: i32::try_from(ty + i64::from(y)).context("transformed y coordinate overflows i32")?,
    })
}

pub(crate) fn transform_instance_rect(
    local: Rect32,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    orient: u8,
) -> Result<Rect32> {
    let r = normalize_rect(local);
    let mut result = Rect32 {
        lx: i32::MAX,
        ly: i32::MAX,
        hx: i32::MIN,
        hy: i32::MIN,
    };

    for (px, py) in [(r.lx, r.ly), (r.lx, r.hy), (r.hx, r.ly), (r.hx, r.hy)] {
        let p = transform_instance_point(Point32 { x: px, y: py }, x, y, width, height, orient)?;
        result.lx = result.lx.min(p.x);
        result.ly = result.ly.min(p.y);
        result.hx = result.hx.max(p.x);
        result.hy = result.hy.max(p.y);
    }

    Ok(normalize_rect(result))
}

pub(crate) fn transform_via_rect(r: Rect32, x: i32, y: i32, orient: u8) -> Result<Rect32> {
    transform_instance_rect(r, x, y, 0, 0, orient)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_eight_orientations_match_cpp_geometry_transform() {
        let local = Rect32 {
            lx: 10,
            ly: 20,
            hx: 30,
            hy: 50,
        };
        let (x, y, w, h) = (100, 200, 80, 120);
        let expected = [
            // 0: R0: (a, b)
            Rect32 {
                lx: 110,
                ly: 220,
                hx: 130,
                hy: 250,
            },
            // 1: R90: (h - b, a)
            Rect32 {
                lx: 170,
                ly: 210,
                hx: 200,
                hy: 230,
            },
            // 2: R180: (w - a, h - b)
            Rect32 {
                lx: 150,
                ly: 270,
                hx: 170,
                hy: 300,
            },
            // 3: R270: (b, w - a)
            Rect32 {
                lx: 120,
                ly: 250,
                hx: 150,
                hy: 270,
            },
            // 4: MX: (a, h - b)
            Rect32 {
                lx: 110,
                ly: 270,
                hx: 130,
                hy: 300,
            },
            // 5: MY: (w - a, b)
            Rect32 {
                lx: 150,
                ly: 220,
                hx: 170,
                hy: 250,
            },
            // 6: MX90: (b, a)
            Rect32 {
                lx: 120,
                ly: 210,
                hx: 150,
                hy: 230,
            },
            // 7: MY90: (h - b, w - a)
            Rect32 {
                lx: 170,
                ly: 250,
                hx: 200,
                hy: 270,
            },
        ];

        for (orient, want) in expected.into_iter().enumerate() {
            assert_eq!(
                transform_instance_rect(local, x, y, w, h, orient as u8).unwrap(),
                want,
                "orient {orient}"
            );
            // Reversed corners normalize identically
            let reversed = Rect32 {
                lx: local.hx,
                ly: local.hy,
                hx: local.lx,
                hy: local.ly,
            };
            assert_eq!(
                transform_instance_rect(reversed, x, y, w, h, orient as u8).unwrap(),
                want,
                "reversed orient {orient}"
            );
        }

        assert!(transform_instance_rect(local, x, y, w, h, 8).is_err());
    }

    #[test]
    fn negative_coordinates_origin_preservation_and_overflow_rejection() {
        // Zero-origin corner must not be lost.
        let origin_rect = Rect32 {
            lx: 0,
            ly: 0,
            hx: 10,
            hy: 20,
        };
        assert_eq!(
            transform_instance_rect(origin_rect, 0, 0, 10, 20, 0).unwrap(),
            origin_rect
        );

        // Negative via rect around negative coordinate
        let via = Rect32 {
            lx: -5,
            ly: -10,
            hx: 5,
            hy: 10,
        };
        assert_eq!(
            transform_via_rect(via, -100, -200, 1).unwrap(),
            Rect32 {
                lx: -110,
                ly: -205,
                hx: -90,
                hy: -195,
            }
        );

        // Overflow rejected cleanly
        let huge = Rect32 {
            lx: 100,
            ly: 0,
            hx: 200,
            hy: 10,
        };
        assert!(transform_instance_rect(huge, i32::MAX, 0, 0, 0, 0).is_err());
        assert!(transform_instance_rect(huge, i32::MIN, 0, 0, 0, 2).is_err());
    }
}
