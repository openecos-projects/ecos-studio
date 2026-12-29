use super::*;
use crate::v2_fixture::pair;

#[test]
fn schema_change_drops_colliding_shape_ids_and_edit_history() {
    pair(|v1, v2| {
        let mut v = picking::fixture_viewer(v1);
        v.edit_domain = crate::EditDomain::Routing;
        v.wire_tools.selected = Some(WirePick::Snapshot(9));
        v.wire_delete();
        v.wire_tools.selected = Some(WirePick::Snapshot(3));
        v.selected = Some(3);
        v.selected_primitive = Some(PrimitiveRef::FlatShape(2));
        v.pick_pixel = Some([10, 20]);
        let same = ChipViewDb::open(&v.db.snapshot().manifest().path).unwrap();
        v.replace_db(same.into());
        assert_eq!(v.selected, Some(3));
        assert_eq!(v.wire_tools.selected, Some(WirePick::Snapshot(3)));
        assert!(v.wires.can_undo());
        assert_eq!(
            v.db.resolve_shape_id(3).unwrap().owner_type,
            OwnerType::InstanceHalo
        );
        assert_eq!(v2.resolve_shape_id(3).unwrap().owner_type, OwnerType::Via);
        v.selected_primitive = Some(PrimitiveRef::FlatShape(2));
        v.wire_tools.secondary_selection.push(WirePick::Snapshot(2));
        v.search_highlighted.insert(3);
        v.rebuild_highlights();
        v.replace_db(v2.into());
        assert_eq!(
            (v.selected, v.selected_primitive, v.pick_pixel),
            (None, None, None)
        );
        assert!(v.highlighted.is_empty());
        assert_eq!(v.wire_tools.selected, None);
        assert!(v.wire_tools.secondary_selection.is_empty());
        assert!(v.wires.suppressed_shapes.is_empty());
        assert!(!v.wires.can_undo() && !v.wires.can_redo());
        assert!(!v.has_unsaved_edits());
    });
}

#[test]
fn via_parts_group_physical_vias_for_delete_and_undo() {
    pair(|v1, v2| {
        for (db, clicked, expected) in [(v1, 9, &[8, 9, 10][..]), (v2, 3, &[3][..])] {
            let mut viewer = picking::fixture_viewer(db);
            viewer.edit_domain = crate::EditDomain::Routing;
            let shape = viewer.db.resolve_shape_id(clicked).unwrap();
            let (bounds, ids) = viewer.via_parts(&shape);
            assert_eq!(ipc_bridge::bbox_array(bounds), [420, 330, 580, 470]);
            assert_eq!(&*ids, expected);
            viewer.wire_tools.selected = Some(WirePick::Snapshot(clicked));
            viewer.wire_delete();
            assert_eq!(
                viewer.wires.suppressed_shapes,
                expected.iter().copied().collect()
            );
            assert!(viewer.wires.undo());
            assert!(viewer.wires.suppressed_shapes.is_empty());
        }
    });
}
