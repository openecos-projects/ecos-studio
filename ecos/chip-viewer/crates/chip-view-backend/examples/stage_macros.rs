//! Drive native macro edits and load the saved origins supplied on viewer reopen.
use anyhow::{bail, ensure, Result};
use chip_view_backend::{
    read_macro_staging_manifest, BackendSession, PlacementChange, QueryRect, SavedMacroOrigin,
};
use serde_json::json;

// DesignPlacementStatus::kFixed from NetlistComponents.h.
const FIXED: u8 = 2;

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [source, staging, action] = args.as_slice() else {
        bail!("expected source, saved origins and action")
    };
    let session = BackendSession::open_replay_snapshot(source)?;
    let scale = session.summary().dbu_per_micron;
    let manifest = || read_macro_staging_manifest(staging.as_ref());
    let targets = [
        ("u_sram_0", 5000, 18000, "R0"),
        ("u_sram_1", 24000, 30000, "MY"),
    ];
    match action.as_str() {
        "move" => {
            ensure!(manifest()?.saved_macros_microns.is_empty());
            for (name, x, y, orientation) in targets {
                let instance = session.placement_instance(name)?.expect("missing macro");
                ensure!(instance.is_macro && instance.width == 4000 && instance.height == 8000);
                let changes = [PlacementChange {
                    name: name.into(),
                    orientation: orientation.into(),
                    status: FIXED,
                    status_only: false,
                    bounds: QueryRect {
                        ll_x: x,
                        ll_y: y,
                        ur_x: x + 4000,
                        ur_y: y + 8000,
                    },
                }];
                session.validate_placements(session.revision(), &changes)?;
                session.apply_placements(session.revision(), &changes)?;
            }
        }
        "reload" => {
            let saved = manifest()?.saved_macros_microns;
            ensure!(saved.len() == targets.len());
            let origins = saved
                .into_iter()
                .map(|entry| SavedMacroOrigin {
                    name: entry.instance,
                    orientation: entry.orientation,
                    x: entry.x,
                    y: entry.y,
                    in_microns: true,
                })
                .collect::<Vec<_>>();
            session.initialize_saved_macro_origins(&origins, 0)?;
        }
        "published" => {} // Only read the resumed step's EDB, without saved origins.
        _ => bail!("expected move, reload or published"),
    }
    let mut macros = session.placement_macros()?;
    macros.sort_by(|a, b| a.name.cmp(&b.name));
    ensure!(macros.len() == targets.len());
    ensure!(
        macros.iter().all(|m| m.status == FIXED),
        "expected FIXED macros"
    );
    let placements = macros
        .into_iter()
        .map(|m| {
            json!({
                "name": m.name,
                "x_dbu": m.bounds.ll_x,
                "y_dbu": m.bounds.ll_y,
                "orient": m.orientation,
                "status": "fixed",
            })
        })
        .collect::<Vec<_>>();
    println!(
        "{}",
        json!({"native_dbu_per_micron": scale, "native_placements": placements})
    );
    Ok(())
}
