//! Real mmap tables for paired flat and instanced HTTP fixtures.
use bytemuck::Pod;
use chipgeom_format::{
    GeometryFileHeader, GeometryFileKind as Kind, GeometryMetaRecord, GeometryNameRecord,
    GeometrySidMapRecord, GeometryViewTileRecord, InstanceRecord, MasterGeomRecord,
    MasterLocalRectRecord, OwnerRef, OwnerType, Rect32, ShapeKind, ShapeRecord, ShapeState,
    ViaInstanceRecord, ViaLocalRectRecord, ViaMasterGeomRecord, WireSegmentRecord,
    GEOMETRY_FILE_HEADER_SIZE, GEOMETRY_FILE_MAGIC, GEOMETRY_SCHEMA_VERSION,
    GEOMETRY_SCHEMA_VERSION_V2,
};
use std::{fmt::Write as _, fs, io::Write as _, path::Path};

fn rect(lx: i32, ly: i32, hx: i32, hy: i32) -> Rect32 {
    Rect32 { lx, ly, hx, hy }
}

#[derive(Default)]
struct Design {
    names: Vec<u8>,
    index: Vec<GeometryNameRecord>,
    owners: Vec<OwnerRef>,
    shapes: Vec<ShapeRecord>,
    wires: Vec<WireSegmentRecord>,
    masters: Vec<MasterGeomRecord>,
    details: Vec<MasterLocalRectRecord>,
    instances: Vec<InstanceRecord>,
    vias: Vec<ViaMasterGeomRecord>,
    parts: Vec<ViaLocalRectRecord>,
    placements: Vec<ViaInstanceRecord>,
}

impl Design {
    fn name(&mut self, kind: OwnerType, owner_id: u64, value: &str) -> u32 {
        self.index.push(GeometryNameRecord {
            owner_type: kind as u8,
            owner_id,
            name_offset: self.names.len() as u64,
            name_size: value.len() as u32,
            ..Default::default()
        });
        self.names.extend_from_slice(value.as_bytes());
        self.index.len() as u32
    }

    fn flat(&mut self, kind: OwnerType, owner_id: u64, layer_id: u16, bbox: Rect32, name_id: u32) {
        self.shapes.push(ShapeRecord {
            id: self.shapes.len() as u64 + 1,
            layer_id,
            owner_index: self.owners.len() as u32,
            version: 1,
            kind: ShapeKind::Rect as u8,
            state: ShapeState::Alive as u8,
            bbox,
            ..Default::default()
        });
        self.owners.push(OwnerRef {
            owner_type: kind as u8,
            owner_id,
            name_id,
            path0: if matches!(
                kind,
                OwnerType::InstanceBBox | OwnerType::InstancePinPortShape
            ) {
                11
            } else {
                0
            },
            ..Default::default()
        });
    }

    fn write(&self, dir: &Path, version: u32) {
        fs::create_dir_all(dir).unwrap();
        let shape_count = self.shapes.len() as u64;
        let owner_count = self.owners.len() as u64;
        let wire_count = self.wires.len() as u64;
        let via_count = self.placements.len() as u64;
        let instance_count = self.instances.len() as u64;
        let mut manifest = format!("schema_version={version}\ndesign_name=paired\ndbu_per_micron=1000\nshape_count={shape_count}\nowner_count={owner_count}\npayload_size=0\n");
        let meta = GeometryMetaRecord {
            shape_count,
            owner_count,
            name_record_count: self.index.len() as u64,
            name_payload_size: self.names.len() as u64,
            next_shape_id: shape_count + wire_count + via_count + instance_count + 1,
            ..Default::default()
        };
        let sidmap: Vec<_> = self
            .shapes
            .iter()
            .map(|s| GeometrySidMapRecord {
                shape_id: s.id,
                owner: self
                    .owners
                    .get(s.owner_index as usize)
                    .copied()
                    .unwrap_or_default(),
            })
            .collect();
        macro_rules! table {
            ($name:literal, $kind:ident, $rows:expr) => {
                table!($name, $kind, $rows, 0)
            };
            ($name:literal, $kind:ident, $rows:expr, $base:expr) => {{
                writeln!(manifest, concat!($name, "=", $name, ".bin")).unwrap();
                write_table(
                    &dir.join(concat!($name, ".bin")),
                    version,
                    Kind::$kind,
                    $rows,
                    $base,
                );
            }};
        }
        table!("meta", Meta, &[meta]);
        table!("shapes", Shapes, &self.shapes);
        table!("owners", Owners, &self.owners);
        table!("sidmap", SidMap, &sidmap);
        table!("payload", Payload, b"");
        table!("names", Names, &self.names);
        table!("name_index", NameIndex, &self.index);
        if version == GEOMETRY_SCHEMA_VERSION_V2 {
            writeln!(manifest, "wire_count={wire_count}\ninstance_count={instance_count}\nvia_instance_count={via_count}\nmaster_geom_count={}\nvia_geom_count={}\ngrids=grids.txt", self.masters.len(), self.vias.len()).unwrap();
            fs::write(dir.join("grids.txt"), "").unwrap();
            table!(
                "wires",
                Wires,
                &self.wires,
                if wire_count == 0 { 0 } else { shape_count + 1 }
            );
            table!("masters_geom", MasterGeomTable, &self.masters);
            table!("masters_rects", MasterGeomRects, &self.details);
            table!("instances", Instances, &self.instances);
            table!("vias_geom", ViaGeomTable, &self.vias);
            table!("vias_rects", ViaGeomRects, &self.parts);
            table!(
                "via_instances",
                ViaInstances,
                &self.placements,
                if via_count == 0 {
                    0
                } else {
                    shape_count + wire_count + 1
                }
            );
        } else {
            let tiles: Vec<_> = self
                .shapes
                .iter()
                .map(|s| GeometryViewTileRecord {
                    layer_id: s.layer_id,
                    bbox: s.bbox,
                    shape_count: 1,
                    ..Default::default()
                })
                .collect();
            table!("view", View, &tiles);
        }
        fs::write(dir.join("geometry.manifest"), manifest).unwrap();
    }
}

fn write_table<T: Pod>(path: &Path, version: u32, kind: Kind, rows: &[T], base: u64) {
    let header = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: version,
        reserved0: base,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: kind as u16,
        record_size: size_of::<T>() as u32,
        record_count: rows.len() as u64,
        payload_size: size_of_val(rows) as u64,
        ..Default::default()
    };
    let mut file = fs::File::create(path).unwrap();
    file.write_all(bytemuck::bytes_of(&header)).unwrap();
    file.write_all(bytemuck::cast_slice(rows)).unwrap();
}

pub fn ownerless_v1(dir: &Path) {
    let mut d = Design::default();
    d.flat(OwnerType::None, 0, 1, rect(10, 20, 30, 40), 0);
    d.owners.clear();
    d.write(dir, GEOMETRY_SCHEMA_VERSION);
}

pub fn paired(root: &Path) {
    use OwnerType::*;
    for (folder, version) in [
        ("v1", GEOMETRY_SCHEMA_VERSION),
        ("v2", GEOMETRY_SCHEMA_VERSION_V2),
    ] {
        let dir = root.join(folder);
        let mut d = Design::default();
        d.flat(Die, 1, 0, rect(0, 0, 1000, 1000), 0);
        d.flat(Blockage, 2, 0, rect(700, 50, 780, 90), 0);
        let wires = [
            (NetWireSegment, 10, "Data[0]", rect(350, 400, 490, 495)),
            (SpecialWireSegment, 11, "VSS_AUX", rect(20, 40, 80, 50)),
            (SpecialWireSegment, 12, "return", rect(20, 60, 80, 70)),
        ];
        for (kind, owner_id, name, bbox) in wires {
            d.name(kind, owner_id, name);
            if version == GEOMETRY_SCHEMA_VERSION {
                d.flat(kind, owner_id, 1, bbox, 0);
            } else {
                d.wires.push(WireSegmentRecord {
                    owner_id,
                    layer_id: 1,
                    is_special: u8::from(kind == SpecialWireSegment),
                    rect: bbox,
                    ..Default::default()
                });
            }
        }
        d.name(Via, 13, "Data[0]");
        let via = d.name(None, 0, "via:V12 net:Data[0]");
        let body = rect(100, 200, 200, 400);
        if version == GEOMETRY_SCHEMA_VERSION {
            d.flat(Via, 13, 1, rect(490, 490, 510, 510), via);
            d.flat(Via, 13, 2, rect(498, 498, 502, 502), via);
            d.name(InstanceBBox, 41, "U1");
            let local = d.name(None, 0, "master:RAM orient:R90 status:fixed");
            d.flat(InstanceBBox, 41, 0, body, local);
            d.name(InstancePinPortShape, 42, "U1/D[0]");
            d.flat(InstancePinPortShape, 42, 1, rect(160, 220, 180, 250), local);
            d.flat(Obs, 41, 1, rect(120, 280, 150, 310), local);
        } else {
            let local_bbox = rect(-10, -10, 10, 10);
            d.vias.push(ViaMasterGeomRecord {
                local_bbox,
                rect_count: 2,
                layer_mask_low: 6,
                ..Default::default()
            });
            d.parts.push(ViaLocalRectRecord {
                layer_id: 1,
                local_rect: local_bbox,
                ..Default::default()
            });
            d.parts.push(ViaLocalRectRecord {
                layer_id: 2,
                part: 1,
                local_rect: rect(-2, -2, 2, 2),
                ..Default::default()
            });
            d.placements.push(ViaInstanceRecord {
                owner_id: 13,
                x: 500,
                y: 500,
                local_name_id: via,
                ..Default::default()
            });
            let name_id = d.name(None, 0, "U1");
            // Deliberately stale legacy hints: v2 master and orientation must win.
            let local_name_id = d.name(None, 0, "master:DECAP orient:MX status:fixed");
            let master = d.name(None, 0, "RAM");
            let pin_name_id = d.name(None, 0, "D[0]");
            d.masters.push(MasterGeomRecord {
                name_id: master,
                width: 200,
                height: 100,
                rect_count: 2,
                pin_rect_count: 1,
                layer_mask_low: 2,
                ..Default::default()
            });
            d.details.push(MasterLocalRectRecord {
                layer_id: 1,
                pin_name_id,
                local_rect: rect(20, 20, 50, 40),
                ..Default::default()
            });
            d.details.push(MasterLocalRectRecord {
                layer_id: 1,
                kind: 1,
                local_rect: rect(80, 50, 110, 80),
                ..Default::default()
            });
            d.instances.push(InstanceRecord {
                shape_id: 7,
                owner_id: 41,
                path0: 11,
                name_id,
                local_name_id,
                x: 100,
                y: 200,
                orient: 1,
                bbox: body,
                ..Default::default()
            });
        }
        d.write(&dir, version);
        fs::write(
            dir.join("masters.txt"),
            "RAM\tBLOCK\tsite\tX\t0\t0\t200\t100\t1\t1\n",
        )
        .unwrap();
        fs::write(
            dir.join("nets.txt"),
            "Data[0]\tsignal\nVSS_AUX\tpower\nreturn\tground\n",
        )
        .unwrap();
        fs::write(
            dir.join("layers.txt"),
            "1\t1\trouting\tx\t2\t3\t4\tM1\n2\t2\tcut\ty\t2\t3\t4\tV1\n",
        )
        .unwrap();
        fs::write(
            dir.join("connectivity.txt"),
            "Data[0]\tsignal\tinstance\tU1\tD[0]\tRAM\tin\n".repeat(2),
        )
        .unwrap();
        let mut manifest = fs::OpenOptions::new()
            .append(true)
            .open(dir.join("geometry.manifest"))
            .unwrap();
        writeln!(
            manifest,
            "masters=masters.txt\nnets=nets.txt\nlayers=layers.txt\nconnectivity=connectivity.txt"
        )
        .unwrap();
    }
}

pub enum Distribution {
    Spread,
    Dense,
}

pub fn wires(dir: &Path, count: u32, distribution: Distribution) {
    let mut d = Design::default();
    let side = f64::from(count).sqrt().ceil() as i32;
    let extent = side * 2048;
    d.flat(OwnerType::Die, 1, 0, rect(0, 0, extent, extent), 0);
    d.name(OwnerType::NetWireSegment, 2, "Data");
    for i in 0..count as i32 {
        let (x, y) = match distribution {
            Distribution::Spread => (i % side * 2048, i / side * 2048),
            Distribution::Dense => (extent / 2 + 30, extent / 2 - 800),
        };
        d.wires.push(WireSegmentRecord {
            owner_id: 2,
            layer_id: 1,
            rect: rect(x, y, x + 420, y + 350),
            ..Default::default()
        });
    }
    d.write(dir, GEOMETRY_SCHEMA_VERSION_V2);
}
