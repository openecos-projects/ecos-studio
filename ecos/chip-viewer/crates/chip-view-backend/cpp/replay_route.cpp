#include "replay_route.h"
#include "chip-view-backend/src/replay_route.rs.h"

#include <algorithm>
#include <array>
#include <boost/geometry.hpp>
#include <boost/geometry/index/rtree.hpp>
#include <limits>
#include <map>
#include <numeric>
#include <set>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace chip_view_backend {
namespace {
using Bounds = std::array<int64_t, 4>;
using Point = boost::geometry::model::point<long double, 2, boost::geometry::cs::cartesian>;
using Box = boost::geometry::model::box<Point>;
using Value = std::pair<Box, std::size_t>;
namespace bgi = boost::geometry::index;
using Tree = bgi::rtree<Value, bgi::quadratic<16>>;

Box spatial_box(const Bounds& bounds)
{
  return {{static_cast<long double>(std::min(bounds[0], bounds[2])),
           static_cast<long double>(std::min(bounds[1], bounds[3]))},
          {static_cast<long double>(std::max(bounds[0], bounds[2])),
           static_cast<long double>(std::max(bounds[1], bounds[3]))}};
}

void append_intersecting(const Tree& tree, const Bounds& bounds, std::vector<std::size_t>& slots)
{
  const auto end = tree.qend();
  for (auto match = tree.qbegin(bgi::intersects(spatial_box(bounds))); match != end; ++match) {
    slots.push_back(match->second);
  }
}

rust::Vec<std::size_t> ordered_slots(std::vector<std::size_t>& slots)
{
  std::sort(slots.begin(), slots.end());
  rust::Vec<std::size_t> result;
  result.reserve(slots.size());
  for (const auto slot : slots) result.push_back(slot);
  return result;
}

rust::Vec<std::size_t> intersecting(const Tree& tree, const Bounds& bounds)
{
  std::vector<std::size_t> slots;
  append_intersecting(tree, bounds, slots);
  return ordered_slots(slots);
}

int64_t hotspot_center(int64_t a, int64_t b)
{
  // Match Rust's signed midpoint, including negative odd sums.
  const auto lower = std::midpoint(std::min(a, b), std::max(a, b));
  return lower + (lower < 0 && ((a ^ b) & 1));
}
}  // namespace

ReplayRouteProjection project_replay_route(rust::Slice<const ReplayRouteEntry> entries)
{
  struct Layer
  {
    std::array<double, 3> maxima{};
    std::vector<std::size_t> slots;
  };
  std::map<std::string_view, Layer> layers;
  std::vector<std::size_t> violations;
  ReplayRouteProjection result{};
  result.default_layer = std::numeric_limits<std::size_t>::max();
  std::size_t preferred_metric = 3;
  for (std::size_t slot = 0; slot < entries.size(); ++slot) {
    const auto& entry = entries[slot];
    switch (entry.kind) {
      case ReplayRouteKind::Region:
        result.regions.push_back({slot, entry.flagged});
        result.active_regions += entry.flagged;
        break;
      case ReplayRouteKind::Violation:
        violations.push_back(slot);
        break;
      case ReplayRouteKind::Congestion: {
        auto& layer = layers[{entry.layer.data(), entry.layer.size()}];
        layer.slots.push_back(slot);
        for (std::size_t metric = 0; metric < layer.maxima.size(); ++metric) {
          layer.maxima[metric] = std::max(layer.maxima[metric], entry.values[metric]);
        }
        break;
      }
    }
  }
  for (const auto& [name, layer] : layers) {
    for (std::size_t metric = 0; metric < preferred_metric; ++metric) {
      if (layer.maxima[metric] > 0.0) {
        preferred_metric = metric;
        result.default_layer = result.layers.size();
        result.default_metric = metric;
        break;
      }
    }
    ReplayRouteLayer projection{};
    projection.name = rust::String(name.data(), name.size());
    projection.samples.reserve(layer.slots.size());
    for (const auto slot : layer.slots) {
      const auto& entry = entries[slot];
      ReplayRouteSample sample{slot, {}, entry.flagged};
      for (std::size_t metric = 0; metric < sample.levels.size(); ++metric) {
        const auto ratio = entry.values[metric] / std::max(1.0, layer.maxima[metric]);
        sample.levels[metric] = static_cast<float>(std::clamp(ratio, 0.0, 1.0));
      }
      projection.samples.push_back(sample);
    }
    result.layers.push_back(std::move(projection));
  }
  if (!result.layers.empty() && preferred_metric == 3) result.default_layer = 0;
  result.violations.count = violations.size();
  // Preserve evenly sampled source order without multiplying a capture's count by the limit.
  const auto budget = std::min<std::size_t>(512, violations.size());
  result.violations.hotspots.reserve(budget);
  std::set<std::string_view> hotspot_layers;
  for (std::size_t i = 0; i < budget; ++i) {
    const auto ordinal = i * (violations.size() / budget) + i * (violations.size() % budget) / budget;
    const auto slot = violations[ordinal];
    result.violations.hotspots.push_back({slot, ordinal});
    hotspot_layers.emplace(entries[slot].layer.data(), entries[slot].layer.size());
  }
  for (const auto layer : hotspot_layers) {
    result.violations.layers.push_back(rust::String(layer.data(), layer.size()));
  }
  return result;
}

class ReplayRouteIndex::Impl
{
 public:
  Impl(rust::Slice<const ReplayRouteEntry> entries, const ReplayRouteProjection& projection)
  {
    std::vector<Value> values;
    values.reserve(projection.regions.size());
    for (std::size_t index = 0; index < projection.regions.size(); ++index) {
      const auto slot = projection.regions[index].slot;
      if (slot < entries.size()) values.emplace_back(spatial_box(entries[slot].bounds), index);
    }
    regions = Tree(values.begin(), values.end());
    for (const auto& layer : projection.layers) {
      values.clear();
      values.reserve(layer.samples.size());
      for (std::size_t index = 0; index < layer.samples.size(); ++index) {
        const auto slot = layer.samples[index].slot;
        if (slot < entries.size()) values.emplace_back(spatial_box(entries[slot].bounds), index);
      }
      layers.emplace(std::string(layer.name), Tree(values.begin(), values.end()));
    }
    values.clear();
    values.reserve(projection.violations.hotspots.size());
    std::map<std::string_view, std::vector<Value>> hotspot_layers;
    for (std::size_t index = 0; index < projection.violations.hotspots.size(); ++index) {
      const auto slot = projection.violations.hotspots[index].slot;
      if (slot >= entries.size()) continue;
      const auto& bounds = entries[slot].bounds;
      const auto x = hotspot_center(bounds[0], bounds[2]);
      const auto y = hotspot_center(bounds[1], bounds[3]);
      values.emplace_back(spatial_box({x, y, x, y}), index);
      const auto& layer = entries[slot].layer;
      hotspot_layers[{layer.data(), layer.size()}].push_back(values.back());
    }
    hotspots = Tree(values.begin(), values.end());
    for (const auto& layer : projection.violations.layers) {
      const auto found = hotspot_layers.find(std::string_view(layer.data(), layer.size()));
      if (found == hotspot_layers.end()) {
        hotspot_planes.emplace_back();
      } else {
        hotspot_planes.emplace_back(found->second.begin(), found->second.end());
      }
    }
  }

  Tree regions;
  std::map<std::string, Tree, std::less<>> layers;
  Tree hotspots;
  std::vector<Tree> hotspot_planes;
};

ReplayRouteIndex::ReplayRouteIndex(rust::Slice<const ReplayRouteEntry> entries,
                                 const ReplayRouteProjection& projection)
    : impl_(std::make_unique<Impl>(entries, projection))
{
}

ReplayRouteIndex::~ReplayRouteIndex() = default;

rust::Vec<std::size_t> ReplayRouteIndex::regions(const Bounds& bounds) const
{
  return intersecting(impl_->regions, bounds);
}

rust::Vec<std::size_t> ReplayRouteIndex::samples(const Bounds& bounds, rust::Str layer) const
{
  const auto found = impl_->layers.find(std::string_view(layer.data(), layer.size()));
  return found == impl_->layers.end() ? rust::Vec<std::size_t>{} : intersecting(found->second, bounds);
}

rust::Vec<std::size_t> ReplayRouteIndex::hotspots(const Bounds& bounds) const
{
  return intersecting(impl_->hotspots, bounds);
}

rust::Vec<std::size_t> ReplayRouteIndex::hotspots_in_planes(rust::Slice<const ReplayRoutePlane> planes) const
{
  std::vector<std::size_t> slots;
  for (std::size_t layer = 0; layer < impl_->hotspot_planes.size(); ++layer) {
    const auto& tree = impl_->hotspot_planes[layer];
    if (layer < planes.size() && planes[layer].bounded) {
      append_intersecting(tree, planes[layer].bounds, slots);
    } else {
      for (const auto& hit : tree) slots.push_back(hit.second);
    }
  }
  return ordered_slots(slots);
}

std::unique_ptr<ReplayRouteIndex> build_replay_route_index(rust::Slice<const ReplayRouteEntry> entries,
                                                         const ReplayRouteProjection& projection)
{
  return std::make_unique<ReplayRouteIndex>(entries, projection);
}

}  // namespace chip_view_backend
