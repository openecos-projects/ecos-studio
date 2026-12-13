#include "replay_lod.h"
#include "chip-view-backend/src/replay_lod.rs.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>
#include <optional>
#include <stdexcept>
#include <string_view>
#include <tuple>

namespace chip_view_backend {

namespace {
double difference(int64_t value, int64_t origin)
{
  // Subtract before converting to retain small distances near either int64 limit.
  if (value >= origin) return static_cast<double>(uint64_t(value) - uint64_t(origin));
  return -static_cast<double>(uint64_t(origin) - uint64_t(value));
}

int32_t project_coordinate(int64_t value, int64_t origin, double divisor)
{
  const auto projected = std::round(difference(value, origin) / divisor);
  if (!std::isfinite(projected) || projected < std::numeric_limits<int32_t>::min() ||
      projected > std::numeric_limits<int32_t>::max()) {
    throw std::runtime_error("3D coordinates exceed the local display range");
  }
  return static_cast<int32_t>(projected);
}

int64_t tile_coordinate(int64_t value, int64_t size)
{
  return value / size - (value % size < 0 ? 1 : 0);
}

std::optional<float> ray_distance(const std::array<float, 3>& origin, const std::array<float, 3>& direction,
                                  const ReplayRayBox& box)
{
  float near = 0.0f;
  float far = std::numeric_limits<float>::infinity();
  for (std::size_t axis = 0; axis < origin.size(); ++axis) {
    const auto low = box.low[axis];
    const auto high = box.high[axis];
    if (std::abs(direction[axis]) <= 1e-8f) {
      if (origin[axis] < low || origin[axis] > high) return std::nullopt;
      continue;
    }
    const auto inverse = 1.0f / direction[axis];
    auto enter = (low - origin[axis]) * inverse;
    auto leave = (high - origin[axis]) * inverse;
    if (enter > leave) std::swap(enter, leave);
    near = std::max(near, enter);
    far = std::min(far, leave);
    if (far < near) return std::nullopt;
  }
  return near;
}

}

ReplayWorldProjection replay_world_projection(const std::array<int64_t, 4>& bounds)
{
  const auto origin = std::array<int64_t, 2>{bounds[0], bounds[1]};
  const auto extent = std::max(difference(bounds[2], bounds[0]), difference(bounds[3], bounds[1]));
  return {origin, std::max(extent / 1'000'000.0, 1.0)};
}

std::array<int32_t, 4> project_replay_bounds(const ReplayWorldProjection& projection,
                                            const std::array<int64_t, 4>& bounds)
{
  const auto& [origin, divisor] = projection;
  if (!std::isfinite(divisor) || divisor <= 0.0) {
    throw std::runtime_error("3D projection divisor must be finite and positive");
  }
  return {project_coordinate(bounds[0], origin[0], divisor),
          project_coordinate(bounds[1], origin[1], divisor),
          project_coordinate(bounds[2], origin[0], divisor),
          project_coordinate(bounds[3], origin[1], divisor)};
}

std::size_t pick_replay_3d(const std::array<float, 3>& origin, const std::array<float, 3>& direction,
                           rust::Slice<const ReplayRayBox> boxes)
{
  auto winner = std::numeric_limits<std::size_t>::max();
  auto closest = std::numeric_limits<float>::infinity();
  for (const auto& box : boxes) {
    if (const auto hit = ray_distance(origin, direction, box); hit && *hit < closest) {
      closest = *hit;
      winner = box.slot;
    }
  }
  return winner;
}

ReplayPicker3d::ReplayPicker3d(rust::Vec<ReplayPickObject> objects) : objects_(std::move(objects)) {}
ReplayPicker3d::~ReplayPicker3d() = default;

std::unique_ptr<ReplayPicker3d> build_replay_picker_3d(rust::Vec<ReplayPickObject> objects)
{
  return std::make_unique<ReplayPicker3d>(std::move(objects));
}

std::size_t ReplayPicker3d::pick(const std::array<float, 3>& origin, const std::array<float, 3>& direction,
                                 rust::Slice<const uint16_t> hidden_layers, const ReplayPickView& view) const
{
  const auto coverage = [](const ReplayPickStyle& style, uint32_t category, float height) {
    const auto& band = style.band;
    const auto context = height < band[0] ? band[2] : height > band[1] ? band[3] : 1.0f;
    return style.classes[std::min(category, 3u)] * context;
  };
  auto winner = std::numeric_limits<std::size_t>::max();
  auto closest = std::numeric_limits<float>::infinity();
  for (const auto& object : objects_) {
    const auto [bottom, top] = object.height;
    const auto [start, duration, mode] = object.animation;
    if (bottom > view.z_cut || (mode == 1.0f && view.progress <= start)) continue;
    if (std::binary_search(hidden_layers.begin(), hidden_layers.end(), object.layer)) continue;
    const auto middle = (bottom + top) * 0.5f;
    const auto from = coverage(view.from, object.drawing_class, middle);
    const auto to = coverage(view.to, object.drawing_class, middle);
    if (from + (to - from) * view.blend <= 0.01f) continue;

    std::array<float, 4> bounds{};
    for (std::size_t axis = 0; axis < bounds.size(); ++axis) {
      bounds[axis] = static_cast<float>(object.bounds[axis]);
    }
    if (duration > 0.0f) {
      const auto t = std::clamp((view.progress - start) / duration, 0.0f, 1.0f);
      const auto fraction = t * t * (3.0f - 2.0f * t);
      for (std::size_t axis = 0; axis < bounds.size(); ++axis) {
        bounds[axis] = object.from[axis] + (bounds[axis] - object.from[axis]) * fraction;
      }
    }
    const auto hit = ray_distance(origin, direction,
                                  {object.slot, {bounds[0], bounds[1], bottom * view.z_scale},
                                   {bounds[2], bounds[3], std::min(top, view.z_cut) * view.z_scale}});
    if (hit && *hit < closest) {
      closest = *hit;
      winner = object.slot;
    }
  }
  return winner;
}

ReplayLodBatch plan_replay_lod(rust::Slice<const ReplayLodInput> items, const ReplayLodSource& source,
                              const ReplayWorldProjection& projection, const std::array<int64_t, 4>& frame_bounds,
                              std::size_t budget)
{
  std::array<std::vector<std::size_t>, 3> groups;
  ReplayLodBatch out{};
  out.world = project_replay_bounds(projection, frame_bounds);
  std::size_t count = 0;
  for (std::size_t slot = 0; slot < items.size(); ++slot) {
    if (slot % 1024 == 0 && !source.is_current()) throw std::runtime_error("Seek superseded");
    const auto& item = items[slot];
    if (!item.placed) continue;
    const auto name = source.kind(slot);
    const std::string_view kind(name.data(), name.size());
    const bool routing = kind == "wire" || kind == "via" || kind == "pdn"
                         || kind == "route" || kind == "route_patch";
    const bool physical = routing || kind == "macro";
    const bool guide = kind == "guide";
    if (!physical && !guide && kind != "instance" && kind != "pin" && kind != "fill"
        && kind != "access_point" && kind != "access_candidate") continue;
    if (item.active && (routing || guide)) {
      const auto band = source.band(slot);
      if (out.has_active_band) {
        out.active_band[0] = std::min(out.active_band[0], band[0]);
        out.active_band[1] = std::max(out.active_band[1], band[1]);
      } else {
        out.active_band = band;
        out.has_active_band = true;
      }
    }
    groups[item.active ? (physical ? 0 : 1) : 2].push_back(slot);
    ++count;
  }

  const auto overflow_budget = count > budget ? budget / 3 : 0;
  const auto direct_budget = budget - overflow_budget;
  using TileKey = std::tuple<std::string_view, std::string_view, int64_t, int64_t>;
  std::map<TileKey, ReplayLodShape> overflow;
  const auto& [lx, ly, hx, hy] = out.world;
  const auto extent = std::max(int64_t(hx) - lx, int64_t(hy) - ly);
  const auto cell = std::max<int64_t>(extent / 24, 1);
  out.exact.reserve(std::min(direct_budget, count));
  std::size_t processed = 0;
  for (const auto& group : groups) {
    for (const auto slot : group) {
      if (processed++ % 1024 == 0 && !source.is_current()) throw std::runtime_error("Seek superseded");
      const auto& item = items[slot];
      if (out.exact.size() < direct_budget) {
        out.exact.push_back({slot, project_replay_bounds(projection, item.bounds)});
        continue;
      }
      out.simplified = true;
      if (overflow_budget == 0) continue;
      const auto bounds = project_replay_bounds(projection, item.bounds);
      const auto kind = source.kind(slot);
      const auto layer = source.layer(slot);
      const auto key = TileKey{{kind.data(), kind.size()}, {layer.data(), layer.size()},
                               tile_coordinate(bounds[0], cell), tile_coordinate(bounds[1], cell)};
      auto existing = overflow.find(key);
      if (existing != overflow.end()) {
        auto& merged = existing->second.bounds;
        merged[0] = std::min(merged[0], bounds[0]);
        merged[1] = std::min(merged[1], bounds[1]);
        merged[2] = std::max(merged[2], bounds[2]);
        merged[3] = std::max(merged[3], bounds[3]);
      } else if (overflow.size() < overflow_budget) {
        overflow.emplace(key, ReplayLodShape{slot, bounds});
      }
    }
  }
  if (!source.is_current()) throw std::runtime_error("Seek superseded");
  out.overflow.reserve(overflow.size());
  for (const auto& entry : overflow) out.overflow.push_back(entry.second);
  return out;
}
}
