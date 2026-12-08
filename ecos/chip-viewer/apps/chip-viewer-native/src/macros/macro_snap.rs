use chipgeom_format::Rect32;
use chipgeom_reader::SiteMetadata;

use crate::macro_ops::GridSnap;
use crate::macro_toolbar::{microns_to_dbu, MacroToolboxPreferences};

pub(crate) fn grid_snap(
    preferences: &MacroToolboxPreferences,
    sites: &[SiteMetadata],
    core: Option<Rect32>,
    dbu_per_micron: u32,
) -> Option<GridSnap> {
    if !preferences.snap_enabled {
        return None;
    }
    let site = preferences
        .snap_to_site
        .then(|| {
            let usable =
                |site: &&SiteMetadata| !site.is_overlap && site.width > 0 && site.height > 0;
            sites
                .iter()
                .filter(usable)
                .find(|site| site.site_class.eq_ignore_ascii_case("core"))
                .or_else(|| sites.iter().find(usable))
        })
        .flatten();
    let (step_x, step_y) = site.map_or_else(
        || {
            (
                microns_to_dbu(preferences.snap_x_um, dbu_per_micron),
                microns_to_dbu(preferences.snap_y_um, dbu_per_micron),
            )
        },
        |site| (i64::from(site.width), i64::from(site.height)),
    );
    let (origin_x, origin_y) = core.map_or((0, 0), |core| (core.lx, core.ly));
    Some(GridSnap {
        origin_x,
        origin_y,
        step_x,
        step_y,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn site_grid_uses_rectangular_core_site_and_core_origin_with_manual_fallback() {
        let preferences = MacroToolboxPreferences {
            snap_enabled: true,
            snap_to_site: true,
            snap_x_um: 0.01,
            snap_y_um: 0.02,
            ..Default::default()
        };
        let core = Rect32 {
            lx: -7,
            ly: 13,
            hx: 100,
            hy: 100,
        };
        let rect = Rect32 {
            lx: 5,
            ly: 28,
            hx: 10,
            hy: 34,
        };
        let zero = SiteMetadata::default();
        let site = SiteMetadata {
            width: 7,
            height: 11,
            site_class: "CORE".into(),
            ..Default::default()
        };
        let grid = grid_snap(&preferences, &[zero.clone(), site], Some(core), 1000).unwrap();
        assert_eq!(
            grid.snap_rect(rect),
            Rect32 {
                lx: 7,
                ly: 24,
                hx: 12,
                hy: 30
            }
        );
        let edge = Rect32 {
            lx: 95,
            ly: 94,
            hx: 100,
            hy: 100,
        };
        assert_eq!(
            grid.snap_rect_within(edge, core),
            Some(Rect32 {
                lx: 91,
                ly: 90,
                hx: 96,
                hy: 96
            })
        );
        for sites in [vec![], vec![zero]] {
            let grid = grid_snap(&preferences, &sites, None, 1000).unwrap();
            assert_eq!(
                (grid.origin_x, grid.origin_y, grid.step_x, grid.step_y),
                (0, 0, 10, 20)
            );
        }
    }
}

/// Coordinates are doubled so half-DBU centers never round to a false alignment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Alignment {
    pub offset: i64,
    pub target: Rect32,
    pub anchor: i64,
    pub index: usize,
}

fn axes(lo: i32, hi: i32) -> [i64; 3] {
    let (lo, hi) = (i64::from(lo), i64::from(hi));
    [2 * lo, lo + hi, 2 * hi]
}

pub(crate) fn alignments(
    raw: Rect32,
    targets: impl Iterator<Item = Rect32>,
    tolerance: f64,
) -> [Option<Alignment>; 2] {
    let mut result: [Option<Alignment>; 2] = [None, None];
    for target in targets {
        for (axis, (a, b)) in [
            (axes(raw.lx, raw.hx), axes(target.lx, target.hx)),
            (axes(raw.ly, raw.hy), axes(target.ly, target.hy)),
        ]
        .into_iter()
        .enumerate()
        {
            let separation = if axis == 0 {
                (i64::from(target.ly) - i64::from(raw.hy))
                    .max(i64::from(raw.ly) - i64::from(target.hy))
            } else {
                (i64::from(target.lx) - i64::from(raw.hx))
                    .max(i64::from(raw.lx) - i64::from(target.hx))
            };
            if separation as f64 > 20. * tolerance {
                continue;
            }
            for (index, source) in a.into_iter().enumerate() {
                for (j, anchor) in b.into_iter().enumerate() {
                    if (index == 1) != (j == 1) {
                        continue;
                    }
                    let diff = anchor - source;
                    if diff % 2 != 0 {
                        continue;
                    }
                    let offset = diff / 2;
                    if offset.abs() as f64 <= tolerance
                        && result[axis].is_none_or(|prior| offset.abs() < prior.offset.abs())
                    {
                        result[axis] = Some(Alignment {
                            offset,
                            target,
                            anchor,
                            index,
                        });
                    }
                }
            }
        }
    }
    result
}

impl Alignment {
    pub(crate) fn span(self, axis: usize, moved: Rect32) -> Option<([f64; 2], [f64; 2])> {
        let c = self.anchor as f64 / 2.;
        let t = self.target;
        if axis == 0 {
            (axes(moved.lx, moved.hx)[self.index] == self.anchor).then_some((
                [c, f64::from(t.ly.min(moved.ly))],
                [c, f64::from(t.hy.max(moved.hy))],
            ))
        } else {
            (axes(moved.ly, moved.hy)[self.index] == self.anchor).then_some((
                [f64::from(t.lx.min(moved.lx)), c],
                [f64::from(t.hx.max(moved.hx)), c],
            ))
        }
    }
}

#[cfg(test)]
mod smart_tests {
    use super::*;
    #[test]
    fn edges_and_centers_snap_independently_at_pixel_tolerance() {
        let raw = Rect32 {
            lx: 10,
            ly: 10,
            hx: 30,
            hy: 30,
        };
        for (low, high, index, anchor) in [(12, 56, 0, 12), (-12, 54, 1, 21), (-12, 32, 2, 32)] {
            let target = Rect32 {
                lx: low,
                ly: low,
                hx: high,
                hy: high,
            };
            let guides = alignments(raw, std::iter::once(target), 2.);
            let shift = if index == 1 { 1 } else { 2 };
            let moved = Rect32 {
                lx: 10 + shift,
                ly: 10 + shift,
                hx: 30 + shift,
                hy: 30 + shift,
            };
            for (axis, g) in guides.into_iter().enumerate() {
                let g = g.unwrap();
                assert_eq!(
                    (g.index, g.offset, g.anchor),
                    (index, i64::from(shift), 2 * i64::from(anchor))
                );
                let (min, max) = (f64::from(low.min(moved.lx)), f64::from(high.max(moved.hx)));
                let c = f64::from(anchor);
                assert_eq!(
                    g.span(axis, moved),
                    Some(if axis == 0 {
                        ([c, min], [c, max])
                    } else {
                        ([min, c], [max, c])
                    })
                );
            }
            assert_eq!(alignments(raw, std::iter::once(target), 0.5), [None, None]);
        }
    }
}
