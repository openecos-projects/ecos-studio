#include "pin_projection.h"
#include <utility>

#include "context/DatabaseContext.h"
#include "design/DesignStore.h"
#include "library/LibraryStore.h"

namespace chip_view_backend {

void PinProjection::append(const eccdb::DatabaseContext& context, const eccdb::PhysicalDesignService& physical,
                           eccdb::DesignInstanceTermId id)
{
  using namespace eccdb;
  const auto& term = std::as_const(context.design()).netlistStorage().instanceTerm(id);
  const auto& master_term = context.library()->masterTermStorage().masterTerm(term.master_term);
  for (const auto port : master_term.ports) {
    uint32_t rectangle_ordinal = 0;
    uint32_t polygon_ordinal = 0;
    std::optional<std::size_t> via_index;
    const PhysicalGeometryVisitor geometry{
        .rectangle = [&](const PhysicalLayerRect& shape) {
          rectangles.push_back({
              .key = {id.packed(), port.packed(), GeometryShapeKind::kRectangle, rectangle_ordinal++},
              .instance = term.instance.packed(), .layer = shape.layer.packed(), .flags = shape.flags,
              .bounds = shape.rectangle, .via = via_index});
        },
        .polygon = [&](const PhysicalLayerPolygon& shape) {
          const auto ordinal = polygon_ordinal++;
          if (shape.points.empty()) return;
          const auto first = shape.points.front();
          Rect bounds{first.x, first.y, first.x, first.y};
          for (const auto point : shape.points) bounds = bounds.united({point.x, point.y, point.x, point.y});
          polygons.push_back({
              .key = {id.packed(), port.packed(), GeometryShapeKind::kPolygon, ordinal},
              .instance = term.instance.packed(), .layer = shape.layer.packed(), .flags = shape.flags, .bounds = bounds,
              .first_point = vertices.size(), .point_count = shape.points.size(), .via = via_index});
          vertices.insert(vertices.end(), shape.points.begin(), shape.points.end());
        },
        .via = {}};
    auto port_geometry = geometry;
    port_geometry.via = [&](const PhysicalViaPlacement& via) {
      via_index = vias.size();
      vias.push_back(via);
      if (via.tech_via) {
        physical.forEachTechViaGeometry(via.tech_via, via.origin, via.orientation, geometry);
      } else {
        physical.forEachDesignViaGeometry(via.design_via, via.origin, via.orientation, geometry);
      }
      via_index.reset();
    };
    physical.forEachPlacedInstanceMasterPinGeometry(id, port, port_geometry);
  }
}

std::optional<eccdb::Rect> PinProjection::bounds() const
{
  std::optional<eccdb::Rect> combined;
  visit([&](const PinKey&, uint64_t, uint64_t, uint32_t, eccdb::Rect box, auto, auto) {
    combined = combined ? combined->united(box) : box;
  });
  return combined;
}

PinProjection project_instance_pin(const eccdb::DatabaseContext& context, eccdb::DesignInstanceTermId id)
{
  PinProjection result;
  result.append(context, eccdb::PhysicalDesignService{context}, id);
  return result;
}

PinProjection project_instance_pins(const eccdb::DatabaseContext& context,
                                    std::span<const eccdb::DesignInstanceId> instances)
{
  PinProjection result;
  const auto& netlist = std::as_const(context.design()).netlistStorage();
  const auto physical = eccdb::PhysicalDesignService{context};
  for (const auto instance : instances) {
    for (const auto term : netlist.instanceTerms(instance)) result.append(context, physical, term);
  }
  return result;
}

}  // namespace chip_view_backend
