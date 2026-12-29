use crate::app::viewer::*;
use crate::wires::{OverlayVia, OverlayWire, Target};

mod geometry;
mod gestures;
mod preview;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum WireTool {
    #[default]
    Select,
    Draw,
    Via,
    Move,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WirePick {
    Snapshot(u64),
    Wire(u64),
    Via(u64),
}

#[derive(Clone)]
pub(crate) enum WireObject {
    Wire(OverlayWire),
    Via(OverlayVia),
}

pub(crate) struct WireTools {
    pub tool: WireTool,
    pub layer: String,
    pub net: String,
    pub status: String,
    pub width: i32,
    pub via_master: String,
    pub to_layer: String,
    pub rows: u32,
    pub cols: u32,
    pub snap_track: bool,
    pub filter: String,
    // Avoid rescanning every net each frame when this scope has no matches.
    pub(super) empty_net_scope: Option<(u64, String)>,
    pub selected: Option<WirePick>,
    pub points: Vec<[i32; 2]>,
    via_cache: std::cell::RefCell<ViaPartsCache>,
    secondary_selection: Vec<WirePick>,
    last_pick: Option<egui::Pos2>,
    drag: Option<Drag>,
    last_vertex_click: Option<egui::Pos2>,
    placement_drag: Option<(egui::Pos2, [i32; 2])>,
    hover: Option<[i32; 2]>,
}

type ViaPath = (u64, u32, u32, u32);
type ViaParts = (Rect32, Arc<[ShapeId]>);

#[derive(Default)]
struct ViaPartsCache {
    epoch: u64,
    // Owner id identifies the net. The three path offsets identify the physical via.
    entries: BTreeMap<ViaPath, ViaParts>,
}

#[derive(Clone)]
struct Drag {
    origin: [i32; 2],
    handle: Option<usize>,
    object: WireObject,
}

impl WireTools {
    pub(crate) fn is_dragging(&self) -> bool {
        self.drag.is_some()
    }
}

impl Default for WireTools {
    fn default() -> Self {
        Self {
            tool: WireTool::Select,
            layer: String::new(),
            net: String::new(),
            status: "fixed".into(),
            width: 1,
            via_master: String::new(),
            to_layer: String::new(),
            rows: 1,
            cols: 1,
            snap_track: true,
            filter: "All".into(),
            empty_net_scope: None,
            selected: None,
            points: Vec::new(),
            via_cache: Default::default(),
            secondary_selection: Vec::new(),
            last_pick: None,
            drag: None,
            last_vertex_click: None,
            placement_drag: None,
            hover: None,
        }
    }
}

impl LoadedViewer {
    pub(in crate::app::viewer) fn wire_can_mutate(&self) -> bool {
        self.edit_domain.is_wire()
            && !self.readonly_while_running
            && self.pending_reload.is_none()
            && self.pending_session_action.is_none()
    }

    pub(super) fn wire_changed(&mut self) {
        self.session_dirty =
            self.wires.is_dirty() || !self.wire_tools.points.is_empty() || self.draft.is_some();
    }

    pub(super) fn wire_selected_object(&self) -> Option<WireObject> {
        self.wire_object(self.wire_tools.selected?)
    }
    fn wire_object(&self, pick: WirePick) -> Option<WireObject> {
        match pick {
            WirePick::Wire(id) => self.wires.wire(id).cloned().map(WireObject::Wire),
            WirePick::Via(id) => self.wires.via(id).cloned().map(WireObject::Via),
            WirePick::Snapshot(id) => self.wire_snapshot_object(id),
        }
    }

    fn editable_wire_id(&mut self) -> Option<u64> {
        if !self.wire_can_mutate() {
            return None;
        }
        match self.wire_tools.selected? {
            WirePick::Wire(id) | WirePick::Via(id) => Some(id),
            WirePick::Snapshot(id) => {
                let object = self.wire_snapshot_object(id)?;
                let shape = self.db.find_shape(id)?;
                let bbox = shape.bbox;
                let target = Target {
                    shape_id: id,
                    net: self.db.owner_name(self.db.owner_for_shape(shape)?)?.into(),
                    layer: self
                        .layers
                        .iter()
                        .find(|l| l.layer_id == shape.layer_id)?
                        .name
                        .clone(),
                    bbox: [bbox.lx, bbox.ly, bbox.hx, bbox.hy],
                };
                let (id, pick) = match object {
                    WireObject::Wire(wire) => {
                        let id = self.wires.track_wire(target, wire);
                        (id, WirePick::Wire(id))
                    }
                    WireObject::Via(via) => {
                        let (_, parts) = self.via_parts(shape, self.db.owner_for_shape(shape)?);
                        let canonical_id =
                            canonical_via_target_id(&self.db, target.shape_id, &parts)?;
                        let target = Target {
                            shape_id: canonical_id,
                            ..target
                        };
                        let id = self.wires.track_via(target, via);
                        self.wires.register_via_parts(id, parts.iter().copied());
                        (id, WirePick::Via(id))
                    }
                };
                self.wire_tools.selected = Some(pick);
                self.selected = None;
                Some(id)
            }
        }
    }

    pub(super) fn wire_apply_object(&mut self, object: WireObject) {
        let Some(id) = self.editable_wire_id() else {
            return;
        };
        match object {
            WireObject::Wire(w) => {
                self.wires.edit_wire(id, w);
            }
            WireObject::Via(mut v) => {
                if self.wires.via(id).is_some_and(|old| {
                    old.rows != v.rows
                        || old.cols != v.cols
                        || old.via_master != v.via_master
                        || old.from_layer != v.from_layer
                        || old.to_layer != v.to_layer
                }) {
                    self.normalize_via(&mut v);
                }
                self.wires.edit_via(id, v);
            }
        }
        self.wire_changed();
    }
    pub(super) fn wire_delete(&mut self) {
        if !self.wire_can_mutate() {
            return;
        }
        let selected = self.wire_tools.selected.take();
        for pick in std::mem::take(&mut self.wire_tools.secondary_selection)
            .into_iter()
            .chain(selected)
        {
            self.wire_tools.selected = Some(pick);
            if let Some(id) = self.editable_wire_id() {
                self.wires.remove(id);
            }
        }
        self.wire_tools.selected = None;
        self.selected = None;
        self.wire_changed();
    }
    pub(super) fn wire_toggle_fixed(&mut self) {
        if !self.wire_can_mutate() {
            return;
        }
        let selected = self.wire_tools.selected;
        let mut group = std::mem::take(&mut self.wire_tools.secondary_selection);
        for pick in &mut group {
            self.wire_tools.selected = Some(*pick);
            self.toggle_one_status();
            if let Some(updated) = self.wire_tools.selected {
                *pick = updated;
            }
        }
        self.wire_tools.secondary_selection = group;
        self.wire_tools.selected = selected;
        self.toggle_one_status();
    }
    fn toggle_one_status(&mut self) {
        if let Some(mut obj) = self.wire_selected_object() {
            let status = match &mut obj {
                WireObject::Wire(w) => &mut w.status,
                WireObject::Via(v) => &mut v.status,
            };
            *status = if status == "fixed" { "routed" } else { "fixed" }.into();
            self.wire_apply_object(obj);
        }
    }

    fn via_parts(&self, shape: &ShapeRecord, owner: &OwnerRef) -> ViaParts {
        let key = (owner.owner_id, owner.path0, owner.path1, owner.path2);
        let mut cache = self.wire_tools.via_cache.borrow_mut();
        if cache.epoch != self.snapshot_epoch {
            cache.entries.clear();
            cache.epoch = self.snapshot_epoch;
        }
        cache
            .entries
            .entry(key)
            .or_insert_with(|| {
                let mut bounds = shape.bbox;
                let mut parts = Vec::new();
                for id in self.db.query_owner_shapes(OwnerType::Via, owner.owner_id) {
                    let Some(part) = self.db.find_shape(id) else {
                        continue;
                    };
                    if self.db.owner_for_shape(part).is_some_and(|o| {
                        (o.path0, o.path1, o.path2) == (owner.path0, owner.path1, owner.path2)
                    }) {
                        bounds = union_rect(bounds, part.bbox);
                        parts.push(id);
                    }
                }
                (bounds, parts.into())
            })
            .clone()
    }

    fn wire_snapshot_object(&self, id: u64) -> Option<WireObject> {
        let s = self.db.find_shape(id)?;
        let owner = self.db.owner_for_shape(s)?;
        let kind = OwnerType::from_raw(owner.owner_type)?;
        let net = self.db.owner_name(owner)?.to_owned();
        let parent = if kind == OwnerType::Via {
            OwnerType::from_raw((owner.owner_id >> 56) as u8)?
        } else {
            kind
        };
        let pdn = match parent {
            OwnerType::SpecialWireSegment => true,
            OwnerType::NetWireSegment => false,
            _ => return None,
        };
        if self.edit_domain == crate::EditDomain::Pdn && !pdn {
            return None;
        }
        let domain = if pdn { "pdn" } else { "net" }.to_owned();
        let layer = self
            .layers
            .iter()
            .find(|l| l.layer_id == s.layer_id)?
            .name
            .clone();
        let status = match chipgeom_format::RouteStatus::from_flags(s.flags) {
            chipgeom_format::RouteStatus::Fixed => "fixed",
            chipgeom_format::RouteStatus::Cover => "cover",
            _ => "routed",
        }
        .to_owned();
        let b = if kind == OwnerType::Via {
            self.via_parts(s, owner).0
        } else {
            s.bbox
        };
        // Align odd-width shapes with the lower half-width used by rects().
        let midpoint = |lo: i32, hi: i32| ((i64::from(lo) + i64::from(hi)).div_euclid(2)) as i32;
        let center = [midpoint(b.lx, b.hx), midpoint(b.ly, b.hy)];
        let size = [
            b.hx.saturating_sub(b.lx).max(1),
            b.hy.saturating_sub(b.ly).max(1),
        ];
        match kind {
            OwnerType::NetWireSegment | OwnerType::SpecialWireSegment => {
                let (mut points, width) = match self.db.shape_geometry(s) {
                    ShapeGeometry::Line(line) => (
                        vec![[line.begin.x, line.begin.y], [line.end.x, line.end.y]],
                        line.width.max(1),
                    ),
                    ShapeGeometry::Rect(_) if size[0] >= size[1] => {
                        (vec![[b.lx, center[1]], [b.hx, center[1]]], size[1])
                    }
                    ShapeGeometry::Rect(_) => (vec![[center[0], b.ly], [center[0], b.hy]], size[0]),
                    _ => return None,
                };
                if !pdn && matches!(self.db.shape_geometry(s), ShapeGeometry::Rect(_)) {
                    let axis = usize::from(size[1] > size[0]);
                    let mid = points[0][axis].midpoint(points[1][axis]);
                    points[0][axis] = points[0][axis].saturating_add(width / 2).min(mid);
                    points[1][axis] = points[1][axis].saturating_sub(width / 2).max(mid);
                }
                Some(WireObject::Wire(OverlayWire {
                    domain,
                    net,
                    layer,
                    status,
                    width,
                    points,
                }))
            }
            OwnerType::Via => {
                let info = self
                    .db
                    .owner_local_name(owner)
                    .and_then(OwnerLocalInfo::parse);
                let via_master = info
                    .as_ref()
                    .and_then(|i| i.field("master").or_else(|| i.field("via")))
                    .unwrap_or("")
                    .to_owned();
                let master = self
                    .db
                    .via_metadata()
                    .iter()
                    .find(|v| v.name == via_master || v.master_name == via_master);
                Some(WireObject::Via(OverlayVia {
                    domain,
                    net,
                    at: center,
                    from_layer: info
                        .as_ref()
                        .and_then(|i| i.field("bottom"))
                        .map(str::to_owned)
                        .unwrap_or_else(|| master.map_or(layer, |v| v.bottom_layer.clone())),
                    to_layer: info
                        .as_ref()
                        .and_then(|i| i.field("top"))
                        .map(str::to_owned)
                        .or_else(|| master.map(|v| v.top_layer.clone()))
                        .unwrap_or_default(),
                    rows: master.map_or(1, |v| v.rows.max(1) as u32),
                    cols: master.map_or(1, |v| v.cols.max(1) as u32),
                    via_master,
                    status,
                    size,
                }))
            }
            _ => None,
        }
    }
}

fn canonical_via_target_id(
    db: &ChipViewDb,
    clicked_id: ShapeId,
    parts: &[ShapeId],
) -> Option<ShapeId> {
    if db.snapshot().manifest().schema_version != chipgeom_format::GEOMETRY_SCHEMA_VERSION_V2 {
        return Some(clicked_id);
    }
    let next_physical = db
        .snapshot()
        .meta_records()
        .first()
        .map(|meta| meta.next_shape_id)?;
    let mut physical = parts
        .iter()
        .copied()
        .filter(|part_id| *part_id < next_physical);
    let canonical = physical.next()?;
    if physical.next().is_some() {
        return None;
    }
    Some(canonical)
}

#[cfg(test)]
mod v2_canvas_tests {
    use super::*;
    use bytemuck::Pod;
    use chipgeom_format::{
        GeometryDeltaRecord, GeometryFileHeader, GeometryFileKind, GeometryMetaRecord,
        GeometryNameRecord, GeometrySidMapRecord, InstanceRecord, MasterGeomRecord,
        MasterLocalRectRecord, ViaInstanceRecord, ViaLocalRectRecord, ViaMasterGeomRecord,
        WireSegmentRecord, GEOMETRY_FILE_HEADER_SIZE, GEOMETRY_FILE_MAGIC,
        GEOMETRY_SCHEMA_VERSION_V2, VIA_LOCAL_RECT_BOTTOM, VIA_LOCAL_RECT_CUT, VIA_LOCAL_RECT_TOP,
    };

    fn write_v2_bin<T: Pod>(path: &Path, kind: GeometryFileKind, records: &[T], reserved0: u64) {
        let raw = bytemuck::cast_slice::<T, u8>(records);
        let hdr = GeometryFileHeader {
            magic: GEOMETRY_FILE_MAGIC,
            schema_version: GEOMETRY_SCHEMA_VERSION_V2,
            header_size: GEOMETRY_FILE_HEADER_SIZE as u32,
            file_kind: kind as u16,
            flags: 0,
            record_size: core::mem::size_of::<T>() as u32,
            record_count: records.len() as u64,
            payload_size: raw.len() as u64,
            reserved0,
            reserved1: 0,
        };
        let mut bytes = bytemuck::bytes_of(&hdr).to_vec();
        bytes.extend_from_slice(raw);
        std::fs::write(path, bytes).unwrap();
    }

    fn build_native_v2_via_snapshot(dir: &Path, duplicate_via_key: bool) -> PathBuf {
        let mut name_bytes = Vec::new();
        let mut name_records = Vec::new();
        let mut add_name = |kind: OwnerType, owner_id: u64, s: &str| -> u32 {
            let off = name_bytes.len() as u64;
            name_bytes.extend_from_slice(s.as_bytes());
            name_records.push(GeometryNameRecord {
                owner_type: kind as u8,
                owner_id,
                name_offset: off,
                name_size: s.len() as u32,
                ..Default::default()
            });
            name_records.len() as u32
        };

        let routed_via_owner = ((OwnerType::NetWireSegment as u64) << 56) | 10;
        let pin_via_owner = ((OwnerType::InstancePinPortShape as u64) << 56) | 11;
        add_name(OwnerType::Via, routed_via_owner, "sig0");
        add_name(OwnerType::Via, pin_via_owner, "pin0");
        let via_local = add_name(
            OwnerType::None,
            0,
            "via:V23 master:V23 bottom:MET2 cut:VIA2 top:MET3",
        );

        let via_rects = [
            ViaLocalRectRecord {
                layer_id: 2,
                part: VIA_LOCAL_RECT_BOTTOM,
                local_rect: Rect32 {
                    lx: -5,
                    ly: -5,
                    hx: 5,
                    hy: 5,
                },
                ..Default::default()
            },
            ViaLocalRectRecord {
                layer_id: 3,
                part: VIA_LOCAL_RECT_CUT,
                local_rect: Rect32 {
                    lx: -2,
                    ly: -2,
                    hx: 2,
                    hy: 2,
                },
                ..Default::default()
            },
            ViaLocalRectRecord {
                layer_id: 4,
                part: VIA_LOCAL_RECT_TOP,
                local_rect: Rect32 {
                    lx: -6,
                    ly: -6,
                    hx: 6,
                    hy: 6,
                },
                ..Default::default()
            },
        ];
        let vias = [ViaMasterGeomRecord {
            via_master_id: 0,
            local_name_id: via_local,
            rect_first: 0,
            rect_count: 3,
            local_bbox: Rect32 {
                lx: -6,
                ly: -6,
                hx: 6,
                hy: 6,
            },
            ..Default::default()
        }];
        let mut via_instances = vec![
            ViaInstanceRecord {
                owner_id: routed_via_owner,
                path0: 1,
                path1: 2,
                path2: 3,
                via_master_id: 0,
                x: 100,
                y: 200,
                orient: 0,
                ..Default::default()
            },
            ViaInstanceRecord {
                owner_id: pin_via_owner,
                path0: 0,
                path1: 0,
                path2: 0,
                via_master_id: 0,
                x: 300,
                y: 400,
                orient: 0,
                ..Default::default()
            },
        ];
        if duplicate_via_key {
            via_instances.push(ViaInstanceRecord {
                owner_id: routed_via_owner,
                path0: 1,
                path1: 2,
                path2: 3,
                via_master_id: 0,
                x: 150,
                y: 250,
                orient: 0,
                ..Default::default()
            });
        }

        let via_base = 1u64;
        let next_shape_id = via_base + via_instances.len() as u64;
        let meta = GeometryMetaRecord {
            name_record_count: name_records.len() as u64,
            name_payload_size: name_bytes.len() as u64,
            next_shape_id,
            ..Default::default()
        };

        write_v2_bin(
            &dir.join("geometry.meta.bin"),
            GeometryFileKind::Meta,
            &[meta],
            0,
        );
        write_v2_bin::<ShapeRecord>(
            &dir.join("geometry.shapes.bin"),
            GeometryFileKind::Shapes,
            &[],
            0,
        );
        write_v2_bin::<OwnerRef>(
            &dir.join("geometry.owners.bin"),
            GeometryFileKind::Owners,
            &[],
            0,
        );
        write_v2_bin::<u8>(
            &dir.join("geometry.payload.bin"),
            GeometryFileKind::Payload,
            &[],
            0,
        );
        write_v2_bin(
            &dir.join("geometry.names.bin"),
            GeometryFileKind::Names,
            &name_bytes,
            0,
        );
        write_v2_bin(
            &dir.join("geometry.name_index.bin"),
            GeometryFileKind::NameIndex,
            &name_records,
            0,
        );
        write_v2_bin::<GeometrySidMapRecord>(
            &dir.join("geometry.sidmap.bin"),
            GeometryFileKind::SidMap,
            &[],
            0,
        );
        write_v2_bin::<GeometryDeltaRecord>(
            &dir.join("geometry.delta.bin"),
            GeometryFileKind::Delta,
            &[],
            0,
        );
        write_v2_bin::<WireSegmentRecord>(
            &dir.join("geometry.wires.bin"),
            GeometryFileKind::Wires,
            &[],
            0,
        );
        write_v2_bin::<MasterGeomRecord>(
            &dir.join("geometry.masters.geom.bin"),
            GeometryFileKind::MasterGeomTable,
            &[],
            0,
        );
        write_v2_bin::<MasterLocalRectRecord>(
            &dir.join("geometry.masters.rects.bin"),
            GeometryFileKind::MasterGeomRects,
            &[],
            0,
        );
        write_v2_bin(
            &dir.join("geometry.vias.geom.bin"),
            GeometryFileKind::ViaGeomTable,
            &vias,
            0,
        );
        write_v2_bin(
            &dir.join("geometry.vias.rects.bin"),
            GeometryFileKind::ViaGeomRects,
            &via_rects,
            0,
        );
        write_v2_bin::<InstanceRecord>(
            &dir.join("geometry.instances.bin"),
            GeometryFileKind::Instances,
            &[],
            0,
        );
        write_v2_bin(
            &dir.join("geometry.vias.bin"),
            GeometryFileKind::ViaInstances,
            &via_instances,
            via_base,
        );

        std::fs::write(
            dir.join("geometry.layers.txt"),
            "layer_id\torder\ttype\tdirection\twidth\tpitch_x\tpitch_y\tname\n\
             2\t2\trouting\thorizontal\t10\t20\t20\tMET2\n\
             3\t3\tcut\tunknown\t4\t0\t0\tVIA2\n\
             4\t4\trouting\tvertical\t10\t20\t20\tMET3\n",
        )
        .unwrap();
        for (name, header) in [
            ("geometry.sites.txt", "name\tclass\tsymmetry\torient\twidth\theight\tis_overlap\n"),
            ("geometry.masters.txt", "name\ttype\tsite\tsymmetry\torigin_x\torigin_y\twidth\theight\tterm_count\tobs_count\n"),
            ("geometry.vias.txt", "name\tmaster\ttype\trule\tbottom\tcut\ttop\tcut_width\tcut_height\tcut_spacing_x\tcut_spacing_y\tenclosure_bottom_x\tenclosure_bottom_y\tenclosure_top_x\tenclosure_top_y\trows\tcols\tdefault\n"),
            ("geometry.grids.txt", "type\tindex\tdirection\tstart\tstep\tcount\twidth\tlayers\n"),
            ("geometry.connectivity.txt", "net\tkind\tendpoint_type\tinstance\tpin\tmaster\tpin_direction\n"),
            ("geometry.nets.txt", "name\tkind\n"),
            ("geometry.buses.txt", "name\ttype\tleft\tright\tnet_count\tpin_count\tnets\tpins\n"),
            ("geometry.groups.txt", "name\tregion\tinstance_count\tinstances\n"),
        ] {
            std::fs::write(dir.join(name), header).unwrap();
        }
        let manifest = dir.join("geometry.manifest");
        std::fs::write(
            &manifest,
            format!(
                "schema_version=2\n\
                 shape_count=0\n\
                 owner_count=0\n\
                 payload_size=0\n\
                 wire_count=0\n\
                 instance_count=0\n\
                 via_instance_count={}\n\
                 master_geom_count=0\n\
                 via_geom_count=1\n\
                 meta=geometry.meta.bin\n\
                 shapes=geometry.shapes.bin\n\
                 owners=geometry.owners.bin\n\
                 payload=geometry.payload.bin\n\
                 names=geometry.names.bin\n\
                 name_index=geometry.name_index.bin\n\
                 sidmap=geometry.sidmap.bin\n\
                 delta=geometry.delta.bin\n\
                 wires=geometry.wires.bin\n\
                 masters_geom=geometry.masters.geom.bin\n\
                 masters_rects=geometry.masters.rects.bin\n\
                 vias_geom=geometry.vias.geom.bin\n\
                 vias_rects=geometry.vias.rects.bin\n\
                 instances=geometry.instances.bin\n\
                 via_instances=geometry.vias.bin\n\
                 layers=geometry.layers.txt\n\
                 sites=geometry.sites.txt\n\
                 masters=geometry.masters.txt\n\
                 vias=geometry.vias.txt\n\
                 grids=geometry.grids.txt\n\
                 connectivity=geometry.connectivity.txt\n\
                 nets=geometry.nets.txt\n\
                 buses=geometry.buses.txt\n\
                 groups=geometry.groups.txt\n",
                via_instances.len(),
            ),
        )
        .unwrap();
        manifest
    }

    #[test]
    fn v2_via_parts_always_resolve_to_canonical_physical_shape_id_and_signature_covers_v2_files() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "chip-viewer-native-v2-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let manifest = build_native_v2_via_snapshot(&dir, false);
        let db = ChipViewDb::open(&manifest).unwrap();

        // Physical IDs: routed via = 1, pin via = 2, next_shape_id = 3.
        // Synthetic extra parts for routed via = 3 (cut), 4 (top).
        let parts = [1u64, 3, 4];
        for clicked in parts {
            assert_eq!(
                canonical_via_target_id(&db, clicked, &parts),
                Some(1),
                "clicking via part {clicked} must emit canonical physical shape_id 1"
            );
        }

        // Reload signature includes all 7 v2 binary side files.
        let sig = snapshot_signature_for_db(&db);
        let paths: Vec<_> = sig.files.iter().map(|(p, _)| p.as_path()).collect();
        for required in [
            "geometry.manifest",
            "geometry.wires.bin",
            "geometry.masters.geom.bin",
            "geometry.masters.rects.bin",
            "geometry.vias.geom.bin",
            "geometry.vias.rects.bin",
            "geometry.instances.bin",
            "geometry.vias.bin",
        ] {
            assert!(
                paths.iter().any(|p| p.ends_with(required)),
                "reload signature must track {required}"
            );
        }

        // Ambiguous v2 via key (two physical IDs < next_shape_id) is rejected for editing!
        let dir_dup = std::env::temp_dir().join(format!(
            "chip-viewer-native-v2-dup-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir_dup).unwrap();
        let manifest_dup = build_native_v2_via_snapshot(&dir_dup, true);
        let db_dup = ChipViewDb::open(&manifest_dup).unwrap();
        assert_eq!(canonical_via_target_id(&db_dup, 1, &[1, 3, 4, 5]), None);

        std::fs::remove_dir_all(dir).unwrap();
        std::fs::remove_dir_all(dir_dup).unwrap();
    }
}
