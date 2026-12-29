//! Optical plate. The flat export and pixel probes use hand-drawn bounds, never
//! the instance transform under test. Layer 0 bodies are not part of the image.
use super::*;
use GeometryFileKind::*;

// Foot (pin A), upright (pin B), empty notch, relative to the placed lower left.
const CELLS: [[Rect32; 3]; 8] = [
    [rect(0, 0, 40, 8), rect(0, 8, 12, 28), rect(12, 8, 40, 28)], // N
    [rect(20, 0, 28, 40), rect(0, 0, 20, 12), rect(0, 12, 20, 40)], // W
    [rect(0, 20, 40, 28), rect(28, 0, 40, 20), rect(0, 0, 28, 20)], // S
    [rect(0, 0, 8, 40), rect(8, 28, 28, 40), rect(8, 0, 28, 28)], // E
    [rect(0, 20, 40, 28), rect(0, 0, 12, 20), rect(12, 0, 40, 20)], // FS
    [rect(0, 0, 40, 8), rect(28, 8, 40, 28), rect(0, 8, 28, 28)], // FN
    [rect(0, 0, 8, 40), rect(8, 0, 28, 12), rect(8, 12, 28, 40)], // FW
    [rect(20, 0, 28, 40), rect(0, 28, 20, 40), rect(0, 0, 20, 28)], // FE
];

pub(crate) fn cells() -> impl Iterator<Item = (u8, [Rect32; 3])> {
    (0..=7).zip(CELLS).map(|(orient, parts)| {
        let x = 240 + 56 * i32::from(orient);
        (
            orient,
            parts.map(|r| rect(x + r.lx, 92 + r.ly, x + r.hx, 92 + r.hy)),
        )
    })
}

pub(crate) fn pair(run: impl FnOnce(ChipViewDb, ChipViewDb)) {
    pair_with(|files| open(files, "BLOCK", &[rect(0, 0, 40, 8)]), run);
}

pub(crate) fn standard_cell_pair(run: impl FnOnce(ChipViewDb, ChipViewDb)) {
    // The v2 master splits pin A into two rectangles with the same placement ID.
    let pin_a = [rect(0, 0, 16, 8), rect(16, 0, 40, 8)];
    pair_with(|files| open(files, "CORE", &pin_a), run);
}

fn open(files: &Files<'_>, master_type: &str, pin_a: &[Rect32]) -> ChipViewDb {
    let mut names = Vec::new();
    let mut bytes = Vec::new();
    for name in [
        "L", "master:L", "A", "B", "N", "W", "S", "E", "FS", "FN", "FW", "FE",
    ] {
        names.push(GeometryNameRecord {
            name_offset: bytes.len() as u64,
            name_size: name.len() as u32,
            ..Default::default()
        });
        bytes.extend_from_slice(name.as_bytes());
    }
    fs::write(
        files.dir.join("masters"),
        format!("L\t{master_type}\tcore\tX\t0\t0\t40\t28\t1\t0\n"),
    )
    .unwrap();
    fs::write(files.dir.join("grids"), "").unwrap();
    fs::write(files.dir.join("connections"), "").unwrap();
    let mut shapes = Vec::new();
    let mut owners = Vec::new();
    let mut add = |layer_id, bbox, ty: OwnerType, owner: OwnerRef| {
        shapes.push(ShapeRecord {
            id: shapes.len() as u64 + 1,
            layer_id,
            bbox,
            owner_index: owners.len() as u32,
            state: ShapeState::Alive as u8,
            kind: ShapeKind::Rect as u8,
            ..Default::default()
        });
        owners.push(OwnerRef {
            owner_type: ty as u8,
            ..owner
        });
    };
    let v2 = files.version == 2;
    if !v2 {
        for (orient, [a, b, _]) in cells() {
            let path0 = u32::from(orient) + 1;
            let owner = OwnerRef {
                path0,
                owner_id: path0.into(),
                name_id: 2,
                ..Default::default()
            };
            let body = rect(
                a.lx.min(b.lx),
                a.ly.min(b.ly),
                a.hx.max(b.hx),
                a.hy.max(b.hy),
            );
            add(0, body, OwnerType::InstanceBBox, owner);
            for (path1, bbox) in [(0, a), (1, b)] {
                add(
                    1,
                    bbox,
                    OwnerType::InstancePinPortShape,
                    OwnerRef {
                        owner_id: (u64::from(path0) << 32) | u64::from(path1),
                        path1,
                        ..owner
                    },
                );
            }
        }
    }
    let wires = [
        (1, rect(280, 54, 520, 74)),
        (3, rect(390, 44, 410, 84)),
        (3, rect(680, 52, 720, 76)),
    ];
    let extra = if v2 {
        placements(files, pin_a);
        let records = wires.map(|(layer_id, rect)| WireSegmentRecord {
            layer_id,
            rect,
            owner_id: 7,
            ..Default::default()
        });
        files.write_table("wires", Wires, &records, 1);
        "wire_count=3\nwires=wires\ninstance_count=8\nvia_instance_count=1\nmaster_geom_count=1\nvia_geom_count=1\nmasters_geom=mg\nmasters_rects=mr\ninstances=cells\nvias_geom=vg\nvias_rects=vr\nvia_instances=vias"
    } else {
        for (layer, bbox) in wires {
            add(
                layer,
                bbox,
                OwnerType::NetWireSegment,
                OwnerRef {
                    owner_id: 7,
                    ..Default::default()
                },
            );
        }
        for (layer, bbox) in [
            (1, rect(392, 60, 408, 68)),
            (2, rect(398, 62, 402, 66)),
            (3, rect(396, 56, 404, 72)),
        ] {
            add(
                layer,
                bbox,
                OwnerType::Via,
                OwnerRef {
                    owner_id: VIA_OWNER,
                    reserved_padding1: layer.into(),
                    path3: u32::from(layer - 1) << 30,
                    ..Default::default()
                },
            );
        }
        files.write("view", View, &[GeometryViewTileRecord::default()]);
        "view=view"
    };
    let next_id = if v2 { 13 } else { shapes.len() as u64 + 1 };
    files.finish(&shapes, &owners, &[], (&names, &bytes), next_id, extra)
}

fn placements(files: &Files<'_>, pin_a: &[Rect32]) {
    let mut rects: Vec<_> = pin_a
        .iter()
        .map(|&local_rect| MasterLocalRectRecord {
            layer_id: 1,
            pin_name_id: 3,
            local_rect,
            ..Default::default()
        })
        .collect();
    rects.push(MasterLocalRectRecord {
        layer_id: 1,
        pin_name_id: 4,
        path1: 1,
        local_rect: rect(0, 8, 12, 28),
        ..Default::default()
    });
    files.write(
        "mg",
        MasterGeomTable,
        &[MasterGeomRecord {
            name_id: 1,
            width: 40,
            height: 28,
            rect_count: rects.len() as u32,
            pin_rect_count: rects.len() as u32,
            layer_mask_low: 2,
            ..Default::default()
        }],
    );
    files.write("mr", MasterGeomRects, &rects);
    let instances: Vec<_> = (0..=7)
        .map(|orient| {
            let x = 240 + 56 * i32::from(orient);
            let (w, h) = if matches!(orient, 1 | 3 | 6 | 7) {
                (28, 40)
            } else {
                (40, 28)
            };
            InstanceRecord {
                shape_id: 5 + u64::from(orient),
                owner_id: 1 + u64::from(orient),
                path0: 1 + u32::from(orient),
                name_id: 5 + u32::from(orient),
                local_name_id: 2,
                x,
                y: 92,
                orient,
                bbox: rect(x, 92, x + w, 92 + h),
                ..Default::default()
            }
        })
        .collect();
    files.write("cells", Instances, &instances);
    files.write(
        "vg",
        ViaGeomTable,
        &[ViaMasterGeomRecord {
            rect_count: 3,
            layer_mask_low: 14,
            local_bbox: rect(-8, -8, 8, 8),
            ..Default::default()
        }],
    );
    files.write(
        "vr",
        ViaGeomRects,
        &[
            (1, 0, rect(-8, -4, 8, 4)),
            (2, 1, rect(-2, -2, 2, 2)),
            (3, 2, rect(-4, -8, 4, 8)),
        ]
        .map(|(layer_id, part, local_rect)| ViaLocalRectRecord {
            layer_id,
            part,
            local_rect,
            ..Default::default()
        }),
    );
    files.write_table(
        "vias",
        ViaInstances,
        &[ViaInstanceRecord {
            owner_id: VIA_OWNER,
            x: 400,
            y: 64,
            mask_bottom: 1,
            mask_cut: 2,
            mask_top: 3,
            ..Default::default()
        }],
        4,
    );
}
