use super::*;
use crate::app::session_close::{session_action_recovery_actions, SessionActionRecoveryActions};
use crate::instance_visibility::is_filler_instance;

#[test]
fn world_to_screen_rect_flips_y_and_fits_canvas() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 50,
    };
    let shape = chip_model::Rect32 {
        lx: 10,
        ly: 10,
        hx: 30,
        hy: 20,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 100.0));

    let screen = world_to_screen_rect(shape, world, canvas, 1.0, egui::Vec2::ZERO);

    assert_eq!(screen.left(), 20.0);
    assert_eq!(screen.right(), 60.0);
    assert_eq!(screen.top(), 60.0);
    assert_eq!(screen.bottom(), 80.0);
}

#[test]
fn shape_screen_primitive_for_line_uses_payload_endpoints_not_bbox() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 200.0));
    let line = chip_model::LinePayload {
        begin: Point32 { x: 10, y: 20 },
        end: Point32 { x: 80, y: 90 },
        width: 3,
        flags: 0,
    };

    let primitive = shape_screen_primitive(
        ShapeGeometry::Line(line),
        world,
        canvas,
        1.0,
        egui::Vec2::ZERO,
    );

    let ScreenShapePrimitive::Line { begin, end, width } = primitive else {
        panic!("expected line primitive");
    };
    assert_eq!(
        begin,
        world_to_screen_point(line.begin, world, canvas, 1.0, egui::Vec2::ZERO)
    );
    assert_eq!(
        end,
        world_to_screen_point(line.end, world, canvas, 1.0, egui::Vec2::ZERO)
    );
    assert_eq!(width, 6.0);
}

#[test]
fn drc_json_parser_extracts_violations_and_counts() {
    let json = r#"
        {
          "drc": {
            "number": 2,
            "distribution": {
              "MetalShort": {
                "number": 2,
                "layers": {
                  "MET1": {
                    "number": 2,
                    "list": [
                      {
                        "llx": 10,
                        "lly": 20,
                        "urx": 30,
                        "ury": 40,
                        "required_size": 12,
                        "net": ["clk"],
                        "inst": ["u0"]
                      },
                      {
                        "llx": 50,
                        "lly": 60,
                        "urx": 70,
                        "ury": 80,
                        "required_size": 4,
                        "net": ["rst"],
                        "inst": []
                      }
                    ]
                  }
                }
              }
            }
          }
        }
        "#;

    let (violations, counts) = parse_drc_json_text(json).unwrap();

    assert_eq!(violations.len(), 2);
    assert_eq!(violations[0].drc_type, "MetalShort");
    assert_eq!(violations[0].layer, "met1");
    assert_eq!(
        violations[0].bbox,
        Rect32 {
            lx: 10,
            ly: 20,
            hx: 30,
            hy: 40,
        }
    );
    assert_eq!(violations[0].required_size, Some(12));
    assert_eq!(violations[0].nets, vec!["clk"]);
    assert_eq!(violations[0].insts, vec!["u0"]);
    assert_eq!(counts["MetalShort"].total_count, 2);
    assert_eq!(counts["MetalShort"].layer_counts["met1"], 2);
}

#[test]
fn drc_json_parser_rejects_missing_or_malformed_distribution() {
    assert!(parse_drc_json_text(r#"{"drc":{}}"#).is_err());
    assert!(parse_drc_json_text(r#"{"drc":{"distribution":[]}}"#).is_err());
}

#[test]
fn drc_json_parser_accepts_empty_distribution() {
    let (violations, counts) =
        parse_drc_json_text(r#"{"drc":{"number":0,"distribution":{}}}"#).unwrap();

    assert!(violations.is_empty());
    assert!(counts.is_empty());
}

#[test]
fn drc_statis_csv_parser_extracts_type_layer_counts() {
    let counts = parse_drc_statis_csv(
        "Type,MET1,VIA1,MET2,total\nMetalShort,2,0,3,5\nSpacing,0,1,0,1\ntotal,2,1,3,6\n",
    );

    assert_eq!(counts["MetalShort"].total_count, 5);
    assert_eq!(counts["MetalShort"].layer_counts["met1"], 2);
    assert_eq!(counts["MetalShort"].layer_counts["met2"], 3);
    assert_eq!(counts["Spacing"].total_count, 1);
    assert_eq!(counts["Spacing"].layer_counts["via1"], 1);
    assert!(!counts.contains_key("total"));
}

#[test]
fn antenna_json_parser_accepts_ecc_step_json() {
    let json = r#"
        {
          "schema_version": 1,
          "step": "antennaCheck",
          "antenna_check": {
            "violation_count": 2
          },
          "violations": [
            {
              "net": "clk",
              "layer": "MET1",
              "type": "GateAntenna",
              "instance": "u0",
              "location": {"lx": 10, "ly": 20, "hx": 30, "hy": 40}
            },
            {
              "net": "rst",
              "layer": "MET2",
              "type": "MetalAntenna",
              "location": {"lx": 50, "ly": 60, "hx": 70, "hy": 80}
            }
          ]
        }
        "#;

    let (violations, counts) = parse_antenna_json_text(json).unwrap();

    assert_eq!(violations.len(), 2);
    assert_eq!(violations[0].antenna_type, "GateAntenna");
    assert_eq!(violations[0].layer, "met1");
    assert_eq!(
        violations[0].bbox,
        Rect32 {
            lx: 10,
            ly: 20,
            hx: 30,
            hy: 40,
        }
    );
    assert_eq!(violations[0].nets, vec!["clk"]);
    assert_eq!(violations[0].insts, vec!["u0"]);
    assert_eq!(counts["GateAntenna"].total_count, 1);
    assert_eq!(counts["GateAntenna"].layer_counts["met1"], 1);
    assert_eq!(counts["MetalAntenna"].total_count, 1);
}

#[test]
fn antenna_json_parser_rejects_missing_or_malformed_distribution() {
    assert!(parse_antenna_json_text(r#"{"antenna":{}}"#).is_err());
    assert!(parse_antenna_json_text(r#"{"antenna":{"distribution":[]}}"#).is_err());
}

#[test]
fn antenna_json_parser_accepts_empty_supported_reports() {
    let distribution_report = r#"{"antenna":{"distribution":{}}}"#;
    let ecc_report =
        r#"{"step":"antennaCheck","antenna_check":{"violation_count":0},"violations":[]}"#;

    for report in [distribution_report, ecc_report] {
        let (violations, counts) = parse_antenna_json_text(report).unwrap();
        assert!(violations.is_empty(), "report {report}");
        assert!(counts.is_empty(), "report {report}");
    }
}

#[test]
fn drc_layer_visibility_uses_matching_physical_layer() {
    let mut met1 = layer_state(1, false);
    met1.name = "MET1".to_string();
    let mut met2 = layer_state(2, true);
    met2.name = "MET2".to_string();
    let layers = vec![met1, met2];

    assert!(!drc_layer_is_visible(&layers, "met1"));
    assert!(drc_layer_is_visible(&layers, "MET2"));
    assert!(drc_layer_is_visible(&layers, "UNKNOWN"));
}

#[test]
fn drc_detail_lines_include_core_violation_context() {
    let violation = DrcViolation {
        id: 0,
        drc_type: "Spacing".to_string(),
        layer: "MET2".to_string(),
        bbox: Rect32 {
            lx: 1,
            ly: 2,
            hx: 3,
            hy: 4,
        },
        required_size: Some(7),
        nets: vec!["net0".to_string(), "VDD".to_string()],
        insts: vec!["u0".to_string()],
    };

    let lines = drc_detail_lines(&violation);

    assert!(lines.contains(&"type: Spacing".to_string()));
    assert!(lines.contains(&"layer: MET2".to_string()));
    assert!(lines.contains(&"bbox: (1, 2) - (3, 4)".to_string()));
    assert!(lines.contains(&"required size: 7".to_string()));
    assert!(lines.contains(&"nets: net0, VDD".to_string()));
    assert!(lines.contains(&"instances: u0".to_string()));
}

#[test]
fn shape_screen_primitive_for_point_uses_payload_point() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 200.0));
    let point = chip_model::PointPayload {
        point: Point32 { x: 25, y: 75 },
        symbol_id: 0,
        flags: 0,
    };

    let primitive = shape_screen_primitive(
        ShapeGeometry::Point(point),
        world,
        canvas,
        1.0,
        egui::Vec2::ZERO,
    );

    let ScreenShapePrimitive::Point { center, radius } = primitive else {
        panic!("expected point primitive");
    };
    assert_eq!(
        center,
        world_to_screen_point(point.point, world, canvas, 1.0, egui::Vec2::ZERO)
    );
    assert_eq!(radius, MIN_SHAPE_SCREEN_SIZE);
}

#[test]
fn shape_overlay_primitive_uses_line_payload_geometry() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 200.0));
    let line = chip_model::LinePayload {
        begin: Point32 { x: 10, y: 20 },
        end: Point32 { x: 80, y: 90 },
        width: 1,
        flags: 0,
    };

    let primitive = shape_overlay_primitive(
        ShapeGeometry::Line(line),
        world,
        canvas,
        1.0,
        egui::Vec2::ZERO,
    );

    assert!(matches!(primitive, ScreenShapePrimitive::Line { .. }));
}

#[test]
fn screen_to_world_delta_flips_y() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 50,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 100.0));

    assert_eq!(
        screen_to_world_delta(egui::vec2(20.0, -10.0), world, canvas, 1.0),
        (10, 5)
    );
}

#[test]
fn format_distance_i64_handles_dbu_and_microns() {
    assert_eq!(
        format_distance_i64(2500, CoordinateUnit::Dbu, Some(2000)),
        "2500 DBU"
    );
    assert_eq!(
        format_distance_i64(2500, CoordinateUnit::Micron, Some(2000)),
        "1.250 µm"
    );
}

#[test]
fn screen_to_world_rect_inverts_canvas_transform() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 50,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 100.0));

    assert_eq!(
        screen_to_world_rect(canvas, world, canvas, 1.0, egui::Vec2::ZERO),
        world
    );
}

#[test]
fn screen_to_world_point_inverts_canvas_transform() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 200.0));

    assert_eq!(
        screen_to_world_point(
            egui::pos2(150.0, 50.0),
            world,
            canvas,
            1.0,
            egui::Vec2::ZERO
        ),
        Point32 { x: 75, y: 75 }
    );
}

#[test]
fn cursor_status_line_uses_selected_coordinate_unit() {
    let point = Point32 { x: 3000, y: -500 };

    assert_eq!(
        cursor_status_line(point, CoordinateUnit::Dbu, Some(2000)),
        "cursor: 3000 -500 DBU"
    );
    assert_eq!(
        cursor_status_line(point, CoordinateUnit::Micron, Some(2000)),
        "cursor: 1.500 -0.250 µm"
    );
}

#[test]
fn hover_status_line_appends_nearest_shape_when_available() {
    let point = Point32 { x: 3000, y: -500 };

    assert_eq!(
        hover_status_line(
            point,
            CoordinateUnit::Dbu,
            Some(2000),
            Some(NearestShape {
                shape_id: 42,
                distance_squared: 25,
            }),
        ),
        "cursor: 3000 -500 DBU, nearest: shape 42 d2 25"
    );
    assert_eq!(
        hover_status_line(point, CoordinateUnit::Micron, Some(2000), None),
        "cursor: 1.500 -0.250 µm"
    );
}

#[test]
fn hover_nearest_radius_uses_screen_pixel_distance() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 1000,
        hy: 1000,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(100.0, 100.0));

    assert_eq!(hover_nearest_radius_dbu(world, canvas, 1.0), 80);
    assert_eq!(hover_nearest_radius_dbu(world, canvas, 2.0), 40);
}

#[test]
fn micron_coordinate_unit_falls_back_to_dbu_without_manifest_scale() {
    assert_eq!(
        effective_coordinate_unit(CoordinateUnit::Micron, None),
        CoordinateUnit::Dbu
    );
    assert_eq!(
        format_distance(2000, CoordinateUnit::Micron, None),
        "2000 DBU"
    );
}

#[test]
fn nice_ruler_distance_uses_one_two_five_steps() {
    assert_eq!(nice_ruler_distance_dbu(0.2), 1);
    assert_eq!(nice_ruler_distance_dbu(1.2), 2);
    assert_eq!(nice_ruler_distance_dbu(3.1), 5);
    assert_eq!(nice_ruler_distance_dbu(7.0), 10);
    assert_eq!(nice_ruler_distance_dbu(1200.0), 2000);
}

#[test]
fn scroll_zoom_factor_keeps_directional_zoom() {
    assert_eq!(scroll_zoom_factor(0.0), 1.0);
    assert!((scroll_zoom_factor(1.0) - 1.35).abs() < 1e-4);
    assert!((scroll_zoom_factor(-1.0) - (1.0 / 1.35)).abs() < 1e-4);
    assert!(scroll_zoom_factor(2.0) > scroll_zoom_factor(1.0));
    assert!(scroll_zoom_factor(-2.0) < scroll_zoom_factor(-1.0));
    assert!(scroll_zoom_factor(50.0) > scroll_zoom_factor(25.0));
    assert!(scroll_zoom_factor(-50.0) < scroll_zoom_factor(-25.0));
}

#[test]
fn zoom_at_screen_pos_keeps_cursor_world_position_fixed() {
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 200.0));
    let cursor = egui::pos2(150.0, 50.0);
    let marker = chip_model::Rect32 {
        lx: 75,
        ly: 75,
        hx: 75,
        hy: 75,
    };
    let (zoom, pan) = zoom_at_screen_pos(world, canvas, 1.0, egui::Vec2::ZERO, 2.0, cursor);

    let screen = world_to_screen_rect(marker, world, canvas, zoom, pan);

    assert!((screen.center().x - cursor.x).abs() <= 0.5);
    assert!((screen.center().y - cursor.y).abs() <= 0.5);
}

#[test]
fn translate_rect_moves_all_edges() {
    let rect = chip_model::Rect32 {
        lx: 1,
        ly: 2,
        hx: 3,
        hy: 4,
    };

    assert_eq!(
        translate_rect(rect, 10, -2),
        chip_model::Rect32 {
            lx: 11,
            ly: 0,
            hx: 13,
            hy: 2,
        }
    );
}

#[test]
fn small_fitted_view_uses_exact_shapes() {
    let canvas = egui::Rect::from_min_max(egui::Pos2::ZERO, egui::pos2(1000.0, 800.0));
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 1000,
        hy: 1000,
    };
    assert!(!gpu_overview::should_use_view_tiles_for_state(
        true,
        false,
        false,
        1.0,
        0,
        world,
        world,
        canvas,
        1.0,
        gpu_overview::CameraActivity::Settled,
        gpu_overview::VIEW_TILE_BASE_SIZE_DBU,
    ));
}

#[test]
fn canvas_status_line_reports_exact_draw_count_zoom_and_viewport() {
    assert_eq!(
        canvas_status_line(
            42,
            0,
            false,
            2,
            3.25,
            Rect32 {
                lx: 10,
                ly: 20,
                hx: 30,
                hy: 40,
            },
        ),
        "drawn: 42 exact, zoom: 3.25x, viewport: 10 20 30 40"
    );
}

#[test]
fn canvas_status_line_reports_tile_lod_when_using_view_tiles() {
    assert_eq!(
        canvas_status_line(
            7,
            0,
            true,
            3,
            0.5,
            Rect32 {
                lx: -10,
                ly: -20,
                hx: 30,
                hy: 40,
            },
        ),
        "drawn: 7 view tiles, lod: 3, zoom: 0.50x, viewport: -10 -20 30 40"
    );
}

#[test]
fn canvas_status_line_reports_exact_overlay_count() {
    assert_eq!(
        canvas_status_line(
            7,
            3,
            true,
            3,
            0.5,
            Rect32 {
                lx: -10,
                ly: -20,
                hx: 30,
                hy: 40,
            },
        ),
        "drawn: 7 view tiles, lod: 3, zoom: 0.50x, viewport: -10 -20 30 40, overlays: 3"
    );
}

#[test]
fn canvas_cursor_icon_uses_hand_at_rest_and_move_while_panning() {
    assert_eq!(canvas_cursor_icon(false, false), None);
    assert_eq!(
        canvas_cursor_icon(true, false),
        Some(egui::CursorIcon::Grab)
    );
    assert_eq!(canvas_cursor_icon(true, true), Some(egui::CursorIcon::Move));
    assert_eq!(
        canvas_cursor_icon(false, true),
        Some(egui::CursorIcon::Move)
    );
}

#[test]
fn edit_mode_keeps_precise_shapes_at_far_zoom() {
    let canvas = egui::Rect::from_min_max(egui::Pos2::ZERO, egui::pos2(1000.0, 800.0));
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 1000,
        hy: 1000,
    };
    let overview_viewport = chip_model::Rect32 {
        lx: -1000,
        ly: -1000,
        hx: 2000,
        hy: 2000,
    };
    assert!(!gpu_overview::should_use_view_tiles_for_state(
        true,
        false,
        true,
        0.25,
        0,
        overview_viewport,
        world,
        canvas,
        1.0,
        gpu_overview::CameraActivity::Settled,
        gpu_overview::VIEW_TILE_BASE_SIZE_DBU,
    ));
    assert!(!gpu_overview::should_use_view_tiles_for_state(
        true,
        true,
        false,
        0.25,
        0,
        overview_viewport,
        world,
        canvas,
        1.0,
        gpu_overview::CameraActivity::Settled,
        gpu_overview::VIEW_TILE_BASE_SIZE_DBU,
    ));
}

#[test]
fn overview_uses_view_tiles_when_far_even_with_exact_overlay() {
    let canvas = egui::Rect::from_min_max(egui::Pos2::ZERO, egui::pos2(1000.0, 800.0));
    let world = chip_model::Rect32 {
        lx: 0,
        ly: 0,
        hx: 1000,
        hy: 1000,
    };
    let overview_viewport = chip_model::Rect32 {
        lx: -1000,
        ly: -1000,
        hx: 2000,
        hy: 2000,
    };
    // Highlights and selection render as exact overlays on top of the
    // tile summary, so they never block the overview path.
    assert!(gpu_overview::should_use_view_tiles_for_state(
        true,
        false,
        false,
        0.25,
        0,
        overview_viewport,
        world,
        canvas,
        1.0,
        gpu_overview::CameraActivity::Settled,
        gpu_overview::VIEW_TILE_BASE_SIZE_DBU,
    ));
}

#[test]
fn overlay_shape_ids_include_highlight_and_selection() {
    let highlighted = BTreeSet::from([10, 20]);

    assert_eq!(
        overlay_shape_ids(Some(30), &highlighted),
        BTreeSet::from([10, 20, 30])
    );
}

#[test]
fn search_highlight_uses_distinct_double_border() {
    let outer = search_highlight_outer_stroke();
    let inner = search_highlight_inner_stroke();

    assert!(outer.width > inner.width);
    assert_eq!(outer.color, egui::Color32::from_rgb(255, 64, 192));
    assert_eq!(inner.color, egui::Color32::from_rgb(255, 248, 210));
    assert_ne!(outer.color, ecos_warning());
    assert_ne!(outer.color, ecos_accent());
}

#[test]
fn clock_tree_highlights_use_distinct_parent_and_child_colors() {
    let (parent_outer, parent_inner) =
        clock_tree_highlight_strokes(clock_tree::ClockTreeHighlightRole::Parent);
    let (child_outer, child_inner) =
        clock_tree_highlight_strokes(clock_tree::ClockTreeHighlightRole::Child);

    assert_ne!(parent_outer.color, child_outer.color);
    assert_ne!(parent_inner.color, child_inner.color);
    assert_ne!(parent_outer.color, search_highlight_outer_stroke().color);
    assert_ne!(child_outer.color, search_highlight_outer_stroke().color);
}

#[test]
fn clock_tree_markers_point_toward_parent_and_child_semantics() {
    let center = egui::pos2(100.0, 100.0);
    let upward = clock_tree_node_marker_vertices(center, 8.0, true);
    let downward = clock_tree_node_marker_vertices(center, 8.0, false);

    assert!(upward[0].y < center.y);
    assert!(upward[1].y > center.y);
    assert!(upward[2].y > center.y);
    assert!(downward[0].y < center.y);
    assert!(downward[1].y < center.y);
    assert!(downward[2].y > center.y);
}

fn write_native_companion(dir: &Path) -> PathBuf {
    let archive = dir.join("archive");
    let session = native_test_viewer_source(false).native_canvas.unwrap();
    session
        .session()
        .save_placement_snapshot(session.session().revision(), archive.to_str().unwrap())
        .unwrap();
    let geometry = archive.join("geometry");
    fs::create_dir(&geometry).unwrap();
    let manifest = geometry.join("geometry.manifest");
    fs::write(&manifest, "dbu_per_micron=1000\n").unwrap();
    manifest
}

#[test]
fn viewer_installs_analysis_after_geometry_loads() {
    let dir = temp_snapshot_dir("background-analysis");
    let manifest = write_native_companion(&dir);
    let report = dir.join("drc.json");
    fs::write(&report, r#"{"drc":{"number":0,"distribution":{}}}"#).unwrap();
    let mut app = ChipViewerApp::open(
        manifest,
        false,
        "view".into(),
        None,
        None,
        false,
        None,
        Some(report),
        None,
        None,
        None,
        None,
        None,
        None,
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
        None,
        None,
        None,
        None,
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while matches!(app.state, ViewerState::Loading(_)) {
        app.poll_loading();
        assert!(Instant::now() < deadline, "geometry load timed out");
        thread::sleep(Duration::from_millis(1));
    }
    let ViewerState::Loaded(loaded) = &mut app.state else {
        panic!("expected a loaded viewer");
    };
    assert!(loaded.drc_overlay.is_none());
    assert!(loaded.analysis_loader.is_some());
    let ctx = egui::Context::default();
    while loaded.analysis_loader.is_some() {
        loaded.poll_analysis(&ctx);
        assert!(Instant::now() < deadline, "analysis load timed out");
        thread::sleep(Duration::from_millis(1));
    }
    assert!(loaded
        .drc_overlay
        .as_ref()
        .is_some_and(|overlay| { overlay.load_error.is_none() && overlay.total_count() == 0 }));
    assert!(matches!(loaded.analysis_tab, AnalysisTab::Drc));
    drop(app);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn selection_detail_lines_include_shape_bbox_and_owner_context() {
    let shape = chip_model::ShapeRecord {
        id: 42,
        version: 3,
        layer_id: 7,
        kind: ShapeKind::Line as u8,
        state: ShapeState::Alive as u8,
        flags: 0x0010,
        reserved_padding0: 0,
        owner_index: 1,
        payload_offset: 99,
        payload_size: 12,
        style_class: 2,
        bbox: Rect32 {
            lx: 10,
            ly: 20,
            hx: 30,
            hy: 40,
        },
    };
    let owner = chip_model::OwnerRef {
        owner_type: OwnerType::NetWireSegment as u8,
        flags: 0x0020,
        owner_id: 123,
        path0: 1,
        path1: 2,
        path2: 3,
        path3: 4,
        name_id: 8,
        ..chip_model::OwnerRef::default()
    };

    assert_eq!(
        selection_detail_lines(&shape, Some(&owner), Some("clk"), Some("via:VIA1")),
        vec![
            "shape: 42",
            "kind: line",
            "state: alive",
            "version: 3",
            "flags: 0x0010",
            "owner: net_wire_segment 123",
            "owner flags: 0x0020",
            "name: clk",
            "local name: via:VIA1",
            "via: VIA1",
            "path: 1 2 3 4",
        ]
    );
}

#[test]
fn selection_detail_lines_expand_rich_via_local_info() {
    let shape = chip_model::ShapeRecord {
        id: 42,
        version: 3,
        layer_id: 7,
        kind: chip_model::ShapeKind::Rect as u8,
        state: chip_model::ShapeState::Alive as u8,
        flags: 0x0010,
        bbox: chip_model::Rect32 {
            lx: 10,
            ly: 20,
            hx: 30,
            hy: 40,
        },
        ..chip_model::ShapeRecord::default()
    };
    let owner = chip_model::OwnerRef {
        owner_type: OwnerType::Via as u8,
        flags: 0x0020,
        owner_id: 123,
        path0: 1,
        path1: 2,
        path2: 3,
        path3: 4,
        name_id: 8,
        ..chip_model::OwnerRef::default()
    };
    let lines = selection_detail_lines(
        &shape,
        Some(&owner),
        Some("clk"),
        Some(
            "via:VIA12 master:VIA12 type:generated rule:VIA12RULE bottom:M1 cut:VIA12 top:M2 cut_size:4x4 \
                 cut_spacing:8,8 enclosure_bottom:1,2 enclosure_top:3,4 rowcol:1x2 default:true",
        ),
    );

    assert!(lines.contains(&"via: VIA12".to_string()));
    assert!(lines.contains(&"via master: VIA12".to_string()));
    assert!(lines.contains(&"via type: generated".to_string()));
    assert!(lines.contains(&"via rule: VIA12RULE".to_string()));
    assert!(lines.contains(&"via layers: M1 / VIA12 / M2".to_string()));
    assert!(lines.contains(&"via cut: size 4x4 spacing 8,8".to_string()));
    assert!(lines.contains(&"via enclosure: bottom 1,2 top 3,4".to_string()));
    assert!(lines.contains(&"via row/col: 1x2".to_string()));
    assert!(lines.contains(&"via default: true".to_string()));
}

#[test]
fn diagnostics_lines_include_memory_cache_tile_and_delta_context() {
    let memory = chip_model::ChipViewMemoryStats {
        mapped_bytes: chip_model::GeometryMappedBytes {
            meta: 10,
            shapes: 20,
            owners: 30,
            payload: 40,
            names: 50,
            name_index: 60,
            sidmap: 70,
            delta: 80,
            view: 90,
        },
        index_bytes: chip_model::ChipViewIndexMemoryStats {
            layer_index_bytes: 100,
            shape_index_bytes: 200,
            view_index_bytes: 300,
            name_index_bytes: 400,
            net_index_bytes: 0,
            connectivity_index_bytes: 0,
            total_bytes: 1000,
        },
        mapped_plus_index_bytes: 1450,
    };
    let delta = chip_model::DeltaStats {
        record_count: 3,
        latest_sequence_id: Some(11),
        latest_command_id: Some(22),
        latest_shape_id: Some(33),
        latest_old_version: Some(4),
        latest_new_version: Some(5),
    };
    let exact_cache = chip_render::RenderCacheStats {
        entries: 2,
        hits: 7,
        misses: 8,
    };
    let tile_cache = chip_render::RenderCacheStats {
        entries: 4,
        hits: 9,
        misses: 10,
    };

    assert_eq!(
        diagnostics_lines(&memory, &delta, 12, exact_cache, tile_cache),
        vec![
            "mmap bytes: 450",
            "index bytes: 1000",
            "total memory: 1450",
            "view tiles: 12",
            "exact cache: 2 entries, 7 hits, 8 misses",
            "tile cache: 4 entries, 9 hits, 10 misses",
            "delta records: 3",
            "latest delta: seq 11 cmd 22 shape 33 v4->5",
        ]
    );
}

#[test]
fn diagnostics_lines_report_empty_delta_log_without_latest_record() {
    let memory = chip_model::ChipViewMemoryStats::default();
    let delta = chip_model::DeltaStats::default();

    assert_eq!(
        diagnostics_lines(
            &memory,
            &delta,
            0,
            chip_render::RenderCacheStats::default(),
            chip_render::RenderCacheStats::default(),
        ),
        vec![
            "mmap bytes: 0",
            "index bytes: 0",
            "total memory: 0",
            "view tiles: 0",
            "exact cache: 0 entries, 0 hits, 0 misses",
            "tile cache: 0 entries, 0 hits, 0 misses",
            "delta records: 0",
            "latest delta: none",
        ]
    );
}

#[test]
fn design_metadata_lines_report_manifest_context_when_available() {
    let manifest = chip_model::DesignMetadata {
        design_name: Some("uart_top".to_string()),
        design_version: Some("5.8".to_string()),
        dbu_per_micron: Some(2000),
        manufacture_grid: Some(5),
        dirty_lod_tile_count: Some(7),
        dirty_lod_rebuild_candidate_count: Some(11),
        written_side_file_count: Some(13),
        reused_side_file_count: Some(5),
        ..chip_model::DesignMetadata::default()
    };

    assert_eq!(
        design_metadata_lines(&manifest),
        vec![
            "design: uart_top",
            "design version: 5.8",
            "dbu per micron: 2000",
            "manufacture grid: 5",
            "dirty LOD tiles: 7",
            "dirty LOD candidates: 11",
            "written side files: 13",
            "reused side files: 5",
        ]
    );
    assert!(design_metadata_lines(&chip_model::DesignMetadata::default()).is_empty());
}

#[test]
fn semantic_metadata_lines_report_site_and_master_counts() {
    assert_eq!(
        semantic_metadata_lines(2, 3, 4, 5, 6, 7, 8, 9),
        vec![
            "sites: 2".to_string(),
            "masters: 3".to_string(),
            "via definitions: 4".to_string(),
            "grid definitions: 5".to_string(),
            "connectivity endpoints: 6".to_string(),
            "net definitions: 7".to_string(),
            "buses: 8".to_string(),
            "groups: 9".to_string(),
        ]
    );
}

#[test]
fn selection_connectivity_lines_report_endpoint_context() {
    let endpoints = [
        chip_model::ConnectivityMetadata {
            net_name: "clk".to_string(),
            net_kind: "clock".to_string(),
            endpoint_type: "instance".to_string(),
            instance_name: "u0".to_string(),
            pin_name: "A".to_string(),
            master_name: "INVX1".to_string(),
            ..chip_view_db::ConnectivityMetadata::default()
        },
        chip_model::ConnectivityMetadata {
            net_name: "clk".to_string(),
            net_kind: "clock".to_string(),
            endpoint_type: "io".to_string(),
            pin_name: "CLK".to_string(),
            ..chip_model::ConnectivityMetadata::default()
        },
    ];
    let endpoint_refs = endpoints.iter().collect::<Vec<_>>();

    assert_eq!(
        selection_connectivity_lines(&endpoint_refs),
        vec![
            "connectivity endpoints: 2".to_string(),
            "endpoint: instance u0 A master:INVX1".to_string(),
            "endpoint: io - CLK master:-".to_string(),
        ]
    );
    assert!(selection_connectivity_lines(&[]).is_empty());
}

#[test]
fn selection_connectivity_lines_limit_verbose_endpoint_lists() {
    let endpoints = (0..8)
        .map(|index| chip_model::ConnectivityMetadata {
            net_name: "data".to_string(),
            net_kind: "signal".to_string(),
            endpoint_type: "instance".to_string(),
            instance_name: format!("u{index}"),
            pin_name: "A".to_string(),
            master_name: "INVX1".to_string(),
            ..chip_view_db::ConnectivityMetadata::default()
        })
        .collect::<Vec<_>>();
    let endpoint_refs = endpoints.iter().collect::<Vec<_>>();
    let lines = selection_connectivity_lines(&endpoint_refs);

    assert_eq!(lines.len(), 8);
    assert_eq!(lines[0], "connectivity endpoints: 8");
    assert_eq!(lines[7], "endpoints omitted: 2");
}

#[test]
fn shape_kind_rendering_includes_bbox_safe_line_and_point_shapes() {
    assert!(is_renderable_shape_kind(ShapeKind::Rect as u8));
    assert!(is_renderable_shape_kind(ShapeKind::Line as u8));
    assert!(is_renderable_shape_kind(ShapeKind::Point as u8));
    assert!(!is_renderable_shape_kind(0));
}

#[test]
fn shape_screen_rect_expands_zero_extent_bbox() {
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let point_bbox = Rect32 {
        lx: 50,
        ly: 50,
        hx: 50,
        hy: 50,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(100.0, 100.0));

    let screen = shape_screen_rect(point_bbox, world, canvas, 1.0, egui::Vec2::ZERO);

    assert!(screen.is_positive());
    assert!(screen.width() >= MIN_SHAPE_SCREEN_SIZE);
    assert!(screen.height() >= MIN_SHAPE_SCREEN_SIZE);
    assert!((screen.center().x - canvas.center().x).abs() <= 0.5);
    assert!((screen.center().y - canvas.center().y).abs() <= 0.5);
}

#[test]
fn first_existing_shape_id_returns_lowest_live_highlight() {
    let highlighted = BTreeSet::from([30, 10, 20]);

    assert_eq!(
        first_existing_shape_id(&highlighted, |shape_id| shape_id != 10),
        Some(20)
    );
    assert_eq!(first_existing_shape_id(&highlighted, |_| false), None);
}

#[test]
fn focus_target_for_shape_ids_uses_union_bbox_and_lowest_live_shape() {
    let highlighted = BTreeSet::from([30, 10, 20]);

    let focus = focus_target_for_shape_ids(&highlighted, |shape_id| match shape_id {
        20 => Some(Rect32 {
            lx: 100,
            ly: 100,
            hx: 120,
            hy: 130,
        }),
        30 => Some(Rect32 {
            lx: -10,
            ly: 5,
            hx: 15,
            hy: 25,
        }),
        _ => None,
    })
    .unwrap();

    assert_eq!(focus.select_shape_id, Some(20));
    assert_eq!(
        focus.bbox,
        Rect32 {
            lx: -10,
            ly: 5,
            hx: 120,
            hy: 130,
        }
    );
}

#[test]
fn shape_id_lookup_action_focuses_existing_shape() {
    let action = shape_id_lookup_action(" 42 ", |shape_id| {
        (shape_id == 42).then_some(Rect32 {
            lx: 10,
            ly: 20,
            hx: 30,
            hy: 40,
        })
    });

    assert_eq!(
        action.pending_focus,
        Some(PendingFocus {
            bbox: Rect32 {
                lx: 10,
                ly: 20,
                hx: 30,
                hy: 40,
            },
            select_shape_id: Some(42),
            transition: FocusTransition::Immediate,
        })
    );
    assert_eq!(action.message, "shape 42 selected");
}

#[test]
fn shape_id_lookup_action_reports_invalid_or_missing_shape() {
    let invalid = shape_id_lookup_action("shape-42", |_| None);
    assert_eq!(invalid.pending_focus, None);
    assert_eq!(invalid.message, "invalid ShapeId: shape-42");

    let missing = shape_id_lookup_action("99", |_| None);
    assert_eq!(missing.pending_focus, None);
    assert_eq!(missing.message, "shape 99 not found");
}

#[test]
fn focus_view_on_bbox_centers_target_bbox() {
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let target = Rect32 {
        lx: 70,
        ly: 10,
        hx: 80,
        hy: 20,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(200.0, 100.0));

    let (zoom, pan) = focus_view_on_bbox(world, target, canvas);
    let screen = world_to_screen_rect(target, world, canvas, zoom, pan);

    assert!((screen.center().x - canvas.center().x).abs() <= 0.5);
    assert!((screen.center().y - canvas.center().y).abs() <= 0.5);
    assert!(zoom >= 1.0);
}

#[test]
fn focus_view_centers_routes_on_large_designs_with_a_narrow_canvas() {
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 1_000_000,
        hy: 1_000_000,
    };
    let target = Rect32 {
        lx: 961_400,
        ly: 408_800,
        hx: 964_000,
        hy: 414_400,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(300.0, 8.0), egui::vec2(506.0, 520.0));
    let (zoom, pan) = focus_view_on_bbox(world, target, canvas);
    let projected = world_to_screen_rect(target, world, canvas, zoom, pan);
    assert!(canvas.contains_rect(projected));
    assert!((projected.center() - canvas.center()).length() < 0.5);
}

#[test]
fn focus_animation_eases_out_and_finishes_on_the_exact_target() {
    let animation = FocusAnimation::new(10.0, 1.0, egui::Vec2::ZERO, 16.0, egui::vec2(80.0, -40.0));

    let start = animation.sample(10.0);
    let middle = animation.sample(10.0 + MAP_FOCUS_ANIMATION_DURATION_SECONDS * 0.5);
    let end = animation.sample(10.0 + MAP_FOCUS_ANIMATION_DURATION_SECONDS);

    assert_eq!(start.zoom, 1.0);
    assert_eq!(start.pan, egui::Vec2::ZERO);
    assert!(!start.complete);
    assert!(middle.zoom > 4.0 && middle.zoom < 16.0);
    assert!(middle.pan.x > 40.0 && middle.pan.x < 80.0);
    assert!(middle.pan.y < -20.0 && middle.pan.y > -40.0);
    assert!(!middle.complete);
    assert_eq!(end.zoom, 16.0);
    assert_eq!(end.pan, egui::vec2(80.0, -40.0));
    assert!(end.complete);
}

#[test]
fn focus_animation_moves_target_monotonically_to_viewport_center() {
    let target_from_world_center = egui::vec2(10.0, -5.0);
    let animation = FocusAnimation::new(
        10.0,
        1.0,
        egui::Vec2::ZERO,
        16.0,
        -target_from_world_center * 16.0,
    );
    let mut previous_distance = f32::INFINITY;

    for progress in [0.0, 0.1, 0.25, 0.5, 0.75, 1.0] {
        let frame = animation.sample(10.0 + MAP_FOCUS_ANIMATION_DURATION_SECONDS * progress);
        let target_offset = target_from_world_center * frame.zoom + frame.pan;
        let distance = target_offset.length();
        assert!(
            distance <= previous_distance + f32::EPSILON,
            "target moved away from center at progress {progress}: {distance} > {previous_distance}"
        );
        assert!(target_offset.x >= -f32::EPSILON);
        assert!(target_offset.y <= f32::EPSILON);
        previous_distance = distance;
    }
    assert!(previous_distance <= f32::EPSILON);
}

#[test]
fn reduced_motion_environment_values_disable_focus_animation() {
    for value in ["1", "true", "TRUE", "yes", "on"] {
        assert!(reduced_motion_requested(Some(value)));
    }
    for value in ["0", "false", "off", ""] {
        assert!(!reduced_motion_requested(Some(value)));
    }
    assert!(!reduced_motion_requested(None));
}

#[test]
fn render_stats_environment_values_enable_stats_overlay() {
    for value in ["1", "true", "TRUE", "yes", "on"] {
        assert!(env_flag_requested(Some(value)));
    }
    for value in ["0", "false", "off", ""] {
        assert!(!env_flag_requested(Some(value)));
    }
    assert!(!env_flag_requested(None));
    assert_eq!(RENDER_STATS_ENV, "ECOS_RENDER_STATS");
}

#[test]
fn map_focus_keeps_context_around_the_selected_cell() {
    let target = contextual_map_focus_bbox(Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 20,
    });

    assert_eq!(
        target,
        Rect32 {
            lx: -50,
            ly: -90,
            hx: 150,
            hy: 110,
        }
    );
}

#[test]
fn heatmap_pointer_maps_to_matrix_coordinates() {
    let rect = egui::Rect::from_min_size(egui::pos2(10.0, 20.0), egui::vec2(100.0, 80.0));

    assert_eq!(
        heatmap_cell_at(egui::pos2(10.0, 20.0), rect, 4, 5),
        Some((0, 0))
    );
    assert_eq!(
        heatmap_cell_at(egui::pos2(109.9, 99.9), rect, 4, 5),
        Some((3, 4))
    );
    assert_eq!(heatmap_cell_at(egui::pos2(110.1, 100.1), rect, 4, 5), None);
}

#[test]
fn heatmap_pointer_ignores_cells_without_finite_data() {
    let directory = temp_snapshot_dir("heatmap-interactive-cells");
    let values_path = directory.join("values.csv");
    let layout_path = directory.join("layout.csv");
    fs::write(&values_path, "1,NaN\n3,4\n").unwrap();
    fs::write(
        &layout_path,
        "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,10,10\n0,1,10,0,20,10\n",
    )
    .unwrap();
    let data = HeatmapData::load(&values_path, &layout_path).unwrap();
    let rect = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100.0, 100.0));

    assert_eq!(
        interactive_heatmap_cell_at(egui::pos2(25.0, 25.0), rect, &data),
        Some((0, 0))
    );
    assert_eq!(
        interactive_heatmap_cell_at(egui::pos2(75.0, 25.0), rect, &data),
        None
    );

    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn heatmap_preview_reuses_colored_cells_across_resizing_and_selection() {
    let directory = temp_snapshot_dir("heatmap-preview-redraw");
    let values_path = directory.join("values.csv");
    let layout_path = directory.join("layout.csv");
    fs::write(&values_path, "0,1,2\n3,NaN,5\n").unwrap();
    fs::write(
        &layout_path,
        "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,1,1\n",
    )
    .unwrap();
    let data = HeatmapData::load(&values_path, &layout_path).unwrap();
    fs::remove_dir_all(directory).unwrap();

    let ctx = egui::Context::default();
    let mut heatmap = ActiveHeatmap::new("Preview".into(), data);
    let draw = |heatmap: &ActiveHeatmap, size| {
        ctx.run(egui::RawInput::default(), |ctx| {
            let rect = egui::Rect::from_min_size(egui::Pos2::ZERO, size);
            let painter = ctx.layer_painter(egui::LayerId::background());
            paint_heatmap_grid(&painter, rect, heatmap);
        })
    };
    let first = draw(&heatmap, egui::vec2(15.0, 10.0));
    heatmap.selected_cell = Some((0, 2));
    heatmap.opacity = 0.1;
    let next = draw(&heatmap, egui::vec2(18.0, 12.0));
    let preview_id = |output: &egui::FullOutput| {
        output.shapes.iter().find_map(|shape| match &shape.shape {
            egui::Shape::Mesh(mesh) => Some(mesh.texture_id),
            _ => None,
        })
    };
    let id = preview_id(&first).expect("preview cells should be drawn as one image");
    assert_eq!(preview_id(&next), Some(id));
    let (_, upload) = first
        .textures_delta
        .set
        .iter()
        .find(|(uploaded, _)| *uploaded == id)
        .unwrap();
    let egui::ImageData::Color(image) = &upload.image else {
        panic!("expected a color image")
    };
    assert_eq!(image.size, [3, 2]);
    assert_eq!(
        image.pixels,
        [Some(0.0), Some(0.2), Some(0.4), Some(0.6), None, Some(1.0)].map(|norm| {
            norm.map_or(egui::Color32::TRANSPARENT, |norm| {
                color32(heatmap.colormap_mode.sample(norm))
            })
        })
    );
    assert!(next.textures_delta.set.is_empty());

    heatmap.set_threshold(0.5);
    let filtered = draw(&heatmap, egui::vec2(18.0, 12.0));
    let filtered_id = preview_id(&filtered).unwrap();
    assert_ne!(filtered_id, id);
    assert!(filtered.textures_delta.free.contains(&id));
    let (_, upload) = filtered
        .textures_delta
        .set
        .iter()
        .find(|(uploaded, _)| *uploaded == filtered_id)
        .unwrap();
    let egui::ImageData::Color(image) = &upload.image else {
        panic!("expected a color image")
    };
    assert_eq!(&image.pixels[..3], &[egui::Color32::TRANSPARENT; 3]);
}

#[test]
fn heatmap_preview_splits_at_texture_limit_and_preserves_last_column() {
    let ctx = egui::Context::default();
    let limit = ctx.input(|i| i.max_texture_side);
    let directory = temp_snapshot_dir("heatmap-preview-tiled");
    let values_path = directory.join("values.csv");
    let layout_path = directory.join("layout.csv");
    fs::write(&values_path, format!("{}1\n", "0,".repeat(limit))).unwrap();
    fs::write(
        &layout_path,
        "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,1,1\n",
    )
    .unwrap();
    let data = HeatmapData::load(&values_path, &layout_path).unwrap();
    fs::remove_dir_all(directory).unwrap();
    let heatmap = ActiveHeatmap::new("Wide".into(), data);

    let output = ctx.run(egui::RawInput::default(), |ctx| {
        let rect =
            egui::Rect::from_min_size(egui::pos2(2.0, 4.0), egui::vec2((limit + 1) as f32, 5.0));
        paint_heatmap_grid(
            &ctx.layer_painter(egui::LayerId::background()),
            rect,
            &heatmap,
        );
    });
    let meshes: Vec<_> = output
        .shapes
        .iter()
        .filter_map(|s| match &s.shape {
            egui::Shape::Mesh(mesh) => Some(mesh),
            _ => None,
        })
        .collect();
    assert_eq!(meshes.len(), 2);
    assert_eq!(
        meshes[0].calc_bounds().right(),
        meshes[1].calc_bounds().left()
    );
    assert_eq!(meshes[1].calc_bounds().width(), 1.0);
    for (mesh, width, norm) in [(meshes[0], limit, 0.0), (meshes[1], 1, 1.0)] {
        let (_, upload) = output
            .textures_delta
            .set
            .iter()
            .find(|(id, _)| *id == mesh.texture_id)
            .unwrap();
        let egui::ImageData::Color(image) = &upload.image else {
            panic!("expected a color tile")
        };
        assert_eq!(image.size, [width, 1]);
        assert!(image
            .pixels
            .iter()
            .all(|pixel| *pixel == color32(heatmap.colormap_mode.sample(norm))));
    }
}

#[test]
fn heatmap_threshold_omits_sub_threshold_cells_for_transparency() {
    let directory = temp_snapshot_dir("heatmap-threshold-instances");
    let values_path = directory.join("values.csv");
    let layout_path = directory.join("layout.csv");
    fs::write(&values_path, "0.0,0.5\n0.8,1.0\n").unwrap();
    fs::write(
            &layout_path,
            "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,10,10,20\n0,1,10,10,20,20\n1,0,0,0,10,10\n1,1,10,0,20,10\n",
        )
        .unwrap();
    let data = HeatmapData::load(&values_path, &layout_path).unwrap();

    let all_instances = build_heatmap_instances(&data, ColormapMode::Turbo, 0.0, false);
    assert_eq!(all_instances.len(), 4);

    let half_instances = build_heatmap_instances(&data, ColormapMode::Turbo, 0.6, false);
    assert_eq!(half_instances.len(), 2);

    // Inverted: norm <= 0.6 => keeps 0.0 and 0.5 (2 instances)
    let inverted_instances = build_heatmap_instances(&data, ColormapMode::Turbo, 0.6, true);
    assert_eq!(inverted_instances.len(), 2);

    assert_eq!(data.peak_cell(false), Some((1, 1)));
    assert_eq!(data.peak_cell(true), Some((0, 0)));

    let mut active = ActiveHeatmap::new("Test".to_string(), data);
    let original = Arc::clone(active.instances());
    active.opacity = 0.2;
    active.selected_cell = Some((0, 0));
    assert!(Arc::ptr_eq(active.instances(), &original));
    active.set_threshold(0.7);
    let filtered = Arc::clone(active.instances());
    assert!(!Arc::ptr_eq(&filtered, &original));
    assert_eq!(filtered.len(), 2);
    active.set_invert_threshold(true);
    assert!(!Arc::ptr_eq(active.instances(), &filtered));
    assert_eq!(active.instances().len(), 2);

    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn map_catalog_find_item_locates_matching_item_and_layout() {
    let catalog = MapCatalog {
        categories: vec![crate::map_data::MapCategory {
            id: "cat1".to_string(),
            label: "Category 1".to_string(),
            layout_path: Some(PathBuf::from("/tmp/layout.csv")),
            items: vec![crate::map_data::MapItem {
                label: "Item 1".to_string(),
                source: crate::map_source::MapSource::Csv(PathBuf::from("/tmp/item1.csv")),
            }],
        }],
        warnings: Vec::new(),
    };

    let found = catalog.find_item(&crate::map_source::MapKey::Csv(PathBuf::from(
        "/tmp/item1.csv",
    )));
    assert!(found.is_some());
    let (item, layout) = found.unwrap();
    assert_eq!(item.label, "Item 1");
    assert_eq!(layout, Some(Path::new("/tmp/layout.csv")));

    assert!(catalog
        .find_item(&crate::map_source::MapKey::Csv(PathBuf::from(
            "/tmp/missing.csv"
        )))
        .is_none());
}

#[test]
fn heatmap_layout_uses_a_larger_contextual_grid() {
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(674.0, 650.0));

    let (popup, grid) = map_heatmap_layout(canvas, 43, 43);

    assert!((popup.x - 310.04).abs() < 0.1);
    assert!((grid.x - 290.04).abs() < 0.1);
    assert_eq!(grid.x, grid.y);
    assert!((popup.y - (grid.y + MAP_HEATMAP_VERTICAL_OVERHEAD)).abs() < 0.1);
}

#[test]
fn heatmap_layout_stays_inside_a_small_canvas() {
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(220.0, 180.0));

    let (popup, grid) = map_heatmap_layout(canvas, 43, 43);

    assert!(popup.x <= canvas.width() - 24.0);
    assert!(popup.y <= canvas.height() - 24.0);
    assert!(grid.x <= popup.x - 20.0);
    assert!(grid.y <= canvas.height() - 118.0);
}

#[test]
fn retain_existing_shape_id_clears_stale_selection() {
    assert_eq!(
        retain_existing_shape_id(Some(10), |shape_id| shape_id == 10),
        Some(10)
    );
    assert_eq!(
        retain_existing_shape_id(Some(20), |shape_id| shape_id == 10),
        None
    );
    assert_eq!(
        retain_existing_shape_id(None, |shape_id| shape_id == 10),
        None
    );
}

#[test]
fn search_modes_have_display_labels() {
    assert_eq!(SearchMode::Pin.label(), "Pin");
    assert_eq!(SearchMode::Bus.label(), "Bus");
    assert_eq!(SearchMode::Group.label(), "Group");
}

#[test]
fn search_pattern_uses_standard_regex_syntax() {
    let pattern = search_pattern("Tile_X[01]_Y0_.*").unwrap();
    assert!(pattern.is_match("Tile_X0_Y0_ALU_out"));
    assert!(pattern.is_match("Tile_X1_Y0_ALU_out"));
    assert!(!pattern.is_match("Tile_X2_Y0_ALU_out"));
    assert!(!search_pattern("^Tile_X[01]_Y0_*$")
        .unwrap()
        .is_match("Tile_X0_Y0_ALU_out"));
}

#[test]
fn search_pattern_reports_invalid_regex() {
    assert!(search_pattern("[").is_err());
}

#[test]
fn object_visibility_default_matches_startup_drawing_data() {
    let visibility = ObjectVisibility::default();
    let enabled = DrawingCategory::ALL
        .into_iter()
        .filter(|category| visibility.is_category_visible(*category))
        .collect::<Vec<_>>();

    assert_eq!(
        enabled,
        vec![
            DrawingCategory::InstanceMacro,
            DrawingCategory::InstanceIo,
            DrawingCategory::InstanceClock,
            DrawingCategory::InstanceBuffer,
            DrawingCategory::InstanceSequential,
            DrawingCategory::InstanceLogic,
            DrawingCategory::InstanceTapTie,
            DrawingCategory::InstanceDecap,
            DrawingCategory::InstanceFiller,
            DrawingCategory::Halo,
            DrawingCategory::NetSignal,
            DrawingCategory::NetClock,
            DrawingCategory::NetOther,
            DrawingCategory::Placement,
            DrawingCategory::Boundaries,
            DrawingCategory::Fill,
            DrawingCategory::PdnPower,
            DrawingCategory::PdnGround,
        ]
    );
    assert!(!visibility.is_all_visible());
}

#[test]
fn default_object_visibility_allows_view_tiles_until_a_category_is_hidden() {
    let default = ObjectVisibility::default();
    assert!(default.allows_view_tiles());
    assert!(!ObjectVisibility {
        net_signal: false,
        ..default
    }
    .allows_view_tiles());
    let mut without_std_cells = default;
    without_std_cells.instances.logic = false;
    assert!(!without_std_cells.allows_view_tiles());

    let mut visibility = default;
    visibility.set_category_visible(DrawingCategory::Vias, true);
    assert!(visibility.allows_view_tiles());
    visibility.set_category_visible(DrawingCategory::Vias, false);
    assert!(!visibility.allows_view_tiles());
    visibility.set_category_visible(DrawingCategory::Vias, true);
    assert!(visibility.allows_view_tiles());
}

#[test]
fn object_visibility_hides_only_the_requested_owner_categories() {
    let visibility = ObjectVisibility {
        instances: crate::instance_visibility::InstanceClassVisibility {
            macro_: false,
            io_cell: false,
            clock: false,
            buffer: false,
            sequential: false,
            logic: false,
            tap_tie: false,
            decap: false,
            filler: false,
        },
        fill: false,
        io_pin: true,
        net_signal: false,
        net_clock: false,
        net_other: false,
        pdn_power: true,
        pdn_ground: true,
        tracks: true,
        halo: false,
        ..ObjectVisibility::default()
    };

    assert!(!visibility.includes_owner_type(OwnerType::InstanceBBox as u8));
    assert!(!visibility.includes_owner_type(OwnerType::InstanceHalo as u8));
    assert!(!visibility.includes_owner_type(OwnerType::NetWireSegment as u8));
    assert!(visibility.includes_owner_type(OwnerType::SpecialWireSegment as u8));
    assert!(visibility.includes_owner_type(OwnerType::PinPortShape as u8));
    assert!(visibility.includes_owner_type(OwnerType::InstancePinPortShape as u8));
    assert!(visibility.includes_owner_type(OwnerType::IoPinPortShape as u8));
    assert!(visibility.includes_owner_type(OwnerType::TrackGrid as u8));
    assert!(!visibility.is_all_visible());
}

#[test]
fn halo_category_toggles_independently_of_instance_classes() {
    let mut visibility = ObjectVisibility::default();
    assert!(visibility.is_category_visible(DrawingCategory::Halo));
    assert!(visibility.includes_owner_type(OwnerType::InstanceHalo as u8));

    visibility.set_category_visible(DrawingCategory::Halo, false);
    assert!(!visibility.is_category_visible(DrawingCategory::Halo));
    assert!(!visibility.includes_owner_type(OwnerType::InstanceHalo as u8));
    assert!(visibility.includes_owner_type(OwnerType::InstanceBBox as u8));

    visibility.set_category_visible(DrawingCategory::Halo, true);
    assert!(visibility.includes_owner_type(OwnerType::InstanceHalo as u8));
}

#[test]
fn instance_class_categories_toggle_independently() {
    let mut visibility = ObjectVisibility::default();
    assert_eq!(
        visibility.instances.tri_state(),
        crate::instance_visibility::TriState::All
    );

    visibility.set_category_visible(DrawingCategory::InstanceLogic, false);
    assert!(!visibility.is_category_visible(DrawingCategory::InstanceLogic));
    assert!(visibility.is_category_visible(DrawingCategory::InstanceMacro));
    assert!(visibility.is_category_visible(DrawingCategory::InstanceFiller));
    assert_eq!(
        visibility.instances.tri_state(),
        crate::instance_visibility::TriState::Partial
    );
    assert!(visibility.includes_owner_type(OwnerType::InstanceBBox as u8));

    visibility.instances.set_all(false);
    assert!(!visibility.includes_owner_type(OwnerType::InstanceBBox as u8));
    assert_eq!(
        visibility.instances.tri_state(),
        crate::instance_visibility::TriState::None
    );
}

#[test]
fn net_kind_maps_to_drawing_net_categories() {
    assert_eq!(
        net_kind_drawing_category(Some("signal")),
        DrawingCategory::NetSignal
    );
    assert_eq!(
        net_kind_drawing_category(Some("CLOCK")),
        DrawingCategory::NetClock
    );
    assert_eq!(
        net_kind_drawing_category(Some("power")),
        DrawingCategory::NetOther
    );
    assert_eq!(net_kind_drawing_category(None), DrawingCategory::NetOther);
}

#[test]
fn pdn_net_names_split_into_power_and_ground_categories() {
    assert_eq!(
        pdn_category_for_name(Some("VSS")),
        DrawingCategory::PdnGround
    );
    assert_eq!(
        pdn_category_for_name(Some("vss_dig")),
        DrawingCategory::PdnGround
    );
    assert_eq!(
        pdn_category_for_name(Some("GND")),
        DrawingCategory::PdnGround
    );
    assert_eq!(
        pdn_category_for_name(Some("VDD")),
        DrawingCategory::PdnPower
    );
    assert_eq!(
        pdn_category_for_name(Some("VCC_CORE")),
        DrawingCategory::PdnPower
    );
    assert_eq!(pdn_category_for_name(None), DrawingCategory::PdnPower);
}

#[test]
fn extended_drawing_categories_control_vias_and_context_geometry() {
    let mut visibility = ObjectVisibility::default();
    visibility.set_all_visible(true);
    visibility.set_category_visible(DrawingCategory::Vias, false);
    visibility.set_category_visible(DrawingCategory::Tracks, false);
    visibility.set_category_visible(DrawingCategory::GCells, false);
    visibility.set_category_visible(DrawingCategory::Obstructions, false);

    assert!(!visibility.includes_owner_type(OwnerType::Via as u8));
    assert!(!visibility.includes_owner_type(OwnerType::TrackGrid as u8));
    assert!(!visibility.includes_owner_type(OwnerType::GCellGrid as u8));
    assert!(!visibility.includes_owner_type(OwnerType::Blockage as u8));
    assert!(!visibility.includes_owner_type(OwnerType::Obs as u8));
    assert!(visibility.includes_owner_type(OwnerType::Fill as u8));
}

#[test]
fn drawing_categories_cover_every_mapped_owner_type() {
    for owner_type in [
        OwnerType::InstanceBBox,
        OwnerType::InstanceHalo,
        OwnerType::NetWireSegment,
        OwnerType::SpecialWireSegment,
        OwnerType::Via,
        OwnerType::PinPortShape,
        OwnerType::InstancePinPortShape,
        OwnerType::IoPinPortShape,
        OwnerType::Row,
        OwnerType::TrackGrid,
        OwnerType::GCellGrid,
        OwnerType::Blockage,
        OwnerType::Obs,
        OwnerType::Die,
        OwnerType::Core,
        OwnerType::Fill,
        OwnerType::Region,
        OwnerType::Slot,
    ] {
        assert!(DrawingCategory::ALL
            .into_iter()
            .any(|category| category.includes_owner_type(owner_type)));
    }
}

#[test]
fn owner_styles_preserve_layer_color_and_use_distinct_textures() {
    let base = LayerStyle::default_for_metadata(7, "MET1", 0, chip_display::ColorTheme::Vivid);
    let assert_layer_color = |style: LayerStyle| {
        assert_eq!(&style.rgba[..3], &base.rgba[..3]);
        assert_eq!(&style.frame_rgba[..3], &base.rgba[..3]);
    };
    let track = OwnerRef {
        owner_type: OwnerType::TrackGrid as u8,
        ..OwnerRef::default()
    };
    let gcell = OwnerRef {
        owner_type: OwnerType::GCellGrid as u8,
        ..OwnerRef::default()
    };
    let instance = OwnerRef {
        owner_type: OwnerType::InstanceBBox as u8,
        ..OwnerRef::default()
    };
    let net = OwnerRef {
        owner_type: OwnerType::NetWireSegment as u8,
        ..OwnerRef::default()
    };
    let pdn = OwnerRef {
        owner_type: OwnerType::SpecialWireSegment as u8,
        ..OwnerRef::default()
    };
    let pin = OwnerRef {
        owner_type: OwnerType::PinPortShape as u8,
        ..OwnerRef::default()
    };
    let instance_pin = OwnerRef {
        owner_type: OwnerType::InstancePinPortShape as u8,
        ..OwnerRef::default()
    };
    let io_pin = OwnerRef {
        owner_type: OwnerType::IoPinPortShape as u8,
        ..OwnerRef::default()
    };

    let track_style = style_for_shape(base, Some(&track), None);
    assert_layer_color(track_style);
    assert_eq!(track_style.fill_pattern, FillPattern::Hollow);
    assert_eq!(track_style.fill_alpha, 0);
    assert_eq!(track_style.frame_alpha, 82);
    assert_eq!(track_style.line_width_px, 1);

    let gcell_style = style_for_shape(base, Some(&gcell), None);
    assert_layer_color(gcell_style);
    assert_eq!(gcell_style.fill_pattern, FillPattern::Hollow);
    assert_eq!(gcell_style.line_width_px, 2);

    let instance_style = style_for_shape(base, Some(&instance), None);
    assert_layer_color(instance_style);
    assert_eq!(instance_style.fill_pattern, FillPattern::Solid);
    assert_eq!(instance_style.fill_alpha, 64);
    assert_eq!(instance_style.frame_alpha, 172);
    assert_eq!(instance_style.line_width_px, 1);

    let net_style = style_for_shape(base, Some(&net), None);
    assert_layer_color(net_style);
    assert_eq!(net_style.fill_pattern, FillPattern::DiagonalHatch);
    assert!(net_style.fill_alpha >= 56);

    let pdn_style = style_for_shape(base, Some(&pdn), None);
    assert_layer_color(pdn_style);
    assert_eq!(pdn_style.fill_pattern, FillPattern::Grid);
    assert_eq!(pdn_style.line_width_px, 2);

    let pin_style = style_for_shape(base, Some(&pin), None);
    assert_layer_color(pin_style);
    assert_eq!(pin_style.fill_pattern, FillPattern::Grid);
    assert_eq!(pin_style.line_width_px, 2);

    let instance_pin_style = style_for_shape(base, Some(&instance_pin), None);
    assert_layer_color(instance_pin_style);
    assert_eq!(instance_pin_style.fill_pattern, FillPattern::Grid);
    assert_eq!(instance_pin_style.line_width_px, 2);

    let io_pin_style = style_for_shape(base, Some(&io_pin), None);
    assert_eq!(&io_pin_style.rgba[..3], &[245, 190, 32]);
    assert_eq!(&io_pin_style.frame_rgba[..3], &[255, 222, 89]);
    assert_eq!(io_pin_style.fill_pattern, FillPattern::CrossHatch);
    assert_eq!(io_pin_style.line_width_px, 2);

    let halo = OwnerRef {
        owner_type: OwnerType::InstanceHalo as u8,
        ..OwnerRef::default()
    };
    let halo_style = style_for_shape(base, Some(&halo), None);
    assert_eq!(&halo_style.rgba[..3], &[255, 140, 0]);
    assert_eq!(&halo_style.frame_rgba[..3], &[255, 140, 0]);
    assert_eq!(halo_style.fill_pattern, FillPattern::HorizontalHatch);
    assert_eq!(halo_style.line_width_px, 1);
    // The fixed orange must not follow the owning layer's color.
    let other_base =
        LayerStyle::default_for_metadata(9, "MET3", 0, chip_display::ColorTheme::Vivid);
    let other_halo_style = style_for_shape(other_base, Some(&halo), None);
    assert_eq!(&other_halo_style.rgba[..3], &[255, 140, 0]);
    assert_eq!(&other_halo_style.frame_rgba[..3], &[255, 140, 0]);
    // Real halo shapes live on the layout-geometry layer; the fixed orange
    // must survive that layer's transparent-gray conversion.
    let layout_halo_style = style_for_shape(layout_geometry_layer_style(), Some(&halo), None);
    assert_eq!(&layout_halo_style.rgba, &[255, 140, 0, 38]);
    assert_eq!(&layout_halo_style.frame_rgba, &[255, 140, 0, 156]);

    let via = OwnerRef {
        owner_type: OwnerType::Via as u8,
        ..OwnerRef::default()
    };
    let via_style = style_for_shape(base, Some(&via), None);
    assert_layer_color(via_style);
    assert_eq!(via_style.fill_pattern, FillPattern::XMark);
    assert_eq!(via_style.line_width_px, 1);
}

#[test]
fn layout_geometry_layer_uses_transparent_gray_styles() {
    let layout = layout_geometry_layer_style();
    assert_eq!(layout.rgba, [148, 148, 148, 48]);
    assert_eq!(layout.frame_rgba, [148, 148, 148, 128]);

    let instance = OwnerRef {
        owner_type: OwnerType::InstanceBBox as u8,
        ..OwnerRef::default()
    };
    let instance_style = style_for_shape(layout, Some(&instance), None);
    assert_eq!(instance_style.rgba, [148, 148, 148, 48]);
    assert_eq!(instance_style.frame_rgba, [148, 148, 148, 128]);
    assert_eq!(instance_style.fill_pattern, FillPattern::Solid);

    for owner_type in [OwnerType::Die, OwnerType::Core, OwnerType::Row] {
        let owner = OwnerRef {
            owner_type: owner_type as u8,
            ..OwnerRef::default()
        };
        let style = style_for_shape(layout, Some(&owner), None);
        assert_eq!(&style.rgba[..3], &[148; 3]);
        assert_eq!(&style.frame_rgba[..3], &[148; 3]);
        assert_eq!(style.fill_pattern, FillPattern::Hollow);
    }
}

#[test]
fn shape_label_kind_maps_supported_owners() {
    for (owner_type, path0, expected) in [
        (OwnerType::IoPinPortShape, 0, ShapeLabelKind::IoPin),
        (OwnerType::PinPortShape, 0, ShapeLabelKind::IoPin),
        (OwnerType::PinPortShape, 1, ShapeLabelKind::Pin),
        (OwnerType::InstancePinPortShape, 1, ShapeLabelKind::Pin),
        (OwnerType::NetWireSegment, 0, ShapeLabelKind::Net),
        (OwnerType::SpecialWireSegment, 0, ShapeLabelKind::Pdn),
        (OwnerType::InstanceBBox, 0, ShapeLabelKind::Instance),
    ] {
        let owner = OwnerRef {
            owner_type: owner_type as u8,
            path0,
            ..OwnerRef::default()
        };
        assert_eq!(shape_label_kind(owner_type, &owner), Some(expected));
    }
    assert_eq!(shape_label_kind(OwnerType::Via, &OwnerRef::default()), None);
}

#[test]
fn pin_label_uses_local_pin_name() {
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 1000,
        hy: 1000,
    };
    let canvas = egui::Rect::from_min_size(egui::pos2(0.0, 0.0), egui::vec2(1000.0, 1000.0));
    let geometry = ShapeGeometry::Rect(Rect32 {
        lx: 100,
        ly: 100,
        hx: 300,
        hy: 220,
    });
    let owner = OwnerRef {
        owner_type: OwnerType::InstancePinPortShape as u8,
        owner_id: 31,
        path0: 7,
        ..OwnerRef::default()
    };

    let cpu = shape_label_candidate(
        geometry,
        Some(&owner),
        Some("BNDRY_CAP_143/VSS"),
        false,
        false,
        world,
        canvas,
        1.0,
        egui::Vec2::ZERO,
    )
    .expect("cpu pin candidate");

    assert_eq!(cpu.kind, ShapeLabelKind::Pin);
    assert_eq!(cpu.text, "VSS");
}

#[test]
fn context_owner_types_are_deferred_until_zoomed_in() {
    assert!(is_context_owner_type(OwnerType::TrackGrid as u8));
    assert!(is_context_owner_type(OwnerType::GCellGrid as u8));
    assert!(!is_context_owner_type(OwnerType::Row as u8));
    assert!(is_context_owner_type(OwnerType::Obs as u8));
    assert!(!is_context_owner_type(OwnerType::NetWireSegment as u8));
    assert!(!is_context_owner_type(OwnerType::InstanceBBox as u8));
}

#[test]
fn layout_level_owner_styles_do_not_require_layer_visibility() {
    assert!(!owner_uses_layer_visibility(Some(OwnerType::InstanceBBox)));
    assert!(!owner_uses_layer_visibility(Some(OwnerType::InstanceHalo)));
    assert!(!owner_uses_layer_visibility(Some(OwnerType::Die)));
    assert!(!owner_uses_layer_visibility(Some(OwnerType::Core)));
    assert!(!owner_uses_layer_visibility(Some(OwnerType::Row)));
    assert!(!owner_uses_layer_visibility(Some(OwnerType::Region)));

    assert!(owner_uses_layer_visibility(Some(OwnerType::NetWireSegment)));
    assert!(owner_uses_layer_visibility(Some(
        OwnerType::SpecialWireSegment
    )));
    assert!(owner_uses_layer_visibility(Some(OwnerType::PinPortShape)));
    assert!(owner_uses_layer_visibility(Some(
        OwnerType::InstancePinPortShape
    )));
    assert!(owner_uses_layer_visibility(Some(OwnerType::IoPinPortShape)));
    assert!(owner_uses_layer_visibility(Some(OwnerType::Via)));
    assert!(owner_uses_layer_visibility(None));

    let layout_shape = ShapeRecord {
        layer_id: LAYOUT_GEOMETRY_LAYER,
        ..ShapeRecord::default()
    };
    assert!(!shape_uses_layer_visibility(
        &layout_shape,
        Some(OwnerType::GCellGrid)
    ));
    assert!(!shape_uses_layer_visibility(
        &layout_shape,
        Some(OwnerType::TrackGrid)
    ));
    assert!(!shape_uses_layer_visibility(
        &layout_shape,
        Some(OwnerType::Blockage)
    ));

    let physical_shape = ShapeRecord {
        layer_id: 7,
        ..ShapeRecord::default()
    };
    assert!(shape_uses_layer_visibility(
        &physical_shape,
        Some(OwnerType::TrackGrid)
    ));
}

#[test]
fn parameterized_grid_visible_indices_clip_to_viewport_by_direction() {
    let grid = GridMetadata {
        grid_type: "track".to_string(),
        direction: "x".to_string(),
        start: 100,
        step: 200,
        count: 4,
        ..GridMetadata::default()
    };
    assert_eq!(
        grid_visible_indices(
            &grid,
            Rect32 {
                lx: 50,
                ly: -1000,
                hx: 550,
                hy: 1000,
            },
        ),
        vec![0, 1, 2]
    );
    assert_eq!(
        grid_visible_indices(
            &grid,
            Rect32 {
                lx: 101,
                ly: -1000,
                hx: 499,
                hy: 1000,
            },
        ),
        vec![1]
    );

    let y_grid = GridMetadata {
        direction: "y".to_string(),
        ..grid
    };
    assert_eq!(
        grid_visible_indices(
            &y_grid,
            Rect32 {
                lx: -1000,
                ly: 50,
                hx: 1000,
                hy: 550,
            },
        ),
        vec![0, 1, 2]
    );
}

#[test]
fn parameterized_grid_lines_clip_to_design_bounds() {
    let viewport = Rect32 {
        lx: -40,
        ly: 20,
        hx: 60,
        hy: 140,
    };
    let design_bounds = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let x_grid = GridMetadata {
        direction: "x".to_string(),
        ..GridMetadata::default()
    };
    assert_eq!(
        parameterized_grid_line_endpoints(&x_grid, 50, viewport, design_bounds),
        Some((Point32 { x: 50, y: 20 }, Point32 { x: 50, y: 100 }))
    );

    let y_grid = GridMetadata {
        direction: "y".to_string(),
        ..GridMetadata::default()
    };
    assert_eq!(
        parameterized_grid_line_endpoints(&y_grid, 40, viewport, design_bounds),
        Some((Point32 { x: 0, y: 40 }, Point32 { x: 60, y: 40 }))
    );
    assert_eq!(
        parameterized_grid_line_endpoints(
            &x_grid,
            50,
            Rect32 {
                lx: 120,
                ly: 120,
                hx: 160,
                hy: 160,
            },
            design_bounds,
        ),
        None
    );

    let drc_viewport = Rect32 {
        lx: -20_405,
        ly: 23_796,
        hx: 35_574,
        hy: 68_467,
    };
    let drc_die = Rect32 {
        lx: 0,
        ly: 0,
        hx: 59_076,
        hy: 59_076,
    };
    assert_eq!(
        parameterized_grid_line_endpoints(&x_grid, 20_300, drc_viewport, drc_die),
        Some((
            Point32 {
                x: 20_300,
                y: 23_796,
            },
            Point32 {
                x: 20_300,
                y: 59_076,
            },
        ))
    );
    assert_eq!(
        parameterized_grid_line_endpoints(&y_grid, 23_900, drc_viewport, drc_die),
        Some((
            Point32 { x: 0, y: 23_900 },
            Point32 {
                x: 35_574,
                y: 23_900,
            },
        ))
    );
}

#[test]
fn grid_reference_bounds_use_only_alive_die_shapes() {
    let owners = [
        OwnerRef {
            owner_type: OwnerType::Die as u8,
            ..OwnerRef::default()
        },
        OwnerRef {
            owner_type: OwnerType::InstanceBBox as u8,
            ..OwnerRef::default()
        },
    ];
    let shapes = [
        ShapeRecord {
            owner_index: 0,
            state: ShapeState::Alive as u8,
            bbox: Rect32 {
                lx: 0,
                ly: 0,
                hx: 100,
                hy: 100,
            },
            ..ShapeRecord::default()
        },
        ShapeRecord {
            owner_index: 1,
            state: ShapeState::Alive as u8,
            bbox: Rect32 {
                lx: -50,
                ly: -50,
                hx: 150,
                hy: 150,
            },
            ..ShapeRecord::default()
        },
        ShapeRecord {
            owner_index: 0,
            state: ShapeState::Deleted as u8,
            bbox: Rect32 {
                lx: -100,
                ly: -100,
                hx: 200,
                hy: 200,
            },
            ..ShapeRecord::default()
        },
    ];

    assert_eq!(
        grid_reference_bounds_from_records(&shapes, &owners),
        Some(Rect32 {
            lx: 0,
            ly: 0,
            hx: 100,
            hy: 100,
        })
    );
}

#[test]
fn parameterized_grid_indices_are_sampled_when_viewport_contains_many_lines() {
    let grid = GridMetadata {
        grid_type: "gcell".to_string(),
        direction: "x".to_string(),
        start: 0,
        step: 1,
        count: 10000,
        ..GridMetadata::default()
    };
    let indices = grid_visible_indices(
        &grid,
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 9999,
            hy: 10,
        },
    );

    assert!(indices.len() <= MAX_PARAMETERIZED_GRID_LINES_PER_GRID);
    assert_eq!(indices.first(), Some(&0));
    assert!(indices.last().is_some_and(|index| *index <= 9999));
}

#[test]
fn parameterized_grid_visibility_respects_zoom_category_and_layers() {
    let mut layers = vec![layer_state(1, false), layer_state(2, true)];
    layers[0].name = "M1".to_string();
    layers[1].name = "M2".to_string();
    let mut grid_visibility = ObjectVisibility::default();
    grid_visibility.set_category_visible(DrawingCategory::Tracks, true);
    let grid = GridMetadata {
        grid_type: "track".to_string(),
        direction: "x".to_string(),
        start: 0,
        step: 100,
        count: 4,
        layer_names: vec!["M1".to_string()],
        ..GridMetadata::default()
    };

    assert!(!parameterized_grid_is_visible(
        &grid,
        &layers,
        grid_visibility,
        2.0
    ));
    layers[0].visible = true;
    assert!(parameterized_grid_is_visible(
        &grid,
        &layers,
        grid_visibility,
        2.0
    ));
    assert!(!parameterized_grid_is_visible(
        &grid,
        &layers,
        grid_visibility,
        1.0
    ));

    let mut hidden_guides = grid_visibility;
    hidden_guides.set_category_visible(DrawingCategory::Tracks, false);
    assert!(!parameterized_grid_is_visible(
        &grid,
        &layers,
        hidden_guides,
        2.0
    ));
}

#[test]
fn unrouted_net_guides_reuse_net_category_visibility_without_layer_filters() {
    let guide = UnroutedNetGuide {
        net_name: "clk".to_string(),
        net_kind: "clock".to_string(),
        directed: false,
        hub: Point32 { x: 50, y: 50 },
        pin_centers: [Point32 { x: 10, y: 10 }, Point32 { x: 90, y: 90 }].into(),
        bbox: Rect32 {
            lx: 10,
            ly: 10,
            hx: 90,
            hy: 90,
        },
    };
    let viewport = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let mut visibility = ObjectVisibility::default();

    assert!(unrouted_net_guide_is_visible(&guide, visibility, viewport));
    visibility.set_category_visible(DrawingCategory::NetClock, false);
    assert!(!unrouted_net_guide_is_visible(&guide, visibility, viewport));

    visibility.set_category_visible(DrawingCategory::NetClock, true);

    assert!(unrouted_net_guide_is_visible(&guide, visibility, viewport));
}

#[test]
fn dashed_line_segment_count_matches_segment_iterator() {
    for length in [
        0.0, 0.4, 0.5, 0.6, 1.0, 7.0, 8.0, 13.0, 13.1, 100.0, 10_000.0,
    ] {
        let begin = egui::pos2(10.0, 20.0);
        let end = egui::pos2(10.0 + length, 20.0);
        assert_eq!(
            dashed_line_segment_count(begin, end, 8.0, 5.0),
            dashed_line_segments(begin, end, 8.0, 5.0).len(),
            "length {length}"
        );
    }
}

fn flyline_test_guide(hub: Point32, pin_offsets: &[Point32], bbox: Rect32) -> UnroutedNetGuide {
    UnroutedNetGuide {
        net_name: "n".to_string(),
        net_kind: "signal".to_string(),
        directed: false,
        hub,
        pin_centers: pin_offsets
            .iter()
            .map(|offset| Point32 {
                x: hub.x + offset.x,
                y: hub.y + offset.y,
            })
            .collect(),
        bbox,
    }
}

fn flyline_test_world() -> (Rect32, egui::Rect) {
    (
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 1_000_000,
            hy: 1_000_000,
        },
        egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1000.0, 800.0)),
    )
}

fn flyline_selection(
    guides: &[UnroutedNetGuide],
    viewport: Rect32,
    world: Rect32,
    canvas: egui::Rect,
) -> Vec<(usize, usize)> {
    let mut visibility = ObjectVisibility::default();
    visibility.net_signal = true;
    select_unrouted_net_guide_lines(
        guides,
        visibility,
        viewport,
        world,
        canvas,
        1.0,
        egui::Vec2::ZERO,
    )
}

#[test]
fn flyline_selection_skips_guides_below_min_screen_span() {
    let (world, canvas) = flyline_test_world();
    let viewport = world;
    let hub = Point32 {
        x: 500_000,
        y: 500_000,
    };
    // A 200 dbu bounding box is far below 6 px on a 1000 px canvas.
    let tiny = flyline_test_guide(
        hub,
        &[Point32 { x: 100, y: 100 }],
        Rect32 {
            lx: hub.x - 100,
            ly: hub.y - 100,
            hx: hub.x + 100,
            hy: hub.y + 100,
        },
    );
    assert!(flyline_selection(&[tiny], viewport, world, canvas).is_empty());
}

#[test]
fn flyline_selection_strides_lines_over_budget() {
    let (world, canvas) = flyline_test_world();
    let viewport = world;
    let mut guides = Vec::new();
    for g in 0..60 {
        let hub = Point32 {
            x: 50_000 + g * 10_000,
            y: 500_000,
        };
        // Noncoincident pins a few dbu from the hub produce no dashes,
        // so only the line stride limits selection.
        let offsets: Vec<Point32> = (0..1000)
            .map(|i| Point32 {
                x: 1 + i % 7,
                y: i % 5,
            })
            .collect();
        guides.push(flyline_test_guide(
            hub,
            &offsets,
            Rect32 {
                lx: hub.x - 5_000,
                ly: hub.y - 5_000,
                hx: hub.x + 5_000,
                hy: hub.y + 5_000,
            },
        ));
    }
    let selected = flyline_selection(&guides, viewport, world, canvas);
    assert_eq!(selected.len(), 30_000);
    assert!(selected.len() <= FLYLINE_MAX_LINES_PER_FRAME);
}

#[test]
fn flyline_selection_caps_total_segments() {
    let (world, canvas) = flyline_test_world();
    let viewport = world;
    let hub = Point32 {
        x: 500_000,
        y: 500_000,
    };
    // 10000 pins spread across the full die: lines average hundreds of
    // screen pixels (~25+ segments each, ~250K total), so the segment
    // budget binds even though the line count is far below the line cap.
    let offsets: Vec<Point32> = (0..10_000)
        .map(|i| Point32 {
            x: -500_000 + i * 100,
            y: -500_000 + i * 100,
        })
        .collect();
    let guides = [flyline_test_guide(
        hub,
        &offsets,
        Rect32 {
            lx: 0,
            ly: 0,
            hx: 1_000_000,
            hy: 1_000_000,
        },
    )];
    let selected = flyline_selection(&guides, viewport, world, canvas);
    assert!(selected.len() < 10_000);
    let mut segment_total = 0usize;
    for (guide_index, pin_index) in &selected {
        let guide = &guides[*guide_index];
        let begin = world_to_screen_point(guide.hub, world, canvas, 1.0, egui::Vec2::ZERO);
        let end = world_to_screen_point(
            guide.pin_centers[*pin_index],
            world,
            canvas,
            1.0,
            egui::Vec2::ZERO,
        );
        segment_total += dashed_line_segment_count(begin, end, 8.0, 5.0);
    }
    assert!(segment_total <= FLYLINE_MAX_SEGMENTS_PER_FRAME);
}

fn paint_directed_flyline_test(
    guide: UnroutedNetGuide,
    world: Rect32,
    canvas: egui::Rect,
    clip: egui::Rect,
    zoom: f32,
    pan: egui::Vec2,
) -> Vec<egui::epaint::ClippedShape> {
    let context = egui::Context::default();
    let mut visibility = ObjectVisibility::default();
    visibility.set_category_visible(DrawingCategory::NetClock, true);
    context
        .run(egui::RawInput::default(), |ctx| {
            let painter = ctx
                .layer_painter(egui::LayerId::background())
                .with_clip_rect(clip);
            paint_unrouted_net_guides(
                &painter,
                std::slice::from_ref(&guide),
                visibility,
                screen_to_world_rect(canvas, world, canvas, zoom, pan),
                world,
                canvas,
                zoom,
                pan,
            );
        })
        .shapes
}

#[test]
fn directed_flylines_budget_counts_emitted_dashes_and_sink_markers() {
    let (world, canvas) = flyline_test_world();
    let pin_count = 30_000;
    let shapes = paint_directed_flyline_test(
        UnroutedNetGuide {
            net_name: "clk".into(),
            net_kind: "clock".into(),
            hub: Point32 {
                x: 500_000,
                y: 500_000,
            },
            pin_centers: (0..pin_count)
                .map(|i| Point32 {
                    x: 560_000 + i / 1000,
                    y: 500_000 + i % 1000,
                })
                .collect(),
            bbox: world,
            directed: true,
        },
        world,
        canvas,
        canvas,
        1.0,
        egui::Vec2::ZERO,
    );
    let dashes = shapes
        .iter()
        .filter(|shape| matches!(shape.shape, egui::Shape::LineSegment { .. }))
        .count();
    let sinks = shapes
        .iter()
        .filter(|shape| matches!(shape.shape, egui::Shape::Circle(circle) if circle.radius == 1.5))
        .count();
    // Every branch costs four dashes and one marker and the segment cap binds.
    assert_eq!(dashes, 4 * sinks);
    assert_eq!(dashes + sinks, FLYLINE_MAX_SEGMENTS_PER_FRAME);
    assert!(sinks < pin_count as usize);
}

#[test]
fn high_zoom_flyline_clips_dashes_without_restarting_phase() {
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100.0, 100.0));
    let shapes = paint_directed_flyline_test(
        UnroutedNetGuide {
            net_name: "clk".into(),
            net_kind: "clock".into(),
            hub: Point32 { x: 0, y: 50 },
            pin_centers: [Point32 { x: 50, y: 50 }].into(),
            bbox: world,
            directed: true,
        },
        world,
        canvas,
        canvas,
        100.0,
        egui::vec2(3.0, 0.0),
    );
    let segments: Vec<_> = shapes
        .iter()
        .filter_map(|shape| match shape.shape {
            egui::Shape::LineSegment {
                points: [from, to], ..
            } => {
                assert_eq!((from.y, to.y), (50.0, 50.0));
                Some((from.x, to.x))
            }
            _ => None,
        })
        .collect();
    // The driver projects to x=-4947, so the visible phase precedes x=0.
    assert_eq!(
        segments,
        [
            (-1.5, 1.0),
            (6.0, 14.0),
            (19.0, 27.0),
            (32.0, 40.0),
            (45.0, 53.0)
        ]
    );
    assert!(shapes.iter().any(|shape| matches!(
        shape.shape, egui::Shape::Circle(circle) if circle.center == egui::pos2(53.0, 50.0) && circle.radius == 1.5
    )));
}

#[test]
fn flyline_sink_marker_survives_subclip_between_stroke_and_marker_radii() {
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100.0, 100.0));
    let clip = egui::Rect::from_min_max(egui::pos2(40.0, 51.375), canvas.max);
    let shapes = paint_directed_flyline_test(
        UnroutedNetGuide {
            net_name: "clk".into(),
            net_kind: "clock".into(),
            hub: Point32 { x: 10, y: 50 },
            pin_centers: [Point32 { x: 70, y: 50 }].into(),
            bbox: world,
            directed: true,
        },
        world,
        canvas,
        clip,
        1.0,
        egui::Vec2::ZERO,
    );
    assert!(shapes.iter().any(|shape| matches!(
        shape.shape, egui::Shape::Circle(circle) if circle.center == egui::pos2(70.0, 50.0) && circle.radius == 1.5
    )));
    assert!(!shapes
        .iter()
        .any(|shape| matches!(shape.shape, egui::Shape::LineSegment { .. })));
}

#[test]
fn flyline_sink_markers_overlapping_canvas_edge_are_budgeted_and_painted() {
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100_000_000,
        hy: 100_000_000,
    };
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(1000.0, 1000.0));
    let guide = UnroutedNetGuide {
        net_name: "clk".into(),
        net_kind: "clock".into(),
        hub: Point32 {
            x: 50_000_000,
            y: world.hy,
        },
        pin_centers: (0..30_000)
            .map(|i| Point32 {
                x: 54_500_000 + i,
                y: world.hy,
            })
            .collect(),
        bbox: Rect32 {
            lx: 50_000_000,
            ly: world.hy,
            hx: 54_529_999,
            hy: world.hy,
        },
        directed: true,
    };
    assert!(!guide.bbox.intersects(screen_to_world_rect(
        canvas,
        world,
        canvas,
        1.0,
        egui::vec2(0.0, -0.5),
    )));
    let paint = |offset| {
        paint_directed_flyline_test(
            guide.clone(),
            world,
            canvas,
            canvas,
            1.0,
            egui::vec2(0.0, offset),
        )
    };
    let mut dashes = 0;
    let mut markers = 0;
    for shape in paint(-0.5) {
        match shape.shape {
            egui::Shape::LineSegment { .. } => dashes += 1,
            egui::Shape::Circle(circle) => {
                assert_eq!((circle.center.y, circle.radius), (-0.5, 1.5));
                markers += 1;
            }
            other => panic!("unexpected flyline shape: {other:?}"),
        }
    }
    assert_eq!(markers, FLYLINE_MAX_SEGMENTS_PER_FRAME / 5);
    assert_eq!(dashes, 4 * markers);
    assert!(paint(-3.0).is_empty());
}

#[test]
fn directed_flylines_paint_from_each_driver_and_share_the_net_override() {
    let world = Rect32 {
        lx: 0,
        ly: 0,
        hx: 100,
        hy: 100,
    };
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(100.0, 100.0));
    let guides = [
        UnroutedNetGuide {
            net_name: "clk".into(),
            net_kind: "clock".into(),
            hub: Point32 { x: 10, y: 70 },
            pin_centers: [
                Point32 { x: 45, y: 70 },
                Point32 { x: 10, y: 30 },
                Point32 { x: 10, y: 70 },
            ]
            .into(),
            bbox: world,
            directed: true,
        },
        UnroutedNetGuide {
            net_name: "clk".into(),
            net_kind: "clock".into(),
            hub: Point32 { x: 70, y: 30 },
            pin_centers: [Point32 { x: 80, y: 30 }].into(),
            bbox: world,
            directed: true,
        },
    ];
    let mut visibility = ObjectVisibility::default();
    visibility.set_category_visible(DrawingCategory::NetClock, true);
    assert_eq!(
        select_unrouted_net_guide_lines(
            &guides,
            visibility,
            world,
            world,
            canvas,
            1.0,
            egui::Vec2::ZERO,
        ),
        [(0, 0), (0, 1), (1, 0)],
    );
    let mut counts = BTreeMap::new();
    add_unrouted_net_guide_counts(&mut counts, &guides);
    assert_eq!(counts, BTreeMap::from([(DrawingCategory::NetClock, 3)]));
    let context = egui::Context::default();
    let draw = |clock_visible, override_visible| {
        let mut visibility = ObjectVisibility::default();
        visibility.set_category_visible(DrawingCategory::NetClock, clock_visible);
        let overrides = BTreeMap::from([("clk".to_string(), override_visible)]);
        let mut drawn = 0;
        let output = context.run(egui::RawInput::default(), |ctx| {
            let painter = ctx
                .layer_painter(egui::LayerId::background())
                .with_clip_rect(canvas);
            drawn = paint_unrouted_net_guides_with_overrides(
                &painter,
                &guides,
                visibility,
                world,
                world,
                canvas,
                1.0,
                egui::Vec2::ZERO,
                Some(&overrides),
            );
        });
        (drawn, output.shapes)
    };

    let (drawn, shapes) = draw(false, true);
    assert_eq!(drawn, 3);
    let to_screen = |pin| world_to_screen_point(pin, world, canvas, 1.0, egui::Vec2::ZERO);
    let expected_segments: Vec<_> = guides
        .iter()
        .flat_map(|guide| {
            guide
                .pin_centers
                .iter()
                .filter(|&&sink| sink != guide.hub)
                .flat_map(|&sink| {
                    dashed_line_segments(to_screen(guide.hub), to_screen(sink), 8.0, 5.0)
                })
        })
        .collect();
    let mut segments = Vec::new();
    let mut markers = Vec::new();
    for shape in shapes {
        match shape.shape {
            egui::Shape::LineSegment {
                points: [from, to], ..
            } => segments.push((from, to)),
            egui::Shape::Circle(circle) => markers.push((circle.center, circle.radius)),
            other => panic!("unexpected flyline shape: {other:?}"),
        }
    }
    assert_eq!(segments, expected_segments);
    assert_eq!(
        markers,
        [
            (to_screen(guides[0].hub), 3.0),
            (to_screen(guides[0].pin_centers[0]), 1.5),
            (to_screen(guides[0].pin_centers[1]), 1.5),
            (to_screen(guides[1].hub), 3.0),
        ],
    );

    let (drawn, shapes) = draw(true, false);
    assert_eq!(drawn, 0);
    assert!(shapes.is_empty());
}

#[test]
fn unconnected_instances_do_not_create_signal_guides() {
    let prepared = native_test_viewer_source(false);
    let session = prepared.native_canvas.as_ref().unwrap().session();
    assert!(session.unrouted_net_guides().unwrap().is_empty());
    assert_eq!(
        session.unrouted_guide_counts().unwrap()[DrawingCategory::NetSignal as usize],
        0
    );
}

#[test]
fn physical_only_cell_families_are_distinct() {
    use crate::cell_style::{classify_master_and_name, CellKind::*};
    for (master, name, kind) in [
        ("FILLER64H7H", "", Filler),
        ("FILLCAP8H7H", "", Decap),
        ("FILLTAPH7R", "", TapTie),
        ("", "inst_fill", Filler),
        ("", "PHY_EDGE_0", Filler),
        ("", "PHY_TAP_1", TapTie),
        ("", "u_decap", Decap),
        ("", "u_endcap", TapTie),
    ] {
        assert_eq!(classify_master_and_name(None, master, name, None), kind);
    }
}

#[test]
fn dashed_line_segments_split_screen_line_into_dashes() {
    let segments = dashed_line_segments(egui::pos2(0.0, 0.0), egui::pos2(30.0, 0.0), 8.0, 4.0);

    assert_eq!(segments.len(), 3);
    assert_eq!(segments[0], (egui::pos2(0.0, 0.0), egui::pos2(8.0, 0.0)));
    assert_eq!(segments[2], (egui::pos2(24.0, 0.0), egui::pos2(30.0, 0.0)));
    assert!(dashed_line_segments(egui::pos2(1.0, 1.0), egui::pos2(1.0, 1.0), 8.0, 4.0).is_empty());
}

#[test]
fn parameterized_grid_stroke_uses_linked_layer_color() {
    let mut layers = vec![layer_state(1, true), layer_state(2, true)];
    layers[0].name = "M1".to_string();
    layers[0].style.rgba = [17, 34, 51, 44];
    layers[1].name = "M2".to_string();
    layers[1].style.rgba = [90, 80, 70, 44];
    let grid = GridMetadata {
        grid_type: "track".to_string(),
        layer_names: vec!["M2".to_string()],
        ..GridMetadata::default()
    };

    let track_stroke = parameterized_grid_stroke(&grid, &layers, OwnerType::TrackGrid);
    assert_eq!(track_stroke.width, 1.0);
    assert_eq!(
        track_stroke.color,
        egui::Color32::from_rgba_unmultiplied(90, 80, 70, 82)
    );

    let gcell_stroke = parameterized_grid_stroke(&grid, &layers, OwnerType::GCellGrid);
    assert_eq!(gcell_stroke.width, 2.0);
    assert_eq!(
        gcell_stroke.color,
        egui::Color32::from_rgba_unmultiplied(90, 80, 70, 104)
    );
}

#[test]
fn unbound_parameterized_grids_use_transparent_gray_layout_color() {
    let grid = GridMetadata::default();

    let track_stroke = parameterized_grid_stroke(&grid, &[], OwnerType::TrackGrid);
    assert_eq!(track_stroke.width, 1.0);
    assert_eq!(
        track_stroke.color,
        egui::Color32::from_rgba_unmultiplied(148, 148, 148, 82)
    );

    let gcell_stroke = parameterized_grid_stroke(&grid, &[], OwnerType::GCellGrid);
    assert_eq!(gcell_stroke.width, 2.0);
    assert_eq!(
        gcell_stroke.color,
        egui::Color32::from_rgba_unmultiplied(148, 148, 148, 104)
    );
}

#[test]
fn layer_visibility_helpers_show_hide_and_invert_layers() {
    let mut layers = vec![
        layer_state(1, true),
        layer_state(2, false),
        layer_state(3, true),
    ];

    set_layer_visibility(&mut layers, false);
    assert_eq!(layer_visibility(&layers), vec![false, false, false]);

    set_layer_visibility(&mut layers, true);
    assert_eq!(layer_visibility(&layers), vec![true, true, true]);

    invert_layer_visibility(&mut layers);
    assert_eq!(layer_visibility(&layers), vec![false, false, false]);
}

#[test]
fn visible_layer_count_counts_only_enabled_layers() {
    let layers = vec![
        layer_state(1, true),
        layer_state(2, false),
        layer_state(3, true),
    ];

    assert_eq!(visible_layer_count(&layers), 2);
}

#[test]
fn native_layer_hover_shows_eccdb_technology_rules() {
    let dir = temp_snapshot_dir("native-layer-rules");
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let lef = fs::read_to_string(fixture.join("placed_pin.lef")).unwrap();
    let lef = lef
        .replace("END M1", "  AREA 0.04 ;\n  MINSTEP 0.05 ;\nEND M1")
        .replace(
            "END V1\n",
            "  WIDTH 0.08 ;\n  ENCLOSURE BELOW 0.01 0.02 ;\n  ENCLOSURE ABOVE 0.03 0.04 ;\nEND V1\n",
        )
        .replace("END M2", "  MINENCLOSEDAREA 0.07 ;\nEND M2");
    let path = dir.join("rules.lef");
    fs::write(&path, lef).unwrap();
    let source = NativeCanvasSource::LefDef {
        lefs: vec![path],
        def: fixture.join("placed_pin.def"),
    };
    let prepared = PreparedViewer::from_native(source, None).unwrap();
    let layers = layer_ui_states_from_summaries(
        prepared.layer_catalog,
        &BTreeMap::new(),
        chip_display::ColorTheme::Vivid,
    );
    let tooltip = |name| layer_hover_text(layers.iter().find(|layer| layer.name == name).unwrap());
    assert!(tooltip("M1").contains("min area: 40000\nmin step: 50"));
    assert!(tooltip("M2").contains("min area: 70000"));
    assert!(tooltip("V1").contains("width: 80"));
    assert!(
        tooltip("V1").contains("cut spacing: 100\nenclosure below: 10,20\nenclosure above: 30,40")
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn native_selection_shows_routed_via_definition() {
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let mut canvas = NativeCanvasScene::open(NativeCanvasSource::LefDef {
        lefs: vec![fixture.join("placed_pin.lef")],
        def: fixture.join("bus_search.def"),
    })
    .unwrap();
    let layers = canvas.session().layer_catalog().unwrap();
    let cut = layers.iter().find(|layer| layer.name == "V1").unwrap();
    canvas.select_at(
        Point32 { x: 2500, y: 1000 },
        0,
        &[cut.id.try_into().unwrap()],
        &[true; 32],
    );
    let detail = canvas
        .selected_detail()
        .expect("click selects the routed via");
    assert_eq!(detail.drawing_category, DrawingCategory::Vias as u8);
    assert_eq!(detail.kind_label, "via");
    assert_eq!(detail.owner_name, "BUS[0]");
    assert_eq!(detail.geometry_epoch, canvas.session().geometry_epoch());
    let lines = native_via_detail_lines(detail);
    assert!(lines.iter().any(|line| line == "via: V12"), "{lines:?}");
    assert!(
        lines.iter().any(|line| line == "via layers: M1 / V1 / M2"),
        "{lines:?}"
    );
    assert!(
        lines.iter().any(|line| line == "via default: true"),
        "{lines:?}"
    );
    assert!(
        lines.iter().any(|line| line == "via orientation: R0"),
        "{lines:?}"
    );
}

#[test]
fn native_canvas_refreshes_selected_detail_after_placement_edit() {
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let mut canvas = NativeCanvasScene::open(NativeCanvasSource::LefDef {
        lefs: vec![fixture.join("placed_pin.lef")],
        def: fixture.join("placed_pin.def"),
    })
    .unwrap();
    let session = canvas.session().clone();
    let original_epoch = session.geometry_epoch();
    let instance = session.placement_instance("U_N").unwrap().unwrap();
    canvas.select_entity(Some(instance.id), None);
    let selected = canvas.selected_detail().expect("instance is selected");
    assert_eq!(selected.owner_name, "U_N");
    assert_eq!(selected.kind_label, "rect");
    assert_eq!(selected.master_name, "CELL");
    assert_eq!(selected.site_name, "CORE_SITE");
    assert!(selected.has_owner_flags);
    assert_eq!(selected.geometry_epoch, original_epoch);
    assert_eq!((selected.ll_x, selected.ll_y), (1000, 1000));

    session
        .apply_placements(
            session.revision(),
            &[chip_view_backend::PlacementChange {
                name: instance.name,
                orientation: instance.orientation,
                status: instance.status,
                bounds: chip_view_backend::QueryRect {
                    ll_x: 1000,
                    ll_y: 3000,
                    ur_x: 3000,
                    ur_y: 4000,
                },
                status_only: false,
            }],
        )
        .unwrap();
    canvas.invalidate_after_edit();

    let refreshed = canvas.selected_detail().expect("selection is retained");
    assert_eq!(refreshed.entity_id, instance.id);
    assert_eq!(refreshed.owner_name, "U_N");
    assert_eq!((refreshed.ll_x, refreshed.ll_y), (1000, 3000));
    assert!(session.geometry_epoch() > original_epoch);
    assert_eq!(refreshed.geometry_epoch, session.geometry_epoch());
}

#[test]
fn layer_hover_text_includes_rule_metadata_when_available() {
    let mut layer = layer_state(4, true);
    layer.name = "M4".to_string();
    layer.layer_type = "routing".to_string();
    layer.display_role = "metal".to_string();
    layer.direction = "vertical".to_string();
    layer.width = 100;
    layer.pitch_x = 200;
    layer.pitch_y = 300;
    layer.min_spacing = 70;
    layer.min_area = 400;
    layer.min_step = 50;
    layer.cut_spacing = 80;
    layer.enclosure_below = "1,2".to_string();
    layer.enclosure_above = "3,4".to_string();
    layer.lef58_rule_count = 5;

    assert_eq!(
        layer_hover_text(&layer),
        "id: 4\norder: 4\ntype: routing\nstyle role: metal\ndirection: vertical\nwidth: 100\npitch: 200 300\nmin spacing: 70\nmin area: 400\nmin step: 50\ncut spacing: 80\nenclosure below: 1,2\nenclosure above: 3,4\nLEF58 rules: 5"
    );
}

#[test]
fn visible_layer_ids_for_render_query_are_sorted_from_visible_layer_map() {
    let visible_layers = BTreeMap::from([
        (
            7,
            LayerStyle::default_for_layer(7, chip_display::ColorTheme::Vivid),
        ),
        (
            3,
            LayerStyle::default_for_layer(3, chip_display::ColorTheme::Vivid),
        ),
    ]);

    assert_eq!(visible_layer_ids(&visible_layers), vec![3, 7]);
}

#[test]
fn visible_style_for_shape_skips_shapes_from_invisible_layers() {
    let visible_layers = BTreeMap::from([(
        3,
        LayerStyle::default_for_layer(3, chip_display::ColorTheme::Vivid),
    )]);
    let all_layers = BTreeMap::from([
        (
            3,
            LayerStyle::default_for_layer(3, chip_display::ColorTheme::Vivid),
        ),
        (
            4,
            LayerStyle::default_for_layer(4, chip_display::ColorTheme::Vivid),
        ),
    ]);
    let visible_shape = chip_model::ShapeRecord {
        layer_id: 3,
        ..chip_model::ShapeRecord::default()
    };
    let hidden_shape = chip_model::ShapeRecord {
        layer_id: 4,
        ..chip_model::ShapeRecord::default()
    };
    let hidden_instance = OwnerRef {
        owner_type: OwnerType::InstanceBBox as u8,
        ..OwnerRef::default()
    };

    assert!(
        visible_style_for_shape(&visible_shape, None, None, &visible_layers, &all_layers).is_some()
    );
    assert!(
        visible_style_for_shape(&hidden_shape, None, None, &visible_layers, &all_layers).is_none()
    );
    assert!(visible_style_for_shape(
        &hidden_shape,
        Some(&hidden_instance),
        None,
        &visible_layers,
        &all_layers
    )
    .is_some());
}

#[test]
fn render_query_layers_keep_layout_layer_for_layout_level_owner_categories() {
    let mut layers = vec![
        layer_state(0, false),
        layer_state(7, true),
        layer_state(8, false),
    ];

    assert_eq!(
        render_query_layer_ids(&layers, ObjectVisibility::default()),
        vec![0, 7]
    );

    let mut visibility = ObjectVisibility::default();
    visibility.instances.set_all(false);
    visibility.set_category_visible(DrawingCategory::Boundaries, false);
    visibility.set_category_visible(DrawingCategory::Placement, false);
    visibility.set_category_visible(DrawingCategory::Regions, false);
    visibility.set_category_visible(DrawingCategory::Fill, false);
    assert_eq!(render_query_layer_ids(&layers, visibility), vec![7]);

    layers[0].visible = true;
    assert_eq!(render_query_layer_ids(&layers, visibility), vec![0, 7]);

    let idb_only_layers = vec![layer_state(7, true), layer_state(8, false)];
    assert_eq!(
        render_query_layer_ids(&idb_only_layers, ObjectVisibility::default()),
        vec![0, 7]
    );

    for category in [
        DrawingCategory::Tracks,
        DrawingCategory::GCells,
        DrawingCategory::Obstructions,
        DrawingCategory::Regions,
    ] {
        let mut visibility = ObjectVisibility::default();
        visibility.set_all_visible(false);
        visibility.set_category_visible(category, true);
        assert_eq!(
            render_query_layer_ids(&idb_only_layers, visibility),
            vec![0, 7]
        );
    }
}

#[test]
fn pan_drag_applies_frame_delta() {
    let mut drag = PanDragState::default();
    drag.start(CanvasDragMode::Pan);
    let pan = drag.apply_pan_frame(egui::Vec2::ZERO, egui::vec2(10.0, 2.0));
    assert_eq!(pan, egui::vec2(10.0, 2.0));

    let pan = drag.apply_pan_frame(pan, egui::vec2(8.0, -3.0));

    assert_eq!(pan, egui::vec2(18.0, -1.0));
}

#[test]
fn pan_drag_state_resets_between_gestures() {
    let mut drag = PanDragState::default();
    drag.start_at(CanvasDragMode::MacroMove, egui::pos2(4., 5.));
    assert_eq!(
        drag.displacement(egui::pos2(14., 7.)),
        Some(egui::vec2(10., 2.))
    );
    drag.reset();
    assert_eq!(drag.mode(), None);
    drag.start(CanvasDragMode::Orbit);
    assert_eq!(drag.displacement(egui::pos2(14., 7.)), None);
}

#[test]
fn pending_edit_polling_requests_periodic_repaint() {
    assert_eq!(
        edit_poll_repaint_interval(true),
        Some(std::time::Duration::from_millis(100))
    );
    assert_eq!(edit_poll_repaint_interval(false), None);
}

#[test]
fn snapshot_file_signature_does_not_change_for_identical_file_state() {
    let dir = std::env::temp_dir().join(format!(
        "chip-viewer-native-signature-same-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("geometry.manifest");

    fs::write(&path, b"manifest").unwrap();
    let previous = snapshot_file_signature(vec![path.clone()]);
    let current = snapshot_file_signature(vec![path.clone()]);

    assert!(!snapshot_file_signature_changed(&previous, &current));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn snapshot_file_signature_detects_binary_file_size_changes() {
    let dir = std::env::temp_dir().join(format!(
        "chip-viewer-native-signature-size-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("geometry.shapes.bin");

    fs::write(&path, b"a").unwrap();
    let previous = snapshot_file_signature(vec![path.clone()]);
    fs::write(&path, b"abcdef").unwrap();
    let current = snapshot_file_signature(vec![path.clone()]);

    assert!(snapshot_file_signature_changed(&previous, &current));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn snapshot_file_signature_detects_missing_file_becoming_available() {
    let dir = std::env::temp_dir().join(format!(
        "chip-viewer-native-signature-missing-{}",
        std::process::id()
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("geometry.delta.bin");

    let previous = snapshot_file_signature(vec![path.clone()]);
    fs::write(&path, b"delta").unwrap();
    let current = snapshot_file_signature(vec![path.clone()]);

    assert!(snapshot_file_signature_changed(&previous, &current));

    let _ = fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn snapshot_file_signature_detects_atomic_replacement_at_same_length_and_mtime() {
    let dir = temp_snapshot_dir("same-mtime-publication");
    let original = dir.join("display.manifest");
    let replacement = dir.join("display.manifest.tmp");
    fs::write(&original, b"old").unwrap();
    let old_stamp = snapshot_file_stamp(&original).unwrap();
    fs::write(&replacement, b"new").unwrap();
    let mtime = old_stamp.modified.unwrap();
    fs::File::options()
        .write(true)
        .open(&replacement)
        .unwrap()
        .set_modified(mtime)
        .unwrap();
    fs::rename(replacement, &original).unwrap();

    let new_stamp = snapshot_file_stamp(&original).unwrap();
    assert_eq!(new_stamp.len, old_stamp.len);
    assert_eq!(new_stamp.modified, old_stamp.modified);
    assert_ne!(new_stamp, old_stamp);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn external_snapshot_refresh_records_reopened_manifest_file_set() {
    let dir = temp_snapshot_dir("external-refresh-new-buses");
    let manifest = write_native_companion(&dir);
    let geometry = manifest.parent().unwrap();
    let source = manifest_source::resolve(&manifest, None).unwrap().unwrap();
    let db = PreparedViewer::from_native(source, None).unwrap();
    let mut loaded = LoadedViewer::new(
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
    let buses = geometry.join("new.buses.txt");
    assert!(!loaded.snapshot_signature.files.contains_key(&buses));
    fs::write(&buses, "name\ttype\tleft\tright\tnet_count\tpin_count\n").unwrap();
    fs::write(&manifest, "dbu_per_micron=1000\nbuses=new.buses.txt\n").unwrap();
    loaded.next_snapshot_refresh_check = Instant::now() - Duration::from_secs(1);

    loaded.poll_external_snapshot_refresh();
    assert!(loaded.pending_reload.is_some());
    while loaded.pending_reload.is_some() {
        loaded.poll_reload();
        std::thread::sleep(Duration::from_millis(10));
    }

    assert_eq!(
        loaded
            .native_canvas
            .as_ref()
            .unwrap()
            .source()
            .bus_metadata(),
        Some(&buses)
    );
    assert!(loaded.snapshot_signature.files.contains_key(&buses));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn reload_while_reload_in_flight_is_rejected() {
    let mut loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        native_test_viewer_source(false),
        false,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::Gpu,
    );

    let first = loaded.reload_snapshot(ReloadCompletion::notify("reloaded", "failed"));
    assert!(first.is_ok());
    let second = loaded.reload_snapshot(ReloadCompletion::notify("reloaded", "failed"));
    assert!(second.is_err());
    assert_eq!(
        second.unwrap_err(),
        "geometry reload already in progress".to_string()
    );
    while loaded.pending_reload.is_some() {
        loaded.poll_reload();
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(loaded.last_edit_result.as_deref(), Some("reloaded"));
}

#[test]
fn failed_reload_keeps_existing_database() {
    let dir = temp_snapshot_dir("failed-reload-keeps-db");
    let source = native_macro_staging_fixture(&dir);
    let original_manifest = source.primary_path().clone();
    let db = PreparedViewer::from_native(source, None).unwrap();
    let mut loaded = LoadedViewer::new(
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
    let original = loaded.native_canvas.as_ref().unwrap().session().clone();
    fs::remove_file(&original_manifest).unwrap();

    loaded
        .reload_snapshot(ReloadCompletion::notify(
            "geometry snapshot reloaded",
            "failed to reload geometry",
        ))
        .unwrap();
    while loaded.pending_reload.is_some() {
        loaded.poll_reload();
        std::thread::sleep(Duration::from_millis(10));
    }

    assert!(loaded.pending_reload.is_none());
    assert!(loaded
        .last_edit_result
        .as_deref()
        .is_some_and(|message| message.starts_with("failed to reload geometry")));
    assert!(Arc::ptr_eq(
        &original,
        loaded.native_canvas.as_ref().unwrap().session()
    ));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn independently_saved_snapshots_keep_loaded_bus_members() {
    let dir = temp_snapshot_dir("saved-domain-buses");
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let original = dir.join("source-buses.txt");
    fs::copy(fixture.join("bus_search.buses.txt"), &original).unwrap();
    let session = chip_view_backend::BackendSession::open_lef_def(
        &[fixture.join("placed_pin.lef").to_str().unwrap().into()],
        fixture.join("bus_search.def").to_str().unwrap(),
    )
    .unwrap();
    session
        .load_bus_metadata(session.revision(), original.to_str().unwrap())
        .unwrap();
    let search_buses = |session: &chip_view_backend::BackendSession| {
        session
            .search_buses(16, &|name| name == "EXPLICIT", &|| true)
            .unwrap()
    };
    let expected = search_buses(&session);
    assert_eq!(expected.0.len(), 6);
    fs::remove_file(original).unwrap();
    let saved = dir.join("saved");
    session
        .save_placement_snapshot(session.revision(), saved.to_str().unwrap())
        .unwrap();
    for path in [&saved, &saved.join("design.edb")] {
        let source = manifest_source::resolve_saved(path, None).unwrap();
        let reopened = PreparedViewer::from_native(source, None).unwrap();
        assert_eq!(
            search_buses(reopened.native_canvas.as_ref().unwrap().session()),
            expected
        );
    }
    let archive = dir.join("source.edb");
    fs::write(
        &archive,
        include_bytes!("../../../tests/fixtures/analysis/empty.edb"),
    )
    .unwrap();
    let v3 =
        chip_view_backend::BackendSession::open_replay_snapshot(archive.to_str().unwrap()).unwrap();
    let original = dir.join("v3-buses.json");
    fs::write(
        &original,
        r#"[{"name":"ARCHIVE_BUS","left":-2,"right":-3,"net_names":["design/net"],"pin_names":["IN"]}]"#,
    )
    .unwrap();
    v3.load_bus_metadata(v3.revision(), original.to_str().unwrap())
        .unwrap();
    fs::remove_file(original).unwrap();
    let saved_v3 = dir.join("saved.edb");
    v3.save_placement_snapshot(v3.revision(), saved_v3.to_str().unwrap())
        .unwrap();
    let source = manifest_source::resolve_saved(&saved_v3, None).unwrap();
    let reopened = PreparedViewer::from_native(source, None).unwrap();
    let rows = reopened
        .native_canvas
        .as_ref()
        .unwrap()
        .session()
        .bus_catalog()
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].name, "ARCHIVE_BUS");
    assert_eq!((rows[0].left, rows[0].right), (-2, -3));
    assert_eq!(rows[0].net_names, ["design/net"]);
    assert_eq!(rows[0].pin_names, ["IN"]);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn native_manifest_opens_authority_and_reloads_its_companions_atomically() {
    let dir = temp_snapshot_dir("native-manifest");
    let archive = dir.join("saved-design");
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let source = chip_view_backend::BackendSession::open_lef_def(
        &[fixture.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixture.join("placed_pin.def").to_str().unwrap(),
    )
    .unwrap();
    source
        .save_placement_snapshot(source.revision(), archive.to_str().unwrap())
        .unwrap();
    let design = archive.join("design.edb");
    for input in [&archive, &design] {
        let source = manifest_source::resolve_saved(input, None).unwrap();
        let NativeCanvasSource::Binary { files, .. } = source else {
            panic!("saved three-domain input must use the native domain reader");
        };
        assert_eq!(
            files,
            [
                archive.join("tech.edb"),
                archive.join("library.edb"),
                design.clone()
            ]
        );
    }
    let geometry = archive.join("geometry");
    fs::create_dir(&geometry).unwrap();
    let manifest = geometry.join("geometry.manifest");
    fs::write(&manifest, "buses=geometry.buses.txt\ndbu_per_micron=1000\n").unwrap();
    fs::write(
        geometry.join("geometry.buses.txt"),
        "name\ttype\tleft\tright\tnet_count\tpin_count\n",
    )
    .unwrap();
    // A companion-only manifest can open without any legacy geometry tables.
    let input = manifest_source::resolve(&manifest, None).unwrap().unwrap();
    let prepared = PreparedViewer::from_native(input, None).unwrap();
    assert_eq!(prepared.source_path, manifest);
    assert!(prepared
        .snapshot_signature
        .files
        .contains_key(&archive.join("design.edb")));
    assert!(prepared
        .snapshot_signature
        .files
        .contains_key(&geometry.join("geometry.buses.txt")));
    let mut loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        false,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    let original = Arc::clone(loaded.native_canvas.as_ref().unwrap().session());
    let bounds = original.summary();
    let initial = original.query_render_filtered(
        &chip_view_backend::QueryRect {
            ll_x: bounds.ll_x,
            ll_y: bounds.ll_y,
            ur_x: bounds.ur_x,
            ur_y: bounds.ur_y,
        },
        &[0, 1, 2, 3, 4, 5],
        u32::MAX,
    );
    let selected_id = initial.primitives[0].entity_id;
    original.apply_canvas_selection(
        &[selected_id],
        chip_view_backend::CanvasSelectionOperation::Primary,
        1,
        false,
    );
    let previous_map = crate::map_data::MapItem {
        label: "Old map".to_owned(),
        source: crate::map_source::MapSource::Geometry(geometry.join("old.gdisplay")),
    };
    loaded.selected_map_item = Some(previous_map.source.key());
    loaded.previous_map_item = Some((previous_map, None));
    loaded.map_item_error = Some("Old map error".to_owned());
    loaded.selected_map_bbox = Some(Rect32 {
        lx: 0,
        ly: 0,
        hx: 10,
        hy: 20,
    });
    fs::rename(&archive, dir.join("moved")).unwrap();
    for expect_success in [false, true] {
        if expect_success {
            fs::rename(dir.join("moved"), &archive).unwrap();
        }
        loaded
            .reload_snapshot(ReloadCompletion::notify("reloaded", "reload failed"))
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while loaded.pending_reload.is_some() {
            loaded.poll_reload();
            assert!(Instant::now() < deadline, "manifest reload timed out");
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(
            Arc::ptr_eq(&original, loaded.native_canvas.as_ref().unwrap().session()),
            !expect_success
        );
        let current_selection = loaded
            .native_canvas
            .as_ref()
            .unwrap()
            .session()
            .canvas_selection();
        assert_eq!(
            current_selection.primary_id,
            if expect_success {
                u64::MAX
            } else {
                selected_id
            }
        );
        assert_eq!(loaded.selected_map_item.is_none(), expect_success);
        assert_eq!(loaded.previous_map_item.is_none(), expect_success);
        assert_eq!(loaded.map_item_error.is_none(), expect_success);
        assert_eq!(loaded.selected_map_bbox.is_none(), expect_success);
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn native_three_domain_entry_points_watch_for_display_report_publication() {
    let dir = temp_snapshot_dir("native-display-report-publish");
    let archive = dir.join("saved-design");
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let source = chip_view_backend::BackendSession::open_lef_def(
        &[fixture.join("placed_pin.lef").to_str().unwrap().to_owned()],
        fixture.join("placed_pin.def").to_str().unwrap(),
    )
    .unwrap();
    source
        .save_placement_snapshot(source.revision(), archive.to_str().unwrap())
        .unwrap();
    let geometry = archive.join("geometry");
    fs::create_dir(&geometry).unwrap();
    let companion = geometry.join("geometry.manifest");
    fs::write(&companion, "dbu_per_micron=1000\n").unwrap();
    let bare = manifest_source::resolve_saved(&archive, None).unwrap();
    let with_companion = manifest_source::resolve(&companion, None).unwrap().unwrap();
    for source in [bare, with_companion] {
        assert_display_publication_refreshes_report(source);
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn native_v3_entry_watches_for_display_report_publication() {
    let Some(fixture) = std::env::var_os("ECCDB_CHIPVIEWER_TEST_REPLAY_V3") else {
        eprintln!("set ECCDB_CHIPVIEWER_TEST_REPLAY_V3 to a real v3 archive");
        return;
    };
    let dir = temp_snapshot_dir("native-v3-display-report-publish");
    let archive = dir.join("design.snapshot");
    fs::copy(fixture, &archive).unwrap();
    let source = manifest_source::resolve_saved(&archive, None).unwrap();
    assert_display_publication_refreshes_report(source);
    fs::remove_dir_all(&dir).unwrap();
}

fn assert_display_publication_refreshes_report(source: NativeCanvasSource) {
    let authority_display = source.authority_path().with_file_name("display.manifest");
    let prepared = PreparedViewer::prepare_native(source, Some("14_DRC_ecc"), false, None).unwrap();
    assert!(prepared
        .snapshot_signature
        .files
        .contains_key(&authority_display));
    assert_eq!(snapshot_file_stamp(&authority_display), None);
    let mut loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        false,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths {
            step: Some("14_DRC_ecc".into()),
            ..Default::default()
        },
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    let display = crate::geometry_maps::record_display(
        br#"{"kind":"drc","key":"drc","label":"DRC"}"#,
        &[
            serde_json::json!({"type":"Spacing","layer":"M2","llx":10,"lly":20,"urx":30,"ury":40,"net":["published_net"]}),
        ],
    );
    fs::write(
        authority_display.with_file_name("findings.gdisplay"),
        display,
    )
    .unwrap();
    fs::write(&authority_display, "display.0000=findings.gdisplay\n").unwrap();
    let session = Arc::clone(loaded.native_canvas.as_ref().unwrap().session());
    let ctx = egui::Context::default();
    let refresh = |loaded: &mut LoadedViewer| {
        loaded.next_snapshot_refresh_check = Instant::now();
        loaded.poll_external_snapshot_refresh();
        assert!(loaded.pending_reload.is_none());
        assert!(loaded.analysis_loader.is_some());
        assert_eq!(
            snapshot_file_stamp(&authority_display),
            loaded.snapshot_signature.files[&authority_display]
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        while loaded.analysis_loader.is_some() {
            loaded.poll_analysis(&ctx);
            assert!(Instant::now() < deadline, "published report load timed out");
            thread::yield_now();
        }
        assert!(Arc::ptr_eq(
            &session,
            loaded.native_canvas.as_ref().unwrap().session()
        ));
    };
    refresh(&mut loaded);
    let report = loaded.drc_overlay.as_ref().expect("published DRC report");
    assert_eq!(report.violations.len(), 1);
    assert_eq!(report.violations[0].nets, ["published_net"]);

    fs::write(&authority_display, "dbu_per_micron=invalid\n").unwrap();
    refresh(&mut loaded);
    assert!(loaded.drc_overlay.is_none());
    assert!(loaded
        .analysis_load_error
        .as_deref()
        .unwrap()
        .contains("display catalog"));

    fs::remove_file(&authority_display).unwrap();
    refresh(&mut loaded);
    assert!(loaded.drc_overlay.is_none());
    assert!(loaded
        .analysis_load_error
        .as_deref()
        .unwrap()
        .contains("No DRC report"));
}

#[test]
fn native_power_map_rejects_reports_after_layout_edit() {
    let dir = temp_snapshot_dir("native-power-layout-edit");
    let map_dir = dir.join("power_map");
    fs::create_dir_all(&map_dir).unwrap();
    fs::write(
        dir.join("metadata.json"),
        r#"{"schema":"ecos.power.geometry.v1"}"#,
    )
    .unwrap();
    let layout = map_dir.join("layout.csv");
    fs::write(
        &layout,
        "pixel_row,pixel_col,lx,ly,ux,uy\n0,0,1000,1000,3000,2000\n",
    )
    .unwrap();
    let report = map_dir.join("total_power_w.csv");
    fs::write(&report, "0.01\n").unwrap();
    let item = crate::map_data::MapItem {
        label: "total power [W]".into(),
        source: crate::map_source::MapSource::Csv(report),
    };
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let prepared = PreparedViewer::prepare_native(
        NativeCanvasSource::LefDef {
            def: fixtures.join("placed_pin.def"),
            lefs: vec![fixtures.join("placed_pin.lef")],
        },
        None,
        true,
        None,
    )
    .unwrap();
    let mut loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        true,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    let ctx = egui::Context::default();
    let open_report = |loaded: &mut LoadedViewer| {
        loaded.activate_map_item(&item, Some(&layout));
        let deadline = Instant::now() + Duration::from_secs(5);
        while loaded.map_loading.is_some() {
            loaded.poll_map(&ctx);
            assert!(Instant::now() < deadline, "power map request timed out");
            thread::sleep(Duration::from_millis(1));
        }
    };
    open_report(&mut loaded);
    assert!(loaded.active_heatmap.is_some());
    let session = loaded.native_canvas.as_ref().unwrap().session().clone();
    let placement = session.placement_instance("U_N").unwrap().unwrap();
    session
        .apply_placements(
            session.revision(),
            &[chip_view_backend::PlacementChange {
                name: "U_N".into(),
                orientation: placement.orientation,
                status: placement.status,
                bounds: chip_view_backend::QueryRect {
                    ll_x: 1000,
                    ll_y: 3000,
                    ur_x: 3000,
                    ur_y: 4000,
                },
                status_only: false,
            }],
        )
        .unwrap();
    open_report(&mut loaded);
    assert!(loaded.active_heatmap.is_none());
    assert!(loaded
        .map_item_error
        .as_deref()
        .unwrap()
        .contains("before the placement edit"));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn native_snapshot_refresh_replaces_session_only_after_successful_open() {
    let dir = temp_snapshot_dir("native-session-refresh");
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let def = dir.join("placed_pin.def");
    let original_def = fs::read_to_string(fixture.join("placed_pin.def")).unwrap();
    fs::write(&def, &original_def).unwrap();
    let prepared = PreparedViewer::from_native(
        NativeCanvasSource::LefDef {
            def: def.clone(),
            lefs: vec![fixture.join("placed_pin.lef")],
        },
        None,
    )
    .unwrap();
    let mut loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        false,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    let original = loaded.native_canvas.as_ref().unwrap();
    let original_bounds = original.bounds();
    let original_session = Arc::clone(original.session());
    let original_canvas_epoch = loaded.geometry_epoch;
    loaded.zoom = 0.25;
    let canvas = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(800.0, 600.0));
    assert!(loaded.should_use_view_tiles(
        original_bounds,
        original_bounds,
        canvas,
        1.0,
        gpu_overview::CameraActivity::Settled,
    ));
    assert!(loaded.should_use_view_tiles(
        original_bounds,
        original_bounds,
        canvas,
        1.0,
        gpu_overview::CameraActivity::Interacting,
    ));
    loaded.layers[0].visible = false;
    loaded.zoom = 1.75;

    fs::remove_file(&def).unwrap();
    for expect_success in [false, true] {
        if expect_success {
            let updated = original_def.replacen(
                &format!("( {} {} )", original_bounds.hx, original_bounds.hy),
                &format!("( {} {} )", original_bounds.hx + 1000, original_bounds.hy),
                1,
            );
            assert_ne!(updated, original_def);
            fs::write(&def, updated).unwrap();
        }
        loaded.next_snapshot_refresh_check = Instant::now();
        loaded.poll_external_snapshot_refresh();
        assert!(loaded.pending_reload.is_some());
        let deadline = Instant::now() + Duration::from_secs(5);
        while loaded.pending_reload.is_some() {
            assert!(
                Instant::now() < deadline,
                "waiting for native snapshot refresh"
            );
            loaded.poll_reload();
            std::thread::sleep(Duration::from_millis(10));
        }

        let current = loaded.native_canvas.as_ref().unwrap();
        assert!(!loaded.layers[0].visible);
        assert_eq!(loaded.zoom, 1.75);
        if expect_success {
            assert!(!Arc::ptr_eq(&original_session, current.session()));
            assert_eq!(current.bounds().hx, original_bounds.hx + 1000);
            assert_ne!(loaded.geometry_epoch, original_canvas_epoch);
            assert!(loaded.snapshot_signature.files.contains_key(&def));
            assert!(loaded.reload_error.is_none());
        } else {
            assert!(Arc::ptr_eq(&original_session, current.session()));
            assert_eq!(current.bounds(), original_bounds);
            assert_eq!(loaded.geometry_epoch, original_canvas_epoch);
            assert!(loaded.reload_error.is_some());
            assert!(loaded
                .last_edit_result
                .as_deref()
                .is_some_and(|message| message.starts_with("failed to refresh geometry")));
        }
    }
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn restored_edit_session_starts_dirty() {
    let loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        native_test_viewer_source(true),
        true,
        true,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::Gpu,
    );

    assert!(loaded.session_dirty);
}

#[test]
fn stopping_a_session_action_wait_restores_the_close_dialog() {
    let (dir, mut loaded) = close_test_loaded_viewer("stop-session-action-wait");
    loaded.pending_session_action = Some(PendingSessionAction {
        action: SessionActionKind::Discard,
        command_id: 41,
        native_save_revision: None,
        queued_at: Instant::now(),
        progress_path: dir.join("control-progress-discard-41.json"),
        result_path: dir.join("control-result-discard-41.json"),
    });
    loaded.session_action_progress = Some(SessionActionProgress::new(
        SessionActionKind::Discard,
        41,
        SessionActionProgressPhase::Queued,
        0,
        "Waiting for ECOS Studio",
    ));
    loaded.close_confirmation_visible = true;
    loaded.close_after_session_action = true;

    loaded.stop_waiting_for_session_action();

    assert!(loaded.pending_session_action.is_none());
    assert!(loaded.session_action_progress.is_none());
    assert!(loaded.close_confirmation_visible);
    assert!(!loaded.close_after_session_action);
    assert!(!loaded.close_without_session_action);
    assert!(loaded.session_dirty);
    assert!(loaded.should_intercept_unsaved_close());
    assert!(loaded
        .last_edit_result
        .as_deref()
        .is_some_and(|message| message.contains("Stopped waiting")));

    let _ = fs::remove_dir_all(dir);
}

#[test]
fn closing_without_session_action_bypasses_an_unavailable_host() {
    let (dir, mut loaded) = close_test_loaded_viewer("close-without-session-action");
    loaded.pending_session_action = Some(PendingSessionAction {
        action: SessionActionKind::Discard,
        command_id: 42,
        native_save_revision: None,
        queued_at: Instant::now(),
        progress_path: Some(dir.join("control-progress-discard-42.json")),
        result_path: Some(dir.join("control-result-discard-42.json")),
    });
    loaded.session_action_progress = Some(SessionActionProgress::new(
        SessionActionKind::Discard,
        SessionCommandId::Macro(42),
        SessionActionProgressPhase::Failed,
        100,
        "ECOS Studio did not respond",
    ));
    loaded.close_confirmation_visible = true;
    loaded.close_after_session_action = true;

    loaded.prepare_close_without_session_action();

    assert!(loaded.pending_session_action.is_none());
    assert!(loaded.session_action_progress.is_none());
    assert!(!loaded.close_confirmation_visible);
    assert!(!loaded.close_after_session_action);
    assert!(loaded.close_without_session_action);
    assert!(loaded.session_dirty);
    assert!(!loaded.should_intercept_unsaved_close());

    let _ = fs::remove_dir_all(dir);
}

#[test]
fn session_action_recovery_actions_match_wait_and_failure_states() {
    assert_eq!(
        session_action_recovery_actions(SessionActionProgressPhase::Queued, true),
        SessionActionRecoveryActions {
            can_stop_waiting: true,
            can_close_without_saving: false,
        }
    );
    assert_eq!(
        session_action_recovery_actions(SessionActionProgressPhase::Failed, true),
        SessionActionRecoveryActions {
            can_stop_waiting: false,
            can_close_without_saving: true,
        }
    );
    assert_eq!(
        session_action_recovery_actions(SessionActionProgressPhase::Completed, true),
        SessionActionRecoveryActions {
            can_stop_waiting: false,
            can_close_without_saving: false,
        }
    );
    assert_eq!(
        session_action_recovery_actions(SessionActionProgressPhase::Failed, false),
        SessionActionRecoveryActions {
            can_stop_waiting: false,
            can_close_without_saving: false,
        }
    );
}

#[test]
fn loaded_viewer_falls_back_to_cpu_when_wgpu_unavailable() {
    let loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        native_test_viewer_source(false),
        false,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );

    assert!(loaded.gpu_canvas.is_none());
    assert!(!loaded.is_gpu_active());
}

#[test]
fn instance_move_allows_only_instance_bounding_boxes() {
    assert!(instance_move_is_allowed(
        chip_model::OwnerType::InstanceBBox as u8
    ));
    assert!(!instance_move_is_allowed(
        chip_model::OwnerType::NetWireSegment as u8
    ));
    assert!(!instance_move_is_allowed(
        chip_model::OwnerType::PinPortShape as u8
    ));
}

#[test]
fn editable_instance_hit_ignores_overlapping_non_instance_shapes() {
    let point = Point32 { x: 15, y: 15 };
    let instance = ShapeRecord {
        id: 10,
        kind: ShapeKind::Rect as u8,
        state: ShapeState::Alive as u8,
        bbox: Rect32 {
            lx: 0,
            ly: 0,
            hx: 30,
            hy: 30,
        },
        ..ShapeRecord::default()
    };
    let wire = ShapeRecord {
        id: 99,
        kind: ShapeKind::Rect as u8,
        state: ShapeState::Alive as u8,
        bbox: instance.bbox,
        ..ShapeRecord::default()
    };
    let instance_owner = OwnerRef {
        owner_type: OwnerType::InstanceBBox as u8,
        ..OwnerRef::default()
    };
    let wire_owner = OwnerRef {
        owner_type: OwnerType::NetWireSegment as u8,
        ..OwnerRef::default()
    };

    assert_eq!(
        pick_top_editable_instance_bbox(
            [(&instance, &instance_owner), (&wire, &wire_owner)],
            point,
            0,
        ),
        Some(instance.id)
    );
}

#[test]
fn editable_instance_hit_uses_topmost_overlapping_instance_bbox() {
    let point = Point32 { x: 15, y: 15 };
    let lower_instance = ShapeRecord {
        id: 20,
        kind: ShapeKind::Rect as u8,
        state: ShapeState::Alive as u8,
        bbox: Rect32 {
            lx: 0,
            ly: 0,
            hx: 30,
            hy: 30,
        },
        ..ShapeRecord::default()
    };
    let upper_instance = ShapeRecord {
        id: 10,
        bbox: lower_instance.bbox,
        ..lower_instance
    };
    let instance_owner = OwnerRef {
        owner_type: OwnerType::InstanceBBox as u8,
        ..OwnerRef::default()
    };

    assert_eq!(
        pick_top_editable_instance_bbox(
            [
                (&lower_instance, &instance_owner),
                (&upper_instance, &instance_owner)
            ],
            point,
            0,
        ),
        Some(upper_instance.id)
    );
}

#[test]
fn editable_instance_hit_accepts_near_miss_within_tolerance() {
    let instance = ShapeRecord {
        id: 7,
        kind: ShapeKind::Rect as u8,
        state: ShapeState::Alive as u8,
        bbox: Rect32 {
            lx: 0,
            ly: 0,
            hx: 30,
            hy: 30,
        },
        ..ShapeRecord::default()
    };
    let instance_owner = OwnerRef {
        owner_type: OwnerType::InstanceBBox as u8,
        ..OwnerRef::default()
    };
    // A click just outside the bbox selects the macro only when the
    // zoom-derived tolerance reaches it, and stays a miss otherwise.
    let near_point = Point32 { x: 35, y: 15 };
    assert_eq!(
        pick_top_editable_instance_bbox([(&instance, &instance_owner)], near_point, 4),
        None
    );
    assert_eq!(
        pick_top_editable_instance_bbox([(&instance, &instance_owner)], near_point, 5),
        Some(instance.id)
    );
    // Exact containment still wins over a nearer near-miss.
    let other = ShapeRecord {
        id: 8,
        bbox: Rect32 {
            lx: 32,
            ly: 0,
            hx: 60,
            hy: 30,
        },
        ..instance
    };
    let inside_point = Point32 { x: 15, y: 15 };
    assert_eq!(
        pick_top_editable_instance_bbox(
            [(&other, &instance_owner), (&instance, &instance_owner)],
            inside_point,
            20,
        ),
        Some(instance.id)
    );
}

#[test]
fn edit_capability_lines_report_supported_tools_and_read_only_reasons() {
    let shape = chip_model::ShapeRecord {
        kind: ShapeKind::Rect as u8,
        state: ShapeState::Alive as u8,
        ..chip_model::ShapeRecord::default()
    };
    let instance_owner = OwnerRef {
        owner_type: OwnerType::InstanceBBox as u8,
        ..OwnerRef::default()
    };
    let net_owner = OwnerRef {
        owner_type: OwnerType::NetWireSegment as u8,
        ..OwnerRef::default()
    };
    let pin_owner = OwnerRef {
        owner_type: OwnerType::PinPortShape as u8,
        ..OwnerRef::default()
    };

    assert_eq!(
        edit_capability_lines(&shape, Some(&instance_owner), false),
        vec!["edit: view-only session".to_string()]
    );
    assert_eq!(
        edit_capability_lines(&shape, Some(&instance_owner), true),
        vec![
            "edit: move".to_string(),
            "edit note: instance resize is rejected; move preserves master size".to_string(),
        ]
    );
    assert_eq!(
        edit_capability_lines(&shape, Some(&net_owner), true),
        vec!["edit: read-only, net_wire_segment is not editable".to_string()]
    );
    assert_eq!(
        edit_capability_lines(&shape, Some(&pin_owner), true),
        vec!["edit: read-only, pin_port_shape is not editable".to_string()]
    );
}

pub(super) fn layer_state(layer_id: LayerId, visible: bool) -> LayerUiState {
    LayerUiState {
        layer_id,
        shape_count: 1,
        order: u32::from(layer_id),
        name: format!("L{layer_id}"),
        layer_type: "unknown".to_string(),
        display_role: "unknown".to_string(),
        direction: "unknown".to_string(),
        width: 0,
        pitch_x: 0,
        pitch_y: 0,
        min_spacing: 0,
        min_area: 0,
        min_step: 0,
        cut_spacing: 0,
        enclosure_below: String::new(),
        enclosure_above: String::new(),
        lef58_rule_count: 0,
        visible,
        style: LayerStyle::default_for_layer(layer_id, chip_display::ColorTheme::Vivid),
    }
}

pub(super) fn temp_snapshot_dir(test_name: &str) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);
    let unique = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let sequence = NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!(
        "chip-viewer-native-{test_name}-{}-{unique}-{sequence}",
        std::process::id()
    ));
    fs::create_dir(&path).unwrap();
    path
}

fn native_test_viewer_source(edit: bool) -> PreparedViewer {
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    PreparedViewer::prepare_native(
        NativeCanvasSource::LefDef {
            def: fixtures.join("placed_pin.def"),
            lefs: vec![fixtures.join("placed_pin.lef")],
        },
        None,
        edit,
        None,
    )
    .unwrap()
}

pub(super) fn close_test_loaded_viewer(test_name: &str) -> (PathBuf, LoadedViewer) {
    let dir = temp_snapshot_dir(test_name);
    let loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        native_test_viewer_source(true),
        true,
        true,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    (dir, loaded)
}

#[test]
fn session_action_command_is_written_atomically_with_action_and_id() {
    let directory = temp_snapshot_dir("session-action-command");
    let path = directory.join("control-save-42.json");
    let command = SessionActionCommand {
        action: SessionActionKind::Save,
        command_id: 42,
        native_placements: None,
        native_dbu_per_micron: None,
        workspace_sync_id: None,
    };

    write_bridge_json(&path, &command).unwrap();

    let content: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(content["action"], "save");
    assert_eq!(content["command_id"], 42);
    assert!(!path.with_extension("json.tmp").exists());
    fs::remove_dir_all(directory).unwrap();
}

#[test]
fn native_command_ids_are_javascript_safe_and_monotonic() {
    let mut counter = 1;
    assert_eq!(next_native_command_id(&mut counter), 1);
    assert_eq!(next_native_command_id(&mut counter), 2);

    let mut last_counter = u32::MAX;
    let last_id = next_native_command_id(&mut last_counter);
    assert_eq!(last_id, u64::from(u32::MAX));
    assert!(last_id <= MAX_JAVASCRIPT_SAFE_INTEGER);
}

#[test]
fn sidebar_keeps_query_section_at_the_original_bottom_height() {
    let heights = sidebar_section_heights(640.0);
    let used_height = heights.view
        + heights.interaction
        + heights.physical_layers
        + heights.drawing_data
        + SIDEBAR_SECTION_RESERVE_HEIGHT;

    assert!((136.0..=180.0).contains(&heights.interaction));
    assert!(used_height <= 640.0);
}

fn native_macro_staging_fixture(dir: &Path) -> NativeCanvasSource {
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let lef = dir.join("macro.lef");
    let def = dir.join("macro.def");
    fs::write(
        &lef,
        fs::read_to_string(fixtures.join("placed_pin.lef"))
            .unwrap()
            .replace("MACRO CELL\n  CLASS CORE ;", "MACRO CELL\n  CLASS BLOCK ;"),
    )
    .unwrap();
    fs::write(
        &def,
        r#"VERSION 5.8 ;
DIVIDERCHAR "/" ;
BUSBITCHARS "[]" ;
DESIGN macro_staging ;
UNITS DISTANCE MICRONS 1000 ;
DIEAREA ( 0 0 ) ( 25000 5000 ) ;
COMPONENTS 3 ;
  - U_FIRST CELL + UNPLACED ;
  - U_SECOND CELL + UNPLACED ;
  - U_PLACED CELL + PLACED ( 5000 1000 ) W ;
END COMPONENTS
END DESIGN
"#,
    )
    .unwrap();
    NativeCanvasSource::LefDef {
        def,
        lefs: vec![lef],
    }
}

#[test]
fn native_macro_staging_uses_manifest_order_and_design_placement() {
    let dir = temp_snapshot_dir("native-macro-staging-load");
    let source = native_macro_staging_fixture(&dir);
    let staging_path = dir.join("macro-staging.json");
    fs::write(
        &staging_path,
        r#"{
            "schema": 1,
            "dbuPerMicron": 1000,
            "dieArea": {"lx": 0, "ly": 0, "hx": 52000, "hy": 53000},
            "macros": [
                {"name": "U_SECOND", "master": "stale", "widthDbu": 5, "heightDbu": 5,
                 "orient": "R0", "placed": true},
                {"name": "missing", "master": "stale", "widthDbu": 5, "heightDbu": 5,
                 "orient": "R0", "placed": false},
                {"name": "U_FIRST", "master": "CELL", "widthDbu": 2000, "heightDbu": 1000,
                 "orient": "R0", "placed": false},
                {"name": "U_PLACED", "master": "CELL", "widthDbu": 2000, "heightDbu": 1000,
                 "orient": "R0", "placed": false}
            ],
            "futureField": {"unknown": true}
        }"#,
    )
    .unwrap();
    let prepared = PreparedViewer::prepare_native(source, None, true, Some(&staging_path)).unwrap();
    let placement = crate::macro_staging::NativeMacroPlacement::new(
        prepared.native_canvas.as_ref().unwrap().session().clone(),
    );
    let mut state = prepared.native_macro_staging.unwrap();

    assert!(state.message.is_none());
    assert_eq!(
        state
            .staged
            .iter()
            .map(|item| item.name.as_str())
            .collect::<Vec<_>>(),
        ["U_SECOND", "U_FIRST"]
    );
    assert_eq!(state.staged[0].master, "CELL");
    assert_eq!(
        (state.staged[0].width, state.staged[0].height),
        (2000, 1000)
    );
    assert_eq!(state.orient_by_name["U_PLACED"], MacroOrientation::R90);
    let die = Rect32 {
        lx: 0,
        ly: 0,
        hx: 25000,
        hy: 5000,
    };
    assert_eq!(state.die_rect, Some(die));
    assert_eq!(state.core_rect, Some(die));
    assert!(state.expanded_world(die).lx < die.lx);

    let target = MacroTarget::Staged("U_FIRST".to_string());
    state.selection.insert(target.clone());
    state.staged.reverse();
    state.reconcile_native(&placement);
    assert_eq!(state.staged.len(), 2);
    assert!(state.selection.contains(&target));
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn native_macro_staging_counts_unplaced_cells_without_a_sidecar() {
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let source = NativeCanvasSource::LefDef {
        def: fixtures.join("placed_pin.def"),
        lefs: vec![fixtures.join("placed_pin.lef")],
    };
    let prepared = PreparedViewer::prepare_native(source, None, true, None).unwrap();
    let summary = prepared
        .native_canvas
        .as_ref()
        .unwrap()
        .session()
        .unplaced_stdcell_staging();
    assert_eq!((summary.count, summary.area_dbu), (1, 2_000_000));
    let staging = prepared.native_macro_staging.unwrap();
    assert_eq!(staging.stdcell_blob.unwrap().count, 1);
}

#[test]
fn native_macro_preview_and_tool_reject_the_same_staged_collisions() {
    let dir = temp_snapshot_dir("native-macro-staging-collision");
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let lef = dir.join("macro.lef");
    let def = dir.join("macro.def");
    fs::write(
        &lef,
        fs::read_to_string(fixtures.join("placed_pin.lef"))
            .unwrap()
            .replace("MACRO CELL\n  CLASS CORE ;", "MACRO CELL\n  CLASS BLOCK ;"),
    )
    .unwrap();
    fs::write(
        &def,
        fs::read_to_string(fixtures.join("placed_pin.def"))
            .unwrap()
            .replace("COMPONENTS 9", "COMPONENTS 10")
            .replace(
                "END COMPONENTS",
                "  - U_SPARE CELL + UNPLACED ;\nEND COMPONENTS",
            ),
    )
    .unwrap();
    let prepared = PreparedViewer::prepare_native(
        NativeCanvasSource::LefDef {
            def,
            lefs: vec![lef],
        },
        None,
        true,
        None,
    )
    .unwrap();
    let mut viewer = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        true,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    let session = viewer.native_canvas.as_ref().unwrap().session().clone();
    let revision = session.revision();
    let staging = viewer.macro_staging.as_ref().unwrap();
    let original = staging
        .staged
        .iter()
        .find(|item| item.name == "U_UNPLACED")
        .unwrap()
        .rect;
    let obstacle = staging
        .staged
        .iter()
        .find(|item| item.name == "U_SPARE")
        .unwrap()
        .rect;
    let point = |rect: Rect32| Point32 {
        x: rect.lx + 1,
        y: rect.ly + 1,
    };
    assert!(viewer.select_macro_at(point(original), SelectionMode::Replace, 0));
    let marquee = |viewer: &mut LoadedViewer, mode| {
        let start = Point32 {
            x: obstacle.lx.min(original.lx) - 100,
            y: -100,
        };
        let mut marquee = MacroMarquee::new(start, mode);
        marquee.update(Point32 { x: 3200, y: 2050 });
        viewer.macro_interaction = Some(MacroCanvasInteraction::Marquee(marquee));
        viewer.commit_macro_marquee();
    };
    let selected_names = |viewer: &LoadedViewer| {
        viewer
            .macro_staging
            .as_ref()
            .unwrap()
            .selection
            .iter()
            .map(|target| target.name().to_owned())
            .collect::<Vec<_>>()
    };
    marquee(&mut viewer, SelectionMode::Add);
    marquee(&mut viewer, SelectionMode::Add);
    assert_eq!(selected_names(&viewer), ["U_UNPLACED", "U_N", "U_SPARE"]);
    marquee(&mut viewer, SelectionMode::Toggle);
    assert!(selected_names(&viewer).is_empty());
    marquee(&mut viewer, SelectionMode::Replace);
    assert_eq!(selected_names(&viewer), ["U_N", "U_SPARE", "U_UNPLACED"]);

    let staged_move = |name: &str, rect| PlannedMacroMove {
        name: name.into(),
        orient: MacroOrientation::R0,
        rect,
        staged: true,
        placement_status: None,
    };
    let collision = staged_move("U_UNPLACED", obstacle);
    let preview = viewer
        .validate_native_macro_preview(&session, revision, std::slice::from_ref(&collision))
        .unwrap_err();
    assert!(preview.contains("U_UNPLACED overlaps staged macro U_SPARE"));
    viewer.apply_native_macro_moves(vec![collision], None);
    assert!(viewer
        .last_edit_result
        .as_deref()
        .unwrap_or_default()
        .contains(&preview));

    let group = [
        staged_move("U_SPARE", obstacle),
        staged_move("U_UNPLACED", obstacle),
    ];
    let preview = viewer
        .validate_native_macro_preview(&session, revision, &group)
        .unwrap_err();
    assert!(preview.contains("U_UNPLACED overlaps staged macro U_SPARE"));
    viewer.apply_native_macro_moves(group.to_vec(), None);
    assert!(viewer
        .last_edit_result
        .as_deref()
        .unwrap_or_default()
        .contains(&preview));
    assert_eq!(session.revision(), revision);
    let staging = viewer.macro_staging.as_ref().unwrap();
    assert_eq!(
        staging
            .staged
            .iter()
            .find(|item| item.name == "U_UNPLACED")
            .unwrap()
            .rect,
        original,
    );

    let touching = Rect32 {
        ly: obstacle.ly - (original.hy - original.ly),
        hy: obstacle.ly,
        ..obstacle
    };
    let mut accepted = staged_move("U_UNPLACED", touching);
    accepted.orient = MacroOrientation::R180;
    viewer
        .validate_native_macro_preview(&session, revision, std::slice::from_ref(&accepted))
        .unwrap();
    viewer.apply_native_macro_moves(vec![accepted], None);
    let staging = viewer.macro_staging.as_ref().unwrap();
    assert_eq!(
        staging
            .staged
            .iter()
            .find(|item| item.name == "U_UNPLACED")
            .unwrap()
            .rect,
        touching,
    );
    let slot = |viewer: &LoadedViewer| {
        let entry = viewer
            .macro_staging
            .as_ref()
            .unwrap()
            .staged
            .iter()
            .find(|item| item.name == "U_UNPLACED")
            .unwrap();
        (entry.rect, entry.orient)
    };
    assert!(session.revision() > revision);
    assert!(viewer.session_dirty);
    assert_eq!(slot(&viewer), (touching, MacroOrientation::R180));
    assert!(viewer
        .validate_native_macro_preview(&session, revision, &[])
        .unwrap_err()
        .contains("layout changed"));
    viewer.step_native_placement_history(false);
    assert_eq!(slot(&viewer), (original, MacroOrientation::R0));
    viewer.step_native_placement_history(true);
    assert_eq!(slot(&viewer), (touching, MacroOrientation::R180));

    let placement = Rect32 {
        lx: 1000,
        ly: 3000,
        hx: 3000,
        hy: 4000,
    };
    viewer.apply_native_macro_moves(vec![staged_move("U_UNPLACED", placement)], None);
    assert_eq!(
        session
            .placement_instance("U_UNPLACED")
            .unwrap()
            .unwrap()
            .status,
        1
    );
    viewer.step_native_placement_history(false);
    assert_eq!(slot(&viewer), (touching, MacroOrientation::R180));
    viewer.step_native_placement_history(true);
    assert_eq!(
        session
            .placement_instance("U_UNPLACED")
            .unwrap()
            .unwrap()
            .status,
        1
    );

    viewer.request_session_action(SessionActionKind::Discard, false);
    assert_eq!(slot(&viewer), (original, MacroOrientation::R0));
    assert_eq!(
        session
            .placement_instance("U_UNPLACED")
            .unwrap()
            .unwrap()
            .status,
        0
    );
    assert!(!viewer.session_dirty);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn native_workspace_sync_keeps_draft_until_published_origins_load() {
    let dir = temp_snapshot_dir("native-workspace-sync");
    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let lef = dir.join("macros.lef");
    fs::write(
        &lef,
        fs::read_to_string(fixtures.join("placed_pin.lef"))
            .unwrap()
            .replace("MACRO CELL\n  CLASS CORE ;", "MACRO CELL\n  CLASS BLOCK ;"),
    )
    .unwrap();
    let prepared = PreparedViewer::prepare_native(
        NativeCanvasSource::LefDef {
            def: fixtures.join("placed_pin.def"),
            lefs: vec![lef],
        },
        None,
        true,
        None,
    )
    .unwrap();
    let mut viewer = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        true,
        true,
        Some(dir.clone()),
        Some(dir.clone()),
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    let old = viewer.native_canvas.as_ref().unwrap().session().clone();
    let archive = dir.join("published");
    old.save_placement_snapshot(old.revision(), archive.to_str().unwrap())
        .unwrap();
    let staging = dir.join("synced-macro-origins.json");
    let start_sync = |viewer: &mut LoadedViewer| {
        viewer.request_session_action(SessionActionKind::Sync, false);
        let pending = viewer.pending_session_action.as_ref().unwrap();
        let id = pending.command_id;
        fs::write(
            &pending.result_path,
            serde_json::to_vec(&serde_json::json!({
                "command_id": id,
                "action": "sync",
                "accepted": true,
                "workspace_sync": {
                    "design_path": archive.join("design.edb"),
                    "saved_origins_path": staging,
                }
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(!viewer.poll_session_action_result());
        assert!(viewer.session_dirty);
        assert!(viewer.pending_reload.is_some());
        id
    };
    let sync = |viewer: &mut LoadedViewer| {
        let id = start_sync(viewer);
        let deadline = Instant::now() + Duration::from_secs(5);
        while viewer.pending_reload.is_some() {
            assert!(!viewer.poll_reload());
            assert!(Instant::now() < deadline, "workspace sync timed out");
            thread::yield_now();
        }
        id
    };

    fs::write(&staging, "invalid").unwrap();
    sync(&mut viewer);
    assert!(viewer.session_dirty);
    assert!(viewer.workspace_sync_id.is_none());
    assert!(Arc::ptr_eq(
        viewer.native_canvas.as_ref().unwrap().session(),
        &old
    ));

    fs::write(
        &staging,
        r#"{"schema":1,"savedMacrosMicrons":[
            {"instance":"U_N","orientation":"R90","x":3,"y":3}
        ]}"#,
    )
    .unwrap();
    let token = sync(&mut viewer);
    assert!(!viewer.session_dirty);
    assert_eq!(viewer.workspace_sync_id, Some(token));
    assert_eq!(viewer.macro_staging_path.as_ref(), Some(&staging));
    let current = Arc::clone(viewer.native_canvas.as_ref().unwrap().session());
    assert!(!Arc::ptr_eq(&current, &old));
    let placed = current.placement_instance("U_N").unwrap().unwrap();
    assert_eq!((placed.bounds.ll_x, placed.bounds.ll_y), (3000, 3000));
    assert_eq!(placed.orientation, "R90");

    viewer.session_dirty = true;
    start_sync(&mut viewer);
    viewer.stop_waiting_for_session_action();
    assert!(viewer.pending_reload.is_none());
    assert!(!viewer.poll_reload());
    assert!(viewer.session_dirty);
    assert_eq!(viewer.workspace_sync_id, Some(token));
    assert!(Arc::ptr_eq(
        viewer.native_canvas.as_ref().unwrap().session(),
        &current,
    ));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn native_macro_saved_origins_become_the_discard_baseline() {
    use chip_view_backend::PlacementChange;

    let fixtures =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/chip-view-backend/tests/fixtures");
    let fixture = temp_snapshot_dir("saved_macro_origins");
    let lef = fixture.join("macros.lef");
    let staging = fixture.join("staging.json");
    fs::write(
        &lef,
        fs::read_to_string(fixtures.join("placed_pin.lef"))
            .unwrap()
            .replace("MACRO CELL\n  CLASS CORE ;", "MACRO CELL\n  CLASS BLOCK ;"),
    )
    .unwrap();
    let source = NativeCanvasSource::LefDef {
        def: fixtures.join("placed_pin.def"),
        lefs: vec![lef],
    };
    fs::write(
        &staging,
        r#"{"schema":1,"savedMacrosMicrons":[
        {"instance":"U_UNPLACED","orientation":"R90","x":0.1255,"y":2.5},
        {"instance":"U_N","orientation":"R90","x":3,"y":3}
    ]}"#,
    )
    .unwrap();
    let prepared =
        PreparedViewer::prepare_native(source.clone(), None, true, Some(&staging)).unwrap();
    let session = prepared.native_canvas.as_ref().unwrap().session();
    let current = || session.placement_instance("U_UNPLACED").unwrap().unwrap();
    let saved = current();
    assert_eq!(
        (
            saved.bounds.ll_x,
            saved.bounds.ll_y,
            saved.bounds.ur_x,
            saved.bounds.ur_y
        ),
        (126, 2500, 1126, 4500)
    );
    assert_eq!((saved.orientation.as_str(), saved.status), ("R90", 2));
    let existing = session.placement_instance("U_N").unwrap().unwrap();
    assert_eq!((existing.bounds.ll_x, existing.bounds.ll_y), (3000, 3000));
    assert_eq!((existing.orientation.as_str(), existing.status), ("R90", 2));
    let baseline = session.revision();
    assert_eq!(
        session.step_placement_history(baseline, false).unwrap(),
        baseline
    );
    let moved = session
        .apply_placements(
            baseline,
            &[PlacementChange {
                name: saved.name,
                orientation: saved.orientation,
                bounds: chip_view_backend::QueryRect {
                    ll_x: 226,
                    ll_y: 2500,
                    ur_x: 1226,
                    ur_y: 4500,
                },
                status: saved.status,
                status_only: false,
            }],
        )
        .unwrap();
    assert_eq!(current().bounds.ll_x, 226);
    session.discard_placements(moved).unwrap();
    assert_eq!(current().bounds.ll_x, 126);
    assert_eq!(
        session
            .placement_instance("U_N")
            .unwrap()
            .unwrap()
            .bounds
            .ll_x,
        3000
    );
    assert_eq!(
        prepared
            .native_macro_staging
            .unwrap()
            .unplaced_staged_count(),
        0
    );

    fs::write(
        &staging,
        r#"{"schema":1,"savedMacrosMicrons":[
        {"instance":"U_UNPLACED","orientation":"R0","x":1,"y":1}
    ]}"#,
    )
    .unwrap();
    let rejected = PreparedViewer::prepare_native(source, None, true, Some(&staging)).unwrap();
    let staging = rejected.native_macro_staging.unwrap();
    assert_eq!(staging.unplaced_staged_names(), ["U_UNPLACED"]);
    assert!(staging.message.unwrap().contains("U_UNPLACED overlaps U_N"));
    assert_eq!(
        rejected
            .native_canvas
            .unwrap()
            .session()
            .placement_instance("U_UNPLACED")
            .unwrap()
            .unwrap()
            .status,
        0
    );
    fs::remove_dir_all(fixture).unwrap();
}

#[test]
fn native_macro_staging_unknown_schema_reports_error_and_keeps_design_macros() {
    let dir = temp_snapshot_dir("native-macro-staging-schema");
    let source = native_macro_staging_fixture(&dir);
    let staging_path = dir.join("macro-staging.json");
    fs::write(&staging_path, r#"{"schema": 2, "macros": []}"#).unwrap();
    let prepared = PreparedViewer::prepare_native(source, None, true, Some(&staging_path)).unwrap();
    let staging = prepared.native_macro_staging.unwrap();
    assert!(staging.message.unwrap().contains("macro-staging.json"));
    assert_eq!(staging.staged.len(), 2);
    assert_eq!(staging.orient_by_name["U_PLACED"], MacroOrientation::R90);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn accepted_staged_macro_edit_updates_local_staging_rect() {
    let dir = temp_snapshot_dir("accepted-staged-macro-move");
    let prepared =
        PreparedViewer::prepare_native(native_macro_staging_fixture(&dir), None, true, None)
            .unwrap();
    let mut loaded = LoadedViewer::new(
        chip_display::ColorTheme::Vivid,
        prepared,
        true,
        false,
        None,
        None,
        None,
        analysis_loader::AnalysisPaths::default(),
        wgpu::TextureFormat::Bgra8Unorm,
        crate::RenderMode::EguiOnly,
    );
    let session = loaded.native_canvas.as_ref().unwrap().session().clone();
    let moved = Rect32 {
        lx: 1000,
        ly: 1000,
        hx: 2000,
        hy: 3000,
    };
    loaded.apply_native_macro_moves(
        vec![PlannedMacroMove {
            name: "U_FIRST".into(),
            orient: MacroOrientation::R90,
            rect: moved,
            staged: false,
            placement_status: None,
        }],
        None,
    );
    assert!(loaded.session_dirty, "{:?}", loaded.last_edit_result);
    assert!(!loaded.layout_operation_pending());
    let staging = loaded.macro_staging.as_ref().unwrap();
    assert_eq!(staging.status_of("U_FIRST"), PlacementStatus::Placed);
    assert_eq!(staging.orient_by_name["U_FIRST"], MacroOrientation::R90);
    let instance = session.placement_instance("U_FIRST").unwrap().unwrap();
    assert_eq!(instance.status, 1);
    assert_eq!(
        crate::macro_staging::placement_rect(&instance.bounds),
        moved
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn session_action_result_message_includes_status_and_diagnostic() {
    let result = SessionActionResult {
        action: SessionActionKind::Discard,
        accepted: false,
        command_id: SessionCommandId::Macro(17),
        diagnostics: Vec::new(),
        summary: None,
        workspace_revision: None,
        geometry_manifest_path: None,
        message: Some("source changed".to_string()),
        workspace_sync: None,
    };

    assert_eq!(
        session_action_result_message(&result),
        "discard rejected: source changed"
    );
}

#[test]
fn macro_save_blocker_rejects_only_macros_still_outside_the_core() {
    assert!(macro_save_blocker(None).is_none());
    let mut state = crate::macro_staging::MacroStagingState {
        placed_shape_ids: Default::default(),
        placed_edits: Default::default(),
        saved: Default::default(),
        staged: Vec::new(),
        selection: crate::macro_staging::MacroSelection::default(),
        orient_by_name: BTreeMap::new(),
        status_by_name: BTreeMap::new(),
        die_rect: None,
        core_rect: None,
        message: None,
        stdcell_blob: None,
    };
    assert!(macro_save_blocker(Some(&state)).is_none());

    state.staged.push(crate::macro_staging::StagedMacro {
        name: "u_sram01".to_string(),
        master: "SRAM_64x32".to_string(),
        width: 40000,
        height: 30000,
        orient: crate::macro_orient::MacroOrientation::R0,
        rect: Rect32::default(),
    });
    assert_eq!(
        macro_save_blocker(Some(&state)).as_deref(),
        Some("1 macro(s) are still unplaced; place every macro before saving: u_sram01")
    );

    state.core_rect = Some(Rect32 {
        lx: 0,
        ly: 0,
        hx: 52_000,
        hy: 53_000,
    });
    state.staged[0].rect = Rect32 {
        lx: 1_000,
        ly: 2_000,
        hx: 41_000,
        hy: 32_000,
    };
    assert!(macro_save_blocker(Some(&state)).is_none());
}

#[test]
fn session_action_progress_deserializes_the_macro_params_phase() {
    let progress: SessionActionProgress = serde_json::from_str(
        r#"{
                "action": "save",
                "command_id": 43,
                "phase": "recording_macro_placements",
                "percent": 65,
                "message": "Recording macro placements in workspace parameters"
            }"#,
    )
    .unwrap();

    assert_eq!(
        progress.phase,
        SessionActionProgressPhase::RecordingMacroPlacements
    );
    assert_eq!(progress.phase.label(), "Recording macro placements");
    assert_eq!(progress.percent, 65);
    assert!(!progress.phase.is_terminal());
}

#[test]
fn session_action_progress_deserializes_the_cross_process_save_protocol() {
    let progress: SessionActionProgress = serde_json::from_str(
        r#"{
                "action": "save",
                "command_id": 42,
                "phase": "verifying_artifacts",
                "percent": 50,
                "message": "Verifying published artifacts"
            }"#,
    )
    .unwrap();

    assert_eq!(progress.action, SessionActionKind::Save);
    assert_eq!(progress.command_id, SessionCommandId::Macro(42));
    assert_eq!(
        progress.phase,
        SessionActionProgressPhase::VerifyingArtifacts
    );
    assert_eq!(progress.percent, 50);
    assert_eq!(progress.fraction(), 0.5);
    assert!(!progress.phase.is_terminal());
}

#[test]
fn missing_session_action_progress_times_out_instead_of_waiting_forever() {
    let directory = temp_snapshot_dir("session-action-progress-timeout");
    let progress_path = directory.join("control-progress-save-57.json");

    assert!(matches!(
        read_session_action_progress(
            SessionActionKind::Save,
            &SessionCommandId::Macro(57),
            &progress_path,
            Duration::from_secs(14),
        ),
        SessionActionProgressPoll::Waiting
    ));
    assert!(matches!(
        read_session_action_progress(
            SessionActionKind::Save,
            &SessionCommandId::Macro(57),
            &progress_path,
            Duration::from_secs(15),
        ),
        SessionActionProgressPoll::TimedOut
    ));
}

#[test]
fn matching_session_action_progress_is_polled_before_the_timeout() {
    let directory = temp_snapshot_dir("session-action-progress-update");
    let progress_path = directory.join("control-progress-save-57.json");
    fs::write(
        &progress_path,
        r#"{
                "action": "save",
                "command_id": 57,
                "phase": "saving",
                "percent": 15,
                "message": "Saving layout edits in ECC"
            }"#,
    )
    .unwrap();

    let poll = read_session_action_progress(
        SessionActionKind::Save,
        &SessionCommandId::Macro(57),
        &progress_path,
        Duration::from_secs(30),
    );
    let SessionActionProgressPoll::Updated(progress) = poll else {
        panic!("expected progress update");
    };
    assert_eq!(progress.phase, SessionActionProgressPhase::Saving);
    assert_eq!(progress.percent, 15);
}

#[test]
fn session_action_progress_title_reflects_terminal_outcome() {
    assert_eq!(
        session_action_progress_title(SessionActionKind::Save, SessionActionProgressPhase::Saving,),
        "Saving layout"
    );
    assert_eq!(
        session_action_progress_title(
            SessionActionKind::Save,
            SessionActionProgressPhase::Completed,
        ),
        "Layout saved"
    );
    assert_eq!(
        session_action_progress_title(
            SessionActionKind::Discard,
            SessionActionProgressPhase::Completed,
        ),
        "Edits discarded"
    );
    assert_eq!(
        session_action_progress_title(SessionActionKind::Save, SessionActionProgressPhase::Failed,),
        "Save failed"
    );
}

#[test]
fn macro_feedback_warning_recognizes_actionable_failures() {
    assert!(macro_feedback_is_warning(
        "macro move rejected: overlaps u_macro"
    ));
    assert!(macro_feedback_is_warning(
        "1 macro(s) are still unplaced; place every macro before saving: u_macro"
    ));
    assert!(macro_feedback_is_warning(
        "edit command directory is missing"
    ));
    assert!(!macro_feedback_is_warning(
        "save completed: macro placements saved (1 macros)"
    ));
    assert!(!macro_feedback_is_warning(
        "edit accepted: shape 0 source version 0 staging revision 1"
    ));
    assert!(!macro_feedback_is_warning("queued rotate clockwise"));
    assert!(macro_feedback_is_warning(
        "rotate clockwise is unavailable for the current selection"
    ));
}

fn layer_visibility(layers: &[LayerUiState]) -> Vec<bool> {
    layers.iter().map(|layer| layer.visible).collect()
}

#[path = "cell_classes.rs"]
mod cell_classes;
pub(super) use cell_classes::snapshot as cell_snapshot;
