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
fn v2_native_reader_restores_binary_checkpoints_with_and_without_an_anchor() {
    use std::io::Write;
    // ERB1 checkpoint 2, revision 1, no objects. Only a +base frame inherits inst:a.
    for encoding in ["bin", "gzip+bin", "bin+base", "gzip+bin+base"] {
        let fixture = Fixture::new();
        let mut manifest: serde_json::Value =
            read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
        manifest["schema"] = json!(SCHEMA_V2);
        manifest["frames"][2]["checkpoint"] = json!(true);
        manifest["frames"][2]["encoding"] = json!(encoding);
        let anchored = encoding.ends_with("+base");
        fixture.write("attempts/a/manifest.json", manifest.clone());
        let mut bytes = b"ERB1\x01\x00".to_vec();
        bytes.extend(if anchored { 3u16 } else { 1u16 }.to_le_bytes());
        bytes.extend(2u32.to_le_bytes());
        bytes.extend(1i64.to_le_bytes());
        bytes.extend([0; 8]); // anchor index and upsert count
        bytes.extend(1u32.to_le_bytes()); // string table with only the empty entry
        bytes.extend([0; 4 + 4 + 28]); // empty entry, grids, and remaining change lists
        if encoding.starts_with("gzip+") {
            let mut writer = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
            writer.write_all(&bytes).unwrap();
            bytes = writer.finish().unwrap();
        }
        std::fs::write(fixture.0.join("attempts/a/frames/2.json"), bytes).unwrap();
        let mut recording = fixture.open();
        recording.seek_frame(2).unwrap();
        assert_eq!(recording.scene.objects.contains_key("inst:a"), anchored);

        if let Some(plain) = encoding.strip_suffix("+base") {
            manifest["frames"][2]["encoding"] = json!(plain);
            fixture.write("attempts/a/manifest.json", manifest);
            assert!(fixture
                .open()
                .delta(2)
                .unwrap_err()
                .to_string()
                .contains("Checkpoint base/encoding mismatch"));
        }
    }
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
    let path = fixture.0.join("attempts/a/frames/1.json");
    let mut bytes = compressed.finish().unwrap();
    let trailer_crc = bytes.len() - 8;
    bytes[trailer_crc] ^= 1;
    std::fs::write(&path, bytes).unwrap();
    let mut recording = fixture.open();
    recording.seek_frame(1).unwrap();
    assert_eq!(recording.scene.objects["inst:a"].bbox, [10, 0, 15, 5]);
    recording.seek_frame(2).unwrap();
    recording.seek_frame(1).unwrap();
    assert_eq!(recording.scene.objects["inst:a"].bbox, [10, 0, 15, 5]);

    let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
    file.set_len(file.metadata().unwrap().len() - 4).unwrap();
    let mut recording = fixture.open();
    recording.seek_frame(0).unwrap();
    let first = recording.scene.clone();
    assert!(format!("{:#}", recording.seek_frame(1).unwrap_err()).contains("Replay gzip frame"));
    assert_eq!(recording.scene, first);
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
fn replay_seek_discards_the_completed_scene_if_the_request_or_attempt_changes() {
    let fixture = Fixture::new();
    let mut recording = fixture.open();
    recording.seek_frame(0).unwrap();
    let first = recording.scene.clone();
    let checks = std::cell::Cell::new(0);
    let error = recording
        .seek_frame_if(1, || {
            checks.set(checks.get() + 1);
            checks.get() == 1
        })
        .unwrap_err();
    assert!(error.to_string().contains("superseded"));
    assert_eq!(recording.scene, first);

    let error = recording
        .seek_frame_if(1, || {
            fixture.write(
                "manifest.json",
                json!({"status":"recording","attempt_id":"b"}),
            );
            true
        })
        .unwrap_err();
    assert!(error.to_string().contains("invalidated"));
    assert_eq!(recording.scene, first);
}

#[test]
fn replay_ignores_legacy_attempt_checksum() {
    let fixture = Fixture::new();
    fixture.write(
        "manifest.json",
        json!({
            "status":"complete","attempt_id":"a","manifest_sha256":""
        }),
    );
    let path = fixture.0.join("attempts/a/manifest.json");
    assert!(Recording::open(&fixture.0, &path).is_ok());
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
fn replay_native_delta_reconstructs_pins_and_rejects_late_failure() {
    let fixture = Fixture::new();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    manifest["frames"][1]["elapsed_ns"] = json!(0);
    fixture.write("attempts/a/manifest.json", manifest);
    fixture.write(
        "attempts/a/frames/0.json",
        json!({"sequence":0,"base_revision":-1,"checkpoint":true,"remove":[],
            "upsert":{"a":{"kind":"instance","bbox":[1,2,4,6],
                "pins":{"A":{"position":[2,3],"net":"signal"}}},
                "z":{"kind":"instance","bbox":[0,0,1,1],
                "pins":{"X":{"position":[i64::MAX,0]}}}}}),
    );
    fixture.write(
        "attempts/a/frames/1.json",
        json!({"sequence":1,"base_revision":0,"checkpoint":false,"remove":[],
            "upsert":{},"translate":{"a":[10,-2]},"incremental_state":true,"touched_add":["a"]}),
    );
    fixture.write(
        "attempts/a/frames/2.json",
        json!({"sequence":2,"base_revision":1,"checkpoint":false,"remove":[],
            "upsert":{},"translate":{"a":[1,1],"z":[1,1]}}),
    );

    let mut recording = fixture.open();
    recording.seek_frame(1).unwrap();
    let first = recording.scene.clone();
    assert_eq!(first.objects["a"].bbox, [11, 0, 14, 4]);
    assert_eq!(
        first.objects["a"].attributes["pins"]["A"],
        json!({
            "position":[12,1], "net":"signal"
        })
    );
    assert!(first.touched.contains("a"));
    let error = recording.seek_frame(2).unwrap_err();
    assert_eq!(error.to_string(), "Pin translation overflow");
    assert_eq!(recording.scene, first);
    recording.seek_frame(0).unwrap();
    recording.seek_frame(1).unwrap();
    assert_eq!(recording.scene, first);
}
