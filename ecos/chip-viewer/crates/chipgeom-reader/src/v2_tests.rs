use std::fs;
use std::mem::{offset_of, size_of};
use std::path::{Path, PathBuf};

use bytemuck::Pod;
use chipgeom_format::{
    ClockNodeKind, ClockNodeRecord, ClockRecord, ClockTreeMetaRecord, ClockTreeStage,
    ClockTreeStatus, GeometryFileHeader, GeometryFileKind, GeometryMetaRecord, GeometryNameRecord,
    GeometrySidMapRecord, InstanceRecord, MasterGeomRecord, MasterLocalRectRecord, OwnerRef,
    OwnerType, Rect32, ShapeRecord, ShapeState, ViaInstanceRecord, ViaLocalRectRecord,
    ViaMasterGeomRecord, WireSegmentRecord, CLOCK_NODE_OWNER_VALID, CLOCK_TREE_SCHEMA_VERSION,
    GEOMETRY_FILE_FLAG_ZLIB, GEOMETRY_FILE_HEADER_SIZE, GEOMETRY_FILE_MAGIC,
    GEOMETRY_SCHEMA_VERSION, GEOMETRY_SCHEMA_VERSION_V2,
};

use crate::{
    read_clock_tree, read_clock_tree_summary, read_die_bounds, read_manifest, ClockTreeOwner,
    GeometrySnapshot,
};

const MANIFEST: &str = "schema_version=2
shape_count=1
owner_count=1
payload_size=0
instance_count=2
wire_count=1
via_instance_count=1
master_geom_count=1
via_geom_count=1
meta=geometry.meta.bin
shapes=geometry.shapes.bin
owners=geometry.owners.bin
payload=geometry.payload.bin
names=geometry.names.bin
name_index=geometry.name_index.bin
sidmap=geometry.sidmap.bin
masters_geom=geometry.masters_geom.bin
masters_rects=geometry.masters_rects.bin
vias_geom=geometry.vias_geom.bin
vias_rects=geometry.vias_rects.bin
instances=geometry.instances.bin
wires=geometry.wires.bin
via_instances=geometry.vias.bin
grids=geometry.grids.txt
";

fn write_records<T: Pod>(dir: &Path, key: &str, kind: GeometryFileKind, records: &[T]) {
    let payload = bytemuck::cast_slice(records);
    let header = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION_V2,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: kind as u16,
        record_size: size_of::<T>() as u32,
        reserved0: match kind {
            GeometryFileKind::Wires => 2,
            GeometryFileKind::ViaInstances => 3,
            _ => 0,
        },
        record_count: records.len() as u64,
        payload_size: payload.len() as u64,
        ..Default::default()
    };
    let mut bytes = bytemuck::bytes_of(&header).to_vec();
    bytes.extend_from_slice(payload);
    fs::write(dir.join(format!("geometry.{key}.bin")), bytes).unwrap();
}

pub(super) fn fixture(dir: &Path) -> PathBuf {
    use GeometryFileKind::*;
    let path = dir.join("geometry.manifest");
    fs::write(&path, MANIFEST).unwrap();
    fs::write(
        dir.join("geometry.grids.txt"),
        "track\t0\tx\t10\t20\t3\t2\tM1\n",
    )
    .unwrap();
    let owner = OwnerRef {
        owner_type: OwnerType::Die as u8,
        ..Default::default()
    };
    let die = ShapeRecord {
        id: 1,
        state: ShapeState::Alive as u8,
        bbox: Rect32 {
            lx: -10,
            ly: -20,
            hx: 100,
            hy: 200,
        },
        ..Default::default()
    };
    let names = b"INVAV12u0u1";
    let index = [(0, 3), (3, 1), (4, 3), (7, 2), (9, 2)].map(|(name_offset, name_size)| {
        GeometryNameRecord {
            name_offset,
            name_size,
            ..Default::default()
        }
    });
    let meta = GeometryMetaRecord {
        shape_count: 1,
        owner_count: 1,
        name_record_count: index.len() as u64,
        name_payload_size: names.len() as u64,
        next_shape_id: 6,
        ..Default::default()
    };
    write_records(dir, "meta", Meta, &[meta]);
    write_records(dir, "shapes", Shapes, &[die]);
    write_records(dir, "owners", Owners, &[owner]);
    write_records::<u8>(dir, "payload", Payload, &[]);
    write_records(dir, "names", Names, names);
    write_records(dir, "name_index", NameIndex, &index);
    write_records(
        dir,
        "sidmap",
        SidMap,
        &[GeometrySidMapRecord { shape_id: 1, owner }],
    );
    let master = MasterGeomRecord {
        name_id: 1,
        origin_x: -1,
        width: 10,
        height: 20,
        rect_count: 1,
        pin_rect_count: 1,
        ..Default::default()
    };
    let rect = Rect32 {
        lx: -1,
        ly: 2,
        hx: 3,
        hy: 7,
    };
    let pin = MasterLocalRectRecord {
        layer_id: 1,
        pin_name_id: 2,
        local_rect: rect,
        path2: 5,
        ..Default::default()
    };
    let via = ViaMasterGeomRecord {
        local_name_id: 3,
        rect_count: 1,
        local_bbox: rect,
        ..Default::default()
    };
    let cut = ViaLocalRectRecord {
        layer_id: 2,
        part: 1,
        local_rect: rect,
        ..Default::default()
    };
    let instances = [0, 1].map(|i| InstanceRecord {
        shape_id: 4 + u64::from(i),
        path0: i,
        name_id: 4 + i,
        orient: 7,
        ..Default::default()
    });
    let wire = WireSegmentRecord {
        owner_id: 93,
        path0: 1 << 31,
        mask: 255,
        layer_id: 42,
        ..Default::default()
    };
    write_records(dir, "wires", Wires, &[wire]);
    let placement = ViaInstanceRecord {
        mask_cut: 3,
        ..Default::default()
    };
    write_records(dir, "masters_geom", MasterGeomTable, &[master]);
    write_records(dir, "masters_rects", MasterGeomRects, &[pin]);
    write_records(dir, "vias_geom", ViaGeomTable, &[via]);
    write_records(dir, "vias_rects", ViaGeomRects, &[cut]);
    write_records(dir, "instances", Instances, &instances);
    write_records(dir, "vias", ViaInstances, &[placement]);
    path
}

#[test]
fn opens_nonempty_v2_without_view_and_maps_all_sidecars() {
    let dir = tempfile::tempdir().unwrap();
    let snapshot = GeometrySnapshot::open(fixture(dir.path())).unwrap();
    let manifest = snapshot.manifest();
    assert!(snapshot.is_instanced());
    assert!(snapshot.is_v2());
    assert_eq!(snapshot.schema_version(), 2);
    assert_eq!(manifest.view, None);
    assert!(snapshot.view_tiles().is_empty());
    assert!(snapshot.view_tile_records().is_empty());
    assert_eq!(
        read_die_bounds(manifest).unwrap(),
        Some(snapshot.shapes()[0].bbox)
    );
    assert_eq!(snapshot.grid_metadata()[0].count, 3);
    assert_eq!(
        snapshot.name_by_id(snapshot.master_geometries()[0].name_id),
        Some("INV")
    );
    assert_eq!(
        snapshot.name_by_id(snapshot.master_rects()[0].pin_name_id),
        Some("A")
    );
    assert_eq!(snapshot.master_rects()[0].path2, 5);
    assert_eq!(
        snapshot.name_by_id(snapshot.via_geometries()[0].local_name_id),
        Some("V12")
    );
    assert_eq!(
        snapshot.via_rects()[0].local_rect,
        snapshot.via_geometries()[0].local_bbox
    );
    assert_eq!(
        snapshot.name_by_id(snapshot.instances()[1].name_id),
        Some("u1")
    );
    assert_eq!(snapshot.via_instances()[0].mask_cut, 3);
    assert_eq!(snapshot.wire_base_shape_id(), 2);
    assert_eq!(snapshot.via_base_shape_id(), 3);
    let sizes = snapshot.file_sizes();
    assert_eq!(sizes.view, 0);
    assert_eq!(
        [
            sizes.masters_geom,
            sizes.masters_rects,
            sizes.vias_geom,
            sizes.vias_rects,
            sizes.instances,
            sizes.via_instances,
            sizes.wires
        ],
        [56, 32, 48, 20, 160, 48, 40].map(|size| GEOMETRY_FILE_HEADER_SIZE + size)
    );
    let files: Vec<_> = manifest.side_files().collect();
    let mut total = 0;
    for line in MANIFEST.lines() {
        let (_, value) = line.split_once('=').unwrap();
        if value.starts_with("geometry.") {
            let file = dir.path().join(value);
            assert!(files.contains(&file.as_path()), "{value}");
            if value.ends_with(".bin") {
                total += file.metadata().unwrap().len() as usize;
            }
        }
    }
    assert_eq!(sizes.total(), total);
}

#[test]
fn requires_every_v2_key_and_file_and_rejects_unsafe_paths() {
    let dir = tempfile::tempdir().unwrap();
    let path = fixture(dir.path());
    for line in MANIFEST.lines() {
        let (key, value) = line.split_once('=').unwrap();
        fs::write(&path, MANIFEST.replace(&format!("{line}\n"), "")).unwrap();
        assert!(read_manifest(&path).is_err(), "missing {key}");
        if !value.starts_with("geometry.") {
            continue;
        }
        fs::write(&path, MANIFEST.replace(value, "../outside")).unwrap();
        assert!(read_manifest(&path)
            .unwrap_err()
            .to_string()
            .contains(&format!("unsafe {key}")));
        fs::write(&path, MANIFEST.replace(value, "missing.bin")).unwrap();
        assert!(GeometrySnapshot::open(&path).is_err(), "missing {value}");
    }
}

#[test]
fn rejects_unsupported_versions_and_wrong_view_contracts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("geometry.manifest");
    for version in [0, 1, 3, u32::MAX] {
        fs::write(
            &path,
            MANIFEST.replace("schema_version=2", &format!("schema_version={version}")),
        )
        .unwrap();
        assert!(
            read_manifest(&path).is_err(),
            "version {version} without view"
        );
    }
    for view in ["", "geometry.view.bin"] {
        fs::write(&path, format!("{MANIFEST}view={view}\n")).unwrap();
        assert!(read_manifest(&path)
            .unwrap_err()
            .to_string()
            .contains("view"));
    }
}

#[test]
fn rejects_mismatched_manifest_counts_and_invalid_binary_headers() {
    let dir = tempfile::tempdir().unwrap();
    let path = fixture(dir.path());
    for line in MANIFEST.lines() {
        let (key, value) = line.split_once('=').unwrap();
        if key.ends_with("_count") {
            fs::write(&path, MANIFEST.replace(line, &format!("{key}=99"))).unwrap();
            assert!(GeometrySnapshot::open(&path).is_err(), "{key}");
            fs::write(&path, MANIFEST).unwrap();
        }
        if value.ends_with(".bin") {
            let file = dir.path().join(value);
            let original = fs::read(&file).unwrap();
            for (offset, mask) in [
                (offset_of!(GeometryFileHeader, magic), 1),
                (offset_of!(GeometryFileHeader, schema_version), 1),
                (offset_of!(GeometryFileHeader, file_kind), 1),
                (offset_of!(GeometryFileHeader, record_size), 1),
                (offset_of!(GeometryFileHeader, record_count), 1),
            ] {
                let mut bytes = original.clone();
                bytes[offset] ^= mask;
                fs::write(&file, bytes).unwrap();
                assert!(
                    GeometrySnapshot::open(&path).is_err(),
                    "{key} header offset {offset}"
                );
            }
            fs::write(&file, original).unwrap();
        }
    }
}

#[test]
fn rejects_invalid_template_ranges_and_instance_references() {
    for (file, offset, value) in [
        (
            "masters_geom",
            offset_of!(MasterGeomRecord, rect_first),
            u32::MAX,
        ),
        ("masters_geom", offset_of!(MasterGeomRecord, rect_count), 2),
        (
            "masters_geom",
            offset_of!(MasterGeomRecord, pin_rect_count),
            2,
        ),
        (
            "vias_geom",
            offset_of!(ViaMasterGeomRecord, rect_first),
            u32::MAX,
        ),
        ("vias_geom", offset_of!(ViaMasterGeomRecord, rect_count), 2),
        ("instances", offset_of!(InstanceRecord, shape_id), 3),
        ("instances", offset_of!(InstanceRecord, master_id), 1),
        ("vias", offset_of!(ViaInstanceRecord, orient), 8),
        ("wires", offset_of!(WireSegmentRecord, is_special), 2),
        ("vias", offset_of!(ViaInstanceRecord, via_master_id), 1),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = fixture(dir.path());
        let file = dir.path().join(format!("geometry.{file}.bin"));
        let mut bytes = fs::read(&file).unwrap();
        let start = GEOMETRY_FILE_HEADER_SIZE + offset;
        bytes[start..start + 4].copy_from_slice(&value.to_le_bytes());
        fs::write(&file, bytes).unwrap();
        assert!(
            GeometrySnapshot::open(path).is_err(),
            "{} at {offset}",
            file.display()
        );
    }
}

fn add_clock_tree(dir: &Path, owner_index: u32) {
    use GeometryFileKind::*;
    let strings = b"clk";
    let meta = ClockTreeMetaRecord {
        string_size: strings.len() as u64,
        schema_version: CLOCK_TREE_SCHEMA_VERSION,
        stage: ClockTreeStage::Cts as u16,
        status: ClockTreeStatus::TopologyOnly as u16,
        clock_count: 1,
        node_count: 1,
        ..Default::default()
    };
    let clock = ClockRecord {
        name_size: strings.len() as u32,
        master_clock_id: u32::MAX,
        node_count: 1,
        ..Default::default()
    };
    let node = ClockNodeRecord {
        owner_index,
        kind: ClockNodeKind::Sink as u8,
        flags: if owner_index == u32::MAX {
            0
        } else {
            CLOCK_NODE_OWNER_VALID
        },
        ..Default::default()
    };
    // Clock metadata has a single fixed record followed by the clock and root tables.
    let payload = [bytemuck::bytes_of(&meta), bytemuck::bytes_of(&clock)].concat();
    let header = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION_V2,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: ClockTreeMeta as u16,
        record_size: size_of::<ClockTreeMetaRecord>() as u32,
        record_count: 1,
        payload_size: payload.len() as u64,
        ..Default::default()
    };
    fs::write(
        dir.join("geometry.ct_meta.bin"),
        [bytemuck::bytes_of(&header), &payload].concat(),
    )
    .unwrap();
    write_records(dir, "ct_nodes", ClockTreeNodes, &[node]);
    write_records::<chipgeom_format::ClockEdgeRecord>(dir, "ct_edges", ClockTreeEdges, &[]);
    write_records::<chipgeom_format::ClockTimingRecord>(dir, "ct_timing", ClockTreeTiming, &[]);
    write_records(dir, "ct_strings", ClockTreeStrings, strings);
    fs::write(
        dir.join("geometry.manifest"),
        format!(
            "{MANIFEST}clock_tree_schema_version=1
clock_tree_meta=geometry.ct_meta.bin
clock_tree_nodes=geometry.ct_nodes.bin
clock_tree_edges=geometry.ct_edges.bin
clock_tree_timing=geometry.ct_timing.bin
clock_tree_strings=geometry.ct_strings.bin
"
        ),
    )
    .unwrap();
}

pub(crate) fn compress(bytes: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(bytes).unwrap();
    encoder.finish().unwrap()
}

#[test]
fn clock_tree_summary_reads_v1_with_a_59_byte_string_table() {
    let dir = tempfile::tempdir().unwrap();
    add_clock_tree(dir.path(), 0);
    let path = dir.path().join("geometry.manifest");
    let text = fs::read_to_string(&path).unwrap().replacen(
        "schema_version=2",
        "schema_version=1\nview=geometry.view.bin",
        1,
    );
    fs::write(&path, text).unwrap();
    let manifest = read_manifest(&path).unwrap();
    for file in manifest.clock_tree_side_files() {
        let mut bytes = fs::read(file).unwrap();
        bytemuck::from_bytes_mut::<GeometryFileHeader>(&mut bytes[..GEOMETRY_FILE_HEADER_SIZE])
            .schema_version = GEOMETRY_SCHEMA_VERSION;
        fs::write(file, bytes).unwrap();
    }
    let strings = manifest.clock_tree_strings.as_ref().unwrap();
    assert_eq!(fs::metadata(strings).unwrap().len(), 59);
    let tree = read_clock_tree(&manifest).unwrap().unwrap();
    assert_eq!(tree.clock_name(&tree.clocks[0]), Some("clk"));
    assert_eq!(read_clock_tree_summary(&manifest).unwrap(), Some(tree.meta));
}

#[test]
fn clock_tree_summary_distinguishes_absent_incomplete_and_missing_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = fixture(dir.path());
    let absent = read_manifest(&path).unwrap();
    assert_eq!(read_clock_tree_summary(&absent).unwrap(), None);
    fs::write(&path, format!("{MANIFEST}clock_tree_schema_version=1\n")).unwrap();
    let incomplete = read_manifest(&path).unwrap();
    assert!(read_clock_tree_summary(&incomplete)
        .unwrap_err()
        .to_string()
        .contains("incomplete"));

    add_clock_tree(dir.path(), 1);
    let manifest = read_manifest(&path).unwrap();
    fs::remove_file(manifest.clock_tree_edges.as_ref().unwrap()).unwrap();
    assert!(read_clock_tree_summary(&manifest).is_err());
}

#[test]
fn clock_tree_summary_and_snapshot_reject_mixed_epochs_and_bad_metadata() {
    let dir = tempfile::tempdir().unwrap();
    add_clock_tree(dir.path(), 1);
    let manifest = read_manifest(&dir.path().join("geometry.manifest")).unwrap();
    let mut mixed = manifest.clone();
    let other = dir.path().join("other");
    fs::create_dir(&other).unwrap();
    let timing = other.join("geometry.ct_timing.bin");
    fs::copy(manifest.clock_tree_timing.as_ref().unwrap(), &timing).unwrap();
    mixed.clock_tree_timing = Some(timing);
    let check = |manifest: &crate::GeometryManifest, reason: &str| {
        let summary = read_clock_tree_summary(manifest).unwrap_err().to_string();
        assert!(summary.contains(reason), "{summary}");
        assert_eq!(read_clock_tree(manifest).unwrap_err().to_string(), summary);
    };
    check(&mixed, "one epoch");
    let meta = manifest.clock_tree_meta.as_ref().unwrap();
    let original = fs::read(meta).unwrap();
    for (offset, reason) in [
        (offset_of!(GeometryFileHeader, record_count), "record shape"),
        (
            GEOMETRY_FILE_HEADER_SIZE + offset_of!(ClockTreeMetaRecord, stage),
            "stage",
        ),
        (
            GEOMETRY_FILE_HEADER_SIZE + offset_of!(ClockTreeMetaRecord, root_count),
            "payload length",
        ),
    ] {
        let mut bytes = original.clone();
        bytes[offset] = u8::MAX;
        fs::write(meta, bytes).unwrap();
        check(&manifest, reason);
    }
}

#[test]
fn clock_tree_summary_rejects_invalid_sibling_headers_counts_and_lengths() {
    let dir = tempfile::tempdir().unwrap();
    add_clock_tree(dir.path(), 1);
    let manifest = read_manifest(&dir.path().join("geometry.manifest")).unwrap();
    let path = manifest.clock_tree_nodes.as_ref().unwrap();
    let original = fs::read(path).unwrap();
    let reject = |bytes: &[u8]| {
        fs::write(path, bytes).unwrap();
        assert!(read_clock_tree_summary(&manifest).is_err());
    };
    for offset in [
        offset_of!(GeometryFileHeader, magic),
        offset_of!(GeometryFileHeader, header_size),
        offset_of!(GeometryFileHeader, schema_version),
        offset_of!(GeometryFileHeader, file_kind),
        offset_of!(GeometryFileHeader, flags),
        offset_of!(GeometryFileHeader, record_size),
        offset_of!(GeometryFileHeader, payload_size),
    ] {
        let mut bytes = original.clone();
        bytes[offset] ^= 2;
        reject(&bytes);
    }
    reject(&original[..GEOMETRY_FILE_HEADER_SIZE - 1]);
    reject(&original[..original.len() - 1]);
    reject(&[original.as_slice(), &[0]].concat());

    // Internally consistent table, but the metadata declares one node.
    write_records::<ClockNodeRecord>(
        dir.path(),
        "ct_nodes",
        GeometryFileKind::ClockTreeNodes,
        &[],
    );
    assert!(read_clock_tree_summary(&manifest).is_err());
    assert!(read_clock_tree(&manifest).is_err());

    // Matching counts must not let an overflowing byte length wrap to zero.
    let count = 1_u64 << 63;
    let meta = manifest.clock_tree_meta.as_ref().unwrap();
    let mut bytes = fs::read(meta).unwrap();
    let start = GEOMETRY_FILE_HEADER_SIZE + offset_of!(ClockTreeMetaRecord, node_count);
    bytes[start..start + 8].copy_from_slice(&count.to_le_bytes());
    fs::write(meta, bytes).unwrap();
    let mut header: GeometryFileHeader = bytemuck::pod_read_unaligned(&fs::read(path).unwrap());
    header.record_count = count;
    reject(bytemuck::bytes_of(&header));
}

#[test]
fn clock_tree_summary_requires_nonempty_compressed_siblings_but_does_not_inflate_them() {
    let dir = tempfile::tempdir().unwrap();
    add_clock_tree(dir.path(), 1);
    let manifest = read_manifest(&dir.path().join("geometry.manifest")).unwrap();
    let expected = read_clock_tree(&manifest).unwrap().unwrap().meta;
    let file = manifest.clock_tree_nodes.as_ref().unwrap();
    let mut bytes = fs::read(file).unwrap();
    bytes.truncate(GEOMETRY_FILE_HEADER_SIZE);
    let header = bytemuck::from_bytes_mut::<GeometryFileHeader>(&mut bytes);
    header.flags = GEOMETRY_FILE_FLAG_ZLIB;
    fs::write(file, &bytes).unwrap();
    assert!(read_clock_tree_summary(&manifest).is_err());
    bytes.push(0); // Not a valid stream, but a catalog read only checks the header.
    fs::write(file, &bytes).unwrap();
    assert_eq!(read_clock_tree_summary(&manifest).unwrap(), Some(expected));
    assert!(read_clock_tree(&manifest).is_err());
    bytes[offset_of!(GeometryFileHeader, payload_size)] ^= 1;
    fs::write(file, bytes).unwrap();
    assert!(read_clock_tree_summary(&manifest).is_err());
}

#[test]
fn compressed_v2_snapshot_with_virtual_clock_owners_and_compact_routes() {
    use chipgeom_format::transform_via_rect;
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let path = fixture(dir);
    add_clock_tree(dir, 2);
    let via = ViaInstanceRecord {
        x: 20,
        y: -4,
        orient: 3,
        mask_cut: 5,
        ..Default::default()
    };
    write_records(dir, "vias", GeometryFileKind::ViaInstances, &[via]);
    let mut heap = 0;
    for file in fs::read_dir(dir).unwrap() {
        let file = file.unwrap().path();
        if file.extension().is_none_or(|e| e != "bin") {
            continue;
        }
        let bytes = fs::read(&file).unwrap();
        let (head, payload) = bytes.split_at(GEOMETRY_FILE_HEADER_SIZE);
        let mut header: GeometryFileHeader = bytemuck::pod_read_unaligned(head);
        header.flags = GEOMETRY_FILE_FLAG_ZLIB;
        if !file.file_name().unwrap().to_str().unwrap().contains(".ct_") {
            heap += payload.len().next_multiple_of(8);
        }
        fs::write(
            file,
            [bytemuck::bytes_of(&header), &compress(payload)].concat(),
        )
        .unwrap();
    }
    let snapshot = GeometrySnapshot::open(&path).unwrap();
    assert!(snapshot.is_instanced());
    assert_eq!(snapshot.wires()[0].mask, 255);
    assert_eq!(snapshot.wire_base_shape_id(), 2);
    assert_eq!(snapshot.via_base_shape_id(), 3);
    assert!(snapshot
        .manifest()
        .side_files()
        .any(|p| p.ends_with("geometry.wires.bin")));
    assert_eq!(snapshot.mapped_bytes().total(), 0);
    assert_eq!(snapshot.decoded_heap_bytes(), heap);
    assert_eq!(snapshot.via_instances(), &[via]);
    assert_eq!(
        snapshot.via_instances()[0].world_bbox(&snapshot.via_geometries()[0]),
        transform_via_rect(snapshot.via_geometries()[0].local_bbox, 20, -4, 3)
    );
    let tree = snapshot.clock_tree().unwrap().unwrap();
    assert_eq!(tree.nodes[0].owner_index, 2);
    assert_eq!(
        read_clock_tree_summary(snapshot.manifest()).unwrap(),
        Some(tree.meta)
    );
    assert_eq!(
        read_die_bounds(snapshot.manifest()).unwrap(),
        Some(snapshot.shapes()[0].bbox)
    );
    drop(snapshot);
    let file = dir.join("geometry.vias.bin");
    let mut bytes = fs::read(&file).unwrap();
    bytemuck::from_bytes_mut::<GeometryFileHeader>(&mut bytes[..GEOMETRY_FILE_HEADER_SIZE])
        .reserved0 = 2;
    fs::write(file, bytes).unwrap();
    assert!(GeometrySnapshot::open(path).is_err());
}

#[test]
fn rejects_unknown_flags_truncated_trailing_and_wrong_length_streams() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("table");
    let data = vec![42; 1024 * 1024 + 3];
    let stream = compress(&data);
    let read = |flags, len, payload: &[u8]| {
        let header = GeometryFileHeader {
            magic: GEOMETRY_FILE_MAGIC,
            schema_version: GEOMETRY_SCHEMA_VERSION_V2,
            header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
            file_kind: GeometryFileKind::Names as u16,
            flags,
            record_size: 1,
            record_count: len,
            payload_size: len,
            ..Default::default()
        };
        fs::write(&path, [bytemuck::bytes_of(&header), payload].concat()).unwrap();
        crate::Table::<u8>::open(&path, GeometryFileKind::Names, GEOMETRY_SCHEMA_VERSION_V2)
    };
    let len = data.len() as u64;
    assert_eq!(read(1, len, &stream).unwrap().records(), data);
    assert!(read(3, len, &stream).is_err());
    assert!(read(2, len, &data).is_err());
    assert!(read(1, len, &stream[..stream.len() - 1]).is_err());
    assert!(read(1, len, &[&stream[..], &[0]].concat()).is_err());
    assert!(read(1, len - 1, &stream).is_err());
    assert!(read(1, len + 1, &stream).is_err());
}

#[test]
fn validates_and_resolves_virtual_clock_owners_and_isolates_bad_extensions() {
    let dir = tempfile::tempdir().unwrap();
    let path = fixture(dir.path());
    for index in [0, 1, 2, u32::MAX] {
        add_clock_tree(dir.path(), index);
        let snapshot = GeometrySnapshot::open(&path).unwrap();
        let tree = snapshot.clock_tree().unwrap().unwrap();
        let owner = snapshot.clock_tree_owner(tree.nodes[0].owner_index);
        match index {
            0 => assert!(
                matches!(owner, Some(ClockTreeOwner::Owner(record)) if record.owner_type == OwnerType::Die as u8)
            ),
            u32::MAX => assert!(owner.is_none()),
            _ => assert!(
                matches!(owner, Some(ClockTreeOwner::Instance(record)) if record.path0 == index - 1)
            ),
        }
    }
    add_clock_tree(dir.path(), 3);
    let snapshot = GeometrySnapshot::open(&path).unwrap();
    assert!(snapshot
        .clock_tree()
        .unwrap_err()
        .to_string()
        .contains("owner index"));
    assert!(snapshot.clock_tree_owner(3).is_none());
    add_clock_tree(dir.path(), 1);
    let manifest = read_manifest(&path).unwrap();
    let file = manifest.clock_tree_nodes.as_ref().unwrap();
    let mut bytes = fs::read(file).unwrap();
    bytes[offset_of!(GeometryFileHeader, schema_version)] = 1;
    fs::write(file, bytes).unwrap();
    assert!(read_clock_tree(&manifest)
        .unwrap_err()
        .to_string()
        .contains("invalid clock-tree header"));
}
