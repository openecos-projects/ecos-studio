//! End-to-end tests through the public database API and actual mmap sidecars.
use super::*;
use chipgeom_format::{
    GeometryFileHeader, GeometryFileKind, GeometryMetaRecord, GeometryNameRecord,
    GeometrySidMapRecord, InstanceRecord, MasterGeomRecord, MasterLocalRectRecord,
    ViaInstanceRecord, ViaLocalRectRecord, ViaMasterGeomRecord, WireSegmentRecord,
    GEOMETRY_FILE_HEADER_SIZE, GEOMETRY_FILE_MAGIC, GEOMETRY_SCHEMA_VERSION_V2,
};
use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use PrimitiveDetailMode::{FullDetail, OverviewOnly};

fn rect(lx: i32, ly: i32, hx: i32, hy: i32) -> Rect32 {
    Rect32 { lx, ly, hx, hy }
}

fn write<T: Pod>(path: &Path, kind: GeometryFileKind, rows: &[T]) {
    write_table(path, kind, rows, 0);
}

fn write_table<T: Pod>(path: &Path, kind: GeometryFileKind, rows: &[T], reserved0: u64) {
    let header = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION_V2,
        reserved0,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: kind as u16,
        record_size: size_of::<T>() as u32,
        record_count: rows.len() as u64,
        payload_size: size_of_val(rows) as u64,
        ..Default::default()
    };
    let mut bytes = bytemuck::bytes_of(&header).to_vec();
    bytes.extend_from_slice(bytemuck::cast_slice(rows));
    fs::write(path, bytes).unwrap();
}

fn snapshot_fixture(
    flat_count: u64,
    instance_count: u64,
    master_count: u64,
    setup: impl FnOnce(&Path) -> &'static str,
    run: impl FnOnce(&ChipViewDb),
) {
    use GeometryFileKind::*;
    static SERIAL: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "chip-view-db-v2-{}-{}",
        std::process::id(),
        SERIAL.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("geometry.manifest");
    write::<WireSegmentRecord>(&dir.join("wires.bin"), Wires, &[]);
    write_via(&dir, flat_count + 1);
    let metadata = setup(&dir);
    let count = |file: &str, size: usize| {
        (fs::metadata(dir.join(file)).unwrap().len() as usize - GEOMETRY_FILE_HEADER_SIZE) / size
    };
    let wires = count("wires.bin", size_of::<WireSegmentRecord>());
    let vias = count("placements.bin", size_of::<ViaInstanceRecord>());
    let via_masters = count("vias.bin", size_of::<ViaMasterGeomRecord>());
    fs::write(
        &path,
        format!(
            "schema_version=2
shape_count={flat_count}
owner_count={flat_count}
payload_size=0
instance_count={instance_count}
wire_count={wires}
wires=wires.bin
via_instance_count={vias}
master_geom_count={master_count}
via_geom_count={via_masters}
meta=meta.bin
shapes=shapes.bin
owners=owners.bin
payload=payload.bin
names=names.bin
name_index=name_index.bin
sidmap=sidmap.bin
masters_geom=masters.bin
masters_rects=rects.bin
vias_geom=vias.bin
vias_rects=parts.bin
instances=instances.bin
via_instances=placements.bin
grids=grids.txt
layers=layers.txt
{metadata}"
        ),
    )
    .unwrap();
    fs::write(
        dir.join("layers.txt"),
        "1\t1\trouting\tx\t2\t3\t4\tM1\n2\t2\tcut\ty\t2\t3\t4\tV1\n",
    )
    .unwrap();
    if !dir.join("grids.txt").exists() {
        fs::write(
            dir.join("grids.txt"),
            "track\t4\tx\t5\t20\t3\t3\tM1\ngcell\t7\ty\t12\t100\t2\t0\t\n",
        )
        .unwrap();
    }
    write::<u8>(&dir.join("payload.bin"), Payload, &[]);
    run(&ChipViewDb::open(&path).unwrap());
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn compact_routes_preserve_overlap_picking_cold_search_and_via_bounds() {
    use GeometryFileKind::*;
    let dir = std::env::temp_dir().join(format!("chip-view-db-v2-routes-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let bbox = rect(1, 2, 30, 40);
    let owners = [OwnerType::IoPinPortShape, OwnerType::Blockage].map(|kind| OwnerRef {
        owner_type: kind as u8,
        ..Default::default()
    });
    let shapes = [0, 1].map(|i| ShapeRecord {
        id: u64::from(i) + 1,
        owner_index: i,
        state: ShapeState::Alive as u8,
        kind: ShapeKind::Rect as u8,
        layer_id: 1,
        bbox,
        ..Default::default()
    });
    let sidmap = [0, 1].map(|i| GeometrySidMapRecord {
        shape_id: shapes[i].id,
        owner: owners[i],
    });
    let wire = WireSegmentRecord {
        owner_id: 21,
        path0: 1 << 31,
        path1: 9,
        path2: u16::MAX,
        flags: 0x1234,
        mask: 253,
        layer_id: 1,
        rect: bbox,
        ..Default::default()
    };
    let wires = [
        wire,
        WireSegmentRecord {
            is_special: 1,
            path0: 0,
            rect: rect(100, 100, 120, 120),
            ..wire
        },
    ];
    let local = rect(-2, -3, 4, 5);
    let mut manifest = String::from("schema_version=2\nshape_count=2\nowner_count=2\npayload_size=0\ninstance_count=0\nmaster_geom_count=0\nvia_geom_count=1\nvia_instance_count=2\nwire_count=2\ngrids=grids.txt\n");
    macro_rules! table {
        ($name:literal, $kind:ident, $rows:expr, $base:expr) => {{
            write_table(&dir.join($name), $kind, $rows, $base);
            manifest.push_str(concat!($name, "=", $name, "\n"));
        }};
    }
    table!(
        "meta",
        Meta,
        &[GeometryMetaRecord {
            shape_count: 2,
            owner_count: 2,
            name_record_count: 1,
            name_payload_size: 3,
            next_shape_id: 7,
            ..Default::default()
        }],
        0
    );
    table!("shapes", Shapes, &shapes, 0);
    table!("owners", Owners, &owners, 0);
    table!("sidmap", SidMap, &sidmap, 0);
    table!("payload", Payload, b"", 0);
    table!("names", Names, b"sig", 0);
    table!(
        "name_index",
        NameIndex,
        &[GeometryNameRecord {
            owner_id: 21,
            owner_type: OwnerType::NetWireSegment as u8,
            name_size: 3,
            ..Default::default()
        }],
        0
    );
    table!(
        "masters_geom",
        MasterGeomTable,
        &[] as &[MasterGeomRecord],
        0
    );
    table!(
        "masters_rects",
        MasterGeomRects,
        &[] as &[MasterLocalRectRecord],
        0
    );
    table!("instances", Instances, &[] as &[InstanceRecord], 0);
    table!("wires", Wires, &wires, 3);
    table!(
        "vias_geom",
        ViaGeomTable,
        &[ViaMasterGeomRecord {
            local_bbox: local,
            rect_count: 1,
            layer_mask_low: 4,
            ..Default::default()
        }],
        0
    );
    table!(
        "vias_rects",
        ViaGeomRects,
        &[ViaLocalRectRecord {
            layer_id: 2,
            part: 1,
            local_rect: local,
            ..Default::default()
        }],
        0
    );
    table!(
        "via_instances",
        ViaInstances,
        &[90, 180].map(|x| ViaInstanceRecord {
            x,
            owner_id: 22,
            y: 80,
            orient: 1,
            mask_cut: 7,
            ..Default::default()
        }),
        5
    );
    fs::write(dir.join("grids.txt"), "").unwrap();
    fs::write(dir.join("geometry.manifest"), manifest).unwrap();
    let db = ChipViewDb::open(dir.join("geometry.manifest")).unwrap();
    assert!(!db.is_layer_spatial_ready(1));
    assert!(!db.is_layer_spatial_ready(2));
    let prefix = |n| db.try_query_layer_primitives_prefix(1, bbox, FullDetail, limits(n), |_| true);
    assert!(prefix(3).is_none());
    let sample = db.query_layer_primitives_sample(1, bbox, FullDetail, 4);
    assert_eq!(
        sample.iter().map(|p| p.shape_id).collect::<Vec<_>>(),
        [1, 2, 3]
    );
    assert!(db.v2.as_ref().unwrap().wires.is_ready(2));
    assert!(!db.v2.as_ref().unwrap().wires.is_ready(1));
    assert_eq!(db.layer_index.initialized_spatial_tree_count(), 0);
    db.layer_index.spatial_tree(db.snapshot.shapes(), 1);
    assert!(
        prefix(3).is_none(),
        "a warm flat index must not hide cold wires"
    );
    db.prewarm_spatial_indexes();
    assert!(db.is_layer_spatial_ready(1));
    assert!(prefix(2).is_none());
    assert_eq!(
        prefix(3)
            .unwrap()
            .iter()
            .map(|p| p.shape_id)
            .collect::<Vec<_>>(),
        [1, 2, 3]
    );
    assert!(db
        .try_query_layer_primitives_prefix(1, bbox, FullDetail, limits(2), |_| false)
        .is_none());
    let wire_hit = db.query_primitives_bounded("ig", None, 1, || true).unwrap();
    assert_eq!(
        wire_hit.hits[0].primitive.primitive,
        PrimitiveRef::WireSegment(0)
    );
    assert!(!wire_hit.truncated);
    let pattern = Regex::new("^sig$").unwrap();
    let search = || {
        db.query_owner_name_pattern_bounded(
            &pattern,
            Some(&[OwnerType::NetWireSegment]),
            10,
            || true,
        )
        .unwrap()
        .shape_ids
    };
    assert!(db.name_index.get().is_none());
    assert_eq!(search(), [3]);
    assert_eq!(db.query_owner_shapes(OwnerType::NetWireSegment, 21), [3]);
    assert_eq!(db.query_owner_name("sig"), [3]);
    assert_eq!(search(), [3]);
    let hits = db.pick_primitives_where(&[1], Point32 { x: 10, y: 10 }, 0.0, |_| true);
    assert_eq!(
        hits.iter().map(|p| p.owner_type).collect::<Vec<_>>(),
        [
            OwnerType::NetWireSegment,
            OwnerType::Blockage,
            OwnerType::IoPinPortShape
        ]
    );
    let hit = hits[0];
    assert_eq!(
        (
            hit.primitive,
            hit.shape_id,
            hit.mask,
            hit.flags,
            hit.owner_ref.path2
        ),
        (PrimitiveRef::WireSegment(0), 3, 253, 0x1234, 65535)
    );
    assert_eq!(
        db.resolve_shape_id(4).unwrap().owner_type,
        OwnerType::SpecialWireSegment
    );
    let via = db.resolve_shape_id(5).unwrap();
    assert_eq!(
        via.bbox,
        chipgeom_format::transform_via_rect(local, 90, 80, 1)
    );
    assert_eq!(
        db.query_layer_primitives(2, via.bbox, FullDetail)[0].mask,
        7
    );
    assert_eq!(db.query_layer_intersect(2, via.bbox), [5]);
    assert_eq!(db.query_layers_intersect(&[1], bbox), [1, 2, 3]);
    assert_eq!(db.query_cached_layer_intersect(1, bbox), [1, 2, 3]);
    assert_eq!(db.layer_query_candidate_count(1), 4);
    assert_eq!(db.query_owner_shapes(OwnerType::Via, 22), [5, 6]);
    assert_eq!(
        db.resolve_shape_id(6).unwrap().bbox,
        chipgeom_format::transform_via_rect(local, 180, 80, 1)
    );
    assert!(db.resolve_shape_id(7).is_none());
    assert_eq!(db.stats().shape_count, 6);
    assert!(db.view_tile_count() > 0);
    drop(db);
    fs::remove_dir_all(dir).unwrap();
}

fn fixture(boundary: OwnerType, run: impl FnOnce(&ChipViewDb)) {
    snapshot_fixture(
        1,
        2,
        2,
        |dir| {
            write_spatial_fixture(dir, boundary);
            ""
        },
        run,
    );
}

fn write_spatial_fixture(dir: &Path, boundary: OwnerType) {
    write_spatial_fixture_with_master_size(dir, boundary, 201);
}

fn write_spatial_fixture_with_master_size(dir: &Path, boundary: OwnerType, rect_count: u32) {
    use GeometryFileKind::*;
    let owner = OwnerRef {
        owner_type: boundary as u8,
        reserved_padding1: 5,
        ..Default::default()
    };
    let shape = ShapeRecord {
        id: 1,
        state: ShapeState::Alive as u8,
        kind: ShapeKind::Rect as u8,
        bbox: rect(-1, 0, 300000, 1000),
        ..Default::default()
    };
    let names = b"u0master:RAMvia:V12clk";
    let records =
        [(0, 2), (2, 10), (12, 7), (19, 3)].map(|(name_offset, name_size)| GeometryNameRecord {
            owner_type: if name_offset == 19 {
                OwnerType::Via as u8
            } else {
                0
            },
            owner_id: 91,
            name_offset,
            name_size,
            ..Default::default()
        });
    write(
        &dir.join("meta.bin"),
        Meta,
        &[GeometryMetaRecord {
            shape_count: 1,
            owner_count: 1,
            name_record_count: 4,
            name_payload_size: names.len() as u64,
            next_shape_id: 6,
            ..Default::default()
        }],
    );
    write(&dir.join("shapes.bin"), Shapes, &[shape]);
    write(&dir.join("owners.bin"), Owners, &[owner]);
    write(&dir.join("names.bin"), Names, names);
    write(&dir.join("name_index.bin"), NameIndex, &records);
    write(
        &dir.join("sidmap.bin"),
        SidMap,
        &[GeometrySidMapRecord { shape_id: 1, owner }],
    );
    let masters = [
        MasterGeomRecord {
            width: 20,
            height: 10,
            rect_count: 1,
            pin_rect_count: 1,
            layer_mask_low: 2,
            ..Default::default()
        },
        MasterGeomRecord {
            master_id: 1,
            width: 20100,
            height: 100,
            rect_first: 1,
            rect_count,
            has_high_layers: 1,
            ..Default::default()
        },
    ];
    let mut rects = vec![MasterLocalRectRecord {
        layer_id: 1,
        path1: 3,
        path2: 4,
        path3: 5,
        local_rect: rect(0, -10, 20, 1),
        ..Default::default()
    }];
    rects.extend((0..rect_count).map(|i| {
        let x = 100 * (i % 201) as i32;
        MasterLocalRectRecord {
            kind: 1,
            layer_id: 129,
            local_rect: rect(x, 20, x + 2, 30),
            ..Default::default()
        }
    }));
    let instances = [
        InstanceRecord {
            shape_id: 3,
            name_id: 1,
            local_name_id: 2,
            owner_id: 17,
            path0: 9,
            x: -100,
            bbox: rect(-100, 0, -80, 10),
            has_halo: 1,
            halo_bbox: rect(-105, -3, -75, 13),
            halo_shape_id_off: 1,
            ..Default::default()
        },
        InstanceRecord {
            shape_id: 5,
            master_id: 1,
            owner_id: 18,
            path0: 12,
            x: 1000,
            y: 1000,
            orient: 1,
            bbox: rect(1000, 1000, 1100, 21100),
            ..Default::default()
        },
    ];
    write(&dir.join("masters.bin"), MasterGeomTable, &masters);
    write(&dir.join("rects.bin"), MasterGeomRects, &rects);
    write(&dir.join("instances.bin"), Instances, &instances);
}

fn write_via(dir: &Path, shape_id: ShapeId) {
    use GeometryFileKind::*;
    let via = ViaMasterGeomRecord {
        rect_count: 3,
        local_name_id: 3,
        local_bbox: rect(-5, -4, 5, 4),
        layer_mask_low: 6,
        layer_mask_high: 2,
        ..Default::default()
    };
    let parts = [
        (1, 0, rect(-5, -2, 5, 2)),
        (2, 1, rect(-1, 1, 1, 2)),
        (65, 2, rect(-3, -4, 3, 4)),
    ]
    .map(|(layer_id, part, local_rect)| ViaLocalRectRecord {
        layer_id,
        part,
        local_rect,
        ..Default::default()
    });
    let placement = ViaInstanceRecord {
        owner_id: 91,
        path0: 8,
        path1: 9,
        path2: 10,
        flags: 77,
        x: 4096,
        y: 100,
        orient: 1,
        mask_bottom: 2,
        mask_cut: 3,
        mask_top: 4,
        ..Default::default()
    };
    write(&dir.join("vias.bin"), ViaGeomTable, &[via]);
    write(&dir.join("parts.bin"), ViaGeomRects, &parts);
    write_table(
        &dir.join("placements.bin"),
        ViaInstances,
        &[placement],
        shape_id,
    );
}

fn limits(max_candidates: usize) -> QueryPrefixLimits {
    QueryPrefixLimits {
        max_results: usize::MAX,
        max_candidates,
    }
}

fn write_empty_flat_shapes(dir: &Path, next_shape_id: ShapeId) {
    use GeometryFileKind::*;
    write(
        &dir.join("meta.bin"),
        Meta,
        &[GeometryMetaRecord {
            next_shape_id,
            ..Default::default()
        }],
    );
    write::<ShapeRecord>(&dir.join("shapes.bin"), Shapes, &[]);
    write::<OwnerRef>(&dir.join("owners.bin"), Owners, &[]);
    write::<GeometrySidMapRecord>(&dir.join("sidmap.bin"), SidMap, &[]);
    write::<u8>(&dir.join("names.bin"), Names, &[]);
    write::<GeometryNameRecord>(&dir.join("name_index.bin"), NameIndex, &[]);
}

fn distributed_placements(run: impl FnOnce(&ChipViewDb)) {
    use GeometryFileKind::*;
    const N: u64 = 1005;
    snapshot_fixture(
        0,
        N,
        2,
        |dir| {
            write_empty_flat_shapes(dir, 3 * N + 2);
            let local = rect(0, 0, 5, 5);
            let masters = [0, 1].map(|id| MasterGeomRecord {
                master_id: id,
                rect_first: id * 4,
                rect_count: 4 + id,
                width: 5,
                height: 5,
                layer_mask_low: if id == 0 { 2 } else { 14 },
                ..Default::default()
            });
            let vias = masters.map(|m| ViaMasterGeomRecord {
                via_master_id: m.master_id,
                rect_first: m.rect_first,
                rect_count: m.rect_count,
                layer_mask_low: m.layer_mask_low,
                local_bbox: local,
                ..Default::default()
            });
            // The last five placements contribute one (not four) parts to L1
            // and are the only placements with a part on L2.
            let rows = [1, 1, 1, 1, 1, 3, 3, 3, 2];
            write(&dir.join("masters.bin"), MasterGeomTable, &masters);
            write(&dir.join("vias.bin"), ViaGeomTable, &vias);
            write(
                &dir.join("rects.bin"),
                MasterGeomRects,
                &rows.map(|layer_id| MasterLocalRectRecord {
                    layer_id,
                    local_rect: local,
                    kind: 1,
                    ..Default::default()
                }),
            );
            write(
                &dir.join("parts.bin"),
                ViaGeomRects,
                &rows.map(|layer_id| ViaLocalRectRecord {
                    layer_id,
                    local_rect: local,
                    part: match layer_id {
                        1 => 0,
                        3 => 1,
                        _ => 2,
                    },
                    ..Default::default()
                }),
            );
            let mut wires = Vec::new();
            let mut placements = Vec::new();
            let mut instances = Vec::new();
            for i in 0..N {
                let x = i as i32 * 10;
                let bbox = rect(x, 0, x + 5, 5);
                let master_id = u32::from(i >= 1000);
                wires.push(WireSegmentRecord {
                    layer_id: 1,
                    rect: bbox,
                    ..Default::default()
                });
                placements.push(ViaInstanceRecord {
                    via_master_id: master_id,
                    x,
                    ..Default::default()
                });
                instances.push(InstanceRecord {
                    shape_id: 2 * N + i + 1 + u64::from(i > N / 2),
                    has_halo: u8::from(i == N / 2),
                    halo_shape_id_off: 1,
                    halo_bbox: rect(x - 1, 0, x + 6, 5),
                    master_id,
                    x,
                    bbox,
                    ..Default::default()
                });
            }
            write_table(&dir.join("wires.bin"), Wires, &wires, 1);
            write_table(
                &dir.join("placements.bin"),
                ViaInstances,
                &placements,
                N + 1,
            );
            write(&dir.join("instances.bin"), Instances, &instances);
            ""
        },
        run,
    );
}

#[test]
fn one_part_previews_distribute_pins_and_obs_across_list_and_tree_masters() {
    use GeometryFileKind::*;
    // Stride five: using the placement index instead of its sample ordinal
    // would still pick the first pin of every five-rectangle master.
    const BUDGET: usize = 820;
    const N: u64 = (BUDGET as u64 - 1) * 5 + 1;
    const WIDTH: i32 = N as i32 * 10;
    for rect_count in [5, 205] {
        snapshot_fixture(
            0,
            N,
            1,
            |dir| {
                write_empty_flat_shapes(dir, N + 2);
                let master = MasterGeomRecord {
                    width: 5,
                    height: rect_count as i32,
                    rect_count,
                    pin_rect_count: 2,
                    layer_mask_low: 2,
                    ..Default::default()
                };
                let rects: Vec<_> = (0..master.height)
                    .map(|y| MasterLocalRectRecord {
                        layer_id: 1,
                        kind: u8::from(y >= 2),
                        local_rect: rect(0, y, 5, y + 1),
                        ..Default::default()
                    })
                    .collect();
                let instances: Vec<_> = (0..N)
                    .map(|i| {
                        let x = i as i32 * 10;
                        InstanceRecord {
                            shape_id: i + 2,
                            x,
                            y: 200,
                            bbox: rect(x, 200, x + 5, 200 + master.height),
                            ..Default::default()
                        }
                    })
                    .collect();
                write(&dir.join("masters.bin"), MasterGeomTable, &[master]);
                write(&dir.join("rects.bin"), MasterGeomRects, &rects);
                write(&dir.join("instances.bin"), Instances, &instances);
                ""
            },
            |db| {
                // Stay above the fixture's default via on M1.
                let world = rect(0, 200, WIDTH, 200 + rect_count as i32);
                for warm in [false, true] {
                    if warm {
                        db.prewarm_layer_spatial_index(1);
                    }
                    let hits = db.query_layer_primitives_sample(1, world, FullDetail, BUDGET);
                    assert_eq!(db.is_layer_spatial_ready(1), warm);
                    assert_eq!(hits.len(), BUDGET);
                    for quarter in 0..4 {
                        for kind in [OwnerType::InstancePinPortShape, OwnerType::Obs] {
                            let found = hits.iter().any(|p| {
                                p.owner_type == kind && p.bbox.lx / (WIDTH / 4) == quarter
                            });
                            assert!(
                                found,
                                "missing {kind:?} in quarter {quarter}, {rect_count} rows, warm={warm}"
                            );
                        }
                    }
                }
            },
        );
    }
}

#[test]
fn placement_preview_keeps_cold_layer_trees_lazy() {
    distributed_placements(|db| {
        let cell = rect(10000, 0, 10005, 5);
        assert!(!db.is_layer_spatial_ready(2));
        assert_eq!(db.placement_primitives(2, cell, 4).count(), 2);
        assert!(!db.is_layer_spatial_ready(2));
    });
}

#[test]
fn bounded_overview_samples_the_sparse_halo_once() {
    distributed_placements(|db| {
        let world = rect(0, 0, 10045, 5);
        let cell = rect(5020, 0, 5025, 5);
        for (bbox, expected) in [(world, 10), (cell, 2)] {
            let hits = db.query_layer_primitives_sample(0, bbox, OverviewOnly, 10);
            assert_eq!(hits.len(), expected);
            assert!(hits
                .iter()
                .any(|p| p.primitive == PrimitiveRef::InstanceHalo(502)));
            assert!(hits
                .windows(2)
                .all(|w| w[0].primitive.logical_order() < w[1].primitive.logical_order()));
        }
    });
}

#[test]
fn sparse_layer_prefix_only_charges_on_layer_parts() {
    distributed_placements(|db| {
        let world = rect(0, 0, 10045, 5);
        db.prewarm_layer_spatial_index(2);
        let query =
            |n| db.try_query_layer_primitives_prefix(2, world, FullDetail, limits(n), |_| true);
        assert!(query(9).is_none());
        let hits = query(10).unwrap();
        assert_eq!(hits.len(), 10);
        assert!(hits.iter().all(|p| matches!(
            p.primitive,
            PrimitiveRef::InstanceDetail {
                local_rect_idx: 4,
                ..
            } | PrimitiveRef::ViaPart {
                local_rect_idx: 4,
                ..
            }
        )));
    });
}

#[test]
fn full_layer_preview_strides_across_warm_cells_and_all_route_sources() {
    distributed_placements(|db| {
        let world = rect(0, 0, 10045, 5);
        assert!(db.is_layer_spatial_ready(0));
        let bodies = db.query_layer_primitives_sample(0, world, OverviewOnly, 9);
        assert_eq!(bodies.len(), 9);
        assert_eq!((bodies[0].bbox.lx, bodies[8].bbox.lx), (0, 10040));
        let sample = || db.query_layer_primitives_sample(1, world, FullDetail, 90);
        let cold = sample();
        let cell = rect(8720, 0, 8725, 5);
        let _ = db.query_layer_primitives_sample(1, cell, FullDetail, 3);
        assert!(!db.is_layer_spatial_ready(1));
        db.prewarm_layer_spatial_index(1);
        let warm = sample();
        assert_eq!(warm.len(), 90);
        assert!(warm
            .iter()
            .map(|p| p.primitive)
            .eq(cold.iter().map(|p| p.primitive)));
        for (kind, count) in [
            (OwnerType::NetWireSegment, 10),
            (OwnerType::Obs, 40),
            (OwnerType::Via, 40),
        ] {
            let xs: Vec<_> = warm
                .iter()
                .filter(|p| p.owner_type == kind)
                .map(|p| p.bbox.lx)
                .collect();
            assert_eq!(xs.len(), count, "{kind:?}");
            assert_eq!((xs[0], xs[count - 1]), (0, 10040));
        }
        for part in 0..4 {
            assert!(warm.iter().any(|p| matches!(
                p.primitive,
                PrimitiveRef::ViaPart { local_rect_idx, .. } if local_rect_idx == part
            )));
        }
        for n in 0..=3 {
            assert_eq!(
                db.query_layer_primitives_sample(1, world, FullDetail, n)
                    .len(),
                n
            );
        }
        // More probes than placements: spare shares from single-part masters
        // must reach multi-part masters without losing either end of the chip.
        let mixed = db.query_layer_primitives_sample(1, world, FullDetail, 4500);
        assert_eq!(mixed.len(), 4500);
        assert!(mixed
            .windows(2)
            .all(|w| w[0].primitive.logical_order() < w[1].primitive.logical_order()));
        let zoom = db.query_layer_primitives_sample(1, cell, FullDetail, 3);
        assert_eq!(zoom.len(), 3);
        assert!(zoom.iter().all(|p| p.bbox.lx == 8720));
    });
}

#[test]
fn small_previews_reserve_a_probe_for_grids_and_flat_shapes() {
    fixture(OwnerType::Die, |db| {
        let world = rect(-1000, -1000, 400000, 400000);
        let sample = |layer| {
            db.query_layer_primitives_sample(layer, world, FullDetail, 3)
                .into_iter()
                .map(|p| p.owner_type)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            sample(0),
            [
                OwnerType::Die,
                OwnerType::InstanceBBox,
                OwnerType::GCellGrid
            ]
        );
        assert_eq!(
            sample(1),
            [
                OwnerType::InstancePinPortShape,
                OwnerType::Via,
                OwnerType::TrackGrid
            ]
        );
        assert!(!db.is_layer_spatial_ready(0));
        assert!(!db.is_layer_spatial_ready(1));
    });
}

#[test]
fn placement_only_layers_stay_cold_until_prewarmed_independently() {
    fixture(OwnerType::Die, |db| {
        let world = rect(-1000, -1000, 400000, 400000);
        for (layer, count) in [(129, 201), (2, 1)] {
            let prefix = || {
                db.try_query_layer_primitives_prefix(
                    layer,
                    world,
                    FullDetail,
                    limits(count),
                    |_| true,
                )
            };
            assert!(!db.is_layer_spatial_ready(layer));
            assert!(prefix().is_none());
            assert_eq!(
                db.query_layer_primitives_sample(layer, world, FullDetail, 1)
                    .len(),
                1
            );
            assert_eq!(
                db.query_layer_primitives(layer, world, FullDetail).len(),
                count
            );
            assert!(!db.is_layer_spatial_ready(layer));
            let cold = db.memory_stats().index_bytes.layer_index_bytes;
            db.prewarm_layer_spatial_index(layer);
            assert!(db.is_layer_spatial_ready(layer));
            assert!(db.memory_stats().index_bytes.layer_index_bytes > cold);
            assert_eq!(prefix().unwrap().len(), count);
        }
        assert!(!db.is_layer_spatial_ready(1));
    });
}

#[test]
fn empty_rotated_macro_costs_one_candidate() {
    fixture(OwnerType::Die, |db| {
        db.prewarm_layer_spatial_index(129);
        let gap = rect(1071, 16010, 1079, 16020);
        let query =
            |n| db.try_query_layer_primitives_prefix(129, gap, FullDetail, limits(n), |_| true);
        assert!(query(0).is_none());
        assert!(query(1).unwrap().is_empty());
    });
}

#[test]
fn shared_budget_includes_placements_hidden_parts_and_grid_candidates() {
    fixture(OwnerType::Die, |db| {
        let world = rect(-1000, -1000, 400000, 400000);
        let query = |layer, mode, n| {
            db.try_query_layer_primitives_prefix(layer, world, mode, limits(n), |_| true)
        };
        db.prewarm_spatial_indexes();
        // One detail, one via part, three tracks. No source owns a fresh limit.
        assert!(query(1, FullDetail, 4).is_none());
        let hits = query(1, FullDetail, 5).unwrap();
        assert_eq!(hits.len(), 5);
        assert_eq!(
            hits.iter().map(|p| p.primitive).collect::<Vec<_>>(),
            db.query_layer_primitives(1, world, FullDetail)
                .iter()
                .map(|p| p.primitive)
                .collect::<Vec<_>>()
        );
        assert!(db
            .try_query_layer_primitives_prefix(
                1,
                world,
                FullDetail,
                QueryPrefixLimits {
                    max_results: 4,
                    ..limits(5)
                },
                |_| true
            )
            .is_none());
        assert!(db
            .try_query_layer_primitives_prefix(1, world, FullDetail, limits(4), |_| false)
            .is_none());
        assert_eq!(query(1, OverviewOnly, 4).unwrap().len(), 4);
        assert!(query(2, FullDetail, 0).is_none());
        assert_eq!(query(2, FullDetail, 1).unwrap().len(), 1);
        assert!(query(129, FullDetail, 200).is_none());
        assert_eq!(query(129, FullDetail, 201).unwrap().len(), 201);
        assert!(query(129, OverviewOnly, 0).unwrap().is_empty());
        assert!(query(65535, FullDetail, 0).unwrap().is_empty());
        assert!(query(0, OverviewOnly, 5).is_none());
        assert_eq!(query(0, OverviewOnly, 6).unwrap().len(), 6);
        assert!(!db.is_view_tiles_ready());
        assert!(db.try_query_view_tiles(0, 1, world).is_none());
        assert!(db.needs_view_tiles_prewarm());
        db.prewarm_view_tiles();
        assert!(!db.needs_view_tiles_prewarm());
        let tiles = db.try_query_view_tiles(0, 1, world).unwrap();
        assert!(!tiles.is_empty());
        assert!(tiles.into_iter().map(std::ptr::from_ref).eq(db
            .query_view_tiles(0, 1, world)
            .into_iter()
            .map(std::ptr::from_ref)));
        let cell = db.resolve_shape_id(3).unwrap();
        assert_eq!(db.primitive_master_name(&cell), Some("RAM"));
        assert_eq!(db.primitive_orient(&cell), Some("R0"));
        assert_eq!(
            db.primitive_orient(&db.resolve_shape_id(2).unwrap()),
            Some("R90")
        );
    });
}

#[test]
fn oversized_rotated_master_charges_each_hidden_detail() {
    snapshot_fixture(
        1,
        2,
        2,
        |dir| {
            write_spatial_fixture_with_master_size(dir, OwnerType::Die, 32768);
            ""
        },
        |db| {
            db.prewarm_layer_spatial_index(129);
            let bbox = rect(1000, 1000, 1100, 21100);
            let mut visited = 0;
            let prefix =
                db.try_query_layer_primitives_prefix(129, bbox, FullDetail, limits(32), |_| {
                    visited += 1;
                    false
                });
            assert!(prefix.is_none());
            assert_eq!(visited, 32);
            assert_eq!(
                db.query_layer_primitives_sample(129, bbox, FullDetail, 32)
                    .len(),
                32
            );
        },
    );
}

#[test]
fn dense_grids_stop_at_the_first_excess_candidate() {
    snapshot_fixture(
        1,
        2,
        2,
        |dir| {
            write_spatial_fixture(dir, OwnerType::Die);
            fs::write(dir.join("grids.txt"), "track\t4\tx\t5\t1\t100000\t3\tM1\n").unwrap();
            ""
        },
        |db| {
            db.prewarm_layer_spatial_index(1);
            let bbox = rect(5000, 0, 200000, 100);
            let mut visited = 0;
            let prefix =
                db.try_query_layer_primitives_prefix(1, bbox, OverviewOnly, limits(17), |_| {
                    visited += 1;
                    false
                });
            assert!(prefix.is_none());
            assert_eq!(visited, 17);
            assert_eq!(
                db.query_layer_primitives_sample(1, bbox, OverviewOnly, 17)
                    .len(),
                17
            );
        },
    );
}

#[test]
fn overhang_halo_and_rotated_macro_are_spatially_bounded() {
    fixture(OwnerType::Die, |db| {
        let outside = rect(-99, -9, -90, -8);
        let hits = db.query_layer_primitives(1, outside, FullDetail);
        assert_eq!(hits.len(), 1);
        let pin = hits[0];
        assert_eq!(
            (pin.owner_type, pin.bbox),
            (OwnerType::InstancePinPortShape, rect(-100, -10, -80, 1))
        );
        let o = pin.owner_ref;
        assert_eq!(
            (o.path0, o.path1, o.path2, o.path3, o.name_id),
            (9, 3, 4, 5, 2)
        );
        assert!(db
            .query_layer_primitives(1, outside, OverviewOnly)
            .is_empty());
        let halo = db.query_layer_primitives(0, rect(-105, 1, -101, 5), OverviewOnly);
        assert_eq!(halo.len(), 1);
        assert_eq!(halo[0].primitive, PrimitiveRef::InstanceHalo(0));
        let macro_hits = db.query_layer_primitives(129, rect(1071, 16000, 1079, 16002), FullDetail);
        assert_eq!(macro_hits.len(), 1);
        assert_eq!(
            macro_hits[0].primitive,
            PrimitiveRef::InstanceDetail {
                inst_idx: 1,
                local_rect_idx: 150
            }
        );
        assert_eq!(macro_hits[0].bbox, rect(1070, 16000, 1080, 16002));
        assert!(db
            .resolve_primitive(PrimitiveRef::InstanceDetail {
                inst_idx: 0,
                local_rect_idx: 1
            })
            .is_none());
    });
}

#[test]
fn via_parts_preserve_masks_paths_layers_and_physical_id() {
    fixture(OwnerType::Die, |db| {
        let window = rect(4092, 95, 4100, 105);
        for (i, (layer, expected)) in [
            (1, rect(4094, 95, 4098, 105)),
            (2, rect(4094, 99, 4095, 101)),
            (65, rect(4092, 97, 4100, 103)),
        ]
        .into_iter()
        .enumerate()
        {
            let hits = db.query_layer_primitives(layer, window, FullDetail);
            assert_eq!(hits.len(), 1);
            let p = hits[0];
            let o = p.owner_ref;
            assert_eq!(
                (p.bbox, p.geometry, p.shape_id, p.flags),
                (expected, ShapeGeometry::Rect(expected), 2, 77)
            );
            assert_eq!(
                (o.path0, o.path1, o.path2, o.path3, o.name_id),
                (8, 9, 10, (i as u32) << 30, 3)
            );
            assert_eq!((p.mask, o.reserved_padding1), (2 + i as i32, 2 + i as u32));
        }
        assert!(db
            .query_layer_primitives(2, rect(4096, 100, 4097, 101), FullDetail)
            .is_empty());
        assert_eq!(db.resolve_shape_id(2).unwrap().bbox, window);
        let detail = db.shape_detail(2).unwrap();
        assert_eq!(
            (
                detail.owner_name.as_deref(),
                detail.owner_local_name.as_deref()
            ),
            (Some("clk"), Some("via:V12"))
        );
        assert_eq!(
            db.shape_geometry(&detail.shape),
            ShapeGeometry::Rect(window)
        );
    });
}

#[test]
fn grid_lines_use_core_fallback_and_cpp_end_caps() {
    fixture(OwnerType::Core, |db| {
        let track = db.query_layer_primitives(1, rect(27, 1002, 27, 1002), FullDetail);
        assert_eq!(track.len(), 1);
        let line = track[0];
        assert_eq!(
            line.geometry,
            ShapeGeometry::Line(LinePayload {
                begin: Point32 { x: 25, y: 0 },
                end: Point32 { x: 25, y: 1000 },
                width: 3,
                flags: 0
            })
        );
        assert_eq!(
            (line.owner_id, line.owner_ref.path1, line.owner_ref.path2),
            (4, 1, 1)
        );
        let cells = db.query_layer_primitives(0, rect(300001, 112, 300001, 112), FullDetail);
        assert_eq!(cells.len(), 1);
        assert_eq!(
            (cells[0].owner_type, cells[0].bbox),
            (OwnerType::GCellGrid, rect(-2, 111, 300001, 113))
        );
    });
}

#[test]
fn logical_stats_match_full_expansion_and_keep_empty_view_lazy() {
    fixture(OwnerType::Die, |db| {
        let stats = db.stats();
        assert_eq!(stats.shape_count, 214);
        assert_eq!(stats.bbox, Some(rect(-105, -10, 300001, 21100)));
        assert_eq!(stats.owner_type_counts[&(OwnerType::Obs as u8)], 201);
        assert_eq!(stats.owner_type_counts[&(OwnerType::Via as u8)], 3);
        let counts = |rows: Vec<LayerSummary>| {
            rows.into_iter()
                .map(|l| (l.layer_id, l.shape_count))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            counts(db.layer_summaries()),
            [(0, 6), (1, 5), (2, 1), (65, 1), (129, 201)]
        );
        assert_eq!(counts(db.layer_catalog()), [(1, 5), (2, 1)]);
        assert_eq!(db.memory_stats().index_bytes.view_index_bytes, 0);
        assert!(db.snapshot.view_tiles().is_empty());
        assert!(db.view_tile_count() > 0);
        let bytes = db.memory_stats().index_bytes.view_index_bytes;
        assert!(bytes >= db.view_tile_count() * size_of::<GeometryViewTileRecord>());
        let viewport = stats.bbox.unwrap();
        let base = db.query_view_tiles(0, 0, viewport);
        assert!(base
            .iter()
            .any(|t| t.tile_x == -1 && t.bbox == rect(-1, 0, 300000, 1000) && t.shape_count == 1));
        assert_eq!(db.query_view_tiles(0, 2, viewport).len(), 1);
        for lod in 0..4 {
            let tiles = db.query_view_tiles(lod, 129, viewport);
            assert_eq!(tiles.iter().map(|t| t.shape_count).sum::<u32>(), 201);
        }
        assert!(db.query_view_tiles(4, 129, viewport).is_empty());
        assert_eq!(db.memory_stats().index_bytes.view_index_bytes, bytes);
    });
}

#[test]
fn shape_details_and_clock_bindings_share_virtual_instances() {
    fixture(OwnerType::Die, |db| {
        assert_eq!(db.resolve_shape_id(1).unwrap().mask, 5);
        assert!(db.resolve_shape_id(6).is_none());
        for (id, kind, bbox) in [
            (3, OwnerType::InstanceBBox, rect(-100, 0, -80, 10)),
            (4, OwnerType::InstanceHalo, rect(-105, -3, -75, 13)),
        ] {
            let detail = db.shape_detail(id).unwrap();
            assert_eq!(detail.shape.owner_index, 1);
            assert_eq!(
                (
                    detail.owner_name.as_deref(),
                    detail.owner_local_name.as_deref()
                ),
                (Some("u0"), Some("master:RAM"))
            );
            assert_eq!(
                (detail.owner.owner_type, detail.shape.bbox),
                (kind as u8, bbox)
            );
        }
        assert_eq!(
            db.clock_tree_owner(0).unwrap().owner_type,
            OwnerType::Die as u8
        );
        let owner = db.clock_tree_owner(1).unwrap();
        assert_eq!(db.owner_name(&owner), Some("u0"));
        assert_eq!(
            (owner.owner_type, owner.owner_id, owner.path0, owner.name_id),
            (OwnerType::InstanceBBox as u8, 17, 9, 2)
        );
        assert_eq!(db.clock_tree_owner(2).unwrap().path0, 12);
        assert!(db.clock_tree_owner(3).is_none());
        assert!(db.clock_tree_owner(u32::MAX).is_none());
    });
}

#[test]
fn picking_returns_real_details_and_deduplicates_only_physical_ids() {
    fixture(OwnerType::Die, |db| {
        let point = Point32 { x: -90, y: 0 };
        let hits = db.pick_primitives_where(&[0, 1, 1], point, 0.0, |_| true);
        assert_eq!(
            hits.iter().map(|p| p.primitive).collect::<Vec<_>>(),
            [
                PrimitiveRef::InstanceDetail {
                    inst_idx: 0,
                    local_rect_idx: 0
                },
                PrimitiveRef::InstanceHalo(0),
                PrimitiveRef::InstanceBBox(0),
            ]
        );
        assert_eq!(db.pick_shapes_where(&[0, 1], point, 0.0, |_| true), [3, 4]);
        assert_eq!(db.pick_top_rect(&[0], point), Some(4));
        assert_eq!(
            db.pick_top_shape_where(&[0], point, |s| s.owner_index == 1
                && s.bbox == rect(-100, 0, -80, 10)),
            Some(3)
        );
        assert_eq!(db.query_layers_at_point(&[0, 1], point), [3, 4]);
        let halo = Point32 { x: -104, y: 5 };
        assert_eq!(db.pick_top_shape(&[0], halo), Some(4));
        let pin = Point32 { x: -90, y: -9 };
        assert_eq!(db.pick_top_shape(&[1], pin), Some(3));
        assert_eq!(db.pick_top_rect(&[0], pin), None);
        let near = Point32 { x: -90, y: -13 };
        assert!(db.pick_shapes_where(&[1], near, 2.9, |_| true).is_empty());
        assert_eq!(db.pick_shapes_where(&[1], near, 3.0, |_| true), [3]);
        assert_eq!(db.query_layers_near_point(&[1], near, 3), [3]);
        assert_eq!(db.nearest_shape(&[1], near, Some(2)), None);
        assert_eq!(
            db.nearest_shape(&[1], near, Some(3)),
            Some(NearestShape {
                shape_id: 3,
                distance_squared: 9
            })
        );
        let obs = Point32 { x: 1075, y: 16001 };
        assert_eq!(db.pick_top_rect(&[129], obs), Some(5));
        assert_eq!(
            db.pick_primitives_where(&[129], obs, 0.0, |p| p.owner_type == OwnerType::Obs)
                .len(),
            1
        );
        let grid = Point32 { x: 25, y: 100 };
        assert!(db
            .pick_primitives_where(&[1], grid, 0.0, |_| true)
            .is_empty());
        assert_eq!(db.pick_top_rect(&[0], grid), Some(1));
        assert!(db.query_layers_at_point(&[1], grid).is_empty());
        assert_eq!(db.nearest_shape(&[1], grid, Some(0)), None);
    });
}

#[test]
fn via_picking_tests_each_layer_not_the_world_extent() {
    fixture(OwnerType::Die, |db| {
        let point = Point32 { x: 4095, y: 100 };
        let layers = [1, 2, 65];
        let hits = db.pick_primitives_where(&layers, point, 0.0, |_| true);
        assert_eq!(
            hits.iter()
                .map(|p| (p.layer_id, p.mask, p.shape_id))
                .collect::<Vec<_>>(),
            [(65, 4, 2), (2, 3, 2), (1, 2, 2)]
        );
        assert_eq!(db.pick_shapes_where(&layers, point, 0.0, |_| true), [2]);
        assert_eq!(db.query_layers_at_point(&layers, point), [2]);
        for layer in layers {
            assert_eq!(db.pick_top_shape(&[layer], point), Some(2));
        }
        let gap = Point32 { x: 4096, y: 100 };
        assert_eq!(db.pick_top_rect(&[2], gap), None);
        assert_eq!(
            db.nearest_shape(&[2], gap, None),
            Some(NearestShape {
                shape_id: 2,
                distance_squared: 1
            })
        );
        assert_eq!(
            db.pick_top_shape_where(&layers, point, |s| s.layer_id == 2
                && s.bbox == rect(4094, 99, 4095, 101)),
            Some(2)
        );
        assert_eq!(
            db.nearest_shape(&[2], Point32 { x: 3994, y: 100 }, None),
            Some(NearestShape {
                shape_id: 2,
                distance_squared: 10000
            })
        );
    });
}

fn endpoint_fixture(run: impl FnOnce(&ChipViewDb)) {
    snapshot_fixture(4, 3, 1, write_endpoints, run);
}

fn write_endpoints(dir: &Path) -> &'static str {
    use GeometryFileKind::*;
    let mut names = Vec::new();
    let records = [
        (OwnerType::None, 0, "left/u"),
        (OwnerType::None, 0, "right/u"),
        (OwnerType::None, 0, "via:V12"),
        (OwnerType::None, 0, "block/solo"),
        (OwnerType::None, 0, "D[0]"),
        (OwnerType::None, 0, "D[1]"),
        (OwnerType::NetWireSegment, 11, "clk"),
        (OwnerType::Via, 91, "clk"),
        (OwnerType::IoPinPortShape, 12, "OUT"),
        (OwnerType::InstancePinPortShape, 13, "D[0]"),
        (OwnerType::InstanceBBox, 41, "left_alias"),
        (OwnerType::Via, 91, "alias_clk"),
        (OwnerType::None, 0, "BUF"),
        (OwnerType::None, 0, "master:STALE"),
    ]
    .map(|(kind, owner_id, name)| {
        let name_offset = names.len() as u64;
        names.extend_from_slice(name.as_bytes());
        GeometryNameRecord {
            owner_type: kind as u8,
            owner_id,
            name_offset,
            name_size: name.len() as u32,
            ..Default::default()
        }
    });
    let owners = [
        (OwnerType::NetWireSegment, 11, 0),
        (OwnerType::IoPinPortShape, 12, 0),
        (OwnerType::InstancePinPortShape, 13, 11),
        (OwnerType::IoPinPortShape, 12, 0),
    ]
    .map(|(kind, owner_id, path0)| OwnerRef {
        owner_type: kind as u8,
        owner_id,
        path0,
        ..Default::default()
    });
    let shapes: Vec<_> = [
        rect(0, 0, 10, 5),
        rect(0, 80, 2, 82),
        rect(110, 202, 114, 204),
        rect(4, 82, 6, 84),
    ]
    .into_iter()
    .enumerate()
    .map(|(i, bbox)| ShapeRecord {
        id: i as u64 + 1,
        layer_id: 1,
        owner_index: i as u32,
        bbox,
        state: ShapeState::Alive as u8,
        kind: ShapeKind::Rect as u8,
        ..Default::default()
    })
    .collect();
    let sidmap: Vec<_> = shapes
        .iter()
        .zip(owners)
        .map(|(s, owner)| GeometrySidMapRecord {
            shape_id: s.id,
            owner,
        })
        .collect();
    write(
        &dir.join("meta.bin"),
        Meta,
        &[GeometryMetaRecord {
            shape_count: 4,
            owner_count: 4,
            next_shape_id: 10,
            name_record_count: records.len() as u64,
            name_payload_size: names.len() as u64,
            ..Default::default()
        }],
    );
    write(&dir.join("shapes.bin"), Shapes, &shapes);
    write(&dir.join("owners.bin"), Owners, &owners);
    write(&dir.join("sidmap.bin"), SidMap, &sidmap);
    write(&dir.join("names.bin"), Names, &names);
    write(&dir.join("name_index.bin"), NameIndex, &records);
    write(
        &dir.join("masters.bin"),
        MasterGeomTable,
        &[MasterGeomRecord {
            width: 20,
            height: 10,
            name_id: 13,
            rect_count: 4,
            pin_rect_count: 3,
            layer_mask_low: 2,
            ..Default::default()
        }],
    );
    let rects = [
        (5, rect(2, -2, 4, 2)),
        (5, rect(6, 2, 8, 4)),
        (6, rect(16, 4, 18, 8)),
        (0, rect(-5, -5, 25, 15)),
    ]
    .map(|(pin_name_id, local_rect)| MasterLocalRectRecord {
        layer_id: 1,
        pin_name_id,
        local_rect,
        kind: u8::from(pin_name_id == 0),
        ..Default::default()
    });
    write(&dir.join("rects.bin"), MasterGeomRects, &rects);
    let instances = [
        InstanceRecord {
            shape_id: 6,
            name_id: 1,
            local_name_id: 14,
            owner_id: 41,
            path0: 11,
            x: 100,
            y: 200,
            bbox: rect(100, 200, 120, 210),
            has_halo: 1,
            halo_shape_id_off: 1,
            halo_bbox: rect(95, 195, 125, 215),
            ..Default::default()
        },
        InstanceRecord {
            shape_id: 8,
            name_id: 2,
            owner_id: 42,
            path0: 22,
            x: 300,
            y: 400,
            orient: 1,
            bbox: rect(300, 400, 310, 420),
            ..Default::default()
        },
        InstanceRecord {
            shape_id: 9,
            name_id: 4,
            owner_id: 43,
            path0: 33,
            x: 500,
            y: 600,
            orient: 5,
            bbox: rect(500, 600, 520, 610),
            ..Default::default()
        },
    ];
    write(&dir.join("instances.bin"), Instances, &instances);
    fs::write(dir.join("groups.txt"), "pair\t\t2\tleft/u,right/u\n").unwrap();
    fs::write(
        dir.join("buses.txt"),
        "signals\tnet\t1\t0\t1\t1\tclk\tOUT\n",
    )
    .unwrap();
    fs::write(
        dir.join("connectivity.txt"),
        "clk\tclock\tinstance\tleft/u\tCK\tBUF\tin\n\
        fly\tsignal\tinstance\tleft/u\tD[0]\tBUF\tout\n\
        fly\tsignal\tinstance\tright/u\tD[0]\tBUF\tin\n\
        fly\tsignal\tinstance\tsolo\tD[0]\tBUF\tin\n\
        fly\tsignal\tio\t\tOUT\t\tout\n\
        ambiguous\tsignal\tinstance\tu\tD[0]\tBUF\tout\n\
        ambiguous\tsignal\tio\t\tOUT\t\tout\n",
    )
    .unwrap();
    "groups=groups.txt\nbuses=buses.txt\nconnectivity=connectivity.txt\n"
}

#[test]
fn primitive_search_retains_pin_geometry_matched_aliases_and_cancellation() {
    endpoint_fixture(|db| {
        let check = || {
            let search = |name, limit| {
                db.query_primitives_bounded(name, None, limit, || true)
                    .unwrap()
            };
            let pin = search("right/u/D[1]", 1);
            assert!(!pin.truncated);
            let hit = &pin.hits[0];
            assert_eq!(hit.name, "right/u/D[1]");
            assert_eq!(
                hit.primitive.primitive,
                PrimitiveRef::InstanceDetail {
                    inst_idx: 1,
                    local_rect_idx: 2
                }
            );
            assert_eq!(hit.primitive.owner_type, OwnerType::InstancePinPortShape);
            assert_eq!(hit.primitive.bbox, rect(302, 416, 306, 418));
            let mixed = search("left/u/D[0]", 2);
            assert!(!mixed.truncated);
            assert_eq!(
                mixed
                    .hits
                    .iter()
                    .map(|h| h.primitive.shape_id)
                    .collect::<Vec<_>>(),
                [6, 3]
            );
            assert_eq!(search("right/u/D[0]", 2).hits.len(), 1);
            assert_eq!(search("D[0]", 4).hits.len(), 4);
            assert!(!search("D[0]", 4).truncated);
            assert!(search("D[0]", 3).truncated);
            assert!(search("D[0]", 0).truncated);
            assert!(search("d[", 4).hits.is_empty());
            assert_eq!(search("D[", 4).hits.len(), 4);
            assert_eq!(search("alias_c", 1).hits[0].name, "alias_clk");
            assert_eq!(search("left_a", 1).hits[0].name, "left_alias");
            let only_pins = db
                .query_primitives_bounded(
                    "D[0]",
                    Some(&[OwnerType::InstancePinPortShape]),
                    4,
                    || true,
                )
                .unwrap();
            assert!(only_pins.hits.iter().all(|hit| hit.name == "D[0]"
                && hit.primitive.owner_type == OwnerType::InstancePinPortShape));
            assert!(db
                .query_primitives_bounded("D[0]", None, 1, || false)
                .is_none());
        };
        check();
        assert!(db.name_index.get().is_none());
        assert!(db.v2.as_ref().unwrap().pins.get().is_none());
        db.prewarm_timing_endpoints();
        check();
    });
}

#[test]
fn compact_groups_match_expansion_and_selected_owners_use_master_names() {
    endpoint_fixture(|db| {
        let mut counts = HashMap::new();
        let mut groups = 0;
        db.for_each_primitive_count_group(|g| {
            groups += 1;
            *counts.entry((g.layer_id, g.owner_type)).or_insert(0) += g.count;
            if g.instance_index.is_some() {
                assert_eq!(g.master_name, Some("BUF"));
            }
        });
        assert_eq!(groups, 4 + 4 + 4 + 3);
        let mut expected = HashMap::new();
        for r in (0..4)
            .map(PrimitiveRef::FlatShape)
            .chain(db.instanced_refs())
        {
            let p = db.resolve_primitive(r).unwrap();
            *expected.entry((p.layer_id, p.owner_type)).or_insert(0) += 1;
        }
        assert_eq!(counts, expected);
        let mut selected = Vec::new();
        db.for_each_owner_type_primitive(&[OwnerType::InstanceBBox, OwnerType::Blockage], |p| {
            assert_eq!(db.primitive_master_name(&p), Some("BUF"));
            selected.push((p.shape_id, db.primitive_orient(&p)));
        });
        assert_eq!(
            selected,
            [(6, Some("R0")), (8, Some("R90")), (9, Some("MY"))]
        );
    });
}

#[test]
fn net_stream_deduplicates_direct_and_repeated_endpoint_parts_by_reference() {
    snapshot_fixture(
        4,
        3,
        1,
        |dir| {
            let metadata = write_endpoints(dir);
            fs::write(dir.join("connectivity.txt"), "clk\tclock\tinstance\tleft/u\tD[0]\tBUF\tin\nclk\tclock\tinstance\tleft/u\tD[0]\tBUF\tin\nOUT\tsignal\tio\t\tOUT\t\tout\n").unwrap();
            metadata
        },
        |db| {
            let mut rows = Vec::new();
            db.for_each_net_primitive("clk", |origin, p| rows.push((origin, p.primitive)));
            assert_eq!(rows.len(), 7);
            assert_eq!(rows.iter().map(|r| r.1).collect::<HashSet<_>>().len(), 7);
            assert!(rows[..4].iter().all(|r| r.0 == NetPrimitiveOrigin::Direct));
            assert!(rows[4..]
                .iter()
                .all(|r| r.0 == NetPrimitiveOrigin::Connected));
            assert!(matches!(
                rows[3].1,
                PrimitiveRef::ViaPart {
                    local_rect_idx: 2,
                    ..
                }
            ));
            assert!(matches!(
                rows[6].1,
                PrimitiveRef::InstanceDetail {
                    local_rect_idx: 1,
                    ..
                }
            ));
            let mut out = Vec::new();
            db.for_each_net_primitive("OUT", |origin, p| out.push((origin, p.shape_id)));
            assert_eq!(
                out,
                [
                    (NetPrimitiveOrigin::Direct, 2),
                    (NetPrimitiveOrigin::Direct, 4)
                ]
            );
        },
    );
}

#[test]
fn cold_and_warm_search_agree_on_placements_aliases_and_metadata() {
    endpoint_fixture(|db| {
        let check = || {
            let expected = |ids: &[ShapeId]| {
                Some(BoundedShapeSearch {
                    shape_ids: ids.to_vec(),
                    truncated: false,
                })
            };
            let pattern = Regex::new("^(left/u|clk)$").unwrap();
            assert_eq!(
                db.query_owner_name_pattern_bounded(&pattern, None, 4, || true),
                expected(&[1, 5, 6, 7])
            );
            assert_eq!(
                db.query_owner_name_pattern_bounded(
                    &pattern,
                    Some(&[OwnerType::Via, OwnerType::InstanceHalo]),
                    2,
                    || true
                ),
                expected(&[5, 7])
            );
            assert_eq!(
                db.query_owner_name_pattern_bounded(
                    &Regex::new("^(left_alias|alias_clk)$").unwrap(),
                    None,
                    2,
                    || true
                ),
                expected(&[5, 6])
            );
            assert_eq!(
                db.query_owner_name_pattern_bounded(&pattern, None, 10, || false),
                None
            );
            assert_eq!(
                db.query_pin_name_bounded("left/u/CK", 5, &|| true),
                expected(&[1, 5])
            );
            assert_eq!(
                db.query_pin_name_bounded("right/u/D[1]", 1, &|| true),
                expected(&[8])
            );
            assert_eq!(
                db.query_pin_name_bounded("D[0]", 4, &|| true),
                expected(&[3, 6, 8, 9])
            );
            assert_eq!(
                db.query_pin_name_bounded("D[1]", 0, &|| true),
                Some(BoundedShapeSearch {
                    shape_ids: vec![],
                    truncated: true
                })
            );
            assert_eq!(
                db.query_bus_name_bounded("signals", 4, &|| true),
                expected(&[1, 2, 4, 5])
            );
            assert_eq!(
                db.query_group_name_bounded("pair", 3, &|| true),
                expected(&[6, 7, 8])
            );
            assert_eq!(
                db.query_group_name_bounded("pair", 1, &|| true),
                Some(BoundedShapeSearch {
                    shape_ids: vec![6],
                    truncated: true
                })
            );
        };
        check();
        // With no owner-name matches, the second poll belongs to instances.
        let polls = std::cell::Cell::new(0);
        assert!(db
            .query_owner_name_pattern_bounded(&Regex::new("^right/u$").unwrap(), None, 1, || {
                polls.set(polls.get() + 1);
                polls.get() < 2
            })
            .is_none());
        assert_eq!(polls.get(), 2);
        assert!(db.name_index.get().is_none());
        assert_eq!(db.query_owner_name("left/u"), [6, 7]);
        assert_eq!(db.query_owner_name("clk"), [1, 5]);
        assert_eq!(db.query_owner_shapes(OwnerType::Via, 91), [5]);
        assert_eq!(db.query_owner_shapes(OwnerType::InstanceBBox, 41), [6]);
        assert_eq!(db.query_owner_shapes(OwnerType::InstanceHalo, 41), [7]);
        assert_eq!(
            db.query_owner_name_pattern(&Regex::new("/u$").unwrap()),
            [6, 7, 8]
        );
        assert_eq!(
            db.query_owner_name_for_owner_types("clk", &[OwnerType::Via]),
            [5]
        );
        assert_eq!(
            db.query_owner_name_for_owner_types_pattern(
                &Regex::new("/u$").unwrap(),
                &[OwnerType::InstanceBBox]
            ),
            [6, 8]
        );
        assert_eq!(db.query_group_name("pair"), [6, 7, 8]);
        assert_eq!(db.query_bus_name("signals"), [1, 2, 4, 5]);
        assert_eq!(db.query_pin_name("left/u/CK"), [1, 5]);
        assert_eq!(db.query_pin_name("right/u/D[1]"), [8]);
        assert_eq!(db.query_pin_name("D[0]"), [3, 6, 8, 9]);
        check();
    });
}

#[test]
fn endpoint_queries_merge_template_and_flat_ports_by_path_without_bus_siblings() {
    endpoint_fixture(|db| {
        db.prewarm_timing_endpoints();
        assert_eq!(db.query_owner_name("left/u"), [6, 7]);
        assert_eq!(db.query_endpoint_pin_name("left/u", "D[0]"), [3, 6]);
        assert_eq!(db.query_endpoint_pin_name("right/u", "right/u/D[0]"), [8]);
        assert!(db.query_endpoint_pin_name("left/u", "d[0]").is_empty());
        assert_eq!(db.query_endpoint_pin_name("", "top/OUT"), [2, 4]);
        let pins = |instance, pin| {
            db.query_endpoint_pin_primitives(instance, pin)
                .into_iter()
                .map(|p| (p.shape_id, p.layer_id, p.bbox))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            pins("left/u", "D[0]"),
            [
                (3, 1, rect(110, 202, 114, 204)),
                (6, 1, rect(102, 198, 104, 202)),
                (6, 1, rect(106, 202, 108, 204)),
            ]
        );
        assert_eq!(
            pins("right/u", "right/u/D[0]"),
            [
                (8, 1, rect(308, 402, 312, 404)),
                (8, 1, rect(306, 406, 308, 408)),
            ]
        );
        assert_eq!(
            pins("", "top/OUT"),
            [(2, 1, rect(0, 80, 2, 82)), (4, 1, rect(4, 82, 6, 84))]
        );
        let timing = |instance_bbox, pin_bbox| EndpointPinGeometry {
            instance_bbox,
            pin_bbox,
        };
        let left = Some(rect(95, 195, 125, 215));
        assert_eq!(
            db.resolve_endpoint_pins(&[
                (" left/u ", "top/d[0]"),
                ("left/u", "D"),
                ("left/u", "D[2]"),
                ("right/u", "D[0]"),
                ("block/solo", "D[0]"),
                ("", "OUT"),
                ("missing", "D[0]")
            ]),
            [
                timing(left, Some(rect(102, 198, 114, 204))),
                timing(left, Some(rect(102, 198, 118, 208))),
                timing(left, None),
                timing(
                    Some(rect(300, 400, 310, 420)),
                    Some(rect(306, 402, 312, 408))
                ),
                timing(
                    Some(rect(500, 600, 520, 610)),
                    Some(rect(512, 598, 518, 604))
                ),
                timing(None, Some(rect(0, 80, 6, 84))),
                EndpointPinGeometry::default(),
            ]
        );
    });
}

#[test]
fn guides_use_oriented_pin_unions_and_reject_ambiguous_instance_aliases() {
    endpoint_fixture(|db| {
        assert!(db.try_unrouted_net_guides().is_none());
        assert_eq!(
            db.unrouted_net_guides(),
            &[UnroutedNetGuide {
                net_name: "fly".into(),
                net_kind: "signal".into(),
                directed: true,
                hub: Point32 { x: 108, y: 201 },
                pin_centers: Arc::from([
                    Point32 { x: 309, y: 405 },
                    Point32 { x: 515, y: 601 },
                    Point32 { x: 3, y: 82 }
                ]),
                bbox: rect(0, 80, 518, 604),
            }]
        );
    });
}
