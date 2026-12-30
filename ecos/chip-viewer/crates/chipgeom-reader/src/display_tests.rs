use super::*;
use serde_json::json;

fn file(encoding: u32, count: u64, records: &[u8], offsets: &[u64]) -> tempfile::NamedTempFile {
    table_file("map", encoding, count, records, offsets)
}

fn table_file(
    kind: &str,
    encoding: u32,
    count: u64,
    records: &[u8],
    offsets: &[u64],
) -> tempfile::NamedTempFile {
    let metadata = serde_json::to_vec(&json!({"kind":kind,"key":"test","label":"test"})).unwrap();
    let mut bytes = MAGIC.to_vec();
    for field in [
        VERSION,
        encoding,
        metadata.len() as u32,
        if encoding == CELLS { 32 } else { 0 },
    ] {
        bytes.extend(field.to_le_bytes());
    }
    bytes.extend(count.to_le_bytes());
    bytes.extend(
        if encoding == RECORDS {
            (HEADER_SIZE + metadata.len() + records.len()) as u64
        } else {
            0
        }
        .to_le_bytes(),
    );
    bytes.extend(metadata);
    let mut payload = records.to_vec();
    for offset in offsets {
        payload.extend(offset.to_le_bytes());
    }
    if encoding == RECORDS_ZLIB {
        bytes[32..40].copy_from_slice(&(records.len() as u64).to_le_bytes());
        bytes.extend(super::super::v2_tests::compress(&payload));
    } else {
        bytes.extend(payload);
    }
    let file = tempfile::Builder::new()
        .suffix(".gdisplay")
        .tempfile()
        .unwrap();
    std::fs::write(file.path(), bytes).unwrap();
    file
}

#[test]
fn decoded_records_bytes_counts_only_compressed_data_and_index_without_inflating() {
    for (data, expected) in [
        (file(RECORDS_ZLIB, 2, &[1, 2], &[0, 1, 2]), 2 + 3 * 8),
        (file(RECORDS_ZLIB, 0, &[], &[0]), 8),
        (file(RECORDS, 2, &[1, 2], &[0, 1, 2]), 0),
        (file(CELLS, 1, &[0; CELL_SIZE], &[]), 0),
    ] {
        let asset = DisplayAsset::open(data.path()).unwrap();
        assert_eq!(asset.decoded_records_bytes(), expected);
        assert!(asset.decoded.get().is_none());
    }
}

#[test]
fn counts_skip_inflation_and_first_access_releases_the_asset() {
    let data = file(RECORDS_ZLIB, 3, &[1, 2, 3], &[0, 1, 2, 3]);
    let table = LazyDisplayTable::<u8>::open(
        Some(data.path()),
        "map",
        MetadataLoad::Viewer,
        |_| unreachable!(),
    )
    .unwrap();
    let LazyDisplayTable::Deferred { state, records, .. } = &table else {
        panic!("expected deferred table")
    };
    assert_eq!(table.count(), 3);
    assert!(records.get().is_none());
    let decoded = {
        let guard = state.lock().unwrap();
        let asset = guard.as_ref().unwrap();
        assert!(asset.decoded.get().is_none());
        Arc::downgrade(&asset.decoded)
    };
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| assert_eq!(table.records_result().unwrap(), [1, 2, 3]));
        }
    });
    assert!(state.lock().unwrap().is_none());
    assert!(decoded.upgrade().is_none());
    assert_eq!(table.count(), 3);
    assert_eq!(table.records(), [1, 2, 3]);
}

#[test]
fn viewer_defers_only_binary_auxiliary_records_and_remembers_corruption() {
    use crate::GeometrySnapshot;
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let manifest = crate::v2_tests::fixture(dir.path());
    let base = fs::read_to_string(&manifest).unwrap();
    for (key, kind) in [
        ("connectivity", "connectivity"),
        ("buses", "bus"),
        ("groups", "group"),
        ("nets", "net"),
    ] {
        let name = format!("{key}.gdisplay");
        let path = dir.path().join(&name);
        fs::write(&manifest, format!("{base}{key}={name}\n")).unwrap();
        fs::write(&path, b"bad header").unwrap();
        assert!(GeometrySnapshot::open_for_viewer(&manifest).is_err());
        fs::copy(file(RECORDS_ZLIB, 1, &[1], &[0, 1]).path(), &path).unwrap();
        assert!(GeometrySnapshot::open_for_viewer(&manifest).is_err());
        let bad = table_file(kind, RECORDS_ZLIB, 1, &[1], &[0, 1]);
        let mut bytes = fs::read(bad.path()).unwrap();
        bytes.pop(); // Truncate only the zlib trailer, leaving header and metadata valid.
        fs::write(&path, bytes).unwrap();
        assert!(GeometrySnapshot::open(&manifest).is_err());
        assert!(GeometrySnapshot::open_allow_empty_view(&manifest).is_err());
        let viewer = GeometrySnapshot::open_for_viewer(&manifest);
        if key == "nets" {
            assert!(viewer.is_err());
            continue;
        }
        let snapshot = viewer.unwrap();
        assert_eq!(
            snapshot.connectivity_count() + snapshot.bus_count() + snapshot.group_count(),
            1
        );
        assert_eq!(snapshot.net_count(), 0);
        assert_eq!(snapshot.deferred_metadata_error(), None);
        for _ in 0..2 {
            assert!(snapshot.connectivity_metadata().is_empty());
            assert!(snapshot.bus_metadata().is_empty());
            assert!(snapshot.group_metadata().is_empty());
            assert!(snapshot.deferred_metadata_error().unwrap().contains(kind));
        }
    }
    fs::write(&manifest, format!("{base}connectivity=bad.txt\n")).unwrap();
    fs::write(dir.path().join("bad.txt"), "invalid row").unwrap();
    assert!(GeometrySnapshot::open_for_viewer(&manifest).is_err());
}

#[test]
fn compressed_records_are_lazy_shared_and_validate_the_entire_index() {
    let good = file(RECORDS_ZLIB, 3, &[1, 2, 3], &[0, 1, 2, 3]);
    let data = DisplayAsset::open(good.path()).unwrap();
    assert!(data.decoded.get().is_none());
    assert_eq!(data.clone().record::<u8>(1).unwrap(), 2);
    assert!(data.decoded.get().is_some());
    for offsets in [
        &[1, 1, 2, 3][..],
        &[0, 1, 3, 2],
        &[0, 1, 1, 3],
        &[0, 1, 2, 4],
        &[0, 1, 2],
        &[0, 1, 2, 3, 4],
    ] {
        let bad = file(RECORDS_ZLIB, 3, &[1, 2, 3], offsets);
        let data = DisplayAsset::open(bad.path()).unwrap();
        assert!(data.record::<u8>(0).is_err(), "{offsets:?}");
    }
}

#[test]
fn cells_preserve_signed_coordinates_and_full_precision() {
    let mut bytes = Vec::new();
    for number in [2i32, 3, -7, -5, 9, 11] {
        bytes.extend(number.to_le_bytes());
    }
    bytes.extend(0.000036671948637f64.to_le_bytes());
    let file = file(CELLS, 1, &bytes, &[]);
    let data = DisplayAsset::open(file.path()).unwrap();
    assert_eq!(
        data.cell(0).unwrap(),
        DisplayCell {
            row: 2,
            column: 3,
            bounds: Rect32 {
                lx: -7,
                ly: -5,
                hx: 9,
                hy: 11
            },
            value: 0.000036671948637
        }
    );
    assert!(data.cell(1).is_err());
}

#[test]
fn records_are_indexed_and_bad_offsets_or_truncation_are_rejected() {
    let first = json!({"layer":"MET1","nets":["a","b"],"voltage":1.08});
    let mut records = rmp_serde::to_vec_named(&first).unwrap();
    let split = records.len() as u64;
    records.extend(rmp_serde::to_vec_named(&json!([1, 2, 3])).unwrap());
    let good = file(RECORDS, 2, &records, &[0, split, records.len() as u64]);
    let data = DisplayAsset::open(good.path()).unwrap();
    assert_eq!(data.record::<Value>(0).unwrap(), first);
    assert_eq!(data.record::<Vec<i32>>(1).unwrap(), vec![1, 2, 3]);
    let bad = file(
        RECORDS,
        2,
        &records,
        &[0, records.len() as u64 + 1, records.len() as u64],
    );
    assert!(DisplayAsset::open(bad.path())
        .unwrap()
        .record::<Value>(0)
        .is_err());
    let truncated = file(CELLS, 2, &[0; CELL_SIZE], &[]);
    assert!(DisplayAsset::open(truncated.path()).is_err());
}

#[test]
fn connectivity_records_accept_legacy_and_explicit_directions() {
    let legacy = json!({
        "net_name": "clk",
        "net_kind": "clock",
        "endpoint_type": "instance",
        "instance_name": "u0",
        "pin_name": "A",
        "master_name": "INVX1",
    });
    let mut directed = legacy.clone();
    directed["pin_direction"] = json!("input");
    let mut records = rmp_serde::to_vec_named(&legacy).unwrap();
    let split = records.len() as u64;
    records.extend(rmp_serde::to_vec_named(&directed).unwrap());
    let file = file(RECORDS, 2, &records, &[0, split, records.len() as u64]);
    let data = DisplayAsset::open(file.path()).unwrap();

    let expected = crate::ConnectivityMetadata {
        net_name: "clk".into(),
        net_kind: "clock".into(),
        endpoint_type: "instance".into(),
        instance_name: "u0".into(),
        pin_name: "A".into(),
        master_name: "INVX1".into(),
        pin_direction: String::new(),
    };
    assert_eq!(
        data.record::<crate::ConnectivityMetadata>(0).unwrap(),
        expected
    );
    assert_eq!(
        data.record::<crate::ConnectivityMetadata>(1).unwrap(),
        crate::ConnectivityMetadata {
            pin_direction: "input".into(),
            ..expected
        },
    );
}

#[test]
#[ignore = "one-million-cell I/O benchmark; run in release with --nocapture"]
fn million_display_cells_benchmark() {
    use std::time::Instant;
    let count = 1_000_000usize;
    let mut bytes = Vec::with_capacity(count * CELL_SIZE);
    let mut text_rows = Vec::with_capacity(count);
    for i in 0..count {
        let row = (i / 1000) as u32;
        let column = (i % 1000) as u32;
        let bounds = [
            column as i32 * 10,
            row as i32 * 10,
            column as i32 * 10 + 10,
            row as i32 * 10 + 10,
        ];
        let value = i as f64 / count as f64;
        bytes.extend(row.to_le_bytes());
        bytes.extend(column.to_le_bytes());
        for coordinate in bounds {
            bytes.extend(coordinate.to_le_bytes());
        }
        bytes.extend(value.to_le_bytes());
        text_rows.push((row, column, bounds, value));
    }
    let binary = file(CELLS, count as u64, &bytes, &[]);
    let json = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(json.path(), serde_json::to_vec(&text_rows).unwrap()).unwrap();
    drop(bytes);
    drop(text_rows);
    let start = Instant::now();
    let asset = DisplayAsset::open(binary.path()).unwrap();
    let catalog = start.elapsed();
    let start = Instant::now();
    let mut sum = 0.0;
    for i in 0..asset.count {
        sum += asset.cell(i).unwrap().value;
    }
    let scan = start.elapsed();
    let start = Instant::now();
    let text = std::fs::read(json.path()).unwrap();
    let decoded: Vec<(u32, u32, [i32; 4], f64)> = serde_json::from_slice(&text).unwrap();
    let json_time = start.elapsed();
    assert!((sum - decoded.iter().map(|r| r.3).sum::<f64>()).abs() < 1e-6);
    println!("1M cells: binary={} bytes, JSON={} bytes, catalog={catalog:?}, mmap validated scan={scan:?}, JSON read+typed parse={json_time:?}",binary.path().metadata().unwrap().len(),text.len());
}

#[test]
fn manifest_rejects_duplicate_dataset_entries_and_traversal() {
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(
        file.path(),
        "display.0000=a.gdisplay\ndisplay.0000=b.gdisplay\n",
    )
    .unwrap();
    assert!(crate::read_manifest(file.path())
        .unwrap_err()
        .to_string()
        .contains("duplicate"));
    std::fs::write(file.path(), "schema_version=1\nshape_count=0\nowner_count=0\npayload_size=0\ndisplay.0000=../outside.gdisplay\n").unwrap();
    assert!(crate::read_manifest(file.path()).is_err());
}
