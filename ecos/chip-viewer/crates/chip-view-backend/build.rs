use std::{env, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=src/bridge.rs");
    println!("cargo:rerun-if-changed=src/clock_topology.rs");
    println!("cargo:rerun-if-changed=cpp/clock_topology.h");
    println!("cargo:rerun-if-changed=cpp/clock_topology.cpp");
    println!("cargo:rerun-if-changed=src/ir_drop.rs");
    println!("cargo:rerun-if-changed=cpp/ir_drop.h");
    println!("cargo:rerun-if-changed=cpp/ir_drop.cpp");
    println!("cargo:rerun-if-changed=src/lvs.rs");
    println!("cargo:rerun-if-changed=src/map_grid.rs");
    println!("cargo:rerun-if-changed=src/macro_plan.rs");
    println!("cargo:rerun-if-changed=cpp/macro_plan.h");
    println!("cargo:rerun-if-changed=cpp/macro_plan.cpp");
    println!("cargo:rerun-if-changed=cpp/macro_staging_manifest.h");
    println!("cargo:rerun-if-changed=cpp/macro_staging_manifest.cpp");
    println!("cargo:rerun-if-changed=cpp/map_grid.h");
    println!("cargo:rerun-if-changed=cpp/map_grid.cpp");
    println!("cargo:rerun-if-changed=src/timing_report.rs");
    println!("cargo:rerun-if-changed=src/timing_route.rs");
    println!("cargo:rerun-if-changed=cpp/timing_route.h");
    println!("cargo:rerun-if-changed=cpp/timing_route.cpp");
    println!("cargo:rerun-if-changed=cpp/timing_report.h");
    println!("cargo:rerun-if-changed=cpp/timing_report.cpp");
    println!("cargo:rerun-if-changed=cpp/lvs.h");
    println!("cargo:rerun-if-changed=cpp/lvs.cpp");
    println!("cargo:rerun-if-changed=src/findings.rs");
    println!("cargo:rerun-if-changed=cpp/findings.h");
    println!("cargo:rerun-if-changed=cpp/findings.cpp");
    println!("cargo:rerun-if-changed=cpp/chip_view_backend.h");
    println!("cargo:rerun-if-changed=cpp/viewport_query_cache.h");
    println!("cargo:rerun-if-changed=cpp/overview_disk_cache.h");
    println!("cargo:rerun-if-changed=cpp/chip_view_backend.cpp");
    println!("cargo:rerun-if-changed=cpp/ThumbnailRenderer.cpp");
    println!("cargo:rerun-if-changed=cpp/ThumbnailRenderer.h");
    println!("cargo:rerun-if-changed=cpp/pin_projection.h");
    println!("cargo:rerun-if-changed=cpp/pin_projection.cpp");
    println!("cargo:rerun-if-changed=cpp/floorplan_projection.h");
    println!("cargo:rerun-if-changed=cpp/floorplan_projection.cpp");
    println!("cargo:rerun-if-changed=cpp/def_floorplan_projection.h");
    println!("cargo:rerun-if-changed=cpp/def_floorplan_projection.cpp");
    println!("cargo:rerun-if-changed=cpp/geometry_projection.h");
    println!("cargo:rerun-if-changed=cpp/DesignGeometrySpatialIndex.h");
    println!("cargo:rerun-if-changed=cpp/DesignGeometrySpatialIndex.cpp");
    println!("cargo:rerun-if-changed=cpp/geometry_projection.cpp");
    println!("cargo:rerun-if-changed=cpp/geometry_hit_test.cpp");
    println!("cargo:rerun-if-changed=src/replay_drc.rs");
    println!("cargo:rerun-if-changed=src/replay_frames.rs");
    println!("cargo:rerun-if-changed=src/replay_analysis.rs");
    println!("cargo:rerun-if-changed=cpp/replay_analysis.h");
    println!("cargo:rerun-if-changed=cpp/replay_analysis.cpp");
    println!("cargo:rerun-if-changed=src/replay_spatial.rs");
    println!("cargo:rerun-if-changed=src/replay_lod.rs");
    println!("cargo:rerun-if-changed=cpp/replay_lod.h");
    println!("cargo:rerun-if-changed=cpp/replay_lod.cpp");
    println!("cargo:rerun-if-changed=src/replay_route.rs");
    println!("cargo:rerun-if-changed=cpp/replay_route.h");
    println!("cargo:rerun-if-changed=cpp/replay_route.cpp");
    println!("cargo:rerun-if-changed=cpp/replay_spatial.h");
    println!("cargo:rerun-if-changed=cpp/replay_spatial.cpp");
    println!("cargo:rerun-if-changed=cpp/replay_frames.h");
    println!("cargo:rerun-if-changed=cpp/replay_frames.cpp");
    println!("cargo:rerun-if-changed=cpp/replay_drc.h");
    println!("cargo:rerun-if-changed=cpp/replay_drc.cpp");
    println!("cargo:rerun-if-changed=src/replay_legacy.rs");
    println!("cargo:rerun-if-changed=cpp/replay_legacy.h");
    println!("cargo:rerun-if-changed=cpp/replay_legacy_schema.h");
    println!("cargo:rerun-if-changed=cpp/replay_legacy_io.h");
    println!("cargo:rerun-if-changed=cpp/replay_legacy.cpp");
    println!("cargo:rerun-if-changed=cpp/replay_scene.h");
    println!("cargo:rerun-if-changed=cpp/bus_catalog.h");
    println!("cargo:rerun-if-changed=cpp/bus_catalog.cpp");
    println!("cargo:rerun-if-changed=cpp/bus_search.h");
    println!("cargo:rerun-if-changed=cpp/bus_search.cpp");
    println!("cargo:rerun-if-changed=cpp/bus_metadata.cpp");
    println!("cargo:rerun-if-env-changed=ECCDB_SOURCE_DIR");
    println!("cargo:rerun-if-env-changed=ECCDB_BUILD_DIR");
    println!("cargo:rerun-if-env-changed=BOOST_INCLUDEDIR");

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let eccdb_source = env::var_os("ECCDB_SOURCE_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            manifest_dir
                .join("../../../../../ecc-tools/src/database/eccdb")
                .canonicalize()
                .ok()
        })
        .or_else(|| {
            manifest_dir
                .join("../../../../ecc/chipcompiler/thirdparty/ecc-tools/src/database/eccdb")
                .canonicalize()
                .ok()
        })
        .expect("set ECCDB_SOURCE_DIR to the ecc-tools/src/database/eccdb directory");
    let eccdb_build = env::var_os("ECCDB_BUILD_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            eccdb_source
                .parent()?
                .parent()?
                .parent()?
                .join("build/eccdb-core")
                .canonicalize()
                .ok()
        })
        .expect("set ECCDB_BUILD_DIR to the ECCDB CMake build directory");
    let library = eccdb_build.join("libeccdb_core.so");
    assert!(
        library.is_file(),
        "ECCDB shared library not found at {}. Build eccdb_core first or set ECCDB_BUILD_DIR.",
        library.display()
    );
    println!("cargo:rerun-if-changed={}", library.display());
    for directory in ["storage", "index", "service", "io"] {
        println!(
            "cargo:rerun-if-changed={}",
            eccdb_source.join(directory).display()
        );
    }
    // Replay capture is an ECC flow library, independent of the ECCDB core.
    let replay = eccdb_source.join("../../replay");
    let replay_geometry = replay.join("ReplayGeometry.cpp");
    for path in [
        &replay_geometry,
        &replay.join("ReplayCapture.h"),
        &replay.join("ReplayShapeKey.h"),
    ] {
        println!("cargo:rerun-if-changed={}", path.display());
    }

    let mut backend = cxx_build::bridges([
        "src/bridge.rs",
        "src/clock_topology.rs",
        "src/ir_drop.rs",
        "src/replay_drc.rs",
        "src/replay_frames.rs",
        "src/replay_analysis.rs",
        "src/replay_spatial.rs",
        "src/replay_lod.rs",
        "src/replay_route.rs",
        "src/replay_legacy.rs",
        "src/findings.rs",
        "src/lvs.rs",
        "src/map_grid.rs",
        "src/macro_plan.rs",
        "src/timing_report.rs",
        "src/timing_route.rs",
    ]);
    if let Some(boost) = env::var_os("BOOST_INCLUDEDIR") {
        backend.include(boost);
    }
    backend
        .file("cpp/chip_view_backend.cpp")
        .file("cpp/ThumbnailRenderer.cpp")
        .file("cpp/pin_projection.cpp")
        .file("cpp/floorplan_projection.cpp")
        .file("cpp/def_floorplan_projection.cpp")
        .file("cpp/geometry_projection.cpp")
        .file("cpp/DesignGeometrySpatialIndex.cpp")
        .file("cpp/geometry_hit_test.cpp")
        .file("cpp/clock_topology.cpp")
        .file("cpp/findings.cpp")
        .file("cpp/ir_drop.cpp")
        .file("cpp/lvs.cpp")
        .file("cpp/map_grid.cpp")
        .file("cpp/macro_plan.cpp")
        .file("cpp/macro_staging_manifest.cpp")
        .file("cpp/timing_report.cpp")
        .file("cpp/timing_route.cpp")
        .file("cpp/replay_drc.cpp")
        .file("cpp/replay_frames.cpp")
        .file("cpp/replay_analysis.cpp")
        .file("cpp/replay_spatial.cpp")
        .file("cpp/replay_lod.cpp")
        .file("cpp/replay_route.cpp")
        .file("cpp/replay_legacy.cpp")
        .file("cpp/bus_catalog.cpp")
        .file("cpp/bus_search.cpp")
        .file("cpp/bus_metadata.cpp")
        .file(replay_geometry)
        .include("cpp")
        .include(&eccdb_source)
        .include(replay)
        .include(eccdb_source.join("storage"))
        .include(eccdb_source.join("service"))
        .include(eccdb_source.join("io"))
        .include(eccdb_source.join("../../third_party/entt"))
        .include(eccdb_source.join("../../third_party/json"))
        .flag_if_supported("-std=c++20")
        .warnings(true)
        .compile("chip_view_backend");

    println!("cargo:rustc-link-search=native={}", eccdb_build.display());
    println!("cargo:rustc-link-lib=dylib=eccdb_core");
    println!("cargo:rustc-link-lib=dylib=z");
    println!("cargo:rustc-link-arg=-Wl,-rpath,{}", eccdb_build.display());
}
