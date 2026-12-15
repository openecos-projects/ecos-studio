Run these tests against the same ECCDB library used by the native backend. The
CMake project compiles only Studio projection tests and a fixture writer; it
does not build ECCDB.

```sh
cmake -S crates/chip-view-backend/tests/cpp -B /tmp/cv-owner-tests -G Ninja \
  -DECCDB_SOURCE_DIR=/path/to/ecc-tools/src/database/eccdb \
  -DECCDB_BUILD_DIR=/path/to/ecc-tools/build/eccdb-core \
  -DCMAKE_BUILD_TYPE=Debug
cmake --build /tmp/cv-owner-tests -j 2
ctest --test-dir /tmp/cv-owner-tests --output-on-failure
CHIP_VIEWER_OWNER_FIXTURE_WRITER=/tmp/cv-owner-tests/owner_fixture_writer \
  cargo test --offline -p chip-view-backend --test native_owner_geometry -- --include-ignored
```

`owner_fixture_writer` creates temporary current-schema snapshots for guide,
track-assignment, block-pin and SPECIALNET integration tests. Its optional
`special-nets` argument adds net-local RECT/POLYGON/VIA records, including equal
serials in different nets and a multi-origin via. DEF cannot represent the
net-owned router stage values. Keeping the fixture as source avoids committing
binary snapshots that become stale when the core schema changes. The test is
ignored by default because they need this separately built writer.

To instrument the projection and its lifecycle tests, configure another build
directory with `-DCHIP_VIEWER_GEOMETRY_SANITIZERS=ON`, then run CTest with
`ASAN_OPTIONS=detect_leaks=1 UBSAN_OPTIONS=print_stacktrace=1`. This instruments
the Studio test executable; it uses the supplied ECCDB shared library.
