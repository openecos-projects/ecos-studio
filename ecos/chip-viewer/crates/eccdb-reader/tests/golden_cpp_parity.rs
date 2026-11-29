// SPDX-License-Identifier: MulanPSL-2.0
#![deny(unsafe_op_in_unsafe_fn)]

// Set ECCDB_V3_GOLDEN_DIR to C++ BinaryV3ArchiveTest exports from the
// upstream ecc-tools worktree. The standalone fixtures also run without them.

mod support;
#[path = "support/synthetic.rs"]
mod synthetic;

use std::{
    borrow::Cow,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

use eccdb_format::{
    BinaryCodec, BinaryDomainKind, BinaryV3ChunkType as Kind, RenderDrawingCategory as Cat, *,
};
use eccdb_reader::{morton, EccdbError, EccdbFile, Orientation, PlacedGeometry};
use support::*;
use xxhash_rust::xxh3::xxh3_128;

fn fixture_dir() -> Option<PathBuf> {
    std::env::var_os("ECCDB_V3_GOLDEN_DIR").map(PathBuf::from)
}

fn compare_codecs(directory: &Path, stem: &str) -> EccdbFile {
    let none = open_snapshot(&directory.join(format!("{stem}-none.edb"))).unwrap();
    let file_kinds = none.entries();
    assert!(none.header().viewer_mmap());
    assert!(none.header().entity64());

    for (suffix, codec) in [
        ("none", BinaryCodec::None),
        ("zlib", BinaryCodec::Zlib),
        ("zstd", BinaryCodec::Zstd),
    ] {
        let file = open_snapshot(&directory.join(format!("{stem}-{suffix}.edb"))).unwrap();
        let head = file.header();
        assert_eq!(head.magic, MAGIC);
        assert_eq!((head.format_major, head.format_minor), (3, 0));
        assert_eq!(head.domain_kind, BinaryDomainKind::Bundle as u16);
        assert_eq!(
            head.header_crc32,
            crc32fast::hash(&file.mapped_bytes()[..60])
        );
        assert_ne!((head.self_hash_lo, head.self_hash_hi), (0, 0));
        file.verify_file_hash().unwrap();
        file.validate_dependencies(none.header().dep_tech_hash, none.header().dep_lib_hash)
            .unwrap();
        assert!(matches!(
            file.validate_dependencies(head.dep_tech_hash ^ 1, head.dep_lib_hash),
            Err(EccdbError::DependencyHashMismatch {
                dependency: "technology",
                ..
            })
        ));

        assert_eq!(file.entries().len(), file_kinds.len());
        for (entry, base_entry) in file.entries().iter().zip(file_kinds) {
            assert_eq!(entry.chunk_type, base_entry.chunk_type);
            assert_eq!(entry.codec, codec as u8);
            let start = entry.file_offset as usize;
            let end = start + entry.stored_bytes as usize;
            let stored = &file.mapped_bytes()[start..end];
            assert_eq!(crc32fast::hash(stored), entry.crc32);
            let kind = Kind::from_raw(entry.chunk_type).unwrap();
            if kind.is_opaque() {
                assert!(file.entry(kind).is_none());
                if codec == BinaryCodec::None && kind == Kind::TechRulesOpaque {
                    assert_eq!(xxh3_128(stored) as u64, head.dep_tech_hash);
                }
                continue;
            }
            if codec == BinaryCodec::Zstd && !cfg!(feature = "zstd") {
                assert!(matches!(
                    file.chunk_bytes(kind),
                    Err(EccdbError::UnsupportedCodec(1))
                ));
                continue;
            }
            let actual = file.chunk_bytes(kind).unwrap();
            let expected = none.chunk_bytes(kind).unwrap();
            assert_eq!(actual, expected, "{stem}-{suffix} {kind:?}");
            assert!(matches!(actual, Cow::Borrowed(_)));
            if codec == BinaryCodec::None {
                assert_eq!(actual.as_ptr(), stored.as_ptr());
            } else {
                assert_eq!(actual.as_ptr(), file.chunk_bytes(kind).unwrap().as_ptr());
                assert_eq!(actual.as_ptr() as usize % 8, 0);
            }
        }
    }
    let masters = none.chunk_bytes(Kind::LibMastersPod).unwrap();
    let prefix =
        bytemuck::from_bytes::<LibMastersHeader>(&masters[..size_of::<LibMastersHeader>()]);
    let start = prefix.archive.offset as usize;
    let end = start + prefix.archive.size as usize;
    assert_eq!(
        xxh3_128(&masters[start..end]) as u64,
        none.header().dep_lib_hash
    );
    none
}

fn assert_render_parity(file: &EccdbFile, expected_layers: usize) {
    let view = file.render().unwrap();
    let global = file.design_global().unwrap();
    let mut all_counts = [0u32; 32];
    let mut shape_count = 0u64;
    assert_eq!(view.layers().len(), expected_layers);
    for layer in view.layers() {
        let directory = layer.directory;
        assert_eq!(
            directory.record_offset,
            shape_count * size_of::<RenderShapePod>() as u64
        );
        let rows = layer.shapes.as_slice().unwrap();
        assert_eq!(rows.len(), directory.shape_count as usize);
        assert!(std::ptr::eq(view.layer(directory.layer_id).unwrap(), layer));
        let mut counts = [0; 32];
        let mut union = rows[0].bbox;
        let mut previous = None;
        for row in rows {
            let b = row.bbox;
            let center = |a: i32, b: i32| (i64::from(a) + (i64::from(b) - i64::from(a)) / 2) as i32;
            let key = (
                morton(center(b.xl, b.xh), center(b.yl, b.yh)),
                row.shape_id,
                b.xl,
                b.yl,
                b.xh,
                b.yh,
            );
            assert!(previous.is_none_or(|prev| prev <= key));
            previous = Some(key);
            assert!(view.owners.get(row.owner_index as usize).is_some());
            assert!(view.shape_points(row).is_ok());
            counts[row.category_index() as usize] += 1;
            union = rect(
                union.xl.min(b.xl),
                union.yl.min(b.yl),
                union.xh.max(b.xh),
                union.yh.max(b.yh),
            );
        }
        assert_eq!(directory.layer_bbox, union);
        assert_eq!(directory.category_counts, counts);
        for (total, count) in all_counts.iter_mut().zip(counts) {
            *total += count;
        }
        let preview = view.query_layer_sample(directory.layer_id, union, 3);
        assert_eq!(preview.len(), rows.len().min(3));
        assert!(preview.windows(2).all(|pair| pair[0] < pair[1]));
        assert_eq!(
            view.query_layer_prefix(directory.layer_id, union, 2, &AtomicBool::new(false)),
            (0..(rows.len().min(2) as u32)).collect::<Vec<_>>()
        );
        shape_count += rows.len() as u64;
    }
    assert_eq!(view.trees_built(), 0);
    assert_eq!(all_counts, global.category_counts);
    assert_eq!(shape_count, global.shape_count);
}

#[test]
fn cpp_synthetic_bundle_all_codecs() {
    let Some(directory) = fixture_dir() else {
        return;
    };
    let file = compare_codecs(&directory, "golden");
    let symbols = file.symbols().unwrap();
    let name = |id| symbols.get(id).unwrap().unwrap();
    let global = file.design_global().unwrap();
    assert_eq!(
        (
            name(global.design_name_sym),
            name(global.version_sym),
            global.dbu_per_micron
        ),
        ("top", "5.8", 1000)
    );
    assert_eq!(global.die_bbox, rect(0, 0, 6000, 4000));
    assert_eq!(global.core_bbox, rect(200, 200, 5700, 3700));
    assert_eq!(
        (
            global.instance_count,
            global.net_count,
            global.wire_count,
            global.shape_count
        ),
        (1, 2, 2, 12)
    );
    assert_eq!(
        file.tech_layers()
            .unwrap()
            .iter()
            .map(|r| (r.id, name(r.name_sym), r.width))
            .collect::<Vec<_>>(),
        [(1, "M1", 100), (4, "V1", 0), (6, "M2", 120)]
    );
    assert_eq!(file.lib_sites().unwrap().len(), 1);
    assert_eq!(file.floorplan().unwrap().objects.len(), 7);
    let masters = file.lib_masters().unwrap();
    assert_eq!(name(masters.masters.get(0).unwrap().name_sym), "INVX1");
    assert_eq!(
        masters
            .terms
            .iter()
            .map(|t| name(t.name_sym))
            .collect::<Vec<_>>(),
        ["A", "Y"]
    );
    let instances = file.instances().unwrap();
    let x = instances.records.get(0).unwrap();
    assert_eq!(
        (name(x.name_sym), x.master_idx, x.x, x.y, x.orient),
        ("x", 0, 1000, 1000, Orientation::FN as u8)
    );

    let expanded = file.expand_instance_pins_obs(0).unwrap();
    assert_eq!(
        expanded.pins[0].geometry,
        [PlacedGeometry::Rectangle(LayerRectPod {
            bbox: rect(1700, 1200, 1900, 1400),
            layer_id: 1,
            flags: 0,
        })]
    );
    assert_eq!(
        expanded.obstructions,
        [PlacedGeometry::Rectangle(LayerRectPod {
            bbox: rect(1100, 1500, 1500, 2900),
            layer_id: 1,
            flags: 0,
        })]
    );
    let via = file
        .expand_tech_via(0, PointPod { x: 1100, y: 1200 }, Orientation::N)
        .unwrap();
    assert_eq!(
        via.iter().map(|v| (v.layer_id, v.bbox)).collect::<Vec<_>>(),
        [
            (1, rect(1060, 1160, 1140, 1240)),
            (4, rect(1080, 1180, 1120, 1220)),
            (6, rect(1050, 1150, 1150, 1250))
        ]
    );

    let netlist = file.netlist().unwrap();
    assert_eq!(
        netlist
            .nets
            .iter()
            .map(|r| name(r.name_sym))
            .collect::<Vec<_>>(),
        ["n", "VDD"]
    );
    assert_eq!(netlist.net_pin_offsets.as_slice().unwrap(), &[0, 2, 2]);
    assert_eq!(netlist.pin_indices(0).unwrap().as_slice().unwrap(), &[1, 2]);
    assert!(netlist.pin_indices(1).unwrap().is_empty());
    assert_eq!(netlist.bus_bits.as_slice().unwrap(), &[1, 0]);
    let routing = file.routing().unwrap();
    let segment = routing.segments.get(0).unwrap();
    assert_eq!(
        (
            segment.layer,
            segment.x0,
            segment.y0,
            segment.x1,
            segment.y1
        ),
        (1, 100, 1200, 1100, 1200)
    );
    let via = routing.vias.get(0).unwrap();
    assert_eq!(
        (via.layer, via.exit_layer, via.x, via.y, via.via_def_packed),
        (1, 6, 1100, 1200, 8)
    );
    assert_eq!(
        routing.patches.get(0).unwrap().bbox,
        rect(1030, 1980, 1180, 2135)
    );

    assert_render_parity(&file, 4);
    let view = file.render().unwrap();
    let metal = view.layer(1).unwrap();
    assert_eq!(metal.directory.layer_bbox, rect(50, 700, 5500, 1250));
    assert_eq!(metal.directory.category_counts[Cat::Vias.index()], 1);
    let viewport = rect(1080, 1180, 1120, 1220);
    assert!(view
        .query_layer_prefix(1, viewport, 64, &AtomicBool::new(true))
        .is_empty());
    assert_eq!(view.trees_built(), 0);
    let mut hits = view.query_layer_prefix(1, viewport, 64, &AtomicBool::new(false));
    hits.sort_unstable();
    assert_eq!(hits, vec![1, 2]);
    assert_eq!(view.trees_built(), 1);

    let overview = file.overview().unwrap();
    assert_eq!(
        (overview.base_tile_size, overview.records.len()),
        (1024, 90)
    );
    let totals = overview.totals(0);
    let tile = totals.get(0).unwrap();
    assert_eq!(
        (tile.x, tile.y, tile.covered_area, tile.shape_count),
        (0, 0, 1892352, 3)
    );
    assert_eq!(tile.occupancy, [u64::MAX; 4]);
    assert_eq!(
        overview.tiles(0, 1).get(0).unwrap().occupancy,
        [0, 0, 0, 65528]
    );

    let drc = file.drc().unwrap();
    let violation = drc.violations.get(0).unwrap();
    assert_eq!(
        drc.violation_names(violation).unwrap(),
        (Some("spacing"), Some("M1"))
    );
    assert_eq!(
        drc.violation_nets(violation).unwrap().as_slice().unwrap(),
        &[-1, 0]
    );
    assert_eq!(
        (violation.bbox, violation.required_size, violation.flags),
        (rect(10, 20, 40, 50), 20, 1)
    );
    let clock = file.clock_tree().unwrap();
    let clock_row = clock.clocks.get(0).unwrap();
    assert_eq!(
        clock
            .string(clock_row.name_offset, clock_row.name_size)
            .unwrap(),
        "clk"
    );
    assert_eq!(clock.roots.as_slice().unwrap(), &[0]);
    assert_eq!(clock.nodes.get(0).unwrap().x, 120);
    assert_eq!((clock.edges.len(), clock.timing.len()), (1, 1));
}

#[test]
fn cpp_ics55v2_gcd_bundle_all_codecs() {
    let Some(directory) = fixture_dir() else {
        return;
    };
    let file = compare_codecs(&directory, "gcd");
    let global = file.design_global().unwrap();
    let symbols = file.symbols().unwrap();
    assert_eq!(symbols.get(global.design_name_sym).unwrap(), Some("gcd"));
    assert_eq!(global.die_bbox, rect(0, 0, 58600, 59800));
    assert_eq!(
        (
            global.instance_count,
            global.net_count,
            global.wire_count,
            global.shape_count
        ),
        (973, 337, 337, 14259)
    );
    assert_eq!(file.tech_layers().unwrap().len(), 24);
    assert_eq!(file.lib_masters().unwrap().masters.len(), 2157);
    assert_eq!(file.netlist().unwrap().net_pin_indices.len(), 1020);
    let instances = file.instances().unwrap();
    assert!(instances
        .records
        .iter()
        .map(|r| (morton(r.x, r.y), r.id))
        .is_sorted());
    assert_eq!(
        symbols
            .get(instances.records.get(0).unwrap().name_sym)
            .unwrap(),
        Some("BNDRY_CORNER_1")
    );
    let routing = file.routing().unwrap();
    assert_eq!(
        (
            routing.segments.len(),
            routing.vias.len(),
            routing.patches.len()
        ),
        (2036, 2416, 292)
    );
    assert_render_parity(&file, 10);
    let overview = file.overview().unwrap();
    assert_eq!(
        (overview.base_tile_size, overview.records.len()),
        (4096, 2338)
    );
    assert_eq!(overview.totals(0).get(0).unwrap().shape_count, 8);
    let summary = overview.large_shapes(0, u64::from(NO_INDEX));
    assert_eq!(summary.get(0).unwrap().occupied, global.die_bbox);
}

#[test]
fn cpp_ics55v2_gcd_render_timings() {
    let Some(directory) = fixture_dir() else {
        return;
    };
    let path = directory.join("gcd-none.edb");
    let viewport = rect(15_000, 15_000, 45_000, 45_000);
    let cancel = AtomicBool::new(false);
    let mut runs = Vec::new();

    for _ in 0..11 {
        let start = Instant::now();
        let file = open_snapshot(&path).unwrap();
        let open = start.elapsed();
        let start = Instant::now();
        let view = file.render().unwrap();
        let render = start.elapsed();
        let layer = view.layer(22).unwrap(); // MET2 has the most records.
        assert_eq!(layer.shapes.len(), 3702);
        let start = Instant::now();
        let sample = view.query_layer_sample(22, viewport, 4096);
        let preview = start.elapsed();
        assert_eq!(view.trees_built(), 0);

        let start = Instant::now();
        let mut indexed = view.query_layer_prefix(22, viewport, usize::MAX, &cancel);
        let indexed_time = start.elapsed();
        assert_eq!(view.trees_built(), 1);
        assert!(!sample.is_empty());
        indexed.sort_unstable();
        assert_eq!(indexed, sample);
        runs.push((open, render, preview, indexed_time, indexed.len()));
    }

    let median = |metric: fn(&(Duration, Duration, Duration, Duration, usize)) -> Duration| {
        let mut values = runs.iter().map(metric).collect::<Vec<_>>();
        values.sort_unstable();
        values[values.len() / 2].as_secs_f64() * 1000.0
    };
    eprintln!(
        "ICS55 v2 gcd MET2 (median of 11, fresh maps and trees, {} viewport hits): open {:.3} ms, render directory + CRC {:.3} ms, cold sample(4096) {:.3} ms, lazy tree + viewport {:.3} ms",
        runs[0].4, median(|r| r.0), median(|r| r.1), median(|r| r.2), median(|r| r.3),
    );
}
