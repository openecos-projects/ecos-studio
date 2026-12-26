//! GPU 2D/3D offscreen pixel parity and real-design full-feature v1 vs v2 verification.
use super::*;
use crate::canvas_gpu::{
    render_offscreen_2d_rgba, split_world_center, CanvasUniform, MIN_SHAPE_SCREEN_SIZE,
    PATTERN_FRAME_FADE_SIZE_PX, PATTERN_MIN_SIZE_PX,
};
use crate::canvas_gpu3d::{die_diagonal, render_offscreen_3d_rgba, CanvasUniform3d, ShadingStyle};
use crate::v2_fixture::calibration;
use std::path::Path;

fn test_viewer(db: ChipViewDb) -> LoadedViewer {
    LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        db,
        false,
        false,
        None,
        None,
        None,
        Default::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    )
}

fn pixel_diff_stats(a: &[u8], b: &[u8]) -> (usize, u8) {
    assert_eq!(a.len(), b.len());
    let mut diff_px = 0usize;
    let mut max_ch = 0u8;
    for (pa, pb) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        if pa != pb {
            diff_px += 1;
            for i in 0..4 {
                max_ch = max_ch.max(pa[i].abs_diff(pb[i]));
            }
        }
    }
    (diff_px, max_ch)
}

fn uniform_2d_for_bbox(bbox: Rect32, width: u32, height: u32) -> CanvasUniform {
    let cx = (f64::from(bbox.lx) + f64::from(bbox.hx)) * 0.5;
    let cy = (f64::from(bbox.ly) + f64::from(bbox.hy)) * 0.5;
    let (center_i, center_f) = split_world_center([cx, cy]);
    let w_dbu = (f64::from(bbox.hx) - f64::from(bbox.lx)).max(1.0);
    let h_dbu = (f64::from(bbox.hy) - f64::from(bbox.ly)).max(1.0);
    let scale = (f64::from(width) / w_dbu).min(f64::from(height) / h_dbu) as f32;
    CanvasUniform {
        layer_visibility_mask: [u32::MAX; 4],
        world_center_dbu_i: center_i,
        world_center_dbu_frac: center_f,
        canvas_center_px: [width as f32 * 0.5, height as f32 * 0.5],
        scale_px_per_dbu: scale,
        pixels_per_point: 1.0,
        pattern_min_size_px: PATTERN_MIN_SIZE_PX,
        min_shape_screen_size: MIN_SHAPE_SCREEN_SIZE,
        screen_size_px: [width as f32, height as f32],
        is_interacting: 0.0,
        global_alpha: 1.0,
        visibility_mask: u32::MAX,
        show_context: 1,
        pattern_frame_fade_size_px: PATTERN_FRAME_FADE_SIZE_PX,
        reserved: [0; 3],
    }
}

fn uniform_3d_for_viewport(
    world: Rect32,
    viewport: Rect32,
    width: u32,
    height: u32,
    z_max: f32,
) -> CanvasUniform3d {
    let mut camera = crate::camera3d::OrbitCamera::default();
    let cx = (f32::from(viewport.lx as i16) * 0.0)
        + ((f64::from(viewport.lx) + f64::from(viewport.hx)) * 0.5) as f32;
    let cy = ((f64::from(viewport.ly) + f64::from(viewport.hy)) * 0.5) as f32;
    let span = (f64::from(viewport.hx) - f64::from(viewport.lx))
        .max(f64::from(viewport.hy) - f64::from(viewport.ly))
        .max(1.0) as f32;
    camera.target = crate::camera3d::Vec3::new(cx, cy, z_max * 0.3);
    camera.distance = span * 1.15;
    camera.yaw = 0.65;
    camera.pitch = 0.68;
    let _ = die_diagonal(world);
    CanvasUniform3d::from_camera(
        camera,
        width as f32 / height as f32,
        [0.08, 0.09, 0.12, 1.0],
        true,
        true,
        crate::slice3d::Slice3d::default().bounds(world, z_max.max(100.0)),
        ShadingStyle::ALL[0],
        chip_display::LightingPreset::Studio,
        1.5,
    )
}

#[test]
#[cfg_attr(not(feature = "render-pixel-tests"), ignore)]
fn gpu_2d_and_3d_v1_vs_v2_calibration_parity() {
    calibration::pair(|flat, instanced| {
        let bbox = crate::v2_fixture::WORLD;
        let layers: Vec<_> = (1..=3)
            .map(|i| crate::app::tests::layer_state(i, true))
            .collect();
        let tile_v1 = gpu_tile_worker::build_tile_for_test(&flat, &layers, bbox);
        let tile_v2 = gpu_tile_worker::build_tile_for_test(&instanced, &layers, bbox);
        assert_eq!(tile_v1.instances.len(), tile_v2.instances.len());
        assert_eq!(tile_v1.visibility_counts, tile_v2.visibility_counts);
        assert_eq!(
            bytemuck::cast_slice::<_, u8>(&tile_v1.instances),
            bytemuck::cast_slice::<_, u8>(&tile_v2.instances),
            "2D GPU instance buffers diverged between v1 and v2"
        );

        let u2d = uniform_2d_for_bbox(bbox, 960, 256);
        let Some((adapter2d, px2d_v1)) =
            render_offscreen_2d_rgba(&tile_v1.instances, u2d, 960, 256)
        else {
            eprintln!("Skipping GPU 2D calibration parity: no wgpu adapter");
            return;
        };
        let (_, px2d_v2) = render_offscreen_2d_rgba(&tile_v2.instances, u2d, 960, 256).unwrap();
        let (diff2d, max2d) = pixel_diff_stats(&px2d_v1, &px2d_v2);
        eprintln!(
            "GPU 2D calibration parity on {adapter2d}: instances={} diff_px={diff2d} max_ch={max2d}",
            tile_v2.instances.len()
        );
        assert!(px2d_v2.iter().any(|&b| b != 0), "GPU 2D render was blank");
        assert_eq!(
            diff2d, 0,
            "GPU 2D v1 vs v2 pixel mismatch: {diff2d} px (max={max2d})"
        );

        let mut viewer_v1 = test_viewer(flat);
        let mut viewer_v2 = test_viewer(instanced);
        viewer_v1.rebuild_layer_stack();
        viewer_v2.rebuild_layer_stack();
        let q_layers: Vec<LayerId> = viewer_v1.layers.iter().map(|l| l.layer_id).collect();
        let inst3d_v1 = gpu3d_instances::BuildInput::base(&viewer_v1)
            .build_3d_instances(bbox, bbox, &q_layers, None, &|| false)
            .unwrap();
        let inst3d_v2 = gpu3d_instances::BuildInput::base(&viewer_v2)
            .build_3d_instances(bbox, bbox, &q_layers, None, &|| false)
            .unwrap();
        assert_eq!(inst3d_v1.len(), inst3d_v2.len());
        let u3d = uniform_3d_for_viewport(bbox, bbox, 640, 480, viewer_v1.layer_stack.height());
        let (adapter3d, px3d_v1) = render_offscreen_3d_rgba(&inst3d_v1, u3d, 640, 480).unwrap();
        let (_, px3d_v2) = render_offscreen_3d_rgba(&inst3d_v2, u3d, 640, 480).unwrap();
        let (diff3d, max3d) = pixel_diff_stats(&px3d_v1, &px3d_v2);
        eprintln!(
            "GPU 3D calibration parity on {adapter3d}: instances={} diff_px={diff3d} max_ch={max3d}",
            inst3d_v2.len()
        );
        assert_eq!(
            diff3d, 0,
            "GPU 3D v1 vs v2 pixel mismatch: {diff3d} px (max={max3d})"
        );
    });
}

#[test]
fn begin_edit_drag_respects_hidden_v2_instance_category() {
    crate::v2_fixture::pair(|_, instanced| {
        let mut viewer = test_viewer(instanced);
        // ShapeId 4 is U1 (InstanceMacro BBox) in v2_fixture.
        viewer.select_shape(Some(4));
        let prim = viewer.db.resolve_shape_id(4).unwrap();
        let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(800.0, 600.0));
        let world = crate::v2_fixture::WORLD;
        let center =
            world_to_screen_rect(prim.bbox, world, canvas, viewer.zoom, viewer.pan).center();
        // Hide InstanceMacro category without clearing selection manually.
        viewer
            .object_visibility
            .set_category_visible(DrawingCategory::InstanceMacro, false);
        // Synthesized ShapeRecord has owner_index == u32::MAX, so resolve_shape_id is essential.
        assert!(
            !viewer.begin_edit_drag_for_test(center, world, canvas),
            "begin_edit_drag must reject dragging a v2 instance whose object category is hidden"
        );
        viewer
            .object_visibility
            .set_category_visible(DrawingCategory::InstanceMacro, true);
        assert!(
            viewer.begin_edit_drag_for_test(center, world, canvas),
            "begin_edit_drag must allow dragging a visible v2 instance"
        );
    });
}

#[test]
#[ignore]
fn real_designs_full_feature_and_gpu_parity() {
    let dir = std::env::var("ECOS_REAL_GOLDEN_DIR")
        .expect("Set ECOS_REAL_GOLDEN_DIR to directory containing <name>_v1 and <name>_v2");
    let root = Path::new(&dir);
    let mut designs = vec!["s35932", "croc_medium", "ysyx210340"];
    if root.join("croc_clk_v1/geometry.manifest").is_file()
        && root.join("croc_clk_v2/geometry.manifest").is_file()
    {
        designs.push("croc_clk");
    }

    for name in designs {
        let m1 = root.join(format!("{name}_v1/geometry.manifest"));
        let m2 = root.join(format!("{name}_v2/geometry.manifest"));
        let db1 = ChipViewDb::open(&m1).unwrap_or_else(|e| panic!("open {m1:?}: {e}"));
        let db2 = ChipViewDb::open(&m2).unwrap_or_else(|e| panic!("open {m2:?}: {e}"));

        // 1. Core stats, Viewer construction & synthesized LOD tiles
        let c1 = drawing_category_counts(
            &db1,
            db1.unrouted_net_guides(),
            Arc::new(SpecialInstancePaths::from_db(&db1)),
        );
        let c2 = drawing_category_counts(
            &db2,
            db2.unrouted_net_guides(),
            Arc::new(SpecialInstancePaths::from_db(&db2)),
        );
        assert_eq!(c1.objects, c2.objects, "{name} drawing object counts");
        assert_eq!(
            c1.shapes, c2.shapes,
            "{name} drawing per-layer shape counts"
        );
        let mut v1 = test_viewer(db1);
        let mut v2 = test_viewer(db2);
        v1.rebuild_layer_stack();
        v2.rebuild_layer_stack();
        let db1 = &v1.db;
        let db2 = &v2.db;

        assert_eq!(
            db1.stats().shape_count,
            db2.stats().shape_count,
            "{name} shape_count"
        );
        assert_eq!(db1.stats().bbox, db2.stats().bbox, "{name} bbox");
        assert_eq!(
            db1.view_tile_count(),
            db2.view_tile_count(),
            "{name} view_tile_count"
        );
        let world = db1.stats().bbox.unwrap();
        let all_layer_ids: Vec<LayerId> = v1.layers.iter().map(|l| l.layer_id).collect();
        for lod in 0..=3u8 {
            let t1: usize = all_layer_ids
                .iter()
                .map(|&lid| db1.query_view_tiles(lod, lid, world).len())
                .sum();
            let t2: usize = all_layer_ids
                .iter()
                .map(|&lid| db2.query_view_tiles(lod, lid, world).len())
                .sum();
            assert_eq!(t1, t2, "{name} LOD {lod} tile count");
        }

        // 2. Unrouted net guides parity
        let g1 = db1.unrouted_net_guides();
        let g2 = db2.unrouted_net_guides();
        assert_eq!(g1.len(), g2.len(), "{name} unrouted_net_guides len");
        let g1_pins: usize = g1.iter().map(|g| g.pin_centers.len()).sum();
        let g2_pins: usize = g2.iter().map(|g| g.pin_centers.len()).sum();
        assert_eq!(g1_pins, g2_pins, "{name} unrouted_net_guides pin_centers");

        // 3. Search parity (instances and nets; v2 omits separate shape_ids for per-pin/OBS details)
        for query in ["VDD", "VSS", "clk", "sram", "u_", "reg"] {
            let re = regex::Regex::new(query).unwrap();
            let inst_types = [OwnerType::InstanceBBox];
            let s1 = db1
                .query_owner_name_pattern_bounded(&re, Some(&inst_types), 50, || true)
                .unwrap();
            let s2 = db2
                .query_owner_name_pattern_bounded(&re, Some(&inst_types), 50, || true)
                .unwrap();
            assert_eq!(
                s1.truncated, s2.truncated,
                "{name} instance search({query:?}) truncated"
            );
            assert_eq!(
                s1.shape_ids.len(),
                s2.shape_ids.len(),
                "{name} instance search({query:?}) len"
            );
            let wire_types = [OwnerType::NetWireSegment, OwnerType::SpecialWireSegment];
            let w1 = db1
                .query_owner_name_pattern_bounded(&re, Some(&wire_types), 50, || true)
                .unwrap();
            let w2 = db2
                .query_owner_name_pattern_bounded(&re, Some(&wire_types), 50, || true)
                .unwrap();
            assert_eq!(
                w1.truncated, w2.truncated,
                "{name} wire search({query:?}) truncated"
            );
            assert_eq!(
                w1.shape_ids.len(),
                w2.shape_ids.len(),
                "{name} wire search({query:?}) len"
            );
        }

        // 4. ClockTree parity (if present)
        let ct1 = db1.clock_tree().unwrap();
        let ct2 = db2.clock_tree().unwrap();
        assert_eq!(ct1.is_some(), ct2.is_some(), "{name} clock_tree presence");
        if let (Some(c1), Some(c2)) = (ct1, ct2) {
            assert_eq!(c1.nodes.len(), c2.nodes.len(), "{name} clock_tree nodes");
            assert_eq!(c1.edges.len(), c2.edges.len(), "{name} clock_tree edges");
            eprintln!(
                "  [{name}] ClockTree OK: nodes={} edges={}",
                c2.nodes.len(),
                c2.edges.len()
            );
        }

        // 6. GPU 2D close-up tile instance & RTX 4090 offscreen pixel parity
        let cx = (world.lx + world.hx) / 2;
        let cy = (world.ly + world.hy) / 2;
        let half_w = ((world.hx - world.lx) / 20).max(2000);
        let half_h = ((world.hy - world.ly) / 20).max(2000);
        let closeup = Rect32 {
            lx: cx - half_w,
            ly: cy - half_h,
            hx: cx + half_w,
            hy: cy + half_h,
        };
        let tile1 = gpu_tile_worker::build_tile_for_test(&v1.db, &v1.layers, closeup);
        let tile2 = gpu_tile_worker::build_tile_for_test(&v2.db, &v2.layers, closeup);
        assert_eq!(
            tile1.visibility_counts, tile2.visibility_counts,
            "{name} 2D GPU tile visibility counts"
        );
        assert_eq!(
            tile1.instances.len(),
            tile2.instances.len(),
            "{name} 2D GPU tile instance count"
        );
        assert_eq!(
            tile1.labels.len(),
            tile2.labels.len(),
            "{name} 2D GPU tile label count"
        );
        let u2d = uniform_2d_for_bbox(closeup, 1024, 1024);
        let (adapter2d, px2d_1) = render_offscreen_2d_rgba(&tile1.instances, u2d, 1024, 1024)
            .expect("RTX 4090 2D GPU adapter required");
        let (_, px2d_2) = render_offscreen_2d_rgba(&tile2.instances, u2d, 1024, 1024).unwrap();
        let (diff2d, max2d) = pixel_diff_stats(&px2d_1, &px2d_2);

        // 7. GPU 3D Exact (close-up) & 3D Overview (full die) on RTX 4090
        let q_layers: Vec<LayerId> = v1.layers.iter().map(|l| l.layer_id).collect();
        let exact3d_1 = gpu3d_instances::BuildInput::base(&v1)
            .build_3d_instances(world, closeup, &q_layers, None, &|| false)
            .unwrap();
        let exact3d_2 = gpu3d_instances::BuildInput::base(&v2)
            .build_3d_instances(world, closeup, &q_layers, None, &|| false)
            .unwrap();
        assert_eq!(
            exact3d_1.len(),
            exact3d_2.len(),
            "{name} 3D exact instance count"
        );
        let mut s3d_1: Vec<[u8; size_of::<crate::canvas_gpu3d::GpuShapeInstance3d>()]> = exact3d_1
            .iter()
            .map(|inst| bytemuck::bytes_of(inst).try_into().unwrap())
            .collect();
        let mut s3d_2: Vec<[u8; size_of::<crate::canvas_gpu3d::GpuShapeInstance3d>()]> = exact3d_2
            .iter()
            .map(|inst| bytemuck::bytes_of(inst).try_into().unwrap())
            .collect();
        s3d_1.sort_unstable();
        s3d_2.sort_unstable();
        let exact3d_multiset_eq = s3d_1 == s3d_2;
        let u3d_exact = uniform_3d_for_viewport(world, closeup, 1024, 768, v1.layer_stack.height());
        let (adapter3d, px3d_e1) =
            render_offscreen_3d_rgba(&exact3d_1, u3d_exact, 1024, 768).unwrap();
        let (_, px3d_e2) = render_offscreen_3d_rgba(&exact3d_2, u3d_exact, 1024, 768).unwrap();
        let (diff3d_e, max3d_e) = pixel_diff_stats(&px3d_e1, &px3d_e2);

        // Sort both deterministically to separate pure R-tree order coplanar MSAA tie-breaks
        // from any true geometry/material difference.
        let exact3d_1_sorted: Vec<crate::canvas_gpu3d::GpuShapeInstance3d> =
            s3d_1.iter().map(|b| *bytemuck::from_bytes(b)).collect();
        let exact3d_2_sorted: Vec<crate::canvas_gpu3d::GpuShapeInstance3d> =
            s3d_2.iter().map(|b| *bytemuck::from_bytes(b)).collect();
        let (_, px3d_es1) =
            render_offscreen_3d_rgba(&exact3d_1_sorted, u3d_exact, 1024, 768).unwrap();
        let (_, px3d_es2) =
            render_offscreen_3d_rgba(&exact3d_2_sorted, u3d_exact, 1024, 768).unwrap();
        let (diff3d_es, max3d_es) = pixel_diff_stats(&px3d_es1, &px3d_es2);

        let ov3d_1 = gpu3d_instances::BuildInput::base(&v1)
            .build_3d_instances(world, world, &q_layers, Some(2), &|| false)
            .unwrap();
        let ov3d_2 = gpu3d_instances::BuildInput::base(&v2)
            .build_3d_instances(world, world, &q_layers, Some(2), &|| false)
            .unwrap();
        assert!(
            ov3d_2.len() > 1,
            "{name} expected non-empty 3D overview slabs"
        );
        assert_eq!(
            ov3d_1.len(),
            ov3d_2.len(),
            "{name} 3D overview instance count"
        );
        let mut o3d_1: Vec<[u8; size_of::<crate::canvas_gpu3d::GpuShapeInstance3d>()]> = ov3d_1
            .iter()
            .map(|inst| bytemuck::bytes_of(inst).try_into().unwrap())
            .collect();
        let mut o3d_2: Vec<[u8; size_of::<crate::canvas_gpu3d::GpuShapeInstance3d>()]> = ov3d_2
            .iter()
            .map(|inst| bytemuck::bytes_of(inst).try_into().unwrap())
            .collect();
        o3d_1.sort_unstable();
        o3d_2.sort_unstable();
        assert_eq!(
            o3d_1, o3d_2,
            "{name} 3D overview instance multiset diverged!"
        );
        let u3d_ov = uniform_3d_for_viewport(world, world, 1024, 768, v1.layer_stack.height());
        let (_, px3d_o1) = render_offscreen_3d_rgba(&ov3d_1, u3d_ov, 1024, 768).unwrap();
        let (_, px3d_o2) = render_offscreen_3d_rgba(&ov3d_2, u3d_ov, 1024, 768).unwrap();
        let (diff3d_o, max3d_o) = pixel_diff_stats(&px3d_o1, &px3d_o2);

        eprintln!(
            "PASS [{name}] on {adapter2d} / {adapter3d}: shapes={} tiles={} guides={} | GPU2D inst={} diff={diff2d}/{max2d} | GPU3D-exact inst={} multiset_eq={exact3d_multiset_eq} raw_diff={diff3d_e}/{max3d_e} sorted_diff={diff3d_es}/{max3d_es} | GPU3D-overview inst={} diff={diff3d_o}/{max3d_o}",
            v2.db.stats().shape_count,
            v2.db.view_tile_count(),
            g2.len(),
            tile2.instances.len(),
            exact3d_2.len(),
            ov3d_2.len(),
        );
        assert_eq!(diff2d, 0, "{name} GPU 2D pixel diff={diff2d} max={max2d}");
        assert!(
            exact3d_multiset_eq,
            "{name} GPU 3D exact instance multiset diverged!"
        );
        assert_eq!(
            diff3d_es, 0,
            "{name} GPU 3D exact (canonical order) pixel diff={diff3d_es} max={max3d_es}"
        );
        assert_eq!(
            diff3d_o, 0,
            "{name} GPU 3D overview pixel diff={diff3d_o} max={max3d_o}"
        );
    }
}

#[test]
#[ignore]
fn real_multistep_signoff_and_presets_v1_vs_v2_parity() {
    // 1. All 11 StepView::prepare presets across s35932, croc_medium, ysyx210340 (v1 vs v2)
    let golden_dir = std::env::var("ECOS_REAL_GOLDEN_DIR")
        .expect("Set ECOS_REAL_GOLDEN_DIR to golden_snapshots directory");
    let golden_root = Path::new(&golden_dir);
    let step_presets = [
        "pre_floorplan",
        "macro_placement",
        "post_floorplan",
        "placement",
        "cts",
        "filler",
        "drc",
        "routing",
        "sta",
        "power_analysis",
        "EMIR",
    ];
    for name in ["s35932", "croc_medium", "ysyx210340"] {
        let db1 =
            ChipViewDb::open(&golden_root.join(format!("{name}_v1/geometry.manifest"))).unwrap();
        let db2 =
            ChipViewDb::open(&golden_root.join(format!("{name}_v2/geometry.manifest"))).unwrap();
        let sp1 = Arc::new(SpecialInstancePaths::from_db(&db1));
        let sp2 = Arc::new(SpecialInstancePaths::from_db(&db2));
        for step in step_presets {
            let sv1 = step_view::StepView::prepare(&db1, step, Arc::clone(&sp1)).unwrap();
            let sv2 = step_view::StepView::prepare(&db2, step, Arc::clone(&sp2)).unwrap();
            assert_eq!(
                sv1.show_clock_tree, sv2.show_clock_tree,
                "{name} step={step} show_clock_tree"
            );
            assert_eq!(sv1.objects, sv2.objects, "{name} step={step} objects");
            assert_eq!(
                sv1.physical_layers, sv2.physical_layers,
                "{name} step={step} physical_layers"
            );
        }
        eprintln!("PASS [StepView presets x11] {name}: v1 == v2 across all 11 step presets!");
    }

    // 2. Real 21-step ysyx210340 workspace: StepCatalog / LVS / DRC / Antenna / STA Timing / EMIR / RUDY
    let ws_v1_str = std::env::var("ECOS_REAL_WS_V1")
        .expect("Set ECOS_REAL_WS_V1 to real ysyx210340 base50 workspace");
    let ws_v2_str = std::env::var("ECOS_REAL_WS_V2")
        .expect("Set ECOS_REAL_WS_V2 to mirrored v2 ysyx210340 workspace");
    let ws_v1 = Path::new(&ws_v1_str);
    let ws_v2 = Path::new(&ws_v2_str);

    // 2a. StepCatalog discovery on v1 & v2 workspaces
    let catalog_v1 =
        viewer::StepCatalog::discover(&ws_v1.join("18_sta_ecc/output/geometry/geometry.manifest"));
    let catalog_v2 =
        viewer::StepCatalog::discover(&ws_v2.join("18_sta_ecc/output/geometry/geometry.manifest"));
    let steps_v1 = catalog_v1.step_names_for_test();
    let steps_v2 = catalog_v2.step_names_for_test();
    assert!(
        steps_v2.len() >= 7,
        "Expected >= 7 v2 steps discovered in StepCatalog, got {:?}",
        steps_v2
    );
    for s in &steps_v2 {
        assert!(
            steps_v1.contains(s),
            "v2 StepCatalog entry {s:?} missing from v1 StepCatalog {steps_v1:?}"
        );
    }
    eprintln!(
        "PASS [StepCatalog] v1 discovered {} steps, v2 discovered {} mirrored v2 steps: {:?}",
        steps_v1.len(),
        steps_v2.len(),
        steps_v2
    );

    // 2b. Step analysis sidecars parity: LVS, DRC, Antenna, STA, EMIR
    for (dir_name, step_label) in [
        ("13_lvs_ecc", "lvs"),
        ("14_drc_ecc", "drc"),
        ("15_antenna_check_ecc", "antenna_check"),
        ("18_sta_ecc", "sta"),
        ("20_emir_ecc", "emir"),
    ] {
        let m1 = ws_v1
            .join(dir_name)
            .join("output/geometry/geometry.manifest");
        let m2 = ws_v2
            .join(dir_name)
            .join("output/geometry/geometry.manifest");
        let db1 = ChipViewDb::open(&m1).unwrap_or_else(|e| panic!("open {m1:?}: {e}"));
        let db2 = ChipViewDb::open(&m2).unwrap_or_else(|e| panic!("open {m2:?}: {e}"));
        assert_eq!(db1.snapshot().manifest().schema_version, 1);
        assert_eq!(db2.snapshot().manifest().schema_version, 2);

        let a1 = analysis_loader::load_analysis_summary_for_test(Some(step_label), &db1);
        let a2 = analysis_loader::load_analysis_summary_for_test(Some(step_label), &db2);
        assert_eq!(a1, a2, "{dir_name} AnalysisData parity failed!");
        assert!(
            a2.drc_error.is_none(),
            "{dir_name} drc error: {:?}",
            a2.drc_error
        );
        assert!(
            a2.antenna_error.is_none(),
            "{dir_name} antenna error: {:?}",
            a2.antenna_error
        );
        assert!(
            a2.map_error.is_none(),
            "{dir_name} map error: {:?}",
            a2.map_error
        );
        eprintln!("PASS [{dir_name}] AnalysisData v1 == v2: {a2:?}");

        if dir_name == "18_sta_ecc" {
            let feat1 = ws_v1.join("18_sta_ecc/feature");
            let feat2 = ws_v2.join("18_sta_ecc/feature");
            let t1 = timing::TimingPanelState::load(&feat1, &db1);
            let t2 = timing::TimingPanelState::load(&feat2, &db2);
            assert!(t2.has_paths(), "18_sta_ecc must load real STA timing paths");
            assert_eq!(
                t1.analysis().paths.len(),
                t2.analysis().paths.len(),
                "STA path count"
            );
            assert_eq!(
                t1.analysis().corners.len(),
                t2.analysis().corners.len(),
                "STA corner count"
            );
            let check_n = t2.analysis().paths.len().min(10);
            for i in 0..check_n {
                let g1 = t1.resolve_path_summary_for_test(i, &db1).unwrap();
                let g2 = t2.resolve_path_summary_for_test(i, &db2).unwrap();
                assert_eq!(g1.0, g2.0, "STA path[{i}] bbox mismatch");
                assert_eq!(g1.1, g2.1, "STA path[{i}] stage anchor_bboxes mismatch");
                assert_eq!(g1.3, g2.3, "STA path[{i}] missing_anchor_count mismatch");
                assert_eq!(g1.4, g2.4, "STA path[{i}] missing_net_count mismatch");
                assert_eq!(g1.5, g2.5, "STA path[{i}] untrimmed_net_count mismatch");
                assert_eq!(g1.6, g2.6, "STA path[{i}] net_count mismatch");
            }
            eprintln!(
                "PASS [18_sta_ecc Timing] {} paths across {} corners; top {} paths resolved identically (bbox, all stage anchors, nets) on v1 & v2!",
                t2.analysis().paths.len(),
                t2.analysis().corners.len(),
                check_n
            );
        }

        if dir_name == "20_emir_ecc" {
            assert!(
                a2.map_count > 0,
                "Expected non-empty native EM/IR maps, got {}",
                a2.map_count
            );
            let ir_path = ws_v2.join("20_emir_ecc/report/ir_drop.json");
            let ir_rails =
                crate::ir_drop::load(&ws_v2.join("20_emir_ecc/report"), &ir_path).unwrap();
            assert!(
                !ir_rails.is_empty(),
                "Expected non-empty ir_drop.json rails"
            );
            eprintln!(
                "PASS [20_emir_ecc EM/IR] {} native maps + {} IR drop rails loaded cleanly!",
                a2.map_count,
                ir_rails.len()
            );
        }
    }

    // 2c. Real 06_placement_dreamplace RUDY heatmap discovery
    let rudy_root = ws_v1.join("06_placement_dreamplace/feature");
    let rudy_cat = MapCatalog::discover(&rudy_root).unwrap();
    let rudy_maps: usize = rudy_cat.categories.iter().map(|c| c.items.len()).sum();
    assert!(rudy_maps > 0, "Expected placement RUDY heatmaps");
    eprintln!(
        "PASS [06_placement_dreamplace] discovered {} RUDY/placement heatmaps cleanly!",
        rudy_maps
    );
}
