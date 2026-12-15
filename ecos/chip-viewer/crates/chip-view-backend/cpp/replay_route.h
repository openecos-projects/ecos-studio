#pragma once

#include "rust/cxx.h"

#include <array>
#include <memory>

namespace chip_view_backend {

struct ReplayRouteEntry;
struct ReplayRouteProjection;
struct ReplayRoutePlane;

ReplayRouteProjection project_replay_route(rust::Slice<const ReplayRouteEntry> entries);

class ReplayRouteIndex
{
 public:
  ReplayRouteIndex(rust::Slice<const ReplayRouteEntry> entries, const ReplayRouteProjection& projection);
  ~ReplayRouteIndex();

  rust::Vec<std::size_t> regions(const std::array<int64_t, 4>& bounds) const;
  rust::Vec<std::size_t> samples(const std::array<int64_t, 4>& bounds, rust::Str layer) const;
  rust::Vec<std::size_t> hotspots(const std::array<int64_t, 4>& bounds) const;
  rust::Vec<std::size_t> hotspots_in_planes(rust::Slice<const ReplayRoutePlane> planes) const;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

std::unique_ptr<ReplayRouteIndex> build_replay_route_index(rust::Slice<const ReplayRouteEntry> entries,
                                                         const ReplayRouteProjection& projection);

}  // namespace chip_view_backend
