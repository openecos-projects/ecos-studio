use super::*;
use crate::macro_staging::MacroPlacementView;
use chip_view_backend::macro_plan::{
    plan_macro_tool, MacroAlignEdge, MacroBounds, MacroEdge, MacroFacing, MacroGrid, MacroPlanItem,
    MacroPlanKind, MacroToolInput, MacroTurn,
};

pub(super) fn plan(
    op: &MacroOp,
    views: &[MacroPlacementView],
    bounds: MacroOpBounds,
    snap: Option<GridSnap>,
) -> MacroOpPlan {
    let mut request = MacroToolInput {
        kind: MacroPlanKind::CenterOnDie,
        core: native_bounds(bounds.core),
        die: native_bounds(bounds.die),
        grid: native_grid(snap),
        edge: MacroEdge::Top,
        align_edge: MacroAlignEdge::Min,
        use_die: false,
        per_item: false,
        use_y: false,
        right_corner: false,
        first_selected: false,
        gap_x: 0,
        gap_y: 0,
        fixed_gap: false,
        turn: MacroTurn::CounterClockwise,
        keep_relative: false,
        rows: 0,
        columns: 0,
    };
    match op {
        MacroOp::CenterOnDie => {}
        MacroOp::Shift {
            direction,
            distance_dbu,
            per_item,
        } => {
            request.kind = MacroPlanKind::Shift;
            request.per_item = *per_item;
            request.edge = match direction {
                ShiftDirection::Up => MacroEdge::Top,
                ShiftDirection::Down => MacroEdge::Bottom,
                ShiftDirection::Left => MacroEdge::Left,
                ShiftDirection::Right => MacroEdge::Right,
            };
            request.gap_x = *distance_dbu;
        }
        MacroOp::ShiftToBoundary {
            edge,
            target,
            per_item,
        }
        | MacroOp::SpaceToBoundary {
            edge,
            target,
            per_item,
            ..
        } => {
            request.kind = MacroPlanKind::Boundary;
            request.edge = match edge {
                BoundaryEdge::Top => MacroEdge::Top,
                BoundaryEdge::Right => MacroEdge::Right,
                BoundaryEdge::Bottom => MacroEdge::Bottom,
                BoundaryEdge::Left => MacroEdge::Left,
            };
            request.use_die = *target == BoundaryTarget::Die;
            request.per_item = *per_item;
            if let MacroOp::SpaceToBoundary { gap_dbu, .. } = op {
                request.gap_x = *gap_dbu;
            }
        }
        MacroOp::Align {
            axis,
            edge,
            reference,
        } => {
            request.kind = MacroPlanKind::Align;
            request.use_y = *axis == AlignAxis::Y;
            request.align_edge = match edge {
                AlignEdge::Min => MacroAlignEdge::Min,
                AlignEdge::Center => MacroAlignEdge::Center,
                AlignEdge::Max => MacroAlignEdge::Max,
            };
            request.first_selected = *reference == AlignReference::FirstSelected;
        }
        #[cfg(test)]
        MacroOp::AlignLeft => {
            request.kind = MacroPlanKind::Align;
        }
        MacroOp::AlignCorner {
            corner,
            gap_x_dbu,
            gap_y_dbu,
        } => {
            request.kind = MacroPlanKind::AlignCorner;
            request.edge = match corner {
                Corner::TopLeft | Corner::TopRight => MacroEdge::Top,
                Corner::BottomLeft | Corner::BottomRight => MacroEdge::Bottom,
            };
            request.right_corner = matches!(corner, Corner::TopRight | Corner::BottomRight);
            request.gap_x = *gap_x_dbu;
            request.gap_y = *gap_y_dbu;
        }
        MacroOp::SpaceFromCenter {
            axis,
            target,
            gap_dbu,
        } => {
            request.kind = MacroPlanKind::SpaceFromCenter;
            request.use_y = *axis == AlignAxis::Y;
            request.use_die = *target == BoundaryTarget::Die;
            request.gap_x = *gap_dbu;
        }
        MacroOp::Distribute { axis, gap_dbu } => {
            request.kind = MacroPlanKind::Distribute;
            request.use_y = *axis == AlignAxis::Y;
            request.fixed_gap = gap_dbu.is_some();
            request.gap_x = gap_dbu.unwrap_or_default();
        }
        MacroOp::Transform {
            transform,
            keep_relative,
        } => {
            request.kind = MacroPlanKind::Transform;
            request.turn = match transform {
                MacroTransform::RotateCounterClockwise => MacroTurn::CounterClockwise,
                MacroTransform::RotateClockwise => MacroTurn::Clockwise,
                MacroTransform::Rotate180 => MacroTurn::HalfTurn,
                MacroTransform::FlipHorizontal => MacroTurn::FlipHorizontal,
                MacroTransform::FlipVertical => MacroTurn::FlipVertical,
            };
            request.keep_relative = *keep_relative;
        }
        #[cfg(test)]
        MacroOp::Rotate90 => request.kind = MacroPlanKind::Transform,
        MacroOp::Swap => request.kind = MacroPlanKind::Swap,
        MacroOp::Pack { direction, gap_dbu } => {
            request.kind = MacroPlanKind::Pack;
            request.edge = match direction {
                PackDirection::Left => MacroEdge::Left,
                PackDirection::Right => MacroEdge::Right,
                PackDirection::Bottom => MacroEdge::Bottom,
                PackDirection::Top => MacroEdge::Top,
            };
            request.gap_x = *gap_dbu;
        }
        MacroOp::Refine { gap_dbu } => {
            request.kind = MacroPlanKind::Refine;
            request.gap_x = *gap_dbu;
        }
        MacroOp::Array {
            rows,
            columns,
            gap_x_dbu,
            gap_y_dbu,
        } => {
            request.kind = MacroPlanKind::Array;
            request.rows = *rows;
            request.columns = *columns;
            request.gap_x = *gap_x_dbu;
            request.gap_y = *gap_y_dbu;
        }
        MacroOp::SetPlacementStatus { status } => return set_status_op(views, *status),
        #[cfg(test)]
        MacroOp::SpaceBetween { axis, gap_dbu } => {
            return space_between_op(views, bounds.core, *axis, *gap_dbu);
        }
    }
    let items: Vec<_> = views
        .iter()
        .map(|view| MacroPlanItem {
            rect: coordinates(view.bbox),
            staged: view.staged,
            facing: native_facing(view.orient),
            symmetry_x: view.symmetry.x,
            symmetry_y: view.symmetry.y,
            symmetry_r90: view.symmetry.r90,
        })
        .collect();
    let plan = plan_macro_tool(&request, &items);
    MacroOpPlan {
        moves: plan
            .targets
            .into_iter()
            .map(|target| {
                let [lx, ly, hx, hy] = target.rect;
                let mut moved = macro_move(&views[target.item], Rect32 { lx, ly, hx, hy }, None);
                moved.orient = viewer_facing(target.facing);
                moved
            })
            .collect(),
        skipped: plan
            .skipped
            .into_iter()
            .map(|skip| {
                let name = if skip.has_item {
                    views[skip.item].name.clone()
                } else {
                    "selection".into()
                };
                (name, skip.reason)
            })
            .collect(),
    }
}

fn native_facing(orient: MacroOrientation) -> MacroFacing {
    match orient {
        MacroOrientation::R0 => MacroFacing::R0,
        MacroOrientation::R90 => MacroFacing::R90,
        MacroOrientation::R180 => MacroFacing::R180,
        MacroOrientation::R270 => MacroFacing::R270,
        MacroOrientation::My => MacroFacing::My,
        MacroOrientation::Mx => MacroFacing::Mx,
        MacroOrientation::Mx90 => MacroFacing::Mx90,
        MacroOrientation::My90 => MacroFacing::My90,
    }
}

fn viewer_facing(facing: MacroFacing) -> MacroOrientation {
    match facing {
        MacroFacing::R0 => MacroOrientation::R0,
        MacroFacing::R90 => MacroOrientation::R90,
        MacroFacing::R180 => MacroOrientation::R180,
        MacroFacing::R270 => MacroOrientation::R270,
        MacroFacing::My => MacroOrientation::My,
        MacroFacing::Mx => MacroOrientation::Mx,
        MacroFacing::Mx90 => MacroOrientation::Mx90,
        MacroFacing::My90 => MacroOrientation::My90,
        _ => unreachable!("CXX planner returned an unknown orientation"),
    }
}

pub(crate) fn coordinates(rect: Rect32) -> [i32; 4] {
    [rect.lx, rect.ly, rect.hx, rect.hy]
}

pub(crate) fn native_bounds(bounds: Option<Rect32>) -> MacroBounds {
    bounds.map_or_else(MacroBounds::default, |rect| MacroBounds {
        present: true,
        rect: coordinates(rect),
    })
}

pub(crate) fn native_grid(snap: Option<GridSnap>) -> MacroGrid {
    snap.map_or_else(MacroGrid::default, |grid| MacroGrid {
        origin_x: grid.origin_x,
        origin_y: grid.origin_y,
        step_x: grid.step_x,
        step_y: grid.step_y,
    })
}
