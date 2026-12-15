use super::*;
use crate::cell_style::{classify_db_instance, CellKind};
use chipgeom_format::{
    ClockEdgeRecord, ClockNodeKind, ClockNodeRecord, ClockRecord, ClockTimingRecord,
    ClockTreeMetaRecord, GeometryFileKind as F, GeometryMetaRecord, GeometryNameRecord,
    GeometrySidMapRecord, CLOCK_NODE_SINK, CLOCK_TREE_SCHEMA_VERSION,
};

fn records<T: bytemuck::Pod>(dir: &Path, name: &str, kind: F, rows: &[T]) {
    write_empty_geometry_file(
        &dir.join(format!("geometry.{name}.bin")),
        kind,
        size_of::<T>() as u32,
        bytemuck::cast_slice(rows),
    );
}

pub(in crate::app) fn snapshot(dir: &Path, cases: &[(&str, &str, CellKind)]) -> ChipViewDb {
    write_empty_snapshot(dir, false);
    let mut names = Vec::new();
    let mut index = Vec::new();
    let mut shapes = Vec::new();
    let mut owners = Vec::new();
    let mut sidmap = Vec::new();
    for (i, &(name, master, _)) in cases.iter().enumerate() {
        let id = i as u64 + 1;
        for (kind, text) in [
            (OwnerType::InstanceBBox as u8, name.to_owned()),
            (0, format!("master:{master}")),
        ] {
            index.push(GeometryNameRecord {
                owner_id: id,
                owner_type: kind,
                name_offset: names.len() as u64,
                name_size: text.len() as u32,
                ..Default::default()
            });
            names.extend_from_slice(text.as_bytes());
        }
        let owner = OwnerRef {
            owner_id: id,
            owner_type: OwnerType::InstanceBBox as u8,
            path0: i as u32,
            name_id: index.len() as u32,
            ..Default::default()
        };
        let x = i as i32 * 10_000;
        shapes.push(ShapeRecord {
            id,
            owner_index: i as u32,
            layer_id: LAYOUT_GEOMETRY_LAYER,
            kind: ShapeKind::Rect as u8,
            state: chipgeom_format::ShapeState::Alive as u8,
            bbox: Rect32 {
                lx: x,
                ly: 0,
                hx: x + 8000,
                hy: 8000,
            },
            ..Default::default()
        });
        owners.push(owner);
        sidmap.push(GeometrySidMapRecord {
            shape_id: id,
            owner,
        });
    }
    for i in 0..cases.len() {
        let parent = shapes[i];
        for layer_id in [2, 3, 4] {
            for kind in [OwnerType::InstancePinPortShape, OwnerType::Obs] {
                let id = shapes.len() as u64 + 1;
                let owner = OwnerRef {
                    path0: i as u32,
                    owner_type: kind as u8,
                    ..Default::default()
                };
                shapes.push(ShapeRecord {
                    id,
                    layer_id,
                    owner_index: owners.len() as u32,
                    ..parent
                });
                owners.push(owner);
                sidmap.push(GeometrySidMapRecord {
                    shape_id: id,
                    owner,
                });
            }
        }
    }
    let n = shapes.len();
    let meta = GeometryMetaRecord {
        shape_count: n as u64,
        owner_count: n as u64,
        name_record_count: index.len() as u64,
        name_payload_size: names.len() as u64,
        next_shape_id: n as u64 + 1,
        ..Default::default()
    };
    records(
        dir,
        "view",
        F::View,
        &[chipgeom_format::GeometryViewTileRecord::default()],
    );
    records(dir, "meta", F::Meta, &[meta]);
    records(dir, "owners", F::Owners, &owners);
    records(dir, "shapes", F::Shapes, &shapes);
    records(dir, "sidmap", F::SidMap, &sidmap);
    records(dir, "name_index", F::NameIndex, &index);
    records(dir, "names", F::Names, &names);
    fs::write(dir.join("geometry.masters.txt"), "NAND2\tCORE\tcore\tX\t0\t0\t8\t8\t0\t0\nRAM\tBLOCK\tcore\tX\t0\t0\t8\t8\t0\t0\nPADX\tPAD\tcore\tX\t0\t0\t8\t8\t0\t0\nCORNER\tENDCAP BOTTOMLEFT\tcore\tX\t0\t0\t8\t8\t0\t0\n").unwrap();
    fs::write(dir.join("geometry.layers.txt"), "2\t2\trouting\tX\t10\t20\t20\tMET2\n3\t3\trouting\tX\t10\t20\t20\tMET3\n4\t4\trouting\tX\t10\t20\t20\tMET4\n").unwrap();
    let path = dir.join("geometry.manifest");
    let mut manifest = fs::read_to_string(&path)
        .unwrap()
        .replace("shape_count=0", &format!("shape_count={n}"))
        .replace("owner_count=0", &format!("owner_count={n}"));
    manifest.push_str("layers=geometry.layers.txt\n");
    let meta = ClockTreeMetaRecord {
        schema_version: CLOCK_TREE_SCHEMA_VERSION,
        clock_count: 1,
        node_count: 2,
        string_size: 10,
        ..Default::default()
    };
    let clock = ClockRecord {
        node_count: 2,
        master_clock_id: u32::MAX,
        ..Default::default()
    };
    let bytes = [bytemuck::bytes_of(&meta), bytemuck::bytes_of(&clock)].concat();
    write_empty_geometry_file(
        &dir.join("geometry.clock_tree.meta.bin"),
        F::ClockTreeMeta,
        size_of::<ClockTreeMetaRecord>() as u32,
        &bytes,
    );
    records(
        dir,
        "clock_tree.nodes",
        F::ClockTreeNodes,
        &[
            ClockNodeRecord {
                kind: ClockNodeKind::BufferOutput as u8,
                instance_size: 6,
                ..Default::default()
            },
            ClockNodeRecord {
                node_id: 1,
                kind: ClockNodeKind::Sink as u8,
                flags: CLOCK_NODE_SINK,
                instance_offset: 6,
                instance_size: 4,
                ..Default::default()
            },
        ],
    );
    records::<ClockEdgeRecord>(dir, "clock_tree.edges", F::ClockTreeEdges, &[]);
    records::<ClockTimingRecord>(dir, "clock_tree.timing", F::ClockTreeTiming, &[]);
    records(
        dir,
        "clock_tree.strings",
        F::ClockTreeStrings,
        b"driversink",
    );
    manifest.push_str(&format!(
        "clock_tree_schema_version={CLOCK_TREE_SCHEMA_VERSION}\n"
    ));
    for name in ["meta", "nodes", "edges", "timing", "strings"] {
        manifest.push_str(&format!(
            "clock_tree_{name}=geometry.clock_tree.{name}.bin\n"
        ));
    }
    fs::write(&path, manifest).unwrap();
    ChipViewDb::open(path).unwrap()
}

#[test]
fn snapshot_instances_share_replay_classes_counts_and_render_styles() {
    use CellKind::*;
    let cases = [
        ("fill", "FILL16", Filler),
        ("cap", "FILLCAP", Decap),
        ("tap", "TAPX", TapTie),
        ("gate", "NAND2", Logic),
        ("sink", "DFFX", Sequential),
        ("buffer", "BUFX", Buffer),
        ("driver", "BUFX", Clock),
        ("cts_1", "INVX", Clock),
        ("cts_mem", "RAM", Macro),
        ("pad", "PADX", IoCell),
        ("corner", "CORNER", IoCell),
    ];
    let dir = temp_snapshot_dir("cell-classes");
    let db = snapshot(&dir, &cases);
    let clocks = db_clock_drivers(&db);
    assert_eq!(*clocks, ["driver".to_owned()].into());
    let counts =
        drawing_shape_category_counts(&db, Arc::new(SpecialInstancePaths::from_db(&db))).objects;
    let mut viewer = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        db,
        false,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::Gpu,
    );
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 120_000,
        hy: 10_000,
    };
    let layers = LayerRenderIndex::new(&viewer.layers);
    let instances = viewer.build_3d_instances(world, world, &[LAYOUT_GEOMETRY_LAYER], false);
    let mut colors = BTreeSet::new();
    for (i, &(name, _, kind)) in cases.iter().enumerate() {
        let shape = viewer.db.find_shape(i as u64 + 1).unwrap();
        let owner = viewer.db.owner_for_shape(shape).unwrap();
        assert_eq!(
            classify_db_instance(&viewer.db, owner, Some(&clocks)),
            kind,
            "{name}"
        );
        let category = drawing_category_for_owner_with_context(
            &viewer.db,
            owner,
            Some(&clocks),
            &viewer.special_paths,
        )
        .unwrap();
        assert_eq!(category.instance_class(), Some(kind));
        assert_eq!(
            counts[&category],
            cases.iter().filter(|case| case.2 == kind).count()
        );
        let style = visible_style_for_shape_fast(
            shape,
            Some(owner),
            Some(OwnerType::InstanceBBox),
            Some(category),
            &layers,
        )
        .unwrap();
        assert_eq!(&style.rgba[..3], &kind.color_2d().to_array()[..3]);
        colors.insert([style.rgba[0], style.rgba[1], style.rgba[2]]);
        let packed = instances
            .iter()
            .find(|inst| {
                inst.flags & crate::canvas_gpu3d::FLAG_GROUND_GRID == 0
                    && inst.rect_dbu[0] == shape.bbox.lx
            })
            .unwrap();
        assert_eq!(packed.fill_rgba.to_le_bytes(), kind.rgba_3d());
        assert_eq!((packed.z0, packed.z1), kind.z_band_3d());
    }
    assert_eq!(colors.len(), 9);
    let heights =
        [Filler, Decap, TapTie, Logic, Sequential, Buffer, Clock].map(|k| k.z_band_3d().1);
    assert!(heights.windows(2).all(|h| h[0] < h[1]));
    viewer.selected = Some(1);
    let selected = viewer.build_3d_instances(world, world, &[LAYOUT_GEOMETRY_LAYER], false);
    let overlay = selected
        .iter()
        .find(|s| s.flags & crate::canvas_gpu3d::FLAG_SELECTED != 0)
        .unwrap();
    assert_eq!(&overlay.fill_rgba.to_le_bytes()[..3], &[76, 196, 255]);
    assert_eq!((overlay.z0, overlay.z1), Filler.z_band_3d());
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn special_details_follow_instance_layer_and_zoom_controls() {
    use crate::cell_style::{
        special_detail_rgba_2d, special_detail_rgba_3d, special_detail_z_band,
    };
    let cases = [
        ("mem", "RAM", CellKind::Macro),
        ("pad", "PADX", CellKind::IoCell),
        ("gate", "NAND2", CellKind::Logic),
    ];
    let dir = temp_snapshot_dir("special-detail-layers");
    let db = snapshot(&dir, &cases);
    let mut viewer = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        db,
        true,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    let world = viewer.stats.bbox.unwrap();
    let ids = [LAYOUT_GEOMETRY_LAYER, 2, 3, 4];
    viewer.zoom = 1.;
    viewer.rebuild_layer_stack();
    set_layer_visibility(&mut viewer.layers, true);
    let ctx = egui::Context::default();
    let _ = ctx.run(egui::RawInput::default(), |_| {});
    let gpu = gpu_layers::GpuLayerVisibility::new(&viewer.layers);
    let key = gpu.buffer_key(1, 0, 0, 0);
    viewer
        .gpu_tile_worker
        .set_view_state(1, key.layer_visibility_hash);
    viewer.gpu_tile_worker.set_active_tiles([key].into());
    viewer
        .gpu_tile_worker
        .request(
            key,
            world,
            &viewer.layers,
            &LayerRenderIndex::new(&viewer.layers),
        )
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let tile = loop {
        if let Some((_, tile)) = viewer.gpu_tile_worker.poll().pop() {
            break tile;
        }
        assert!(Instant::now() < deadline, "expected geometry tile");
        thread::sleep(Duration::from_millis(5));
    };
    for layer in [2, 3, 4] {
        let slot = LayerRenderIndex::new(&viewer.layers).gpu_slot(layer);
        let colors: Vec<_> = tile
            .instances
            .iter()
            .filter(|i| i.pattern_bits >> 24 == u32::from(slot))
            .filter(|i| {
                [
                    DrawingCategory::InstanceMacro as u32,
                    DrawingCategory::InstanceIo as u32,
                ]
                .contains(&((i.pattern_bits >> 18) & 31))
            })
            .map(|i| i.fill_rgba.to_le_bytes())
            .collect();
        let expected = [false, false, true, true]
            .map(|pin| special_detail_rgba_2d(layer, &format!("MET{layer}"), pin));
        assert_eq!(colors, expected);
    }
    for (met4, macros, pads) in [
        (true, true, true),
        (false, true, true),
        (true, false, true),
        (true, true, false),
    ] {
        for layer in &mut viewer.layers {
            layer.visible = layer.layer_id != 4 || met4;
        }
        viewer
            .object_visibility
            .set_category_visible(DrawingCategory::InstanceMacro, macros);
        viewer
            .object_visibility
            .set_category_visible(DrawingCategory::InstanceIo, pads);
        let layers = LayerRenderIndex::new(&viewer.layers);
        let packed = viewer.build_3d_instances(world, world, &ids, false);
        let mut expected_count = 1; // ground grid
        for shape in viewer.db.snapshot().shapes() {
            let owner = viewer.db.owner_for_shape(shape).unwrap();
            let ty = OwnerType::from_raw(owner.owner_type);
            let pin = ty == Some(OwnerType::InstancePinPortShape);
            let bbox = ty == Some(OwnerType::InstanceBBox);
            let (expected_category, enabled) = match owner.path0 {
                0 => (DrawingCategory::InstanceMacro, macros),
                1 => (DrawingCategory::InstanceIo, pads),
                _ if bbox => (DrawingCategory::InstanceLogic, true),
                _ if pin => (DrawingCategory::IoPins, false),
                _ => (DrawingCategory::Obstructions, false),
            };
            let cat = drawing_category_for_owner_with_context(
                &viewer.db,
                owner,
                None,
                &viewer.special_paths,
            );
            assert_eq!(cat, Some(expected_category));
            let visible = enabled && (shape.layer_id != 4 || met4);
            assert_eq!(
                shape_is_visible_fast(shape, ty, cat, &layers, &viewer.object_visibility),
                visible
            );
            if !visible {
                continue;
            }
            expected_count += 1;

            if bbox {
                continue;
            }
            let layer = shape.layer_id;
            let name = format!("MET{layer}");
            let style = visible_style_for_shape_fast(shape, Some(owner), ty, cat, &layers).unwrap();
            assert_eq!(style.rgba, special_detail_rgba_2d(layer, &name, pin));
            assert_eq!(
                style.frame_rgba,
                [
                    style.rgba[0],
                    style.rgba[1],
                    style.rgba[2],
                    if pin { 245 } else { 165 }
                ]
            );
            assert_eq!(
                (style.fill_pattern, style.line_width_px),
                (FillPattern::Solid, 1)
            );
            let band = viewer.layer_stack.band(layer).unwrap();
            let zs = special_detail_z_band(band.z0, band.z1, pin);
            let inset = if pin { 0 } else { 120 };
            let rect = [
                shape.bbox.lx + inset,
                inset,
                shape.bbox.hx - inset,
                8000 - inset,
            ];
            let inst = packed
                .iter()
                .find(|i| i.rect_dbu == rect && (i.z0, i.z1) == zs)
                .unwrap();
            assert_eq!(
                inst.fill_rgba.to_le_bytes(),
                special_detail_rgba_3d(layer, &name, pin)
            );
            assert_eq!(inst.flags & crate::canvas_gpu3d::FLAG_REPLAY_FULL_LAYERS, 0);
        }
        viewer.visibility_rules_cache.layer_index = layers;
        let request = viewer.cpu_scene_request(
            &ctx,
            world,
            world,
            egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(640., 480.)),
            ids.to_vec(),
            egui::Color32::BLACK,
            false,
        );
        assert_eq!(
            cpu_scene::build_scene(&request, || true).unwrap().drawn,
            expected_count - 1
        );
        assert_eq!(packed.len(), expected_count);
        let uniform = crate::canvas_gpu::CanvasUniform {
            layer_visibility_mask: gpu_layers::GpuLayerVisibility::new(&viewer.layers).mask,
            visibility_mask: viewer.object_visibility.gpu_visibility_mask(),
            show_context: 0,
            ..bytemuck::Zeroable::zeroed()
        };
        assert_eq!(tile.visible_count(&uniform), expected_count - 1);
    }
    // The CPU all-visible fast path still needs categories for detail styling and zoom.
    viewer.object_visibility.set_all_visible(true);
    set_layer_visibility(&mut viewer.layers, true);
    viewer.visibility_rules_cache.layer_index = LayerRenderIndex::new(&viewer.layers);
    let request = viewer.cpu_scene_request(
        &ctx,
        world,
        world,
        egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(640., 480.)),
        ids.to_vec(),
        egui::Color32::BLACK,
        false,
    );
    // Three parents, twelve special details, and the three standard-cell pins.
    assert_eq!(cpu_scene::build_scene(&request, || true).unwrap().drawn, 18);
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn each_cell_class_has_an_independent_gpu_visibility_bit() {
    assert!(
        DrawingCategory::ALL.len() < crate::canvas_gpu::UNCATEGORIZED_DRAWING_CATEGORY as usize
    );
    let mut visibility = ObjectVisibility::default();
    let all = visibility.gpu_visibility_mask();
    for category in DrawingCategory::ALL
        .into_iter()
        .filter(|c| c.instance_class().is_some())
    {
        visibility.set_category_visible(category, false);
        assert_eq!(all ^ visibility.gpu_visibility_mask(), 1 << category as u8);
        visibility.set_category_visible(category, true);
        assert_eq!(all, visibility.gpu_visibility_mask());
    }
}

#[test]
fn strided_3d_reserves_visible_footprints_and_details() {
    let mut cases = vec![("gate", "NAND2", CellKind::Logic); 35];
    cases.extend([
        ("pad", "PADX", CellKind::IoCell),
        ("mem", "RAM", CellKind::Macro),
    ]);
    let dir = temp_snapshot_dir("strided-special-cells");
    let db = snapshot(&dir, &cases);
    let mut viewer = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        db,
        true,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::Gpu,
    );
    set_layer_visibility(&mut viewer.layers, true);
    let world = viewer.stats.bbox.unwrap();
    for macro_visible in [true, false] {
        viewer
            .object_visibility
            .set_category_visible(DrawingCategory::InstanceMacro, macro_visible);
        viewer
            .layers
            .iter_mut()
            .find(|l| l.layer_id == 3)
            .unwrap()
            .visible = false;
        // Layer 3 is hidden, layer 4 is absent from the query.
        let query = [LAYOUT_GEOMETRY_LAYER, 2, 3];
        let build = gpu3d_instances::BuildInput::new(&viewer);
        let full = build
            .build_exact_instances(world, world, &query, 1000, &|| false)
            .unwrap();
        for budget in [18, 9] {
            let sampled = build
                .build_exact_instances(world, world, &query, budget, &|| false)
                .unwrap();
            assert!(sampled.len() <= budget + 1);
            let special = |items: &[crate::canvas_gpu3d::GpuShapeInstance3d]| {
                items
                    .iter()
                    .filter(|i| i.rect_dbu[0] >= 350_000)
                    .map(|i| (i.rect_dbu, i.fill_rgba, i.z0.to_bits()))
                    .collect::<BTreeSet<_>>()
            };
            let expected = special(&full);
            let actual = special(&sampled);
            let footprints = 1 + usize::from(macro_visible);
            assert_eq!(expected.len(), 3 * footprints);
            assert!(actual.is_subset(&expected));
            assert_eq!(actual.len(), expected.len().min(budget / 3));
            for kind in [CellKind::IoCell, CellKind::Macro]
                .into_iter()
                .take(footprints)
            {
                assert!(sampled
                    .iter()
                    .any(|i| i.fill_rgba.to_le_bytes() == kind.rgba_3d()));
            }
        }
    }
    drop(viewer);
    fs::remove_dir_all(dir).unwrap();
}
