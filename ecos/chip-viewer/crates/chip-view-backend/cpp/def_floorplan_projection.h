#pragma once

#include <functional>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <utility>
#include <vector>

#include "geometry_projection.h"
#include "tech/via_master/model/ViaMasterComponents.h"

namespace chip_view_backend {

inline constexpr uint64_t kDefFloorplanTag = uint64_t{7} << 60;
inline constexpr uint8_t kSlotOwner = 16;

struct DefNetShapeAttributes
{
  uint8_t route_status = 0;
  std::string shield_net;
  std::string shape;
};

struct DefFloorplanShape
{
  geometry::GeometryShapeRef ref;
  std::vector<eccdb::Point> points;
  eccdb::TechViaMasterId tech_via;
  eccdb::DesignViaId design_via;
  uint32_t mask = 0;
  int32_t spacing = 0;
  int32_t design_rule_width = 0;
  uint64_t via_layer = UINT64_MAX;
  std::shared_ptr<const geometry::GeometryPayloadBatch> via_payload;
  std::vector<std::pair<uint64_t, eccdb::Rect>> via_layers;
  std::optional<DefNetShapeAttributes> net_attributes;

  bool intersects(eccdb::Rect view, std::span<const uint64_t> layers) const;
  void visit_layer_bounds(const std::function<void(uint64_t, eccdb::Rect)>& visitor) const;
};

class DefFloorplanProjection
{
 public:
  explicit DefFloorplanProjection(eccdb::DatabaseContext& context);
  ~DefFloorplanProjection();

  static bool contains_id(uint64_t id) { return (id >> 60) == (kDefFloorplanTag >> 60); }
  std::optional<DefFloorplanShape> find(uint64_t id) const;
  eccdb::SpatialQueryPrefix<geometry::GeometryShapeRef> query(
      eccdb::Rect view, std::span<const uint64_t> layers, uint32_t owner_domains,
      std::size_t limit, eccdb::SpatialCancel cancel = {},
      const std::function<bool(const geometry::GeometryShapeRef&)>& accepts = {}) const;
  geometry::GeometryPayloadBatch payload(std::span<const uint64_t> ids, std::span<const uint64_t> layers = {}) const;
  void visit(const std::function<void(const geometry::GeometryShapeRef&)>& visitor) const;
  void visit_layer_bounds(const std::function<void(const geometry::GeometryShapeRef&, uint64_t, eccdb::Rect)>& visitor) const;
  bool visit_owner(uint8_t domain, uint64_t owner,
                   const std::function<bool(const geometry::GeometryShapeRef&)>& visitor) const;
  bool visit_net(uint64_t net, const std::function<bool(const geometry::GeometryShapeRef&)>& visitor,
                  bool include_pins = false) const;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace chip_view_backend
