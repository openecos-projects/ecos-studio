use chip_view_backend::BackendSession;
use std::collections::BTreeSet;

#[test]
fn declared_bus_members_follow_nested_bindings_and_use_native_geometry() {
    let Some(path) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_BUS_V3") else {
        eprintln!("set ECCDB_CHIPVIEWER_TEST_BUS_V3 from tests/fixtures/make_bus_snapshot.cpp");
        return;
    };
    let session = BackendSession::open_replay_snapshot(path.to_str().unwrap()).unwrap();
    let catalog = session.bus_catalog().unwrap();
    assert_eq!(
        catalog
            .iter()
            .map(|row| row.name.as_str())
            .collect::<Vec<_>>(),
        ["BUS", "FALLBACK", "u/DATA", "u/LOCAL", "v/DATA", "v/LOCAL"]
    );
    let root = &catalog[0];
    assert_eq!((root.left, root.right), (1, 0));
    assert_eq!(root.net_names, ["BUS[1]", "BUS[0]"]);
    assert_eq!(root.pin_names, ["INPUT[1]", "INPUT[0]"]);
    assert!(catalog[1].net_names.is_empty());
    assert_eq!(catalog[2].net_names, ["BUS[0]", "BUS[1]"]);
    assert_eq!(catalog[3].net_names, ["u/LOCAL[0]"]);
    assert_eq!(catalog[4].net_names, ["BUS[1]", "other"]);
    assert_eq!(catalog[5].net_names, ["v/LOCAL[0]"]);

    let search = |query: &str, limit| {
        session
            .search_buses(limit, &|name| name == query, &|| true)
            .unwrap()
    };
    let (root_ids, truncated) = search("BUS", 100);
    assert!(!truncated);
    assert_eq!(root_ids.len(), 6);
    let details = root_ids
        .iter()
        .map(|&id| session.entity_detail(id))
        .collect::<Vec<_>>();
    assert!(details.iter().all(|row| row.found));
    assert!(details.iter().any(|row| row.owner_name == "INPUT[0]"));
    assert!(details.iter().any(|row| row.owner_name == "INPUT[1]"));
    let (child_ids, truncated) = search("u/DATA", 100);
    assert!(!truncated);
    assert_eq!(child_ids.len(), 4);
    assert!(child_ids.iter().all(|id| root_ids.contains(id)));
    assert!(child_ids
        .iter()
        .any(|&id| session.entity_detail(id).kind == 2));
    let (local_ids, truncated) = search("u/LOCAL", 100);
    assert!(!truncated);
    assert_eq!(local_ids.len(), 1);
    assert_eq!(
        session
            .search_nets(100, &|name| name == "u/LOCAL[0]", &|| true)
            .unwrap()
            .0,
        local_ids
    );
    let (other_ids, _) = search("v/LOCAL", 100);
    assert!(local_ids.iter().all(|id| !other_ids.contains(id)));
    let (limited, truncated) = search("BUS", 2);
    assert!(truncated);
    assert_eq!(limited.len(), 2);
    assert_eq!(limited.iter().copied().collect::<BTreeSet<_>>().len(), 2);
    assert!(search("not-a-bus", 100).0.is_empty());
    let fallback = session
        .search_nets(100, &|name| name == "FALLBACK", &|| true)
        .unwrap()
        .0;
    assert_eq!(search("FALLBACK", 100).0, fallback);
    let (combined, truncated) = session
        .search_buses(100, &|name| name == "BUS" || name == "FALLBACK", &|| true)
        .unwrap();
    assert!(!truncated);
    assert_eq!(combined.len(), root_ids.len() + fallback.len());
    let (cancelled, truncated) = session.search_buses(100, &|_| true, &|| false).unwrap();
    assert!(cancelled.is_empty());
    assert!(!truncated);
}

#[test]
fn lef_def_net_spelling_does_not_invent_bus_membership() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("bus_search.def").to_string_lossy(),
    )
    .unwrap();
    assert!(session.bus_catalog().unwrap().is_empty());
    assert_eq!(
        session.search_buses(100, &|_| true, &|| true).unwrap(),
        (vec![], false)
    );
    assert!(!session
        .search_nets(100, &|name| name == "BUS[0]", &|| true)
        .unwrap()
        .0
        .is_empty());
}

#[test]
fn explicit_bus_companions_support_text_display_and_atomic_replacement() {
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let session = BackendSession::open_lef_def(
        &[fixture
            .join("placed_pin.lef")
            .to_string_lossy()
            .into_owned()],
        &fixture.join("bus_search.def").to_string_lossy(),
    )
    .unwrap();
    let revision = session.revision();
    session
        .load_bus_metadata(
            revision,
            fixture.join("bus_search.buses.txt").to_str().unwrap(),
        )
        .unwrap();
    let metadata = session.bus_catalog().unwrap();
    assert_eq!((metadata[0].left, metadata[0].right), (-1, -2));
    let text_ids = session
        .search_buses(100, &|name| name == "EXPLICIT", &|| true)
        .unwrap();
    assert_eq!(text_ids.0.len(), 6);
    assert!(!text_ids.1);
    assert!(session
        .load_bus_metadata(
            revision + 1,
            fixture.join("bus_search.buses.txt").to_str().unwrap()
        )
        .is_err());

    let directory = std::env::temp_dir().join(format!("cv-bus-companion-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let json = directory.join("buses.json");
    std::fs::write(&json, r#"[{"name":"bad","left":4294967295,"right":0}]"#).unwrap();
    assert!(session
        .load_bus_metadata(revision, json.to_str().unwrap())
        .is_err());
    assert_eq!(session.bus_catalog().unwrap()[0].name, "EXPLICIT");

    let pack_string = |output: &mut Vec<u8>, value: &str| {
        assert!(value.len() < 32);
        output.push(0xa0 | value.len() as u8);
        output.extend(value.bytes());
    };
    let mut record = vec![0x85];
    for (key, value) in [("name", "DISPLAY")] {
        pack_string(&mut record, key);
        pack_string(&mut record, value);
    }
    pack_string(&mut record, "left");
    record.push(0);
    pack_string(&mut record, "right");
    record.push(0);
    pack_string(&mut record, "net_names");
    record.push(0x91);
    pack_string(&mut record, "BUS[0]");
    pack_string(&mut record, "pin_names");
    record.push(0x91);
    pack_string(&mut record, "INPUT[0]");
    let meta = br#"{"kind":"bus","key":"design:bus","label":"Bus"}"#;
    let index = 40 + meta.len() + record.len();
    let mut bytes = b"ECOSDSP1".to_vec();
    bytes.extend(1_u32.to_le_bytes());
    bytes.extend(2_u32.to_le_bytes());
    bytes.extend((meta.len() as u32).to_le_bytes());
    bytes.extend(0_u32.to_le_bytes());
    bytes.extend(1_u64.to_le_bytes());
    bytes.extend((index as u64).to_le_bytes());
    bytes.extend(meta);
    bytes.extend(&record);
    bytes.extend(0_u64.to_le_bytes());
    bytes.extend((record.len() as u64).to_le_bytes());
    let display = directory.join("buses.gdisplay");
    std::fs::write(&display, &bytes).unwrap();
    session
        .load_bus_metadata(revision, display.to_str().unwrap())
        .unwrap();
    assert_eq!(session.bus_catalog().unwrap()[0].name, "DISPLAY");
    assert_eq!(
        session
            .search_buses(100, &|_| true, &|| true)
            .unwrap()
            .0
            .len(),
        4
    );
    bytes[index + 8..index + 16].copy_from_slice(&u64::MAX.to_le_bytes());
    std::fs::write(&display, &bytes).unwrap();
    assert!(session
        .load_bus_metadata(revision, display.to_str().unwrap())
        .is_err());
    assert_eq!(session.bus_catalog().unwrap()[0].name, "DISPLAY");
    std::fs::remove_dir_all(directory).unwrap();
}
