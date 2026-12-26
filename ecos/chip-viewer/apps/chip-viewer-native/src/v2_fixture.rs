//! Paired mmap fixtures. The flat oracle is deliberately written in v1 export
//! order, independently of the v2 query, transform and paint-order code.
use chip_view_db::ChipViewDb;
use chipgeom_format::*;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

pub(crate) mod calibration;

pub(crate) const WORLD: Rect32 = rect(0, 0, 1000, 1000);
const BODY: Rect32 = rect(100, 100, 700, 700);
const HALO: Rect32 = rect(80, 70, 730, 740);
const PAD: Rect32 = rect(800, 200, 950, 500);
const VIA_OWNER: u64 = ((OwnerType::NetWireSegment as u64) << 56) | 7;
const FIXED: u16 = RouteStatus::Fixed as u16;

pub(crate) const fn rect(lx: i32, ly: i32, hx: i32, hy: i32) -> Rect32 {
    Rect32 { lx, ly, hx, hy }
}

struct Files<'a> {
    dir: &'a Path,
    version: u32,
}

impl Files<'_> {
    fn write<T: bytemuck::Pod>(&self, key: &str, kind: GeometryFileKind, records: &[T]) {
        self.write_table(key, kind, records, 0);
    }

    fn write_table<T: bytemuck::Pod>(
        &self,
        key: &str,
        kind: GeometryFileKind,
        records: &[T],
        reserved0: ShapeId,
    ) {
        let header = GeometryFileHeader {
            reserved0,
            magic: GEOMETRY_FILE_MAGIC,
            schema_version: self.version,
            header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
            file_kind: kind as u16,
            record_size: size_of::<T>() as u32,
            record_count: records.len() as u64,
            payload_size: size_of_val(records) as u64,
            ..Default::default()
        };
        let mut bytes = bytemuck::bytes_of(&header).to_vec();
        bytes.extend_from_slice(bytemuck::cast_slice(records));
        fs::write(self.dir.join(key), bytes).unwrap();
    }

    fn placements(&self) {
        use GeometryFileKind::*;
        self.write(
            "mg",
            MasterGeomTable,
            &[
                MasterGeomRecord {
                    name_id: 1,
                    width: 600,
                    height: 600,
                    rect_count: 2,
                    pin_rect_count: 1,
                    layer_mask_low: 2,
                    ..Default::default()
                },
                MasterGeomRecord {
                    master_id: 1,
                    name_id: 5,
                    width: 150,
                    height: 300,
                    rect_first: 2,
                    ..Default::default()
                },
            ],
        );
        self.write(
            "mr",
            MasterGeomRects,
            &[
                MasterLocalRectRecord {
                    layer_id: 1,
                    pin_name_id: 4,
                    local_rect: rect(150, 200, 400, 350),
                    ..Default::default()
                },
                MasterLocalRectRecord {
                    layer_id: 1,
                    kind: 1,
                    local_rect: rect(40, 40, 500, 500),
                    ..Default::default()
                },
            ],
        );
        self.write(
            "cells",
            Instances,
            &[
                InstanceRecord {
                    shape_id: 4,
                    owner_id: 8,
                    path0: 8,
                    name_id: 3,
                    local_name_id: 2,
                    x: 100,
                    y: 100,
                    bbox: BODY,
                    has_halo: 1,
                    halo_shape_id_off: 1,
                    halo_bbox: HALO,
                    ..Default::default()
                },
                InstanceRecord {
                    shape_id: 6,
                    owner_id: 9,
                    path0: 9,
                    name_id: 7,
                    local_name_id: 6,
                    master_id: 1,
                    x: 800,
                    y: 200,
                    bbox: PAD,
                    ..Default::default()
                },
            ],
        );
        self.write(
            "vg",
            ViaGeomTable,
            &[ViaMasterGeomRecord {
                rect_count: 3,
                layer_mask_low: 14,
                local_bbox: rect(-80, -70, 80, 70),
                ..Default::default()
            }],
        );
        self.write(
            "vr",
            ViaGeomRects,
            &[
                (1, 0, rect(-80, -45, 80, 45)),
                (2, 1, rect(-25, -25, 25, 25)),
                (3, 2, rect(-50, -70, 50, 70)),
            ]
            .map(|(layer_id, part, local_rect)| ViaLocalRectRecord {
                layer_id,
                part,
                local_rect,
                ..Default::default()
            }),
        );
        self.write_table(
            "vias",
            ViaInstances,
            &[ViaInstanceRecord {
                owner_id: VIA_OWNER,
                x: 500,
                y: 400,
                flags: FIXED,
                mask_bottom: 1,
                mask_cut: 2,
                mask_top: 3,
                ..Default::default()
            }],
            3,
        );
    }

    fn open(&self) -> ChipViewDb {
        use GeometryFileKind::*;
        let v2 = self.version == 2;
        let mut bytes = Vec::new();
        let mut names = Vec::new();
        let mut name = |ty: OwnerType, owner_id, value: &str| {
            names.push(GeometryNameRecord {
                owner_type: ty as u8,
                owner_id,
                name_offset: bytes.len() as u64,
                name_size: value.len() as u32,
                ..Default::default()
            });
            bytes.extend_from_slice(value.as_bytes());
        };
        for text in ["RAM", "master:RAM", "U1", "A", "PADX", "master:PADX", "IO1"] {
            name(OwnerType::None, 0, text);
        }
        name(OwnerType::NetWireSegment, 7, "data");
        name(OwnerType::Via, VIA_OWNER, "data");
        let mut owners = Vec::new();
        let mut shapes = Vec::new();
        let mut add = |layer_id, bbox, ty: OwnerType, owner_id, path0, name_id, flags, mask| {
            let owner = OwnerRef {
                owner_type: ty as u8,
                owner_id,
                path0,
                name_id,
                reserved_padding1: mask,
                ..Default::default()
            };
            let id = shapes.len() as u64 + 1;
            shapes.push(ShapeRecord {
                id,
                layer_id,
                bbox,
                owner_index: owners.len() as u32,
                state: ShapeState::Alive as u8,
                kind: ShapeKind::Rect as u8,
                flags,
                ..Default::default()
            });
            owners.push(owner);
        };
        add(0, WORLD, OwnerType::Die, 0, 0, 0, 0, 0);
        if !v2 {
            name(OwnerType::InstanceBBox, 8, "U1");
            name(OwnerType::InstanceHalo, 8, "U1");
            name(OwnerType::InstancePinPortShape, 8 << 32, "A");
            name(OwnerType::InstanceBBox, 9, "IO1");
            add(0, BODY, OwnerType::InstanceBBox, 8, 8, 2, 0, 0);
            add(0, HALO, OwnerType::InstanceHalo, 8, 8, 2, 0, 0);
            add(
                1,
                rect(250, 300, 500, 450),
                OwnerType::InstancePinPortShape,
                8 << 32,
                8,
                2,
                0,
                0,
            );
            add(1, rect(140, 140, 600, 600), OwnerType::Obs, 8, 8, 2, 0, 0);
            add(0, PAD, OwnerType::InstanceBBox, 9, 9, 6, 0, 0);
        }
        let wire = rect(200, 350, 850, 420);
        let extra = if v2 {
            self.placements();
            self.write_table(
                "wires",
                Wires,
                &[WireSegmentRecord {
                    owner_id: 7,
                    layer_id: 1,
                    flags: FIXED,
                    rect: wire,
                    ..Default::default()
                }],
                2,
            );
            "wire_count=1\nwires=wires\ninstance_count=2\nvia_instance_count=1\nmaster_geom_count=2\nvia_geom_count=1\nmasters_geom=mg\nmasters_rects=mr\ninstances=cells\nvias_geom=vg\nvias_rects=vr\nvia_instances=vias"
        } else {
            add(1, wire, OwnerType::NetWireSegment, 7, 0, 0, FIXED, 0);
            for (layer, bbox) in [
                (1, rect(420, 355, 580, 445)),
                (2, rect(475, 375, 525, 425)),
                (3, rect(450, 330, 550, 470)),
            ] {
                add(
                    layer,
                    bbox,
                    OwnerType::Via,
                    VIA_OWNER,
                    0,
                    0,
                    FIXED,
                    layer.into(),
                );
            }
            self.write("view", View, &[GeometryViewTileRecord::default()]);
            "view=view"
        };
        let mut payload = Vec::new();
        if !v2 {
            // Flat exports contain both the parameterized grid metadata and the
            // already expanded lines. The live overlay must not double-paint them.
            for (layer_id, ty, start, count, width) in [
                (1, OwnerType::TrackGrid, 300, 4, 3),
                (0, OwnerType::GCellGrid, 400, 2, 1),
            ] {
                for index in 0..count {
                    let coord = start + 100 * index;
                    let r = (width + 1) / 2;
                    let (begin, end) = if layer_id == 1 {
                        (Point32 { x: coord, y: 0 }, Point32 { x: coord, y: 1000 })
                    } else {
                        (Point32 { x: 0, y: coord }, Point32 { x: 1000, y: coord })
                    };
                    let line = LinePayload {
                        begin,
                        end,
                        width,
                        flags: 0,
                    };
                    let owner = OwnerRef {
                        owner_type: ty as u8,
                        ..Default::default()
                    };
                    let id = shapes.len() as u64 + 1;
                    shapes.push(ShapeRecord {
                        id,
                        layer_id,
                        owner_index: owners.len() as u32,
                        kind: ShapeKind::Line as u8,
                        state: ShapeState::Alive as u8,
                        bbox: rect(begin.x - r, begin.y - r, end.x + r, end.y + r),
                        payload_offset: payload.len() as u64,
                        payload_size: size_of::<LinePayload>() as u32,
                        ..Default::default()
                    });
                    payload.extend_from_slice(bytemuck::bytes_of(&line));
                    owners.push(owner);
                }
            }
        }
        fs::write(
            self.dir.join("masters"),
            "RAM\tBLOCK\tcore\tX\t0\t0\t600\t600\t1\t0\nPADX\tPAD\tcore\tX\t0\t0\t150\t300\t1\t0\n",
        )
        .unwrap();
        fs::write(
            self.dir.join("grids"),
            "track\t0\tx\t300\t100\t4\t3\tM1\ngcell\t0\ty\t400\t100\t2\t0\t\n",
        )
        .unwrap();
        fs::write(
            self.dir.join("connections"),
            "data\tsignal\tinstance_pin\tU1\tA\tRAM\n",
        )
        .unwrap();
        self.finish(
            &shapes,
            &owners,
            &payload,
            (&names, &bytes),
            if v2 { 7 } else { shapes.len() as u64 + 1 },
            extra,
        )
    }

    fn finish(
        &self,
        shapes: &[ShapeRecord],
        owners: &[OwnerRef],
        payload: &[u8],
        (names, bytes): (&[GeometryNameRecord], &[u8]),
        next_shape_id: ShapeId,
        extra: &str,
    ) -> ChipViewDb {
        use GeometryFileKind::*;
        let sidmap: Vec<_> = shapes
            .iter()
            .map(|shape| GeometrySidMapRecord {
                shape_id: shape.id,
                owner: owners[shape.owner_index as usize],
            })
            .collect();
        let payload_size = payload.len() as u64;
        let count = shapes.len() as u64;
        self.write(
            "meta",
            Meta,
            &[GeometryMetaRecord {
                shape_count: count,
                owner_count: count,
                payload_size,
                name_record_count: names.len() as u64,
                name_payload_size: bytes.len() as u64,
                next_shape_id,
                ..Default::default()
            }],
        );
        self.write("shapes", Shapes, shapes);
        self.write("owners", Owners, owners);
        self.write("sidmap", SidMap, &sidmap);
        self.write("names", Names, bytes);
        self.write("index", NameIndex, names);
        self.write("payload", Payload, payload);
        fs::write(self.dir.join("layers"), "1\t1\trouting\tx\t2\t3\t4\tM1\n2\t2\tcut\ty\t2\t3\t4\tV1\n3\t3\trouting\ty\t2\t3\t4\tM2\n").unwrap();
        let path = self.dir.join("geometry.manifest");
        fs::write(&path, format!("schema_version={}\nshape_count={count}\nowner_count={count}\npayload_size={payload_size}\nmeta=meta\nshapes=shapes\nowners=owners\nsidmap=sidmap\npayload=payload\nnames=names\nname_index=index\nlayers=layers\nmasters=masters\ngrids=grids\nconnectivity=connections\n{extra}\n", self.version)).unwrap();
        ChipViewDb::open(path).unwrap()
    }
}

pub(crate) fn pair(run: impl FnOnce(ChipViewDb, ChipViewDb)) {
    pair_with(|files| files.open(), run);
}

fn pair_with(open: impl Fn(&Files<'_>) -> ChipViewDb, run: impl FnOnce(ChipViewDb, ChipViewDb)) {
    static SERIAL: AtomicUsize = AtomicUsize::new(0);
    let root = std::env::temp_dir().join(format!(
        "chip-native-pair-{}-{}",
        std::process::id(),
        SERIAL.fetch_add(1, Ordering::Relaxed)
    ));
    let open = |version| {
        let dir = root.join(format!("v{version}"));
        fs::create_dir_all(&dir).unwrap();
        open(&Files { dir: &dir, version })
    };
    run(open(1), open(2));
    fs::remove_dir_all(root).unwrap();
}

#[cfg(test)]
mod v2_regressions {
    use super::*;
    use chipgeom_format::{OwnerType, Point32};

    #[test]
    fn v2_macro_instances_via_parts_and_selection_queries_are_available() {
        pair(|_v1, v2| {
            let macro_shape = crate::macro_staging::instance_shape(&v2, "U1")
                .expect("v2 macro instance resolves by instance name");
            assert_eq!(macro_shape.owner_type, OwnerType::InstanceBBox);
            assert_eq!(macro_shape.bbox, rect(100, 100, 700, 700));
            assert_eq!(v2.primitive_name(&macro_shape), Some("U1"));

            assert_eq!(
                v2.resolve_shape_id(2).unwrap().primitive,
                chip_view_db::PrimitiveRef::WireSegment(0)
            );
            let via_parts = v2.shape_parts(3).collect::<Vec<_>>();
            assert_eq!(
                via_parts.len(),
                3,
                "all bottom/cut/top via rectangles resolve"
            );
            assert_eq!(
                via_parts
                    .iter()
                    .map(|part| part.layer_id)
                    .collect::<Vec<_>>(),
                [1, 2, 3]
            );
            assert!(via_parts
                .iter()
                .all(|part| part.owner_type == OwnerType::Via));

            let picked =
                v2.pick_primitives_where(&[1, 2, 3], Point32 { x: 500, y: 400 }, 1.0, |_| true);
            assert!(picked
                .iter()
                .any(|part| part.shape_id == 3 && part.owner_type == OwnerType::Via));
            assert!(v2.resolve_shape_id(3).is_some());
        });
    }
}
