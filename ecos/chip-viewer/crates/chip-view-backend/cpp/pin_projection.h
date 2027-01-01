#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <tuple>
#include <vector>

#include "geometry/PhysicalDesignService.h"

namespace chip_view_backend {

using PinKey = std::tuple<uint64_t, uint64_t, eccdb::GeometryShapeKind, uint32_t>;

inline PinKey pin_term_key(eccdb::DesignInstanceTermId term)
{
  return {term.packed(), UINT64_MAX, eccdb::GeometryShapeKind::kInvalid, 0};
}

// Detached render components. A handle identifies one rectangle or polygon of
// a placed PORT, or the entire terminal for search and clock highlighting.
class PinProjection
{
 public:
  template <typename Visit>
  void visit(Visit&& visitor) const
  {
    for (const auto& component : rectangles) {
      visitor(component.key, component.instance, component.layer, component.flags, component.bounds,
              std::span<const eccdb::Point>{}, component.via);
    }
    for (const auto& component : polygons) {
      const auto points = std::span<const eccdb::Point>{vertices}.subspan(component.first_point, component.point_count);
      visitor(component.key, component.instance, component.layer, component.flags, component.bounds, points, component.via);
    }
  }

  [[nodiscard]] std::optional<eccdb::Rect> bounds() const;
  std::vector<eccdb::PhysicalViaPlacement> vias;

 private:
  struct Component
  {
    PinKey key;
    uint64_t instance;
    uint64_t layer;
    uint32_t flags;
    eccdb::Rect bounds;
    std::size_t first_point = 0;
    std::size_t point_count = 0;
    std::optional<std::size_t> via;
  };

  void append(const eccdb::DatabaseContext& context, const eccdb::PhysicalDesignService& physical,
              eccdb::DesignInstanceTermId id);

  friend PinProjection project_instance_pin(const eccdb::DatabaseContext&, eccdb::DesignInstanceTermId);
  friend PinProjection project_instance_pins(const eccdb::DatabaseContext&, std::span<const eccdb::DesignInstanceId>);

  std::vector<Component> rectangles;
  std::vector<Component> polygons;
  std::vector<eccdb::Point> vertices;
};

[[nodiscard]] PinProjection project_instance_pin(const eccdb::DatabaseContext& context, eccdb::DesignInstanceTermId id);
[[nodiscard]] PinProjection project_instance_pins(const eccdb::DatabaseContext& context,
                                                 std::span<const eccdb::DesignInstanceId> instances);

}  // namespace chip_view_backend
