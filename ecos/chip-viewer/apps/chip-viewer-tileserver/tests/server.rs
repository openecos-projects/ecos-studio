mod common;
#[path = "server/v2.rs"]
mod v2;

use chip_display::{ColorTheme, FillPattern};
use chip_render::geometry2d::{PaintCommand, PaintSink};
use chip_viewer_tileserver::{
    config::Config,
    http::App,
    raster::RgbaCanvas,
    snapshot_pool::SnapshotPool,
    tile_engine::{TileAddress, TileEngine, TileQuality, WorldBounds},
};
use common::{
    attach_clock_tree, attach_gdisplay_sidecars, dense_snapshot, snapshot, visibility_snapshot,
    Fixture,
};
use emath::{pos2, Rect};
use serde_json::{json, Value};
use std::{
    fs,
    io::Cursor,
    path::Path,
    sync::{Arc, Barrier},
    thread,
    time::{Duration, Instant},
};

fn decode_png(bytes: &[u8], dimensions: (u32, u32)) {
    assert!(rgba_pixels(bytes, dimensions)
        .chunks_exact(4)
        .any(|pixel| pixel[3] != 0));
}

fn rgba_pixels(bytes: &[u8], dimensions: (u32, u32)) -> Vec<u8> {
    let mut png = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
    let mut pixels = vec![0; png.output_buffer_size().unwrap()];
    let info = png.next_frame(&mut pixels).unwrap();
    assert_eq!((info.width, info.height), dimensions);
    assert_eq!(info.color_type, png::ColorType::Rgba);
    assert_eq!(info.bit_depth, png::BitDepth::Eight);
    pixels
}

#[test]
fn manifest_and_sidecars_are_confined() {
    let fixture = Fixture::new();
    let storage = fixture.root.join("storage");
    let outside = fixture.root.join("storage-other");
    snapshot(&storage, 16);
    snapshot(&outside, 16);
    let pool = SnapshotPool::new(&storage, 2, Duration::from_secs(60), 1).unwrap();
    assert!(pool.get("geometry.manifest").is_ok());
    for path in [
        "../storage-other/geometry.manifest",
        "x/../geometry.manifest",
        "/geometry.manifest",
        "foo\0/geometry.manifest",
    ] {
        assert_eq!(pool.resolve_manifest(path).unwrap_err().status, 403);
    }
    assert_eq!(pool.resolve_manifest("shapes.bin").unwrap_err().status, 400);
    assert_eq!(
        pool.resolve_manifest("missing/geometry.manifest")
            .unwrap_err()
            .status,
        404
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        symlink(&outside, storage.join("external")).unwrap();
        assert_eq!(
            pool.resolve_manifest("external/geometry.manifest")
                .unwrap_err()
                .status,
            403
        );
        let child = storage.join("child");
        snapshot(&child, 16);
        fs::remove_file(child.join("shapes.bin")).unwrap();
        symlink(outside.join("shapes.bin"), child.join("shapes.bin")).unwrap();
        assert_eq!(
            pool.get("child/geometry.manifest").err().unwrap().status,
            403
        );
        fs::write(
            child.join("geometry.manifest"),
            b"shapes=../../storage-other/shapes.bin",
        )
        .unwrap();
        assert_eq!(
            pool.get("child/geometry.manifest").err().unwrap().status,
            403
        );
    }
}

#[test]
fn concurrent_snapshot_opens_share_one_entry_and_lru_respects_idle_expiry() {
    let fixture = Fixture::new();
    for directory in ["a", "b", "c"] {
        snapshot(&fixture.root.join(directory), 16);
    }
    let pool = SnapshotPool::new(&fixture.root, 2, Duration::from_secs(60), 1).unwrap();
    let barrier = Barrier::new(6);
    let entries = thread::scope(|scope| {
        let handles: Vec<_> = (0..6)
            .map(|_| {
                scope.spawn(|| {
                    barrier.wait();
                    pool.get("a/geometry.manifest").unwrap()
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert!(entries.iter().all(|entry| Arc::ptr_eq(entry, &entries[0])));
    let b = pool.get("b/geometry.manifest").unwrap();
    let old_b = Arc::downgrade(&b);
    drop(b);
    let old_a = Arc::downgrade(&entries[0]);
    drop(entries);
    drop(pool.get("a/geometry.manifest").unwrap());
    drop(pool.get("c/geometry.manifest").unwrap());
    assert!(old_b.upgrade().is_none());
    assert!(old_a.upgrade().is_some());
    assert_eq!(pool.open_count(), 2);
    let immediate = SnapshotPool::new(&fixture.root, 2, Duration::ZERO, 1).unwrap();
    drop(immediate.get("a/geometry.manifest").unwrap());
    assert_eq!(immediate.open_count(), 0);
}

#[test]
fn paint_commands_clip_blend_and_encode_rgba() {
    let rect = Rect::from_min_max(pos2(-4.0, 3.0), pos2(18.0, 19.0));
    let rgba = [50, 100, 250, 192];
    for command in [
        PaintCommand::FillRect { rect, rgba },
        PaintCommand::FrameRect {
            rect,
            width: 2.0,
            rgba,
        },
        PaintCommand::Line {
            points: [pos2(-4.0, 0.0), pos2(22.0, 24.0)],
            width: 3.0,
            rgba,
        },
        PaintCommand::Disc {
            center: pos2(0.0, 8.0),
            radius: 4.0,
            rgba,
        },
    ] {
        let mut canvas = RgbaCanvas::new(24, 24);
        canvas.paint(command);
        assert!(!canvas.exhausted());
        decode_png(&canvas.encode_png().unwrap(), (24, 24));
    }
    for pattern in [
        FillPattern::Solid,
        FillPattern::SparseDots,
        FillPattern::DenseDots,
        FillPattern::DiagonalHatch,
        FillPattern::CrossHatch,
        FillPattern::HorizontalHatch,
        FillPattern::VerticalHatch,
        FillPattern::Grid,
        FillPattern::XMark,
        FillPattern::Hollow,
    ] {
        let mut canvas = RgbaCanvas::new(24, 24);
        canvas.paint(PaintCommand::PatternRect {
            rect,
            pattern,
            rgba,
        });
        if pattern == FillPattern::Hollow {
            assert!(canvas.pixels.iter().all(|&value| value == 0));
        } else {
            decode_png(&canvas.encode_png().unwrap(), (24, 24));
        }
    }
    let mut canvas = RgbaCanvas::new(2, 2);
    let rect = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
    for rgba in [[255, 0, 0, 128], [0, 0, 255, 128]] {
        canvas.paint(PaintCommand::FillRect { rect, rgba });
    }
    assert_eq!(&canvas.pixels[..4], &[85, 0, 170, 192]);
    assert!(canvas.pixels[4..].iter().all(|&value| value == 0));
}

fn verify_tile_tiers(count: u32) {
    let fixture = Fixture::new();
    snapshot(&fixture.root.join("design"), count);
    let pool = SnapshotPool::new(&fixture.root, 2, Duration::from_secs(60), 2).unwrap();
    let cache = fixture.root.join("cache");
    let engine = TileEngine::new(4 * 1024 * 1024, Some(&cache)).unwrap();
    let open_start = Instant::now();
    let entry = pool.get("design/geometry.manifest").unwrap();
    let open_time = open_start.elapsed();
    let root = TileAddress::new(0, 0, 0).unwrap();
    let detail = TileAddress::new(6, 32, 32).unwrap();
    let world = WorldBounds::from_snapshot(&entry);
    assert_eq!(world.tile(root).hy, world.hy);
    assert!(
        world.tile(TileAddress::new(1, 0, 0).unwrap()).hy
            > world.tile(TileAddress::new(1, 0, 1).unwrap()).hy
    );

    let start = Instant::now();
    let lod = engine
        .render(&pool, &entry, ColorTheme::Foundry, 1, root)
        .unwrap();
    let lod_time = start.elapsed();
    assert_eq!(lod.quality, TileQuality::Lod);
    assert!(!lod.layer_ready);
    decode_png(&lod.png, (512, 512));

    let start = Instant::now();
    let preview = engine
        .render(&pool, &entry, ColorTheme::Foundry, 1, detail)
        .unwrap();
    let preview_time = start.elapsed();
    assert_eq!(preview.quality, TileQuality::Preview);
    assert!(!preview.layer_ready);
    assert_eq!(engine.cached_tiles(), 1);
    decode_png(&preview.png, (512, 512));

    let start = Instant::now();
    while !entry.is_layer_spatial_ready(1) {
        assert!(
            start.elapsed() < Duration::from_secs(15),
            "spatial prewarm timed out"
        );
        thread::sleep(Duration::from_millis(1));
    }
    let wait = start.elapsed();
    let start = Instant::now();
    let exact = engine
        .render(&pool, &entry, ColorTheme::Foundry, 1, detail)
        .unwrap();
    let exact_time = start.elapsed();
    assert_eq!(exact.quality, TileQuality::Exact);
    assert!(exact.layer_ready);
    decode_png(&exact.png, (512, 512));
    assert_eq!(engine.cached_tiles(), 2);
    drop(engine);
    let restarted = TileEngine::new(4 * 1024 * 1024, Some(&cache)).unwrap();
    assert_eq!(restarted.cached_tiles(), 0);
    let persisted = restarted
        .render(&pool, &entry, ColorTheme::Foundry, 1, detail)
        .unwrap();
    assert_eq!(persisted.png, exact.png);
    assert_eq!(persisted.quality, TileQuality::Exact);
    assert_eq!(restarted.cached_tiles(), 1);

    println!("{count} shapes | open {open_time:.2?} | LOD {lod_time:.2?} | cold preview {preview_time:.2?} | remaining index wait {wait:.2?} | warm exact {exact_time:.2?}");
}

#[test]
fn cold_large_layer_returns_preview_then_exact() {
    verify_tile_tiers(100_000);
}

#[test]
fn even_a_warm_layer_returns_an_uncached_preview_when_the_query_budget_is_exhausted() {
    let fixture = Fixture::new();
    dense_snapshot(&fixture.root, 121_000);
    let pool = SnapshotPool::new(&fixture.root, 2, Duration::from_secs(60), 1).unwrap();
    let entry = pool.get("geometry.manifest").unwrap();
    let engine = TileEngine::new(1024 * 1024, None).unwrap();
    pool.trigger_layer_spatial_prewarm(&entry, 1);
    let start = Instant::now();
    while !entry.is_layer_spatial_ready(1) {
        assert!(
            start.elapsed() < Duration::from_secs(15),
            "dense spatial prewarm timed out"
        );
        thread::sleep(Duration::from_millis(1));
    }
    let tile = engine
        .render(
            &pool,
            &entry,
            ColorTheme::Foundry,
            1,
            TileAddress::new(6, 32, 32).unwrap(),
        )
        .unwrap();
    assert_eq!(tile.quality, TileQuality::Preview);
    assert!(tile.layer_ready);
    assert_eq!(engine.cached_tiles(), 0);
    decode_png(&tile.png, (512, 512));
}

#[test]
#[ignore = "writes a synthetic million-shape snapshot; run in release for latency measurements"]
fn million_shape_benchmark() {
    verify_tile_tiers(1_000_000);
}

#[test]
fn tiles_and_hit_tests_respect_shape_visibility_and_owner_styles() {
    let fixture = Fixture::new();
    visibility_snapshot(&fixture.root);
    let server = HttpServer::start(&fixture.root);
    let manifest = "manifest=geometry.manifest";
    let tile = |z, layer| {
        let (headers, image) = server.get(
            &format!("/internal/tiles/{z}/0/0.png?{manifest}&layer={layer}"),
            200,
        );
        assert!(headers.contains("X-Ecc-Tile-Quality: exact"));
        rgba_pixels(&image, (512, 512))
    };
    let has_ink = |pixels: &[u8]| pixels.chunks_exact(4).any(|pixel| pixel[3] != 0);
    let center = (256 * 512 + 256) * 4;
    let edge = (256 * 512 + 6) * 4;

    let meta = server.json(&format!("/internal/meta?{manifest}"), 200);
    assert_eq!(meta["shapeCount"], 6, "deleted rows do not count");
    let layout = &meta["layers"][0];
    assert_eq!(layout["layerId"], 0);
    assert_eq!(layout["name"], "Layout (Die / Cells)");
    assert_eq!(layout["role"], "layout");
    let die = tile(0, 0);
    assert_eq!(die[center + 3], 0, "die interior");
    assert_eq!(&die[edge..edge + 4], &[148, 148, 148, 128], "die outline");

    for z in [0, 2] {
        assert!(!has_ink(&tile(z, 1)), "grid is hidden at z={z}");
    }
    for layer in [2, 3] {
        for z in [0, 1] {
            assert!(!has_ink(&tile(z, layer)), "context layer {layer} at z={z}");
        }
        assert!(has_ink(&tile(2, layer)), "context layer {layer} at z=2");
    }
    let masked = |z, layer, mask| {
        let (_, image) = server.get(
            &format!("/internal/tiles/{z}/0/0.png?{manifest}&layer={layer}&vis={mask}"),
            200,
        );
        rgba_pixels(&image, (512, 512))
    };
    assert!(!has_ink(&masked(
        2,
        2,
        chip_viewer_tileserver::visibility::DEFAULT_VIS_MASK
    )));
    assert!(
        has_ink(&masked(0, 2, 1 << 11)),
        "explicit rows at overview zoom"
    );
    assert!(
        has_ink(&masked(0, 1, 1 << 12)),
        "explicit tracks at overview zoom"
    );
    let wiring = tile(0, 4);
    assert!(has_ink(&wiring), "live net wire is visible");
    for row in wiring.chunks_exact(512 * 4).skip(220).take(72) {
        assert!(!has_ink(&row[220 * 4..292 * 4]), "deleted shape is hidden");
    }

    let hit = |x, y, layers| {
        server.json(
            &format!("/internal/hit-test?{manifest}&x={x}&y={y}&tolerance=0&layers={layers}"),
            200,
        )
    };
    assert_eq!(hit(100_000, 870_000, "1")["candidates"], json!([]));
    let grid_and_wire = hit(100_000, 870_000, "1,4");
    assert_eq!(grid_and_wire["candidates"].as_array().unwrap().len(), 1);
    assert_eq!(grid_and_wire["hit"]["ownerType"], "net_wire_segment");
    assert_eq!(hit(500_000, 500_000, "4")["candidates"], json!([]));
}

struct HttpServer(App);

impl HttpServer {
    fn start(storage_root: &Path) -> Self {
        Self(
            App::new(&Config {
                bind: "127.0.0.1:0".parse().unwrap(),
                storage_root: storage_root.to_path_buf(),
                tile_cache_dir: None,
                tile_cache_max_bytes: 1024 * 1024,
                max_open_snapshots: 2,
                snapshot_idle_ttl: Duration::from_secs(60),
                http_workers: 2,
                index_workers: 1,
            })
            .unwrap(),
        )
    }

    fn request(&self, request: &str, status: u16) -> (String, Vec<u8>) {
        let mut response = Vec::new();
        self.0
            .handle_http(request.as_bytes(), &mut response)
            .unwrap();
        let split = response
            .windows(4)
            .position(|part| part == b"\r\n\r\n")
            .unwrap();
        let headers = String::from_utf8(response[..split].to_vec()).unwrap();
        assert!(
            headers.starts_with(&format!("HTTP/1.1 {status} ")),
            "{headers}"
        );
        assert!(headers.contains("Connection: close"));
        let body = response[split + 4..].to_vec();
        assert!(headers.contains(&format!("Content-Length: {}", body.len())));
        (headers, body)
    }

    fn get(&self, target: &str, status: u16) -> (String, Vec<u8>) {
        self.request(
            &format!("GET {target} HTTP/1.1\r\nHost: localhost\r\n\r\n"),
            status,
        )
    }

    fn json(&self, target: &str, status: u16) -> Value {
        serde_json::from_slice(&self.get(target, status).1).unwrap()
    }
}

#[test]
fn native_gdisplay_sidecars_preserve_lazy_overlays() {
    let fixture = Fixture::new();
    let design = fixture.root.join("design space");
    snapshot(&design, 100);
    attach_clock_tree(&design);
    attach_gdisplay_sidecars(&design);
    let server = HttpServer::start(&fixture.root);
    let manifest = "manifest=design+space%2Fgeometry.manifest";

    let meta = server.json(&format!("/internal/meta?{manifest}"), 200);
    assert_eq!(meta["designName"], "fixture");
    assert_eq!(meta["dbuPerMicron"], 1000);
    assert_eq!(meta["shapeCount"], 103);
    assert_eq!(meta["hasDrc"], true);
    assert_eq!(meta["hasClockTree"], true);
    let (_, image) = server.get(
        &format!("/internal/tiles/0/0/0.png?{manifest}&layer=1"),
        200,
    );
    decode_png(&image, (512, 512));

    let entry = server
        .0
        .snapshots
        .get("design space/geometry.manifest")
        .unwrap();
    assert_eq!(entry.db.connectivity_metadata()[0].pin_name, "IN");
    assert_eq!(entry.db.net_metadata()[0].name, "signal_a");
    assert_eq!(entry.db.bus_metadata()[0].name, "data");
    assert_eq!(entry.db.group_metadata()[0].name, "cluster");
    let original = entry.db.snapshot().manifest();
    let design = design.canonicalize().unwrap();
    assert_eq!(original.path, design.join("geometry.manifest"));
    assert_eq!(original.drc, Some(design.join("drc.json")));
    assert_eq!(original.clock_tree_meta, Some(design.join("ct-meta.bin")));
    assert_eq!(meta["categories"][3]["count"], 100);
    let search = server.json(&format!("/internal/search?{manifest}&q=IN"), 200);
    assert_eq!(search["items"][0]["name"], "IN");
    let body = json!({"manifest":"design space/geometry.manifest","endpoints":["IN","u_macro/A"]})
        .to_string();
    let (_, contents) = server.request(&format!("POST /internal/overlays/sta-endpoints HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()), 200);
    let sta: Value = serde_json::from_slice(&contents).unwrap();
    assert_eq!(sta["items"][0]["pinBbox"]["lx"], 25);
    assert_eq!(sta["items"][1]["instanceBbox"]["hx"], 500);
    let drc = server.json(&format!("/internal/overlays?{manifest}&kind=drc"), 200);
    assert_eq!(drc["items"][0]["message"], "too close");
    let clock = server.json(
        &format!("/internal/overlays?{manifest}&kind=clock_tree"),
        200,
    );
    assert_eq!(clock["nodes"][1]["position"]["x"], 200);
    assert_eq!(clock["edges"][0]["net"], "clk");
}

#[test]
fn gdisplay_rejects_wrong_kind_even_with_a_text_sibling() {
    let fixture = Fixture::new();
    snapshot(&fixture.root, 16);
    attach_gdisplay_sidecars(&fixture.root);
    let epoch = fixture.root.join("epochs/epoch-1");
    fs::copy(
        epoch.join("geometry.buses.gdisplay"),
        epoch.join("geometry.nets.gdisplay"),
    )
    .unwrap();
    fs::write(epoch.join("geometry.nets.txt"), "signal_a\tsignal\n").unwrap();
    HttpServer::start(&fixture.root).get("/internal/meta?manifest=geometry.manifest", 422);
}

#[test]
fn duplicate_manifest_keys_are_rejected() {
    let fixture = Fixture::new();
    snapshot(&fixture.root, 16);
    attach_gdisplay_sidecars(&fixture.root);
    let manifest = fixture.root.join("geometry.manifest");
    let content = fs::read_to_string(&manifest).unwrap();
    fs::write(&manifest, format!("nets=missing.gdisplay\n{content}")).unwrap();
    HttpServer::start(&fixture.root).get("/internal/meta?manifest=geometry.manifest", 422);
}

#[cfg(unix)]
#[test]
fn gdisplay_symlink_outside_storage_is_forbidden() {
    let fixture = Fixture::new();
    let storage = fixture.root.join("storage");
    snapshot(&storage, 16);
    attach_gdisplay_sidecars(&storage);
    let outside = fixture.root.join("outside.gdisplay");
    let path = storage.join("epochs/epoch-1/geometry.nets.gdisplay");
    fs::rename(&path, &outside).unwrap();
    std::os::unix::fs::symlink(outside, path).unwrap();
    HttpServer::start(&storage).get("/internal/meta?manifest=geometry.manifest", 403);
}

#[test]
fn manifest_size_limit_is_inclusive() {
    let fixture = Fixture::new();
    snapshot(&fixture.root, 16);
    let path = fixture.root.join("geometry.manifest");
    let mut bytes = fs::read(&path).unwrap();
    bytes.resize(256 * 1024, b' ');
    fs::write(&path, &bytes).unwrap();
    let server = HttpServer::start(&fixture.root);
    server.get("/internal/meta?manifest=geometry.manifest", 200);
    bytes.push(b' ');
    fs::write(path, bytes).unwrap();
    server.get("/internal/meta?manifest=geometry.manifest", 400);
}

#[test]
fn routes_and_http_validation_use_the_production_codec() {
    let fixture = Fixture::new();
    snapshot(&fixture.root.join("design space"), 100);
    attach_clock_tree(&fixture.root.join("design space"));
    fs::write(fixture.root.join("geometry.manifest"), "shapes=missing.bin").unwrap();
    let server = HttpServer::start(&fixture.root);
    assert_eq!(
        server.json("/health", 200),
        json!({"status":"ok","openSnapshots":0,"cachedTiles":0})
    );
    let manifest = "manifest=design+space%2Fgeometry.manifest";
    let meta = server.json(&format!("/internal/meta?{manifest}&theme=classic"), 200);
    assert_eq!(meta["designName"], "fixture");
    assert_eq!(meta["tileSize"], 512);
    assert_eq!(meta["layers"].as_array().unwrap().len(), 4);
    let (headers, image) = server.get(
        &format!("/internal/tiles/0/0/0.png?{manifest}&layer=1"),
        200,
    );
    assert!(headers.contains("Content-Type: image/png"));
    assert!(headers.contains("X-Ecc-Tile-Quality: exact"));
    assert!(headers.contains("X-Ecc-Layer-Ready: true"));
    decode_png(&image, (512, 512));
    let hit = server.json(
        &format!("/internal/hit-test?{manifest}&x=40&y=45&tolerance=25&layers=1,3,4"),
        200,
    );
    assert_eq!(hit["hit"]["ownerName"], "IN");
    let search = server.json(
        &format!("/internal/search?{manifest}&q=signal&limit=2"),
        200,
    );
    assert_eq!(search["items"].as_array().unwrap().len(), 2);
    assert_eq!(search["items"][0]["name"], "signal_a");
    assert_eq!(search["truncated"], true);
    assert_eq!(
        server.json(&format!("/internal/search?{manifest}&q=IN&limit=1"), 200)["items"][0]["name"],
        "IN"
    );
    let drc = server.json(&format!("/internal/overlays?{manifest}&kind=drc"), 200);
    assert_eq!(drc["items"][0]["message"], "too close");
    let macros = server.json(&format!("/internal/overlays?{manifest}&kind=macros"), 200);
    assert_eq!(macros["items"][0]["name"], "u_macro");
    assert_eq!(macros["items"][0]["orient"], "R90");
    let clock = server.json(
        &format!("/internal/overlays?{manifest}&kind=clock_tree"),
        200,
    );
    assert_eq!(meta["hasClockTree"], true);
    assert_eq!(clock["nodes"][1]["position"]["x"], 200);
    assert_eq!(clock["edges"][0]["net"], "clk");
    assert_eq!(clock["summary"]["nodeCount"], 3);
    assert_eq!(clock["summary"]["edgeCount"], 2);
    assert_eq!(clock["nodes"][0]["arrivalNs"], Value::Null);
    assert_eq!(clock["nodes"][1]["arrivalNs"], 1.25);
    assert_eq!(clock["summary"]["maxArrivalNs"], 1.5);
    assert_eq!(clock["summary"]["skewNs"], 0.25);
    assert_eq!(clock["summary"]["minBuffers"], 0);
    assert_eq!(clock["nodes"][1]["name"], "clk");
    assert_eq!(clock["nodes"][1]["depth"], 1);
    assert_eq!(clock["nodes"][1]["parentId"], 0);
    assert_eq!(clock["nodes"][0]["parentId"], Value::Null);
    assert_eq!(
        clock["clocks"],
        json!([{
            "id": 0, "name": "clk", "nodeCount": 3, "sinkCount": 2, "validSinkCount": 2,
            "minArrivalNs": 1.25, "maxArrivalNs": 1.5, "skewNs": 0.25, "minBuffers": 0, "maxBuffers": 0
        }])
    );
    let body = json!({"manifest":"design space/geometry.manifest","endpoints":["IN","u_macro/A"]})
        .to_string();
    let (_, contents) = server.request(&format!("POST /internal/overlays/sta-endpoints HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()), 200);
    let sta: Value = serde_json::from_slice(&contents).unwrap();
    assert_eq!(sta["items"][0]["pinBbox"]["lx"], 25);
    assert_eq!(sta["items"][1]["instanceBbox"]["hx"], 500);

    for (path, status) in [
        (
            format!("/internal/tiles/21/0/0.png?{manifest}&layer=1"),
            400,
        ),
        (format!("/internal/tiles/1/2/0.png?{manifest}&layer=1"), 400),
        (format!("/internal/tiles/1/0/2.png?{manifest}&layer=1"), 400),
        (
            format!("/internal/tiles/0/0/0.png?{manifest}&layer=65536"),
            400,
        ),
        (
            format!("/internal/tiles/0/0/0.png?{manifest}&layer=65535"),
            404,
        ),
        (format!("/internal/meta?{manifest}&theme=unknown"), 400),
        (
            format!("/internal/meta?{manifest}&theme=classic&theme=vivid"),
            400,
        ),
        (format!("/internal/meta?{manifest}&unexpected=true"), 400),
        (format!("/internal/search?{manifest}&q=a&limit=0"), 400),
        (format!("/internal/search?{manifest}&q=a&limit=101"), 400),
        (
            format!("/internal/hit-test?{manifest}&x=0&y=0&tolerance=-1&layers=1"),
            400,
        ),
        (
            format!("/internal/hit-test?{manifest}&x=0&y=0&tolerance=1000001&layers=1"),
            400,
        ),
        (
            "/internal/meta?manifest=%2e%2e%2fgeometry.manifest".into(),
            403,
        ),
        ("/internal/meta?manifest=%00geometry.manifest".into(), 400),
        ("/internal/meta?manifest=%ZZgeometry.manifest".into(), 400),
        ("/internal/meta?manifest=geometry.manifest".into(), 404),
        ("/internal/unknown".into(), 404),
    ] {
        let error = server.json(&path, status);
        let message = error["error"].as_str().unwrap();
        assert!(!message.contains(fixture.root.to_str().unwrap()));
        assert!(!message.contains("missing.bin"));
    }

    let (head, _) = server.get("/internal/overlays/sta-endpoints", 405);
    assert!(head.contains("Allow: POST"));
    server.request("GET /health HTTP/1.1\r\n\r\n", 400);
    server.request("POST /internal/overlays/sta-endpoints HTTP/1.1\r\nHost: local\r\nTransfer-Encoding: chunked\r\nContent-Length: 0\r\n\r\n", 400);
    server.request(
        "GET /health HTTP/1.1\r\nHost: local\r\nContent-Length: 0\r\nContent-Length: 0\r\n\r\n",
        400,
    );
    server.request("POST /internal/overlays/sta-endpoints HTTP/1.1\r\nHost: local\r\nContent-Length: 9999999\r\n\r\n", 413);
    server.request(
        &format!(
            "GET /health HTTP/1.1\r\nHost: localhost\r\nX-Fill: {}\r\n\r\n",
            "a".repeat(18_000)
        ),
        431,
    );
    assert_eq!(server.json("/health", 200)["openSnapshots"], 1);
}

#[test]
fn explicit_visibility_masks_filter_tiles_and_hits_with_stable_metadata() {
    let fixture = Fixture::new();
    snapshot(&fixture.root, 100);
    let server = HttpServer::start(&fixture.root);
    let manifest = "manifest=geometry.manifest";
    let meta = server.json(&format!("/internal/meta?{manifest}"), 200);
    assert_eq!(meta["defaultVisibilityMask"], 0x187ff);
    let categories = meta["categories"].as_array().unwrap();
    let ids = [
        "instance_macro",
        "instance_stdcell",
        "instance_filler",
        "net_signal",
        "net_clock",
        "net_other",
        "pdn_power",
        "pdn_ground",
        "halo",
        "vias",
        "io_pins",
        "rows",
        "tracks",
        "gcells",
        "obstructions",
        "boundaries",
        "fill",
        "regions",
    ];
    let groups = ["instances", "nets", "pdn", "other"];
    let labels = [
        "Macro",
        "StdCell",
        "Filler",
        "Signal Nets",
        "Clock Nets",
        "Other Nets",
        "Power",
        "Ground",
        "Halo",
        "Vias",
        "IO Pins",
        "Rows",
        "Tracks",
        "GCells",
        "Obstructions",
        "Die / Core",
        "Fill",
        "Regions / Slots",
    ];
    let counts = [0, 1, 0, 0, 0, 100, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0];
    assert_eq!(chip_viewer_tileserver::visibility::ALL_VIS_MASK, 0x3ffff);
    assert_eq!(categories.len(), ids.len());
    for (bit, category) in categories.iter().enumerate() {
        let group = match bit {
            0..=2 => groups[0],
            3..=5 => groups[1],
            6..=7 => groups[2],
            _ => groups[3],
        };
        assert_eq!(
            category,
            &json!({"id":ids[bit], "bit":bit, "group":group, "label":labels[bit],
            "count":counts[bit], "defaultVisible":0x187ff & (1 << bit) != 0})
        );
    }
    let tile = |layer, vis| {
        server
            .get(
                &format!("/internal/tiles/0/0/0.png?{manifest}&layer={layer}&vis={vis}"),
                200,
            )
            .1
    };
    let instances = 0b111;
    let nets = 0b111 << 3;
    let boundaries = 1 << 15;
    assert_ne!(tile(3, instances), tile(3, nets));
    assert_ne!(tile(1, nets), tile(1, boundaries));
    assert_ne!(tile(2, boundaries), tile(2, instances));
    assert_eq!(tile(1, nets), tile(1, nets | (1 << 18)));
    for vis in ["-1", "1.5", "foo", "", "4294967296"] {
        server.get(
            &format!("/internal/tiles/0/0/0.png?{manifest}&layer=1&vis={vis}"),
            400,
        );
    }

    let hit = |vis| {
        server.json(
            &format!(
                "/internal/hit-test?{manifest}&x=40&y=45&tolerance=0&layers=1,2,3,4&vis={vis}"
            ),
            200,
        )
    };
    assert_eq!(hit(instances)["hit"]["ownerName"], "u_macro");
    assert_eq!(hit(nets)["hit"]["ownerName"], "signal_a");
    assert_eq!(hit(boundaries)["hit"]["ownerType"], "die");
    assert_eq!(hit(0)["candidates"], json!([]));
}

#[test]
fn explicit_mask_bypasses_category_blind_lod() {
    let fixture = Fixture::new();
    snapshot(&fixture.root, 65_536);
    let server = HttpServer::start(&fixture.root);
    let route = "/internal/tiles/0/0/0.png?manifest=geometry.manifest&layer=1";
    let (headers, image) = server.get(&format!("{route}&vis=100351"), 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: lod"));
    assert!(rgba_pixels(&image, (512, 512))
        .iter()
        .any(|&byte| byte != 0));
    let (headers, image) = server.get(&format!("{route}&vis=2"), 200);
    assert!(headers.contains("X-Ecc-Tile-Quality: exact"));
    assert!(rgba_pixels(&image, (512, 512))
        .iter()
        .all(|&byte| byte == 0));
}

#[test]
fn whole_net_shapes_include_connected_pins_and_bounds_beyond_the_limit() {
    let fixture = Fixture::new();
    snapshot(&fixture.root, 100);
    attach_gdisplay_sidecars(&fixture.root);
    let server = HttpServer::start(&fixture.root);
    let route = "/internal/net-shapes?manifest=geometry.manifest";
    let result = server.json(&format!("{route}&net=signal_a"), 200);
    assert_eq!(result["net"], "signal_a");
    assert_eq!(result["shapes"].as_array().unwrap().len(), 101);
    assert_eq!(result["shapes"][0]["ownerType"], "net_wire_segment");
    assert_eq!(result["shapes"][100]["ownerType"], "io_pin_port_shape");
    assert_eq!(
        result["bbox"],
        json!({"lx": 0, "ly": 0, "hx": 18852, "hy": 18782})
    );
    assert_eq!(result["truncated"], false);
    let limited = server.json(&format!("{route}&net=signal_a&limit=1"), 200);
    assert_eq!(limited["shapes"], json!([result["shapes"][0]]));
    assert_eq!(limited["bbox"], result["bbox"]);
    assert_eq!(limited["truncated"], true);
    assert_eq!(
        server.json(&format!("{route}&net=missing"), 200),
        json!({"net": "missing", "bbox": null, "shapes": [], "truncated": false})
    );
    server.get(&format!("{route}&net=signal_a&limit=2001"), 400);
    server.get(&format!("{route}&net="), 400);
}
