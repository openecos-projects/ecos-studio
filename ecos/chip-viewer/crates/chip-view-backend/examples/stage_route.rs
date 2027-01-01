//! Exercise the native editor's preview and staging path for Electron's wire E2E.
use anyhow::{bail, ensure, Result};
use chip_view_backend::{BackendSession, QueryRect};

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [source, destination, step] = args.as_slice() else {
        bail!("expected source, staging file and flow step");
    };
    let session = BackendSession::open_replay_snapshot(source)?;
    if step == "unchanged" {
        // Use the same uncompressed encoding as a native route submission.
        session.save_placement_snapshot(session.revision(), destination)?;
        return Ok(());
    }
    let kinds: &[u8] = match step.as_str() {
        "post_floorplan" | "fixed" => &[1], // PDN segment
        "routing" => &[1, 2],               // signal segment and VIA
        _ => bail!("unsupported step"),
    };
    let d = session.summary();
    let grid = session.design_diagnostics()?.manufacturing_grid_dbu.max(1);
    let area = QueryRect {
        ll_x: d.ll_x,
        ll_y: d.ll_y,
        ur_x: d.ur_x,
        ur_y: d.ur_y,
    };
    let shapes = session.query_refs(&area, &[]);
    let mut protected = 0;
    let mut moves = Vec::new();
    for &kind in kinds {
        let revision = session.revision();
        for shape in &shapes.records {
            // Only compact Wire primitives have editable source identities.
            if shape.kind != kind
                || shape.id >> 60 != 1
                || shape.owner_domain != 1
                || shape.wire == u64::MAX
                || session.is_special_route(shape.id)? != (step != "routing")
            {
                continue;
            }
            if step == "fixed" {
                let err = session
                    .apply_route_translation(revision, shape.id, grid, 0)
                    .unwrap_err();
                ensure!(err
                    .to_string()
                    .contains("fixed and cover routes cannot be moved"));
                protected += 1;
                continue;
            }
            let Ok(preview) = session.preview_route_translation(revision, shape.id, grid, 0) else {
                continue;
            };
            ensure!(preview.ll_x == shape.ll_x + grid);
            session.apply_route_translation(revision, shape.id, grid, 0)?;
            moves.push((shape.id, kind, preview));
            break;
        }
        if step == "fixed" {
            ensure!(
                protected > 0 && !session.has_route_changes() && session.revision() == revision
            );
            return Ok(());
        }
        ensure!(
            session.revision() != revision,
            "no movable shape of kind {kind} in {step}"
        );
    }
    session.stage_route_snapshot(session.revision(), destination)?;
    let reopened = BackendSession::open_replay_snapshot(destination)?;
    for (id, kind, preview) in moves {
        let saved = reopened.entity_detail(id);
        ensure!(
            saved.found
                && saved.kind == kind
                && saved.ll_x == preview.ll_x
                && saved.ll_y == preview.ll_y
        );
    }
    Ok(())
}
