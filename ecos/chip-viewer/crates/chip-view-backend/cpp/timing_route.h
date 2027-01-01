#pragma once

#include "rust/cxx.h"

#include <memory>
#include <vector>

namespace chip_view_backend {
struct TimingRouteNode;
struct TimingRouteStroke;

class TimingRouteGraph
{
 public:
  explicit TimingRouteGraph(rust::Vec<TimingRouteNode> nodes);
  ~TimingRouteGraph();

  rust::Vec<std::size_t> chain(rust::Slice<const std::size_t> starts, rust::Slice<const std::size_t> ends) const;
  rust::Vec<std::size_t> chain_for_ports(rust::Slice<const TimingRouteNode> source,
                                         rust::Slice<const TimingRouteNode> sink) const;
  rust::Vec<TimingRouteStroke> strokes(rust::Slice<const TimingRouteNode> source,
                                      rust::Slice<const TimingRouteNode> sink) const;

 private:
  rust::Vec<TimingRouteNode> nodes_;
  std::vector<std::vector<std::size_t>> edges_;
};

std::unique_ptr<TimingRouteGraph> make_timing_route_graph(rust::Vec<TimingRouteNode> nodes);
}
