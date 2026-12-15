cmake_minimum_required(VERSION 3.20)
project(chip_view_backend_geometry_tests LANGUAGES CXX)

find_package(GTest REQUIRED)
find_library(ECCDB_CORE_LIBRARY eccdb_core HINTS "${ECCDB_BUILD_DIR}" REQUIRED NO_DEFAULT_PATH)
if(NOT EXISTS "${ECCDB_SOURCE_DIR}/storage/design/DesignStore.h")
  message(FATAL_ERROR "Set ECCDB_SOURCE_DIR to ecc-tools/src/database/eccdb")
endif()

add_executable(owner_projection_test
  owner_projection_test.cpp
  ../../cpp/def_floorplan_projection.cpp
  ../../cpp/geometry_hit_test.cpp
)
target_compile_features(owner_projection_test PRIVATE cxx_std_20)
target_compile_options(owner_projection_test PRIVATE -Wall -Wextra -Wpedantic)
target_include_directories(owner_projection_test PRIVATE
  ../../cpp "${ECCDB_SOURCE_DIR}" "${ECCDB_SOURCE_DIR}/storage" "${ECCDB_SOURCE_DIR}/service"
)
target_include_directories(owner_projection_test SYSTEM PRIVATE "${ECCDB_SOURCE_DIR}/../../third_party/entt")
target_link_libraries(owner_projection_test PRIVATE "${ECCDB_CORE_LIBRARY}" GTest::gtest_main)

add_executable(owner_fixture_writer owner_fixture_writer.cpp)
target_compile_features(owner_fixture_writer PRIVATE cxx_std_20)
target_include_directories(owner_fixture_writer PRIVATE
  "${ECCDB_SOURCE_DIR}" "${ECCDB_SOURCE_DIR}/storage" "${ECCDB_SOURCE_DIR}/service" "${ECCDB_SOURCE_DIR}/io"
)
target_include_directories(owner_fixture_writer SYSTEM PRIVATE "${ECCDB_SOURCE_DIR}/../../third_party/entt")
target_link_libraries(owner_fixture_writer PRIVATE "${ECCDB_CORE_LIBRARY}")

option(CHIP_VIEWER_GEOMETRY_SANITIZERS "Sanitize the backend projection tests" OFF)
if(CHIP_VIEWER_GEOMETRY_SANITIZERS)
  target_compile_options(owner_projection_test PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer)
  target_link_options(owner_projection_test PRIVATE -fsanitize=address,undefined)
endif()

enable_testing()
include(GoogleTest)
gtest_discover_tests(owner_projection_test)
