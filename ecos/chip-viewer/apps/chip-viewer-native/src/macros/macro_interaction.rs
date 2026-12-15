//! Multi-selection, marquee, and group-drag state for macro placement.

use std::collections::BTreeSet;

use chipgeom_format::{Point32, Rect32};

use crate::macro_ops::{GridSnap, PlannedMacroMove};
use crate::macro_staging::{rect_fits_inside, MacroPlacementView, MacroSelection, MacroTarget};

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
    pub guides: [Option<crate::macro_snap::Alignment>; 2],
    originals: Vec<MacroPlacementView>,
    preview: Vec<PlannedMacroMove>,
    contains_staged: bool,
    valid: bool,
    error: Option<String>,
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
        Self {
            guides: [None, None],
            originals,
            preview,
            contains_staged,
            valid: false,
            error: None,
        }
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
        self.guides = [None, None];
        let (dx, dy) = (i64::from(delta.0), i64::from(delta.1));
        let Some(raw) = placement_bounds(&self.originals).and_then(|r| translate_rect(r, dx, dy))
        else {
            self.invalidate("group move exceeds the supported coordinate range");
            return;
        };
        let grid = snap.map_or(raw, |snap| {
            core.filter(|core| !self.contains_staged || rect_fits_inside(raw, *core))
                .and_then(|core| snap.snap_rect_within(raw, core))
                .unwrap_or_else(|| snap.snap_rect(raw))
        });
        if let Some(tolerance) = tolerance {
            self.guides = crate::macro_snap::alignments(raw, targets, tolerance);
        }
        let dx = dx + self.guides[0].map_or(i64::from(grid.lx) - i64::from(raw.lx), |g| g.offset);
        let dy = dy + self.guides[1].map_or(i64::from(grid.ly) - i64::from(raw.ly), |g| g.offset);
        if let (Ok(x), Ok(y)) = (dx.try_into(), dy.try_into()) {
            self.update(x, y, core);
        } else {
            self.invalidate("group move exceeds the supported coordinate range");
        }
    }

    pub(crate) fn update(&mut self, dx: i32, dy: i32, core: Option<Rect32>) {
        let mut dx = i64::from(dx);
        let mut dy = i64::from(dy);
        self.error = None;

        if !self.contains_staged {
            if let (Some(core), Some(bounds)) = (core, placement_bounds(&self.originals)) {
                let Some(translated) = translate_rect(bounds, dx, dy) else {
                    self.invalidate("group move exceeds the supported coordinate range");
                    return;
                };
                let clamped = crate::macro_staging::clamp_rect_into(translated, core);
                dx += i64::from(clamped.lx) - i64::from(translated.lx);
                dy += i64::from(clamped.ly) - i64::from(translated.ly);
            }
        }

        let preview = self
            .originals
            .iter()
            .map(|view| {
                translate_rect(view.bbox, dx, dy).map(|rect| PlannedMacroMove {
                    name: view.name.clone(),
                    orient: view.orient,
                    rect,
                    staged: false,
                    placement_status: None,
                })
            })
            .collect::<Option<Vec<_>>>();
        let Some(preview) = preview else {
            self.invalidate("group move exceeds the supported coordinate range");
            return;
        };
        self.preview = preview;
        self.valid = match core {
            Some(core) => self
                .preview
                .iter()
                .all(|item| rect_fits_inside(item.rect, core)),
            None => false,
        };
        if !self.valid {
            self.error = Some("group move must finish inside the core".to_string());
        }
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

    fn invalidate(&mut self, message: &str) {
        self.valid = false;
        self.error = Some(message.to_string());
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

fn translate_rect(rect: Rect32, dx: i64, dy: i64) -> Option<Rect32> {
    let coordinate = |value: i32, delta: i64| i32::try_from(i64::from(value) + delta).ok();
    Some(Rect32 {
        lx: coordinate(rect.lx, dx)?,
        ly: coordinate(rect.ly, dy)?,
        hx: coordinate(rect.hx, dx)?,
        hy: coordinate(rect.hy, dy)?,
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
    fn bypass_clears_guides_and_freehand_delta_replaces_snap() {
        let mut drag = MacroGroupDrag::new(vec![view("a", rect(0, 0, 10, 10), false)]);
        let target = rect(13, 80, 24, 93);
        let core = Some(rect(0, 0, 100, 100));
        drag.update_guided((11, 17), core, None, std::iter::once(target), Some(8.));
        assert_eq!(drag.preview()[0].rect, rect(13, 17, 23, 27));
        drag.update_guided((11, 17), core, None, std::iter::once(target), None);
        assert_eq!(drag.guides, [None, None]);
        assert_eq!(drag.preview()[0].rect, rect(11, 17, 21, 27));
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
