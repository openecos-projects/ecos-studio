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
