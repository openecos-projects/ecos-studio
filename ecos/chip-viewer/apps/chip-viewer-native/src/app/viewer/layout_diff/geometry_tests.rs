use super::*;
use crate::app::tests::{temp_snapshot_dir, write_empty_geometry_file, write_empty_snapshot};
use chipgeom_format::{
    GeometryFileKind, GeometryMetaRecord, GeometrySidMapRecord, GeometryViewTileRecord, LinePayload,
};

fn layer(id: u16, name: &str) -> (LayerKey, LayerId) {
    (LayerKey::new(id, name), id)
}

const VIEWPORT: Rect32 = Rect32 {
    lx: 0,
    ly: 0,
    hx: 100,
    hy: 100,
};
const RECT: Rect32 = Rect32 {
    lx: 10,
    ly: 10,
    hx: 20,
    hy: 20,
};

#[test]
fn matches_renumbered_layers_and_respects_visibility_and_diff_solo() {
    let current = vec![layer(5, "Met1.Drawing"), layer(7, "met2"), layer(8, "")];
    let baseline = vec![
        layer(2, "met1.drawing"),
        layer(3, "met2"),
        layer(8, "met3"),
        layer(5, "met4"),
    ];
    let (a, b) = match_layers(current.clone(), &baseline, &[5, 8], None);
    assert_eq!(a, [layer(5, "met1.drawing"), layer(8, "")]);
    assert_eq!(
        b,
        [layer(2, "met1.drawing"), layer(8, ""), layer(5, "met4")]
    );
    let (a, b) = match_layers(
        current,
        &baseline,
        &[5, 8],
        Some(&LayerKey::new(5, "met1.drawing")),
    );
    assert_eq!(a, [layer(5, "met1.drawing")]);
    assert_eq!(b, [layer(2, "met1.drawing")]);
}

#[test]
fn canonicalizes_rects_lines_and_preserves_kind_and_width() {
    let key = GeometryKey::new(3, ShapeGeometry::Rect(RECT));
    assert_eq!(
        key,
        GeometryKey::new(
            3,
            ShapeGeometry::Rect(Rect32 {
                lx: RECT.hx,
                ly: RECT.hy,
                hx: RECT.lx,
                hy: RECT.ly,
            })
        )
    );
    assert_ne!(key, GeometryKey::new(1, ShapeGeometry::Rect(RECT)));
    let mut line = LinePayload {
        begin: Point32 { x: 5, y: 2 },
        end: Point32 { x: 1, y: 3 },
        width: 2,
        flags: 0,
    };
    let key = GeometryKey::new(2, ShapeGeometry::Line(line));
    std::mem::swap(&mut line.begin, &mut line.end);
    assert_eq!(key, GeometryKey::new(2, ShapeGeometry::Line(line)));
    line.width += 1;
    assert_ne!(key, GeometryKey::new(2, ShapeGeometry::Line(line)));
}

fn snapshot(
    name: &str,
    id: u64,
    layer: u16,
    rectangles: &[(Rect32, ShapeState)],
) -> (PathBuf, ChipViewDb) {
    let dir = temp_snapshot_dir(name);
    write_empty_snapshot(&dir, false);
    let shapes: Vec<_> = rectangles
        .iter()
        .enumerate()
        .map(|(index, &(bbox, state))| ShapeRecord {
            id: id + index as u64,
            layer_id: layer,
            kind: ShapeKind::Rect as u8,
            state: state as u8,
            bbox,
            ..Default::default()
        })
        .collect();
    write_empty_geometry_file(
        &dir.join("geometry.shapes.bin"),
        GeometryFileKind::Shapes,
        std::mem::size_of::<ShapeRecord>() as u32,
        bytemuck::cast_slice(&shapes),
    );
    let sidmap: Vec<_> = shapes
        .iter()
        .map(|shape| GeometrySidMapRecord {
            shape_id: shape.id,
            ..Default::default()
        })
        .collect();
    write_empty_geometry_file(
        &dir.join("geometry.sidmap.bin"),
        GeometryFileKind::SidMap,
        std::mem::size_of::<GeometrySidMapRecord>() as u32,
        bytemuck::cast_slice(&sidmap),
    );
    let meta = GeometryMetaRecord {
        shape_count: shapes.len() as u64,
        next_shape_id: id + shapes.len() as u64,
        ..Default::default()
    };
    write_empty_geometry_file(
        &dir.join("geometry.meta.bin"),
        GeometryFileKind::Meta,
        std::mem::size_of::<GeometryMetaRecord>() as u32,
        bytemuck::bytes_of(&meta),
    );
    let tile = GeometryViewTileRecord {
        layer_id: layer,
        bbox: VIEWPORT,
        shape_count: shapes.len() as u32,
        ..Default::default()
    };
    write_empty_geometry_file(
        &dir.join("geometry.view.bin"),
        GeometryFileKind::View,
        std::mem::size_of::<GeometryViewTileRecord>() as u32,
        bytemuck::bytes_of(&tile),
    );
    let manifest = dir.join("geometry.manifest");
    let text = fs::read_to_string(&manifest)
        .unwrap()
        .replace("shape_count=0", &format!("shape_count={}", shapes.len()));
    fs::write(&manifest, text).unwrap();
    let db = ChipViewDb::open(manifest).unwrap();
    (dir, db)
}

#[test]
fn spatial_multiset_diff_handles_duplicates_changed_ids_deleted_and_offscreen_records() {
    let removed = Rect32 {
        ly: 30,
        hy: 40,
        ..RECT
    };
    let outside = Rect32 {
        lx: 120,
        hx: 130,
        ..RECT
    };
    let (ap, a) = snapshot(
        "diff-a",
        100,
        5,
        &[
            (RECT, ShapeState::Alive),
            (RECT, ShapeState::Alive),
            (outside, ShapeState::Alive),
            (removed, ShapeState::Deleted),
        ],
    );
    let (bp, b) = snapshot(
        "diff-b",
        400,
        9,
        &[(RECT, ShapeState::Alive), (removed, ShapeState::Alive)],
    );
    let current_layers = vec![layer(5, "m1")];
    let baseline_layers = vec![layer(9, "m1")];
    let result = compare(&a, &b, &current_layers, &baseline_layers, VIEWPORT);
    let counts = |counts: &Counts| [counts.added, counts.removed, counts.unchanged];
    assert_eq!(counts(&result.totals), [1, 1, 1]);
    assert_eq!(counts(&result.layers[&LayerKey::new(5, "m1")]), [1, 1, 1]);
    assert!(!result.truncated);
    assert_eq!(
        result
            .shapes
            .iter()
            .map(|shape| (shape.change, shape.bbox))
            .collect::<Vec<_>>(),
        [
            (Change::Unchanged, RECT),
            (Change::Added, RECT),
            (Change::Removed, removed)
        ]
    );

    let partial = compare_sides(
        collect(&a, &current_layers, VIEWPORT, 1),
        collect(&b, &baseline_layers, VIEWPORT, 2),
    );
    assert!(partial.truncated);
    assert_eq!(counts(&partial.totals), [0, 0, 1]);
    drop((a, b));
    fs::remove_dir_all(ap).unwrap();
    fs::remove_dir_all(bp).unwrap();
}

#[test]
fn compares_moved_instances_on_live_layers_with_a_physical_catalog() {
    let moved = Rect32 {
        lx: 40,
        hx: 50,
        ..RECT
    };
    // Layer 0 is layout geometry. The extra ID exercises other uncatalogued
    // layers through the same snapshot and sidebar query path.
    for layer_id in [LAYOUT_GEOMETRY_LAYER, 11] {
        let fixture = |name, bbox| {
            let (directory, initial) = snapshot(name, 1, layer_id, &[(bbox, ShapeState::Alive)]);
            drop(initial);
            fs::write(
                directory.join("geometry.layers.txt"),
                "layer_id	order	type	direction	width	pitch_x	pitch_y	name
1	1	routing	horizontal	100	200	200	M1
",
            )
            .unwrap();
            let owner = OwnerRef {
                owner_type: OwnerType::InstanceBBox as u8,
                ..Default::default()
            };
            write_empty_geometry_file(
                &directory.join("geometry.owners.bin"),
                GeometryFileKind::Owners,
                std::mem::size_of::<OwnerRef>() as u32,
                bytemuck::bytes_of(&owner),
            );
            let meta = GeometryMetaRecord {
                shape_count: 1,
                owner_count: 1,
                next_shape_id: 2,
                ..Default::default()
            };
            write_empty_geometry_file(
                &directory.join("geometry.meta.bin"),
                GeometryFileKind::Meta,
                std::mem::size_of::<GeometryMetaRecord>() as u32,
                bytemuck::bytes_of(&meta),
            );
            let manifest = directory.join("geometry.manifest");
            let text = fs::read_to_string(&manifest)
                .unwrap()
                .replace("owner_count=0", "owner_count=1");
            fs::write(
                &manifest,
                format!(
                    "{text}layers=geometry.layers.txt
"
                ),
            )
            .unwrap();
            let db = Arc::new(ChipViewDb::open(manifest).unwrap());
            assert_eq!(
                db.layer_catalog()
                    .iter()
                    .map(|layer| layer.name.as_str())
                    .collect::<Vec<_>>(),
                ["M1"]
            );
            assert_eq!(
                db.owner_for_shape(db.find_shape(1).unwrap())
                    .unwrap()
                    .owner_type,
                OwnerType::InstanceBBox as u8
            );
            (directory, db)
        };
        let (current_dir, current) = fixture("diff-current-instance", moved);
        let (baseline_dir, baseline) = fixture("diff-baseline-instance", RECT);
        let layers = layer_ui_states_from_summaries(
            current.layer_catalog(),
            &BTreeMap::new(),
            chip_display::ColorTheme::Vivid,
        );
        let ctx = egui::Context::default();
        let mut diff = LayoutDiff::default();
        assert!(diff
            .set_manifest(Some(baseline.snapshot().manifest().path.clone()), &ctx)
            .is_ok());
        let deadline = Instant::now() + Duration::from_secs(3);
        while diff.poll_load(&current) != Some(Ok(())) {
            assert!(Instant::now() < deadline, "baseline load timed out");
            thread::sleep(Duration::from_millis(5));
        }
        let result = loop {
            let Some(result) = diff.update_cache(&current, &layers, VIEWPORT, 1, &ctx) else {
                assert!(Instant::now() < deadline, "comparison timed out");
                thread::sleep(Duration::from_millis(5));
                continue;
            };
            break result;
        };
        assert_eq!(
            (result.totals.added, result.totals.removed, result.truncated),
            (1, 1, false)
        );
        assert_eq!(
            result
                .shapes
                .iter()
                .map(|shape| (shape.change, shape.bbox))
                .collect::<Vec<_>>(),
            [(Change::Added, moved), (Change::Removed, RECT)]
        );
        drop((diff, current, baseline));
        fs::remove_dir_all(current_dir).unwrap();
        fs::remove_dir_all(baseline_dir).unwrap();
    }
}
