use chip_view_backend::BackendSession;
use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};

fn dump(path: &Path) -> Value {
    let result = Command::new(env!("CARGO_BIN_EXE_chip-viewer-native"))
        .env_remove("DISPLAY")
        .env_remove("WAYLAND_DISPLAY")
        .env_remove("WAYLAND_SOCKET")
        .arg("--eccdb")
        .arg(path)
        .arg("--dump-macro-geometry")
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(&result.stdout).unwrap()
}

#[test]
fn dumps_bundle_without_standard_cells() {
    assert_eq!(
        dump(Path::new("tests/fixtures/analysis/empty.edb")),
        json!({
            "inventory": [],
            "dbuPerMicron": 1000,
            "dieArea": {"lx": 0.0, "ly": 0.0, "hx": 5.0, "hy": 5.0},
            "coreArea": null,
        })
    );
}

#[test]
fn dumps_rotated_and_unplaced_macros_from_saved_domains() {
    let root = std::env::temp_dir().join(format!("cv-macro-geometry-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let def = root.join("macros.def");
    fs::write(
        &def,
        include_str!("fixtures/drag_macros.def")
            .replace("PLACED ( 3000 4000 ) N", "FIXED ( 3250 4000 ) W")
            .replace("PLACED ( 11000 8000 ) N", "UNPLACED"),
    )
    .unwrap();
    let session = BackendSession::open_lef_def(
        &["tests/fixtures/drag_macros.lef".into()],
        def.to_str().unwrap(),
    )
    .unwrap();
    let domains = root.join("domains");
    session
        .save_placement_snapshot(session.revision(), domains.to_str().unwrap())
        .unwrap();
    let geometry = dump(&domains.join("design.edb"));
    fs::remove_dir_all(root).unwrap();
    assert_eq!(
        geometry,
        json!({
            "inventory": [
                {"instance":"U0", "orientation":"R90", "width":2.0, "height":1.0, "x":3.25, "y":4.0, "placed":true},
                {"instance":"U1", "orientation":"R0", "width":2.0, "height":1.0, "x":0.0, "y":0.0, "placed":false},
            ],
            "dbuPerMicron": 1000,
            "dieArea": {"lx":0.0, "ly":0.0, "hx":20.0, "hy":14.0},
            "coreArea": null,
        })
    );
}
