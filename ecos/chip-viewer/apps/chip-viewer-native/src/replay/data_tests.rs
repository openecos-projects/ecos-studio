use super::*;
use serde_json::json;

pub(crate) struct Fixture(pub PathBuf);
impl Fixture {
    pub(crate) fn new() -> Self {
        use std::sync::atomic::{AtomicUsize, Ordering};

        static NEXT_ID: AtomicUsize = AtomicUsize::new(0);
        let root = loop {
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            let root =
                std::env::temp_dir().join(format!("ecos-replay-{}-{id}", std::process::id()));
            match std::fs::create_dir(&root) {
                Ok(()) => break root,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("creating replay fixture {}: {error}", root.display()),
            }
        };
        std::fs::create_dir_all(root.join("attempts/a/frames")).unwrap();
        let fixture = Self(root);
        fixture.write(
            "manifest.json",
            json!({"schema":SCHEMA,"status":"complete","attempt_id":"a"}),
        );
        let frames=(0..3).map(|i|json!({"sequence":i,"elapsed_ns":i*1_000_000_000u64,"phase":"sample","subflow":"run placement","state_domain":if i==2 {"native_committed"}else{"algorithm_state"},"path":format!("frames/{i}.json"),"checkpoint":i==0})).collect::<Vec<_>>();
        fixture.write("attempts/a/manifest.json",json!({"schema":SCHEMA,"status":"complete","attempt_id":"a","duration_ns":3_000_000_000u64,"frames":frames}));
        for i in 0..3 {
            fixture.write(&format!("attempts/a/frames/{i}.json"),json!({"sequence":i,"base_revision":i-1,"checkpoint":i==0,"upsert":{"inst:a":{"kind":"instance","bbox":[i*10,0,i*10+5,5]}},"remove":[],"touched":if i==0 {vec![]}else{vec!["inst:a"]}}));
        }
        fixture
    }
    pub(crate) fn write(&self, path: &str, value: serde_json::Value) {
        std::fs::write(self.0.join(path), serde_json::to_vec(&value).unwrap()).unwrap();
    }
    pub(crate) fn open(&self) -> Recording {
        Recording::open(&self.0, &self.0.join("attempts/a/manifest.json")).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn replay_json_rejects_oversized_and_non_file_inputs() {
    let fixture = Fixture::new();
    let path = fixture.0.join("large.json");
    std::fs::File::create(&path)
        .unwrap()
        .set_len(256 * 1024 * 1024 + 1)
        .unwrap();
    assert!(read::<serde_json::Value>(&path)
        .unwrap_err()
        .to_string()
        .contains("256 MiB"));
    assert!(read::<serde_json::Value>(&fixture.0)
        .unwrap_err()
        .to_string()
        .contains("regular file"));
}

#[test]
fn invalid_delta_index_returns_an_error() {
    let fixture = Fixture::new();
    assert!(fixture.open().delta(usize::MAX).is_err());
}

#[test]
fn referenced_checkpoint_restores_input_and_applies_removals_on_random_seek() {
    let fixture = Fixture::new();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    manifest["schema"] = json!(SCHEMA_V2);
    manifest["frames"][2]["checkpoint"] = json!(true);
    manifest["frames"][2]["encoding"] = json!("json+base");
    fixture.write("attempts/a/manifest.json", manifest);
    fixture.write(
        "attempts/a/frames/2.json",
        json!({
            "sequence":2,"base_revision":1,"checkpoint":true,"base_checkpoint":0,
            "upsert":{"inst:b":{"kind":"instance","bbox":[50,0,55,5]}},
            "remove":["inst:a"],"touched":["inst:a","inst:b"]
        }),
    );
    let mut recording = fixture.open();
    recording.seek_frame(2).unwrap();
    let final_scene = recording.scene.clone();
    assert_eq!(
        final_scene.objects.keys().collect::<Vec<_>>(),
        vec!["inst:b"]
    );
    recording.seek_frame(0).unwrap();
    assert!(recording.scene.objects.contains_key("inst:a"));
    recording.seek_frame(2).unwrap();
    assert_eq!(recording.scene, final_scene);
    assert!(recording.anchor.borrow().is_some());
}

#[test]
fn v2_explicit_gzip_encoding_and_translation_restore_exact_scene() {
    use std::io::Write;
    let fixture = Fixture::new();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    manifest["schema"] = json!(SCHEMA_V2);
    manifest["frames"][1]["encoding"] = json!("gzip+json");
    fixture.write("attempts/a/manifest.json", manifest);
    let delta = json!({"sequence":1,"base_revision":0,"checkpoint":false,
    "upsert":{},"translate":{"inst:a":[10,0]},"remove":[],"touched":["inst:a"]});
    let mut compressed = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    compressed
        .write_all(&serde_json::to_vec(&delta).unwrap())
        .unwrap();
    std::fs::write(
        fixture.0.join("attempts/a/frames/1.json"),
        compressed.finish().unwrap(),
    )
    .unwrap();
    let mut recording = fixture.open();
    recording.seek_frame(1).unwrap();
    assert_eq!(recording.scene.objects["inst:a"].bbox, [10, 0, 15, 5]);
    recording.seek_frame(2).unwrap();
    recording.seek_frame(1).unwrap();
    assert_eq!(recording.scene.objects["inst:a"].bbox, [10, 0, 15, 5]);
}

#[test]
fn random_seek_restores_positions_and_cumulative_highlights() {
    let fixture = Fixture::new();
    let mut recording = fixture.open();
    recording.seek_frame(0).unwrap();
    let first = recording.scene.clone();
    recording.seek_frame(2).unwrap();
    assert_eq!(recording.scene.objects["inst:a"].bbox, [20, 0, 25, 5]);
    recording.seek_frame(1).unwrap();
    assert_eq!(recording.scene.objects["inst:a"].bbox, [10, 0, 15, 5]);
    assert!(recording.scene.touched.contains("inst:a"));
    recording.seek_frame(0).unwrap();
    assert_eq!(recording.scene, first);
}

#[test]
fn rerun_and_missing_delta_are_not_silently_replayed() {
    let fixture = Fixture::new();
    let mut recording = fixture.open();
    recording.seek_frame(0).unwrap();
    let first = recording.scene.clone();
    std::fs::remove_file(fixture.0.join("attempts/a/frames/1.json")).unwrap();
    assert!(recording.seek_frame(2).is_err());
    assert_eq!(recording.scene, first);
    fixture.write(
        "manifest.json",
        json!({"status":"recording","attempt_id":"b"}),
    );
    assert!(recording
        .seek_frame(0)
        .unwrap_err()
        .to_string()
        .contains("invalidated"));
}

#[test]
fn frame_identity_distinguishes_samples_with_equal_timestamps() {
    let fixture = Fixture::new();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    for frame in manifest["frames"].as_array_mut().unwrap() {
        frame["elapsed_ns"] = json!(0);
    }
    fixture.write("attempts/a/manifest.json", manifest);
    let mut recording = fixture.open();
    recording.seek_frame(1).unwrap();
    assert_eq!(recording.scene.objects["inst:a"].bbox, [10, 0, 15, 5]);
    recording.seek_frame(0).unwrap();
    assert_eq!(recording.scene.objects["inst:a"].bbox, [0, 0, 5, 5]);
}

#[test]
fn legacy_clock_tree_reference_requires_this_attempts_fresh_snapshot() {
    let fixture = Fixture::new();
    let geometry = fixture.0.join("postFloorplan_ecc/output/geometry");
    let attempt = geometry.join("replay/attempts/a");
    std::fs::create_dir_all(&attempt).unwrap();
    std::fs::copy(
        fixture.0.join("manifest.json"),
        geometry.join("replay/manifest.json"),
    )
    .unwrap();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    manifest["started_at_unix_ns"] = json!(10_000_000_000u64);
    let manifest_path = attempt.join("manifest.json");
    std::fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();
    let snapshot = geometry.join("geometry.manifest");
    std::fs::write(&snapshot, "geometry fixture").unwrap();
    let set_modified = |path: &Path, seconds| {
        std::fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_times(
                std::fs::FileTimes::new()
                    .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(seconds)),
            )
            .unwrap();
    };
    set_modified(&manifest_path, 30);
    let recording = Recording::open(&fixture.0, &manifest_path).unwrap();
    set_modified(&snapshot, 20);
    assert_eq!(
        recording.clock_tree_path().unwrap(),
        Some(snapshot.canonicalize().unwrap())
    );
    set_modified(&snapshot, 5);
    assert_eq!(recording.clock_tree_path().unwrap(), None);
    set_modified(&snapshot, 35);
    assert_eq!(recording.clock_tree_path().unwrap(), None);
    let mut recording = recording;
    recording.manifest.started_at_unix_ns = None;
    set_modified(&snapshot, 20);
    assert_eq!(recording.clock_tree_path().unwrap(), None);
    let outside = Fixture::new();
    recording.manifest.clock_tree_manifest =
        Some(outside.0.join("manifest.json").display().to_string());
    assert!(recording
        .clock_tree_path()
        .unwrap_err()
        .to_string()
        .contains("escapes"));
}

#[test]
#[ignore = "set ECOS_REPLAY_TEST_WORKSPACE to a real workspace directory"]
fn real_workspace_lod_smoke() -> Result<()> {
    let workspace = PathBuf::from(std::env::var("ECOS_REPLAY_TEST_WORKSPACE")?);
    let flow: serde_json::Value = read(&workspace.join("home/flow.json"))?;
    for kind in [
        "postfloorplan",
        "placement",
        "routing",
        "filler",
        "lvs",
        "harden",
    ] {
        let step = flow["steps"]
            .as_array()
            .context("Missing flow steps")?
            .iter()
            .rev()
            .find(|row| {
                row["name"]
                    .as_str()
                    .is_some_and(|name| crate::step_name::kind(name) == kind)
            })
            .and_then(|row| row["directory"].as_str())
            .with_context(|| format!("Missing {kind} directory"))?;
        let replay = within(
            &workspace,
            &workspace.join(step).join("output/geometry/replay"),
        )?;
        let pointer: serde_json::Value = read(&replay.join("manifest.json"))?;
        let path = within(
            &replay,
            &replay.join(
                pointer["manifest"]
                    .as_str()
                    .context("Missing attempt manifest")?,
            ),
        )?;
        let mut recording = Recording::open(&workspace, &path)?;
        let last = recording.manifest.frames.len() - 1;
        for index in std::collections::BTreeSet::from([0, last / 2, last]) {
            let start = std::time::Instant::now();
            recording
                .seek_frame(index)
                .with_context(|| format!("{step} frame {index}"))?;
            let s = recording.sampling_summary();
            eprintln!(
                "{step} frame {index}: {} ms, {} / {} objects",
                start.elapsed().as_millis(),
                s.kept_objects,
                s.total_objects
            );
            assert!(
                recording.scene.objects.contains_key("die"),
                "{step} frame {index}"
            );
        }
    }
    Ok(())
}

#[test]
fn sampled_checkpoints_translations_and_removals_use_one_recording_predicate() {
    let fixture = Fixture::new();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    manifest["schema"] = SCHEMA_V2.into();
    manifest["frames"][2]["checkpoint"] = true.into();
    manifest["frames"][2]["encoding"] = "json+base".into();
    fixture.write("attempts/a/manifest.json", manifest);
    let mut objects = serde_json::Map::new();
    for kind in [
        "die",
        "core",
        "macro",
        "instance",
        "pdn",
        "pin",
        "row",
        "route_violation",
        "route_congestion",
    ] {
        objects.insert(kind.into(), json!({"kind":kind,"bbox":[0,0,1,1]}));
    }
    for kind in ["track_grid", "via", "wire", "route_patch"] {
        for i in 0..64 {
            objects.insert(
                format!("g:{kind}:{i}"),
                json!({"kind":kind,"bbox":[0,0,1,1]}),
            );
        }
    }
    fixture.write(
        "attempts/a/frames/0.json",
        json!({"sequence":0,"checkpoint":true,"base_revision":-1,"upsert":objects,"remove":[]}),
    );
    let mut record = fixture.open();
    let policy = LargeFramePolicy::for_shared_shapes(1_000_000);
    record.policy.set(policy).unwrap();
    record.seek_frame(0).unwrap();
    let initial = record.scene.clone();
    let summary = record.sampling_summary();
    assert_eq!(summary.skipped_track_grid, 64);
    for dropped in [
        summary.dropped_vias,
        summary.dropped_wires,
        summary.dropped_patches,
    ] {
        assert!((1..64).contains(&dropped));
    }
    for (key, obj) in &objects {
        let kind = obj["kind"].as_str().unwrap();
        assert_eq!(
            initial.objects.contains_key(key),
            policy.keep_key(kind, key)
        );
        if !key.starts_with("g:") {
            assert!(initial.objects.contains_key(key));
        }
    }
    let removals: Vec<_> = objects
        .keys()
        .filter(|k| k.starts_with("g:") && k.ends_with('0'))
        .collect();
    let repeat: serde_json::Map<_, _> = objects
        .iter()
        .filter(|(k, _)| k.starts_with("g:") && k.ends_with('1'))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    for index in [1, 2] {
        let mut delta = json!({"sequence":index,"checkpoint":index==2,"base_revision":index-1,"upsert":repeat,"remove":removals});
        if index == 2 {
            delta["base_checkpoint"] = 0.into();
        } else {
            delta["translate"] = json!({"instance":[3,5]});
        }
        fixture.write(&format!("attempts/a/frames/{index}.json"), delta);
    }
    record.seek_frame(1).unwrap();
    assert_eq!(record.scene.objects["instance"].bbox, [3, 5, 4, 6]);
    let expected_keys: Vec<_> = initial
        .objects
        .keys()
        .filter(|k| !removals.contains(k))
        .cloned()
        .collect();
    for index in [2, 0, 1, 2] {
        record.seek_frame(index).unwrap();
        if index == 0 {
            assert_eq!(record.scene, initial);
            continue;
        }
        assert_eq!(
            record.scene.objects.keys().cloned().collect::<Vec<_>>(),
            expected_keys
        );
        let summary = record.sampling_summary();
        assert_eq!(summary.kept_objects, expected_keys.len());
        assert!(summary.total_objects >= summary.kept_objects);
        assert!(summary.is_active());
    }
}

#[test]
fn recording_uses_frame_fingerprints_or_legacy_file_lengths() {
    use super::super::large_frame::MIB;
    use chipgeom_format::replay::Fingerprint;

    let f = Fixture::new();
    let root = f.0.join("attempts/a");
    let mut manifest: Manifest = read(&root.join("manifest.json")).unwrap();
    let size = 150 * MIB;
    std::fs::File::create(root.join(&manifest.frames[2].path))
        .unwrap()
        .set_len(size)
        .unwrap();
    assert_eq!(
        LargeFramePolicy::for_manifest(&root, &manifest),
        LargeFramePolicy::for_shared_shapes(15_000_000)
    );
    manifest.files.insert(
        manifest.frames[2].path.clone(),
        Fingerprint {
            size: 1,
            sha256: String::new(),
        },
    );
    manifest.files.insert(
        "analysis.json".into(),
        Fingerprint {
            size,
            sha256: String::new(),
        },
    );
    assert_eq!(
        LargeFramePolicy::for_manifest(&root, &manifest),
        LargeFramePolicy::Exact
    );
}

#[test]
#[ignore = "requires equivalent JSON and ERB1 recordings from the ECC publisher"]
fn python_binary_seek_parity() -> Result<()> {
    let root = PathBuf::from(std::env::var("ERB1_PARITY_ROOT")?);
    let open = |dir: &str| Recording::open(&root, &root.join(dir).join("attempts/a/manifest.json"));
    let mut json = open("json")?;
    let mut bin = open("bin")?;
    let count = json.manifest.frames.len();
    assert_eq!(count, bin.manifest.frames.len());
    for index in (0..count).chain((0..count).rev()) {
        json.seek_frame(index)?;
        bin.seek_frame(index)?;
        assert_eq!(json.scene, bin.scene, "frame {index}");
    }
    Ok(())
}

#[test]
#[ignore = "requires paired real HHL frame files"]
fn hhl_binary_decode_parity() -> Result<()> {
    use crate::replay::frame_decode::decode_frame;
    let root = PathBuf::from(std::env::var("ERB1_HHL_ROOT")?);
    for step in ["04_post_floorplan_ecc", "11_routing_ecc"] {
        let count = if step.starts_with("04") {
            1_962_911
        } else {
            6_164_345
        };
        for policy in [
            LargeFramePolicy::Exact,
            LargeFramePolicy::for_object_count(count),
        ] {
            let decode = |ext: &str, enc: &str| {
                let start = std::time::Instant::now();
                let result = decode_frame(&root.join(format!("{step}.{ext}.gz")), enc, &policy);
                eprintln!("{step} {enc} {policy:?} decode {:?}", start.elapsed());
                result
            };
            let (json, js) = decode("json", "gzip+json")?;
            let (bin, bs) = decode("bin", "gzip+bin")?;
            assert_eq!(js, bs);
            assert_eq!(js.total_objects, count);
            assert!(json.upsert.contains_key("die"));
            assert!(json.upsert == bin.upsert);
        }
    }
    Ok(())
}
