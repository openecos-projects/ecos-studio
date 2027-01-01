#include "map_grid.h"
#include "chip-view-backend/src/bridge.rs.h"
#include "chip-view-backend/src/map_grid.rs.h"

#include <algorithm>
#include <bit>
#include <boost/geometry.hpp>
#include <boost/geometry/index/rtree.hpp>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <functional>
#include <limits>
#include <locale>
#include <map>
#include <sstream>
#include <type_traits>
#include <utility>
#include <vector>

#ifdef __APPLE__
#include <cstdlib>
#include <xlocale.h>
#endif

#include "replay_legacy_io.h"

namespace chip_view_backend {
namespace {

using legacy_replay_io::Json;
using legacy_replay_io::require;
namespace fs = std::filesystem;

template <typename T>
T get(const uint8_t* bytes, std::size_t offset)
{
  T value;
  std::memcpy(&value, bytes + offset, sizeof(value));
  return value;
}

using legacy_replay_io::kDisplayCellBytes;
constexpr std::size_t kMaxCells = 16'777'216;

using NativeName = fs::path::string_type;

NativeName lowercase_name(NativeName name)
{
  for (auto& character : name) {
    if (character >= 'A' && character <= 'Z') character += 'a' - 'A';
  }
  return name;
}

rust::Vec<uint8_t> filename_bytes(const fs::path& path)
{
  const auto name = path.filename().native();
  rust::Vec<uint8_t> result;
  const auto* bytes = reinterpret_cast<const uint8_t*>(name.data());
  const auto size = name.size() * sizeof(NativeName::value_type);
  result.reserve(size);
  for (std::size_t index = 0; index < size; ++index) result.push_back(bytes[index]);
  return result;
}

void check_catalog_path(const fs::path& root, const fs::path& path)
{
  const auto resolved = fs::canonical(path);
  require(std::ranges::mismatch(root, resolved).in1 == root.end(), "Replay path escapes its root");
}

CsvMapCategory scan_csv_category(const fs::path& root, const fs::path& directory)
{
  const auto csv_extension = fs::path(".csv").native();
  const auto display_extension = fs::path(".gdisplay").native();
  const auto layout_name = fs::path("layout.csv").native();
  std::map<NativeName, fs::path> values;
  bool has_display = false;
  for (const auto& entry : fs::directory_iterator(directory)) {
    const auto& path = entry.path();
    const auto extension = lowercase_name(path.extension().native());
    if (extension == display_extension) {
      // A self-contained display replaces the CSV with the same stem.
      values.insert_or_assign(lowercase_name(path.stem().native()), path);
      has_display = true;
    } else if (extension == csv_extension && lowercase_name(path.filename().native()) != layout_name) {
      values.try_emplace(lowercase_name(path.stem().native()), path);
    }
  }
  const auto layout = directory / "layout.csv";
  std::error_code status_error;
  const auto has_layout = fs::is_regular_file(layout, status_error);
  if (fs::exists(layout, status_error)) check_catalog_path(root, layout);
  CsvMapCategory category{.name = filename_bytes(directory), .has_layout = has_layout, .files = {}};
  std::vector<fs::path> ordered;
  for (const auto& [stem, path] : values) {
    if (!has_layout && has_display && lowercase_name(path.extension().native()) == csv_extension) continue;
    ordered.push_back(path);
  }
  std::ranges::stable_sort(ordered, {}, [](const auto& path) { return lowercase_name(path.filename().native()); });
  for (const auto& path : ordered) {
    check_catalog_path(root, path);
    category.files.push_back({filename_bytes(path)});
  }
  return category;
}

class CsvRows
{
 public:
  explicit CsvRows(rust::Str input) : remaining_(input.data(), input.size())
  {
    if (remaining_.starts_with("\xef\xbb\xbf")) remaining_.remove_prefix(3);
  }

  bool next()
  {
    row.clear();
    const auto start = remaining_.find_first_not_of("\r\n");
    if (start == remaining_.npos) return false;
    remaining_.remove_prefix(start);
    for (;;) {
      if (remaining_.starts_with('"')) {
        // Escaped quotes can occur in extra columns. The fields used by the
        // map schema are identifiers and numbers, which never contain quotes.
        auto end = remaining_.find('"', 1);
        while (end != remaining_.npos && end + 1 < remaining_.size() && remaining_[end + 1] == '"') {
          end = remaining_.find('"', end + 2);
        }
        require(end != remaining_.npos, "Unterminated quoted map CSV field");
        row.push_back(remaining_.substr(1, end - 1));
        remaining_.remove_prefix(end + 1);
        require(remaining_.empty() || remaining_.starts_with(',') || remaining_.starts_with('\r')
                    || remaining_.starts_with('\n'),
                "Invalid suffix of quoted map CSV field");
      } else {
        const auto end = remaining_.find_first_of(",\r\n");
        const auto length = end == remaining_.npos ? remaining_.size() : end;
        row.push_back(remaining_.substr(0, length));
        remaining_.remove_prefix(length);
      }
      if (!remaining_.starts_with(',')) break;
      remaining_.remove_prefix(1);
    }
    ++number;
    return true;
  }

  std::vector<std::string_view> row;
  std::size_t number = 0;

 private:
  std::string_view remaining_;
};

#ifdef __APPLE__
// Older macOS runtimes provide integer charconv but lack its floating overloads.
bool csv_number(std::string_view field, double& value)
{
  if (field.empty() || field.find_first_of("xX") != field.npos) return false;
  static const locale_t classic = newlocale(LC_NUMERIC_MASK, "C", nullptr);
  if (!classic) throw std::runtime_error("Cannot create C numeric locale");
  const std::string text(field);
  char* end = nullptr;
  value = strtod_l(text.c_str(), &end, classic);
  return end == text.c_str() + text.size();
}
#endif

template <typename T>
bool csv_number(std::string_view field, T& value)
{
  if (field.starts_with('+')) {
    field.remove_prefix(1);
    if (field.starts_with('-') || field.starts_with('+')) return false;
  }
  if (field.empty()) return false;
  const auto [end, error] = std::from_chars(field.data(), field.data() + field.size(), value);
  if (end != field.data() + field.size()) return false;
  if constexpr (std::is_floating_point_v<T>) {
    // Preserve underflow-to-zero and treat overflow as a missing value.
    if (error == std::errc::result_out_of_range) {
      std::istringstream input{std::string(field)};
      input.imbue(std::locale::classic());
      if (!(input >> value)) value = std::numeric_limits<T>::quiet_NaN();
      return true;
    }
  }
  return error == std::errc{};
}

double csv_value(std::string_view field, std::size_t row, std::size_t column)
{
  const auto begin = field.find_first_not_of(" \t\v\f\r\n");
  if (begin == field.npos) return std::numeric_limits<double>::quiet_NaN();
  field = field.substr(begin, field.find_last_not_of(" \t\v\f\r\n") - begin + 1);
  double value;
  if (!csv_number(field, value)) {
    throw std::runtime_error("Invalid map value at row " + std::to_string(row)
                             + ", column " + std::to_string(column));
  }
  return std::isfinite(value) ? value : std::numeric_limits<double>::quiet_NaN();
}

void read_csv_values(rust::Str input, CsvMap& result)
{
  CsvRows csv(input);
  result.minimum = std::numeric_limits<double>::infinity();
  result.maximum = -result.minimum;
  while (csv.next()) {
    if (result.rows == 0) result.columns = csv.row.size();
    if (csv.row.size() != result.columns) {
      throw std::runtime_error("Map CSV row " + std::to_string(csv.number) + " has "
                               + std::to_string(csv.row.size()) + " columns, expected "
                               + std::to_string(result.columns));
    }
    require(result.rows < kMaxCells / result.columns, "Map CSV exceeds 16777216 cells");
    for (std::size_t column = 0; column < result.columns; ++column) {
      const auto value = csv_value(csv.row[column], csv.number, column + 1);
      if (std::isfinite(value)) {
        result.minimum = std::min(result.minimum, value);
        result.maximum = std::max(result.maximum, value);
      }
      result.values.push_back(value);
    }
    ++result.rows;
  }
  require(result.rows != 0, "Map CSV is empty");
  require(std::isfinite(result.minimum), "Map data contains no finite values");
}

void read_csv_layout(rust::Str input, CsvMap& result)
{
  constexpr std::array<std::string_view, 6> names{"pixel_row", "pixel_col", "lx", "ly", "ux", "uy"};
  CsvRows csv(input);
  require(csv.next(), "Map layout is empty");
  const auto columns = csv.row.size();
  std::array<std::size_t, names.size()> fields{};
  for (std::size_t i = 0; i < names.size(); ++i) {
    const auto field = std::ranges::find(csv.row, names[i]);
    require(field != csv.row.end(), "Map layout is missing column " + std::string(names[i]));
    require(std::find(field + 1, csv.row.end(), names[i]) == csv.row.end(),
            "Map layout repeats column " + std::string(names[i]));
    fields[i] = field - csv.row.begin();
  }
  std::map<std::pair<std::size_t, std::size_t>, std::array<int32_t, 4>> cells;
  while (csv.next()) {
    require(csv.row.size() == columns, "Map layout row has the wrong column count");
    CsvMapCell cell{};
    require(csv_number(csv.row[fields[0]], cell.row) && csv_number(csv.row[fields[1]], cell.column),
            "Invalid map layout cell index");
    for (std::size_t i = 0; i < cell.bounds.size(); ++i) {
      require(csv_number(csv.row[fields[i + 2]], cell.bounds[i]), "Invalid map layout coordinate");
    }
    require(cell.bounds[0] < cell.bounds[2] && cell.bounds[1] < cell.bounds[3],
            "Map layout has an invalid rectangle");
    cells.insert_or_assign({cell.row, cell.column}, cell.bounds);
  }
  require(!cells.empty(), "Map layout is empty");
  result.layout.reserve(cells.size());
  for (const auto& [position, bounds] : cells) {
    const auto [row, column] = position;
    if (result.power && row < result.rows && column < result.columns
        && std::isfinite(result.values[row * result.columns + column])) ++result.matched_instances;
    result.layout.push_back({row, column, bounds});
  }
}

uint64_t unresolved_power_instances(const Json& metadata)
{
  const auto count = metadata.find("unresolved_instances");
  return count != metadata.end() && count->is_number_unsigned() ? count->get<uint64_t>() : 0;
}

uint64_t dimension(const Json& metadata, const std::string& name)
{
  const auto& value = metadata.at(name);
  require(value.is_number_unsigned(), "Invalid map " + name);
  return value.get<uint64_t>();
}

}  // namespace

rust::Vec<std::size_t> resolve_display_catalog(
    rust::Slice<const DisplayCatalogAsset> assets, bool has_units, uint32_t dbu_per_micron)
{
  std::map<std::string_view, std::size_t> by_key;
  for (std::size_t index = 0; index < assets.size(); ++index) {
    const auto& asset = assets[index];
    require(!asset.key.empty(), "Missing map dataset key");
    require(!asset.has_units || (has_units && dbu_per_micron == asset.dbu_per_micron),
            "Display/geometry unit mismatch");
    by_key.insert_or_assign(std::string_view(asset.key.data(), asset.key.size()), index);
  }
  rust::Vec<std::size_t> result;
  result.reserve(by_key.size());
  for (const auto& entry : by_key) result.push_back(entry.second);
  return result;
}

rust::Vec<DisplayMapGroup> group_display_maps(
    rust::Slice<const DisplayCatalogAsset> assets, bool replay, bool has_design)
{
  std::map<std::string, rust::Vec<DisplayMapItem>> groups;
  for (std::size_t index = 0; index < assets.size(); ++index) {
    const auto& asset = assets[index];
    const std::string_view kind(asset.kind.data(), asset.kind.size());
    const bool record_map = kind == "rcx" || kind == "em";
    if (kind != "map"
        && (replay || (kind != "ir" && kind != "power" && !(has_design && record_map)))) continue;

    auto group = std::string(asset.group);
    if (kind == "em") group = "Electromigration";
    if (kind == "rcx") group = "Parasitic extraction";
    auto label = std::string(asset.label);
    if (kind == "ir") {
      label += " · ";
      label += asset.layer.empty() ? "All layers" : std::string(asset.layer);
      label += " [mV]";
    }
    groups[std::move(group)].push_back({index, rust::String(label)});
  }
  rust::Vec<DisplayMapGroup> result;
  result.reserve(groups.size());
  for (auto& [label, items] : groups) {
    result.push_back({rust::String(label), std::move(items)});
  }
  return result;
}

CsvMapCatalog scan_csv_maps(rust::Slice<const uint8_t> root_bytes)
{
  using PathChar = NativeName::value_type;
  require(!root_bytes.empty() && root_bytes.size() % sizeof(PathChar) == 0, "Invalid map root");
  NativeName root_name(root_bytes.size() / sizeof(PathChar), PathChar{});
  std::memcpy(root_name.data(), root_bytes.data(), root_bytes.size());
  require(root_name.find(PathChar{}) == root_name.npos, "Invalid map root");
  const fs::path requested_root(root_name);
  const auto root = fs::canonical(requested_root);
  const auto suffix = fs::path("_map").native();
  std::vector<fs::path> directories;
  for (const auto& entry : fs::directory_iterator(requested_root)) {
    std::error_code status_error;
    if (fs::is_directory(entry.symlink_status(status_error))
        && lowercase_name(entry.path().filename().native()).ends_with(suffix)) directories.push_back(entry.path());
  }
  std::ranges::stable_sort(directories, {}, [](const auto& path) { return lowercase_name(path.filename().native()); });
  CsvMapCatalog result{};
  for (const auto& directory : directories) {
    try {
      auto category = scan_csv_category(root, directory);
      if (!category.files.empty()) result.categories.push_back(std::move(category));
    } catch (const std::exception& error) {
      result.warnings.push_back(rust::String::lossy(error.what()));
    }
  }
  return result;
}

struct MapSpatialIndex::Impl
{
  using Point = boost::geometry::model::d2::point_xy<double>;
  using Box = boost::geometry::model::box<Point>;
  using CellKey = std::pair<std::size_t, std::size_t>;
  using Entry = std::pair<Box, CellKey>;
  using Tree = boost::geometry::index::rtree<Entry, boost::geometry::index::dynamic_quadratic>;

  static std::array<int64_t, 2> core_pitch(
      rust::Slice<const CsvMapCell> cells, std::size_t rows, std::size_t columns)
  {
    if (rows < 3 || columns < 3) return {};
    const auto row = rows / 2;
    const auto column = columns / 2;
    const CsvMapCell* center = nullptr;
    const CsvMapCell* next_row = nullptr;
    const CsvMapCell* next_column = nullptr;
    for (const auto& cell : cells) {
      if (cell.row == row && cell.column == column) center = &cell;
      if (cell.row == row + 1 && cell.column == column) next_row = &cell;
      if (cell.row == row && cell.column == column + 1) next_column = &cell;
    }
    if (!center || !next_row || !next_column) return {};

    // Some writers transpose rows and columns in world coordinates.
    const auto step = [&](std::size_t axis) {
      const auto origin = static_cast<int64_t>(center->bounds[axis]);
      return std::max(std::abs(next_row->bounds[axis] - origin), std::abs(next_column->bounds[axis] - origin));
    };
    const auto x = step(0);
    const auto y = step(1);
    return x > 0 && y > 0 ? std::array{x, y} : std::array<int64_t, 2>{};
  }

  static std::vector<Entry> make_entries(rust::Slice<const CsvMapCell> cells)
  {
    std::vector<Entry> entries;
    entries.reserve(cells.size());
    for (const auto& cell : cells) {
      const auto [lx, ly, hx, hy] = cell.bounds;
      if (lx > hx || ly > hy) continue;
      // Doubles hold every int32 DBU coordinate exactly.
      entries.emplace_back(Box{Point(lx, ly), Point(hx, hy)}, CellKey{cell.row, cell.column});
    }
    return entries;
  }

  Impl(rust::Slice<const CsvMapCell> cells, std::size_t rows, std::size_t columns, bool half_open)
      : pitch(half_open ? std::array<int64_t, 2>{} : core_pitch(cells, rows, columns)),
        half_open(half_open),
        tree(make_entries(cells), boost::geometry::index::dynamic_quadratic(16))
  {
  }

  bool pickable(const Box& box, int32_t x, int32_t y) const
  {
    const auto& lo = box.min_corner();
    const auto& hi = box.max_corner();
    if (half_open) return x < hi.x() && y < hi.y();
    return pitch[0] == 0
        || (std::abs(hi.x() - lo.x() - pitch[0]) * 4 <= pitch[0]
            && std::abs(hi.y() - lo.y() - pitch[1]) * 4 <= pitch[1]);
  }

  const std::array<int64_t, 2> pitch;
  const bool half_open;
  const Tree tree;
};

MapSpatialIndex::MapSpatialIndex(rust::Slice<const CsvMapCell> cells, std::size_t rows, std::size_t columns, bool half_open)
    : impl_(std::make_unique<Impl>(cells, rows, columns, half_open))
{
}

MapSpatialIndex::~MapSpatialIndex() = default;

std::array<int64_t, 2> MapSpatialIndex::pitch() const
{
  return impl_->pitch;
}

MapCellHit MapSpatialIndex::pick(int32_t x, int32_t y) const
{
  const auto contains_point = boost::geometry::index::intersects(Impl::Point(x, y));
  MapCellHit hit{};
  for (auto it = impl_->tree.qbegin(contains_point); it != impl_->tree.qend(); ++it) {
    if (!impl_->pickable(it->first, x, y)) continue;
    const auto [row, column] = it->second;
    if (!hit.found || it->second < Impl::CellKey{hit.row, hit.column}) hit = {true, row, column};
  }
  return hit;
}

rust::Vec<MapCellKey> MapSpatialIndex::visible(const std::array<int64_t, 4>& bounds) const
{
  const auto [lx, ly, hx, hy] = bounds;
  rust::Vec<MapCellKey> result;
  if (lx > hx || ly > hy) return result;
  const auto overlaps = boost::geometry::index::intersects(
      Impl::Box{Impl::Point(lx, ly), Impl::Point(hx, hy)});
  for (auto it = impl_->tree.qbegin(overlaps); it != impl_->tree.qend(); ++it) {
    result.push_back({it->second.first, it->second.second});
  }
  std::ranges::sort(result, {}, [](const auto& cell) { return std::pair{cell.row, cell.column}; });
  return result;
}

std::unique_ptr<MapSpatialIndex> build_map_spatial_index(
    rust::Slice<const CsvMapCell> cells, std::size_t rows, std::size_t columns, bool half_open)
{
  return std::make_unique<MapSpatialIndex>(cells, rows, columns, half_open);
}

CsvMap parse_csv_map(rust::Str values, rust::Str layout, rust::Slice<const uint8_t> metadata)
{
  CsvMap result{};
  if (!metadata.empty()) {
    const auto meta = Json::parse(legacy_replay_io::as_chars(metadata.data()),
                                  legacy_replay_io::as_chars(metadata.data() + metadata.size()), nullptr, false);
    if (meta.is_object()) {
      const auto schema = meta.find("schema");
      result.power = schema != meta.end() && *schema == "ecos.power.geometry.v1";
      if (result.power) result.unresolved_power_instances = unresolved_power_instances(meta);
    }
  }
  read_csv_values(values, result);
  read_csv_layout(layout, result);
  return result;
}

namespace {

struct DisplayCells
{
  Json metadata;
  const uint8_t* cells;
  uint64_t count;
};

DisplayCells display_cells(rust::Slice<const uint8_t> bytes)
{
  auto header = legacy_replay_io::display_header(bytes);
  require(header.encoding == legacy_replay_io::kDisplayCells, "Expected a display cell table");
  return {std::move(header.metadata), bytes.data() + header.data, header.count};
}

MapGridCell display_cell(const uint8_t* cell, std::size_t index, double scale)
{
  const std::array bounds{get<int32_t>(cell, 8), get<int32_t>(cell, 12),
                          get<int32_t>(cell, 16), get<int32_t>(cell, 20)};
  const auto value = std::bit_cast<double>(get<uint64_t>(cell, 24)) * scale;
  require(bounds[0] <= bounds[2] && bounds[1] <= bounds[3] && std::isfinite(value),
          "Invalid display cell value/bounds");
  return {index, bounds, value};
}

}  // namespace

DisplayAssetSummary describe_display_asset(rust::Slice<const uint8_t> bytes)
{
  const auto header = legacy_replay_io::display_header(bytes);
  return {rust::String(header.metadata.dump()), static_cast<std::size_t>(header.count)};
}

rust::Vec<MapGridCell> read_replay_power_cells(rust::Slice<const uint8_t> bytes)
{
  const auto [meta, cells, count] = display_cells(bytes);
  require(meta.at("kind") == "power", "Expected a power display");
  rust::Vec<MapGridCell> result;
  result.reserve(count);
  for (std::size_t index = 0; index < count; ++index) {
    result.push_back(display_cell(cells + index * kDisplayCellBytes, index, 1.0));
  }
  return result;
}

MapGrid read_em_map(rust::Slice<const uint8_t> bytes)
{
  MapGrid result{};
  result.columns = 1;
  result.minimum = std::numeric_limits<double>::infinity();
  result.maximum = -result.minimum;
  const auto coordinate = [](const Json& value) {
    require(value.is_number_integer(), "Invalid map coordinate");
    if (value.is_number_unsigned()) {
      require(value.get<uint64_t>() <= INT32_MAX, "Map coordinate exceeds DBU range");
    }
    const auto number = value.get<int64_t>();
    require(number >= INT32_MIN && number <= INT32_MAX, "Map coordinate exceeds DBU range");
    return static_cast<int32_t>(number);
  };
  const auto next = [](int32_t value) { return value == INT32_MAX ? value : value + 1; };
  const auto add = [&](std::array<int32_t, 4> bounds, double value) {
    require(bounds[0] <= bounds[2] && bounds[1] <= bounds[3], "Invalid map record bounds");
    require(result.cells.size() < kMaxCells, "Map dimensions exceed limit");
    bounds[2] = std::max(bounds[2], next(bounds[0]));
    bounds[3] = std::max(bounds[3], next(bounds[1]));
    result.cells.push_back({result.cells.size(), bounds, value});
    result.minimum = std::min(result.minimum, value);
    result.maximum = std::max(result.maximum, value);
  };
  legacy_replay_io::decode_display_rows(bytes, "em", [&](const Json& item) {
    require(item.is_object(), "Invalid EM record");
    const auto value = item.find("value");
    if (value == item.end() || value->is_null()) return;
    require(value->is_number(), "Invalid EM value");
    const double magnitude = value->get<double>();
    if (!std::isfinite(magnitude)) return;
    const auto boxes = item.value("bboxes", Json::array());
    require(boxes.is_array(), "Invalid EM bounds");
    for (const auto& box : boxes) {
      require(box.is_array() && box.size() == 4, "Invalid EM bounds");
      add({coordinate(box[0]), coordinate(box[1]), coordinate(box[2]), coordinate(box[3])}, magnitude);
    }
    const auto segments = item.value("segments", Json::array());
    require(segments.is_array(), "Invalid EM segments");
    for (const auto& segment : segments) {
      require(segment.is_array() && segment.size() == 2 && segment[0].is_array()
                  && segment[1].is_array() && segment[0].size() == 2 && segment[1].size() == 2,
              "Invalid EM segment");
      const auto x0 = coordinate(segment[0][0]), y0 = coordinate(segment[0][1]);
      const auto x1 = coordinate(segment[1][0]), y1 = coordinate(segment[1][1]);
      add({std::min(x0, x1), std::min(y0, y1), std::max(x0, x1), std::max(y0, y1)}, magnitude);
    }
  });
  result.rows = result.cells.size();
  return result;
}

MapGrid read_rcx_map(const Session& session, rust::Slice<const uint8_t> bytes)
{
  rust::Vec<rust::String> names;
  std::vector<double> values;
  legacy_replay_io::decode_display_rows(bytes, "rcx", [&](const Json& item) {
    require(item.is_object(), "Invalid RCX record");
    const auto value = item.find("value");
    if (value == item.end() || value->is_null()) return;
    require(value->is_number(), "Invalid RCX value");
    const auto capacitance = value->get<double>();
    if (!std::isfinite(capacitance)) return;
    const auto& nets = item.value("nets", Json::array());
    require(nets.is_array(), "Invalid RCX net list");
    names.push_back(nets.empty() ? item.value("label", std::string{}) : nets.front().get<std::string>());
    values.push_back(capacitance);
  });

  const auto rows = session.resolve_replay_nets(rust::Slice<const rust::String>(names.data(), names.size()));
  require(rows.size() == values.size(), "Invalid RCX result count");
  MapGrid result{};
  result.columns = 1;
  result.minimum = std::numeric_limits<double>::infinity();
  result.maximum = -result.minimum;
  std::map<uint64_t, const rust::Vec<ReplayNetShape>*> geometry;
  for (std::size_t index = 0; index < rows.size(); ++index) {
    const auto& row = rows[index];
    const auto& shapes = *geometry.try_emplace(row.id, &row.shapes).first->second;
    for (const auto& shape : shapes) {
      require(result.cells.size() < kMaxCells, "Map dimensions exceed limit");
      const auto& bounds = shape.bounds;
      const auto value = values[index];
      result.cells.push_back({result.cells.size(), {bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y}, value});
      result.minimum = std::min(result.minimum, value);
      result.maximum = std::max(result.maximum, value);
    }
  }
  result.rows = result.cells.size();
  return result;
}

MapGrid read_map_grid(rust::Slice<const uint8_t> bytes)
{
  const auto [meta, records, count] = display_cells(bytes);
  const auto rows = dimension(meta, "rows");
  const auto columns = dimension(meta, "columns");
  require(columns > 0 && (rows > 0 || count == 0) && rows <= kMaxCells / columns,
          "Map dimensions exceed limit");
  const auto cells = rows * columns;
  require(count == 0 || cells <= 65'536 || (cells + 7) / 8 <= count, "Map grid is too sparse");
  require(count <= cells, "Too many display cells");

  MapGrid result{};
  result.rows = rows;
  result.columns = columns;
  result.ir = meta.at("kind") == "ir";
  result.power = meta.at("kind") == "power";
  if (result.power) result.unresolved_power_instances = unresolved_power_instances(meta);
  if (result.ir) require(meta.at("unit") == "V", "Invalid IR units");
  const auto scale = result.ir ? 1000.0 : 1.0;
  result.minimum = std::numeric_limits<double>::infinity();
  result.maximum = -result.minimum;
  result.cells.reserve(count);
  std::vector<bool> visited(count == 0 ? 0 : cells);
  for (uint64_t i = 0; i < count; ++i) {
    const auto* cell = records + i * kDisplayCellBytes;
    const auto row = get<uint32_t>(cell, 0);
    const auto column = get<uint32_t>(cell, 4);
    require(row < rows && column < columns, "Map cell outside grid");
    const auto index = row * columns + column;
    require(!visited[index], "Duplicate map cell");
    visited[index] = true;
    const auto decoded = display_cell(cell, index, scale);
    require(!result.ir || decoded.value >= 0.0, "Invalid display cell value/bounds");
    result.minimum = std::min(result.minimum, decoded.value);
    result.maximum = std::max(result.maximum, decoded.value);
    result.cells.push_back(decoded);
  }
  if (result.ir) {
    const auto& maximum = meta.at("maximum");
    require(maximum.is_number(), "Missing IR scale");
    const auto shared = maximum.get<double>() * scale;
    require(std::isfinite(shared) && shared >= std::max(result.maximum, 0.0), "Invalid IR scale");
    result.minimum = 0;
    result.maximum = shared;
  }
  return result;
}

rust::Vec<std::size_t> map_peaks(rust::Slice<const double> values,
                               rust::Slice<const std::size_t> located, std::size_t columns,
                               double minimum, double maximum, bool invert)
{
  if (values.empty() || columns == 0 || values.size() % columns != 0) return {};
  const auto rows = values.size() / columns;
  const auto sign = invert ? -1.0 : 1.0;
  const auto for_candidate = [&](auto visit) {
    if (located.empty()) {
      for (std::size_t i = 0; i < values.size(); ++i) visit(i);
    } else {
      for (const auto i : located) {
        if (i < values.size()) visit(i);
      }
    }
  };

  auto target = -std::numeric_limits<double>::infinity();
  for_candidate([&](std::size_t i) {
    if (std::isfinite(values[i])) target = std::max(target, sign * values[i]);
  });
  if (!std::isfinite(target)) return {};

  constexpr int64_t kRadius = 3;
  const auto tolerance = std::max(std::abs(maximum - minimum) * 0.05, 1e-4);
  const auto center_r = static_cast<double>(rows - 1) * 0.5;
  const auto center_c = static_cast<double>(columns - 1) * 0.5;
  std::vector<std::pair<std::size_t, double>> candidates;
  for_candidate([&](std::size_t i) {
    const auto value = values[i];
    if (!std::isfinite(value) || sign * value < target - tolerance) return;
    const auto row = static_cast<int64_t>(i / columns);
    const auto column = static_cast<int64_t>(i % columns);
    double weighted = 0;
    for (int64_t dr = -kRadius; dr <= kRadius; ++dr) {
      const auto r = row + dr;
      if (r < 0 || static_cast<uint64_t>(r) >= rows) continue;
      for (int64_t dc = -kRadius; dc <= kRadius; ++dc) {
        const auto c = column + dc;
        if (c < 0 || static_cast<uint64_t>(c) >= columns) continue;
        const auto neighbor = values[r * columns + c];
        if (std::isfinite(neighbor)) {
          const auto weight = 1.0 / (1.0 + std::sqrt(dr * dr + dc * dc));
          weighted += neighbor * weight;
        }
      }
    }
    const auto dr = row - center_r;
    const auto dc = column - center_c;
    const auto center_bonus = 1.0 / (1.0 + std::sqrt(dr * dr + dc * dc) * 0.05);
    auto score = (sign * value - (target - tolerance)) / tolerance * 1000.0
                 + sign * weighted * 10.0 + center_bonus;
    if (std::isnan(score)) score = -std::numeric_limits<double>::infinity();
    candidates.emplace_back(i, score);
  });
  std::ranges::stable_sort(candidates, std::greater{}, [](const auto& cell) { return cell.second; });
  const auto radius = std::max(static_cast<double>(std::max(rows, columns)) / 15.0, 4.0);
  rust::Vec<std::size_t> peaks;
  for (const auto& candidate : candidates) {
    const auto i = candidate.first;
    const auto near = [&](const auto picked) {
      const auto dr = static_cast<double>(i / columns) - static_cast<double>(picked / columns);
      const auto dc = static_cast<double>(i % columns) - static_cast<double>(picked % columns);
      return dr * dr + dc * dc < radius * radius;
    };
    if (std::none_of(peaks.begin(), peaks.end(), near)) {
      peaks.push_back(i);
      if (peaks.size() == 10) break;
    }
  }
  return peaks;
}

}  // namespace chip_view_backend
