use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use bytemuck::Pod;
use chipgeom_format::{
    ClockEdgeKind, ClockEdgeRecord, ClockEdgeTransition, ClockNodeKind, ClockNodeRecord,
    ClockRecord, ClockTimingRecord, ClockTreeAnalysisSource, ClockTreeMetaRecord, ClockTreeStage,
    ClockTreeStatus, GeometryDeltaRecord, GeometryFileHeader, GeometryFileKind, GeometryMetaRecord,
    GeometryNameRecord, GeometrySidMapRecord, GeometryViewTileRecord, InstanceRecord, LinePayload,
    MasterGeomRecord, MasterLocalRectRecord, OwnerRef, OwnerType, Point32, Rect32, RectPayload,
    ShapeKind, ShapeRecord, ShapeState, ViaInstanceRecord, ViaLocalRectRecord, ViaMasterGeomRecord,
    WireSegmentRecord, CLOCK_NODE_OWNER_VALID, CLOCK_TIMING_ARRIVAL_VALID,
    CLOCK_TREE_SCHEMA_VERSION, GEOMETRY_FILE_FLAG_ZLIB, GEOMETRY_FILE_HEADER_SIZE,
    GEOMETRY_FILE_MAGIC, GEOMETRY_SCHEMA_VERSION, GEOMETRY_SCHEMA_VERSION_V2,
    MASTER_LOCAL_RECT_OBS, MASTER_LOCAL_RECT_PIN, VIA_LOCAL_RECT_BOTTOM, VIA_LOCAL_RECT_CUT,
    VIA_LOCAL_RECT_TOP,
};
use flate2::{write::ZlibEncoder, Compression};

use crate::{read_clock_tree_summary, read_die_bounds, read_manifest, GeometrySnapshot};

fn zlib_compress(data: &[u8]) -> Vec<u8> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(data).unwrap();
    encoder.finish().unwrap()
}

fn write_bin_file<T: Pod>(
    path: &Path,
    schema_version: u32,
    kind: GeometryFileKind,
    records: &[T],
    compress: bool,
    reserved0: u64,
) {
    let raw = bytemuck::cast_slice::<T, u8>(records);
    let header = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: kind as u16,
        flags: if compress { GEOMETRY_FILE_FLAG_ZLIB } else { 0 },
        record_size: core::mem::size_of::<T>() as u32,
        record_count: records.len() as u64,
        payload_size: raw.len() as u64,
        reserved0,
        reserved1: 0,
    };
    let mut out = bytemuck::bytes_of(&header).to_vec();
    if compress {
        out.extend_from_slice(&zlib_compress(raw));
    } else {
        out.extend_from_slice(raw);
    }
    std::fs::write(path, out).unwrap();
}

struct NamePool {
    bytes: Vec<u8>,
    records: Vec<GeometryNameRecord>,
}

impl NamePool {
    fn new() -> Self {
        Self {
            bytes: Vec::new(),
            records: Vec::new(),
        }
    }

    fn add_local(&mut self, text: &str) -> u32 {
        let offset = self.bytes.len() as u64;
        self.bytes.extend_from_slice(text.as_bytes());
        self.records.push(GeometryNameRecord {
            owner_type: OwnerType::None as u8,
            owner_id: 0,
            name_offset: offset,
            name_size: text.len() as u32,
            ..Default::default()
        });
        self.records.len() as u32
    }

    fn add_owner(&mut self, kind: OwnerType, owner_id: u64, text: &str) -> u32 {
        let offset = self.bytes.len() as u64;
        self.bytes.extend_from_slice(text.as_bytes());
        self.records.push(GeometryNameRecord {
            owner_type: kind as u8,
            owner_id,
            name_offset: offset,
            name_size: text.len() as u32,
            ..Default::default()
        });
        self.records.len() as u32
    }
}

struct V2FixtureBuilder {
    flat_shapes: Vec<ShapeRecord>,
    flat_owners: Vec<OwnerRef>,
    flat_payload: Vec<u8>,
    names: NamePool,
    wires: Vec<WireSegmentRecord>,
    masters: Vec<MasterGeomRecord>,
    master_rects: Vec<MasterLocalRectRecord>,
    vias: Vec<ViaMasterGeomRecord>,
    via_rects: Vec<ViaLocalRectRecord>,
    instances: Vec<InstanceRecord>,
    via_instances: Vec<ViaInstanceRecord>,
    layers_txt: String,
    grids_txt: String,
    compress: bool,
    active_epoch: Option<u64>,
}

impl V2FixtureBuilder {
    fn new() -> Self {
        Self {
            flat_shapes: Vec::new(),
            flat_owners: Vec::new(),
            flat_payload: Vec::new(),
            names: NamePool::new(),
            wires: Vec::new(),
            masters: Vec::new(),
            master_rects: Vec::new(),
            vias: Vec::new(),
            via_rects: Vec::new(),
            instances: Vec::new(),
            via_instances: Vec::new(),
            layers_txt: "layer_id\torder\ttype\tdirection\twidth\tpitch_x\tpitch_y\tname\n\
                         1\t1\trouting\thorizontal\t10\t20\t20\tM1\n\
                         2\t2\tcut\tunknown\t10\t0\t0\tV1\n\
                         3\t3\trouting\tvertical\t10\t20\t20\tM2\n"
                .to_string(),
            grids_txt: "type\tindex\tdirection\tstart\tstep\tcount\twidth\tlayers\n".to_string(),
            compress: false,
            active_epoch: Some(1774_9403_4643_1234_567u64),
        }
    }

    fn add_flat_rect(&mut self, layer_id: u16, rect: Rect32, owner: OwnerRef) -> u64 {
        let owner_index = self.flat_owners.len() as u32;
        self.flat_owners.push(owner);
        let id = self.flat_shapes.len() as u64 + 1;
        let payload_offset = self.flat_payload.len() as u64;
        self.flat_payload
            .extend_from_slice(bytemuck::bytes_of(&RectPayload { rect }));
        self.flat_shapes.push(ShapeRecord {
            id,
            version: 1,
            layer_id,
            kind: ShapeKind::Rect as u8,
            state: ShapeState::Alive as u8,
            flags: 0,
            reserved_padding0: 0,
            owner_index,
            payload_offset,
            payload_size: core::mem::size_of::<RectPayload>() as u32,
            style_class: 0,
            bbox: rect,
        });
        id
    }

    fn write_to(&mut self, dir: &Path) -> PathBuf {
        let mut next = self.flat_shapes.len() as u64 + 1;
        let wire_base = if self.wires.is_empty() { 0 } else { next };
        next += self.wires.len() as u64;
        let via_base = if self.via_instances.is_empty() {
            0
        } else {
            next
        };
        next += self.via_instances.len() as u64;
        for inst in &mut self.instances {
            inst.shape_id = next;
            next += 1;
            if inst.has_halo != 0 {
                inst.halo_shape_id_off = 1;
                next += 1;
            }
        }
        let next_shape_id = next;

        let sidmap: Vec<GeometrySidMapRecord> = self
            .flat_shapes
            .iter()
            .map(|s| GeometrySidMapRecord {
                shape_id: s.id,
                owner: self.flat_owners[s.owner_index as usize],
            })
            .collect();
        let meta = GeometryMetaRecord {
            shape_count: self.flat_shapes.len() as u64,
            owner_count: self.flat_owners.len() as u64,
            payload_size: self.flat_payload.len() as u64,
            name_record_count: self.names.records.len() as u64,
            name_payload_size: self.names.bytes.len() as u64,
            next_shape_id,
            reserved0: 0,
            reserved1: 0,
        };

        let c = self.compress;
        let v = GEOMETRY_SCHEMA_VERSION_V2;
        write_bin_file(
            &dir.join("geometry.meta.bin"),
            v,
            GeometryFileKind::Meta,
            &[meta],
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.shapes.bin"),
            v,
            GeometryFileKind::Shapes,
            &self.flat_shapes,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.owners.bin"),
            v,
            GeometryFileKind::Owners,
            &self.flat_owners,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.payload.bin"),
            v,
            GeometryFileKind::Payload,
            &self.flat_payload,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.names.bin"),
            v,
            GeometryFileKind::Names,
            &self.names.bytes,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.name_index.bin"),
            v,
            GeometryFileKind::NameIndex,
            &self.names.records,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.sidmap.bin"),
            v,
            GeometryFileKind::SidMap,
            &sidmap,
            c,
            0,
        );
        write_bin_file::<GeometryDeltaRecord>(
            &dir.join("geometry.delta.bin"),
            v,
            GeometryFileKind::Delta,
            &[],
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.wires.bin"),
            v,
            GeometryFileKind::Wires,
            &self.wires,
            c,
            wire_base,
        );
        write_bin_file(
            &dir.join("geometry.masters.geom.bin"),
            v,
            GeometryFileKind::MasterGeomTable,
            &self.masters,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.masters.rects.bin"),
            v,
            GeometryFileKind::MasterGeomRects,
            &self.master_rects,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.vias.geom.bin"),
            v,
            GeometryFileKind::ViaGeomTable,
            &self.vias,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.vias.rects.bin"),
            v,
            GeometryFileKind::ViaGeomRects,
            &self.via_rects,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.instances.bin"),
            v,
            GeometryFileKind::Instances,
            &self.instances,
            c,
            0,
        );
        write_bin_file(
            &dir.join("geometry.vias.bin"),
            v,
            GeometryFileKind::ViaInstances,
            &self.via_instances,
            c,
            via_base,
        );

        std::fs::write(dir.join("geometry.layers.txt"), &self.layers_txt).unwrap();
        std::fs::write(
            dir.join("geometry.sites.txt"),
            "name\tclass\tsymmetry\torient\twidth\theight\tis_overlap\n",
        )
        .unwrap();
        std::fs::write(dir.join("geometry.masters.txt"), "name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\n").unwrap();
        std::fs::write(dir.join("geometry.vias.txt"), "name\tmaster\ttype\trule\tbottom\tcut\ttop\tcut_width\tcut_height\tcut_spacing_x\tcut_spacing_y\tenclosure_bottom_x\tenclosure_bottom_y\tenclosure_top_x\tenclosure_top_y\trows\tcols\tdefault\n").unwrap();
        std::fs::write(dir.join("geometry.grids.txt"), &self.grids_txt).unwrap();
        std::fs::write(
            dir.join("geometry.connectivity.txt"),
            "net\tkind\tendpoint_type\tinstance\tpin\tmaster\tpin_direction\n",
        )
        .unwrap();
        std::fs::write(dir.join("geometry.nets.txt"), "name\tkind\n").unwrap();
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

        let mut manifest = String::new();
        manifest.push_str("schema_version=2\n");
        if let Some(epoch) = self.active_epoch {
            manifest.push_str(&format!("active_epoch={epoch}\n"));
        }
        manifest.push_str(&format!(
            "shape_count={}\n\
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
             groups=geometry.groups.txt\n",
            self.flat_shapes.len(),
            self.flat_owners.len(),
            self.flat_payload.len(),
            self.wires.len(),
            self.instances.len(),
            self.via_instances.len(),
            self.masters.len(),
            self.vias.len(),
        ));
        let manifest_path = dir.join("geometry.manifest");
        std::fs::write(&manifest_path, manifest).unwrap();
        manifest_path
    }
}

#[test]
fn v2_manifest_validation_enforces_required_keys_forbids_view_and_checks_paths() {
    let dir = tempfile::tempdir().unwrap();
    let mut builder = V2FixtureBuilder::new();
    let manifest_path = builder.write_to(dir.path());
    let base = std::fs::read_to_string(&manifest_path).unwrap();

    // Valid manifest parses with active_epoch > 2^53 and side_files covers all 7 v2 tables.
    let parsed = read_manifest(&manifest_path).unwrap();
    assert_eq!(parsed.schema_version, 2);
    assert_eq!(parsed.active_epoch, Some(1774_9403_4643_1234_567u64));
    assert!(parsed.view.is_none());
    let side_files: Vec<_> = parsed.side_files().collect();
    assert!(side_files.iter().any(|p| p.ends_with("geometry.wires.bin")));
    assert!(side_files.iter().any(|p| p.ends_with("geometry.vias.bin")));

    // Forbidden `view=` (even empty!) on v2.
    let with_empty_view = format!("{base}view=\n");
    std::fs::write(&manifest_path, &with_empty_view).unwrap();
    assert!(read_manifest(&manifest_path).is_err());

    // Unsupported schema version
    let bad_version = base.replace("schema_version=2", "schema_version=3");
    std::fs::write(&manifest_path, &bad_version).unwrap();
    assert!(read_manifest(&manifest_path).is_err());

    // Missing each mandatory v2 key fails
    for mandatory in [
        "delta",
        "wires",
        "masters_geom",
        "masters_rects",
        "vias_geom",
        "vias_rects",
        "instances",
        "via_instances",
        "wire_count",
        "instance_count",
        "via_instance_count",
        "master_geom_count",
        "via_geom_count",
        "layers",
        "sites",
        "masters",
        "vias",
        "grids",
        "connectivity",
        "nets",
        "buses",
        "groups",
    ] {
        let stripped: String = base
            .lines()
            .filter(|l| l.split_once('=').is_none_or(|(k, _)| k != mandatory))
            .map(|l| format!("{l}\n"))
            .collect();
        std::fs::write(&manifest_path, &stripped).unwrap();
        assert!(
            read_manifest(&manifest_path).is_err(),
            "missing mandatory v2 key {mandatory} should fail"
        );
    }

    // Path traversal on each of the 7 v2 binary keys fails
    for key in [
        "wires",
        "masters_geom",
        "masters_rects",
        "vias_geom",
        "vias_rects",
        "instances",
        "via_instances",
    ] {
        let traversed: String = base
            .lines()
            .map(|l| {
                if l.starts_with(&format!("{key}=")) {
                    format!("{key}=../escape.bin\n")
                } else {
                    format!("{l}\n")
                }
            })
            .collect();
        std::fs::write(&manifest_path, &traversed).unwrap();
        assert!(
            read_manifest(&manifest_path).is_err(),
            "path traversal on {key} should fail"
        );
    }
}

#[test]
fn v2_compressed_hydration_matches_expected_geometry_names_masks_and_grids() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = V2FixtureBuilder::new();
    b.compress = true;

    // Flat die + flat dynamic pin exception + flat overflow obs
    let die_rect = Rect32 {
        lx: 0,
        ly: 0,
        hx: 1000,
        hy: 1000,
    };
    b.add_flat_rect(
        0,
        die_rect,
        OwnerRef {
            owner_type: OwnerType::Die as u8,
            owner_id: 1,
            ..Default::default()
        },
    );
    b.names.add_owner(OwnerType::NetWireSegment, 10, "sig_net");
    b.names.add_owner(OwnerType::SpecialWireSegment, 20, "VDD");
    let via_owner_id = ((OwnerType::NetWireSegment as u64) << 56) | 10;
    b.names.add_owner(OwnerType::Via, via_owner_id, "sig_net");

    let master_name_id = b.names.add_local("CELL_X1");
    let master_local_id = b.names.add_local("master:CELL_X1 site:SC9T");
    let pin_a_id = b.names.add_local("A");
    let pin_y_id = b.names.add_local("Y");
    let via_default_local_id = b.names.add_local("via:V12 master:V12");
    let via_override_local_id = b.names.add_local("via:V12_CUSTOM master:V12");

    // Master 0: width=40, height=60, 2 pin rects on pin A (including duplicate!) + 1 pin Y + 1 obs
    b.master_rects.push(MasterLocalRectRecord {
        layer_id: 1,
        kind: MASTER_LOCAL_RECT_PIN,
        pin_name_id: pin_a_id,
        local_rect: Rect32 {
            lx: 2,
            ly: 4,
            hx: 12,
            hy: 14,
        },
        path1: 0,
        path2: 0,
        path3: 0,
        ..Default::default()
    });
    // Duplicate PORT rect on same terminal A
    b.master_rects.push(MasterLocalRectRecord {
        layer_id: 1,
        kind: MASTER_LOCAL_RECT_PIN,
        pin_name_id: pin_a_id,
        local_rect: Rect32 {
            lx: 2,
            ly: 4,
            hx: 12,
            hy: 14,
        },
        path1: 0,
        path2: 1,
        path3: 0,
        ..Default::default()
    });
    b.master_rects.push(MasterLocalRectRecord {
        layer_id: 1,
        kind: MASTER_LOCAL_RECT_PIN,
        pin_name_id: pin_y_id,
        local_rect: Rect32 {
            lx: 20,
            ly: 30,
            hx: 30,
            hy: 50,
        },
        path1: 1,
        path2: 0,
        path3: 0,
        ..Default::default()
    });
    b.master_rects.push(MasterLocalRectRecord {
        layer_id: 3,
        kind: MASTER_LOCAL_RECT_OBS,
        pin_name_id: 0,
        local_rect: Rect32 {
            lx: 5,
            ly: 5,
            hx: 35,
            hy: 55,
        },
        path1: 0,
        path2: 0,
        path3: 0,
        ..Default::default()
    });
    b.masters.push(MasterGeomRecord {
        master_id: 0,
        name_id: master_name_id,
        origin_x: 99, // Must NOT be subtracted!
        origin_y: -77,
        width: 40,
        height: 60,
        rect_first: 0,
        rect_count: 4,
        pin_rect_count: 3,
        ..Default::default()
    });

    // Via 0: bottom + 2 cuts + top (multicut)
    b.via_rects.push(ViaLocalRectRecord {
        layer_id: 1,
        part: VIA_LOCAL_RECT_BOTTOM,
        local_rect: Rect32 {
            lx: -5,
            ly: -5,
            hx: 5,
            hy: 5,
        },
        ..Default::default()
    });
    b.via_rects.push(ViaLocalRectRecord {
        layer_id: 2,
        part: VIA_LOCAL_RECT_CUT,
        local_rect: Rect32 {
            lx: -2,
            ly: -2,
            hx: 0,
            hy: 2,
        },
        ..Default::default()
    });
    b.via_rects.push(ViaLocalRectRecord {
        layer_id: 2,
        part: VIA_LOCAL_RECT_CUT,
        local_rect: Rect32 {
            lx: 1,
            ly: -2,
            hx: 3,
            hy: 2,
        },
        ..Default::default()
    });
    b.via_rects.push(ViaLocalRectRecord {
        layer_id: 3,
        part: VIA_LOCAL_RECT_TOP,
        local_rect: Rect32 {
            lx: -6,
            ly: -4,
            hx: 6,
            hy: 4,
        },
        ..Default::default()
    });
    b.vias.push(ViaMasterGeomRecord {
        via_master_id: 0,
        local_name_id: via_default_local_id,
        rect_first: 0,
        rect_count: 4,
        local_bbox: Rect32 {
            lx: -6,
            ly: -5,
            hx: 6,
            hy: 5,
        },
        ..Default::default()
    });

    // 2 wires: 1 regular + 1 special with mask & flags
    b.wires.push(WireSegmentRecord {
        owner_id: 10,
        path0: 1,
        path1: 2,
        path2: 3,
        layer_id: 1,
        flags: 0x0002,
        is_special: 0,
        mask: 2,
        rect: Rect32 {
            lx: 100,
            ly: 100,
            hx: 200,
            hy: 110,
        },
    });
    b.wires.push(WireSegmentRecord {
        owner_id: 20,
        path0: 4,
        path1: 5,
        path2: 6,
        layer_id: 3,
        flags: 0x0004,
        is_special: 1,
        mask: 1,
        rect: Rect32 {
            lx: 0,
            ly: 500,
            hx: 1000,
            hy: 540,
        },
    });

    // 2 via placements: default name + custom override name, different orientations & masks
    b.via_instances.push(ViaInstanceRecord {
        owner_id: via_owner_id,
        path0: 0,
        path1: 0,
        path2: 0,
        via_master_id: 0,
        local_name_id: 0,
        x: 150,
        y: 105,
        flags: 0x0002,
        orient: 0,
        mask_bottom: 1,
        mask_cut: 2,
        mask_top: 3,
        ..Default::default()
    });
    b.via_instances.push(ViaInstanceRecord {
        owner_id: via_owner_id,
        path0: 0,
        path1: 0,
        path2: 1,
        via_master_id: 0,
        local_name_id: via_override_local_id,
        x: 300,
        y: 200,
        flags: 0,
        orient: 1, // R90
        mask_bottom: 0,
        mask_cut: 1,
        mask_top: 0,
        ..Default::default()
    });

    // 8 instances across all 8 orientations; instance 0 has halo!
    for orient in 0u8..8 {
        let name_id = b.names.add_local(&format!("u_{orient}"));
        let x = 100 + i32::from(orient) * 100;
        let y = 200;
        let has_halo = u8::from(orient == 0);
        b.instances.push(InstanceRecord {
            shape_id: 0, // filled by write_to
            owner_id: 1000 + u64::from(orient),
            path0: u32::from(orient),
            master_id: 0,
            name_id,
            local_name_id: master_local_id,
            x,
            y,
            orient,
            has_halo,
            flags: 2, // placed status — compatibility shapes must emit flags=0
            halo_shape_id_off: 0,
            bbox: Rect32 {
                lx: x,
                ly: y,
                hx: x + 40,
                hy: y + 60,
            },
            halo_bbox: if has_halo != 0 {
                Rect32 {
                    lx: x - 10,
                    ly: y - 10,
                    hx: x + 50,
                    hy: y + 70,
                }
            } else {
                Rect32::default()
            },
        });
    }

    // Track grid (2 layers x 3 lines = 6) + GCell grid (2 lines)
    b.grids_txt.push_str("track\t0\tx\t100\t200\t3\t5\tM1,M2\n");
    b.grids_txt.push_str("gcell\t0\ty\t250\t250\t2\t1\t\n");

    let manifest_path = b.write_to(dir.path());
    let orig_name_bytes_len = b.names.bytes.len();
    let snap = GeometrySnapshot::open(&manifest_path).unwrap();

    // Expected unified shapes:
    // 1 flat + 2 wires + 8 via rects + 8 inst bboxes + 1 halo + 32 master rects + 8 grids = 60
    assert_eq!(snap.shapes().len(), 60);
    assert_eq!(snap.owners().len(), 60);
    assert_eq!(snap.view_tile_records().len(), 0);
    // Zero extra name string bytes allocated!
    assert_eq!(snap.name_bytes().len(), orig_name_bytes_len);
    assert!(snap.owned_bytes() > 0);

    // Dense ascending ShapeId 1..=60
    for (idx, shape) in snap.shapes().iter().enumerate() {
        assert_eq!(shape.id, idx as u64 + 1);
    }

    // Preallocated bbox owner prefix at [O .. O + I) = [1 .. 9)
    for orient in 0usize..8 {
        let owner = snap.owners()[1 + orient];
        assert_eq!(owner.owner_type, OwnerType::InstanceBBox as u8);
        assert_eq!(owner.owner_id, 1000 + orient as u64);
        assert_eq!(
            snap.name_by_id(owner.name_id),
            Some("master:CELL_X1 site:SC9T")
        );
    }

    // Verify wire masks & special kind
    let wire0 = snap.shapes()[1];
    let wire0_owner = snap.owners()[wire0.owner_index as usize];
    assert_eq!(wire0_owner.owner_type, OwnerType::NetWireSegment as u8);
    assert_eq!(wire0_owner.reserved_padding1, 2);
    assert_eq!(wire0.flags, 0x0002);
    let wire1 = snap.shapes()[2];
    let wire1_owner = snap.owners()[wire1.owner_index as usize];
    assert_eq!(wire1_owner.owner_type, OwnerType::SpecialWireSegment as u8);
    assert_eq!(wire1_owner.reserved_padding1, 1);

    // Verify via part ordinals, masks, and local-name override
    let via_shapes: Vec<_> = snap
        .shapes()
        .iter()
        .filter(|s| snap.owners()[s.owner_index as usize].owner_type == OwnerType::Via as u8)
        .collect();
    assert_eq!(via_shapes.len(), 8);
    // First via placement has default name; second has override name
    let first_via_parts: Vec<_> = via_shapes
        .iter()
        .filter(|s| snap.owners()[s.owner_index as usize].path2 == 0)
        .collect();
    assert_eq!(first_via_parts.len(), 4);
    let mut seen_path3_and_mask = Vec::new();
    for s in first_via_parts {
        let o = snap.owners()[s.owner_index as usize];
        assert_eq!(snap.name_by_id(o.name_id), Some("via:V12 master:V12"));
        seen_path3_and_mask.push((o.path3, o.reserved_padding1));
    }
    assert_eq!(
        seen_path3_and_mask,
        vec![
            ((VIA_LOCAL_RECT_BOTTOM as u32) << 30, 1),
            ((VIA_LOCAL_RECT_CUT as u32) << 30, 2),
            (((VIA_LOCAL_RECT_CUT as u32) << 30) | 1, 2),
            ((VIA_LOCAL_RECT_TOP as u32) << 30, 3),
        ]
    );
    let second_via = via_shapes
        .iter()
        .find(|s| snap.owners()[s.owner_index as usize].path2 == 1)
        .unwrap();
    assert_eq!(
        snap.name_by_id(snap.owners()[second_via.owner_index as usize].name_id),
        Some("via:V12_CUSTOM master:V12")
    );

    // Verify instance bbox & halo compatibility flags are 0 while raw table preserves flags=2
    assert_eq!(snap.instanced().unwrap().instances()[0].flags, 2);
    let inst0_bbox = snap.shapes().iter().find(|s| s.id == 6).unwrap();
    assert_eq!(inst0_bbox.flags, 0);
    let inst0_halo = snap.shapes().iter().find(|s| s.id == 7).unwrap();
    assert_eq!(
        snap.owners()[inst0_halo.owner_index as usize].owner_type,
        OwnerType::InstanceHalo as u8
    );

    // Verify grid line payloads & end-cap expansion (width=5 -> half=3)
    let track_shapes: Vec<_> = snap
        .shapes()
        .iter()
        .filter(|s| snap.owners()[s.owner_index as usize].owner_type == OwnerType::TrackGrid as u8)
        .collect();
    assert_eq!(track_shapes.len(), 6);
    let first_track = track_shapes[0];
    assert_eq!(first_track.kind, ShapeKind::Line as u8);
    assert_eq!(first_track.layer_id, 1);
    assert_eq!(
        first_track.bbox,
        Rect32 {
            lx: 97,
            ly: -3,
            hx: 103,
            hy: 1003,
        }
    );
    let line: LinePayload = *bytemuck::from_bytes(
        &snap.payload_bytes()[first_track.payload_offset as usize
            ..first_track.payload_offset as usize + first_track.payload_size as usize],
    );
    assert_eq!(
        line,
        LinePayload {
            begin: Point32 { x: 100, y: 0 },
            end: Point32 { x: 100, y: 1000 },
            width: 5,
            flags: 0,
        }
    );

    // Verify per-terminal pin alias deduplication (2 rects on pin A -> 1 alias per instance)
    let pin_aliases: Vec<_> = snap
        .name_records()
        .iter()
        .filter(|r| r.owner_type == OwnerType::InstancePinPortShape as u8)
        .collect();
    // 8 instances x 2 distinct terminals (A, Y) = 16 pin aliases (NOT 24!)
    assert_eq!(pin_aliases.len(), 16);

    // Verify fast-path read_die_bounds works on compressed v2 even if instances.bin is corrupt!
    std::fs::write(dir.path().join("geometry.instances.bin"), b"corrupt").unwrap();
    let manifest = read_manifest(&manifest_path).unwrap();
    assert_eq!(read_die_bounds(&manifest).unwrap(), Some(die_rect));
}

#[test]
fn v2_duplicate_instance_owner_ids_do_not_merge_names_and_empty_via_leaves_hole() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = V2FixtureBuilder::new();
    let m_name = b.names.add_local("M0");
    let m_local = b.names.add_local("master:M0");
    let u0_name = b.names.add_local("u_first");
    let u1_name = b.names.add_local("u_second");

    // Empty master + empty via template
    b.masters.push(MasterGeomRecord {
        master_id: 0,
        name_id: m_name,
        width: 10,
        height: 10,
        ..Default::default()
    });
    b.vias.push(ViaMasterGeomRecord {
        via_master_id: 0,
        ..Default::default()
    });
    // Empty via placement reserves ShapeId 1 without emitting a shape!
    b.via_instances.push(ViaInstanceRecord {
        owner_id: 42,
        via_master_id: 0,
        ..Default::default()
    });
    // Two instances colliding on raw owner_id=7
    b.instances.push(InstanceRecord {
        owner_id: 7,
        path0: 0,
        master_id: 0,
        name_id: u0_name,
        local_name_id: m_local,
        bbox: Rect32 {
            lx: 0,
            ly: 0,
            hx: 10,
            hy: 10,
        },
        ..Default::default()
    });
    b.instances.push(InstanceRecord {
        owner_id: 7,
        path0: 1,
        master_id: 0,
        name_id: u1_name,
        local_name_id: m_local,
        bbox: Rect32 {
            lx: 20,
            ly: 0,
            hx: 30,
            hy: 10,
        },
        ..Default::default()
    });

    let manifest_path = b.write_to(dir.path());
    let snap = GeometrySnapshot::open(&manifest_path).unwrap();

    // ShapeId 1 reserved by empty via -> emitted shapes are [2, 3]!
    let ids: Vec<u64> = snap.shapes().iter().map(|s| s.id).collect();
    assert_eq!(ids, vec![2, 3]);

    // Colliding instances got distinct compatibility owner_ids while raw table kept 7
    let o0 = snap.owners()[0];
    let o1 = snap.owners()[1];
    assert_ne!(o0.owner_id, o1.owner_id);
    assert_eq!(snap.instanced().unwrap().instances()[0].owner_id, 7);
    assert_eq!(snap.instanced().unwrap().instances()[1].owner_id, 7);

    // Distinct names map cleanly to distinct owner_ids
    let mut names_by_owner = BTreeMap::new();
    for rec in snap.name_records() {
        if rec.owner_type == OwnerType::InstanceBBox as u8 {
            names_by_owner.insert(rec.owner_id, snap.owner_name(rec).unwrap().to_string());
        }
    }
    assert_eq!(
        names_by_owner.get(&o0.owner_id).map(String::as_str),
        Some("u_first")
    );
    assert_eq!(
        names_by_owner.get(&o1.owner_id).map(String::as_str),
        Some("u_second")
    );
}

#[test]
fn v2_compressed_clock_tree_validates_bbox_owner_prefix_and_lazy_summary() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = V2FixtureBuilder::new();
    b.compress = true;

    // 1 flat owner (Die, index 0) + 2 instances (bbox owners at indices 1 and 2!)
    b.add_flat_rect(
        0,
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 100,
            hy: 100,
        },
        OwnerRef {
            owner_type: OwnerType::Die as u8,
            owner_id: 1,
            ..Default::default()
        },
    );
    b.masters.push(MasterGeomRecord {
        master_id: 0,
        width: 10,
        height: 10,
        ..Default::default()
    });
    for i in 0..2u32 {
        let name_id = b.names.add_local(&format!("clk_buf_{i}"));
        b.instances.push(InstanceRecord {
            owner_id: 100 + u64::from(i),
            path0: i,
            master_id: 0,
            name_id,
            bbox: Rect32 {
                lx: (i as i32) * 20,
                ly: 0,
                hx: (i as i32) * 20 + 10,
                hy: 10,
            },
            ..Default::default()
        });
    }
    let manifest_path = b.write_to(dir.path());

    // Build compressed v2 clock tree where node 1 links to owner_index = flat_owners(1) + inst(1) = 2!
    let strings = b"clk\0clk_buf_1\0Y\0BUFX2".to_vec();
    let clock = ClockRecord {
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
    let nodes = [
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
            kind: ClockNodeKind::BufferOutput as u8,
            flags: CLOCK_NODE_OWNER_VALID,
            owner_index: 2, // flat_owner_count(1) + instance_index(1)
            instance_offset: 4,
            instance_size: 9,
            pin_offset: 14,
            pin_size: 1,
            master_offset: 16,
            master_size: 5,
            ..Default::default()
        },
    ];
    let edges = [ClockEdgeRecord {
        edge_id: 0,
        from_node: 0,
        to_node: 1,
        kind: ClockEdgeKind::Net as u8,
        polarity: ClockEdgeTransition::Rise as u8,
        ..Default::default()
    }];
    let timing = [ClockTimingRecord {
        node_id: 1,
        predecessor_node: 0,
        source_edge: ClockEdgeTransition::Rise as u8,
        local_edge: ClockEdgeTransition::Rise as u8,
        flags: CLOCK_TIMING_ARRIVAL_VALID,
        arrival_ns: 0.125,
        ..Default::default()
    }];
    let meta = ClockTreeMetaRecord {
        schema_version: CLOCK_TREE_SCHEMA_VERSION,
        stage: ClockTreeStage::Cts as u16,
        status: ClockTreeStatus::CompleteTiming as u16,
        analysis_source: ClockTreeAnalysisSource::CtsFastSta as u16,
        node_count: nodes.len() as u64,
        edge_count: edges.len() as u64,
        timing_count: timing.len() as u64,
        string_size: strings.len() as u64,
        clock_count: 1,
        root_count: 1,
        ..Default::default()
    };

    // Compress all 5 clock files (including variable-length meta!)
    let mut meta_raw = bytemuck::bytes_of(&meta).to_vec();
    meta_raw.extend_from_slice(bytemuck::bytes_of(&clock));
    meta_raw.extend_from_slice(&0u32.to_le_bytes());
    let meta_hdr = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION_V2,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: GeometryFileKind::ClockTreeMeta as u16,
        flags: GEOMETRY_FILE_FLAG_ZLIB,
        record_size: core::mem::size_of::<ClockTreeMetaRecord>() as u32,
        record_count: 1,
        payload_size: meta_raw.len() as u64,
        reserved0: 0,
        reserved1: 0,
    };
    let mut meta_bytes = bytemuck::bytes_of(&meta_hdr).to_vec();
    meta_bytes.extend_from_slice(&zlib_compress(&meta_raw));
    std::fs::write(dir.path().join("geometry.clock_tree.meta.bin"), meta_bytes).unwrap();

    write_bin_file(
        &dir.path().join("geometry.clock_tree.nodes.bin"),
        GEOMETRY_SCHEMA_VERSION_V2,
        GeometryFileKind::ClockTreeNodes,
        &nodes,
        true,
        0,
    );
    write_bin_file(
        &dir.path().join("geometry.clock_tree.edges.bin"),
        GEOMETRY_SCHEMA_VERSION_V2,
        GeometryFileKind::ClockTreeEdges,
        &edges,
        true,
        0,
    );
    write_bin_file(
        &dir.path().join("geometry.clock_tree.timing.bin"),
        GEOMETRY_SCHEMA_VERSION_V2,
        GeometryFileKind::ClockTreeTiming,
        &timing,
        true,
        0,
    );
    write_bin_file(
        &dir.path().join("geometry.clock_tree.strings.bin"),
        GEOMETRY_SCHEMA_VERSION_V2,
        GeometryFileKind::ClockTreeStrings,
        &strings,
        true,
        0,
    );

    let mut manifest_text = std::fs::read_to_string(&manifest_path).unwrap();
    manifest_text.push_str(
        "clock_tree_schema_version=1\n\
         clock_tree_meta=geometry.clock_tree.meta.bin\n\
         clock_tree_nodes=geometry.clock_tree.nodes.bin\n\
         clock_tree_edges=geometry.clock_tree.edges.bin\n\
         clock_tree_timing=geometry.clock_tree.timing.bin\n\
         clock_tree_strings=geometry.clock_tree.strings.bin\n",
    );
    std::fs::write(&manifest_path, &manifest_text).unwrap();

    let snap = GeometrySnapshot::open(&manifest_path).unwrap();
    let summary = read_clock_tree_summary(snap.manifest()).unwrap().unwrap();
    assert_eq!(summary.node_count, 2);
    assert_eq!(summary.timing_count, 1);

    let ct = snap.clock_tree().unwrap().unwrap();
    assert_eq!(ct.nodes[1].owner_index, 2);
    // Exact bbox owner match!
    let linked_owner = snap.owners()[ct.nodes[1].owner_index as usize];
    assert_eq!(linked_owner.owner_type, OwnerType::InstanceBBox as u8);
    assert_eq!(linked_owner.owner_id, 101);

    // Out-of-bounds owner_index (= 3 == flat_owners + instances) is rejected & isolated!
    let mut bad_nodes = nodes;
    bad_nodes[1].owner_index = 3;
    write_bin_file(
        &dir.path().join("geometry.clock_tree.nodes.bin"),
        GEOMETRY_SCHEMA_VERSION_V2,
        GeometryFileKind::ClockTreeNodes,
        &bad_nodes,
        true,
        0,
    );
    let snap2 = GeometrySnapshot::open(&manifest_path).unwrap();
    assert!(snap2.clock_tree().is_err());

    // Header-only summary ignores deferred payload corruption inside timing bytes
    let mut timing_bytes =
        std::fs::read(dir.path().join("geometry.clock_tree.timing.bin")).unwrap();
    *timing_bytes.last_mut().unwrap() ^= 0xff;
    std::fs::write(
        dir.path().join("geometry.clock_tree.timing.bin"),
        timing_bytes,
    )
    .unwrap();
    let m2 = read_manifest(&manifest_path).unwrap();
    assert!(read_clock_tree_summary(&m2).unwrap().is_some());
    assert!(crate::read_clock_tree(&m2).is_err());
}

#[test]
fn v2_rejects_corrupt_bases_ids_flags_and_template_bounds() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = V2FixtureBuilder::new();
    b.masters.push(MasterGeomRecord {
        master_id: 0,
        width: 10,
        height: 10,
        ..Default::default()
    });
    b.wires.push(WireSegmentRecord {
        owner_id: 1,
        layer_id: 1,
        rect: Rect32 {
            lx: 0,
            ly: 0,
            hx: 10,
            hy: 10,
        },
        ..Default::default()
    });
    let manifest_path = b.write_to(dir.path());
    assert!(GeometrySnapshot::open(&manifest_path).is_ok());

    // Unknown header flag bit (0x0002) rejected
    let wires_path = dir.path().join("geometry.wires.bin");
    let orig_wires = std::fs::read(&wires_path).unwrap();
    let mut bad_flag = orig_wires.clone();
    bad_flag[18] = 0x02;
    std::fs::write(&wires_path, &bad_flag).unwrap();
    assert!(GeometrySnapshot::open(&manifest_path).is_err());

    // Wrong wire_base_shape_id rejected
    let mut bad_base = orig_wires.clone();
    bad_base[40..48].copy_from_slice(&99u64.to_le_bytes());
    std::fs::write(&wires_path, &bad_base).unwrap();
    assert!(GeometrySnapshot::open(&manifest_path).is_err());

    // Wrong schema_version in binary header (1 instead of 2) rejected
    let mut wrong_ver = orig_wires.clone();
    wrong_ver[8..12].copy_from_slice(&GEOMETRY_SCHEMA_VERSION.to_le_bytes());
    std::fs::write(&wires_path, &wrong_ver).unwrap();
    assert!(GeometrySnapshot::open(&manifest_path).is_err());

    // Restore valid wires
    std::fs::write(&wires_path, &orig_wires).unwrap();
    assert!(GeometrySnapshot::open(&manifest_path).is_ok());

    // Out-of-bounds master rect range rejected
    let mut bad_master = b.masters.clone();
    bad_master[0].rect_first = 0;
    bad_master[0].rect_count = 5;
    write_bin_file(
        &dir.path().join("geometry.masters.geom.bin"),
        GEOMETRY_SCHEMA_VERSION_V2,
        GeometryFileKind::MasterGeomTable,
        &bad_master,
        false,
        0,
    );
    assert!(GeometrySnapshot::open(&manifest_path).is_err());
}

#[test]
fn v1_strict_and_allow_empty_view_behavior_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let shape = ShapeRecord {
        id: 1,
        version: 1,
        layer_id: 1,
        kind: ShapeKind::Rect as u8,
        state: ShapeState::Alive as u8,
        owner_index: 0,
        payload_offset: 0,
        payload_size: 16,
        bbox: Rect32 {
            lx: 0,
            ly: 0,
            hx: 10,
            hy: 10,
        },
        ..Default::default()
    };
    let owner = OwnerRef {
        owner_type: OwnerType::Die as u8,
        owner_id: 1,
        ..Default::default()
    };
    let payload = bytemuck::bytes_of(&RectPayload { rect: shape.bbox }).to_vec();
    let sidmap = [GeometrySidMapRecord { shape_id: 1, owner }];
    let meta = GeometryMetaRecord {
        shape_count: 1,
        owner_count: 1,
        payload_size: 16,
        next_shape_id: 2,
        ..Default::default()
    };
    let v = GEOMETRY_SCHEMA_VERSION;
    write_bin_file(
        &dir.path().join("geometry.meta.bin"),
        v,
        GeometryFileKind::Meta,
        &[meta],
        false,
        0,
    );
    write_bin_file(
        &dir.path().join("geometry.shapes.bin"),
        v,
        GeometryFileKind::Shapes,
        &[shape],
        false,
        0,
    );
    write_bin_file(
        &dir.path().join("geometry.owners.bin"),
        v,
        GeometryFileKind::Owners,
        &[owner],
        false,
        0,
    );
    write_bin_file(
        &dir.path().join("geometry.payload.bin"),
        v,
        GeometryFileKind::Payload,
        &payload,
        false,
        0,
    );
    write_bin_file::<u8>(
        &dir.path().join("geometry.names.bin"),
        v,
        GeometryFileKind::Names,
        &[],
        false,
        0,
    );
    write_bin_file::<GeometryNameRecord>(
        &dir.path().join("geometry.name_index.bin"),
        v,
        GeometryFileKind::NameIndex,
        &[],
        false,
        0,
    );
    write_bin_file(
        &dir.path().join("geometry.sidmap.bin"),
        v,
        GeometryFileKind::SidMap,
        &sidmap,
        false,
        0,
    );
    write_bin_file::<GeometryViewTileRecord>(
        &dir.path().join("geometry.view.bin"),
        v,
        GeometryFileKind::View,
        &[],
        false,
        0,
    );

    let manifest_path = dir.path().join("geometry.manifest");
    std::fs::write(
        &manifest_path,
        "schema_version=1\n\
         shape_count=1\n\
         owner_count=1\n\
         payload_size=16\n\
         meta=geometry.meta.bin\n\
         shapes=geometry.shapes.bin\n\
         owners=geometry.owners.bin\n\
         payload=geometry.payload.bin\n\
         names=geometry.names.bin\n\
         name_index=geometry.name_index.bin\n\
         sidmap=geometry.sidmap.bin\n\
         view=geometry.view.bin\n",
    )
    .unwrap();

    // Non-empty v1 with empty view.bin fails open(), succeeds open_allow_empty_view()!
    assert!(GeometrySnapshot::open(&manifest_path).is_err());
    let snap = GeometrySnapshot::open_allow_empty_view(&manifest_path).unwrap();
    assert_eq!(snap.shapes().len(), 1);
}
