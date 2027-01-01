#pragma once

#include <memory>

#include "common/GeometryTypes.h"
#include "index/SpatialQuery.h"

namespace eccdb {
class DatabaseContext;
struct DesignInstance;
}

namespace chip_view_backend {

eccdb::Rect instance_halo_bounds(eccdb::Rect bounds, const eccdb::DesignInstance& instance);

struct FloorplanProjection
{
  uint64_t owner;
  eccdb::Rect bounds;
  bool halo;
};

class FloorplanProjectionIndex
{
 public:
  FloorplanProjectionIndex();
  ~FloorplanProjectionIndex();
  eccdb::SpatialQueryPrefix<FloorplanProjection> query(
      const eccdb::DatabaseContext& context, eccdb::Rect bounds, bool halos, bool rows,
      std::size_t limit, const std::atomic<bool>* cancel = nullptr) const;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace chip_view_backend
