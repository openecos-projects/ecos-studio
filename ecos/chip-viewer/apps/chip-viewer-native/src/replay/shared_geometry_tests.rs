use super::*;
use crate::replay::data::tests::Fixture;
use serde_json::json;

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
            "geometry.manifest":{"size":native.len()},
            "nodes.bin":{"size":4}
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
fn shared_geometry_rejects_changed_size_and_stale_attempts() {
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
    std::fs::write(geometry.join("nodes.bin"), b"edited").unwrap();
    assert!(record
        .final_geometry_path()
        .unwrap_err()
        .to_string()
        .contains("size mismatch"));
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
    std::fs::write(&nodes, b"edited").unwrap();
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
            .contains("size mismatch"));
    };
    checksum_error();

    let pointer = "step/output/geometry/replay/manifest.json";
    {
        let _verification = record.cache_verified_geometry();
        checksum_error();
        std::fs::write(&nodes, b"data").unwrap();
        assert_eq!(record.final_geometry_path().unwrap(), manifest);
        std::fs::write(&nodes, b"edited").unwrap();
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
    std::fs::write(geometry.join("clock.bin"), b"changed size of clock file").unwrap();
    let error = record.clock_tree().unwrap_err().to_string();
    assert!(error.contains("size mismatch"), "{error}");
}

#[test]
fn companion_clock_tree_tables_keep_archived_topology_and_reject_bad_owners() {
    let archived = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../crates/chipgeom-reader/testdata/clock_tree_gcd20_cts");
    let mut manifest = chipgeom_reader::GeometryManifest {
        clock_tree_schema_version: Some(chipgeom_format::CLOCK_TREE_SCHEMA_VERSION),
        clock_tree_meta: Some(archived.join("geometry.clock_tree.meta.bin")),
        clock_tree_nodes: Some(archived.join("geometry.clock_tree.nodes.bin")),
        clock_tree_edges: Some(archived.join("geometry.clock_tree.edges.bin")),
        clock_tree_timing: Some(archived.join("geometry.clock_tree.timing.bin")),
        clock_tree_strings: Some(archived.join("geometry.clock_tree.strings.bin")),
        owner_count: 33_150,
        ..Default::default()
    };
    let expected = chipgeom_reader::read_clock_tree(&manifest)
        .unwrap()
        .unwrap();
    let actual = read_companion_clock_tree(&manifest).unwrap().unwrap();
    assert_eq!(actual.roots, expected.roots);
    assert_eq!(actual.strings, expected.strings);
    assert_eq!(
        bytemuck::bytes_of(&actual.meta),
        bytemuck::bytes_of(&expected.meta)
    );
    let rows: [(&[u8], &[u8]); 4] = [
        (
            bytemuck::cast_slice(&actual.clocks),
            bytemuck::cast_slice(&expected.clocks),
        ),
        (
            bytemuck::cast_slice(&actual.nodes),
            bytemuck::cast_slice(&expected.nodes),
        ),
        (
            bytemuck::cast_slice(&actual.edges),
            bytemuck::cast_slice(&expected.edges),
        ),
        (
            bytemuck::cast_slice(&actual.timing),
            bytemuck::cast_slice(&expected.timing),
        ),
    ];
    for (actual, expected) in rows {
        assert_eq!(actual, expected);
    }
    let reference = crate::clock_tree::build_native_clock_view(&expected).unwrap();
    let native = crate::clock_tree::build_native_clock_view(&actual).unwrap();
    assert_eq!(native.clocks.len(), reference.clocks.len());
    for (native, reference) in native.clocks.iter().zip(&reference.clocks) {
        assert_eq!(native.roots, reference.roots);
        assert_eq!(native.children, reference.children);
        assert_eq!(native.parents, reference.parents);
        assert_eq!(native.depth, reference.depth);
        assert_eq!(native.stats, reference.stats);
        assert_eq!(native.summary, reference.summary);
        assert_eq!(native.issues, reference.issues);
        assert_eq!(native.diagnostics, reference.diagnostics);
        for node in 0..native.nodes.len() {
            assert_eq!(native.path_to(node), reference.path_to(node));
        }
    }
    let fixture = Fixture::new();
    for path in manifest.clock_tree_side_files() {
        std::fs::copy(path, fixture.0.join(path.file_name().unwrap())).unwrap();
    }
    for path in [
        &mut manifest.clock_tree_meta,
        &mut manifest.clock_tree_nodes,
        &mut manifest.clock_tree_edges,
        &mut manifest.clock_tree_timing,
        &mut manifest.clock_tree_strings,
    ] {
        *path = Some(fixture.0.join(path.as_ref().unwrap().file_name().unwrap()));
    }
    let nodes_path = manifest.clock_tree_nodes.as_ref().unwrap();
    let mut bytes = std::fs::read(nodes_path).unwrap();
    let offset = chipgeom_format::GEOMETRY_FILE_HEADER_SIZE
        + std::mem::offset_of!(chipgeom_format::ClockNodeRecord, owner_index);
    bytes[offset..offset + 4].copy_from_slice(&(manifest.owner_count as u32).to_le_bytes());
    std::fs::write(nodes_path, &bytes).unwrap();
    let Err(error) = read_companion_clock_tree(&manifest) else {
        panic!("accepted an out-of-range clock-tree node owner");
    };
    let error = error.to_string();
    assert!(error.contains("owner index"), "{error}");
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
        chipgeom_format::replay::Fingerprint { size: 1 },
    );
    assert_eq!(record.map_root().unwrap(), Some(folder.clone()));
    std::fs::write(&values, b"22").unwrap();
    assert!(record
        .map_root()
        .unwrap_err()
        .to_string()
        .contains("size mismatch"));
    std::fs::write(&values, b"1").unwrap();
    std::fs::write(folder.join("metadata.json"), b"{}").unwrap();
    assert!(record
        .map_root()
        .unwrap_err()
        .to_string()
        .contains("Unindexed"));
}

#[allow(dead_code)]
#[path = "../../../../crates/eccdb-reader/tests/support/viewer_bundle.rs"]
mod binary_fixture;

fn fingerprint(path: &Path) -> serde_json::Value {
    let bytes = std::fs::read(path).unwrap();
    json!({"size": bytes.len()})
}

#[test]
fn native_shared_checkpoint_reuses_frozen_geometry_and_applies_delta() {
    let Some(path) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_REPLAY_V3") else {
        eprintln!("skipped: ILVS v3 fixture path is not configured");
        return;
    };
    let (fixture, geometry, mut record) = shared_geometry_fixture();
    let snapshot = geometry.parent().unwrap().join("design.edb");
    std::fs::copy(path, &snapshot).unwrap();
    record.manifest.geometry_detail = Some("shared_geometry".into());
    record.manifest.shared_geometry = Some(
        serde_json::from_value(json!({
            "manifest": "design.edb", "clock_tree": false,
            "files": {"design.edb": fingerprint(&snapshot)}
        }))
        .unwrap(),
    );
    let frame_root = "step/output/geometry/replay/attempts/a";
    std::fs::create_dir_all(fixture.0.join(frame_root).join("frames")).unwrap();
    fixture.write(
        &format!("{frame_root}/frames/0.json"),
        json!({"sequence":0,"base_revision":-1,"checkpoint":true,"upsert":{},"remove":[]}),
    );
    record.seek_frame(0).unwrap();
    let objects = record.scene.objects.clone();
    assert_eq!(objects["die"].bbox, [0, 0, 4000, 1000]);
    assert_eq!(objects["inst:U0"].attributes["pins"]["A"]["net"], "IN");
    let wire = objects
        .iter()
        .find(|(_, object)| object.kind == "wire" && object.name == "MID")
        .map(|(key, _)| key.clone())
        .expect("MID wire in native scene");
    assert!(wire.starts_with("g:wire:"));
    fixture.write(
        &format!("{frame_root}/frames/1.json"),
        json!({"sequence":1,"base_revision":0,"checkpoint":false,"upsert":{},"remove":[wire]}),
    );
    record.seek_frame(1).unwrap();
    assert!(!record.scene.objects.contains_key(&wire));
    record.seek_frame(0).unwrap();
    assert!(std::sync::Arc::ptr_eq(&record.scene.objects, &objects));
}

#[test]
fn native_three_domain_replay_verifies_each_dependency_and_recovers_scene() {
    let (fixture, geometry, mut record) = shared_geometry_fixture();
    let inputs =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let session = chip_view_backend::BackendSession::open_lef_def(
        &[inputs.join("placed_pin.lef").to_str().unwrap().into()],
        inputs.join("bus_search.def").to_str().unwrap(),
    )
    .unwrap();
    let staged = geometry.join("staged");
    session
        .save_placement_snapshot(session.revision(), staged.to_str().unwrap())
        .unwrap();
    let output = geometry.parent().unwrap();
    let mut files = serde_json::Map::new();
    for name in ["tech.edb", "library.edb", "design.edb"] {
        let path = output.join(name);
        std::fs::rename(staged.join(name), &path).unwrap();
        files.insert(name.into(), fingerprint(&path));
    }
    let library = files.remove("library.edb").unwrap();
    record.manifest.geometry_detail = Some("shared_geometry".into());
    record.manifest.step = "drc".into();
    record.manifest.shared_geometry = Some(
        serde_json::from_value(json!({
            "manifest":"design.edb", "clock_tree":false, "files":files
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
            "library.edb".into(),
            serde_json::from_value(library).unwrap(),
        );

    let layout = record.frozen_layout().unwrap().unwrap();
    assert!(layout.units.is_some());
    assert!(layout.layers.contains_key("M1"));
    assert!(layout.die.is_some());
    let frame = "step/output/geometry/replay/attempts/a/frames/0.json";
    std::fs::create_dir_all(fixture.0.join(frame).parent().unwrap()).unwrap();
    fixture.write(
        frame,
        json!({"sequence":0,"base_revision":-1,"checkpoint":true,"upsert":{},"remove":[]}),
    );
    record.seek_frame(0).unwrap();
    assert!(record.scene.objects.contains_key("die"));
    crate::replay::geometry_analysis::append_embedded_drc(&record, &mut Default::default())
        .unwrap();
    std::fs::write(output.join("library.edb"), b"replaced").unwrap();
    assert!(record.final_geometry_path().is_err());
}

#[test]
fn native_shared_clock_tree_loads_with_legacy_false_flag() {
    let (_fixture, geometry, mut record) = shared_geometry_fixture();
    let snapshot = geometry.parent().unwrap().join("design.edb");
    std::fs::write(
        &snapshot,
        include_bytes!("../../tests/fixtures/analysis/top.edb"),
    )
    .unwrap();
    record.manifest.shared_geometry = Some(
        serde_json::from_value(json!({
            "manifest": "design.edb", "clock_tree": false,
            "files": {"design.edb": fingerprint(&snapshot)}
        }))
        .unwrap(),
    );
    let tree = record.clock_tree().unwrap().unwrap();
    assert_eq!(tree.nodes.len(), 2);
    assert!(tree.nodes.iter().any(|node| node.x == 360));
    std::fs::write(&snapshot, b"changed").unwrap();
    assert!(record
        .clock_tree()
        .unwrap_err()
        .to_string()
        .contains("size mismatch"));
}

#[test]
fn binary_shared_geometry_verifies_display_paths_and_loads_clock_pack() {
    let (fixture, geometry, mut record) = shared_geometry_fixture();
    let output = geometry.parent().unwrap();
    let snapshot = output.join("design.edb");
    std::fs::write(
        &snapshot,
        include_bytes!("../../tests/fixtures/analysis/top.edb"),
    )
    .unwrap();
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
    let sidecar = chipgeom_reader::read_display_manifest(&snapshot)
        .unwrap()
        .unwrap();
    assert_eq!(sidecar.paths, [display.clone()]);
    let layout = record.frozen_layout().unwrap().unwrap();
    assert_eq!(layout.die, Some([0, 0, 5000, 5000]));
    assert!(record
        .clock_tree()
        .unwrap()
        .unwrap()
        .nodes
        .iter()
        .any(|node| node.x == 360));
    record.manifest.step = "drc".into();
    let analysis = crate::replay::analysis_data::load(&record).unwrap();
    assert_eq!(analysis.views[0].items.len(), 1);
    assert_eq!(analysis.views[0].items[0].details["layer"], "m1");
    assert_eq!(analysis.views[0].items[0].label, "top");
    assert_eq!(analysis.views[0].items[0].nets, ["clk"]);
    assert_eq!(analysis.views[0].items[0].bboxes, [[20, 30, 60, 90]]);
    assert_eq!(analysis.views[0].items[0].details["required_size"], 20);
    std::fs::write(&display, b"changed display asset!").unwrap();
    assert!(record
        .final_geometry_path()
        .unwrap_err()
        .to_string()
        .contains("size mismatch"));
    drop(fixture);
}

#[test]
fn drc_timeline_and_completed_frame_choose_the_same_frozen_source() {
    use chipgeom_format::display::{HEADER_SIZE, MAGIC, RECORDS, VERSION};
    let (fixture, geometry, mut record) = shared_geometry_fixture();
    let output = geometry.parent().unwrap();
    let snapshot = output.join("design.edb");
    std::fs::copy(
        binary_fixture::analysis_bundle(Some(2), 240).path(),
        &snapshot,
    )
    .unwrap();
    let sidecar = output.join("display.manifest");
    std::fs::write(&sidecar, "dbu_per_micron=1000\ndisplay.0000=drc.gdisplay\n").unwrap();
    let display = output.join("drc.gdisplay");
    let metadata = br#"{"key":"drc","kind":"drc","label":"Frozen display"}"#;
    let row = rmp_serde::to_vec_named(&json!({
        "type":"Display spacing","layer":"MET1","net":"top",
        "llx":10,"lly":20,"urx":40,"ury":50
    }))
    .unwrap();
    let mut bytes = MAGIC.to_vec();
    for field in [VERSION, RECORDS, metadata.len() as u32, 0] {
        bytes.extend(field.to_le_bytes());
    }
    bytes.extend(1_u64.to_le_bytes());
    bytes.extend(((HEADER_SIZE + metadata.len() + row.len()) as u64).to_le_bytes());
    bytes.extend(metadata);
    bytes.extend(&row);
    bytes.extend(0_u64.to_le_bytes());
    bytes.extend((row.len() as u64).to_le_bytes());
    std::fs::write(&display, bytes).unwrap();
    record.manifest.shared_geometry = Some(
        serde_json::from_value(json!({
            "manifest":"design.edb","clock_tree":false,"files":{
                "design.edb": fingerprint(&snapshot),
                "display.manifest": fingerprint(&sidecar),
                "drc.gdisplay": fingerprint(&display)
            }
        }))
        .unwrap(),
    );
    record.manifest.step = "drc".into();
    record.manifest.analysis = Some("index.json".into());
    fixture.write(
        "step/output/geometry/replay/attempts/a/index.json",
        json!({
            "schema":"ecos.replay.analysis.v2","geometry_display":true,"views":[]
        }),
    );

    use crate::replay::analysis_data::{catalog, load};
    let data = load(&record).unwrap();
    let clips = catalog(&record).unwrap();
    assert_eq!(data.views.len(), 1);
    assert_eq!(data.views[0].items[0].label, "Display spacing");
    assert_eq!(
        clips
            .iter()
            .map(|clip| (clip.label.as_str(), clip.items))
            .collect::<Vec<_>>(),
        [("Frozen display", 1)]
    );
    let mut analysis = crate::replay::analysis::ReplayAnalysis::open(&record);
    analysis.select_clip(&clips[0], None, 0.0);
    assert_eq!(
        analysis.selected_description(),
        Some(("drc", "Frozen display"))
    );

    // A statistics-only explicit view can use the embedded locations.
    let mut empty_display = MAGIC.to_vec();
    for field in [VERSION, RECORDS, metadata.len() as u32, 0] {
        empty_display.extend(field.to_le_bytes());
    }
    empty_display.extend(0_u64.to_le_bytes());
    empty_display.extend(((HEADER_SIZE + metadata.len()) as u64).to_le_bytes());
    empty_display.extend(metadata);
    empty_display.extend(0_u64.to_le_bytes());
    std::fs::write(&display, empty_display).unwrap();
    record
        .manifest
        .shared_geometry
        .as_mut()
        .unwrap()
        .files
        .insert(
            "drc.gdisplay".into(),
            serde_json::from_value(fingerprint(&display)).unwrap(),
        );
    let data = load(&record).unwrap();
    let clips = catalog(&record).unwrap();
    assert_eq!(data.views.len(), 1);
    assert_eq!(data.views[0].items[0].label, "spacing");
    assert_eq!(clips.len(), 1);
    assert_eq!(
        (clips[0].label.as_str(), clips[0].items),
        ("DRC violations", 1)
    );
}

#[test]
fn binary_embedded_drc_preserves_explicit_source_and_step_boundaries() {
    use chipgeom_format::replay_analysis::{Analysis, Item, View};

    let (_fixture, geometry, mut record) = shared_geometry_fixture();
    let snapshot = geometry.parent().unwrap().join("design.edb");
    let bundle = binary_fixture::analysis_bundle(Some(2), 240);
    std::fs::copy(bundle.path(), &snapshot).unwrap();
    let malformed = binary_fixture::analysis_bundle(Some(u32::MAX), 240);
    let error = chip_view_backend::read_replay_drc(malformed.path().to_str().unwrap())
        .err()
        .expect("invalid DRC type symbol should fail");
    assert!(error.what().contains("replay DRC table index"));
    record.manifest.shared_geometry = Some(
        serde_json::from_value(json!({
            "manifest": "design.edb", "clock_tree": false,
            "files": {"design.edb": fingerprint(&snapshot)}
        }))
        .unwrap(),
    );
    record.manifest.step = "drc".into();

    let mut data = Analysis::default();
    assert_eq!(
        crate::replay::analysis_data::catalog(&record).unwrap()[0].items,
        1
    );
    crate::replay::geometry_analysis::append_embedded_drc(&record, &mut data).unwrap();
    assert_eq!(data.views.len(), 1);
    assert_eq!(data.views[0].items[0].label, "spacing");
    assert_eq!(data.views[0].items[0].nets, ["top"]);

    data.views[0].items[0] = Item {
        label: "explicit report".into(),
        ..Default::default()
    };
    crate::replay::geometry_analysis::append_embedded_drc(&record, &mut data).unwrap();
    assert_eq!(data.views[0].items[0].label, "explicit report");

    data.views[0].items.clear();
    crate::replay::geometry_analysis::append_embedded_drc(&record, &mut data).unwrap();
    assert_eq!(data.views.len(), 1);
    assert_eq!(data.views[0].items[0].label, "spacing");

    record.manifest.step = "harden".into();
    let mut later = Analysis::default();
    crate::replay::geometry_analysis::append_embedded_drc(&record, &mut later).unwrap();
    assert!(later.views.is_empty());

    record.manifest.step = "drc".into();
    let empty = binary_fixture::analysis_bundle(None, 240);
    std::fs::copy(empty.path(), &snapshot).unwrap();
    record
        .manifest
        .shared_geometry
        .as_mut()
        .unwrap()
        .files
        .insert(
            "design.edb".into(),
            serde_json::from_value(fingerprint(&snapshot)).unwrap(),
        );
    let mut no_violations = Analysis::default();
    assert_eq!(
        crate::replay::analysis_data::catalog(&record).unwrap()[0].items,
        0
    );
    crate::replay::geometry_analysis::append_embedded_drc(&record, &mut no_violations).unwrap();
    assert_eq!(no_violations.views.len(), 1);
    assert!(no_violations.views[0].items.is_empty());
    assert_eq!(no_violations.views[0].summary["reported_violations"], 0);

    no_violations.views[0] = View {
        label: "explicit empty report".into(),
        kind: "drc".into(),
        basis: "final".into(),
        unit: String::new(),
        items: Vec::new(),
        summary: serde_json::Value::Null,
    };
    crate::replay::geometry_analysis::append_embedded_drc(&record, &mut no_violations).unwrap();
    assert_eq!(no_violations.views.len(), 1);
    assert_eq!(no_violations.views[0].label, "explicit empty report");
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
        snapshots += 1;
        let metadata = crate::replay::scene3d::Metadata::open(&record, &|| true).unwrap();
        let authority = record.native_snapshot(&snapshot).unwrap();
        let expected_units = authority.replay_layout_metadata().unwrap().dbu_per_micron;
        assert_eq!(metadata.units, Some(expected_units));
        assert!(!metadata.layers.is_empty());
        let assets = crate::geometry_maps::frozen_assets(&snapshot).unwrap();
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
                        crate::geometry_maps::load_records(path, &snapshot, None)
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
                        crate::geometry_maps::load_records(path, &snapshot, None)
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
