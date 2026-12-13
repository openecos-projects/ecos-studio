#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>

#include "bus_catalog.h"

namespace eccdb { class DatabaseContext; }

namespace chip_view_backend {
struct NameMatcher;
struct NameSearchResult;
class DefFloorplanProjection;

namespace bus_detail {
NameSearchResult search_shapes(eccdb::DatabaseContext& context, const std::vector<BusEntry>& entries,
                               const NameMatcher& matcher, std::size_t limit,
                               const DefFloorplanProjection& floorplan_projection,
                               const std::function<uint64_t(uint64_t)>& pin_projection);
}
}  // namespace chip_view_backend
