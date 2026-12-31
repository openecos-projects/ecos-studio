use super::*;
use crate::replay::{analysis::shared_scene_tests::shared_recording, scene3d::Metadata};
use chipgeom_format::{replay::Orientation, Rect32};
use serde_json::{json, Value};
use std::{fs, sync::Arc};

fn write(path: &Path, value: &Value) {
    fs::write(path, serde_json::to_vec(value).unwrap()).unwrap();
}

fn physical_recording() -> (tests::Fixture, PathBuf, Recording) {
    let (fixture, attempt, _) = shared_recording(Rect32 {
        lx: 2_000_000,
        ly: 3_000_000,
        hx: 7_000_000,
        hy: 8_000_000,
    });
    let (_source, _, input) = shared_recording(Rect32 {
        lx: 1,
        ly: 2,
        hx: 7,
        hy: 8,
    });
    let frozen = attempt.join("input_geometry");
    fs::create_dir(&frozen).unwrap();
    for name in input
        .manifest
        .shared_geometry
        .as_ref()
        .unwrap()
        .files
        .keys()
    {
        fs::copy(
            input.shared_geometry_root().unwrap().join(name),
            frozen.join(name),
        )
        .unwrap();
    }
    let path = attempt.join("manifest.json");
    let mut manifest: Value = read(&path).unwrap();
    let source: Value = read(&input.root.join("manifest.json")).unwrap();
    manifest["input_geometry"] = source["shared_geometry"].clone();
    manifest["schema"] = SCHEMA_V2.into();
    manifest["geometry_detail"] = "physical_bounds".into();
    let clock = json!({"kind":"wire","net_kind":"clock","bbox":[1,2,3,4]});
    let route = json!({"kind":"wire","net_kind":"signal","bbox":[4,5,6,7]});
    let cell = json!({"kind":"instance","name":"fill","bbox":[1,2,3,4]});
    let mut frames = Vec::new();
    let deltas = [
        json!({}),
        json!({"remove":["core"],"upsert":{"clk":clock,"inst:fill":cell},
            "incremental_state":true,"touched_add":["inst:fill"]}),
        json!({"replace_scope":"routing","upsert":{"new":route},"incremental_state":true}),
        json!({"base_checkpoint":0,"replace_scope":"routing","remove":["core"],
            "upsert":{"clk":clock,"new":route,"inst:fill":cell},"touched":["inst:fill"]}),
        json!({"remove":["inst:fill"],"incremental_state":true,"deleted_add":{"inst:fill":cell}}),
        json!({"touched":["inst:fill"],"deleted":{"inst:fill":cell},"restored":["inst:U1"]}),
    ];
    for (i, fields) in deltas.into_iter().enumerate() {
        let checkpoint = matches!(i, 0 | 3 | 5);
        let file = format!("frames/{i}.json");
        let mut frame = manifest["frames"][1].clone();
        frame["path"] = file.clone().into();
        frame["sequence"] = i.into();
        frame["elapsed_ns"] = i.into();
        frame["checkpoint"] = checkpoint.into();
        frame["encoding"] = match i {
            0 | 5 => "json+geometry_ref",
            3 => "json+base",
            _ => "json",
        }
        .into();
        if matches!(i, 0 | 5) {
            frame["geometry_ref"] = if i == 0 { "input" } else { "final" }.into();
            frame["state_domain"] = if i == 0 {
                "native_input"
            } else {
                "native_committed"
            }
            .into();
            frame["object_count"] = 10.into();
        }
        frames.push(frame);
        let mut delta = json!({"sequence":i,"base_revision":i as i64-1,"checkpoint":checkpoint,
            "base_checkpoint":null,"upsert":{},"remove":[],"translate":{}});
        delta
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        write(&attempt.join(file), &delta);
    }
    manifest["frames"] = frames.into();
    write(&path, &manifest);
    let record = Recording::open(&fixture.0, &path).unwrap();
    (fixture, path, record)
}

#[test]
fn hydrated_anchors_match_sequential_playback_at_every_seek() {
    let (fixture, path, record) = physical_recording();
    let mut sequential = Scene::default();
    let mut scenes = vec![];
    for i in 0..record.manifest.frames.len() {
        let delta = record.delta(i).unwrap();
        assert!(delta.base_checkpoint.is_none());
        if i == 3 {
            assert!(delta.replace_scope.is_none() && delta.remove.is_empty());
        }
        sequential.apply(delta).unwrap();
        scenes.push(sequential.clone());
    }
    assert_eq!(scenes[0].objects["die"].bbox, [1, 2, 7, 8]);
    assert!(scenes[0].objects.contains_key("core"));
    assert!(!scenes[1].objects.contains_key("core"));
    assert_eq!(
        scenes[1]
            .objects
            .values()
            .filter(|o| o.is_signal_routing())
            .count(),
        3
    );
    let mut expected = scenes[1].clone();
    let objects = Arc::make_mut(&mut expected.objects);
    objects.retain(|_, o| !matches!(o.kind.as_str(), "wire" | "via") || o.name != "data");
    objects.insert("new".into(), scenes[2].objects["new"].clone());
    for i in [2, 3] {
        expected.revision = Some(i);
        assert_eq!(scenes[i], expected);
        assert!(scenes[i].objects.contains_key("clk"));
        assert!(scenes[i].objects.values().any(|o| o.kind == "pdn"));
        assert!(scenes[i].objects.contains_key("inst:U1"));
    }
    assert_eq!(
        scenes[5].objects["die"].bbox,
        [2_000_000, 3_000_000, 7_000_000, 8_000_000]
    );
    assert!(!scenes[5].objects.contains_key("new"));
    assert_eq!(scenes[5].deleted, scenes[4].deleted);
    assert!(scenes[5].deleted.contains_key("inst:fill"));
    assert!(scenes[5].restored.contains("inst:U1"));
    assert_eq!(scenes[5].touched, scenes[1].touched);

    let mut random = Recording::open(&fixture.0, &path).unwrap();
    for i in [3, 5, 1, 4, 0, 2] {
        random.seek_frame(i).unwrap();
        assert_eq!(random.scene, scenes[i], "frame {i}");
    }
    assert!(Arc::ptr_eq(
        &random.delta(0).unwrap().upsert,
        random.input_scene.borrow().as_ref().unwrap()
    ));
}

#[test]
fn hydrated_clock_wires_and_vias_survive_both_routing_replacements() {
    use sha2::{Digest, Sha256};
    let (_fixture, _, mut record) = physical_recording();
    let connectivity = b"data\tclock\tinstance_pin\tU1\tA\tRAM\n";
    fs::write(
        record.root.join("input_geometry/connectivity"),
        connectivity,
    )
    .unwrap();
    let bundle = record.manifest.input_geometry.as_mut().unwrap();
    let fp = bundle.files.get_mut("connectivity").unwrap();
    fp.size = connectivity.len() as u64;
    fp.sha256 = format!("{:x}", Sha256::digest(connectivity));
    for index in [0, 2, 3] {
        record.seek_frame(index).unwrap();
        let shapes: Vec<_> = record
            .scene
            .objects
            .values()
            .filter(|o| o.name == "data")
            .collect();
        assert_eq!(shapes.len(), 3);
        assert!(shapes.iter().all(|o| o.attributes["net_kind"] == "clock"));
    }
}

#[test]
fn sampled_input_and_base_keep_the_same_canonical_keys_as_patches() {
    let (_fixture, _, mut record) = physical_recording();
    let policy = LargeFramePolicy::Sampled(crate::replay::large_frame::SampleConfig {
        skip_track_grid: true,
        strip_instance_pins: true,
        via_stride: 4,
        wire_stride: 2,
        route_patch_stride: 2,
    });
    record.policy.set(policy).unwrap();
    let initial = record.delta(0).unwrap();
    for ordinal in 0..2 {
        let id = format!("g:wire:8d7ce5df790d544f:{ordinal}");
        assert_eq!(
            initial.upsert.contains_key(&id),
            policy.keep_key("wire", &id)
        );
    }
    let patch = record.root.join("frames/1.json");
    let mut fields: Value = read(&patch).unwrap();
    fields["remove"] = json!([
        "core",
        "g:wire:8d7ce5df790d544f:0",
        "g:wire:8d7ce5df790d544f:1"
    ]);
    write(&patch, &fields);
    record.seek_frame(1).unwrap();
    assert!(record
        .scene
        .objects
        .keys()
        .all(|key| !key.starts_with("g:wire:")));
    record.seek_frame(2).unwrap();
    let mut expected = record.scene.clone();
    assert!(expected.objects.values().all(|o| o.name != "data"));
    expected.revision = Some(3);
    record.seek_frame(3).unwrap();
    assert_eq!(record.scene, expected);
    assert!(record.sampling_summary().sampled);
    assert_eq!(
        record.sampling_summary().kept_objects,
        record.scene.objects.len()
    );
}

#[test]
fn input_verification_is_independent_scoped_and_rejects_tampered_bytes() {
    let (_fixture, _, mut record) = physical_recording();
    let file = record.root.join("input_geometry/shapes");
    let mut bytes = fs::read(&file).unwrap();
    {
        let _guard = record.cache_verified_geometry();
        let final_path = record.final_geometry_path().unwrap().unwrap();
        let input_path = record.input_geometry_path().unwrap();
        assert_ne!(input_path, final_path);
        bytes[0] ^= 1;
        fs::write(file, bytes).unwrap();
        assert_eq!(record.input_geometry_path().unwrap(), input_path);
    }
    assert!(record
        .seek_frame(3)
        .unwrap_err()
        .to_string()
        .contains("checksum"));
    assert_eq!(record.scene, Scene::default());
    assert!(record.input_scene.borrow().is_none());
    record.seek_frame(5).unwrap();
}

#[test]
fn missing_input_count_requires_verified_geometry_before_decoding_a_patch() {
    let (_fixture, _, mut record) = physical_recording();
    record.manifest.frames[0].object_count = None;
    let path = record.root.join("input_geometry/shapes");
    let mut bytes = fs::read(&path).unwrap();
    bytes[0] ^= 1;
    fs::write(path, bytes).unwrap();
    assert!(record
        .delta(2)
        .unwrap_err()
        .to_string()
        .contains("checksum"));
    assert!(record.policy.get().is_none());
    assert!(record.frame_sampling.borrow().is_empty());
}

#[test]
fn rejects_invalid_geometry_references_on_open() {
    let (fixture, path, _) = physical_recording();
    let original: Value = read(&path).unwrap();
    for (pointer, value, error) in [
        ("/frames/0/geometry_ref", json!("other"), "Unknown"),
        ("/frames/5/checkpoint", json!(false), "checkpoint"),
        ("/frames/5/geometry_ref", json!("input"), "frame zero"),
        ("/input_geometry", Value::Null, "input_geometry"),
        ("/shared_geometry", Value::Null, "final geometry"),
        ("/frames/0/encoding", json!("json"), "encoding mismatch"),
        ("/frames/5/geometry_ref", Value::Null, "encoding mismatch"),
    ] {
        let mut manifest = original.clone();
        *manifest.pointer_mut(pointer).unwrap() = value;
        write(&path, &manifest);
        let err = Recording::open(&fixture.0, &path).err().unwrap();
        assert!(err.to_string().contains(error), "{pointer}: {err}");
    }
}

#[test]
fn sampled_envelopes_and_relative_checkpoints_cannot_hide_invalid_payloads() {
    let (_fixture, _, mut record) = physical_recording();
    record
        .policy
        .set(LargeFramePolicy::for_shared_shapes(1_000_000))
        .unwrap();
    for (i, key, value) in [
        (0, "remove", json!(["g:track_grid:0"])),
        (
            0,
            "upsert",
            json!({"g:track_grid:0":{"kind":"track_grid","bbox":[1,2,3,4]}}),
        ),
        (0, "translate", json!({"inst:a":[1,2]})),
        (0, "base_checkpoint", json!(0)),
        (0, "replace_scope", json!("routing")),
        (3, "replace_scope", json!("unknown")),
    ] {
        let file = record.root.join(format!("frames/{i}.json"));
        let original: Value = read(&file).unwrap();
        let mut invalid = original.clone();
        invalid[key] = value;
        write(&file, &invalid);
        assert!(record.delta(i).is_err(), "accepted {key}");
        write(&file, &original);
    }
    assert!(record.input_scene.borrow().is_none());
    record.manifest.frames[1].encoding = Some("json+other".into());
    assert!(record
        .delta(1)
        .unwrap_err()
        .to_string()
        .contains("Unsupported Replay frame encoding"));
}

#[test]
fn physical_metadata_uses_verified_final_die_without_scanning_frames() {
    let (_fixture, _, mut record) = physical_recording();
    record.seek_frame(0).unwrap();
    fs::remove_file(record.root.join("frames/1.json")).unwrap();
    let meta = Metadata::open(&record, &|| panic!("scanned a frame")).unwrap();
    assert_eq!((meta.origin, meta.divisor), ([2_000_000, 3_000_000], 5.0));
    assert_eq!(meta.layers["M1"].0, 7);
}

fn instanced_final(db: &chip_view_db::ChipViewDb) -> (tests::Fixture, PathBuf) {
    let (fixture, path, record) = physical_recording();
    let folder = record.root.join("final");
    fs::create_dir(&folder).unwrap();
    let source = db.snapshot().manifest().path.parent().unwrap();
    for file in source.read_dir().unwrap() {
        let file = file.unwrap();
        fs::copy(file.path(), folder.join(file.file_name())).unwrap();
    }
    let mut manifest: Value = read(&path).unwrap();
    manifest["shared_geometry"] = Value::Null;
    manifest["final_geometry"] = "final/geometry.manifest".into();
    manifest["frames"][5]["object_count"] = Value::Null;
    write(&path, &manifest);
    (fixture, path)
}

#[test]
fn instanced_final_selects_sampling_before_the_first_delta_or_anchor() {
    crate::v2_fixture::pair(|_, db| {
        assert_eq!(geometry::replay_object_count(&db.stats()), 14);
        let (fixture, path) = instanced_final(&db);
        // Grow the logical scene past the default cutoff without changing the
        // one flat shape, two instances or tiny Replay frame envelopes.
        fs::write(
            path.parent().unwrap().join("final/grids"),
            "track\t0\tx\t0\t1\t250000\t3\tM1\n",
        )
        .unwrap();
        let open = || Recording::open(&fixture.0, &path).unwrap();
        let mut sequential = open();
        let mut scenes = Vec::new();
        for i in 0..6 {
            sequential.seek_frame(i).unwrap();
            assert!(sequential.sampling_summary().sampled, "frame {i}");
            scenes.push(sequential.scene.clone());
        }
        assert_eq!(sequential.sampling_summary().skipped_track_grid, 250_000);
        assert!(!scenes[2].objects.contains_key("new"));
        let mut random = open();
        // Decode a patch first, before either anchor has been hydrated.
        assert!(!random.delta(2).unwrap().upsert.contains_key("new"));
        for i in [3, 5, 1, 4, 0, 2] {
            random.seek_frame(i).unwrap();
            assert_eq!(random.scene, scenes[i], "frame {i}");
        }
    });
}

#[test]
fn final_ref_hydrates_instanced_orientation_and_catalog_before_seek() {
    crate::v2_fixture::pair(|_, db| {
        let (fixture, path) = instanced_final(&db);
        let mut record = Recording::open(&fixture.0, &path).unwrap();
        let catalog = record.macro_io_catalog(&|| true).unwrap().unwrap();
        assert!(record.scene.revision.is_none());
        assert!(record.shared_scene.borrow().is_some());
        record.seek_frame(5).unwrap();
        for name in ["U1", "IO1"] {
            let object = &record.scene.objects[&format!("inst:{name}")];
            assert_eq!(object.orient, Some(Orientation::Name("R0".into())));
            assert_eq!(
                catalog.instances[name].snapshot_orient.as_deref(),
                Some("R0")
            );
        }
        assert_eq!(
            catalog
                .resolve_shapes(&record.scene.objects["inst:U1"])
                .unwrap()
                .count(),
            2
        );
    });
}
