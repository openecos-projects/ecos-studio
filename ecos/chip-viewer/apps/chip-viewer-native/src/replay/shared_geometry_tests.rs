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

#[test]
fn catalog_does_not_authorize_a_physical_open_even_in_the_same_scope() {
    let (_fixture, geometry, record) = shared_geometry_fixture();
    let nodes = geometry.join("nodes.bin");
    std::fs::write(&nodes, b"edit").unwrap();
    let _guard = record.cache_verified_geometry();
    let catalog = record.catalog_geometry().unwrap().unwrap();
    assert_eq!(
        catalog.path,
        geometry.join("geometry.manifest").canonicalize().unwrap()
    );
    assert!(catalog.assets.is_empty());
    assert!(record
        .final_geometry_path()
        .unwrap_err()
        .to_string()
        .contains("checksum"));
    std::fs::write(&nodes, b"data").unwrap();
    assert_eq!(record.final_geometry_path().unwrap(), Some(catalog.path));
}

#[test]
fn catalog_rejects_invalid_deferred_files_and_stale_attempts() {
    let (fixture, geometry, mut record) = shared_geometry_fixture();
    let check = |record: &Recording, message: &str| {
        let error = record.catalog_geometry().err().unwrap().to_string();
        assert!(error.contains(message), "{error}");
    };
    let nodes = geometry.join("nodes.bin");
    std::fs::write(&nodes, b"x").unwrap();
    check(&record, "size mismatch");
    std::fs::remove_file(&nodes).unwrap();
    std::fs::create_dir(&nodes).unwrap();
    check(&record, "regular file");
    std::fs::remove_dir(&nodes).unwrap();
    std::fs::write(&nodes, b"data").unwrap();
    record
        .manifest
        .shared_geometry
        .as_mut()
        .unwrap()
        .files
        .remove("nodes.bin");
    check(&record, "Unindexed");
    fixture.write(
        "step/output/geometry/replay/manifest.json",
        json!({"status":"recording","attempt_id":"b"}),
    );
    check(&record, "invalidated");
}

#[test]
fn catalog_checks_manifest_and_each_consumed_role_before_parsing() {
    for key in ["display.1", "layers", "drc"] {
        let (_fixture, geometry, mut record) = shared_geometry_fixture();
        let path = geometry.join("geometry.manifest");
        let mut bytes = std::fs::read(&path).unwrap();
        bytes.extend_from_slice(format!("{key}=asset.gdisplay\n").as_bytes());
        std::fs::write(&path, &bytes).unwrap();
        let files = &mut record.manifest.shared_geometry.as_mut().unwrap().files;
        files.insert(
            "geometry.manifest".into(),
            chipgeom_format::replay::Fingerprint {
                size: bytes.len() as u64,
                sha256: format!("{:x}", Sha256::digest(&bytes)),
            },
        );
        files.insert("asset.gdisplay".into(), files["nodes.bin"].clone());
        std::fs::write(geometry.join("asset.gdisplay"), b"edit").unwrap();
        let checksum_error = || {
            let error = record.catalog_geometry().err().unwrap().to_string();
            assert!(error.contains("checksum"), "{error}");
            error
        };
        assert!(checksum_error().ends_with("asset.gdisplay"));
        bytes[0] = 0;
        std::fs::write(&path, &bytes).unwrap();
        assert!(checksum_error().ends_with("geometry.manifest"));
    }
}
