use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use crate::map_source::{MapKey, MapSource};
use chip_model::{Point32, Rect32};
use chip_view_backend::map_grid::{
    build_map_spatial_index, CsvMapCell, MapSpatialIndex, MapSpatialIndexHandle,
};

#[derive(Clone, Debug)]
pub struct MapCatalog {
    pub categories: Vec<MapCategory>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct MapCategory {
    pub id: String,
    pub label: String,
    pub layout_path: Option<PathBuf>,
    pub items: Vec<MapItem>,
}

#[derive(Clone, Debug)]
pub struct MapItem {
    pub label: String,
    pub source: MapSource,
}

type PeakCells = Arc<OnceLock<Vec<(usize, usize)>>>;

#[derive(Clone, Debug)]
pub struct HeatmapData {
    values: Vec<Option<f64>>,
    rows: usize,
    columns: usize,
    instance_power: bool,
    matched_instances: usize,
    unresolved_power_instances: u64,
    ir_drop: bool,
    layout: BTreeMap<(usize, usize), Rect32>,
    min: f64,
    max: f64,
    peaks: [PeakCells; 2],
    spatial: Arc<OnceLock<MapSpatialIndexHandle>>,
}

/// Power maps are published beside the snapshot; placement maps remain in feature/.
pub fn power_map_root(manifest: &Path) -> Option<PathBuf> {
    let root = manifest.parent()?.join("power");
    (root.join("power_map/layout.csv").is_file()
        || root.join("power_map/total_power_w.gdisplay").is_file())
    .then_some(root)
}

const MAP_FILE_BYTES: u64 = 64 * 1024 * 1024;

pub(crate) fn check_map_file_size(path: &Path, size: u64) -> anyhow::Result<()> {
    anyhow::ensure!(
        size <= MAP_FILE_BYTES,
        "Map input exceeds 64 MiB: {}",
        path.display()
    );
    Ok(())
}

pub(crate) fn read_map_file(root: &Path, path: &Path) -> anyhow::Result<Vec<u8>> {
    let path = crate::replay::data::within(root, path)?;
    let metadata = path.metadata()?;
    anyhow::ensure!(
        metadata.is_file(),
        "Map input must be a regular file: {}",
        path.display()
    );
    check_map_file_size(&path, metadata.len())?;
    let mut bytes = Vec::new();
    fs::File::open(&path)?
        .take(MAP_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    anyhow::ensure!(
        bytes.len() as u64 <= MAP_FILE_BYTES,
        "Map input exceeds 64 MiB"
    );
    Ok(bytes)
}

impl MapCatalog {
    pub fn discover(root: &Path) -> Result<Self, String> {
        let mut catalog = Self::discover_csv(root)?;
        match crate::map_source::discover_ir(root) {
            Ok(mut ir) => {
                ir.append(&mut catalog.categories);
                catalog.categories = ir;
            }
            Err(error) => catalog.warnings.insert(0, error),
        }
        Ok(catalog)
    }

    pub(crate) fn discover_csv(root: &Path) -> Result<Self, String> {
        let catalog = chip_view_backend::map_grid::discover_csv_maps(root)
            .map_err(|error| format!("failed to read map root {}: {error}", root.display()))?;
        let categories = catalog
            .categories
            .into_iter()
            .map(|category| {
                let name = chip_view_backend::map_grid::csv_map_filename(category.name);
                let id = name.to_string_lossy().into_owned();
                let directory = root.join(name);
                let layout_path = category.has_layout.then(|| directory.join("layout.csv"));
                let items = category
                    .files
                    .into_iter()
                    .filter_map(|file| {
                        let path = directory
                            .join(chip_view_backend::map_grid::csv_map_filename(file.name));
                        let stem = path.file_stem()?.to_string_lossy();
                        let label = if id == "power_map" {
                            format!(
                                "{} power [W]",
                                humanize_identifier(stem.trim_end_matches("_power_w"))
                            )
                        } else {
                            humanize_identifier(&stem)
                        };
                        let source = if path
                            .extension()
                            .is_some_and(|ext| ext.eq_ignore_ascii_case("gdisplay"))
                        {
                            let kind = if id == "power_map" {
                                GeometryMapKind::Power
                            } else {
                                GeometryMapKind::Grid
                            };
                            MapSource::Geometry(path, kind)
                        } else {
                            MapSource::Csv(path)
                        };
                        Some(MapItem { label, source })
                    })
                    .collect();
                MapCategory {
                    label: humanize_category(&id),
                    id,
                    layout_path,
                    items,
                }
            })
            .collect();
        Ok(Self {
            categories,
            warnings: catalog.warnings,
        })
    }

    pub fn default_power_item(&self) -> Option<(MapItem, Option<PathBuf>)> {
        let category = self.categories.iter().find(|c| c.id == "power_map")?;
        let item = category.items.iter().find(|i| {
            i.source
                .path()
                .file_name()
                .is_some_and(|n| n == "total_power_w.csv" || n == "total_power_w.gdisplay")
        })?;
        Some((item.clone(), category.layout_path.clone()))
    }

    pub fn item_count(&self) -> usize {
        self.categories
            .iter()
            .map(|category| category.items.len())
            .sum()
    }

    pub fn is_empty(&self) -> bool {
        self.item_count() == 0
    }

    pub fn find_item(&self, key: &MapKey) -> Option<(&MapItem, Option<&Path>)> {
        for category in &self.categories {
            for item in &category.items {
                if &item.source.key() == key {
                    return Some((item, category.layout_path.as_deref()));
                }
            }
        }
        None
    }
}

impl HeatmapData {
    pub(crate) fn estimated_heap_bytes(&self) -> usize {
        // B-tree nodes also store child links and unused slots. Budget twice
        // the payload per cell plus space for links.
        let layout = self
            .layout
            .len()
            .saturating_mul(2 * std::mem::size_of::<((usize, usize), Rect32)>() + 16);
        self.values
            .capacity()
            .saturating_mul(std::mem::size_of::<Option<f64>>())
            .saturating_add(layout)
            .saturating_add(std::mem::size_of::<Self>() + 64)
    }

    pub(crate) fn estimated_spatial_bytes(&self) -> usize {
        // Budget the rectangle and cell key plus R-tree node storage.
        self.layout.len().saturating_mul(96)
    }

    pub fn geometry(
        dimensions: (usize, usize),
        values: Vec<Option<f64>>,
        layout: BTreeMap<(usize, usize), Rect32>,
        kind: GeometryMapKind,
        range: (f64, f64),
    ) -> Self {
        Self {
            values,
            rows: dimensions.0,
            columns: dimensions.1,
            matched_instances: if matches!(kind, GeometryMapKind::Power) {
                layout.len()
            } else {
                0
            },
            layout,
            unresolved_power_instances: 0,
            instance_power: matches!(kind, GeometryMapKind::Power),
            ir_drop: matches!(kind, GeometryMapKind::Ir),
            min: if range.0.is_finite() { range.0 } else { 0.0 },
            max: if range.1.is_finite() { range.1 } else { 0.0 },
            peaks: Default::default(),
            spatial: Default::default(),
        }
    }
    pub fn load(csv_path: &Path, layout_path: &Path) -> Result<Self, String> {
        let category = csv_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let root = category
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(category);
        let metadata = root.join("metadata.json");
        let metadata = match metadata.symlink_metadata() {
            Ok(_) => map_bytes(root, &metadata)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error.to_string()),
        };
        let grid = chip_view_backend::map_grid::read_csv_map(
            &map_bytes(root, csv_path)?,
            &map_bytes(root, layout_path)?,
            &metadata,
        )
        .map_err(|error| {
            format!(
                "{} / {}: {error}",
                csv_path.display(),
                layout_path.display()
            )
        })?;
        let layout = grid
            .layout
            .into_iter()
            .map(|cell| {
                let [lx, ly, hx, hy] = cell.bounds;
                ((cell.row, cell.column), Rect32 { lx, ly, hx, hy })
            })
            .collect();
        Ok(Self {
            matched_instances: grid.matched_instances,
            unresolved_power_instances: grid.unresolved_power_instances,
            rows: grid.rows,
            columns: grid.columns,
            values: grid
                .values
                .into_iter()
                .map(|value| value.is_finite().then_some(value))
                .collect(),
            instance_power: grid.power,
            ir_drop: false,
            layout,
            min: grid.minimum,
            max: grid.maximum,
            peaks: Default::default(),
            spatial: Default::default(),
        })
    }

    pub fn ir_drop(
        values: Vec<Vec<Option<f64>>>,
        layout: BTreeMap<(usize, usize), Rect32>,
        maximum: f64,
    ) -> Self {
        Self {
            rows: values.len(),
            columns: values.first().map_or(0, Vec::len),
            values: values.into_iter().flatten().collect(),
            layout,
            min: 0.0,
            max: maximum,
            matched_instances: 0,
            unresolved_power_instances: 0,
            instance_power: false,
            ir_drop: true,
            peaks: Default::default(),
            spatial: Default::default(),
        }
    }

    pub fn is_ir_drop(&self) -> bool {
        self.ir_drop
    }

    pub fn default_colormap(&self) -> ColormapMode {
        if self.ir_drop {
            ColormapMode::Inferno
        } else {
            ColormapMode::default()
        }
    }

    pub fn is_instance_power(&self) -> bool {
        self.instance_power
    }

    pub(crate) fn with_unresolved_power_instances(mut self, count: u64) -> Self {
        self.unresolved_power_instances = count;
        self
    }

    pub(crate) fn unresolved_power_instances(&self) -> u64 {
        self.unresolved_power_instances
    }

    pub fn matched_instances(&self) -> usize {
        self.matched_instances
    }

    pub fn rows(&self) -> usize {
        self.rows
    }

    pub fn columns(&self) -> usize {
        self.columns
    }

    pub fn value(&self, row: usize, column: usize) -> Option<f64> {
        if row >= self.rows || column >= self.columns {
            return None;
        }
        self.values
            .get(row * self.columns + column)
            .copied()
            .flatten()
    }

    pub fn bbox(&self, row: usize, column: usize) -> Option<Rect32> {
        self.layout.get(&(row, column)).copied()
    }

    pub fn min(&self) -> f64 {
        self.min
    }

    pub fn max(&self) -> f64 {
        self.max
    }

    pub fn normalized_value(&self, row: usize, column: usize) -> Option<f32> {
        let value = self.value(row, column)?;
        let range = self.max - self.min;
        if range.abs() <= f64::EPSILON {
            return Some(if self.ir_drop { 0.0 } else { 0.5 });
        }
        Some(((value - self.min) / range).clamp(0.0, 1.0) as f32)
    }

    pub fn cell_color(
        &self,
        row: usize,
        column: usize,
        mode: ColormapMode,
        threshold: f32,
        invert: bool,
    ) -> Option<egui::Color32> {
        let value = self.normalized_value(row, column)?;
        if (invert && value > threshold) || (!invert && value < threshold) {
            return None;
        }
        let [r, g, b, _] = mode.sample(value);
        Some(egui::Color32::from_rgb(r, g, b))
    }

    pub fn top_peaks(&self, invert: bool) -> &[(usize, usize)] {
        self.peaks[usize::from(invert)].get_or_init(|| {
            if self.values.is_empty() || self.columns == 0 {
                return Vec::new();
            }
            let values = self
                .values
                .iter()
                .map(|value| value.unwrap_or(f64::NAN))
                .collect::<Vec<_>>();
            let located = self
                .layout
                .keys()
                .filter_map(|&(row, column)| {
                    if row >= self.rows || column >= self.columns {
                        return None;
                    }
                    Some(row * self.columns + column)
                })
                .collect::<Vec<_>>();
            if !self.layout.is_empty() && located.is_empty() {
                return Vec::new();
            }
            chip_view_backend::map_grid::map_peaks(
                &values,
                &located,
                self.columns,
                self.min,
                self.max,
                invert,
            )
            .into_iter()
            .map(|i| (i / self.columns, i % self.columns))
            .collect()
        })
    }

    #[cfg(test)]
    pub fn peak_cell(&self, invert: bool) -> Option<(usize, usize)> {
        self.top_peaks(invert).first().copied()
    }

    pub fn next_peak_cell(
        &self,
        current: Option<(usize, usize)>,
        invert: bool,
    ) -> Option<(usize, usize)> {
        let peaks = self.top_peaks(invert);
        if peaks.is_empty() {
            return None;
        }
        let Some(curr) = current else {
            return peaks.first().copied();
        };
        if let Some(idx) = peaks.iter().position(|&p| p == curr) {
            let next_idx = (idx + 1) % peaks.len();
            Some(peaks[next_idx])
        } else {
            peaks.first().copied()
        }
    }

    pub(crate) fn prepare_spatial_queries(&self) {
        self.spatial_index();
    }

    fn spatial_index(&self) -> &MapSpatialIndex {
        self.spatial.get_or_init(|| {
            let cells = self
                .cells()
                .map(|((row, column), bounds)| CsvMapCell {
                    row,
                    column,
                    bounds: [bounds.lx, bounds.ly, bounds.hx, bounds.hy],
                })
                .collect::<Vec<_>>();
            build_map_spatial_index(&cells, self.rows, self.columns, self.ir_drop)
        })
    }

    /// Pitch of the interior grid in DBU. Used to omit the uneven boundary ring.
    pub fn core_pitch(&self) -> Option<(i64, i64)> {
        let [x, y] = self.spatial_index().pitch();
        (x > 0 && y > 0).then_some((x, y))
    }

    pub fn cells(&self) -> impl Iterator<Item = ((usize, usize), Rect32)> + '_ {
        self.layout
            .iter()
            .map(|(&(row, col), &rect)| ((row, col), rect))
    }

    pub(crate) fn visible_cells(
        &self,
        bounds: [i64; 4],
    ) -> impl Iterator<Item = ((usize, usize), Rect32)> + '_ {
        self.spatial_index()
            .visible(&bounds)
            .into_iter()
            .filter_map(|cell| {
                self.bbox(cell.row, cell.column)
                    .map(|rect| ((cell.row, cell.column), rect))
            })
    }

    #[cfg(test)]
    pub fn overall_layout_bbox(&self) -> Option<Rect32> {
        let mut rects = self.layout.values().copied();
        let first = rects.next()?;
        Some(rects.fold(first, |acc, rect| Rect32 {
            lx: acc.lx.min(rect.lx),
            ly: acc.ly.min(rect.ly),
            hx: acc.hx.max(rect.hx),
            hy: acc.hy.max(rect.hy),
        }))
    }

    #[cfg(test)]
    pub fn to_rgba_bytes(&self, mode: ColormapMode) -> Vec<u8> {
        let rows = self.rows();
        let cols = self.columns();
        let mut rgba = Vec::with_capacity(rows * cols * 4);
        for row in 0..rows {
            for col in 0..cols {
                if let Some(norm) = self.normalized_value(row, col) {
                    let color = mode.sample(norm);
                    rgba.extend_from_slice(&color);
                } else {
                    rgba.extend_from_slice(&[0, 0, 0, 0]);
                }
            }
        }
        rgba
    }

    pub fn cell_at_world_point(&self, point: Point32) -> Option<(usize, usize)> {
        let hit = self.spatial_index().pick(point.x, point.y);
        hit.found.then_some((hit.row, hit.column))
    }
}

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Hash, Default, serde::Serialize, serde::Deserialize,
)]
pub enum ColormapMode {
    #[default]
    Turbo,
    Viridis,
    Plasma,
    Inferno,
}

impl ColormapMode {
    pub fn label(self) -> &'static str {
        match self {
            Self::Turbo => "Turbo",
            Self::Viridis => "Viridis",
            Self::Plasma => "Plasma",
            Self::Inferno => "Inferno",
        }
    }

    pub fn sample(self, normalized: f32) -> [u8; 4] {
        let t = normalized.clamp(0.0, 1.0);
        let (r, g, b) = match self {
            Self::Turbo => colormap_turbo(t),
            Self::Viridis => colormap_viridis(t),
            Self::Plasma => colormap_plasma(t),
            Self::Inferno => colormap_inferno(t),
        };
        [
            (r.clamp(0.0, 1.0) * 255.0) as u8,
            (g.clamp(0.0, 1.0) * 255.0) as u8,
            (b.clamp(0.0, 1.0) * 255.0) as u8,
            255,
        ]
    }
}

fn colormap_turbo(x: f32) -> (f32, f32, f32) {
    let r = (34.61 + x * (1172.2 + x * (-8970.5 + x * (25881.0 + x * (-30164.0 + x * 12720.0)))))
        / 255.0;
    let g = (23.31 + x * (557.3 + x * (1225.7 + x * (-3571.5 + x * (1074.0 + x * 905.7))))) / 255.0;
    let b = (27.2 + x * (3211.1 + x * (-15327.0 + x * (27546.0 + x * (-21742.0 + x * 6271.0)))))
        / 255.0;
    (r, g, b)
}

fn colormap_viridis(x: f32) -> (f32, f32, f32) {
    let r = 0.267 + x * (0.004 + x * (2.410 - x * 1.681));
    let g = 0.004 + x * (1.385 + x * (-0.354 - x * 0.035));
    let b = 0.329 + x * (1.393 + x * (-2.684 + x * 1.962));
    (r, g, b)
}

fn colormap_inferno(x: f32) -> (f32, f32, f32) {
    const STOPS: [[f32; 3]; 9] = [
        [0., 0., 4.],
        [31., 12., 72.],
        [85., 15., 109.],
        [136., 34., 106.],
        [186., 54., 85.],
        [227., 89., 51.],
        [249., 140., 10.],
        [249., 201., 50.],
        [252., 255., 164.],
    ];
    let position = x * 8.0;
    let index = (position as usize).min(7);
    let t = position - index as f32;
    let color: [f32; 3] =
        std::array::from_fn(|c| (STOPS[index][c] * (1.0 - t) + STOPS[index + 1][c] * t) / 255.0);
    (color[0], color[1], color[2])
}

fn colormap_plasma(x: f32) -> (f32, f32, f32) {
    let r = 0.050 + x * (2.204 + x * (-2.485 + x * 1.231));
    let g = 0.030 + x * (-0.160 + x * (2.894 - x * 1.764));
    let b = 0.529 + x * (0.910 + x * (-3.220 + x * 1.781));
    (r, g, b)
}

fn map_bytes(root: &Path, path: &Path) -> Result<Vec<u8>, String> {
    read_map_file(root, path).map_err(|err| format!("{}: {err:#}", path.display()))
}

fn humanize_category(id: &str) -> String {
    let base = id
        .strip_suffix("_map")
        .or_else(|| id.strip_suffix("_MAP"))
        .unwrap_or(id);
    humanize_identifier(base).to_ascii_uppercase()
}

fn humanize_identifier(value: &str) -> String {
    value.replace('_', " ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_directory(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("chip-viewer-{name}-{unique}"));
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[cfg(unix)]
    #[test]
    fn map_pitch_and_hit_testing_accept_full_coordinate_range() {
        let full = Rect32 {
            lx: i32::MIN,
            ly: i32::MIN,
            hx: i32::MAX,
            hy: i32::MAX,
        };
        let layout = BTreeMap::from([
            ((1, 1), full),
            (
                (1, 2),
                Rect32 {
                    lx: i32::MAX,
                    ..full
                },
            ),
            (
                (2, 1),
                Rect32 {
                    ly: i32::MAX,
                    ..full
                },
            ),
        ]);
        let grid = HeatmapData::geometry(
            (3, 3),
            vec![Some(1.0); 9],
            layout,
            GeometryMapKind::Grid,
            (1.0, 1.0),
        );
        assert_eq!(grid.core_pitch(), Some((4_294_967_295, 4_294_967_295)));
        assert_eq!(
            grid.cell_at_world_point(Point32 { x: 0, y: 0 }),
            Some((1, 1))
        );
    }

    #[test]
    fn map_inputs_reject_symlink_escapes() {
        use std::os::unix::fs::symlink;

        let fixture = crate::replay::data::tests::Fixture::new();
        let root = fixture.0.join("maps");
        let category = root.join("placement_map");
        fs::create_dir_all(&category).unwrap();
        let layout = category.join("layout.csv");
        let values = category.join("values.csv");
        fs::write(&layout, "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,1,1\n").unwrap();
        fs::write(fixture.0.join("decoy"), "1").unwrap();
        symlink(fixture.0.join("decoy"), &values).unwrap();
        assert!(HeatmapData::load(&values, &layout)
            .unwrap_err()
            .contains("escapes"));
        assert!(MapCatalog::discover_csv(&root).unwrap().warnings[0].contains("escapes"));
        fs::remove_file(&values).unwrap();
        fs::write(&values, "1").unwrap();
        symlink(fixture.0.join("decoy"), root.join("metadata.json")).unwrap();
        assert!(HeatmapData::load(&values, &layout)
            .unwrap_err()
            .contains("escapes"));
        symlink(fixture.0.join("decoy"), root.join("ir_drop.json")).unwrap();
        assert!(crate::map_source::discover_ir(&root)
            .unwrap_err()
            .contains("escapes"));
    }

    #[test]
    fn map_inputs_reject_oversized_files() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let path = fixture.0.join("oversized.csv");
        fs::File::create(&path)
            .unwrap()
            .set_len(MAP_FILE_BYTES + 1)
            .unwrap();
        assert!(read_map_file(&fixture.0, &path)
            .unwrap_err()
            .to_string()
            .contains("64 MiB"));
    }

    #[test]
    fn power_maps_use_actual_instance_bounds_and_default_to_total_watts() {
        let root = std::env::temp_dir().join(format!("ecos-power-maps-{}", std::process::id()));
        let map = root.join("power/power_map");
        std::fs::create_dir_all(&map).unwrap();
        std::fs::write(
            map.join("layout.csv"),
            "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,10,20,50,30\n1,0,100,200,105,207\n",
        )
        .unwrap();
        for component in ["internal", "total"] {
            std::fs::write(map.join(format!("{component}_power_w.csv")), "0.01\n0.02\n").unwrap();
        }
        std::fs::write(
            root.join("power/metadata.json"),
            r#"{"schema":"ecos.power.geometry.v1","reported_instances":5,"matched_instances":2,"unresolved_instances":3}"#,
        )
        .unwrap();
        let map_root = power_map_root(&root.join("geometry.manifest.json")).unwrap();
        let catalog = MapCatalog::discover(&map_root).unwrap();
        let (item, layout) = catalog.default_power_item().unwrap();
        assert_eq!(item.label, "total power [W]");
        let data = HeatmapData::load(item.source.path(), &layout.unwrap()).unwrap();
        assert!(data.is_instance_power());
        assert_eq!(data.matched_instances(), 2);
        assert_eq!(data.unresolved_power_instances(), 3);
        assert_eq!(data.value(1, 0), Some(0.02));
        assert_eq!(
            data.bbox(1, 0),
            Some(Rect32 {
                lx: 100,
                ly: 200,
                hx: 105,
                hy: 207
            })
        );
        assert_eq!(data.core_pitch(), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn discovers_gdisplay_maps_with_and_without_layout_csv() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let root = fixture.0.join("power");
        let category = root.join("power_map");
        fs::create_dir_all(&category).unwrap();
        let display = category.join("total_power_w.gdisplay");
        fs::write(&display, b"placeholder").unwrap();
        fs::write(category.join("Total_Power_W.csv"), "1.0").unwrap();
        fs::write(category.join("extra.csv"), "2.0").unwrap();

        assert_eq!(
            power_map_root(&fixture.0.join("design.edb")),
            Some(root.clone())
        );
        let catalog = MapCatalog::discover_csv(&root).unwrap();
        assert_eq!(catalog.item_count(), 1);
        let (item, layout) = catalog.default_power_item().unwrap();
        assert!(layout.is_none());
        assert!(
            matches!(item.source, MapSource::Geometry(path, GeometryMapKind::Power) if path == display)
        );

        fs::write(category.join("layout.csv"), "layout").unwrap();
        let catalog = MapCatalog::discover_csv(&root).unwrap();
        assert_eq!(catalog.item_count(), 2);
        assert_eq!(
            catalog.default_power_item().unwrap().0.source.path(),
            display
        );
    }

    #[test]
    fn discovers_map_categories_from_csv_without_png_previews() {
        let root = temp_directory("map-catalog");
        let density = root.join("density_map");
        fs::create_dir_all(&density).unwrap();
        fs::write(density.join("place_density.csv"), b"0.0,1.0\n").unwrap();
        fs::write(
            density.join("layout.csv"),
            b"pixel_row,pixel_col,lx,ly,ux,uy\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("not_a_category")).unwrap();

        let catalog = MapCatalog::discover(&root).unwrap();

        assert_eq!(catalog.categories.len(), 1);
        assert_eq!(catalog.categories[0].id, "density_map");
        assert_eq!(catalog.categories[0].label, "DENSITY");
        assert_eq!(catalog.categories[0].items.len(), 1);
        assert_eq!(
            catalog.categories[0].items[0].source.path(),
            density.join("place_density.csv")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn loads_values_and_pixel_to_layout_coordinates() {
        let root = temp_directory("map-data");
        let values = root.join("density.csv");
        let layout = root.join("layout.csv");
        fs::write(&values, "0.0,0.5\n1.0,nan\n").unwrap();
        fs::write(
            &layout,
            "pixel_row,pixel_col,grid_x,grid_y,lx,ly,ux,uy\n\
             0,0,0,1,0,100,10,110\n\
             0,1,1,1,10,100,20,110\n\
             1,0,0,0,0,90,10,100\n\
             1,1,1,0,10,90,20,100\n",
        )
        .unwrap();

        let heatmap = HeatmapData::load(&values, &layout).unwrap();

        assert_eq!(heatmap.rows(), 2);
        assert_eq!(heatmap.columns(), 2);
        assert_eq!(heatmap.min(), 0.0);
        assert_eq!(heatmap.max(), 1.0);
        assert_eq!(heatmap.value(0, 1), Some(0.5));
        assert_eq!(heatmap.value(1, 1), None);
        assert_eq!(
            heatmap.bbox(0, 1),
            Some(Rect32 {
                lx: 10,
                ly: 100,
                hx: 20,
                hy: 110,
            })
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn egr_uses_the_same_rectangular_map_coordinates() {
        let root = temp_directory("egr-map-data");
        let values = root.join("egr_overflow.csv");
        let layout = root.join("egr_layout.csv");
        fs::write(&values, "1,2,3\n4,5,6\n").unwrap();
        fs::write(
            &layout,
            "pixel_row,pixel_col,grid_x,grid_y,lx,ly,ux,uy\n\
             0,0,0,1,0,10,10,20\n\
             0,1,1,1,10,10,20,20\n\
             0,2,2,1,20,10,30,20\n\
             1,0,0,0,0,0,10,10\n\
             1,1,1,0,10,0,20,10\n\
             1,2,2,0,20,0,30,10\n",
        )
        .unwrap();

        let heatmap = HeatmapData::load(&values, &layout).unwrap();
        assert_eq!(
            heatmap.bbox(0, 2),
            Some(Rect32 {
                lx: 20,
                ly: 10,
                hx: 30,
                hy: 20
            })
        );
        assert_eq!(
            heatmap.bbox(1, 0),
            Some(Rect32 {
                lx: 0,
                ly: 0,
                hx: 10,
                hy: 10
            })
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn core_pitch_handles_transposed_axes_and_degenerate_grids() {
        // Some generators write pixel_row stepping x and pixel_col stepping y.
        let root = temp_directory("egr-transposed-pitch");
        let values = root.join("values.csv");
        let layout = root.join("layout.csv");
        fs::write(&values, "1,2,3\n4,5,6\n7,8,9\n").unwrap();
        fs::write(
            &layout,
            "pixel_row,pixel_col,lx,ly,ux,uy\n\
             0,0,0,20,10,30\n\
             0,1,0,10,10,20\n\
             0,2,0,0,10,10\n\
             1,0,10,20,20,30\n\
             1,1,10,10,20,20\n\
             1,2,10,0,20,10\n\
             2,0,20,20,30,30\n\
             2,1,20,10,30,20\n\
             2,2,20,0,30,10\n",
        )
        .unwrap();

        let heatmap = HeatmapData::load(&values, &layout).unwrap();
        assert_eq!(heatmap.core_pitch(), Some((10, 10)));
        fs::remove_dir_all(root).unwrap();

        // A zero pitch must read as "unknown" so renderers keep every cell
        // instead of dropping the whole grid as a fake boundary ring.
        let zero_x_layout = (0..3)
            .flat_map(|r| {
                (0..3usize).map(move |c| {
                    (
                        (r, c),
                        Rect32 {
                            lx: 0,
                            ly: (c as i32) * 10,
                            hx: 0,
                            hy: (c as i32) * 10 + 10,
                        },
                    )
                })
            })
            .collect::<BTreeMap<_, _>>();
        let zero_x = HeatmapData {
            matched_instances: 0,
            unresolved_power_instances: 0,
            instance_power: false,
            ir_drop: false,
            values: vec![Some(1.0); 9],
            rows: 3,
            columns: 3,
            layout: zero_x_layout,
            min: 1.0,
            max: 1.0,
            peaks: Default::default(),
            spatial: Default::default(),
        };
        assert_eq!(zero_x.core_pitch(), None);
    }

    #[test]
    fn rejects_ragged_value_matrices() {
        let root = temp_directory("map-ragged");
        let values = root.join("density.csv");
        fs::write(&values, "0.0,0.5\n1.0\n").unwrap();

        let layout = root.join("layout.csv");
        fs::write(&layout, "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,1,1\n").unwrap();
        let error = HeatmapData::load(&values, &layout).unwrap_err();

        assert!(error.contains("expected 2"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn heatmap_gpu_texture_helpers() {
        let root = temp_directory("map-gpu-helpers");
        let values = root.join("values.csv");
        let layout = root.join("layout.csv");

        fs::write(&values, "0.0,1.0\n").unwrap();
        fs::write(
            &layout,
            "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,10,10\n0,1,10,0,20,10\n",
        )
        .unwrap();

        let heatmap = HeatmapData::load(&values, &layout).unwrap();
        assert_eq!(
            heatmap.overall_layout_bbox(),
            Some(Rect32 {
                lx: 0,
                ly: 0,
                hx: 20,
                hy: 10
            })
        );

        let rgba_turbo = heatmap.to_rgba_bytes(ColormapMode::Turbo);
        assert_eq!(rgba_turbo.len(), 2 * 4);

        let cell = heatmap.cell_at_world_point(Point32 { x: 15, y: 5 });
        assert_eq!(cell, Some((0, 1)));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn peak_cell_selects_densest_cluster() {
        let root = temp_directory("map-peak-cluster");
        let values = root.join("values.csv");
        let layout = root.join("layout.csv");

        // 3x3 grid:
        // [0.0, 0.0, 1.0] (isolated 1.0 at corner (0, 2))
        // [0.0, 1.0, 1.0] (dense cluster at (1,1)-(2,2))
        // [0.0, 1.0, 1.0]
        fs::write(&values, "0.0,0.0,1.0\n0.0,1.0,1.0\n0.0,1.0,1.0\n").unwrap();
        fs::write(
            &layout,
            "pixel_row,pixel_col,lx,ly,ux,uy\n\
             0,0,0,20,10,30\n0,1,10,20,20,30\n0,2,20,20,30,30\n\
             1,0,0,10,10,20\n1,1,10,10,20,20\n1,2,20,10,30,20\n\
             2,0,0,0,10,10\n2,1,10,0,20,10\n2,2,20,0,30,10\n",
        )
        .unwrap();

        let heatmap = HeatmapData::load(&values, &layout).unwrap();
        assert_eq!(heatmap.min(), 0.0);
        assert_eq!(heatmap.max(), 1.0);

        // In normal mode: peak is in the center of the dense cluster (1, 1) or (1, 2)/(2, 1)/(2, 2)
        // rather than the isolated (0, 2) corner.
        let peak = heatmap.peak_cell(false).unwrap();
        assert_eq!(heatmap.value(peak.0, peak.1), Some(1.0));
        assert_ne!(peak, (0, 2)); // Not the isolated corner
        assert!(peak == (1, 1) || peak == (1, 2) || peak == (2, 1) || peak == (2, 2));

        // In inverted mode (coldspot): finds minimum value
        let coldspot = heatmap.peak_cell(true).unwrap();
        assert_eq!(heatmap.value(coldspot.0, coldspot.1), Some(0.0));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn peak_cell_handles_checkered_striped_views() {
        let root = temp_directory("map-checkered");
        let values = root.join("values.csv");
        let layout = root.join("layout.csv");

        // 7x7 grid with standard cell alternating rows (checkered/striped):
        // Row 0: 1.0 everywhere
        // Row 1: 0.0 everywhere (gap)
        // Row 2: 1.0 everywhere
        // Row 3: 0.0 everywhere (gap)
        // Row 4: 1.0 everywhere
        // Row 5: 0.0 everywhere (gap)
        // Row 6: 1.0 everywhere, except dense block in center (2..4, 2..4)
        let mut val_str = String::new();
        let mut lay_str = String::from("pixel_row,pixel_col,lx,ly,ux,uy\n");
        for r in 0..7 {
            let is_cell_row = r % 2 == 0;
            let mut row_vals = Vec::new();
            for c in 0..7 {
                let v = if is_cell_row {
                    if (2..=4).contains(&r) && (2..=4).contains(&c) {
                        1.0 // center core cluster
                    } else {
                        0.8 // normal cell
                    }
                } else {
                    0.0 // gap
                };
                row_vals.push(format!("{v:.1}"));
                lay_str.push_str(&format!(
                    "{r},{c},{},{},{},{}\n",
                    c * 10,
                    (6 - r) * 10,
                    (c + 1) * 10,
                    (7 - r) * 10
                ));
            }
            val_str.push_str(&row_vals.join(","));
            val_str.push('\n');
        }

        fs::write(&values, val_str).unwrap();
        fs::write(&layout, lay_str).unwrap();

        let heatmap = HeatmapData::load(&values, &layout).unwrap();
        let peak = heatmap.peak_cell(false).unwrap();

        // Must pick the central dense cluster (row 2 or 4, col 2..4)
        assert_eq!(heatmap.value(peak.0, peak.1), Some(1.0));
        assert!(peak.0 == 2 || peak.0 == 4);
        assert!((2..=4).contains(&peak.1));

        fs::remove_dir_all(root).unwrap();
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GeometryMapKind {
    Grid,
    Power,
    Ir,
}
