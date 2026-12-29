use super::{decode_png, rgba_pixels, Fixture, HttpServer};
use crate::common::v2::{ownerless_v1, paired, wires, Distribution};
use chip_viewer_tileserver::visibility::{ALL_VIS_MASK, DEFAULT_VIS_MASK};
use serde_json::{json, Value};
use std::{
    fs, thread,
    time::{Duration, Instant},
};

fn wait_for(ready: impl Fn() -> bool) {
    let start = Instant::now();
    while !ready() {
        assert!(
            start.elapsed() < Duration::from_secs(20),
            "index prewarm timed out"
        );
        thread::sleep(Duration::from_millis(2));
    }
}

fn sta(server: &HttpServer, manifest: &str) -> Value {
    let body = json!({"manifest":manifest,"endpoints":["U1/D[0]", "missing"]}).to_string();
    let (_, bytes) = server.request(&format!("POST /internal/overlays/sta-endpoints HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()), 200);
    serde_json::from_slice(&bytes).unwrap()
}

#[test]
fn paired_v1_v2_snapshot() {
    let fixture = Fixture::new();
    paired(&fixture.root);
    let server = HttpServer::start(&fixture.root);
    let pin = json!({"lx":160,"ly":220,"hx":180,"hy":250});
    let body = json!({"lx":100,"ly":200,"hx":200,"hy":400});
    let cut = json!({"lx":498,"ly":498,"hx":502,"hy":502});
    let mut results = Vec::new();
    for version in ["v1", "v2"] {
        let manifest = format!("{version}/geometry.manifest");
        let get = |path: &str, args: &str| {
            server.json(&format!("/internal/{path}?manifest={manifest}{args}"), 200)
        };
        let mut meta = get("meta", "");
        assert_eq!(meta["shapeCount"], 10);
        assert_eq!(meta["ownerCount"], if version == "v1" { 10 } else { 2 });
        assert_eq!(meta["defaultVisibilityMask"], DEFAULT_VIS_MASK);
        let counts: Vec<_> = meta["categories"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["count"].as_u64().unwrap())
            .collect();
        assert_eq!(
            counts,
            [1, 0, 0, 1, 0, 0, 1, 1, 0, 2, 1, 0, 0, 0, 2, 1, 0, 0]
        );
        // Counts of stored owners and cold indices are implementation-specific.
        meta.as_object_mut().unwrap().remove("ownerCount");
        for layer in meta["layers"].as_array_mut().unwrap() {
            layer.as_object_mut().unwrap().remove("spatialReady");
        }
        let mut pngs = Vec::new();
        for (layer, mask) in [
            (0, 1),
            (1, DEFAULT_VIS_MASK),
            (1, 1 << 10),
            (1, 1 << 14),
            (1, 1 << 6),
            (1, 1 << 7),
            (2, 1 << 9),
        ] {
            let (headers, bytes) = server.get(
                &format!("/internal/tiles/0/0/0.png?manifest={manifest}&layer={layer}&vis={mask}"),
                200,
            );
            assert!(headers.contains("X-Ecc-Tile-Quality: exact"));
            decode_png(&bytes, (512, 512));
            pngs.push(bytes);
        }
        let hit = |x, y, layers: &str, mask| {
            get(
                "hit-test",
                &format!("&x={x}&y={y}&tolerance=0&layers={layers}&vis={mask}"),
            )
        };
        let p = hit(170, 230, "0,1", DEFAULT_VIS_MASK);
        assert_eq!(p["hit"]["bbox"], pin);
        assert_eq!(p["hit"]["ownerType"], "instance_pin_port_shape");
        assert_eq!(p["hit"]["ownerName"], "U1/D[0]");
        assert_eq!(p["hit"]["layerId"], 1);
        assert_eq!(p["hit"]["localInfo"]["fields"]["status"], "fixed");
        assert_eq!(p["truncated"], false);
        let inst = hit(170, 230, "0,1", 1);
        assert_eq!(inst["hit"]["bbox"], body);
        let via = hit(500, 500, "1,2", ALL_VIS_MASK);
        assert_eq!(via["hit"]["bbox"], cut);
        assert_eq!(via["hit"]["layerId"], 2);
        assert_eq!(via["hit"]["ownerType"], "via");
        assert_eq!(via["hit"]["localInfo"]["fields"]["via"], "V12");
        let offset = get("hit-test", "&x=491&y=500&tolerance=10&layers=2,1");
        assert_eq!(offset["hit"]["layerId"], 1, "distance ranks before area");
        if version == "v2" {
            assert_eq!(p["hit"]["shapeId"], inst["hit"]["shapeId"]);
            assert_eq!(p["candidates"].as_array().unwrap().len(), 2); // pin and die, not body too
            assert_eq!(via["candidates"].as_array().unwrap().len(), 1);
        }
        assert_eq!(hit(170, 230, "1", 1 << 14)["hit"], Value::Null);
        assert_eq!(hit(130, 300, "1", 1 << 14)["hit"]["ownerType"], "obs");
        assert_eq!(hit(30, 45, "1", 1 << 6)["hit"]["ownerName"], "VSS_AUX");
        assert_eq!(hit(30, 65, "1", 1 << 7)["hit"]["ownerName"], "return");
        let search = |query: &str| get("search", &format!("&q={query}&limit=1"));
        assert_eq!(
            search("U1%2FD%5B0%5D"),
            json!({"items":[{
            "name":"U1/D[0]", "ownerType":"instance_pin_port_shape", "shapeId":p["hit"]["shapeId"], "layerId":1, "bbox":pin
        }],"truncated":false})
        );
        assert_eq!(search("U1")["items"][0]["ownerType"], "instance_bbox");
        assert_eq!(search("ata%5B")["truncated"], true);
        assert_eq!(search("data"), json!({"items":[],"truncated":false}));
        assert_eq!(search("d%5B0%5D")["items"], json!([]));
        let mut net = get("net-shapes", "&net=Data%5B0%5D&limit=4");
        assert_eq!(net["bbox"], json!({"lx":160,"ly":220,"hx":510,"hy":510}));
        assert_eq!(net["truncated"], false);
        assert_eq!(net["shapes"].as_array().unwrap().len(), 4);
        assert_eq!(net["shapes"][0]["ownerType"], "net_wire_segment");
        assert_eq!(net["shapes"][2]["bbox"], cut);
        assert_eq!(net["shapes"][3]["bbox"], pin);
        if version == "v2" {
            assert_eq!(net["shapes"][1]["shapeId"], net["shapes"][2]["shapeId"]);
        }
        let limited = get("net-shapes", "&net=Data%5B0%5D&limit=1");
        assert_eq!(limited["bbox"], net["bbox"]);
        assert_eq!(limited["shapes"], json!([net["shapes"][0]]));
        assert_eq!(limited["truncated"], true);
        for part in net["shapes"].as_array_mut().unwrap() {
            part.as_object_mut().unwrap().remove("shapeId");
        }
        let macros = get("overlays", "&kind=macros");
        assert_eq!(macros["items"][0]["status"], "blockage");
        assert_eq!(
            macros["items"][1],
            json!({"name":"U1","master":"RAM","orient":"R90","status":"fixed","bbox":body})
        );
        let endpoints = sta(&server, &manifest);
        assert_eq!(
            endpoints["items"][0],
            json!({"endpoint":"U1/D[0]","pinBbox":pin,"instanceBbox":body})
        );
        results.push((meta, pngs, net, macros, endpoints));
    }
    let (a, b) = (&results[0], &results[1]);
    assert_eq!(a.0, b.0);
    assert!(a.1 == b.1, "paired PNGs differ");
    assert_eq!(a.2, b.2);
    assert_eq!(a.3, b.3);
    assert_eq!(a.4, b.4);
}

#[test]
fn v2_grids_draw_but_never_supply_a_hit_key() {
    let fixture = Fixture::new();
    paired(&fixture.root);
    fs::write(
        fixture.root.join("v2/grids.txt"),
        "track\t4\tx\t600\t20\t1\t3\tM1\n",
    )
    .unwrap();
    let server = HttpServer::start(&fixture.root);
    let args = "manifest=v2/geometry.manifest&vis=4096";
    let (_, image) = server.get(&format!("/internal/tiles/0/0/0.png?{args}&layer=1"), 200);
    decode_png(&image, (512, 512));
    let hit = server.json(
        &format!("/internal/hit-test?{args}&layers=1&x=600&y=450&tolerance=0"),
        200,
    );
    assert_eq!(hit, json!({"hit":null,"candidates":[],"truncated":false}));
}

const ROOT: &str = "/internal/tiles/0/0/0.png?manifest=geometry.manifest&layer=1";
const DETAIL: &str = "/internal/tiles/6/32/32.png?manifest=geometry.manifest&layer=1";

#[test]
fn ownerless_v1_is_visible_under_any_nonzero_mask() {
    let fixture = Fixture::new();
    ownerless_v1(&fixture.root);
    let server = HttpServer::start(&fixture.root);
    let meta = server.json("/internal/meta?manifest=geometry.manifest", 200);
    assert_eq!(meta["shapeCount"], 1);
    assert!(meta["categories"]
        .as_array()
        .unwrap()
        .iter()
        .all(|c| c["count"] == 0));
    let hit = |mask| {
        server.json(&format!("/internal/hit-test?manifest=geometry.manifest&layers=1&x=20&y=30&tolerance=0&vis={mask}"), 200)
    };
    assert_eq!(hit(0)["candidates"], json!([]));
    let result = hit(1 << 13);
    assert_eq!(result["hit"]["shapeId"], 1);
    assert_eq!(result["hit"]["ownerType"], Value::Null);
    decode_png(&server.get(&format!("{ROOT}&vis=1"), 200).1, (512, 512));
    let empty = server.get(&format!("{ROOT}&vis=0"), 200).1;
    assert!(rgba_pixels(&empty, (512, 512)).iter().all(|&v| v == 0));
}

#[test]
fn v2_large_wire_tiers() {
    let fixture = Fixture::new();
    wires(&fixture.root, 100_000, Distribution::Spread);
    let server = HttpServer::start(&fixture.root);
    let entry = server.0.snapshots.get("geometry.manifest").unwrap();
    let (headers, _) = server.get(ROOT, 200);
    if headers.contains("X-Ecc-Tile-Quality: preview") {
        assert!(headers.contains("Cache-Control: no-store"));
        assert_eq!(server.json("/health", 200)["cachedTiles"], 0);
    } else {
        assert!(entry.db.is_view_tiles_ready() && headers.contains("X-Ecc-Tile-Quality: lod"));
    }
    wait_for(|| entry.db.is_view_tiles_ready());
    let (headers, image) = server.get(ROOT, 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: lod"));
    assert!(headers.contains("X-Ecc-Layer-Ready: false"));
    decode_png(&image, (512, 512));
    let (headers, image) = server.get(DETAIL, 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: preview"));
    assert!(headers.contains("X-Ecc-Layer-Ready: false"));
    assert!(headers.contains("Cache-Control: no-store"));
    assert_eq!(server.json("/health", 200)["cachedTiles"], 1);
    decode_png(&image, (512, 512));
    wait_for(|| entry.is_layer_spatial_ready(1));
    let (headers, image) = server.get(DETAIL, 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: exact"));
    assert!(headers.contains("X-Ecc-Layer-Ready: true"));
    assert_eq!(server.json("/health", 200)["cachedTiles"], 2);
    decode_png(&image, (512, 512));
}

#[test]
fn v2_dense_wire_budget() {
    let fixture = Fixture::new();
    wires(&fixture.root, 121_000, Distribution::Dense);
    let server = HttpServer::start(&fixture.root);
    let entry = server.0.snapshots.get("geometry.manifest").unwrap();
    entry.db.prewarm_layer_spatial_index(1);
    for mask in [DEFAULT_VIS_MASK, 1 << 5] {
        let (headers, image) = server.get(&format!("{DETAIL}&vis={mask}"), 200);
        assert!(headers.contains("X-Ecc-Tile-Quality: preview"));
        assert!(headers.contains("Cache-Control: no-store"));
        assert!(headers.contains("X-Ecc-Layer-Ready: true"));
        assert_eq!(server.json("/health", 200)["cachedTiles"], 0);
        decode_png(&image, (512, 512));
    }
}

#[test]
fn v2_exhausted_canvas_is_not_cached_even_with_a_complete_prefix() {
    use chip_display::ColorTheme;
    use chip_viewer_tileserver::tile_engine::{TileAddress, TileEngine, TileQuality};
    let fixture = Fixture::new();
    // Far below either query limit, but many overlapping, large projected wires.
    wires(&fixture.root, 1024, Distribution::Dense);
    let server = HttpServer::start(&fixture.root);
    let (headers, _) = server.get(DETAIL, 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: preview"));
    assert!(headers.contains("Cache-Control: no-store"));
    let cache = fixture.root.join("cache");
    let engine = TileEngine::new(4 * 1024 * 1024, Some(&cache)).unwrap();
    let pool = &server.0.snapshots;
    let entry = pool.get("geometry.manifest").unwrap();
    let tile = engine
        .render(
            pool,
            &entry,
            ColorTheme::Foundry,
            1,
            TileAddress::new(6, 32, 32).unwrap(),
        )
        .unwrap();
    assert_eq!(tile.quality, TileQuality::Preview);
    assert!(tile.layer_ready);
    assert_eq!(engine.cached_tiles(), 0);
    assert_eq!(fs::read_dir(cache).unwrap().count(), 0);
}

#[test]
fn v2_explicit_mask_bypasses_lod() {
    let fixture = Fixture::new();
    wires(&fixture.root, 65_536, Distribution::Spread);
    let server = HttpServer::start(&fixture.root);
    let entry = server.0.snapshots.get("geometry.manifest").unwrap();
    wait_for(|| entry.db.is_view_tiles_ready());
    let (headers, image) = server.get(&format!("{ROOT}&vis={DEFAULT_VIS_MASK}"), 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: lod"));
    decode_png(&image, (512, 512));
    let (headers, image) = server.get(&format!("{ROOT}&vis=2"), 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: exact"));
    assert!(rgba_pixels(&image, (512, 512)).iter().all(|&v| v == 0));
    let (headers, _) = server.get(&format!("{ROOT}&vis=32"), 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: preview"));
    assert!(headers.contains("Cache-Control: no-store"));
}

#[test]
fn v2_sidecar_confinement() {
    let fixture = Fixture::new();
    let storage = fixture.root.join("storage");
    paired(&storage);
    let dir = storage.join("v2");
    let manifest = dir.join("geometry.manifest");
    let content = fs::read_to_string(&manifest).unwrap();
    let server = HttpServer::start(&storage);
    let url = "/internal/meta?manifest=v2/geometry.manifest";
    for key in [
        "wires",
        "masters_geom",
        "masters_rects",
        "vias_geom",
        "vias_rects",
        "instances",
        "via_instances",
        "grids",
    ] {
        let replaced = |value: &str| {
            content
                .lines()
                .map(|line| {
                    if line.starts_with(&format!("{key}=")) {
                        format!("{key}={value}")
                    } else {
                        line.to_owned()
                    }
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        fs::write(&manifest, replaced("../../outside.bin")).unwrap();
        server.get(url, 403);
        fs::write(&manifest, replaced("missing.bin")).unwrap();
        server.get(url, 404);
    }
    for extra in [
        "display.0000=../outside.gdisplay",
        "clock_tree_meta=../outside.bin\nclock_tree_schema_version=bad",
    ] {
        fs::write(&manifest, format!("{content}{extra}\n")).unwrap();
        server.get(url, 403);
    }
    #[cfg(unix)]
    {
        fs::write(&manifest, content).unwrap();
        let path = dir.join("wires.bin");
        let outside = fixture.root.join("wires.bin");
        fs::rename(&path, &outside).unwrap();
        std::os::unix::fs::symlink(outside, path).unwrap();
        server.get(url, 403);
    }
}
