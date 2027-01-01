use crate::map_data::{ColormapMode, HeatmapData, MapCatalog};
use crate::map_source::MapSource;
use chipgeom_format::Rect32;
use egui::{Color32, Painter, Pos2, Rect};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
};

const PRELOAD_CACHE_BYTES: usize = 256 * 1024 * 1024;
const MORPH_SECONDS: f64 = 0.18;

pub struct ReplayMaps {
    root: PathBuf,
    items: Vec<(String, MapSource, Option<PathBuf>)>,
    pub selected: Option<usize>,
    active: Option<Arc<HeatmapData>>,
    cache: BTreeMap<usize, Arc<HeatmapData>>,
    previous: Option<Arc<HeatmapData>>,
    morph: f32,
    follow: crate::replay::widgets::SelectionFollow,
    pub error: String,
}

impl Default for ReplayMaps {
    fn default() -> Self {
        Self {
            root: Default::default(),
            items: Vec::new(),
            selected: None,
            active: None,
            cache: BTreeMap::new(),
            previous: None,
            morph: 1.0,
            follow: Default::default(),
            error: String::new(),
        }
    }
}

impl ReplayMaps {
    pub fn selected_label(&self) -> Option<&str> {
        self.selected
            .and_then(|i| self.items.get(i))
            .map(|item| item.0.as_str())
    }
    pub fn active_range(&self) -> Option<(f64, f64)> {
        self.active.as_ref().map(|data| (data.min(), data.max()))
    }
    fn open(root: &Path) -> Self {
        let mut result = Self {
            root: root.into(),
            ..Self::default()
        };
        match MapCatalog::discover_csv(root) {
            Ok(catalog) => {
                result.error = catalog.warnings.join("; ");
                for category in catalog.categories {
                    for item in category.items {
                        let layout = match &item.source {
                            MapSource::Csv(_) if category.layout_path.is_none() => continue,
                            MapSource::Csv(_) => category.layout_path.clone(),
                            _ => None,
                        };
                        result.items.push((item.label, item.source, layout));
                    }
                }
            }
            Err(error) => result.error = error,
        }
        result
    }

    pub fn from_record(record: &super::data::Recording) -> anyhow::Result<Self> {
        if let Some(manifest) = record.final_geometry_path()? {
            let items = crate::geometry_maps::replay_maps(&manifest)?
                .into_iter()
                .map(|item| (item.label, item.source, None))
                .collect();
            let result = Self {
                root: manifest.parent().unwrap().to_path_buf(),
                items,
                ..Self::default()
            };
            if !result.items.is_empty() {
                return Ok(result);
            }
        }
        Ok(record
            .map_root()?
            .map_or_else(Self::default, |root| Self::open(&root)))
    }

    pub(super) fn labels(&self) -> impl Iterator<Item = &str> {
        self.items.iter().map(|item| item.0.as_str())
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    // Called by the plan and result workers before handing maps to playback.
    pub(super) fn preload(&mut self, alive: impl Fn() -> bool) {
        self.preload_with_budget(PRELOAD_CACHE_BYTES, alive);
    }

    fn preload_with_budget(&mut self, mut remaining: usize, alive: impl Fn() -> bool) {
        use super::data::within;

        for data in self.cache.values() {
            remaining = remaining.saturating_sub(estimated_map_bytes(data));
        }
        for (index, (label, source, layout)) in self.items.iter().enumerate() {
            if !alive() {
                return;
            }
            if self.cache.contains_key(&index) {
                continue;
            }
            let loaded = (|| {
                within(&self.root, source.path()).map_err(|err| err.to_string())?;
                let layout = layout
                    .as_deref()
                    .map(|path| within(&self.root, path).map_err(|err| err.to_string()))
                    .transpose()?;
                source.load(layout.as_deref())
            })();
            match loaded {
                Ok(data) => {
                    let Some(budget) = remaining.checked_sub(estimated_map_bytes(&data)) else {
                        self.error
                            .push_str("\nReplay map preload memory budget reached");
                        break;
                    };
                    data.prepare_spatial_queries();
                    remaining = budget;
                    self.cache.insert(index, Arc::new(data));
                }
                Err(error) => {
                    if !self.error.is_empty() {
                        self.error.push('\n');
                    }
                    self.error.push_str(&format!("{label} · {error}"));
                }
            }
        }
    }

    pub fn is_non_empty(&self, index: usize) -> bool {
        self.cache.get(&index).is_some_and(|data| {
            (data.min() != 0.0 || data.max() != 0.0)
                && data
                    .cells()
                    .any(|((row, col), _)| data.value(row, col).is_some_and(|value| value != 0.0))
        })
    }

    pub fn clear_selection(&mut self) {
        self.selected = None;
        self.active = None;
        self.previous = None;
        self.morph = 1.0;
    }

    pub fn select_morph(&mut self, index: usize, elapsed: f64) {
        if self.selected != Some(index) {
            let Some(data) = self.cache.get(&index) else {
                return;
            };
            self.previous = self.active.replace(Arc::clone(data));
            self.selected = Some(index);
        }
        if self.previous.is_some() {
            let t = (elapsed / MORPH_SECONDS).clamp(0.0, 1.0) as f32;
            self.morph = t * t * (3.0 - 2.0 * t);
        } else {
            self.morph = 1.0;
        }
    }

    fn select(&mut self, index: usize) {
        self.select_morph(index, MORPH_SECONDS);
    }

    /// Returns true when a user chooses a map; callers pause automatic cycling.
    pub fn controls(&mut self, ui: &mut egui::Ui) -> bool {
        let mut choice = self.selected;
        let mut clicked_map = false;
        let follow = self.follow.changed(ui.id(), self.selected);
        if !self.items.is_empty() {
            ui.strong("Placement maps");
            let list = egui::ScrollArea::vertical()
                .id_salt("replay_map_list")
                .max_height(180.0)
                .auto_shrink([false, false])
                .show(ui, |ui| {
                    ui.selectable_value(&mut choice, None, "Layout");
                    for (i, (label, _, _)) in self.items.iter().enumerate() {
                        let response = ui.selectable_value(&mut choice, Some(i), label);
                        clicked_map |= response.clicked();
                        if follow && self.selected == Some(i) {
                            response.scroll_to_me(None);
                        }
                    }
                });
            if follow && self.selected.is_some() {
                ui.scroll_to_rect(list.inner_rect, None);
            }
            if let Some(data) = &self.active {
                ui.small(format!("{:.3} — {:.3}", data.min(), data.max()));
            }
        }
        let changed = clicked_map || choice != self.selected;
        if changed {
            if let Some(index) = choice {
                self.select(index);
            } else {
                self.clear_selection();
            }
        }
        if !self.error.is_empty() {
            ui.small(&self.error);
        }
        changed
    }

    #[cfg(test)]
    pub fn morphed_cells(&self) -> impl Iterator<Item = (Rect32, f32)> + '_ {
        self.morphed_cells_in(None)
    }

    pub(super) fn morphed_cells_in(
        &self,
        viewport: Option<[i64; 4]>,
    ) -> impl Iterator<Item = (Rect32, f32)> + '_ {
        self.active.iter().flat_map(move |data| {
            let previous = self.previous.as_ref().filter(|previous| {
                self.morph < 0.999
                    && previous.rows() == data.rows()
                    && previous.columns() == data.columns()
            });
            let visible = viewport
                .into_iter()
                .flat_map(|bounds| data.visible_cells(bounds));
            let unbounded = viewport.is_none().then_some(data).into_iter();
            unbounded
                .flat_map(|data| data.cells())
                .chain(visible)
                .filter_map(move |((row, col), bounds)| {
                    let next = data.normalized_value(row, col)?;
                    let value = previous
                        .filter(|previous| previous.bbox(row, col) == Some(bounds))
                        .and_then(|previous| previous.normalized_value(row, col))
                        .map_or(next, |prev| egui::lerp(prev..=next, self.morph));
                    Some((bounds, value))
                })
        })
    }

    pub fn paint(&self, painter: &Painter, viewport: [i64; 4], project: impl Fn(i64, i64) -> Pos2) {
        for (bounds, value) in self.morphed_cells_in(Some(viewport)) {
            let [r, g, b, _] = ColormapMode::Turbo.sample(value);
            painter.rect_filled(
                Rect::from_two_pos(
                    project(bounds.lx.into(), bounds.ly.into()),
                    project(bounds.hx.into(), bounds.hy.into()),
                ),
                0.0,
                Color32::from_rgba_unmultiplied(r, g, b, 155),
            );
        }
    }
}

fn estimated_map_bytes(data: &HeatmapData) -> usize {
    data.estimated_heap_bytes()
        .saturating_add(data.estimated_spatial_bytes())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::map_data::GeometryMapKind;

    pub(in crate::replay) fn maps_with_values(items: &[(&str, [f64; 2])]) -> ReplayMaps {
        let mut maps = ReplayMaps::default();
        let layout: BTreeMap<_, _> = (0..2)
            .map(|col| {
                (
                    (0, col),
                    Rect32 {
                        lx: col as i32 * 10,
                        ly: 0,
                        hx: (col as i32 + 1) * 10,
                        hy: 10,
                    },
                )
            })
            .collect();
        for (index, &(label, values)) in items.iter().enumerate() {
            maps.items.push((
                label.to_owned(),
                MapSource::Geometry(PathBuf::new(), crate::map_data::GeometryMapKind::Grid),
                None,
            ));
            maps.cache.insert(
                index,
                Arc::new(HeatmapData::geometry(
                    (1, 2),
                    values.map(Some).to_vec(),
                    layout.clone(),
                    GeometryMapKind::Grid,
                    (values[0].min(values[1]), values[0].max(values[1])),
                )),
            );
        }
        maps
    }

    #[test]
    fn negative_margin_maps_remain_in_the_cinema_reel() {
        let maps = maps_with_values(&[("margin", [-3.0, -1.0]), ("zero", [0.0, 0.0])]);
        assert!(maps.is_non_empty(0));
        assert!(!maps.is_non_empty(1));
        assert!(!maps.is_non_empty(2));
    }

    #[test]
    fn standalone_replay_display_needs_no_layout_csv() {
        let fixture = super::super::data::tests::Fixture::new();
        let category = fixture.0.join("congestion_map");
        std::fs::create_dir(&category).unwrap();
        let display = category.join("egr_overflow_h.gdisplay");
        std::fs::write(&display, b"placeholder").unwrap();
        std::fs::write(category.join("egr_overflow_h.csv"), "1.0").unwrap();
        let maps = ReplayMaps::open(&fixture.0);
        assert!(matches!(maps.items.as_slice(),
            [(_, MapSource::Geometry(path, GeometryMapKind::Grid), None)] if path == &display));
    }

    #[test]
    fn preloading_stops_at_the_cache_budget() {
        let fixture = super::super::data::tests::Fixture::new();
        let category = fixture.0.join("placement_map");
        std::fs::create_dir(&category).unwrap();
        std::fs::write(
            category.join("layout.csv"),
            "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,1,1\n",
        )
        .unwrap();
        for name in ["one", "two"] {
            std::fs::write(category.join(format!("{name}.csv")), "1").unwrap();
        }
        let mut maps = ReplayMaps::open(&fixture.0);
        assert_eq!(maps.len(), 2);
        let (_, source, layout) = &maps.items[0];
        let budget = estimated_map_bytes(&source.load(layout.as_deref()).unwrap());
        maps.preload_with_budget(budget, || true);
        assert_eq!(maps.cache.keys().copied().collect::<Vec<_>>(), [0]);
        assert!(maps.error.contains("memory budget"));
    }

    #[test]
    fn clipped_cells_preserve_grid_order_and_morph_value() {
        let mut maps = maps_with_values(&[("before", [0.0, 2.0]), ("after", [6.0, 0.0])]);
        maps.select_morph(0, 0.0);
        maps.select_morph(1, 0.045);
        let full: Vec<_> = maps.morphed_cells().collect();
        let visible: Vec<_> = maps.morphed_cells_in(Some([11, 0, 20, 10])).collect();
        assert_eq!(visible, full[1..]);
        let all: Vec<_> = maps.morphed_cells_in(Some([-1, -1, 21, 11])).collect();
        assert_eq!(all, full);
        assert_eq!(maps.morphed_cells_in(Some([500, 0, 1000, 10])).count(), 0);
    }

    #[test]
    fn cell_morph_keeps_the_grid_visible_and_blends_normalized_values() {
        let mut maps = maps_with_values(&[("one", [0.0, 2.0]), ("two", [6.0, 0.0])]);
        let values = |maps: &ReplayMaps| {
            maps.morphed_cells()
                .map(|(_, value)| value)
                .collect::<Vec<_>>()
        };
        maps.select_morph(0, 0.0);
        assert_eq!(values(&maps), [0.0, 1.0]);
        maps.select_morph(1, 0.0);
        assert_eq!(maps.active_range(), Some((0.0, 6.0)));
        assert_eq!(values(&maps), [0.0, 1.0]);
        maps.select_morph(1, 0.045);
        assert_eq!(values(&maps), [0.15625, 0.84375]);
        maps.select_morph(1, 0.09);
        assert_eq!(values(&maps), [0.5, 0.5]);
        maps.select_morph(1, 0.18);
        assert_eq!(values(&maps), [1.0, 0.0]);
        maps.select_morph(0, 0.02);
        maps.select(0);
        assert_eq!(values(&maps), [0.0, 1.0]);
    }
}
