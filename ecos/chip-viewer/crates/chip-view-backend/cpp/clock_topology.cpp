#include "clock_topology.h"
#include "chip-view-backend/src/clock_topology.rs.h"

#include <algorithm>
#include <cmath>
#include <deque>
#include <stdexcept>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace chip_view_backend {
namespace {

void merge(ClockTopologyStats& stats, const ClockTopologyStats& child)
{
  if (child.sink_count != 0) {
    stats.min_buffers = stats.sink_count == 0 ? child.min_buffers : std::min(stats.min_buffers, child.min_buffers);
    stats.max_buffers = std::max(stats.max_buffers, child.max_buffers);
  }
  if (child.valid_sink_count != 0) {
    if (stats.valid_sink_count == 0 || child.earliest_ns < stats.earliest_ns) {
      stats.earliest_ns = child.earliest_ns;
      stats.earliest_node = child.earliest_node;
    }
    if (stats.valid_sink_count == 0 || child.latest_ns > stats.latest_ns) {
      stats.latest_ns = child.latest_ns;
      stats.latest_node = child.latest_node;
    }
  }
  stats.sink_count += child.sink_count;
  stats.valid_sink_count += child.valid_sink_count;
  stats.issue_count += child.issue_count;
}

}  // namespace

ClockTopology analyze_clock_topology(::rust::Slice<const ClockTopologyNode> nodes,
                                     ::rust::Slice<const ClockTopologyEdge> edges,
                                     ::rust::Slice<const std::size_t> roots)
{
  ClockTopology result{};
  result.rows.reserve(nodes.size());
  for (std::size_t i = 0; i < nodes.size(); ++i) result.rows.push_back(ClockTopologyRow{});

  std::vector<std::pair<std::size_t, std::size_t>> links;
  links.reserve(edges.size());
  for (const auto& edge : edges) {
    if (edge.from >= nodes.size() || edge.to >= nodes.size()) {
      throw std::out_of_range("clock edge is outside its clock node range");
    }
    links.emplace_back(edge.from, edge.to);
  }
  std::ranges::sort(links);
  links.erase(std::unique(links.begin(), links.end()), links.end());
  for (const auto& [from, to] : links) {
    result.rows[from].children.push_back(to);
    result.rows[to].parents.push_back(from);
  }
  for (const auto root : roots) {
    if (root >= nodes.size()) throw std::out_of_range("clock root is outside its clock node range");
  }

  std::vector<std::size_t> remaining(nodes.size());
  std::vector<std::size_t> order;
  order.reserve(nodes.size());
  bool shared = false;
  for (std::size_t i = 0; i < nodes.size(); ++i) {
    remaining[i] = result.rows[i].parents.size();
    if (remaining[i] == 0) order.push_back(i);
    shared |= remaining[i] > 1;
  }
  for (std::size_t cursor = 0; cursor < order.size(); ++cursor) {
    const auto current = order[cursor];
    const auto depth = result.rows[current].depth + 1;
    for (const auto child : result.rows[current].children) {
      result.rows[child].depth = std::max(result.rows[child].depth, depth);
      if (--remaining[child] == 0) order.push_back(child);
    }
  }
  result.cyclic = order.size() != nodes.size();

  result.summary.exact = true;
  for (std::size_t i = 0; i < nodes.size(); ++i) {
    const auto& node = nodes[i];
    const bool valid = node.sink && node.has_arrival;
    auto& stats = result.rows[i].stats;
    stats = ClockTopologyStats{
        .sink_count = node.sink,
        .valid_sink_count = valid,
        .earliest_ns = valid ? node.arrival_ns : 0.0,
        .earliest_node = i,
        .latest_ns = valid ? node.arrival_ns : 0.0,
        .latest_node = i,
        .min_buffers = 0,
        .max_buffers = 0,
        .issue_count = node.sink && !valid,
        .exact = !result.cyclic && !shared,
    };
    merge(result.summary, stats);
  }
  if (result.cyclic || shared) return result;

  for (auto i = order.rbegin(); i != order.rend(); ++i) {
    auto& row = result.rows[*i];
    for (const auto child : row.children) merge(row.stats, result.rows[child].stats);
    if (nodes[*i].buffer_output && row.stats.sink_count != 0) {
      ++row.stats.min_buffers;
      ++row.stats.max_buffers;
    }
  }
  bool has_root_with_sinks = false;
  for (const auto root : roots) {
    const auto& stats = result.rows[root].stats;
    if (stats.sink_count != 0) {
      result.summary.min_buffers = has_root_with_sinks ? std::min(result.summary.min_buffers, stats.min_buffers)
                                                     : stats.min_buffers;
      has_root_with_sinks = true;
    }
    result.summary.max_buffers = std::max(result.summary.max_buffers, stats.max_buffers);
  }
  return result;
}

ClockStageStats summarize_clock_stage(::rust::Slice<const ClockStageNode> nodes,
                                      ::rust::Slice<const ClockStageTiming> timing)
{
  std::unordered_set<uint32_t> sinks;
  std::unordered_set<std::string_view> buffer_names;
  std::unordered_set<uint32_t> buffer_owners;
  std::unordered_set<uint32_t> buffer_nodes;
  for (const auto& node : nodes) {
    if (node.sink) sinks.insert(node.id);
    if (!node.buffer_output) continue;
    if (!node.instance.empty()) {
      buffer_names.emplace(node.instance.data(), node.instance.size());
    } else if (node.has_owner) {
      buffer_owners.insert(node.owner);
    } else {
      buffer_nodes.insert(node.id);
    }
  }

  ClockStageStats result{};
  result.sinks = sinks.size();
  result.buffers = buffer_names.size() + buffer_owners.size() + buffer_nodes.size();
  for (const auto& record : timing) {
    if (record.has_arrival && std::isfinite(record.arrival_ns) && sinks.contains(record.node)) {
      const auto arrival = record.arrival_ns;
      if (result.arrivals.empty()) {
        result.min_arrival_ns = result.max_arrival_ns = arrival;
      } else {
        result.min_arrival_ns = std::min(result.min_arrival_ns, arrival);
        result.max_arrival_ns = std::max(result.max_arrival_ns, arrival);
      }
      result.arrivals.push_back(arrival);
    }
    if (record.has_slew && std::isfinite(record.slew_ns)) {
      result.max_slew_ns = result.has_slew ? std::max(result.max_slew_ns, record.slew_ns) : record.slew_ns;
      result.has_slew = true;
    }
  }
  result.skew_ns = result.max_arrival_ns - result.min_arrival_ns;
  return result;
}

::rust::Vec<ClockRouteDepth> clock_route_depths(::rust::Slice<const ClockRouteEdge> edges,
                                               ::rust::Slice<const uint32_t> roots)
{
  std::unordered_map<uint32_t, std::vector<const ClockRouteEdge*>> outgoing;
  for (const auto& edge : edges) outgoing[edge.from].push_back(&edge);

  std::deque<uint32_t> queue;
  std::unordered_map<uint32_t, uint32_t> depths;
  for (const auto root : roots) {
    if (depths.try_emplace(root, 0).second) queue.push_back(root);
  }
  // Cell arcs have no routing distance. Process these before the next net hop.
  while (!queue.empty()) {
    const auto id = queue.front();
    queue.pop_front();
    const auto outgoing_edges = outgoing.find(id);
    if (outgoing_edges == outgoing.end()) continue;
    const auto depth = depths.at(id);
    for (const auto* edge : outgoing_edges->second) {
      const auto distance = depth + static_cast<uint32_t>(edge->net);
      auto [node, inserted] = depths.try_emplace(edge->to, distance);
      if (!inserted && node->second <= distance) continue;
      node->second = distance;
      if (edge->net) {
        queue.push_back(edge->to);
      } else {
        queue.push_front(edge->to);
      }
    }
  }

  ::rust::Vec<ClockRouteDepth> result;
  result.reserve(depths.size());
  for (const auto& [node, depth] : depths) result.push_back(ClockRouteDepth{node, depth});
  return result;
}

}  // namespace chip_view_backend
