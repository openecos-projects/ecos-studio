#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    enum MacroPlanKind {
        Shift,
        Boundary,
        CenterOnDie,
        Align,
        AlignCorner,
        SpaceFromCenter,
        Distribute,
        Transform,
        Swap,
        Pack,
        Refine,
        Array,
    }

    enum MacroEdge {
        Top,
        Right,
        Bottom,
        Left,
    }

    enum MacroAlignEdge {
        Min,
        Center,
        Max,
    }

    enum MacroTurn {
        CounterClockwise,
        Clockwise,
        HalfTurn,
        FlipHorizontal,
        FlipVertical,
    }

    enum MacroFacing {
        R0,
        R90,
        R180,
        R270,
        My,
        Mx,
        Mx90,
        My90,
    }

    #[derive(Default)]
    struct MacroBounds {
        present: bool,
        rect: [i32; 4],
    }

    #[derive(Default)]
    struct MacroGrid {
        origin_x: i32,
        origin_y: i32,
        step_x: i64,
        step_y: i64,
    }

    struct MacroToolInput {
        kind: MacroPlanKind,
        core: MacroBounds,
        die: MacroBounds,
        grid: MacroGrid,
        edge: MacroEdge,
        align_edge: MacroAlignEdge,
        use_die: bool,
        per_item: bool,
        use_y: bool,
        right_corner: bool,
        first_selected: bool,
        gap_x: i64,
        gap_y: i64,
        fixed_gap: bool,
        turn: MacroTurn,
        keep_relative: bool,
        rows: usize,
        columns: usize,
    }

    struct MacroPlanItem {
        rect: [i32; 4],
        staged: bool,
        facing: MacroFacing,
        symmetry_x: bool,
        symmetry_y: bool,
        symmetry_r90: bool,
    }

    struct MacroTargetRect {
        item: usize,
        rect: [i32; 4],
        facing: MacroFacing,
    }

    struct MacroPlanSkip {
        has_item: bool,
        item: usize,
        reason: String,
    }

    struct MacroToolPlan {
        targets: Vec<MacroTargetRect>,
        skipped: Vec<MacroPlanSkip>,
    }

    enum MacroDragState {
        Valid,
        OutsideCore,
        CoordinateOverflow,
    }

    struct MacroDragRect {
        rect: [i32; 4],
    }

    struct MacroDragPreview {
        state: MacroDragState,
        rects: Vec<MacroDragRect>,
    }

    struct MacroStageSize {
        width: i64,
        height: i64,
        quarter_turned: bool,
    }

    unsafe extern "C++" {
        include!("macro_plan.h");
        fn macro_staging_slots(die: &[i32; 4], items: &[MacroStageSize]) -> Vec<MacroDragRect>;
        fn macro_saved_rect(x: i32, y: i32, width: i64, height: i64) -> MacroBounds;
        fn stdcell_staging_rect(die: &[i32; 4], area: i64) -> MacroDragRect;
        fn preview_macro_drag(
            items: &[MacroDragRect],
            group: &MacroBounds,
            core: &MacroBounds,
            grid: &MacroGrid,
            dx: i32,
            dy: i32,
            contains_staged: bool,
        ) -> MacroDragPreview;
        fn plan_macro_tool(input: &MacroToolInput, items: &[MacroPlanItem]) -> MacroToolPlan;
    }
}

pub use ffi::{
    macro_saved_rect, macro_staging_slots, plan_macro_tool, preview_macro_drag,
    stdcell_staging_rect, MacroAlignEdge, MacroBounds, MacroDragRect, MacroDragState, MacroEdge,
    MacroFacing, MacroGrid, MacroPlanItem, MacroPlanKind, MacroStageSize, MacroToolInput,
    MacroTurn,
};
