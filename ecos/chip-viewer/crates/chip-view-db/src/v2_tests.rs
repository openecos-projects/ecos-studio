use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use bytemuck::Pod;
use chipgeom_format::{
    ClockEdgeKind, ClockEdgeRecord, ClockEdgeTransition, ClockNodeKind, ClockNodeRecord,
    ClockRecord, ClockTimingRecord, ClockTreeAnalysisSource, ClockTreeMetaRecord, ClockTreeStage,
    ClockTreeStatus, GeometryDeltaRecord, GeometryFileHeader, GeometryFileKind, GeometryMetaRecord,
    GeometryNameRecord, GeometrySidMapRecord, InstanceRecord, MasterGeomRecord,
    MasterLocalRectRecord, OwnerRef, OwnerType, Point32, Rect32, RectPayload, ShapeKind,
    ShapeRecord, ShapeState, ViaInstanceRecord, ViaLocalRectRecord, ViaMasterGeomRecord,
    WireSegmentRecord, CLOCK_NODE_OWNER_VALID, CLOCK_TIMING_ARRIVAL_VALID,
    CLOCK_TREE_SCHEMA_VERSION, GEOMETRY_FILE_HEADER_SIZE, GEOMETRY_FILE_MAGIC,
    GEOMETRY_SCHEMA_VERSION_V2, MASTER_LOCAL_RECT_OBS, MASTER_LOCAL_RECT_PIN,
    VIA_LOCAL_RECT_BOTTOM, VIA_LOCAL_RECT_CUT, VIA_LOCAL_RECT_TOP,
};
use regex::Regex;

use crate::{ChipViewDb, OwnerLocalInfo, ShapeGeometry};

fn temp_dir(name: &str) -> PathBuf {
    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "chip-view-db-v2-{name}-{}-{unique}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_bin<T: Pod>(path: &Path, kind: GeometryFileKind, records: &[T], reserved0: u64) {
    let raw = bytemuck::cast_slice::<T, u8>(records);
    let hdr = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION_V2,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: kind as u16,
        flags: 0,
        record_size: core::mem::size_of::<T>() as u32,
        record_count: records.len() as u64,
        payload_size: raw.len() as u64,
        reserved0,
        reserved1: 0,
    };
    let mut bytes = bytemuck::bytes_of(&hdr).to_vec();
    bytes.extend_from_slice(raw);
    std::fs::write(path, bytes).unwrap();
}

struct V2TestSnapshot {
    dir: PathBuf,
    manifest: PathBuf,
}

impl Drop for V2TestSnapshot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn build_v2_db_fixture(name: &str, include_wire: bool, include_empty_via: bool) -> V2TestSnapshot {
    let dir = temp_dir(name);
    let mut name_bytes = Vec::new();
    let mut name_records = Vec::new();
    let mut add_name = |kind: OwnerType, owner_id: u64, s: &str| -> u32 {
        let off = name_bytes.len() as u64;
        name_bytes.extend_from_slice(s.as_bytes());
        name_records.push(GeometryNameRecord {
            owner_type: kind as u8,
            owner_id,
            name_offset: off,
            name_size: s.len() as u32,
            ..Default::default()
        });
        name_records.len() as u32
    };

    let m_name = add_name(OwnerType::None, 0, "INVX1");
    let m_local = add_name(OwnerType::None, 0, "master:INVX1 site:SC9T");
    let pin_a = add_name(OwnerType::None, 0, "A");
    let pin_y = add_name(OwnerType::None, 0, "Y");
    let u0_name = add_name(OwnerType::None, 0, "u0");
    let u1_name = add_name(OwnerType::None, 0, "u1");
    let via_local = add_name(OwnerType::None, 0, "via:V12 master:V12");
    add_name(OwnerType::NetWireSegment, 50, "net_ab");
    let via_owner = ((OwnerType::NetWireSegment as u64) << 56) | 50;
    add_name(OwnerType::Via, via_owner, "net_ab");
    // Dynamic flat pin exception on u0/A (path0 = 0, pin_name = "A")
    add_name(OwnerType::InstancePinPortShape, 999, "A");

    let mut flat_shapes = Vec::new();
    let mut flat_owners = Vec::new();
    let mut flat_payload = Vec::new();
    let mut push_flat = |layer_id: u16, rect: Rect32, owner: OwnerRef| {
        let owner_index = flat_owners.len() as u32;
        flat_owners.push(owner);
        let id = flat_shapes.len() as u64 + 1;
        let payload_offset = flat_payload.len() as u64;
        flat_payload.extend_from_slice(bytemuck::bytes_of(&RectPayload { rect }));
        flat_shapes.push(ShapeRecord {
            id,
            version: 1,
            layer_id,
            kind: ShapeKind::Rect as u8,
            state: ShapeState::Alive as u8,
            owner_index,
            payload_offset,
            payload_size: 16,
            bbox: rect,
            ..Default::default()
        });
    };

    // Flat 0: Die
    push_flat(
        0,
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 1000,
            hy: 1000,
        },
        OwnerRef {
            owner_type: OwnerType::Die as u8,
            owner_id: 1,
            ..Default::default()
        },
    );
    // Flat 1: Dynamic pin rect for u0/A at (50..60, 50..60)
    push_flat(
        1,
        Rect32 {
            lx: 50,
            ly: 50,
            hx: 60,
            hy: 60,
        },
        OwnerRef {
            owner_type: OwnerType::InstancePinPortShape as u8,
            owner_id: 999,
            path0: 0,
            path1: 0,
            path2: 1,
            path3: 0,
            name_id: m_local,
            ..Default::default()
        },
    );

    // Master 0: INVX1 with pin A (0..10, 0..10), pin Y (30..40, 10..20), obs (10..30, 0..20)
    let master_rects = vec![
        MasterLocalRectRecord {
            layer_id: 1,
            kind: MASTER_LOCAL_RECT_PIN,
            pin_name_id: pin_a,
            local_rect: Rect32 {
                lx: 0,
                ly: 0,
                hx: 10,
                hy: 10,
            },
            path1: 0,
            path2: 0,
            path3: 0,
            ..Default::default()
        },
        MasterLocalRectRecord {
            layer_id: 1,
            kind: MASTER_LOCAL_RECT_PIN,
            pin_name_id: pin_y,
            local_rect: Rect32 {
                lx: 30,
                ly: 10,
                hx: 40,
                hy: 20,
            },
            path1: 1,
            path2: 0,
            path3: 0,
            ..Default::default()
        },
        MasterLocalRectRecord {
            layer_id: 3,
            kind: MASTER_LOCAL_RECT_OBS,
            pin_name_id: 0,
            local_rect: Rect32 {
                lx: 10,
                ly: 0,
                hx: 30,
                hy: 20,
            },
            path1: 0,
            path2: 0,
            path3: 0,
            ..Default::default()
        },
    ];
    let masters = vec![MasterGeomRecord {
        master_id: 0,
        name_id: m_name,
        width: 40,
        height: 20,
        rect_first: 0,
        rect_count: master_rects.len() as u32,
        pin_rect_count: 2,
        ..Default::default()
    }];

    // Via 0: normal 3-part via; Via 1: empty via template
    let via_rects = vec![
        ViaLocalRectRecord {
            layer_id: 1,
            part: VIA_LOCAL_RECT_BOTTOM,
            local_rect: Rect32 {
                lx: -5,
                ly: -5,
                hx: 5,
                hy: 5,
            },
            ..Default::default()
        },
        ViaLocalRectRecord {
            layer_id: 2,
            part: VIA_LOCAL_RECT_CUT,
            local_rect: Rect32 {
                lx: -2,
                ly: -2,
                hx: 2,
                hy: 2,
            },
            ..Default::default()
        },
        ViaLocalRectRecord {
            layer_id: 3,
            part: VIA_LOCAL_RECT_TOP,
            local_rect: Rect32 {
                lx: -6,
                ly: -6,
                hx: 6,
                hy: 6,
            },
            ..Default::default()
        },
    ];
    let vias = vec![
        ViaMasterGeomRecord {
            via_master_id: 0,
            local_name_id: via_local,
            rect_first: 0,
            rect_count: 3,
            local_bbox: Rect32 {
                lx: -6,
                ly: -6,
                hx: 6,
                hy: 6,
            },
            ..Default::default()
        },
        ViaMasterGeomRecord {
            via_master_id: 1,
            local_name_id: via_local,
            rect_first: 3,
            rect_count: 0,
            ..Default::default()
        },
    ];

    let wires = if include_wire {
        vec![WireSegmentRecord {
            owner_id: 50,
            path0: 0,
            path1: 0,
            path2: 0,
            layer_id: 1,
            flags: 0,
            is_special: 0,
            mask: 0,
            rect: Rect32 {
                lx: 130,
                ly: 110,
                hx: 310,
                hy: 120,
            },
        }]
    } else {
        Vec::new()
    };

    let mut via_instances = vec![ViaInstanceRecord {
        owner_id: via_owner,
        path0: 0,
        path1: 0,
        path2: 0,
        via_master_id: 0,
        x: 200,
        y: 115,
        orient: 0,
        ..Default::default()
    }];
    if include_empty_via {
        via_instances.push(ViaInstanceRecord {
            owner_id: via_owner,
            path0: 0,
            path1: 0,
            path2: 1,
            via_master_id: 1,
            x: 250,
            y: 115,
            orient: 0,
            ..Default::default()
        });
    }

    let mut next = flat_shapes.len() as u64 + 1;
    let wire_base = if wires.is_empty() { 0 } else { next };
    next += wires.len() as u64;
    let via_base = if via_instances.is_empty() { 0 } else { next };
    next += via_instances.len() as u64;

    let mut instances = vec![
        InstanceRecord {
            shape_id: next,
            owner_id: 100,
            path0: 0,
            master_id: 0,
            name_id: u0_name,
            local_name_id: m_local,
            x: 100,
            y: 100,
            orient: 0,
            bbox: Rect32 {
                lx: 100,
                ly: 100,
                hx: 140,
                hy: 120,
            },
            ..Default::default()
        },
        InstanceRecord {
            shape_id: next + 1,
            owner_id: 101,
            path0: 1,
            master_id: 0,
            name_id: u1_name,
            local_name_id: m_local,
            x: 300,
            y: 100,
            orient: 0,
            bbox: Rect32 {
                lx: 300,
                ly: 100,
                hx: 340,
                hy: 120,
            },
            ..Default::default()
        },
    ];
    next += instances.len() as u64;
    let _ = &mut instances;

    let sidmap: Vec<_> = flat_shapes
        .iter()
        .map(|s| GeometrySidMapRecord {
            shape_id: s.id,
            owner: flat_owners[s.owner_index as usize],
        })
        .collect();
    let meta = GeometryMetaRecord {
        shape_count: flat_shapes.len() as u64,
        owner_count: flat_owners.len() as u64,
        payload_size: flat_payload.len() as u64,
        name_record_count: name_records.len() as u64,
        name_payload_size: name_bytes.len() as u64,
        next_shape_id: next,
        ..Default::default()
    };

    write_bin(
        &dir.join("geometry.meta.bin"),
        GeometryFileKind::Meta,
        &[meta],
        0,
    );
    write_bin(
        &dir.join("geometry.shapes.bin"),
        GeometryFileKind::Shapes,
        &flat_shapes,
        0,
    );
    write_bin(
        &dir.join("geometry.owners.bin"),
        GeometryFileKind::Owners,
        &flat_owners,
        0,
    );
    write_bin(
        &dir.join("geometry.payload.bin"),
        GeometryFileKind::Payload,
        &flat_payload,
        0,
    );
    write_bin(
        &dir.join("geometry.names.bin"),
        GeometryFileKind::Names,
        &name_bytes,
        0,
    );
    write_bin(
        &dir.join("geometry.name_index.bin"),
        GeometryFileKind::NameIndex,
        &name_records,
        0,
    );
    write_bin(
        &dir.join("geometry.sidmap.bin"),
        GeometryFileKind::SidMap,
        &sidmap,
        0,
    );
    write_bin::<GeometryDeltaRecord>(
        &dir.join("geometry.delta.bin"),
        GeometryFileKind::Delta,
        &[],
        0,
    );
    write_bin(
        &dir.join("geometry.wires.bin"),
        GeometryFileKind::Wires,
        &wires,
        wire_base,
    );
    write_bin(
        &dir.join("geometry.masters.geom.bin"),
        GeometryFileKind::MasterGeomTable,
        &masters,
        0,
    );
    write_bin(
        &dir.join("geometry.masters.rects.bin"),
        GeometryFileKind::MasterGeomRects,
        &master_rects,
        0,
    );
    write_bin(
        &dir.join("geometry.vias.geom.bin"),
        GeometryFileKind::ViaGeomTable,
        &vias,
        0,
    );
    write_bin(
        &dir.join("geometry.vias.rects.bin"),
        GeometryFileKind::ViaGeomRects,
        &via_rects,
        0,
    );
    write_bin(
        &dir.join("geometry.instances.bin"),
        GeometryFileKind::Instances,
        &instances,
        0,
    );
    write_bin(
        &dir.join("geometry.vias.bin"),
        GeometryFileKind::ViaInstances,
        &via_instances,
        via_base,
    );

    // Clock tree linking node 1 to u1 bbox owner_index = flat_owners.len() + 1 = 3!
    let ct_strings = b"clk\0u1\0A\0INVX1".to_vec();
    let ct_clock = ClockRecord {
        clock_id: 0,
        master_clock_id: u32::MAX,
        root_node_first: 0,
        root_node_count: 1,
        node_first: 0,
        node_count: 2,
        edge_first: 0,
        edge_count: 1,
        name_offset: 0,
        name_size: 3,
        ..Default::default()
    };
    let ct_nodes = [
        ClockNodeRecord {
            node_id: 0,
            clock_id: 0,
            kind: ClockNodeKind::RootPort as u8,
            owner_index: u32::MAX,
            ..Default::default()
        },
        ClockNodeRecord {
            node_id: 1,
            clock_id: 0,
            kind: ClockNodeKind::Sink as u8,
            flags: CLOCK_NODE_OWNER_VALID,
            owner_index: (flat_owners.len() + 1) as u32,
            instance_offset: 4,
            instance_size: 2,
            pin_offset: 7,
            pin_size: 1,
            master_offset: 9,
            master_size: 5,
            ..Default::default()
        },
    ];
    let ct_edges = [ClockEdgeRecord {
        edge_id: 0,
        from_node: 0,
        to_node: 1,
        kind: ClockEdgeKind::Net as u8,
        polarity: ClockEdgeTransition::Rise as u8,
        ..Default::default()
    }];
    let ct_timing = [ClockTimingRecord {
        node_id: 1,
        predecessor_node: 0,
        source_edge: ClockEdgeTransition::Rise as u8,
        local_edge: ClockEdgeTransition::Rise as u8,
        flags: CLOCK_TIMING_ARRIVAL_VALID,
        arrival_ns: 0.25,
        ..Default::default()
    }];
    let ct_meta = ClockTreeMetaRecord {
        schema_version: CLOCK_TREE_SCHEMA_VERSION,
        stage: ClockTreeStage::Cts as u16,
        status: ClockTreeStatus::CompleteTiming as u16,
        analysis_source: ClockTreeAnalysisSource::CtsFastSta as u16,
        node_count: ct_nodes.len() as u64,
        edge_count: ct_edges.len() as u64,
        timing_count: ct_timing.len() as u64,
        string_size: ct_strings.len() as u64,
        clock_count: 1,
        root_count: 1,
        ..Default::default()
    };
    let mut ct_meta_raw = bytemuck::bytes_of(&ct_meta).to_vec();
    ct_meta_raw.extend_from_slice(bytemuck::bytes_of(&ct_clock));
    ct_meta_raw.extend_from_slice(&0u32.to_le_bytes());
    let ct_meta_hdr = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION_V2,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: GeometryFileKind::ClockTreeMeta as u16,
        record_size: core::mem::size_of::<ClockTreeMetaRecord>() as u32,
        record_count: 1,
        payload_size: ct_meta_raw.len() as u64,
        ..Default::default()
    };
    let mut ct_meta_bytes = bytemuck::bytes_of(&ct_meta_hdr).to_vec();
    ct_meta_bytes.extend_from_slice(&ct_meta_raw);
    std::fs::write(dir.join("geometry.clock_tree.meta.bin"), ct_meta_bytes).unwrap();
    write_bin(
        &dir.join("geometry.clock_tree.nodes.bin"),
        GeometryFileKind::ClockTreeNodes,
        &ct_nodes,
        0,
    );
    write_bin(
        &dir.join("geometry.clock_tree.edges.bin"),
        GeometryFileKind::ClockTreeEdges,
        &ct_edges,
        0,
    );
    write_bin(
        &dir.join("geometry.clock_tree.timing.bin"),
        GeometryFileKind::ClockTreeTiming,
        &ct_timing,
        0,
    );
    write_bin(
        &dir.join("geometry.clock_tree.strings.bin"),
        GeometryFileKind::ClockTreeStrings,
        &ct_strings,
        0,
    );

    std::fs::write(
        dir.join("geometry.layers.txt"),
        "layer_id\torder\ttype\tdirection\twidth\tpitch_x\tpitch_y\tname\n\
         1\t1\trouting\thorizontal\t10\t20\t20\tM1\n\
         2\t2\tcut\tunknown\t4\t0\t0\tV1\n\
         3\t3\trouting\tvertical\t10\t20\t20\tM2\n",
    )
    .unwrap();
    std::fs::write(
        dir.join("geometry.sites.txt"),
        "name\tclass\tsymmetry\torient\twidth\theight\tis_overlap\n",
    )
    .unwrap();
    std::fs::write(dir.join("geometry.masters.txt"), "name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\nINVX1\tCORE\tSC9T\tX\t0\t0\t40\t20\t2\t1\n").unwrap();
    std::fs::write(dir.join("geometry.vias.txt"), "name\tmaster\ttype\trule\tbottom\tcut\ttop\tcut_width\tcut_height\tcut_spacing_x\tcut_spacing_y\tenclosure_bottom_x\tenclosure_bottom_y\tenclosure_top_x\tenclosure_top_y\trows\tcols\tdefault\n").unwrap();
    std::fs::write(
        dir.join("geometry.grids.txt"),
        "type\tindex\tdirection\tstart\tstep\tcount\twidth\tlayers\n\
         track\t0\tx\t500\t100\t2\t2\tM1\n",
    )
    .unwrap();
    std::fs::write(
        dir.join("geometry.connectivity.txt"),
        "net\tkind\tendpoint_type\tinstance\tpin\tmaster\tpin_direction\n\
         net_ab\tsignal\tinstance\tu0\tY\tINVX1\toutput\n\
         net_ab\tsignal\tinstance\tu1\tA\tINVX1\tinput\n",
    )
    .unwrap();
    std::fs::write(
        dir.join("geometry.nets.txt"),
        "name\tkind\nnet_ab\tsignal\n",
    )
    .unwrap();
    std::fs::write(
        dir.join("geometry.buses.txt"),
        "name\ttype\tleft\tright\tnet_count\tpin_count\tnets\tpins\n",
    )
    .unwrap();
    std::fs::write(
        dir.join("geometry.groups.txt"),
        "name\tregion\tinstance_count\tinstances\n",
    )
    .unwrap();

    let manifest = dir.join("geometry.manifest");
    std::fs::write(
        &manifest,
        format!(
            "schema_version=2\n\
             shape_count={}\n\
             owner_count={}\n\
             payload_size={}\n\
             wire_count={}\n\
             instance_count={}\n\
             via_instance_count={}\n\
             master_geom_count={}\n\
             via_geom_count={}\n\
             meta=geometry.meta.bin\n\
             shapes=geometry.shapes.bin\n\
             owners=geometry.owners.bin\n\
             payload=geometry.payload.bin\n\
             names=geometry.names.bin\n\
             name_index=geometry.name_index.bin\n\
             sidmap=geometry.sidmap.bin\n\
             delta=geometry.delta.bin\n\
             wires=geometry.wires.bin\n\
             masters_geom=geometry.masters.geom.bin\n\
             masters_rects=geometry.masters.rects.bin\n\
             vias_geom=geometry.vias.geom.bin\n\
             vias_rects=geometry.vias.rects.bin\n\
             instances=geometry.instances.bin\n\
             via_instances=geometry.vias.bin\n\
             layers=geometry.layers.txt\n\
             sites=geometry.sites.txt\n\
             masters=geometry.masters.txt\n\
             vias=geometry.vias.txt\n\
             grids=geometry.grids.txt\n\
             connectivity=geometry.connectivity.txt\n\
             nets=geometry.nets.txt\n\
             buses=geometry.buses.txt\n\
             groups=geometry.groups.txt\n\
             clock_tree_schema_version=1\n\
             clock_tree_meta=geometry.clock_tree.meta.bin\n\
             clock_tree_nodes=geometry.clock_tree.nodes.bin\n\
             clock_tree_edges=geometry.clock_tree.edges.bin\n\
             clock_tree_timing=geometry.clock_tree.timing.bin\n\
             clock_tree_strings=geometry.clock_tree.strings.bin\n",
            flat_shapes.len(),
            flat_owners.len(),
            flat_payload.len(),
            wires.len(),
            instances.len(),
            via_instances.len(),
            masters.len(),
            vias.len(),
        ),
    )
    .unwrap();
    V2TestSnapshot { dir, manifest }
}

#[test]
fn v2_dense_shape_lookup_and_sparse_empty_via_fallback() {
    let dense_fix = build_v2_db_fixture("dense", true, false);
    let db = ChipViewDb::open(&dense_fix.manifest).unwrap();
    assert_eq!(db.shape_index.dense_base, Some(1));
    assert!(db.shape_index.by_id.is_empty());
    assert_eq!(db.view_tile_count(), 0);
    assert!(db
        .query_view_tiles(
            0,
            1,
            Rect32 {
                lx: 0,
                ly: 0,
                hx: 1000,
                hy: 1000
            }
        )
        .is_empty());

    let sparse_fix = build_v2_db_fixture("sparse", true, true);
    let db_sparse = ChipViewDb::open(&sparse_fix.manifest).unwrap();
    assert_eq!(db_sparse.shape_index.dense_base, None);
    assert!(!db_sparse.shape_index.by_id.is_empty());
    for shape in db_sparse.snapshot().shapes() {
        assert_eq!(db_sparse.find_shape(shape.id).map(|s| s.id), Some(shape.id));
    }
}

#[test]
fn v2_bbox_owner_prefix_names_endpoints_and_flat_pin_union() {
    let fix = build_v2_db_fixture("names", true, false);
    let db = ChipViewDb::open(&fix.manifest).unwrap();

    // Clock owner_index maps directly to u1 bbox owner!
    let ct = db.snapshot().clock_tree().unwrap().unwrap();
    let owner = &db.snapshot().owners()[ct.nodes[1].owner_index as usize];
    assert_eq!(owner.owner_type, OwnerType::InstanceBBox as u8);
    assert_eq!(db.owner_name(owner), Some("u1"));
    let local = OwnerLocalInfo::parse(db.owner_local_name(owner).unwrap()).unwrap();
    assert_eq!(local.field("master"), Some("INVX1"));
    assert_eq!(local.field("site"), Some("SC9T"));

    // Endpoint lookup separates u0/A vs u1/A, AND unions u0/A flat + template pin rects!
    let u0_a_ids = db.query_endpoint_pin_name("u0", "A");
    let u1_a_ids = db.query_endpoint_pin_name("u1", "A");
    assert_eq!(
        u0_a_ids.len(),
        2,
        "u0/A must include both flat dynamic rect and template rect"
    );
    assert_eq!(
        u1_a_ids.len(),
        1,
        "u1/A must only include u1's template rect"
    );

    let resolved = db.resolve_endpoint_pins(&[("u0", "A"), ("u1", "A")]);
    assert_eq!(
        resolved[0].pin_bbox,
        Some(Rect32 {
            lx: 50,
            ly: 50,
            hx: 110,
            hy: 110,
        })
    );
    assert_eq!(
        resolved[1].pin_bbox,
        Some(Rect32 {
            lx: 300,
            ly: 100,
            hx: 310,
            hy: 110,
        })
    );
    assert_eq!(
        resolved[1].instance_bbox,
        Some(Rect32 {
            lx: 300,
            ly: 100,
            hx: 340,
            hy: 120,
        })
    );

    // Owner search (cold & regex) finds instances and nets
    let u1_shapes = db.query_owner_name("u1");
    assert!(!u1_shapes.is_empty());
    let regex_hits = db.query_owner_name_pattern(&Regex::new("^u[01]$").unwrap());
    assert!(regex_hits.len() >= 2);
}

#[test]
fn v2_unrouted_guides_and_spatial_picking_work() {
    // Without routed wires, net_ab produces an unrouted net guide connecting u0/Y and u1/A!
    let unrouted = build_v2_db_fixture("unrouted", false, false);
    let db_unrouted = ChipViewDb::open(&unrouted.manifest).unwrap();
    let guides = db_unrouted.unrouted_net_guides();
    assert_eq!(guides.len(), 1);
    assert_eq!(guides[0].net_name, "net_ab");

    // With routed wire on net_ab, unrouted guide is suppressed!
    let routed = build_v2_db_fixture("routed", true, false);
    let db_routed = ChipViewDb::open(&routed.manifest).unwrap();
    assert!(db_routed.unrouted_net_guides().is_empty());

    // Picking finds both hydrated wire rects and synthesized track grid lines!
    let wire_hits = db_routed.query_layers_at_point(&[1], Point32 { x: 150, y: 115 });
    assert!(!wire_hits.is_empty());
    let grid_hits = db_routed.query_layers_at_point(&[1], Point32 { x: 500, y: 500 });
    assert_eq!(grid_hits.len(), 1);
    let grid_shape = db_routed.find_shape(grid_hits[0]).unwrap();
    assert!(matches!(
        db_routed.shape_geometry(grid_shape),
        ShapeGeometry::Line(_)
    ));

    // Prewarmed window query matches full scan on M1
    let full = db_routed.query_layer_intersect(
        1,
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 1000,
            hy: 1000,
        },
    );
    db_routed.prewarm_render_indexes();
    let cached = db_routed.query_layer_intersect(
        1,
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 1000,
            hy: 1000,
        },
    );
    assert_eq!(full, cached);
}
