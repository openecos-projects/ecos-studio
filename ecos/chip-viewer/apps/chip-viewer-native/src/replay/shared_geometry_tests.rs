use super::*;
use crate::replay::data::tests::Fixture;
use serde_json::json;
use sha2::{Digest, Sha256};

fn shared_geometry_fixture() -> (Fixture, PathBuf, Recording) {
    let fixture = Fixture::new();
    let geometry = fixture.0.join("step/output/geometry");
    let attempt = geometry.join("replay/attempts/a");
    std::fs::create_dir_all(&attempt).unwrap();
    let native = b"schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\nmeta=nodes.bin\nshapes=nodes.bin\nowners=nodes.bin\npayload=nodes.bin\nnames=nodes.bin\nname_index=nodes.bin\nsidmap=nodes.bin\nview=nodes.bin\n";
    std::fs::write(geometry.join("nodes.bin"), b"data").unwrap();
    std::fs::write(geometry.join("geometry.manifest"), native).unwrap();
    let mut manifest: serde_json::Value =
        read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
    manifest["shared_geometry"] = json!({
        "manifest":"geometry.manifest","clock_tree":false,"files":{
            "geometry.manifest":{"size":native.len(),"sha256":format!("{:x}",Sha256::digest(native))},
            "nodes.bin":{"size":4,"sha256":format!("{:x}",Sha256::digest(b"data"))}
        }
    });
    fixture.write(
        "step/output/geometry/replay/attempts/a/manifest.json",
        manifest,
    );
    fixture.write(
        "step/output/geometry/replay/manifest.json",
        json!({"status":"complete","attempt_id":"a"}),
    );
    let record = Recording::open(&fixture.0, &attempt.join("manifest.json")).unwrap();
    (fixture, geometry, record)
}

#[test]
fn shared_geometry_rejects_changed_content_and_stale_attempts() {
    let (fixture, geometry, mut record) = shared_geometry_fixture();
    assert_eq!(
        record.final_geometry_path().unwrap(),
        Some(geometry.join("geometry.manifest").canonicalize().unwrap())
    );
    assert!(record.clock_tree().unwrap().is_none());
    let saved = record
        .manifest
        .shared_geometry
        .as_mut()
        .unwrap()
        .files
        .remove("nodes.bin")
        .unwrap();
    assert!(record
        .final_geometry_path()
        .unwrap_err()
        .to_string()
        .contains("Unindexed"));
    record
        .manifest
        .shared_geometry
        .as_mut()
        .unwrap()
        .files
        .insert("nodes.bin".into(), saved);
    std::fs::write(geometry.join("nodes.bin"), b"edit").unwrap();
    assert!(record
        .final_geometry_path()
        .unwrap_err()
        .to_string()
        .contains("checksum"));
    fixture.write(
        "step/output/geometry/replay/manifest.json",
        json!({"status":"recording","attempt_id":"b"}),
    );
    assert!(record
        .final_geometry_path()
        .unwrap_err()
        .to_string()
        .contains("invalidated"));
}

#[test]
fn shared_geometry_verification_is_scoped_to_one_load() {
    let (fixture, geometry, record) = shared_geometry_fixture();
    let manifest = Some(geometry.join("geometry.manifest").canonicalize().unwrap());
    let nodes = geometry.join("nodes.bin");
    let modified = nodes.metadata().unwrap().modified().unwrap();
    assert_eq!(record.final_geometry_path().unwrap(), manifest);
    std::fs::write(&nodes, b"edit").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&nodes)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    let checksum_error = || {
        assert!(record
            .final_geometry_path()
            .unwrap_err()
            .to_string()
            .contains("checksum"));
    };
    checksum_error();

    let pointer = "step/output/geometry/replay/manifest.json";
    {
        let _verification = record.cache_verified_geometry();
        checksum_error();
        std::fs::write(&nodes, b"data").unwrap();
        assert_eq!(record.final_geometry_path().unwrap(), manifest);
        std::fs::write(&nodes, b"edit").unwrap();
        assert_eq!(record.final_geometry_path().unwrap(), manifest);
        fixture.write(pointer, json!({"status":"recording","attempt_id":"b"}));
        assert!(record
            .final_geometry_path()
            .unwrap_err()
            .to_string()
            .contains("invalidated"));
    }
    fixture.write(pointer, json!({"status":"complete","attempt_id":"a"}));
    checksum_error();
}

#[test]
fn shared_scene_is_required_when_building_without_summaries() {
    let f = Fixture::new();
    let mut record = f.open();
    record.manifest.geometry_detail = Some("shared_geometry".into());
    record.manifest.frames[0].path = "frames/0.json".into();
    f.write(
        "attempts/a/frames/0.json",
        json!({"sequence":0,"base_revision":-1,"checkpoint":true,"upsert":{},"remove":[]}),
    );
    assert!(crate::replay::plan::StepPlan::build(&record, 0)
        .err()
        .unwrap()
        .to_string()
        .contains("Missing shared geometry"));
    assert!(record
        .seek_frame(0)
        .unwrap_err()
        .to_string()
        .contains("Missing shared geometry"));
    assert!(record.scene.revision.is_none());
}

#[test]
fn shared_clock_tree_verifies_clock_files_without_reading_shape_buffers() {
    let (_fixture, geometry, mut record) = shared_geometry_fixture();
    let clock = b"broken clock file";
    std::fs::write(geometry.join("clock.bin"), clock).unwrap();
    let manifest_path = geometry.join("geometry.manifest");
    let mut manifest = std::fs::read_to_string(&manifest_path).unwrap();
    manifest.push_str(&format!(
        "clock_tree_schema_version={}\n",
        chipgeom_format::CLOCK_TREE_SCHEMA_VERSION
    ));
    for side in ["meta", "nodes", "edges", "timing", "strings"] {
        manifest.push_str(&format!("clock_tree_{side}=clock.bin\n"));
    }
    std::fs::write(&manifest_path, &manifest).unwrap();
    let fingerprint = |bytes: &[u8]| chipgeom_format::replay::Fingerprint {
        size: bytes.len() as u64,
        sha256: format!("{:x}", Sha256::digest(bytes)),
    };
    let shared = record.manifest.shared_geometry.as_mut().unwrap();
    shared.clock_tree = true;
    shared
        .files
        .insert("geometry.manifest".into(), fingerprint(manifest.as_bytes()));
    shared.files.insert("clock.bin".into(), fingerprint(clock));

    std::fs::remove_file(geometry.join("nodes.bin")).unwrap();
    let error = record.clock_tree().unwrap_err().to_string();
    assert!(error.contains("clock.bin"), "{error}");
    std::fs::write(geometry.join("clock.bin"), b"changed clockfile").unwrap();
    let error = record.clock_tree().unwrap_err().to_string();
    assert!(error.contains("checksum"), "{error}");
}

#[test]
fn shallow_attempt_cannot_use_an_external_pointer() {
    let (fixture, geometry, record) = shared_geometry_fixture();
    let workspace = geometry.join("replay/attempts");
    let path = workspace.join("a/manifest.json");
    assert!(path.is_file());
    assert!(record.current_pointer().is_file());
    let error = Recording::open(&workspace, &path).err().unwrap();
    assert!(error.to_string().contains("escapes its root"));
    drop(fixture);
}

#[test]
fn shared_geometry_cannot_resolve_above_workspace() {
    let (_fixture, geometry, _) = shared_geometry_fixture();
    let workspace = geometry.join("replay");
    let record = Recording::open(&workspace, &workspace.join("attempts/a/manifest.json")).unwrap();
    assert!(geometry.join("geometry.manifest").is_file());
    assert_eq!(
        record.final_geometry_path().unwrap_err().to_string(),
        "Invalid shared geometry root"
    );
}

#[test]
fn indexed_frozen_geometry_checks_every_side_file() {
    let (fixture, geometry, mut record) = shared_geometry_fixture();
    let source = geometry.join("geometry.manifest");
    let native = std::fs::read(source).unwrap();
    std::fs::write(record.root.join("geometry.manifest"), &native).unwrap();
    std::fs::copy(geometry.join("nodes.bin"), record.root.join("nodes.bin")).unwrap();
    let shared = record.manifest.shared_geometry.take().unwrap();
    record.manifest.files.insert(
        "./geometry.manifest".into(),
        shared.files["geometry.manifest"].clone(),
    );
    record.manifest.final_geometry = Some("geometry.manifest".into());
    record.manifest.frozen_clock_tree = Some("geometry.manifest".into());
    for result in [record.final_geometry_path(), record.clock_tree_path()] {
        assert!(result
            .unwrap_err()
            .to_string()
            .contains("Unindexed Replay asset: nodes.bin"));
    }
    record.manifest.files.extend(shared.files);
    assert_eq!(
        record.final_geometry_path().unwrap(),
        record.clock_tree_path().unwrap()
    );
    drop(fixture);
}

#[test]
fn maps_check_curdir_index_entries_and_unindexed_files() {
    let fixture = Fixture::new();
    let mut record = fixture.open();
    let folder = record.root.join("maps");
    std::fs::create_dir(&folder).unwrap();
    let values = folder.join("values.csv");
    std::fs::write(&values, b"1").unwrap();
    record.manifest.maps = Some("maps".into());
    record.manifest.files.insert(
        "./maps/values.csv".into(),
        chipgeom_format::replay::Fingerprint {
            size: 1,
            sha256: format!("{:x}", Sha256::digest(b"1")),
        },
    );
    assert_eq!(record.map_root().unwrap(), Some(folder.clone()));
    std::fs::write(&values, b"2").unwrap();
    assert!(record
        .map_root()
        .unwrap_err()
        .to_string()
        .contains("checksum"));
    std::fs::write(&values, b"1").unwrap();
    std::fs::write(folder.join("metadata.json"), b"{}").unwrap();
    assert!(record
        .map_root()
        .unwrap_err()
        .to_string()
        .contains("Unindexed"));
}

#[allow(dead_code)]
#[path = "../../../../crates/chip-view-db/tests/support/bundle.rs"]
mod binary_fixture;

#[test]
fn rcx_map_reuses_live_database_with_unavailable_snapshot_path() {
    use chipgeom_format::display::{HEADER_SIZE, MAGIC, RECORDS, VERSION};

    let fixture = Fixture::new();
    let path = fixture.0.join("rcx.gdisplay");
    let metadata = br#"{"kind":"rcx","key":"test","label":"Capacitance"}"#;
    let record =
        rmp_serde::to_vec_named(&json!({"label":"top","nets":["top"],"value":1.5})).unwrap();
    let mut bytes = MAGIC.to_vec();
    for value in [VERSION, RECORDS, metadata.len() as u32, 0] {
        bytes.extend(value.to_le_bytes());
    }
    bytes.extend(1u64.to_le_bytes());
    bytes.extend(((HEADER_SIZE + metadata.len() + record.len()) as u64).to_le_bytes());
    bytes.extend(metadata);
    bytes.extend(&record);
    bytes.extend(0u64.to_le_bytes());
    bytes.extend((record.len() as u64).to_le_bytes());
    std::fs::write(&path, bytes).unwrap();

    let bundle = binary_fixture::owner_variants_bundle();
    let db = chip_view_db::ChipViewDb::open(bundle.path()).unwrap();
    let expected = crate::geometry_maps::load_records(&path, bundle.path(), None).unwrap();
    let missing_snapshot = fixture.0.join("missing.edb");
    assert!(crate::geometry_maps::load_records(&path, &missing_snapshot, None).is_err());
    let reused = crate::geometry_maps::load_records(&path, &missing_snapshot, Some(&db)).unwrap();
    assert_eq!((reused.rows(), reused.columns(), reused.max()), (3, 1, 1.5));
    assert_eq!(
        reused.cells().collect::<Vec<_>>(),
        expected.cells().collect::<Vec<_>>()
    );
}

fn fingerprint(path: &Path) -> serde_json::Value {
    let bytes = std::fs::read(path).unwrap();
    json!({"size": bytes.len(), "sha256": format!("{:x}", Sha256::digest(bytes))})
}

#[test]
fn binary_shared_geometry_verifies_display_paths_and_loads_clock_pack() {
    let (fixture, geometry, mut record) = shared_geometry_fixture();
    let output = geometry.parent().unwrap();
    let snapshot = output.join("design.edb");
    let bundle = binary_fixture::analysis_bundle(Some(1), 240);
    std::fs::copy(bundle.path(), &snapshot).unwrap();
    let sidecar = output.join("display.manifest");
    let display = output.join("map.gdisplay");
    std::fs::write(&sidecar, "dbu_per_micron=1000\ndisplay.0000=map.gdisplay\n").unwrap();
    std::fs::write(&display, b"indexed display asset").unwrap();
    record.manifest.shared_geometry = Some(
        serde_json::from_value(json!({
            "manifest": "design.edb",
            "clock_tree": true,
            "files": {
                "design.edb": fingerprint(&snapshot),
                "display.manifest": fingerprint(&sidecar)
            }
        }))
        .unwrap(),
    );

    assert!(record
        .final_geometry_path()
        .unwrap_err()
        .to_string()
        .contains("Unindexed"));
    record
        .manifest
        .shared_geometry
        .as_mut()
        .unwrap()
        .files
        .insert(
            "map.gdisplay".into(),
            serde_json::from_value(fingerprint(&display)).unwrap(),
        );
    assert_eq!(
        record.final_geometry_path().unwrap(),
        Some(snapshot.clone())
    );
    let db = chip_view_db::ChipViewDb::open(snapshot).unwrap();
    assert_eq!(db.display_paths(), &[display.clone()]);
    assert_eq!(db.read_die_bounds().unwrap().lx, -10);
    assert_eq!(record.clock_tree().unwrap().unwrap().nodes[0].x, 240);
    record.manifest.step = "drc".into();
    let analysis = crate::replay::analysis_data::load(&record).unwrap();
    assert_eq!(analysis.views[0].items.len(), 1);
    assert_eq!(analysis.views[0].items[0].details["layer"], "met1");
    std::fs::write(&display, b"changed display asset").unwrap();
    assert!(record
        .final_geometry_path()
        .unwrap_err()
        .to_string()
        .contains("checksum"));
    drop(fixture);
}

#[test]
#[ignore = "requires ECOS_BINARY_REPLAY_WORKSPACE with the completed GCD Replay flow"]
fn live_binary_replay_workspace() {
    let workspace = PathBuf::from(std::env::var_os("ECOS_BINARY_REPLAY_WORKSPACE").unwrap());
    let mut steps: Vec<_> = std::fs::read_dir(&workspace)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|step| step.join("output/geometry/replay/manifest.json").is_file())
        .collect();
    steps.sort();
    assert_eq!(steps.len(), 21);
    let mut snapshots = 0;
    for step in steps {
        let replay = step.join("output/geometry/replay");
        let pointer: serde_json::Value = read(&replay.join("manifest.json")).unwrap();
        let manifest = replay
            .join("attempts")
            .join(pointer["attempt_id"].as_str().unwrap())
            .join("manifest.json");
        let mut record = Recording::open(&workspace, &manifest).unwrap();
        let last = record.manifest.frames.len() - 1;
        record
            .seek_frame(last)
            .unwrap_or_else(|err| panic!("{}: {err:#}", step.display()));
        let verified = record.cache_verified_geometry();
        let Some(snapshot) = record.final_geometry_path().unwrap() else {
            println!(
                "{}: {} frames (report only)",
                record.manifest.step,
                last + 1
            );
            continue;
        };
        let db = chip_view_db::ChipViewDb::open(&snapshot).unwrap();
        snapshots += 1;
        let metadata = crate::replay::scene3d::Metadata::open(&record, &|| true).unwrap();
        assert_eq!(metadata.units, db.design_metadata().dbu_per_micron);
        assert!(!metadata.layers.is_empty());
        let assets = crate::geometry_maps::assets(&snapshot).unwrap();
        let analysis = crate::replay::analysis_data::load(&record)
            .unwrap_or_else(|err| panic!("{}: {err:#}", step.display()));
        let kinds: std::collections::BTreeSet<_> = analysis
            .views
            .iter()
            .map(|view| view.kind.as_str())
            .collect();
        if record.manifest.step == "emir" {
            assert_eq!(assets.len(), 16);
            assert!(kinds.contains("ir") && kinds.contains("em"));
            let loaded_maps = assets
                .iter()
                .filter(|(_, asset)| asset.metadata["kind"] == "ir")
                .count();
            assert!(loaded_maps > 0);
            for (path, asset) in &assets {
                match asset.metadata["kind"].as_str() {
                    Some("ir") => assert!(crate::geometry_maps::load(path).unwrap().max() > 0.0),
                    Some("em") => assert!(
                        crate::geometry_maps::load_records(path, &snapshot, Some(&db))
                            .unwrap()
                            .cells()
                            .count()
                            > 0
                    ),
                    _ => {}
                }
            }
        }
        if record.manifest.step == "rcx" {
            assert!(kinds.contains("rcx"));
            for (path, asset) in &assets {
                if asset.metadata["kind"] == "rcx" {
                    assert!(
                        crate::geometry_maps::load_records(path, &snapshot, Some(&db))
                            .unwrap()
                            .cells()
                            .count()
                            > 0
                    );
                }
            }
        }
        println!(
            "{}: {} frames, {} layers, {} display assets, analysis {kinds:?}",
            record.manifest.step,
            last + 1,
            metadata.layers.len(),
            assets.len()
        );
        drop(verified);
    }
    assert_eq!(snapshots, 20);
}
