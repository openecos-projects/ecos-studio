use super::ReplayAnalysis;
use crate::replay::data::{read, tests::Fixture, Recording};
use chipgeom_format::*;
use serde_json::{json, Value};
use std::{fs, path::Path, sync::Arc};

fn write_records<T: bytemuck::Pod>(dir: &Path, name: &str, kind: GeometryFileKind, records: &[T]) {
    let payload = bytemuck::cast_slice(records);
    let header = GeometryFileHeader {
        magic: GEOMETRY_FILE_MAGIC,
        schema_version: GEOMETRY_SCHEMA_VERSION,
        header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
        file_kind: kind as u16,
        record_size: size_of::<T>() as u32,
        record_count: records.len() as u64,
        payload_size: payload.len() as u64,
        ..Default::default()
    };
    fs::write(
        dir.join(name),
        [bytemuck::bytes_of(&header), payload].concat(),
    )
    .unwrap();
}

fn snapshot(dir: &Path, die: Rect32, extra_cells: bool) {
    use GeometryFileKind as F;
    use OwnerType as O;
    let mut owners = Vec::new();
    let mut names = Vec::new();
    let mut index = Vec::new();
    let mut shapes = Vec::new();
    let mut sidmap = Vec::new();
    let mut entries = vec![
        (O::Die, "die"),
        (O::Core, "core"),
        (O::InstanceBBox, "U1"),
        (O::NetWireSegment, "data"),
        (O::Via, "data"),
        (O::SpecialWireSegment, "VDD"),
        (O::InstancePinPortShape, "A"),
        (O::Row, "R0"),
        (O::IoPinPortShape, "IN"),
        (O::NetWireSegment, "data"),
    ];
    if extra_cells {
        entries.extend([
            (O::TrackGrid, "track"),
            (O::Obs, "ram_obs"),
            (O::InstanceBBox, "pad"),
            (O::Obs, "pad_obs"),
            (O::InstancePinPortShape, "pad_pin"),
            (O::InstanceBBox, "logic"),
            (O::Obs, "core_obs"),
            (O::InstancePinPortShape, "core_pin"),
        ]);
    }
    let mut locals = Vec::new();
    let mut path0 = 0;
    for (kind, name) in entries.iter().copied() {
        let id = shapes.len() as u64 + 1;
        let owner_id = if kind == O::Via {
            (O::NetWireSegment as u64) << 56 | id
        } else {
            id
        };
        let mut name_id = 0;
        if kind == O::InstanceBBox {
            path0 += 1;
            locals.push(match name {
                "pad" => "master:PCORNER",
                "logic" => "master:NAND",
                _ => "master:RAM",
            });
            name_id = (entries.len() + locals.len()) as u32;
        }
        let owner = OwnerRef {
            owner_type: kind as u8,
            owner_id,
            name_id,
            path0,
            ..Default::default()
        };
        index.push(GeometryNameRecord {
            owner_type: kind as u8,
            owner_id,
            name_offset: names.len() as u64,
            name_size: name.len() as u32,
            ..Default::default()
        });
        names.extend_from_slice(name.as_bytes());
        shapes.push(ShapeRecord {
            id,
            layer_id: 7,
            kind: ShapeKind::Rect as u8,
            state: ShapeState::Alive as u8,
            owner_index: owners.len() as u32,
            bbox: if kind == O::Die {
                die
            } else {
                Rect32 {
                    lx: 1,
                    ly: 2,
                    hx: 7,
                    hy: 8,
                }
            },
            ..Default::default()
        });
        sidmap.push(GeometrySidMapRecord {
            shape_id: id,
            owner,
        });
        owners.push(owner);
    }
    for local in locals {
        let master = local.as_bytes();
        index.push(GeometryNameRecord {
            name_offset: names.len() as u64,
            name_size: master.len() as u32,
            ..Default::default()
        });
        names.extend_from_slice(master);
    }
    let n = shapes.len() as u64;
    write_records(
        dir,
        "meta",
        F::Meta,
        &[GeometryMetaRecord {
            shape_count: n,
            owner_count: n,
            name_record_count: index.len() as u64,
            name_payload_size: names.len() as u64,
            next_shape_id: n + 1,
            ..Default::default()
        }],
    );
    write_records(dir, "owners", F::Owners, &owners);
    write_records(dir, "shapes", F::Shapes, &shapes);
    write_records(dir, "names", F::Names, &names);
    write_records(dir, "name_index", F::NameIndex, &index);
    write_records(dir, "sidmap", F::SidMap, &sidmap);
    write_records(dir, "view", F::View, &[GeometryViewTileRecord::default()]);
    write_records::<u8>(dir, "payload", F::Payload, &[]);
    fs::write(dir.join("layers"), "7\t1\trouting\tH\t1\t1\t1\tM1\n").unwrap();
    fs::write(
        dir.join("masters"),
        "RAM\tBLOCK\tcore\tX\t0\t0\t6\t6\t1\t0\nPCORNER\tENDCAP BOTTOMLEFT\tcore\tX\t0\t0\t6\t6\t1\t0\nNAND\tCORE\tcore\tX\t0\t0\t6\t6\t1\t0\n",
    )
    .unwrap();
    fs::write(
        dir.join("connectivity"),
        "data\tsignal\tinstance_pin\tU1\tA\tRAM\n",
    )
    .unwrap();
    fs::write(dir.join("geometry.manifest"),format!("schema_version=1\nshape_count={n}\nowner_count={n}\npayload_size=0\nmeta=meta\nshapes=shapes\nowners=owners\npayload=payload\nnames=names\nname_index=name_index\nsidmap=sidmap\nview=view\nlayers=layers\nmasters=masters\nconnectivity=connectivity\n")).unwrap();
}

pub(in crate::replay) fn shared_recording(die: Rect32) -> (Fixture, std::path::PathBuf, Recording) {
    let f = Fixture::new();
    let dir = f.0.join("step/output/geometry");
    fs::create_dir_all(&dir).unwrap();
    snapshot(&dir, die, false);
    let mut files = serde_json::Map::new();
    for file in dir.read_dir().unwrap() {
        let file = file.unwrap();
        let data = fs::read(file.path()).unwrap();
        files.insert(
            file.file_name().into_string().unwrap(),
            json!({"size":data.len()}),
        );
    }
    let replay = dir.join("replay");
    fs::create_dir(&replay).unwrap();
    fs::rename(f.0.join("attempts"), replay.join("attempts")).unwrap();
    fs::rename(f.0.join("manifest.json"), replay.join("manifest.json")).unwrap();
    let attempt = replay.join("attempts/a");
    let path = attempt.join("manifest.json");
    let mut manifest: Value = read(&path).unwrap();
    manifest["geometry_detail"] = json!("shared_geometry");
    manifest["shared_geometry"] =
        json!({"manifest":"geometry.manifest","files":files,"clock_tree":false});
    manifest["frames"][2]["checkpoint"] = true.into();
    fs::write(&path, manifest.to_string()).unwrap();
    for i in 0..3 {
        fs::write(
            attempt.join(format!("frames/{i}.json")),
            json!({"sequence":i,"checkpoint":i!=1,"base_revision":i-1,"upsert":{},"remove":[]})
                .to_string(),
        )
        .unwrap();
    }
    let record = Recording::open(&f.0, &path).unwrap();
    (f, attempt, record)
}

#[test]
fn shared_3d_metadata_reads_large_off_origin_die_without_decoding_frames() {
    let (_fixture, attempt, mut record) = shared_recording(Rect32 {
        lx: 2_000_000,
        ly: 3_000_000,
        hx: 7_000_000,
        hy: 8_000_000,
    });
    let load = |record: &Recording| {
        let metadata = crate::replay::scene3d::Metadata::open(record, &|| {
            panic!("3D metadata scanned a frame")
        })
        .unwrap();
        assert_eq!(
            (metadata.projection.origin, metadata.projection.divisor),
            ([2_000_000, 3_000_000], 5.0)
        );
        assert_eq!(metadata.layers.keys().next().unwrap(), "M1");
    };
    fs::remove_file(attempt.join("frames/2.json")).unwrap();
    assert!(record.scene.objects.is_empty());
    load(&record);
    let layout = record.frozen_layout().unwrap().unwrap();
    let display = record.for_display();
    assert!(Arc::ptr_eq(
        &layout,
        &display.frozen_layout().unwrap().unwrap()
    ));
    let routing = crate::replay::layer_focus::routing_layers(&record).unwrap();
    assert_eq!(routing.first().map(|layer| layer.name.as_str()), Some("M1"));
    record.seek_frame(0).unwrap();
    load(&record);
}

#[test]
fn shared_static_frames_restore_one_native_scene_and_resolve_analysis() {
    let (_fixture, _, mut record) = shared_recording(Rect32 {
        lx: 1,
        ly: 2,
        hx: 7,
        hy: 8,
    });
    record.seek_frame(0).unwrap();
    let objects = record.scene.objects.clone();
    for i in [1, 2, 0] {
        record.seek_frame(i).unwrap();
        assert!(Arc::ptr_eq(&record.scene.objects, &objects));
    }
    let instance = &objects["inst:U1"];
    assert_eq!(
        (&*instance.kind, &*instance.name, &*instance.master),
        ("macro", "U1", "RAM")
    );
    assert_eq!(instance.attributes["placed"], true);
    assert_eq!(
        instance.attributes["pins"]["A"],
        json!({"net":"data","position":[4,5]})
    );
    assert_eq!(objects["die"].bbox, [1, 2, 7, 8]);
    assert_eq!(objects["core"].kind, "core");
    for (kind, name) in [
        ("wire", "data"),
        ("via", "data"),
        ("pdn", "VDD"),
        ("row", "R0"),
        ("pin", "IN"),
    ] {
        let obj = objects.values().find(|o| o.kind == kind).unwrap();
        assert_eq!(
            (&*obj.name, &*obj.layer, obj.bbox),
            (name, "M1", [1, 2, 7, 8])
        );
    }
    assert_eq!(
        objects
            .values()
            .find(|o| o.kind == "via")
            .unwrap()
            .attributes["net_kind"],
        "signal"
    );
    assert!(
        objects.contains_key("g:wire:8d7ce5df790d544f:0")
            && objects.contains_key("g:wire:8d7ce5df790d544f:1")
    );
    let mut analysis = ReplayAnalysis{data:serde_json::from_value(json!({"schema":"ecos.replay.analysis.v1","views":[{"label":"review","kind":"sta","basis":"final","items":[{"label":"test","instances":["U1"],"nets":["data"],"pins":["U1/A"]}]}]})).unwrap(),..Default::default()};
    analysis.resolve(&record.scene);
    let result = &analysis.geometry[0][0];
    assert_eq!(result.missing, 0);
    assert_eq!(result.boxes, vec![[1, 2, 7, 8]; 4]);
    assert_eq!(result.points, vec![Some([4, 5])]);
}

#[test]
fn shared_checkpoint_mutations_survive_empty_non_checkpoint_frames() {
    let (fixture, attempt, _) = shared_recording(Rect32 {
        lx: 1,
        ly: 2,
        hx: 7,
        hy: 8,
    });
    let path = attempt.join("manifest.json");
    let mut manifest: Value = read(&path).unwrap();
    manifest["frames"][0]["phase"] = json!("initial_working_state");
    manifest["frames"][1]["phase"] = json!("after_legalization");
    manifest["frames"][2]["checkpoint"] = json!(false);
    fs::write(&path, manifest.to_string()).unwrap();
    fs::write(
        attempt.join("frames/1.json"),
        json!({
            "sequence":1,"base_revision":0,"checkpoint":false,"upsert":{},
            "translate":{"inst:U1":[10,20]},"remove":["core"]
        })
        .to_string(),
    )
    .unwrap();
    fs::write(
        attempt.join("frames/2.json"),
        json!({
            "sequence":2,"base_revision":1,"checkpoint":false,"upsert":{},"remove":[]
        })
        .to_string(),
    )
    .unwrap();
    let mut record = Recording::open(&fixture.0, &path).unwrap();
    record.seek_frame(2).unwrap();
    assert_eq!(record.scene.objects["inst:U1"].bbox, [11, 22, 17, 28]);
    assert!(!record.scene.objects.contains_key("core"));
    let plan = crate::replay::plan::StepPlan::build(&record, 0).unwrap();
    assert_eq!(plan.clips[1].kind, crate::replay::plan::Kind::Motion);
    assert_eq!(plan.clips[2].kind, crate::replay::plan::Kind::Hold);
}

#[test]
fn catalog_extracts_only_macro_and_io_children() {
    use crate::replay::macro_io::{MacroIoCatalog, SpecialKind};
    let f = Fixture::new();
    snapshot(&f.0, Rect32::default(), true);
    let db = chip_view_db::ChipViewDb::open(f.0.join("geometry.manifest")).unwrap();
    let build = |alive| MacroIoCatalog::from_db(&db, &Default::default(), &|| alive);
    assert!(build(false).is_err());
    let cat = build(true).unwrap();
    assert_eq!(cat.instances.len(), 2);
    for (name, kind) in [("U1", SpecialKind::Macro), ("pad", SpecialKind::IoCell)] {
        let g = &cat.instances[name];
        assert_eq!(g.kind, kind);
        assert_eq!(g.shapes.len(), 2);
        assert_eq!(g.shapes.iter().filter(|s| s.is_pin).count(), 1);
        assert!(g
            .shapes
            .iter()
            .all(|s| s.rel_bbox == [0, 0, 6, 6] && s.layer_name == "M1" && s.area == 36));
    }
}

#[test]
fn sampled_shared_hydration_is_repeatable_and_cancellable() {
    use crate::replay::{
        large_frame::LargeFramePolicy,
        shared_scene::{hydrate, hydrate_with_policy},
    };
    let f = Fixture::new();
    snapshot(&f.0, Rect32::default(), true);
    let db = chip_view_db::ChipViewDb::open(f.0.join("geometry.manifest")).unwrap();
    let policy = LargeFramePolicy::for_shared_shapes(10_000_000);
    let exact = hydrate(&db).unwrap();
    let (objects, s) = hydrate_with_policy(&db, &policy, &|| true).unwrap();
    assert_eq!(
        hydrate_with_policy(&db, &policy, &|| true).unwrap(),
        (objects.clone(), s)
    );
    assert_eq!(s.total_objects, exact.len());
    assert_eq!(s.kept_objects, objects.len());
    assert!(s.stripped_instance_pins);
    assert!(s.dropped_vias + s.dropped_wires > 0);
    assert_eq!(s.skipped_track_grid, 1);
    assert!(!objects["inst:logic"].attributes.contains_key("pins"));
    for (key, o) in exact.iter().filter(|(_, o)| {
        !matches!(
            o.kind.as_str(),
            "via" | "wire" | "route_patch" | "track_grid"
        )
    }) {
        assert_eq!(objects[key].kind, o.kind);
    }
    assert_eq!(
        hydrate_with_policy(&db, &policy, &|| false)
            .unwrap_err()
            .to_string(),
        "Seek superseded"
    );
}
