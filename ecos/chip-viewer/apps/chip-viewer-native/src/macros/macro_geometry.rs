use anyhow::{ensure, Context, Result};
use chip_view_backend::{resolve_design_authority, QueryRect};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
struct Area {
    lx: f64,
    ly: f64,
    hx: f64,
    hy: f64,
}

#[derive(Serialize)]
struct Macro {
    instance: String,
    orientation: String,
    width: f64,
    height: f64,
    x: f64,
    y: f64,
    placed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MacroGeometry {
    inventory: Vec<Macro>,
    dbu_per_micron: u32,
    die_area: Area,
    core_area: Option<Area>,
}

pub(super) fn dump(path: &Path) -> Result<()> {
    let design = resolve_design_authority(path)?
        .filter(|design| design.companion.is_none())
        .context("expected an ECCDB design file or directory")?;
    let session = design.authority.open()?;
    let dbu_per_micron = session.summary().dbu_per_micron;
    let area = session.placement_area()?;
    ensure!(
        dbu_per_micron > 0 && area.has_die,
        "missing ECCDB scale or die bounds"
    );
    let scale = f64::from(dbu_per_micron);
    let microns = |rect: QueryRect| Area {
        lx: f64::from(rect.ll_x) / scale,
        ly: f64::from(rect.ll_y) / scale,
        hx: f64::from(rect.ur_x) / scale,
        hy: f64::from(rect.ur_y) / scale,
    };

    let inventory = session
        .placement_macros()?
        .into_iter()
        .map(|item| {
            let placed = item.status != 0;
            // Match DEF staging: use unrotated master sizes and ignore unplaced origins.
            Macro {
                instance: item.name,
                orientation: if placed {
                    item.orientation
                } else {
                    "R0".into()
                },
                width: f64::from(item.width) / scale,
                height: f64::from(item.height) / scale,
                x: if placed {
                    f64::from(item.bounds.ll_x) / scale
                } else {
                    0.0
                },
                y: if placed {
                    f64::from(item.bounds.ll_y) / scale
                } else {
                    0.0
                },
                placed,
            }
        })
        .collect();
    let geometry = MacroGeometry {
        inventory,
        dbu_per_micron,
        die_area: microns(area.die),
        core_area: area.has_core.then(|| microns(area.core)),
    };
    println!("{}", serde_json::to_string(&geometry)?);
    Ok(())
}
