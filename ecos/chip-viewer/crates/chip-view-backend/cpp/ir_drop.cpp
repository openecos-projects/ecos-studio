#include "ir_drop.h"
#include "chip-view-backend/src/ir_drop.rs.h"
#include "chip-view-backend/src/map_grid.rs.h"
#include "json.hpp"
#include "map_grid.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <limits>
#include <map>
#include <stdexcept>
#include <utility>
#include <vector>

namespace chip_view_backend {

struct IrReveal::Impl
{
  explicit Impl(rust::Slice<const IrRevealCell> input)
  {
    std::vector<CsvMapCell> locations;
    locations.reserve(input.size());
    cells.reserve(input.size());
    for (const auto& cell : input) {
      const auto [lx, ly, hx, hy] = cell.bounds;
      if (!std::isfinite(cell.millivolts) || lx > hx || ly > hy) continue;
      if (cells.empty() || cell.millivolts >= cells[peak].millivolts) peak = cells.size();
      locations.push_back({cells.size(), 0, cell.bounds});
      cells.push_back(cell);
    }
    index = build_map_spatial_index({locations.data(), locations.size()}, cells.size(), 1, true);
  }

  std::vector<IrRevealCell> cells;
  std::unique_ptr<MapSpatialIndex> index;
  std::size_t peak = 0;
};

IrReveal::IrReveal(rust::Slice<const IrRevealCell> cells) : impl_(std::make_unique<Impl>(cells)) {}
IrReveal::~IrReveal() = default;

IrRevealBatch IrReveal::query(const std::array<int64_t, 4>& bounds, float progress) const
{
  IrRevealBatch result{};
  if (!(progress > 0.0f) || impl_->cells.empty()) return result;
  const auto count = std::min(impl_->cells.size(), static_cast<std::size_t>(
      std::ceil(static_cast<float>(impl_->cells.size()) * std::min(progress, 1.0f))));
  for (const auto& location : impl_->index->visible(bounds)) {
    if (location.row >= count) break;
    result.cells.push_back(impl_->cells[location.row]);
    if (location.row == impl_->peak) {
      result.has_peak = true;
      result.peak = impl_->cells[location.row];
    }
  }
  return result;
}

std::unique_ptr<IrReveal> build_ir_reveal(rust::Slice<const IrRevealCell> cells)
{
  return std::make_unique<IrReveal>(cells);
}

namespace {
using Json = nlohmann::json;

void require(bool valid, const char* message)
{
  if (!valid) throw std::runtime_error(message);
}

int32_t coordinate(const Json& value)
{
  require(value.is_number_integer(), "Invalid IR coordinate");
  if (value.is_number_unsigned()) {
    require(value.get<uint64_t>() <= INT32_MAX, "IR coordinate exceeds DBU range");
  }
  const auto number = value.get<int64_t>();
  require(number >= INT32_MIN && number <= INT32_MAX, "IR coordinate exceeds DBU range");
  return static_cast<int32_t>(number);
}

IrNetwork parse_network(const Json& view)
{
  require(view.at("kind") == "ir" && view.at("unit") == "V" && view.at("basis") == "final",
          "Unsupported IR sample units or basis");
  IrNetwork result{};
  result.label = view.at("label").get<std::string>();
  const auto& items = view.at("items");
  require(items.is_array(), "Invalid IR items");
  std::map<std::string, std::size_t> layer_ids;
  std::vector<IrSample> samples;
  samples.reserve(items.size());
  for (const auto& item : items) {
    const auto& boxes = item.at("bboxes");
    require(boxes.is_array() && boxes.size() == 1, "IR sample must have one position");
    const auto& bounds = boxes.at(0);
    require(bounds.is_array() && bounds.size() == 4, "Invalid IR bounds");
    const auto x = coordinate(bounds.at(0));
    const auto y = coordinate(bounds.at(1));
    require(x == coordinate(bounds.at(2)) && y == coordinate(bounds.at(3)),
            "IR sample must be a point");
    const auto layer = item.at("details").at("layer").get<std::string>();
    require(!layer.empty(), "Missing IR layer");
    auto [entry, inserted] = layer_ids.try_emplace(layer, result.layer_names.size());
    if (inserted) result.layer_names.push_back(layer);
    const auto& value = item.at("value");
    require(value.is_number(), "Missing IR drop");
    samples.push_back({x, y, entry->second, value.get<double>()});
  }
  result.samples = samples.size();
  result.grids = aggregate_ir(rust::Slice<const IrSample>(samples.data(), samples.size()));
  return result;
}
}

IrDocument parse_ir_document(rust::Slice<const uint8_t> bytes)
{
  const auto document = Json::parse(reinterpret_cast<const char*>(bytes.data()),
                                    reinterpret_cast<const char*>(bytes.data() + bytes.size()));
  const auto& units = document.at("dbu_per_micron");
  require(document.at("schema") == "ecos.emir.ir.v1" && document.at("coordinate_unit") == "dbu"
              && units.is_number_integer() && units > 0 && units <= UINT32_MAX,
          "Unsupported IR spatial schema or units");
  IrDocument result{};
  const auto& views = document.at("views");
  require(views.is_array(), "Invalid IR views");
  result.networks.reserve(views.size());
  for (const auto& view : views) result.networks.push_back(parse_network(view));
  return result;
}

IrGrids aggregate_ir(rust::Slice<const IrSample> samples)
{
  if (samples.empty()) throw std::runtime_error("No IR samples recorded");
  auto lx = samples[0].x, hx = lx;
  auto ly = samples[0].y, hy = ly;
  double maximum = 0;
  for (const auto& sample : samples) {
    const auto mv = sample.volts * 1000.0;
    if (!std::isfinite(mv) || mv < 0.0) throw std::runtime_error("Invalid IR drop");
    lx = std::min(lx, sample.x);
    ly = std::min(ly, sample.y);
    hx = std::max(hx, sample.x);
    hy = std::max(hy, sample.y);
    maximum = std::max(maximum, mv);
  }
  if (hx == INT32_MAX || hy == INT32_MAX) throw std::runtime_error("IR bounds overflow");
  // Use exclusive upper edges to include the last node and represent single points.
  const auto width = int64_t{hx} + 1 - lx;
  const auto height = int64_t{hy} + 1 - ly;
  const auto pitch = (std::max(width, height) + 31) / 32;
  const auto columns = (width + pitch - 1) / pitch;
  const auto rows = (height + pitch - 1) / pitch;

  IrGrids result{};
  result.columns = static_cast<std::size_t>(columns);
  result.maximum_mv = maximum;
  const auto count = static_cast<std::size_t>(rows * columns);
  result.cells.reserve(count);
  const auto empty = std::numeric_limits<double>::quiet_NaN();
  for (int64_t row = 0; row < rows; ++row) {
    for (int64_t column = 0; column < columns; ++column) {
      result.cells.push_back({{
          static_cast<int32_t>(lx + width * column / columns),
          static_cast<int32_t>(ly + height * (rows - row - 1) / rows),
          static_cast<int32_t>(lx + width * (column + 1) / columns),
          static_cast<int32_t>(ly + height * (rows - row) / rows),
      }});
    }
  }
  const auto make_grid = [&]() {
    rust::Vec<double> grid;
    grid.reserve(count);
    for (std::size_t i = 0; i < count; ++i) grid.push_back(empty);
    return grid;
  };
  const auto record_max = [](double& current, double value) {
    if (std::isnan(current) || value > current) current = value;
  };

  result.all = make_grid();
  std::map<std::size_t, rust::Vec<double>> layers;
  for (const auto& sample : samples) {
    // Inverse of the integer partition above, including exact cell boundaries.
    const auto column = ((int64_t{sample.x} - lx + 1) * columns - 1) / width;
    const auto bottom_row = ((int64_t{sample.y} - ly + 1) * rows - 1) / height;
    const auto index = static_cast<std::size_t>((rows - 1 - bottom_row) * columns + column);
    auto [layer, inserted] = layers.try_emplace(sample.layer);
    if (inserted) layer->second = make_grid();
    const auto mv = sample.volts * 1000.0;
    record_max(layer->second[index], mv);
    record_max(result.all[index], mv);
  }
  result.layers.reserve(layers.size());
  for (auto& [layer, values] : layers) result.layers.push_back({layer, std::move(values)});
  return result;
}
}
