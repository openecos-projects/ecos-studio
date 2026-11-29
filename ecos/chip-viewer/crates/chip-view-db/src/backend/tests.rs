use std::cell::Cell;
use std::sync::Arc;

use chip_model::{
    GeometryNameRecord, LinePayload, OwnerType, Point32, QueryPrefixLimits, Rect32, ShapeGeometry,
    ShapeGeometryProvider, ShapeKind, ShapeState,
};

use super::*;
use crate::ChipViewDb;

#[derive(Default)]
struct MemoryBackend {
    metadata: DesignMetadata,
    paths: Vec<PathBuf>,
    shapes: Vec<ShapeRecord>,
    owners: Vec<OwnerRef>,
    names: Vec<GeometryNameRecord>,
    tiles: Vec<GeometryViewTileRecord>,
    drc: Vec<chip_model::DrcViolation>,
}

impl ChipViewBackend for MemoryBackend {
    fn design_metadata(&self) -> &DesignMetadata {
        &self.metadata
    }

    fn source_path(&self) -> &Path {
        &self.paths[0]
    }

    fn watch_paths(&self) -> &[PathBuf] {
        &self.paths
    }

    fn shapes(&self) -> &[ShapeRecord] {
        &self.shapes
    }

    fn owners(&self) -> &[OwnerRef] {
        &self.owners
    }

    fn shape_geometry(&self) -> ShapeGeometryView<'_> {
        ShapeGeometryView::Provider(self)
    }

    fn owner_names(&self) -> OwnerNames<'_> {
        OwnerNames::new(&self.names, b"clk")
    }

    fn view_tile_records(&self) -> &[GeometryViewTileRecord] {
        &self.tiles
    }

    fn drc_source(&self) -> Option<DrcSource<'_>> {
        Some(DrcSource::Violations(&self.drc))
    }
}

impl ShapeGeometryProvider for MemoryBackend {
    fn geometry(&self, shape: &ShapeRecord) -> ShapeGeometry {
        ShapeGeometry::Line(LinePayload {
            begin: Point32 {
                x: shape.bbox.lx,
                y: shape.bbox.ly,
            },
            end: Point32 {
                x: shape.bbox.hx,
                y: shape.bbox.hy,
            },
            width: 2,
            flags: 0,
        })
    }
}

fn bbox(lx: i32, hx: i32) -> Rect32 {
    Rect32 {
        lx,
        ly: 0,
        hx,
        hy: 4,
    }
}

fn memory_backend(count: i32) -> MemoryBackend {
    MemoryBackend {
        metadata: DesignMetadata {
            dbu_per_micron: Some(2000),
            ..Default::default()
        },
        paths: vec![PathBuf::from("memory.design")],
        shapes: (0..count)
            .map(|i| ShapeRecord {
                id: (count - i) as u64,
                layer_id: 3,
                kind: ShapeKind::Line as u8,
                state: ShapeState::Alive as u8,
                bbox: bbox(i * 10, i * 10 + 5),
                ..Default::default()
            })
            .collect(),
        owners: vec![OwnerRef {
            owner_type: OwnerType::NetWireSegment as u8,
            owner_id: 42,
            name_id: 1,
            ..Default::default()
        }],
        names: vec![GeometryNameRecord {
            owner_type: OwnerType::NetWireSegment as u8,
            owner_id: 42,
            name_size: 3,
            ..Default::default()
        }],
        tiles: vec![GeometryViewTileRecord {
            lod_level: 2,
            layer_id: 3,
            shape_count: count as u32,
            bbox: bbox(i32::MIN, i32::MAX),
            ..Default::default()
        }],
        ..Default::default()
    }
}

#[test]
fn custom_backend_exposes_borrowed_geometry_metadata_and_overview_records() {
    let backend = Box::new(memory_backend(10));
    let shapes_ptr = backend.shapes.as_ptr();
    let tiles_ptr = backend.tiles.as_ptr();
    let db = ChipViewDb::from_backend(backend);
    assert_eq!(db.shape_records().as_ptr(), shapes_ptr);
    assert_eq!(db.design_metadata().dbu_per_micron, Some(2000));
    assert_eq!(db.source_path(), Path::new("memory.design"));
    assert_eq!(db.watch_paths(), &[PathBuf::from("memory.design")]);
    assert!(matches!(db.drc_source(), Some(DrcSource::Violations([]))));
    let tiles = db.query_view_tiles(2, 3, bbox(0, 5));
    assert_eq!(tiles.len(), 1);
    assert!(std::ptr::eq(tiles[0], tiles_ptr));
    let shape = db.find_shape(10).unwrap();
    assert_eq!(
        db.owner_local_name(db.owner_for_shape(shape).unwrap()),
        Some("clk")
    );
    assert_eq!(db.query_owner_name("clk"), (1..=10).collect::<Vec<_>>());
    assert_eq!(
        db.shape_geometry(shape),
        ShapeGeometry::Line(LinePayload {
            begin: Point32 { x: 0, y: 0 },
            end: Point32 { x: 5, y: 4 },
            width: 2,
            flags: 0,
        })
    );
}

#[test]
fn custom_backend_queries_keep_cold_sampling_and_reuse_overlapping_windows() {
    let db = ChipViewDb::from_backend(Box::new(memory_backend(10)));
    assert_eq!(
        db.query_layer_intersect_sample(3, bbox(0, 95), 2).ids,
        [9, 10]
    );
    assert_eq!(db.layer_index.initialized_spatial_tree_count(), 0);

    assert_eq!(
        db.query_cached_layer_intersect(3, bbox(0, 95)),
        (1..=10).collect::<Vec<_>>()
    );
    assert_eq!(db.layer_index.initialized_spatial_tree_count(), 0);
    let limits = QueryPrefixLimits {
        max_results: 2,
        max_candidates: 3,
    };
    assert!(db
        .try_query_layer_intersect_prefix_with_cancel(3, bbox(0, 20), limits, || false)
        .is_none());
    assert_eq!(db.layer_index.initialized_spatial_tree_count(), 0);

    let db = ChipViewDb::from_backend(Box::new(memory_backend(10)));
    let bounds = bbox(20, 45);
    let first = db.query_cached_layer_record_indices(3, bounds);
    let repeated = db.query_cached_layer_record_indices(3, bounds);
    assert!(Arc::ptr_eq(&first, &repeated));
    assert_eq!(
        db.shape_records_at(&first)
            .map(|shape| shape.id)
            .collect::<Vec<_>>(),
        [6, 7, 8]
    );
    assert_eq!(
        db.query_cached_layer_intersect(3, bbox(35, 60)),
        [4, 5, 6, 7]
    );
    assert_eq!(db.layer_index.initialized_spatial_tree_count(), 1);
}

#[test]
fn custom_backend_prefix_can_cancel_between_candidate_batches() {
    let db = ChipViewDb::from_backend(Box::new(memory_backend(9000)));
    let calls = Cell::new(0);
    let limits = QueryPrefixLimits {
        max_results: 2,
        max_candidates: 9000,
    };
    let result =
        db.try_query_layer_intersect_prefix_with_cancel(3, bbox(0, 100_000), limits, || {
            calls.set(calls.get() + 1);
            calls.get() < 3
        });
    assert_eq!(result, None);
    assert_eq!(calls.get(), 3);
    assert_eq!(db.layer_index.initialized_spatial_tree_count(), 0);
}
