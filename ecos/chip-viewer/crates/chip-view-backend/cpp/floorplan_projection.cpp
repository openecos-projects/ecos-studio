#include "floorplan_projection.h"

#include <algorithm>
#include <mutex>
#include <optional>
#include <tuple>
#include <vector>

#include "context/DatabaseContext.h"
#include "design/DesignStore.h"
#include "design/netlist/storage/DesignInstanceSpatialIndex.h"
#include "index/SpatialRTree.h"

namespace chip_view_backend {

eccdb::Rect instance_halo_bounds(eccdb::Rect bounds, const eccdb::DesignInstance& instance)
{
  const auto clip = [](int64_t value) {
    return static_cast<int32_t>(std::clamp(value, int64_t{INT32_MIN}, int64_t{INT32_MAX}));
  };
  return {
      clip(int64_t{bounds.ll_x} - instance.halo.left),
      clip(int64_t{bounds.ll_y} - instance.halo.bottom),
      clip(int64_t{bounds.ur_x} + instance.halo.right),
      clip(int64_t{bounds.ur_y} + instance.halo.top),
  };
}

class FloorplanProjectionIndex::Impl
{
 public:
  using Tree = eccdb::detail::SpatialRTree<uint64_t>;
  using HaloVersion = std::pair<uint64_t, uint64_t>;

  std::mutex mutex;
  std::optional<HaloVersion> halo_version;
  std::optional<uint64_t> row_revision;
  Tree halos;
  Tree rows;
};

FloorplanProjectionIndex::FloorplanProjectionIndex() : impl_(std::make_unique<Impl>()) {}
FloorplanProjectionIndex::~FloorplanProjectionIndex() = default;

eccdb::SpatialQueryPrefix<FloorplanProjection> FloorplanProjectionIndex::query(
    const eccdb::DatabaseContext& context, eccdb::Rect bounds, bool halos, bool rows,
    std::size_t limit, const std::atomic<bool>* cancel) const
{
  using namespace eccdb;
  SpatialQueryPrefix<FloorplanProjection> result;
  const auto cancelled = [&] { return cancel && cancel->load(std::memory_order_relaxed); };
  result.cancelled = cancelled();
  if (result.cancelled || !bounds.isValid() || (!halos && !rows)) return result;

  const auto& design = context.design();
  const auto revision = context.revision();
  const Impl::HaloVersion halo_version{revision, design.designRegistry().instancesEpoch()};
  const std::lock_guard lock(impl_->mutex);
  if (halos && impl_->halo_version != halo_version) {
    std::vector<Impl::Tree::value_type> halo_boxes;
    const auto instances = design.designRegistry().registry().view<const DesignInstance>();
    for (const auto entity : instances) {
      if (cancelled()) { result.cancelled = true; return result; }
      const auto& instance = instances.get<const DesignInstance>(entity);
      if (!(instance.flags & DesignInstanceFlag::kHasHalo)) continue;
      if (const auto footprint = placedInstanceBounds(design.libraryRegistry(), instance)) {
        const auto halo = instance_halo_bounds(*footprint, instance);
        if (halo.isValid()) halo_boxes.emplace_back(detail::spatialBox(halo), DesignInstanceId{entity}.packed());
      }
    }
    Impl::Tree next{halo_boxes.begin(), halo_boxes.end()};
    impl_->halo_version.reset();
    impl_->halos = std::move(next);
    impl_->halo_version = halo_version;
  }
  if (rows && impl_->row_revision != revision) {
    std::vector<Impl::Tree::value_type> row_boxes;
    const auto& floorplan = design.floorplanStorage();
    for (const auto id : floorplan.rows()) {
      if (cancelled()) { result.cancelled = true; return result; }
      const auto row = floorplan.rowBounds(id);
      if (row.isValid()) row_boxes.emplace_back(detail::spatialBox(row), id.packed());
    }
    Impl::Tree next{row_boxes.begin(), row_boxes.end()};
    impl_->row_revision.reset();
    impl_->rows = std::move(next);
    impl_->row_revision = revision;
  }

  const auto append = [&](const Impl::Tree& tree, bool halo) {
    for (auto it = tree.qbegin(boost::geometry::index::intersects(detail::spatialBox(bounds))); it != tree.qend(); ++it) {
      if (cancelled()) { result.cancelled = true; return; }
      if (result.handles.size() == limit) { result.truncated = true; return; }
      const auto& [box, owner] = *it;
      const auto& lo = box.min_corner();
      const auto& hi = box.max_corner();
      result.handles.push_back({owner, {static_cast<int32_t>(lo.get<0>()), static_cast<int32_t>(lo.get<1>()),
                                       static_cast<int32_t>(hi.get<0>()), static_cast<int32_t>(hi.get<1>())}, halo});
    }
  };
  if (halos) append(impl_->halos, true);
  if (rows && !result.cancelled && !result.truncated) append(impl_->rows, false);
  result.cancelled |= cancelled();
  std::ranges::sort(result.handles, [](const auto& a, const auto& b) {
    return std::tuple{!a.halo, a.owner} < std::tuple{!b.halo, b.owner};
  });
  return result;
}

}  // namespace chip_view_backend
