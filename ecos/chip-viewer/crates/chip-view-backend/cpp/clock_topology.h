#pragma once

#include "rust/cxx.h"

#include <cstddef>
#include <cstdint>

namespace chip_view_backend {

struct ClockTopology;
struct ClockTopologyEdge;
struct ClockTopologyNode;
struct ClockStageNode;
struct ClockStageTiming;
struct ClockStageStats;
struct ClockRouteEdge;
struct ClockRouteDepth;

ClockTopology analyze_clock_topology(::rust::Slice<const ClockTopologyNode> nodes,
                                     ::rust::Slice<const ClockTopologyEdge> edges,
                                     ::rust::Slice<const std::size_t> roots);

ClockStageStats summarize_clock_stage(::rust::Slice<const ClockStageNode> nodes,
                                      ::rust::Slice<const ClockStageTiming> timing);
::rust::Vec<ClockRouteDepth> clock_route_depths(::rust::Slice<const ClockRouteEdge> edges,
                                               ::rust::Slice<const uint32_t> roots);

}  // namespace chip_view_backend
