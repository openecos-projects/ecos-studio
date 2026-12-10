use super::*;
use serde_json::json;

fn wire() -> OverlayWire {
    OverlayWire {
        domain: "pdn".into(),
        net: "VDD".into(),
        layer: "M3".into(),
        status: "routed".into(),
        width: 4,
        points: vec![[1, 10], [101, 10]],
    }
}
fn via() -> OverlayVia {
    OverlayVia {
        domain: "pdn".into(),
        net: "VSS".into(),
        from_layer: "M3".into(),
        to_layer: "M5".into(),
        status: "fixed".into(),
        via_master: String::new(),
        at: [50, 10],
        rows: 2,
        cols: 3,
        size: [8, 8],
    }
}
fn target() -> Target {
    Target {
        shape_id: 78,
        net: "VDD".into(),
        layer: "M3".into(),
        bbox: [1, 8, 101, 12],
    }
}

#[test]
fn new_polyline_compacts_into_one_add_and_deleting_it_is_clean() {
    let mut state = WireEditState::default();
    let id = state.add_wire(wire());
    let mut w = state.wire(id).unwrap().clone();
    w.points.push([101, 70]);
    state.edit_wire(id, w);
    assert_eq!(
        state.build_patch("routing", 2000),
        json!({"schema_version":1,"dbu_per_micron":2000,"step":"routing","units":"dbu","ops":[{"op":"add_wire","domain":"pdn","net":"VDD","layer":"M3","width":4,"status":"routed","points":[[1,10],[101,10],[101,70]]}]})
    );
    state.remove(id);
    assert!(!state.is_dirty());
    assert!(state.undo());
    assert_eq!(
        state.wire(id).unwrap().rects().collect::<Vec<_>>(),
        vec![[1, 8, 101, 12], [99, 10, 103, 70]]
    );
    assert!(state.redo());
    assert!(!state.is_dirty());
}

#[test]
fn snapshot_wire_preserves_fingerprint_across_compacted_edit_chain() {
    let mut state = WireEditState::default();
    let id = state.track_wire(target(), wire());
    assert!(!state.is_dirty());
    let mut w = wire();
    w.points = vec![[1, 20], [101, 20]];
    state.edit_wire(id, w.clone());
    assert_eq!(
        state.build_patch("routing", 1)["ops"],
        json!([{"op":"move_wire","domain":"pdn","target":target(),"dx":0,"dy":10}])
    );
    w.points[1][0] = 201;
    w.status = "fixed".into();
    w.width = 12;
    state.edit_wire(id, w);
    assert_eq!(state.suppressed_shapes, BTreeSet::from([78]));
    assert_eq!(
        state.build_patch("routing", 1)["ops"],
        json!([
            {"op":"set_status","domain":"pdn","target":target(),"status":"fixed"},
            {"op":"resize_wire","domain":"pdn","target":target(),"new_points":[[1,20],[201,20]],"new_width":12}
        ])
    );
    state.remove(id);
    assert_eq!(
        state.build_patch("routing", 1)["ops"],
        json!([{"op":"remove_wire","domain":"pdn","target":target()}])
    );
    for _ in 0..3 {
        assert!(state.undo());
    }
    assert_eq!(state.wire(id), Some(&wire()));
    assert!(state.suppressed_shapes.is_empty());
    assert!(!state.is_dirty());
    assert!(state.redo());
    state.edit_wire(id, wire());
    assert!(!state.is_dirty());
    assert!(!state.redo());
}
#[test]
fn history_keeps_last_256_changes() {
    let mut state = WireEditState::default();
    for _ in 0..257 {
        state.add_wire(wire());
    }
    for _ in 0..256 {
        assert!(state.undo());
    }
    assert!(!state.undo());
    assert_eq!(state.summary().wires_added, 1);
    for _ in 0..256 {
        assert!(state.redo());
    }
    assert_eq!(state.summary().wires_added, 257);
}

#[test]
fn snapshot_via_move_remove_and_array_replacement() {
    let mut state = WireEditState::default();
    let t = Target {
        shape_id: 80,
        net: "VSS".into(),
        layer: "V34".into(),
        bbox: via().bbox(),
    };
    let id = state.track_via(t.clone(), via());
    let mut v = via();
    v.at = [37, 9];
    state.edit_via(id, v.clone());
    assert_eq!(
        state.build_patch("routing", 1000)["ops"],
        json!([{"op":"move_via","domain":"pdn","target":t,"at":[37,9]}])
    );
    v.rows = 3;
    state.edit_via(id, v);
    assert_eq!(
        state.build_patch("routing", 1000)["ops"],
        json!([{"op":"remove_via","domain":"pdn","target":t},{"op":"add_via","domain":"pdn","rows":3,"cols":3,"from_layer":"M3","to_layer":"M5","status":"fixed","net":"VSS","at":[37,9]}])
    );
    state.remove(id);
    assert_eq!(
        state.build_patch("routing", 1000)["ops"],
        json!([{"op":"remove_via","domain":"pdn","target":t}])
    );
    assert_eq!(state.summary().vias_removed, 1);
}

#[test]
fn signal_wire_omits_custom_width_and_live_script_escapes_tcl() {
    let mut state = WireEditState::default();
    let id = state.add_wire(OverlayWire {
        domain: "net".into(),
        net: "bus[3]".into(),
        ..wire()
    });
    assert!(state.build_patch("routing", 1)["ops"][0]
        .get("width")
        .is_none());
    let script = state.render_preview_script("routing");
    assert!(script.starts_with("exec ecc edit net add-wire --step routing --units dbu"));
    assert!(script.contains(r#"--net "bus\[3\]""#));
    assert_eq!(state.preview_bounds(), vec![[-1, 8, 103, 12]]);
    assert_eq!(state.summary().wires_added, 1);
    state.remove(id);
    assert!(state.render_preview_script("routing").is_empty());
}

#[test]
fn local_overlap_follows_undo_and_via_layers() {
    let mut state = WireEditState::default();
    state.add_wire(wire());
    let id = state.add_via(via());
    assert_eq!(
        state.local_shorts(None),
        [LocalShort {
            net: "VDD".into(),
            other_net: "VSS".into(),
            layer: "M3".into(),
            bbox: [46, 8, 54, 12]
        }]
    );
    let rev = state.revision();
    let mut v = via();
    v.at = [77, 33];
    state.edit_via(id, v);
    assert!(state.local_shorts(None).is_empty());
    assert_ne!(state.revision(), rev);
    state.undo();
    assert_eq!(state.local_shorts(None).len(), 1);
}

#[test]
fn replacement_on_layer_change_preserves_original_target() {
    let mut state = WireEditState::default();
    let id = state.track_wire(target(), wire());
    let next = OverlayWire {
        layer: "M6".into(),
        ..wire()
    };
    state.edit_wire(id, next.clone());
    let ops = state.build_patch("post_floorplan", 2000)["ops"].clone();
    assert_eq!(
        ops,
        json!([
            {"op":"remove_wire","domain":"pdn","target":target()},
            {"op":"add_wire","domain":"pdn","net":"VDD","layer":"M6","width":4,"points":[[1,10],[101,10]],"status":"routed"}
        ])
    );
    assert_eq!(state.track_wire(target(), wire()), id);
    assert_eq!(state.wire(id), Some(&next));
    assert_eq!(state.summary().wires_modified, 1);
    assert!(state.undo());
    assert!(!state.is_dirty());
}

#[test]
fn explicit_via_master_and_repeated_moves_compact() {
    let mut state = WireEditState::default();
    let v = OverlayVia {
        via_master: "V34_2x3".into(),
        ..via()
    };
    let id = state.add_via(v.clone());
    for x in [10, 50, 100] {
        state.edit_via(
            id,
            OverlayVia {
                at: [x, 100],
                ..v.clone()
            },
        );
    }
    let ops = state.build_patch("routing", 1000)["ops"].clone();
    assert_eq!(
        ops,
        json!([{"op":"add_via","domain":"pdn","net":"VSS","at":[100,100],"via_master":"V34_2x3","rows":2,"cols":3,"status":"fixed"}])
    );
    state.remove(id);
    assert!(state.build_patch("routing", 1000)["ops"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(!state.is_dirty());
}

#[test]
fn local_shorts_ignore_same_net_and_other_layers() {
    let mut state = WireEditState::default();
    state.add_wire(wire());
    state.add_wire(wire());
    state.add_wire(OverlayWire {
        layer: "M4".into(),
        net: "VSS".into(),
        ..wire()
    });
    assert!(state.local_shorts(None).is_empty());
    state.add_wire(OverlayWire {
        net: "VSS".into(),
        points: vec![[4, 6], [4, 13]],
        ..wire()
    });
    assert_eq!(
        state.local_shorts(None),
        [LocalShort {
            layer: "M3".into(),
            net: "VDD".into(),
            other_net: "VSS".into(),
            bbox: [2, 8, 6, 12]
        }]
    );
}

#[test]
fn multi_cut_via_is_one_operation_with_all_parts_suppressed() {
    let mut state = WireEditState::default();
    let original = Target {
        shape_id: 11,
        net: "VSS".into(),
        layer: "M3".into(),
        bbox: via().bbox(),
    };
    let id = state.track_via(original.clone(), via());
    state.register_via_parts(id, [11, 12, 13, 14]);
    assert!(!state.is_dirty());
    assert_eq!(
        state.track_via(
            Target {
                shape_id: 14,
                ..original.clone()
            },
            via()
        ),
        id
    );
    assert!(state.remove(id));
    assert_eq!(state.suppressed_shapes, BTreeSet::from([11, 12, 13, 14]));
    assert_eq!(state.summary().vias_removed, 1);
    assert_eq!(
        state.build_patch("routing", 1)["ops"],
        json!([{"op":"remove_via","domain":"pdn","target":original}])
    );
    assert!(state.undo());
    assert!(state.suppressed_shapes.is_empty());
    assert!(state.redo());
    assert_eq!(state.suppressed_shapes.len(), 4);
}
