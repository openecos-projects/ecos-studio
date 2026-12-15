#include "timing_route.h"
#include "chip-view-backend/src/timing_route.rs.h"

#include <algorithm>
#include <array>
#include <cstdint>
#include <deque>
#include <numeric>
#include <optional>
#include <utility>

namespace chip_view_backend {
namespace {

using Bounds = std::array<int32_t, 4>;
using XY = std::array<int64_t, 2>;
constexpr std::size_t kMissing = SIZE_MAX;

bool intersects(const Bounds& a, const Bounds& b)
{
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

bool connects(const TimingRouteNode& a, const TimingRouteNode& b)
{
  if (!intersects(a.bounds, b.bounds)) return false;
  return a.layer == b.layer || (a.via_id != UINT64_MAX && a.via_id == b.via_id)
         || (a.via_id == UINT64_MAX && b.via_id == UINT64_MAX && (a.legacy_via || b.legacy_via));
}

XY midpoint(const Bounds& box)
{
  return {(int64_t{box[0]} + box[2]) / 2, (int64_t{box[1]} + box[3]) / 2};
}

XY overlap_center(const Bounds& a, const Bounds& b)
{
  return midpoint({std::max(a[0], b[0]), std::max(a[1], b[1]),
                   std::min(a[2], b[2]), std::min(a[3], b[3])});
}

void append_stroke(rust::Vec<TimingRouteStroke>& strokes, const TimingRoutePoint& a, const TimingRoutePoint& b)
{
  if (a.x != b.x || a.y != b.y || a.layer != b.layer) strokes.push_back({a, b});
}

}

TimingRouteGraph::TimingRouteGraph(rust::Vec<TimingRouteNode> nodes)
    : nodes_(std::move(nodes)), edges_(nodes_.size())
{
  std::vector<std::size_t> order(nodes_.size());
  std::iota(order.begin(), order.end(), 0);
  std::ranges::stable_sort(order, {}, [&](std::size_t index) { return nodes_[index].bounds[0]; });
  for (std::size_t i = 0; i < order.size(); ++i) {
    const auto a = order[i];
    for (std::size_t j = i + 1; j < order.size(); ++j) {
      const auto b = order[j];
      if (nodes_[b].bounds[0] > nodes_[a].bounds[2]) break;
      if (connects(nodes_[a], nodes_[b])) {
        edges_[a].push_back(b);
        edges_[b].push_back(a);
      }
    }
  }
  for (auto& adjacent : edges_) std::ranges::sort(adjacent);
}

TimingRouteGraph::~TimingRouteGraph() = default;

rust::Vec<std::size_t> TimingRouteGraph::chain(rust::Slice<const std::size_t> starts,
                                               rust::Slice<const std::size_t> ends) const
{
  if (starts.empty() || ends.empty()) return {};
  std::vector<std::size_t> previous(nodes_.size(), kMissing);
  std::vector<bool> sink(nodes_.size());
  for (const auto i : ends) {
    if (i < sink.size()) sink[i] = true;
  }
  std::deque<std::size_t> pending;
  for (const auto i : starts) {
    if (i < previous.size() && previous[i] == kMissing) {
      previous[i] = i;
      pending.push_back(i);
    }
  }
  while (!pending.empty()) {
    auto i = pending.front();
    pending.pop_front();
    if (sink[i]) {
      std::vector<std::size_t> reverse{i};
      while (previous[i] != i) {
        i = previous[i];
        reverse.push_back(i);
      }
      rust::Vec<std::size_t> result;
      result.reserve(reverse.size());
      for (auto it = reverse.rbegin(); it != reverse.rend(); ++it) result.push_back(*it);
      return result;
    }
    for (const auto next : edges_[i]) {
      if (previous[next] == kMissing) {
        previous[next] = i;
        pending.push_back(next);
      }
    }
  }
  return {};
}

rust::Vec<std::size_t> TimingRouteGraph::chain_for_ports(rust::Slice<const TimingRouteNode> source,
                                                        rust::Slice<const TimingRouteNode> sink) const
{
  constexpr int32_t tolerance = 2;
  const auto matching_nodes = [&](rust::Slice<const TimingRouteNode> ports) {
    std::vector<std::size_t> indices;
    for (std::size_t i = 0; i < nodes_.size(); ++i) {
      const auto& node = nodes_[i];
      for (const auto& port : ports) {
        if (port.layer != UINT64_MAX && port.layer != node.layer) continue;
        const auto& a = node.bounds;
        const auto& b = port.bounds;
        if (int64_t{a[0]} <= int64_t{b[2]} + tolerance && int64_t{a[2]} >= int64_t{b[0]} - tolerance
            && int64_t{a[1]} <= int64_t{b[3]} + tolerance && int64_t{a[3]} >= int64_t{b[1]} - tolerance) {
          indices.push_back(i);
          break;
        }
      }
    }
    return indices;
  };
  const auto starts = matching_nodes(source);
  const auto ends = matching_nodes(sink);
  return chain({starts.data(), starts.size()}, {ends.data(), ends.size()});
}

rust::Vec<TimingRouteStroke> TimingRouteGraph::strokes(rust::Slice<const TimingRouteNode> source,
                                                        rust::Slice<const TimingRouteNode> sink) const
{
  std::vector<std::optional<XY>> entries(nodes_.size()), exits(nodes_.size());
  std::vector<std::size_t> starts, ends;
  const auto anchors = [&](auto pins, auto& locations, auto& indices) {
    for (std::size_t i = 0; i < nodes_.size(); ++i) {
      const auto& node = nodes_[i];
      for (const auto& pin : pins) {
        if (node.layer == pin.layer && intersects(node.bounds, pin.bounds)) {
          locations[i] = overlap_center(node.bounds, pin.bounds);
          indices.push_back(i);
          break;
        }
      }
    }
  };
  anchors(source, entries, starts);
  anchors(sink, exits, ends);
  const auto branch = chain({starts.data(), starts.size()}, {ends.data(), ends.size()});
  if (branch.empty()) return {};

  auto xy = *entries[branch[0]];
  rust::Vec<TimingRouteStroke> result;
  for (std::size_t i = 0; i < branch.size(); ++i) {
    const auto index = branch[i];
    const auto& node = nodes_[index];
    const auto* next = i + 1 < branch.size() ? &nodes_[branch[i + 1]] : nullptr;
    const auto exit = next ? overlap_center(node.bounds, next->bounds) : *exits[index];
    const auto center = midpoint(node.bounds);
    const auto width = int64_t{node.bounds[2]} - node.bounds[0];
    const auto height = int64_t{node.bounds[3]} - node.bounds[1];
    const std::array<XY, 3> bends = width >= height
        ? std::array<XY, 3>{{{xy[0], center[1]}, {exit[0], center[1]}, exit}}
        : std::array<XY, 3>{{{center[0], xy[1]}, {center[0], exit[1]}, exit}};
    auto point = TimingRoutePoint{xy[0], xy[1], node.layer};
    for (const auto& bend : bends) {
      const auto to = TimingRoutePoint{bend[0], bend[1], node.layer};
      append_stroke(result, point, to);
      point = to;
    }
    if (next) append_stroke(result, point, {point.x, point.y, next->layer});
    xy = exit;
  }
  return result;
}

std::unique_ptr<TimingRouteGraph> make_timing_route_graph(rust::Vec<TimingRouteNode> nodes)
{
  return std::make_unique<TimingRouteGraph>(std::move(nodes));
}
}
