pub mod v2;

use chipgeom_format::{
    GeometryFileKind as Kind, OwnerType, Rect32, ShapeKind, ShapeRecord, ShapeState,
    CLOCK_NODE_POSITION_VALID, CLOCK_NODE_SINK, CLOCK_TIMING_ARRIVAL_VALID,
    GEOMETRY_FILE_HEADER_SIZE, GEOMETRY_FILE_MAGIC, GEOMETRY_SCHEMA_VERSION,
};
use std::{
    fs::{self, File},
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

pub struct Fixture {
    pub root: PathBuf,
}

impl Fixture {
    pub fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!(
            "tiles-{}-{unique}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
        ));
        fs::create_dir_all(&root).unwrap();
        Self { root }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

macro_rules! fields {
    ($file:expr; $($value:expr),+ $(,)?) => {
        $($file.write_all(&$value.to_le_bytes()).unwrap();)+
    };
}

fn table(dir: &Path, name: &str, kind: Kind, width: u32, count: u64) -> BufWriter<File> {
    let mut file = BufWriter::new(File::create(dir.join(name)).unwrap());
    fields!(file; GEOMETRY_FILE_MAGIC, GEOMETRY_SCHEMA_VERSION, (GEOMETRY_FILE_HEADER_SIZE as u32),
        (kind as u16), 0u16, width, count, (count * u64::from(width)), 0u64, 0u64);
    file
}

fn rect(mut file: impl Write, rect: Rect32) {
    fields!(file; rect.lx, rect.ly, rect.hx, rect.hy);
}

fn owner(mut file: impl Write, kind: OwnerType, id: u64, name_id: u32) {
    fields!(file; (kind as u8), 0u8, 0u16, 0u32, id, 0u32, 0u32, 0u32, 0u32, name_id, 0u32);
}

fn write_shape(mut file: impl Write, shape: ShapeRecord) {
    fields!(file; shape.id, shape.version, shape.layer_id, shape.kind, shape.state, shape.flags,
        shape.reserved_padding0, shape.owner_index, shape.payload_offset, shape.payload_size, shape.style_class);
    rect(file, shape.bbox);
}

fn shape(file: impl Write, id: u64, layer: u16, owner_index: u32, bounds: Rect32) {
    write_shape(
        file,
        ShapeRecord {
            id,
            version: 1,
            layer_id: layer,
            kind: ShapeKind::Rect as u8,
            state: ShapeState::Alive as u8,
            owner_index,
            bbox: bounds,
            ..Default::default()
        },
    );
}

pub fn snapshot(dir: &Path, count: u32) {
    write_snapshot(dir, count, false);
}

pub fn dense_snapshot(dir: &Path, count: u32) {
    write_snapshot(dir, count, true);
}

pub fn visibility_snapshot(dir: &Path) {
    let die = Rect32 {
        lx: 0,
        ly: 0,
        hx: 1_000_000,
        hy: 1_000_000,
    };
    let corner = Rect32 {
        lx: 70_000,
        ly: 820_000,
        hx: 140_000,
        hy: 920_000,
    };
    let grid = [
        Rect32 {
            lx: 0,
            ly: 869_000,
            hx: die.hx,
            hy: 871_000,
        },
        Rect32 {
            lx: 99_000,
            ly: 0,
            hx: 101_000,
            hy: die.hy,
        },
    ];
    let deleted = Rect32 {
        lx: 450_000,
        ly: 450_000,
        hx: 550_000,
        hy: 550_000,
    };
    let records = [
        (OwnerType::Die, 0, die, ShapeKind::Rect, ShapeState::Alive),
        (
            OwnerType::TrackGrid,
            1,
            grid[0],
            ShapeKind::Line,
            ShapeState::Alive,
        ),
        (
            OwnerType::GCellGrid,
            1,
            grid[1],
            ShapeKind::Line,
            ShapeState::Alive,
        ),
        (
            OwnerType::Row,
            2,
            corner,
            ShapeKind::Rect,
            ShapeState::Alive,
        ),
        (
            OwnerType::Obs,
            3,
            corner,
            ShapeKind::Rect,
            ShapeState::Alive,
        ),
        (
            OwnerType::NetWireSegment,
            4,
            corner,
            ShapeKind::Rect,
            ShapeState::Alive,
        ),
        (
            OwnerType::NetWireSegment,
            4,
            deleted,
            ShapeKind::Rect,
            ShapeState::Deleted,
        ),
    ];
    let count = records.len() as u64;
    let line_size = 24u32;
    let payload_size = u64::from(line_size) * 2;
    let mut meta = table(dir, "meta.bin", Kind::Meta, 64, 1);
    fields!(meta; count, count, payload_size, 0u64, 0u64, (count + 1), 0u64, 0u64);
    let mut shapes = table(dir, "shapes.bin", Kind::Shapes, 56, count);
    let mut owners = table(dir, "owners.bin", Kind::Owners, 40, count);
    let mut sidmap = table(dir, "sidmap.bin", Kind::SidMap, 48, count);
    let mut payload = table(dir, "payload.bin", Kind::Payload, 1, payload_size);
    fields!(payload; 0i32, 870_000i32, die.hx, 870_000i32, 2_000i32, 0u32);
    fields!(payload; 100_000i32, 0i32, 100_000i32, die.hy, 2_000i32, 0u32);
    for (index, (owner_type, layer_id, bbox, kind, state)) in records.into_iter().enumerate() {
        let id = index as u64 + 1;
        let mut shape = ShapeRecord {
            id,
            version: 1,
            layer_id,
            kind: kind as u8,
            state: state as u8,
            owner_index: index as u32,
            bbox,
            ..Default::default()
        };
        if kind == ShapeKind::Line {
            shape.payload_offset = (index as u64 - 1) * u64::from(line_size);
            shape.payload_size = line_size;
        }
        write_shape(&mut shapes, shape);
        owner(&mut owners, owner_type, id, 0);
        fields!(sidmap; id);
        owner(&mut sidmap, owner_type, id, 0);
    }
    table(dir, "names.bin", Kind::Names, 1, 0);
    table(dir, "name_index.bin", Kind::NameIndex, 32, 0);
    // A coarse density record for the small grid layer would fill the overview tile.
    let mut overview = table(dir, "view.bin", Kind::View, 36, 1);
    fields!(overview; 3u8, 0u8, 1u16, 0i32, 0i32, 2u32, 0u32);
    rect(&mut overview, die);
    fs::write(dir.join("geometry.manifest"), format!(
        "schema_version=1\ndesign_name=visibility\ndbu_per_micron=1000\nshape_count={count}\nowner_count={count}\npayload_size={payload_size}\n\
         meta=meta.bin\nshapes=shapes.bin\nowners=owners.bin\npayload=payload.bin\nnames=names.bin\n\
         name_index=name_index.bin\nsidmap=sidmap.bin\nview=view.bin\n",
    )).unwrap();
}

fn write_snapshot(dir: &Path, count: u32, dense: bool) {
    fs::create_dir_all(dir).unwrap();
    let spacing = 2_048;
    let side = f64::from(count).sqrt().ceil() as i32;
    let extent = side * spacing;
    let area = Rect32 {
        lx: 0,
        ly: 0,
        hx: extent,
        hy: extent,
    };
    let macro_bbox = Rect32 {
        lx: 0,
        ly: 0,
        hx: 500,
        hy: 500,
    };
    let pin = Rect32 {
        lx: 25,
        ly: 30,
        hx: 50,
        hy: 60,
    };
    let total = u64::from(count) + 3;
    let records: [(OwnerType, u64, &str); 4] = [
        (OwnerType::NetWireSegment, 1, "signal_a"),
        (OwnerType::InstanceBBox, 3, "u_macro"),
        (
            OwnerType::None,
            0,
            "master:RAM macro:RAM orient:R90 status:fixed",
        ),
        (OwnerType::IoPinPortShape, 4, "IN"),
    ];
    let names_size = records
        .iter()
        .map(|(_, _, name)| name.len() as u64)
        .sum::<u64>();

    let mut meta = table(dir, "meta.bin", Kind::Meta, 64, 1);
    fields!(meta; total, 4u64, 0u64, (records.len() as u64), names_size, (total + 1), 0u64, 0u64);
    let mut shapes = table(dir, "shapes.bin", Kind::Shapes, 56, total);
    let mut sidmap = table(dir, "sidmap.bin", Kind::SidMap, 48, total);
    let mut owners = table(dir, "owners.bin", Kind::Owners, 40, 4);
    let mut names = table(dir, "names.bin", Kind::Names, 1, names_size);
    let mut name_index = table(
        dir,
        "name_index.bin",
        Kind::NameIndex,
        32,
        records.len() as u64,
    );

    let mut offset = 0u64;
    for (kind, id, name) in records {
        let width = name.len() as u32;
        fields!(name_index; (kind as u8), 0u8, 0u16, 0u32, id, offset, width, 0u32);
        names.write_all(name.as_bytes()).unwrap();
        offset += u64::from(width);
    }
    let special = [
        (OwnerType::Die, 2, 0, area),
        (OwnerType::InstanceBBox, 3, 3, macro_bbox),
        (OwnerType::IoPinPortShape, 4, 0, pin),
    ];
    owner(&mut owners, OwnerType::NetWireSegment, 1, 0);
    for (index, (kind, owner_id, name_id, bbox)) in special.into_iter().enumerate() {
        owner(&mut owners, kind, owner_id, name_id);
        let id = index as u64 + 1;
        shape(&mut shapes, id, index as u16 + 2, index as u32 + 1, bbox);
        fields!(sidmap; id);
        owner(&mut sidmap, kind, owner_id, name_id);
    }
    for n in 0..count {
        let (x, y) = if dense {
            (extent / 2 + 30, extent / 2 - 800)
        } else {
            (n as i32 % side * spacing, n as i32 / side * spacing)
        };
        let bounds = Rect32 {
            lx: x,
            ly: y,
            hx: x + 420,
            hy: y + 350,
        };
        let id = u64::from(n) + 4;
        shape(&mut shapes, id, 1, 0, bounds);
        fields!(sidmap; id);
        owner(&mut sidmap, OwnerType::NetWireSegment, 1, 0);
    }
    table(dir, "payload.bin", Kind::Payload, 1, 0);
    let side_tiles = (side as u32).div_ceil(16) as i32;
    let mut overview = table(
        dir,
        "view.bin",
        Kind::View,
        36,
        (side_tiles * side_tiles) as u64 + 3,
    );
    for ty in 0..side_tiles {
        for tx in 0..side_tiles {
            let bounds = Rect32 {
                lx: tx * 32768,
                ly: ty * 32768,
                hx: ((tx + 1) * 32768).min(extent),
                hy: ((ty + 1) * 32768).min(extent),
            };
            fields!(overview; 3u8, 0u8, 1u16, tx, ty, 256u32, 0u32);
            rect(&mut overview, bounds);
        }
    }
    for (index, (_, _, _, bounds)) in special.into_iter().enumerate() {
        fields!(overview; 0u8, 0u8, (index as u16 + 2), 0i32, 0i32, 1u32, 0u32);
        rect(&mut overview, bounds);
    }

    fs::write(dir.join("drc.json"),
        r#"{"drc":{"distribution":{"spacing":{"layers":{"M1":{"list":[{"llx":10,"lly":20,"urx":30,"ury":40,"message":"too close"}]}}}}}}"#,
    ).unwrap();
    fs::write(dir.join("geometry.manifest"), format!(
        "schema_version=1\ndesign_name=fixture\ndbu_per_micron=1000\nshape_count={total}\nowner_count=4\npayload_size=0\n\
         meta=meta.bin\nshapes=shapes.bin\nowners=owners.bin\npayload=payload.bin\nnames=names.bin\n\
         name_index=name_index.bin\nsidmap=sidmap.bin\nview=view.bin\ndrc=drc.json\n",
    )).unwrap();
}

pub fn attach_clock_tree(dir: &Path) {
    let mut meta = table(dir, "ct-meta.bin", Kind::ClockTreeMeta, 96, 1);
    // The meta payload also contains one clock record and one root ID.
    meta.flush().unwrap();
    use std::io::{Seek, SeekFrom};
    meta.seek(SeekFrom::Start(32)).unwrap();
    fields!(meta; 164u64);
    meta.seek(SeekFrom::End(0)).unwrap();
    fields!(meta; 1u32, 2u16, 2u16, 0u16, 0u16, 1000u32, 3u64, 2u64, 3u64, 3u64,
        25f64, 1u32, 1u32, 0u32, 0u32, 0u32, 0u32, 0u32, 0u32, 0u64);
    fields!(meta; 0u32, u32::MAX, 0u32, 1u32, 0u32, 3u32, 0u32, 2u32, 2u32, 0u8, 0u8,
        0u16, 0u32, 3u32, 0u32, 0u32, 0u64);
    fields!(meta; 0u32);
    let mut nodes = table(dir, "ct-nodes.bin", Kind::ClockTreeNodes, 56, 3);
    for (id, kind, x) in [(0u32, 1u8, 20i32), (1, 9, 200), (2, 9, 300)] {
        let flags = CLOCK_NODE_POSITION_VALID | if id == 0 { 0 } else { CLOCK_NODE_SINK };
        fields!(nodes; id, 0u32, kind, flags, 0u16, u32::MAX, 0u32, 0u32, 0u32, 3u32,
            0u32, 0u32, x, 30i32, 0u32, 0u32);
    }
    let mut edges = table(dir, "ct-edges.bin", Kind::ClockTreeEdges, 40, 2);
    for id in 0..2u32 {
        fields!(edges; id, 0u32, id + 1, 1u8, 0u8, 0u16, 0u32, 3u32, 0u32, 0u32, 0u64);
    }
    let mut timing = table(dir, "ct-timing.bin", Kind::ClockTreeTiming, 48, 3);
    for (node, flags, arrival) in [
        (0u32, 0, 99.0f64),
        (1, CLOCK_TIMING_ARRIVAL_VALID, 1.25),
        (2, CLOCK_TIMING_ARRIVAL_VALID, 1.5),
    ] {
        fields!(timing; node, flags, 0u8, 0u8, 0u32, 0u32, arrival, 0f64, 0u32, 0u32, 0u32, 0u32);
    }
    table(dir, "ct-strings.bin", Kind::ClockTreeStrings, 1, 3)
        .write_all(b"clk")
        .unwrap();
    let mut manifest = fs::OpenOptions::new()
        .append(true)
        .open(dir.join("geometry.manifest"))
        .unwrap();
    manifest
        .write_all(
            b"clock_tree_schema_version=1
clock_tree_meta=ct-meta.bin
clock_tree_nodes=ct-nodes.bin
clock_tree_edges=ct-edges.bin
clock_tree_timing=ct-timing.bin
clock_tree_strings=ct-strings.bin
",
        )
        .unwrap();
}

pub fn attach_gdisplay_sidecars(dir: &Path) {
    use chipgeom_format::display::{HEADER_SIZE, MAGIC, RECORDS, VERSION};
    use serde_json::json;
    let epoch = "epochs/epoch-1";
    let epoch_dir = dir.join(epoch);
    fs::create_dir_all(&epoch_dir).unwrap();
    let mut manifest = fs::OpenOptions::new()
        .append(true)
        .open(dir.join("geometry.manifest"))
        .unwrap();
    writeln!(manifest, "active_epoch=epoch-1").unwrap();
    for (key, kind, row) in [
        (
            "connectivity",
            "connectivity",
            json!({
                "net_name":"signal_a", "net_kind":"signal", "endpoint_type":"io",
                "instance_name":"", "pin_name":"IN", "master_name":""
            }),
        ),
        ("nets", "net", json!({"name":"signal_a", "kind":"signal"})),
        (
            "buses",
            "bus",
            json!({
                "name":"data", "bus_type":"net", "left":0, "right":0, "net_count":1,
                "pin_count":1, "net_names":["signal_a"], "pin_names":["IN"]
            }),
        ),
        (
            "groups",
            "group",
            json!({
                "name":"cluster", "region_name":"region", "instance_count":1, "instance_names":["u_macro"]
            }),
        ),
    ] {
        let name = format!("geometry.{key}.gdisplay");
        let metadata = serde_json::to_vec(&json!({"kind":kind, "key":key, "label":key})).unwrap();
        let record = rmp_serde::to_vec_named(&row).unwrap();
        let index = (HEADER_SIZE + metadata.len() + record.len()) as u64;
        let mut file = File::create(epoch_dir.join(&name)).unwrap();
        file.write_all(MAGIC).unwrap();
        fields!(file; VERSION, RECORDS, (metadata.len() as u32), 0u32, 1u64, index);
        file.write_all(&metadata).unwrap();
        file.write_all(&record).unwrap();
        fields!(file; 0u64, (record.len() as u64));
        writeln!(manifest, "{key}={epoch}/{name}").unwrap();
    }
}
