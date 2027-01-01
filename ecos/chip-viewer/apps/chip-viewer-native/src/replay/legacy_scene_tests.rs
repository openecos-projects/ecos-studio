use crate::replay::analysis::shared_scene_tests::shared_recording;
use crate::replay::data::Recording;
use chipgeom_format::Rect32;
use serde_json::Value;
use std::fs;

#[test]
fn native_legacy_projection_keeps_capture_keys_pins_and_duplicate_ordinals() {
    let (_fixture, _attempt, record): (_, _, Recording) = shared_recording(Rect32 {
        lx: 1,
        ly: 2,
        hx: 7,
        hy: 8,
    });
    let path = record.final_geometry_path().unwrap().unwrap();
    let native = chip_view_backend::read_legacy_replay_scene(path.to_str().unwrap()).unwrap();
    let objects: Value = serde_json::from_str(&native).unwrap();

    assert_eq!(objects["die"]["bbox"], serde_json::json!([1, 2, 7, 8]));
    assert_eq!(objects["inst:U1"]["kind"], "macro");
    assert_eq!(objects["inst:U1"]["master"], "RAM");
    assert_eq!(
        objects["inst:U1"]["pins"]["A"],
        serde_json::json!({"net":"data","position":[4,5]})
    );
    for ordinal in 0..=1 {
        assert_eq!(
            objects[format!("g:wire:8d7ce5df790d544f:{ordinal}")]["name"],
            "data"
        );
    }
    assert_eq!(objects.as_object().unwrap().len(), 9);
    let reference: chip_view_backend::ReplaySceneObjects = serde_json::from_str(&native).unwrap();
    let session = record.legacy_snapshot(&path).unwrap();
    assert_eq!(session.scene_objects().unwrap(), reference);
}

#[test]
fn native_legacy_projection_reads_frozen_display_connectivity() {
    let (_fixture, _, record) = shared_recording(Rect32::default());
    let path = record.final_geometry_path().unwrap().unwrap();
    let directory = path.parent().unwrap();
    let metadata = br#"{"kind":"connectivity","key":"pins","label":"Frozen pins"}"#;
    let row = rmp_serde::to_vec_named(&serde_json::json!({
        "net_name":"display_net", "net_kind":"signal", "endpoint_type":"instance_pin",
        "instance_name":"U1", "pin_name":"A", "master_name":"RAM"
    }))
    .unwrap();
    let mut bytes = b"ECOSDSP1".to_vec();
    for value in [1u32, 2, metadata.len() as u32, 0] {
        bytes.extend(value.to_le_bytes());
    }
    bytes.extend(1u64.to_le_bytes());
    bytes.extend((40 + metadata.len() as u64 + row.len() as u64).to_le_bytes());
    bytes.extend(metadata);
    bytes.extend(&row);
    bytes.extend(0u64.to_le_bytes());
    bytes.extend((row.len() as u64).to_le_bytes());
    fs::write(directory.join("pins.gdisplay"), bytes).unwrap();
    let manifest = fs::read_to_string(&path).unwrap();
    fs::write(
        &path,
        manifest.replace("connectivity=connectivity", "connectivity=pins.gdisplay"),
    )
    .unwrap();

    let native = chip_view_backend::read_legacy_replay_scene(path.to_str().unwrap()).unwrap();
    let objects: Value = serde_json::from_str(&native).unwrap();
    assert_eq!(objects["inst:U1"]["pins"]["A"]["net"], "display_net");
}

#[test]
fn native_legacy_projection_rejects_mismatched_tables_and_escaping_paths() {
    let (_fixture, _, record) = shared_recording(Rect32::default());
    let path = record.final_geometry_path().unwrap().unwrap();
    let manifest = fs::read_to_string(&path).unwrap();
    fs::write(&path, manifest.replace("shape_count=10", "shape_count=11")).unwrap();
    let error = chip_view_backend::read_legacy_replay_scene(path.to_str().unwrap()).unwrap_err();
    assert!(error.what().contains("counts do not match"));

    fs::write(&path, manifest.replace("shapes=shapes", "shapes=../shapes")).unwrap();
    let error = chip_view_backend::read_legacy_replay_scene(path.to_str().unwrap()).unwrap_err();
    assert!(error.what().contains("Unsafe legacy geometry"));
}

#[test]
fn native_legacy_session_reuses_endpoint_and_net_indices() {
    let (_fixture, _, record) = shared_recording(Rect32::default());
    let path = record.final_geometry_path().unwrap().unwrap();
    let directory = path.parent().unwrap();
    fs::write(
        directory.join("nets"),
        "data\tsignal\na\\b\tsignal\nab\tsignal\n",
    )
    .unwrap();
    let manifest = fs::read_to_string(&path).unwrap();
    fs::write(&path, format!("{manifest}nets=nets\n")).unwrap();
    let session = chip_view_backend::LegacyReplaySession::open(path.to_str().unwrap()).unwrap();
    let endpoint = session.endpoint("U1", "A").unwrap();
    assert_eq!(endpoint.net, "data");
    assert_eq!(endpoint.shapes.len(), 1);
    assert_eq!(endpoint.shapes[0].bounds, [1, 2, 7, 8]);
    assert_eq!(endpoint.shapes[0].layer, 7);
    assert!(session.endpoint("missing", "A").unwrap().shapes.is_empty());

    let net = session.net_geometry("data", 100).unwrap();
    assert_eq!(net.name, "data");
    assert!(!net.truncated);
    assert_eq!(net.shapes.len(), 3);
    assert_eq!(
        net.shapes.iter().filter(|s| s.via_id != u64::MAX).count(),
        1
    );
    let limited = session.net_geometry("data", 2).unwrap();
    assert_eq!(limited.shapes.len(), 2);
    assert!(limited.truncated);

    assert_eq!(session.net_geometry(r"d\a\t\a", 100).unwrap().name, "data");
    assert_eq!(session.net_geometry(r"a\b", 100).unwrap().name, r"a\b");
    assert_eq!(session.net_geometry(r"a\\b", 100).unwrap().name, r"a\\b");
    assert!(std::sync::Arc::ptr_eq(
        &record.legacy_snapshot(&path).unwrap(),
        &record.legacy_snapshot(&path).unwrap()
    ));

    let mut resolver = record.timing_resolver(&path).unwrap();
    assert_eq!(resolver.pin("U1/A", "U1").bbox, Some([1, 2, 7, 8]));
}

#[test]
fn native_legacy_layout_keeps_frozen_units_layers_and_die() {
    let (_fixture, _, record) = shared_recording(Rect32 {
        lx: -200,
        ly: 400,
        hx: 3000,
        hy: 6000,
    });
    let path = record.final_geometry_path().unwrap().unwrap();
    let directory = path.parent().unwrap();
    let manifest = fs::read_to_string(&path).unwrap();
    fs::write(&path, format!("{manifest}dbu_per_micron=2000\n")).unwrap();
    fs::write(
        directory.join("layers"),
        "layer_id\torder\ttype\tdirection\twidth\tpitch_x\tpitch_y\tname\n\
         7\t3\trouting\tH\t1\t1\t1\tM1\n\
         9\t4\tcut\tN\t1\t1\t1\tV1\n\
         12\t5\trouting\tV\t1\t1\t1\t\n",
    )
    .unwrap();
    let session = chip_view_backend::LegacyReplaySession::open(path.to_str().unwrap()).unwrap();
    fs::rename(directory.join("layers"), directory.join("saved-layers")).unwrap();

    for _ in 0..2 {
        let layout = session.layout_metadata().unwrap();
        assert_eq!(layout.dbu_per_micron, 2000);
        assert!(layout.has_die);
        assert_eq!(layout.die, [-200, 400, 3000, 6000]);
        assert_eq!(
            layout
                .layers
                .into_iter()
                .map(|layer| (layer.id, layer.order, layer.name, layer.layer_type))
                .collect::<Vec<_>>(),
            vec![
                (7, 3, "M1".into(), "routing".into()),
                (9, 4, "V1".into(), "cut".into()),
                (12, 5, "L12".into(), "routing".into()),
            ]
        );
    }
}

#[test]
fn native_legacy_scene_reuses_frozen_sidecars() {
    let (_fixture, _, record) = shared_recording(Rect32::default());
    let path = record.final_geometry_path().unwrap().unwrap();
    let directory = path.parent().unwrap();
    let session = chip_view_backend::LegacyReplaySession::open(path.to_str().unwrap()).unwrap();
    for name in ["layers", "masters", "connectivity"] {
        fs::rename(
            directory.join(name),
            directory.join(format!("saved-{name}")),
        )
        .unwrap();
    }
    let objects: Value = serde_json::from_str(&session.scene_json().unwrap()).unwrap();
    assert_eq!(objects["inst:U1"]["kind"], "macro");
    assert_eq!(
        objects["inst:U1"]["pins"]["A"],
        serde_json::json!({"net":"data","position":[4,5]})
    );
    assert_eq!(objects["g:wire:8d7ce5df790d544f:0"]["layer"], "M1");
}

fn update_record<T: bytemuck::Pod>(
    path: &std::path::Path,
    index: usize,
    change: impl FnOnce(&mut T),
) {
    let mut bytes = fs::read(path).unwrap();
    let start = chipgeom_format::GEOMETRY_FILE_HEADER_SIZE + index * size_of::<T>();
    let record = &mut bytes[start..start + size_of::<T>()];
    let mut value = bytemuck::pod_read_unaligned(record);
    change(&mut value);
    record.copy_from_slice(bytemuck::bytes_of(&value));
    fs::write(path, bytes).unwrap();
}

#[test]
fn native_legacy_route_requires_matching_via_owner_across_layers() {
    use chipgeom_format::{GeometryNameRecord, OwnerRef, OwnerType, ShapeRecord};
    let (_fixture, _, record) = shared_recording(Rect32::default());
    let path = record.final_geometry_path().unwrap().unwrap();
    let directory = path.parent().unwrap();
    let shape = |index, bounds: [i32; 4], layer| {
        update_record::<ShapeRecord>(&directory.join("shapes"), index, |s| {
            s.bbox = Rect32 {
                lx: bounds[0],
                ly: bounds[1],
                hx: bounds[2],
                hy: bounds[3],
            };
            s.layer_id = layer;
        });
    };
    shape(3, [0, 0, 10, 4], 1);
    shape(4, [8, 0, 12, 4], 1);
    shape(5, [8, 0, 12, 4], 2);
    shape(9, [10, 0, 20, 4], 2);
    shape(6, [0, 0, 4, 4], 1);
    shape(8, [16, 0, 20, 4], 2);
    let via_id = (OwnerType::NetWireSegment as u64) << 56 | 5;
    update_record::<OwnerRef>(&directory.join("owners"), 5, |owner| {
        owner.owner_type = OwnerType::Via as u8;
        owner.owner_id = via_id;
    });
    update_record::<GeometryNameRecord>(&directory.join("name_index"), 5, |name| {
        name.owner_type = OwnerType::Via as u8;
        name.owner_id = via_id;
        name.name_offset = 9; // the existing "data" payload after die/core/U1
        name.name_size = 4;
    });
    fs::write(
        directory.join("connectivity"),
        "data\tsignal\tinstance_pin\tU1\tA\tRAM\ndata\tsignal\tio_pin\t\tIN\t\n",
    )
    .unwrap();
    let open = || {
        std::sync::Arc::new(
            chip_view_backend::LegacyReplaySession::open(path.to_str().unwrap()).unwrap(),
        )
    };
    let session = open();
    let net = session.net_geometry("data", 100).unwrap();
    let vias: Vec<_> = net.shapes.iter().filter(|s| s.via_id != u64::MAX).collect();
    assert_eq!(vias.len(), 2);
    assert_eq!(vias[0].via_id, vias[1].via_id);
    let mut resolver = crate::timing_route::Resolver::captured(session);
    let route = resolver.route(("U1/A", "U1"), ("IN", "")).unwrap();
    assert!(route
        .strokes
        .iter()
        .any(|stroke| stroke.a.layer != stroke.b.layer));

    update_record::<OwnerRef>(&directory.join("owners"), 5, |owner| owner.path2 = 1);
    let mut resolver = crate::timing_route::Resolver::captured(open());
    assert!(resolver.route(("U1/A", "U1"), ("IN", "")).is_none());
}
