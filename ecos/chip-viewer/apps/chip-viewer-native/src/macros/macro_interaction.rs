//! Multi-selection, marquee, and group-drag state for macro placement.

use std::{collections::BTreeSet, sync::Arc};

use chip_model::{Point32, Rect32};
use chip_view_backend::macro_plan::{
    preview_macro_drag, MacroBounds, MacroDragRect, MacroDragState,
};

use crate::macro_ops::native_macro_plan::{coordinates, native_bounds, native_grid};
use crate::macro_ops::{GridSnap, PlannedMacroMove};
use crate::macro_staging::{MacroPlacementView, MacroSelection, MacroTarget};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SelectionMode {
    Replace,
    Add,
    Toggle,
}

impl SelectionMode {
    pub(crate) fn for_click(shift: bool, command_or_ctrl: bool) -> Self {
        if shift || command_or_ctrl {
            Self::Toggle
        } else {
            Self::Replace
        }
    }

    pub(crate) fn for_marquee(shift: bool, command_or_ctrl: bool) -> Self {
        if command_or_ctrl {
            Self::Toggle
        } else if shift {
            Self::Add
        } else {
            Self::Replace
        }
    }
}

pub(crate) fn apply_selection(
    selection: &mut MacroSelection,
    hits: impl IntoIterator<Item = MacroTarget>,
    mode: SelectionMode,
) {
    let hits = hits.into_iter().collect::<BTreeSet<_>>();
    match mode {
        SelectionMode::Replace => selection.replace(hits),
        SelectionMode::Add => selection.extend(hits),
        SelectionMode::Toggle => {
            for target in hits {
                selection.toggle(target);
            }
        }
    }
}

pub(crate) struct MacroMarquee {
    start: Point32,
    current: Point32,
    pub mode: SelectionMode,
}

impl MacroMarquee {
    pub(crate) fn new(start: Point32, mode: SelectionMode) -> Self {
        Self {
            start,
            current: start,
            mode,
        }
    }

    pub(crate) fn update(&mut self, current: Point32) {
        self.current = current;
    }

    pub(crate) fn rect(&self) -> Rect32 {
        Rect32 {
            lx: self.start.x.min(self.current.x),
            ly: self.start.y.min(self.current.y),
            hx: self.start.x.max(self.current.x),
            hy: self.start.y.max(self.current.y),
        }
    }
}

pub(crate) struct MacroGroupDrag {
    originals: Vec<MacroDragRect>,
    group: MacroBounds,
    preview: Vec<PlannedMacroMove>,
    contains_staged: bool,
    valid: bool,
    error: Option<String>,
    native_source: Option<(Arc<chip_view_backend::BackendSession>, u64)>,
    last_delta: Option<(i32, i32)>,
}

impl MacroGroupDrag {
    pub(crate) fn new(originals: Vec<MacroPlacementView>) -> Self {
        let contains_staged = originals.iter().any(|view| view.staged);
        let preview = originals
            .iter()
            .map(|view| PlannedMacroMove {
                name: view.name.clone(),
                orient: view.orient,
                rect: view.bbox,
                staged: false,
                placement_status: None,
            })
            .collect();
        let group = native_bounds(placement_bounds(&originals));
        let originals = originals
            .iter()
            .map(|view| MacroDragRect {
                rect: coordinates(view.bbox),
            })
            .collect();
        Self {
            guides: [None, None],
            originals,
            group,
            preview,
            contains_staged,
            valid: false,
            error: None,
            native_source: None,
            last_delta: None,
        }
    }

    pub(crate) fn bind_native_source(&mut self, session: Arc<chip_view_backend::BackendSession>) {
        let revision = session.revision();
        self.native_source = Some((session, revision));
    }

    pub(crate) fn native_revision(
        &self,
        current: &Arc<chip_view_backend::BackendSession>,
    ) -> Result<u64, &'static str> {
        let Some((session, revision)) = &self.native_source else {
            return Err("layout changed since the edit began");
        };
        if !Arc::ptr_eq(session, current) || current.revision() != *revision {
            return Err("layout changed since the edit began");
        }
        Ok(*revision)
    }

    pub(crate) fn needs_native_preview(&mut self, dx: i32, dy: i32) -> bool {
        self.last_delta.replace((dx, dy)) != Some((dx, dy))
    }

    pub(crate) fn reject(&mut self, reason: String) {
        self.valid = false;
        self.error = Some(format!("Placement rejected: {reason}"));
    }

    pub(crate) fn bounds(&self) -> Option<Rect32> {
        self.preview.iter().map(|p| p.rect).reduce(|mut a, b| {
            a.include(b);
            a
        })
    }

    pub(crate) fn update_guided(
        &mut self,
        delta: (i32, i32),
        core: Option<Rect32>,
        snap: Option<GridSnap>,
        targets: impl Iterator<Item = Rect32>,
        tolerance: Option<f64>,
    ) {
        let result = preview_macro_drag(
            &self.originals,
            &self.group,
            &native_bounds(core),
            &native_grid(snap),
            dx,
            dy,
            self.contains_staged,
        );
        self.valid = result.state == MacroDragState::Valid;
        self.error = match result.state {
            MacroDragState::Valid => None,
            MacroDragState::OutsideCore => Some("group move must finish inside the core".into()),
            MacroDragState::CoordinateOverflow => {
                Some("group move exceeds the supported coordinate range".into())
            }
            _ => unreachable!("CXX planner returned an unknown drag state"),
        };
        for (preview, result) in self.preview.iter_mut().zip(result.rects) {
            let [lx, ly, hx, hy] = result.rect;
            preview.rect = Rect32 { lx, ly, hx, hy };
        }
    }

    #[cfg(test)]
    pub(crate) fn update(&mut self, dx: i32, dy: i32, core: Option<Rect32>) {
        self.update_with_snap(dx, dy, core, None);
    }

    pub(crate) fn preview(&self) -> &[PlannedMacroMove] {
        &self.preview
    }

    pub(crate) fn valid(&self) -> bool {
        self.valid
    }

    pub(crate) fn error(&self) -> Option<&str> {
        self.error.as_deref()
    }

    pub(crate) fn planned_moves(&self) -> Vec<PlannedMacroMove> {
        self.preview.clone()
    }
}

pub(crate) enum MacroCanvasInteraction {
    Marquee(MacroMarquee),
    GroupDrag(MacroGroupDrag),
}

fn placement_bounds(views: &[MacroPlacementView]) -> Option<Rect32> {
    views
        .iter()
        .map(|view| view.bbox)
        .reduce(|mut bounds, rect| {
            bounds.include(rect);
            bounds
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::macro_orient::{MacroOrientation, MasterSymmetry};

    fn target(name: &str) -> MacroTarget {
        MacroTarget::Placed(name.to_string())
    }

    fn view(name: &str, bbox: Rect32, staged: bool) -> MacroPlacementView {
        MacroPlacementView {
            name: name.to_string(),
            orient: MacroOrientation::R0,
            bbox,
            symmetry: MasterSymmetry::parse("X,Y,R90"),
            staged,
        }
    }

    fn rect(lx: i32, ly: i32, hx: i32, hy: i32) -> Rect32 {
        Rect32 { lx, ly, hx, hy }
    }

    #[test]
    fn selection_modes_replace_add_and_toggle() {
        let mut selection = MacroSelection::default();
        apply_selection(&mut selection, [target("b")], SelectionMode::Add);
        apply_selection(&mut selection, [target("a")], SelectionMode::Add);
        assert_eq!(
            selection.iter().cloned().collect::<Vec<_>>(),
            vec![target("b"), target("a")]
        );

        apply_selection(&mut selection, [target("b")], SelectionMode::Toggle);
        assert_eq!(
            selection.iter().cloned().collect::<Vec<_>>(),
            vec![target("a")]
        );

        apply_selection(&mut selection, [target("c")], SelectionMode::Replace);
        assert_eq!(
            selection.iter().cloned().collect::<Vec<_>>(),
            vec![target("c")]
        );
    }

    #[test]
    fn marquee_normalizes_drag_direction() {
        let mut marquee = MacroMarquee::new(Point32 { x: 30, y: 40 }, SelectionMode::Replace);
        marquee.update(Point32 { x: 10, y: 5 });
        assert_eq!(marquee.rect(), rect(10, 5, 30, 40));
    }

    #[test]
    fn placed_group_drag_clamps_as_one_unit_and_preserves_offsets() {
        let mut drag = MacroGroupDrag::new(vec![
            view("a", rect(10, 10, 20, 20), false),
            view("b", rect(30, 20, 40, 30), false),
        ]);
        drag.update(80, 80, Some(rect(0, 0, 100, 100)));

        assert!(drag.valid());
        assert_eq!(drag.preview()[0].rect, rect(70, 80, 80, 90));
        assert_eq!(drag.preview()[1].rect, rect(90, 90, 100, 100));
    }

    #[test]
    fn group_drag_grid_snap_preserves_relative_offsets() {
        let mut drag = MacroGroupDrag::new(vec![
            view("a", rect(3, 4, 13, 14), false),
            view("b", rect(23, 4, 33, 14), false),
        ]);
        drag.update_guided(
            (17, 6),
            Some(rect(0, 0, 100, 100)),
            Some(GridSnap {
                origin_x: 0,
                origin_y: 0,
                step_x: 10,
                step_y: 10,
            }),
            std::iter::empty(),
            None,
        );
        assert!(drag.valid());
        assert_eq!(drag.preview()[0].rect, rect(20, 10, 30, 20));
        assert_eq!(drag.preview()[1].rect, rect(40, 10, 50, 20));
    }

    #[test]
    fn group_drag_overflow_keeps_previous_preview_and_prevents_commit() {
        let core = rect(0, 0, i32::MAX, 100);
        let mut drag = MacroGroupDrag::new(vec![view(
            "a",
            rect(i32::MAX - 20, 10, i32::MAX - 10, 20),
            false,
        )]);
        drag.update(5, 0, Some(core));
        let previous = drag.preview()[0].rect;
        assert!(drag.valid());

        drag.update(20, 0, Some(core));

        assert!(!drag.valid());
        assert_eq!(drag.preview()[0].rect, previous);
        assert_eq!(
            drag.error(),
            Some("group move exceeds the supported coordinate range")
        );
    }

    #[test]
    fn staged_group_drag_is_invalid_until_every_macro_enters_core() {
        let mut drag = MacroGroupDrag::new(vec![view("a", rect(-30, 0, -10, 20), true)]);
        let core = rect(0, 0, 100, 100);

        drag.update(10, 0, Some(core));
        assert!(!drag.valid());
        assert_eq!(drag.error(), Some("group move must finish inside the core"));

        drag.update(30, 0, Some(core));
        assert!(drag.valid());
        assert_eq!(drag.preview()[0].rect, rect(0, 0, 20, 20));
        assert!(!drag.planned_moves()[0].staged);
    }
}
