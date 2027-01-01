// Reuse the Binary v3 reader's strided fixture and archive construction.
use std::mem::size_of;

#[allow(dead_code)]
#[path = "mod.rs"]
mod fixture;

use bytemuck::{bytes_of, Zeroable};
use eccdb_format::{BinaryV3ChunkType as Kind, *};
use fixture::{rect, Chunk, Sections};

pub use fixture::TestFile;

pub fn bundle(codec: BinaryCodec) -> TestFile {
    build_bundle(codec, fixture::fixture(), false, 0)
}

#[allow(dead_code)]
pub fn invalid_connectivity_bundle() -> TestFile {
    build_bundle(BinaryCodec::None, fixture::fixture(), false, 1)
}

#[allow(dead_code)]
pub fn analysis_bundle(drc_type: Option<u32>, clock_x: i32) -> TestFile {
    build_bundle(
        BinaryCodec::None,
        fixture::fixture_with_analysis("MET1", drc_type, clock_x),
        false,
        0,
    )
}

#[allow(dead_code)]
pub fn owner_variants_bundle() -> TestFile {
    build_bundle(BinaryCodec::None, fixture::fixture(), true, 0)
}

#[allow(dead_code)]
pub fn owner_variants_bundle_with_instance_name(instance_name: &[u8; 7]) -> TestFile {
    let mut chunks = fixture::fixture();
    let symbols = chunks
        .iter_mut()
        .find(|chunk| chunk.kind == Kind::SymbolTable as u32)
        .unwrap();
    let header: SymbolTableHeader =
        bytemuck::pod_read_unaligned(&symbols.bytes[..size_of::<SymbolTableHeader>()]);
    let offset = header.arena.offset as usize + b"top".len();
    let bytes = &mut symbols.bytes[offset..offset + instance_name.len()];
    assert_eq!(bytes, b"spacing");
    bytes.copy_from_slice(instance_name);
    build_bundle(BinaryCodec::None, chunks, true, 0)
}

// Native analysis checks the complete bundle directory before reading DRC.
// These tables are empty and the read-only viewer skips the private payloads.
fn add_empty_design_chunks(chunks: &mut Vec<Chunk>) {
    let mut routing = Sections::new::<CompactRoutingHeader>();
    let header = CompactRoutingHeader {
        wires: routing.table::<WirePod>(&[]),
        order: routing.table::<u32>(&[]),
        segments: routing.table::<RouteSegmentPod>(&[]),
        vias: routing.table::<RouteViaPod>(&[]),
        patches: routing.table::<RoutePatchPod>(&[]),
        points: routing.table::<RoutePointPod>(&[]),
        archive: routing.add(&[]),
    };
    chunks.push(Chunk {
        record_stride: size_of::<WirePod>() as u16,
        ..Chunk::public(Kind::DesignCompactRouting, routing.finish(header))
    });

    let mut geometry = Sections::new::<GeometryHeader>();
    let header = GeometryHeader {
        records: geometry.table::<GeometryPod>(&[]),
        points: geometry.table::<PointPod>(&[]),
        archive: geometry.add(&[]),
    };
    chunks.push(Chunk {
        record_stride: size_of::<GeometryPod>() as u16,
        ..Chunk::public(Kind::DesignGeometryPod, geometry.finish(header))
    });
    for kind in [Kind::DesignPinAccessOpaque, Kind::DesignHierOpaque] {
        chunks.push(Chunk::public(kind, Vec::new()));
    }
}

fn build_bundle(
    codec: BinaryCodec,
    mut chunks: Vec<Chunk>,
    owner_variants: bool,
    net_pin_index: u32,
) -> TestFile {
    add_empty_design_chunks(&mut chunks);

    let mut global = DesignGlobalPod::zeroed();
    global.design_name_sym = 1;
    global.dbu_per_micron = 1000;
    global.mfg_grid = 2;
    global.die_bbox = rect(-10, -10, 100, 100);
    global.core_bbox = rect(0, 0, 80, 80);
    global.instance_count = 1;
    global.net_count = 1;
    global.shape_count = 4;
    global.category_counts[RenderDrawingCategory::NetSignal.index()] = 3;
    global.category_counts[RenderDrawingCategory::InstanceStdCell.index()] = 1;
    chunks.push(Chunk::public(
        Kind::DesignGlobalPod,
        bytes_of(&global).to_vec(),
    ));

    let mut instance = InstancePod::zeroed();
    instance.name_sym = 2;
    instance.id = 81;
    instance.x = 30;
    instance.y = 40;
    instance.status = 1;
    let mut section = Sections::new::<InstanceTableHeader>();
    let records = section.table(&[instance]);
    let archive = section.add(&[]);
    chunks.push(Chunk::public(
        Kind::DesignInstancesPod,
        section.finish(InstanceTableHeader { records, archive }),
    ));

    let site = SitePod {
        name_sym: 1,
        width: 10,
        height: 10,
        site_class: 1,
        ..SitePod::zeroed()
    };
    chunks.push(Chunk {
        record_stride: size_of::<SitePod>() as u16,
        ..Chunk::public(Kind::LibSitesPod, bytes_of(&site).to_vec())
    });
    let mut section = Sections::new::<LibMastersHeader>();
    let masters = section.table(&[CellMasterPod {
        name_sym: 1,
        bbox: rect(0, 0, 10, 10),
        term_count: 1,
        obs_first: 1,
        obs_count: 1,
        flags: 14,
        ..CellMasterPod::zeroed()
    }]);
    let terms = section.table(&[MasterTermPod {
        name_sym: 3,
        rect_count: 1,
        ..MasterTermPod::zeroed()
    }]);
    let rectangles = section.table(&[
        LayerRectPod {
            bbox: rect(1, 2, 3, 4),
            layer_id: 7,
            flags: 0,
        },
        LayerRectPod {
            bbox: rect(3, 4, 8, 9),
            layer_id: 7,
            flags: 0,
        },
    ]);
    let polygons = section.table::<LayerPolygonPod>(&[]);
    let points = section.table::<PointPod>(&[]);
    let archive = section.add(&[]);
    chunks.push(Chunk::public(
        Kind::LibMastersPod,
        section.finish(LibMastersHeader {
            masters,
            terms,
            rectangles,
            polygons,
            points,
            archive,
        }),
    ));

    let mut section = Sections::new::<TechViasHeader>();
    let vias = section.table(&[TechViaPod {
        name_sym: 2,
        rect_count: 1,
        flags: 1,
        ..TechViaPod::zeroed()
    }]);
    let rectangles = section.table(&[LayerRectPod {
        bbox: rect(-1, -1, 1, 1),
        layer_id: 7,
        flags: 0,
    }]);
    chunks.push(Chunk::public(
        Kind::TechViasPod,
        section.finish(TechViasHeader { vias, rectangles }),
    ));

    let mut section = Sections::new::<NetlistCsrHeader>();
    let nets = section.table(&[NetPod {
        id: 90,
        name_sym: 1,
        flags: 0,
        r#use: 1,
        special: 0,
    }]);
    let block_terms = section.table::<BlockTermPod>(&[]);
    let block_pins = section.table::<BlockPinPod>(&[]);
    let pins = section.table(&[NetPinPod {
        special_net_index: NO_INDEX,
        ..NetPinPod::zeroed()
    }]);
    let net_pin_offsets = section.table(&[0u32, 1]);
    let net_pin_indices = section.table(&[net_pin_index]);
    let buses = section.table(&[BusPod {
        name_sym: 1,
        left: 1,
        right: 0,
        bit_count: 2,
        ..BusPod::zeroed()
    }]);
    let bus_bits = section.table(&[1u32, 0]);
    let archive = section.add(&[]);
    chunks.push(Chunk::public(
        Kind::DesignNetlistCsrPod,
        section.finish(NetlistCsrHeader {
            nets,
            block_terms,
            block_pins,
            pins,
            net_pin_offsets,
            net_pin_indices,
            buses,
            bus_bits,
            archive,
        }),
    ));

    let mut section = Sections::new::<FloorplanHeader>();
    let objects = section.table(&[
        FloorplanObjectPod {
            kind: 2,
            count_x: 10,
            step_x: 5,
            count: 1,
            ..FloorplanObjectPod::zeroed()
        },
        FloorplanObjectPod {
            kind: 5,
            name_sym: 1,
            first: 1,
            count: 1,
            ..FloorplanObjectPod::zeroed()
        },
    ]);
    let rectangles = section.table::<LayerRectPod>(&[]);
    let polygons = section.table::<LayerPolygonPod>(&[]);
    let points = section.table::<PointPod>(&[]);
    let refs = section.table(&[7u32, 0]);
    let archive = section.add(&[]);
    chunks.push(Chunk::public(
        Kind::DesignFloorplanPod,
        section.finish(FloorplanHeader {
            objects,
            rectangles,
            polygons,
            points,
            refs,
            archive,
        }),
    ));

    let mut section = Sections::new::<RenderLayerHeader>();
    let layers = section.table(&[
        RenderLayerDirectoryEntry {
            layer_id: 0,
            shape_count: 1,
            record_offset: 0,
            layer_bbox: rect(30, 40, 40, 50),
            category_counts: [0; 32],
        },
        RenderLayerDirectoryEntry {
            layer_id: 7,
            shape_count: 3,
            record_offset: size_of::<RenderShapePod>() as u64,
            layer_bbox: rect(-100_000, -100_000, 100_000, 100_000),
            category_counts: [0; 32],
        },
    ]);
    let shape = |id, bbox, domain: u32, owner, category: u32| RenderShapePod {
        shape_id: id,
        bbox,
        owner_index: owner,
        packed_meta: (domain << 3) | (category << 8),
        payload_or_aux: 0,
    };
    let shapes = section.table(&[
        shape(
            80,
            rect(30, 40, 40, 50),
            7,
            0,
            if owner_variants { 3 } else { 1 },
        ),
        shape(91, rect(-100_000, -100_000, 0, 0), 2, 1, 4),
        RenderShapePod {
            packed_meta: 3 | (2 << 3) | (4 << 8),
            payload_or_aux: 6 << 32,
            ..shape(92, rect(10, 10, 20, 20), 2, 1, 4)
        },
        RenderShapePod {
            packed_meta: (if owner_variants { 4 } else { 0 }) | (2 << 3) | (4 << 8),
            ..shape(93, rect(30, 30, 100_000, 100_000), 2, 1, 4)
        },
    ]);
    let points = section.strided(
        &[
            PointPod { x: 10, y: 10 },
            PointPod { x: 20, y: 10 },
            PointPod { x: 20, y: 14 },
            PointPod { x: 14, y: 14 },
            PointPod { x: 14, y: 20 },
            PointPod { x: 10, y: 20 },
        ],
        8,
    );
    let owners = section.table(&[
        RenderOwnerPod {
            entity_id: 81,
            object_index: 0,
            r#type: 7,
            reserved: [0; 3],
        },
        RenderOwnerPod {
            entity_id: 90,
            object_index: 0,
            r#type: 2,
            reserved: [0; 3],
        },
    ]);
    chunks.retain(|chunk| chunk.kind != Kind::RenderLayerShapesPod as u32);
    chunks.push(Chunk::public(
        Kind::RenderLayerShapesPod,
        section.finish(RenderLayerHeader {
            layers,
            shapes,
            points,
            owners,
        }),
    ));

    TestFile::new(&fixture::file_bytes(&chunks, codec))
}
