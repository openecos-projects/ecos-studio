// SPDX-License-Identifier: MulanPSL-2.0

use std::{borrow::Cow, sync::atomic::AtomicBool};

use bytemuck::{bytes_of, Zeroable};
use eccdb_format::{BinaryCodec, BinaryV3ChunkType as Kind, RenderDrawingCategory as Cat, *};
use eccdb_reader::{
    transform_point, transform_rect, EccdbError, EccdbFile, Orientation, PlacedGeometry,
};

use super::support::*;

fn open_bytes(bytes: &[u8]) -> (TestFile, eccdb_reader::Result<EccdbFile>) {
    let backing = TestFile::new(bytes);
    let result = open_snapshot(backing.path());
    (backing, result)
}

#[test]
fn standalone_reads_mapped_and_zlib_chunks_with_wider_tables() {
    for codec in [BinaryCodec::None, BinaryCodec::Zlib] {
        let (_backing, file) = open_bytes(&file_bytes(&fixture(), codec));
        let file = file.unwrap();
        assert_eq!(file.header().magic, MAGIC);
        assert_eq!(file.header().format_minor, 1);
        file.verify_file_hash().unwrap();
        file.validate_dependencies(TECH_HASH, LIB_HASH).unwrap();
        assert!(file.entry(Kind::TechRulesOpaque).is_none());
        assert_eq!(file.entries().last().unwrap().chunk_type, 0x8888);

        let bytes = file.chunk_bytes(Kind::SymbolTable).unwrap();
        assert!(matches!(bytes, Cow::Borrowed(_)));
        assert_eq!(
            bytes.as_ptr(),
            file.chunk_bytes(Kind::SymbolTable).unwrap().as_ptr()
        );
        let entry = file.entry(Kind::SymbolTable).unwrap();
        if codec == BinaryCodec::None {
            assert_eq!(
                bytes.as_ptr(),
                file.mapped_bytes()[entry.file_offset as usize..].as_ptr()
            );
        }
        let symbols = file.symbols().unwrap();
        assert_eq!(symbols.len(), 3);
        assert_eq!(symbols.design_symbol_count(), 3);
        assert_eq!(symbols.get(0).unwrap(), None);
        assert_eq!(symbols.get(4).unwrap(), None);
        assert_eq!(symbols.get(2).unwrap(), Some("spacing"));

        let tech = file.tech_layers().unwrap();
        assert_eq!(tech.stride(), 56);
        assert!(tech.as_slice().is_none());
        assert_eq!(tech.get(0).unwrap().width, 95);
        assert_eq!(
            symbols.get(tech.get(0).unwrap().name_sym).unwrap(),
            Some("M1")
        );

        let drc = file.drc().unwrap();
        let violation = drc.violations.get(0).unwrap();
        assert_eq!(
            drc.violation_names(violation).unwrap(),
            (Some("spacing"), Some("M1"))
        );
        assert_eq!(
            drc.violation_nets(violation).unwrap().as_slice().unwrap(),
            &[-1, 0]
        );
        let clock = file.clock_tree().unwrap();
        assert_eq!(clock.meta.dbu_per_micron, 1000);
        assert_eq!(clock.roots.as_slice().unwrap(), &[0]);
        assert_eq!(clock.nodes.get(0).unwrap().x, 120);
        assert_eq!(clock.string(0, 3).unwrap(), "clk");
        assert!(clock.string(2, 2).is_err());

        let overview = file.overview().unwrap();
        assert!(overview.tiles(0, 7).is_empty());
        let tiles = overview.tiles(2, 7);
        let tile = tiles.get(0).unwrap();
        assert_eq!(tiles.stride(), 120);
        assert!(tile.occupied_subtile(0, 0));
        assert!(tile.occupied_subtile(15, 15));
        assert!(!tile.occupied_subtile(16, 15));
        assert!(!tile.occupied_subtile(1, 0));
    }
}

#[test]
fn standalone_morton_preview_and_lazy_cancelled_viewport_queries() {
    let (_backing, file) = open_bytes(&file_bytes(&fixture(), BinaryCodec::None));
    let file = file.unwrap();
    let view = file.render().unwrap();
    let layer = view.layer(7).unwrap();
    assert!(layer.shapes.as_slice().is_none());
    assert_eq!(layer.shapes.stride(), 48);
    assert_eq!(layer.directory.category_counts[Cat::NetSignal.index()], 3);
    let line = layer.shapes.get(1).unwrap();
    assert_eq!(
        (
            line.kind(),
            line.owner_type(),
            line.drawing_category(),
            line.context_only(),
            line.flags()
        ),
        (1, 6, Some(Cat::NetSignal), true, 0x3ffff)
    );
    assert_eq!(
        view.shape_points(line)
            .unwrap()
            .unwrap()
            .as_slice()
            .unwrap(),
        &[PointPod { x: 0, y: 0 }, PointPod { x: 5, y: 5 }]
    );

    let whole = layer.directory.layer_bbox;
    let viewport = rect(-2, -2, 2, 2);
    let live = AtomicBool::new(false);
    let cancelled = AtomicBool::new(true);
    assert_eq!(view.query_layer_sample(7, whole, 2), [0, 2]);
    assert!(view.query_layer_sample(7, whole, 0).is_empty());
    assert_eq!(view.query_layer_prefix(7, whole, 1, &live), [0]);
    assert!(view
        .query_layer_prefix(7, viewport, 10, &cancelled)
        .is_empty());
    assert_eq!(view.trees_built(), 0);
    let mut hits = view.query_layer_prefix(7, viewport, 10, &live);
    hits.sort_unstable();
    assert_eq!(hits, [0, 1]);
    assert_eq!(view.trees_built(), 1);
    assert_eq!(view.query_layer_prefix(7, viewport, 1, &live).len(), 1);
    assert!(view
        .query_layer_prefix(7, viewport, 10, &cancelled)
        .is_empty());
}

#[test]
fn malformed_container_errors() {
    let original = file_bytes(&fixture(), BinaryCodec::None);

    let mut bad = original.clone();
    bad[0] ^= 1;
    assert!(matches!(open_bytes(&bad).1, Err(EccdbError::InvalidMagic)));

    let mut bad = original.clone();
    bad[8] = 4;
    assert!(matches!(
        open_bytes(&bad).1,
        Err(EccdbError::UnsupportedVersion { major: 4, .. })
    ));

    let mut bad = original.clone();
    bad[60] ^= 1;
    assert!(matches!(
        open_bytes(&bad).1,
        Err(EccdbError::HeaderCrcMismatch)
    ));

    let mut bad = original.clone();
    bad[48] ^= 1;
    fix_header_crc(&mut bad);
    assert!(matches!(
        open_bytes(&bad).1,
        Err(EccdbError::UnalignedOffset(_))
    ));

    let mut bad = original.clone();
    let toc = toc_offset(&bad);
    bad[toc + 16] ^= 1;
    assert!(matches!(
        open_bytes(&bad).1,
        Err(EccdbError::UnalignedOffset(65))
    ));

    let mut bad = original.clone();
    bad[toc + 40 + 16..toc + 40 + 24].copy_from_slice(&64u64.to_le_bytes());
    assert!(matches!(
        open_bytes(&bad).1,
        Err(EccdbError::MalformedTable("chunk bounds or order"))
    ));

    let mut bad = original.clone();
    bad[toc + 40..toc + 44].copy_from_slice(&(Kind::SymbolTable as u32).to_le_bytes());
    assert!(matches!(
        open_bytes(&bad).1,
        Err(EccdbError::MalformedTable("duplicate chunk type"))
    ));

    for len in [0, 63, original.len() - 1] {
        assert!(matches!(
            open_bytes(&original[..len]).1,
            Err(EccdbError::MalformedTable(_))
        ));
    }
}

#[test]
fn payload_checks_are_lazy_and_use_stored_bytes() {
    for codec in [BinaryCodec::None, BinaryCodec::Zlib] {
        let mut bytes = file_bytes(&fixture(), codec);
        bytes[64] ^= 1; // Symbol table payload.
        let (_backing, file) = open_bytes(&bytes);
        let file = file.unwrap();
        assert_eq!(file.tech_layers().unwrap().len(), 1);
        assert!(matches!(
            file.symbols(),
            Err(EccdbError::ChunkCrcMismatch(1))
        ));
        assert!(matches!(
            file.verify_file_hash(),
            Err(EccdbError::FileHashMismatch)
        ));
        assert!(matches!(
            file.validate_dependencies(TECH_HASH + 1, LIB_HASH),
            Err(EccdbError::DependencyHashMismatch {
                dependency: "technology",
                ..
            })
        ));
        assert!(matches!(
            file.validate_dependencies(TECH_HASH, LIB_HASH + 1),
            Err(EccdbError::DependencyHashMismatch {
                dependency: "library",
                ..
            })
        ));
    }
}

#[test]
fn unknown_optional_skipped_and_unknown_required_rejected() {
    let mut chunks = fixture();
    let optional = chunks.last_mut().unwrap();
    optional.kind = 0x10;
    let (_backing, file) = open_bytes(&file_bytes(&chunks, BinaryCodec::None));
    let file = file.unwrap();
    file.verify_file_hash().unwrap();
    assert!(matches!(file.routing(), Err(EccdbError::MissingChunk(0xa))));

    for code in [0x10, 0x8888] {
        let required = chunks.last_mut().unwrap();
        required.kind = code;
        required.flags = 0;
        assert!(matches!(
            open_bytes(&file_bytes(&chunks, BinaryCodec::None)).1,
            Err(EccdbError::MalformedTable("unknown required chunk type"))
        ));
    }
}

#[test]
fn invalid_table_count_and_codec_stream_are_rejected() {
    let mut chunks = fixture();
    chunks[0].bytes[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
    let (_backing, file) = open_bytes(&file_bytes(&chunks, BinaryCodec::None));
    assert!(matches!(
        file.unwrap().symbols(),
        Err(EccdbError::MalformedTable(_))
    ));

    let mut bytes = file_bytes(&fixture(), BinaryCodec::Zlib);
    let toc = toc_offset(&bytes);
    let stored_size = u64::from_le_bytes(bytes[toc + 24..toc + 32].try_into().unwrap()) - 1;
    let crc = crc32fast::hash(&bytes[64..64 + stored_size as usize]);
    bytes[toc + 24..toc + 32].copy_from_slice(&stored_size.to_le_bytes());
    bytes[toc + 12..toc + 16].copy_from_slice(&crc.to_le_bytes());
    let (_backing, file) = open_bytes(&bytes);
    assert!(matches!(
        file.unwrap().symbols(),
        Err(EccdbError::MalformedTable(_))
    ));

    let mut bytes = file_bytes(&fixture(), BinaryCodec::Zlib);
    let toc = toc_offset(&bytes);
    bytes[toc + 8] = 255;
    assert!(matches!(
        open_bytes(&bytes).1,
        Err(EccdbError::UnsupportedCodec(255))
    ));
}

#[test]
fn transforms_match_all_cpp_orientations() {
    use Orientation::*;
    let point = PointPod { x: 5, y: 9 };
    let origin = PointPod { x: 30, y: 40 };
    let inputs = [
        (N, (35, 49), (35, 49)),
        (W, (21, 45), (41, 45)),
        (S, (25, 31), (35, 51)),
        (E, (39, 35), (39, 45)),
        (FN, (25, 49), (35, 49)),
        (FW, (39, 45), (39, 45)),
        (FS, (35, 31), (35, 51)),
        (FE, (21, 35), (41, 45)),
    ];
    let mut masters = Sections::new::<LibMastersHeader>();
    let master_rows = masters.table(&[CellMasterPod {
        bbox: rect(-2, -3, 8, 17),
        term_count: 1,
        ..CellMasterPod::zeroed()
    }]);
    let terms = masters.table(&[MasterTermPod {
        polygon_count: 1,
        ..MasterTermPod::zeroed()
    }]);
    let rectangles = masters.table::<LayerRectPod>(&[]);
    let polygons = masters.table(&[LayerPolygonPod {
        layer_id: 7,
        first: 0,
        count: 1,
        flags: 3,
    }]);
    let points = masters.table(&[point]);
    let archive = masters.add(&[]);
    let bytes = masters.finish(LibMastersHeader {
        masters: master_rows,
        terms,
        rectangles,
        polygons,
        points,
        archive,
    });
    let chunk = Chunk::public(Kind::LibMastersPod, bytes);
    let (_backing, file) = open_bytes(&file_bytes(&[chunk], BinaryCodec::None));
    let file = file.unwrap();
    let masters = file.lib_masters().unwrap();

    for (orient, (x, y), (master_x, master_y)) in inputs {
        assert_eq!(
            transform_point(point, origin, orient).unwrap(),
            PointPod { x, y }
        );
        assert_eq!(
            transform_rect(rect(5, 9, 5, 9), origin, orient).unwrap(),
            rect(x, y, x, y)
        );
        let instance = InstancePod {
            x: origin.x,
            y: origin.y,
            orient: orient as u8,
            ..InstancePod::zeroed()
        };
        let placed = masters.expand_instance(&instance).unwrap();
        assert_eq!(
            placed.pins[0].geometry,
            [PlacedGeometry::Polygon {
                layer_id: 7,
                flags: 3,
                points: vec![PointPod {
                    x: master_x,
                    y: master_y
                }],
            }]
        );
    }
    assert!(matches!(
        transform_point(PointPod { x: i32::MIN, y: 0 }, PointPod::zeroed(), FN),
        Err(EccdbError::CoordinateOverflow)
    ));
    assert!(Orientation::try_from(8).is_err());

    // Keep zero-copy POD type loads independent of host numeric layout assumptions.
    assert_eq!(bytes_of(&point), &[5, 0, 0, 0, 9, 0, 0, 0]);
}
