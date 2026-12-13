use anyhow::{Context, Result as AnyResult};
use memmap2::{Mmap, MmapOptions};
use std::{fs::File, path::Path, sync::Arc};

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct MapGridCell {
        index: usize,
        bounds: [i32; 4],
        value: f64,
    }

    struct MapGrid {
        rows: usize,
        columns: usize,
        cells: Vec<MapGridCell>,
        minimum: f64,
        maximum: f64,
        ir: bool,
        power: bool,
        unresolved_power_instances: u64,
    }

    struct CsvMapCell {
        row: usize,
        column: usize,
        bounds: [i32; 4],
    }

    struct CsvMap {
        rows: usize,
        columns: usize,
        values: Vec<f64>,
        layout: Vec<CsvMapCell>,
        minimum: f64,
        maximum: f64,
        power: bool,
        matched_instances: usize,
        unresolved_power_instances: u64,
    }

    struct MapCellKey {
        row: usize,
        column: usize,
    }

    struct MapCellHit {
        found: bool,
        row: usize,
        column: usize,
    }

    struct CsvMapFile {
        name: Vec<u8>,
    }

    struct CsvMapCategory {
        name: Vec<u8>,
        has_layout: bool,
        files: Vec<CsvMapFile>,
    }

    struct CsvMapCatalog {
        categories: Vec<CsvMapCategory>,
        warnings: Vec<String>,
    }

    struct DisplayCatalogAsset {
        key: String,
        kind: String,
        group: String,
        label: String,
        layer: String,
        has_units: bool,
        dbu_per_micron: u64,
    }

    struct DisplayAssetSummary {
        metadata_json: String,
        count: usize,
    }

    struct DisplayMapItem {
        asset_index: usize,
        label: String,
    }

    struct DisplayMapGroup {
        label: String,
        items: Vec<DisplayMapItem>,
    }

    unsafe extern "C++" {
        include!("map_grid.h");
        type MapSpatialIndex;
        fn build_map_spatial_index(
            cells: &[CsvMapCell],
            rows: usize,
            columns: usize,
            half_open: bool,
        ) -> UniquePtr<MapSpatialIndex>;
        fn pitch(self: &MapSpatialIndex) -> [i64; 2];
        fn pick(self: &MapSpatialIndex, x: i32, y: i32) -> MapCellHit;
        fn visible(self: &MapSpatialIndex, bounds: &[i64; 4]) -> Vec<MapCellKey>;
        fn read_map_grid(bytes: &[u8]) -> Result<MapGrid>;
        fn describe_display_asset(bytes: &[u8]) -> Result<DisplayAssetSummary>;
        fn read_em_map(bytes: &[u8]) -> Result<MapGrid>;
        fn read_replay_power_cells(bytes: &[u8]) -> Result<Vec<MapGridCell>>;
        fn parse_csv_map(values: &str, layout: &str, metadata: &[u8]) -> Result<CsvMap>;
        fn scan_csv_maps(root: &[u8]) -> Result<CsvMapCatalog>;
        fn resolve_display_catalog(
            assets: &[DisplayCatalogAsset],
            has_units: bool,
            dbu_per_micron: u32,
        ) -> Result<Vec<usize>>;
        fn group_display_maps(
            assets: &[DisplayCatalogAsset],
            replay: bool,
            has_design: bool,
        ) -> Vec<DisplayMapGroup>;
        fn map_peaks(
            values: &[f64],
            located: &[usize],
            columns: usize,
            minimum: f64,
            maximum: f64,
            invert: bool,
        ) -> Vec<usize>;
    }
}

pub use ffi::{
    build_map_spatial_index, map_peaks, read_em_map, read_map_grid, read_replay_power_cells,
    CsvMapCell, MapGrid, MapSpatialIndex,
};
pub use ffi::{group_display_maps, DisplayCatalogAsset};

#[derive(Clone, Debug)]
pub struct DisplayAsset {
    bytes: Arc<Mmap>,
    pub metadata: serde_json::Value,
    pub count: usize,
}

impl DisplayAsset {
    pub fn open(path: &Path) -> AnyResult<Self> {
        let file =
            File::open(path).with_context(|| format!("Open display asset {}", path.display()))?;
        // Publishers commit immutable display files before announcing the manifest.
        let bytes = Arc::new(unsafe { MmapOptions::new().map(&file)? });
        let summary = ffi::describe_display_asset(&bytes)?;
        Ok(Self {
            bytes,
            metadata: serde_json::from_str(&summary.metadata_json)?,
            count: summary.count,
        })
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }
}

pub fn merge_display_catalog(
    assets: &[DisplayCatalogAsset],
    units: Option<u32>,
) -> Result<Vec<usize>, cxx::Exception> {
    ffi::resolve_display_catalog(assets, units.is_some(), units.unwrap_or_default())
}

pub type MapSpatialIndexHandle = cxx::UniquePtr<MapSpatialIndex>;

// Construction finishes before publication. Concurrent readers only use const queries.
unsafe impl Send for MapSpatialIndex {}
unsafe impl Sync for MapSpatialIndex {}

impl std::fmt::Debug for MapSpatialIndex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MapSpatialIndex")
            .field("pitch", &self.pitch())
            .finish_non_exhaustive()
    }
}

pub fn read_csv_map(values: &[u8], layout: &[u8], metadata: &[u8]) -> Result<ffi::CsvMap, String> {
    let values =
        std::str::from_utf8(values).map_err(|error| format!("Invalid map CSV UTF-8: {error}"))?;
    let layout = std::str::from_utf8(layout)
        .map_err(|error| format!("Invalid map layout UTF-8: {error}"))?;
    ffi::parse_csv_map(values, layout, metadata).map_err(|error| error.to_string())
}

pub fn discover_csv_maps(root: &std::path::Path) -> Result<ffi::CsvMapCatalog, cxx::Exception> {
    #[cfg(unix)]
    let path = {
        use std::os::unix::ffi::OsStrExt;
        root.as_os_str().as_bytes()
    };
    #[cfg(windows)]
    let path = {
        use std::os::windows::ffi::OsStrExt;
        root.as_os_str()
            .encode_wide()
            .flat_map(u16::to_ne_bytes)
            .collect::<Vec<_>>()
    };
    ffi::scan_csv_maps(path.as_ref())
}

pub fn csv_map_filename(name: Vec<u8>) -> std::ffi::OsString {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        std::ffi::OsString::from_vec(name)
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        let units: Vec<_> = name
            .chunks_exact(2)
            .map(|pair| u16::from_ne_bytes([pair[0], pair[1]]))
            .collect();
        std::ffi::OsString::from_wide(&units)
    }
}
