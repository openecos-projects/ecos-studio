//! Run both output modes on a snapshot with no flat geometry.
use chipgeom_format::*;
use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};

fn table<T: bytemuck::Pod>(dir: &Path, name: &str, kind: GeometryFileKind, records: &[T]) {
    let header = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION_V2,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        reserved0: u64::from(kind == GeometryFileKind::ViaInstances),
        file_kind: kind as u16,
        record_size: size_of::<T>() as u32,
        record_count: records.len() as u64,
        payload_size: size_of_val(records) as u64,
        ..Default::default()
    };
    let mut bytes = bytemuck::bytes_of(&header).to_vec();
    bytes.extend_from_slice(bytemuck::cast_slice(records));
    fs::write(dir.join(name), bytes).unwrap();
}

fn snapshot(dir: &Path) {
    use GeometryFileKind::*;
    fs::create_dir_all(dir).unwrap();
    fs::write(dir.join("grids"), "").unwrap();
    fs::write(dir.join("manifest"), "schema_version=2\ngrids=grids\nshape_count=0\nowner_count=0\npayload_size=0\n\
        wire_count=0\nwires=wires\ninstance_count=1\nvia_instance_count=1\nmaster_geom_count=1\nvia_geom_count=1\n\
        meta=meta\nshapes=shapes\nowners=owners\npayload=payload\nnames=names\nname_index=index\nsidmap=sidmap\n\
        masters_geom=mg\nmasters_rects=mr\ninstances=cells\nvias_geom=vg\nvias_rects=vr\nvia_instances=vias\n").unwrap();
    table(
        dir,
        "meta",
        Meta,
        &[GeometryMetaRecord {
            next_shape_id: 3,
            ..Default::default()
        }],
    );
    table::<WireSegmentRecord>(dir, "wires", Wires, &[]);
    table::<ShapeRecord>(dir, "shapes", Shapes, &[]);
    table::<OwnerRef>(dir, "owners", Owners, &[]);
    table::<GeometrySidMapRecord>(dir, "sidmap", SidMap, &[]);
    table::<u8>(dir, "payload", Payload, &[]);
    table::<u8>(dir, "names", Names, &[]);
    table::<GeometryNameRecord>(dir, "index", NameIndex, &[]);
    let bbox = Rect32 {
        lx: 10,
        ly: 10,
        hx: 20,
        hy: 20,
    };
    let local_rect = Rect32 {
        lx: 1,
        ly: 1,
        hx: 3,
        hy: 3,
    };
    let master = MasterGeomRecord {
        width: 10,
        height: 10,
        layer_mask_low: 10,
        rect_count: 2,
        pin_rect_count: 1,
        ..Default::default()
    };
    let rects = [(1, 0), (3, 1)].map(|(layer_id, kind)| MasterLocalRectRecord {
        layer_id,
        kind,
        local_rect,
        ..Default::default()
    });
    let cell = InstanceRecord {
        shape_id: 2,
        owner_id: 7,
        path0: 1,
        x: 10,
        y: 10,
        bbox,
        ..Default::default()
    };
    table(dir, "mg", MasterGeomTable, &[master]);
    table(dir, "mr", MasterGeomRects, &rects);
    table(dir, "cells", Instances, &[cell]);
    let via = ViaMasterGeomRecord {
        layer_mask_low: 4,
        rect_count: 1,
        local_bbox: local_rect,
        ..Default::default()
    };
    let cut = ViaLocalRectRecord {
        layer_id: 2,
        part: 1,
        local_rect,
        ..Default::default()
    };
    let placement = ViaInstanceRecord {
        x: 10,
        y: 10,
        ..Default::default()
    };
    table(dir, "vg", ViaGeomTable, &[via]);
    table(dir, "vr", ViaGeomRects, &[cut]);
    table(dir, "vias", ViaInstances, &[placement]);
}

fn run(probe: &mut Command) -> String {
    let output = probe.output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn placement_details_and_logical_layer_hits_agree_in_text_and_json() {
    let dir = std::env::temp_dir().join(format!("chipgeom-probe-v2-{}", std::process::id()));
    snapshot(&dir);
    for (id, owner, layer, kind, owner_id) in [
        (1, "via", "2", "via", 0),
        (
            2,
            "instance_bbox",
            "1",
            "instance_pin_port_shape",
            1_u64 << 32,
        ),
        (2, "instance_bbox", "3", "obs", 7),
    ] {
        let mut probe = Command::new(env!("CARGO_BIN_EXE_chipgeom-probe"));
        probe.arg("--manifest").arg(dir.join("manifest")).args([
            "--shape-id",
            &id.to_string(),
            "--owner-type",
            kind,
            "--layer",
            layer,
            "--bbox",
            "11",
            "11",
            "12",
            "12",
            "--bench-viewport",
            "--iterations",
            "1",
        ]);
        let text = run(&mut probe);
        assert!(
            text.contains(&format!("shape.{id}.owner={owner} ")),
            "{text}"
        );
        assert!(text.contains(&format!("layer_query.shape_ids={id}\n")));
        assert!(text.contains(&format!("owner_type_query.{kind}.first_shape_id={id}\n")));
        let report: Value = serde_json::from_str(&run(probe.arg("--json"))).unwrap();
        assert_eq!(report["shape_query"]["missing"], false);
        assert_eq!(report["shape_query"]["owner"]["type"], owner);
        assert_eq!(report["layer_query"]["shape_ids"], json!([id]));
        assert_eq!(report["layer_query"]["hits"], 1);
        assert_eq!(report["layer_query"]["candidates"], 1);
        assert_eq!(report["bench_viewport"]["hits"], 1);
        assert_eq!(report["owner_type_query"]["first_shape_id"], id);
        let by_owner: Value =
            serde_json::from_str(&run(probe.arg("--owner-id").arg(owner_id.to_string()))).unwrap();
        assert_eq!(by_owner["owner_query"]["shape_ids"], json!([id]));
    }
    fs::remove_dir_all(dir).unwrap();
}
