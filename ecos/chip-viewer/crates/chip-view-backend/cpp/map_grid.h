#pragma once

#include "rust/cxx.h"

#include <array>
#include <memory>

namespace chip_view_backend {
struct MapGrid;
struct MapGridCell;
class Session;
struct CsvMap;
struct CsvMapCatalog;
struct CsvMapCell;
struct MapCellHit;
struct MapCellKey;
struct DisplayCatalogAsset;
struct DisplayAssetSummary;
struct DisplayMapGroup;

class MapSpatialIndex
{
 public:
  MapSpatialIndex(rust::Slice<const CsvMapCell> cells, std::size_t rows, std::size_t columns, bool half_open);
  ~MapSpatialIndex();

  [[nodiscard]] std::array<int64_t, 2> pitch() const;
  [[nodiscard]] MapCellHit pick(int32_t x, int32_t y) const;
  [[nodiscard]] rust::Vec<MapCellKey> visible(const std::array<int64_t, 4>& bounds) const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

std::unique_ptr<MapSpatialIndex> build_map_spatial_index(
    rust::Slice<const CsvMapCell> cells, std::size_t rows, std::size_t columns, bool half_open);
MapGrid read_map_grid(rust::Slice<const uint8_t> bytes);
DisplayAssetSummary describe_display_asset(rust::Slice<const uint8_t> bytes);
MapGrid read_em_map(rust::Slice<const uint8_t> bytes);
MapGrid read_rcx_map(const Session& session, rust::Slice<const uint8_t> bytes);
rust::Vec<MapGridCell> read_replay_power_cells(rust::Slice<const uint8_t> bytes);
CsvMap parse_csv_map(rust::Str values, rust::Str layout, rust::Slice<const uint8_t> metadata);
CsvMapCatalog scan_csv_maps(rust::Slice<const uint8_t> root);
rust::Vec<std::size_t> resolve_display_catalog(
    rust::Slice<const DisplayCatalogAsset> assets, bool has_units, uint32_t dbu_per_micron);
rust::Vec<DisplayMapGroup> group_display_maps(
    rust::Slice<const DisplayCatalogAsset> assets, bool replay, bool has_design);
rust::Vec<std::size_t> map_peaks(rust::Slice<const double> values,
                               rust::Slice<const std::size_t> located, std::size_t columns,
                               double minimum, double maximum, bool invert);
}
