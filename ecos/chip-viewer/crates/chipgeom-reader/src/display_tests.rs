use super::*;
use serde_json::json;

fn file(encoding: u32, count: u64, records: &[u8], offsets: &[u64]) -> tempfile::NamedTempFile {
    let metadata = serde_json::to_vec(&json!({"kind":"map","key":"test","label":"test"})).unwrap();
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
    bytes.extend(records);
    for offset in offsets {
        bytes.extend(offset.to_le_bytes());
    }
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(file.path(), bytes).unwrap();
    file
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

fn zlib_compress(input: &[u8]) -> Vec<u8> {
    use flate2::{write::ZlibEncoder, Compression};
    use std::io::Write;
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(input).unwrap();
    encoder.finish().unwrap()
}

fn zlib_records_file(
    kind: &str,
    count: u64,
    blob: &[u8],
    offsets: &[u64],
    corrupt_stream: Option<&[u8]>,
) -> tempfile::NamedTempFile {
    let metadata =
        serde_json::to_vec(&json!({"kind": kind, "key": "test_zlib", "label": "test_zlib"}))
            .unwrap();
    let mut decoded = Vec::with_capacity(blob.len() + offsets.len() * 8);
    decoded.extend_from_slice(blob);
    for offset in offsets {
        decoded.extend_from_slice(&offset.to_le_bytes());
    }
    let compressed = match corrupt_stream {
        Some(custom) => custom.to_vec(),
        None => zlib_compress(&decoded),
    };
    let mut bytes = MAGIC.to_vec();
    for field in [VERSION, RECORDS_ZLIB, metadata.len() as u32, 0] {
        bytes.extend_from_slice(&field.to_le_bytes());
    }
    bytes.extend_from_slice(&count.to_le_bytes());
    // For RECORDS_ZLIB, header `index` is relative to the decoded stream (blob length).
    bytes.extend_from_slice(&(blob.len() as u64).to_le_bytes());
    bytes.extend_from_slice(&metadata);
    bytes.extend_from_slice(&compressed);
    let tmp = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(tmp.path(), bytes).unwrap();
    tmp
}

#[test]
fn records_zlib_roundtrips_identically_to_raw_records() {
    let r0 = json!({"name": "clk", "kind": "clock"});
    let r1 = json!({"name": "VDD", "kind": "power"});
    let mut blob = rmp_serde::to_vec_named(&r0).unwrap();
    let split = blob.len() as u64;
    blob.extend(rmp_serde::to_vec_named(&r1).unwrap());
    let offsets = [0u64, split, blob.len() as u64];

    let raw = file(RECORDS, 2, &blob, &offsets);
    let compressed = zlib_records_file("net", 2, &blob, &offsets, None);

    let raw_asset = DisplayAsset::open(raw.path()).unwrap();
    let zlib_asset = DisplayAsset::open(compressed.path()).unwrap();
    assert_eq!(zlib_asset.encoding, RECORDS_ZLIB);
    assert_eq!(zlib_asset.count, 2);
    assert_eq!(zlib_asset.decoded_records_bytes(), blob.len() + 24);
    assert_eq!(
        zlib_asset.record::<Value>(0).unwrap(),
        raw_asset.record::<Value>(0).unwrap()
    );
    assert_eq!(
        zlib_asset.record::<Value>(1).unwrap(),
        raw_asset.record::<Value>(1).unwrap()
    );
    assert!(zlib_asset.record::<Value>(2).is_err());

    let parsed: Vec<crate::NetMetadata> = read_records(compressed.path(), "net").unwrap();
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].name, "clk");
    assert_eq!(parsed[1].name, "VDD");
}

#[test]
fn records_zlib_validates_empty_tables_and_rejects_corrupt_empty() {
    let valid_empty = zlib_records_file("bus", 0, &[], &[0], None);
    let parsed: Vec<crate::BusMetadata> = read_records(valid_empty.path(), "bus").unwrap();
    assert!(parsed.is_empty());

    // Corrupt compressed stream in a 0-count asset: open() succeeds lazily, read_records() rejects!
    let corrupt_empty = zlib_records_file("bus", 0, &[], &[0], Some(&[0x78, 0x01, 0xff, 0xff]));
    let asset = DisplayAsset::open(corrupt_empty.path()).unwrap();
    assert_eq!(asset.count, 0);
    assert!(asset.validate_records().is_err());
    assert!(read_records::<crate::BusMetadata>(corrupt_empty.path(), "bus").is_err());

    // Wrong offset[0] != 0 in empty compressed table
    let bad_empty_offset = zlib_records_file("bus", 0, &[], &[1], None);
    assert!(read_records::<crate::BusMetadata>(bad_empty_offset.path(), "bus").is_err());
}

#[test]
fn records_zlib_open_stays_lazy_caches_errors_and_handles_concurrent_clones() {
    let rec = json!({"net": "a"});
    let blob = rmp_serde::to_vec_named(&rec).unwrap();
    let offsets = [0u64, blob.len() as u64];

    // Corrupt stream still opens O(1) without decompressing, then fails and caches error lazily.
    let corrupt = zlib_records_file("map", 1, &blob, &offsets, Some(&[0x78, 0x01, 0x00, 0xaa]));
    let asset = DisplayAsset::open(corrupt.path()).unwrap();
    let clone = asset.clone();
    let err1 = asset.record::<Value>(0).unwrap_err().to_string();
    let err2 = clone.record::<Value>(0).unwrap_err().to_string();
    assert_eq!(err1, err2);

    // Bad intermediate / final offsets rejected on first access.
    let bad_final = zlib_records_file("map", 1, &blob, &[0, blob.len() as u64 + 1], None);
    assert!(DisplayAsset::open(bad_final.path())
        .unwrap()
        .record::<Value>(0)
        .is_err());
    let bad_first = zlib_records_file("map", 1, &blob, &[1, blob.len() as u64], None);
    assert!(DisplayAsset::open(bad_first.path())
        .unwrap()
        .record::<Value>(0)
        .is_err());

    // Concurrent cloned reads decode once cleanly.
    let good = zlib_records_file("map", 1, &blob, &offsets, None);
    let shared = DisplayAsset::open(good.path()).unwrap();
    std::thread::scope(|scope| {
        let handles: Vec<_> = (0..4)
            .map(|_| {
                let cloned = shared.clone();
                scope.spawn(move || cloned.record::<Value>(0).unwrap())
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().unwrap(), rec);
        }
    });
}
