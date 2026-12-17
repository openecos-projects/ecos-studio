#pragma once

#include "DesignGeometrySpatialIndex.h"
#include "design/DesignStore.h"
#include "design/routing/RouteViaArray.h"
#include "geometry/PhysicalDesignService.h"
#include "routing/RoutingService.h"
#include <algorithm>
#include <limits>
#include <stdexcept>
#include <variant>

namespace chip_view_backend::route_contacts {

struct Footprint {
  uint64_t layer;
  eccdb::Rect bounds;
  bool polygon = false;
};

// Keep each via layer and array element separate. The envelope spans empty space.
template <class Visit>
void visit_metal(const eccdb::DesignRoutingStorage& storage, const eccdb::PhysicalDesignService& physical,
                 eccdb::ShapeHandle id, Visit visit)
{
  const auto shape = storage.shape(id);
  if (const auto* route = std::get_if<eccdb::DesignRouteVia>(&shape.geometry)) {
    const auto& via = route->via;
    bool emitted = false;
    const eccdb::PhysicalGeometryVisitor geometry{
        .rectangle = [&](const eccdb::PhysicalLayerRect& rect) {
          emitted = true;
          visit(Footprint{rect.layer.packed(), rect.rectangle});
        },
        .polygon = [](const eccdb::PhysicalLayerPolygon&) {
          throw std::invalid_argument("Cannot validate a polygonal via contact");
        },
        .via = {}};
    eccdb::forEachRouteViaOrigin(*route, [&](eccdb::Point origin) {
      if (via.tech_via) physical.forEachTechViaGeometry(via.tech_via, origin, via.orientation, geometry);
      else if (via.design_via) physical.forEachDesignViaGeometry(via.design_via, origin, via.orientation, geometry);
    });
    if (!emitted) throw std::invalid_argument("Cannot validate route contacts without via geometry");
  } else {
    if (const auto* segment = std::get_if<eccdb::DesignRouteSegment>(&shape.geometry)) {
      const auto a = segment->begin.position;
      const auto b = segment->end.position;
      if (a.x != b.x && a.y != b.y)
        throw std::invalid_argument("Cannot validate contacts on a diagonal wire");
    }
    if (!shape.layer) throw std::invalid_argument("Missing route layer");
    visit(Footprint{shape.layer.packed(), storage.shapeBoundingBox(id)});
  }
}

// Called with the session read or write guard held. No edit, undo record or
// observer notification is published until every contact has been checked.
template <class SessionState>
eccdb::Rect validate(SessionState& state, const eccdb::RouteTranslation& move)
{
  const auto preview = eccdb::RoutingService{state.context}.previewTranslation(move);
  if (!move.dx && !move.dy) return preview;
  const auto& design = state.context.design();
  const auto& storage = design.routingStorage();
  const eccdb::PhysicalDesignService physical{state.context};
  const auto net_id = storage.wire(storage.shape(move.shape).wire).net;
  const auto net = net_id.packed();
  const auto use = design.netlistStorage().net(net_id).use;
  const bool power = use == eccdb::DesignSignalUse::kPower || use == eccdb::DesignSignalUse::kGround;
  visit_metal(storage, physical, move.shape, [&](Footprint source) {
    const auto& before = source.bounds;
    const eccdb::Rect after{static_cast<int32_t>(before.ll_x + move.dx), static_cast<int32_t>(before.ll_y + move.dy),
                            static_cast<int32_t>(before.ur_x + move.dx), static_cast<int32_t>(before.ur_y + move.dy)};
    const auto check = [&](uint64_t other_net, Footprint other) {
      if (other.layer != source.layer) return;
      if (other_net == net) {
        if (!before.intersects(other.bounds)) return;
        // A polygon's bounding box cannot prove that the new contact is real.
        if (other.polygon) throw std::invalid_argument("Cannot validate a polygon contact");
        const auto& b = other.bounds;
        const bool point_only = std::max(after.ll_x, b.ll_x) == std::min(after.ur_x, b.ur_x)
                                && std::max(after.ll_y, b.ll_y) == std::min(after.ur_y, b.ur_y);
        if (!after.intersects(b) || point_only)
          throw std::invalid_argument("Move would disconnect a wire, via or pin on the same net");
      } else if (after.intersects(other.bounds)) {
        throw std::invalid_argument("Move would short another net or touch an unconnected pin");
      }
    };
    state.check_route_obstructions(source.layer, after);
    for (const auto box : {before, after}) {
      for (const auto id : state.shape_index.query(box)) {
        if (id == move.shape) continue;
        const auto other_net = storage.wire(eccdb::DesignRoutingStorage::shapeWire(id)).net.packed();
        visit_metal(storage, physical, id, [&](Footprint other) { check(other_net, other); });
      }
      using enum eccdb::GeometryOwnerDomain;
      using enum eccdb::GeometryShapeKind;
      const auto fixed = state.def_floorplan.query(box, {}, UINT32_MAX, std::numeric_limits<std::size_t>::max());
      for (const auto& ref : fixed.handles) {
        const auto owner = static_cast<eccdb::GeometryOwnerDomain>(ref.owner_domain);
        if (owner == kDesignBlockage) {
          if (ref.layer != source.layer || !after.intersects(ref.bounds)) continue;
          const auto id = eccdb::DesignBlockageId{static_cast<eccdb::DesignEntity>(ref.owner)};
          const auto& blockage = design.constraintStorage().blockage(id);
          if (blockage.kind == eccdb::DesignBlockageKind::kRouting &&
              !(power && (blockage.flags & eccdb::DesignBlockageFlag::kExceptPgNet)))
            throw std::invalid_argument("Move would touch a routing blockage");
          continue;
        }
        if (owner != kDesignBlockPin && owner != kDesignNet && owner != kDesignFill) continue;
        const auto kind = static_cast<eccdb::GeometryShapeKind>(ref.kind);
        if (kind == kPinVia || kind == kNetVia) {
          const auto shape = state.def_floorplan.find(ref.id);
          if (!shape || !shape->via_payload || !shape->via_payload->polygons.empty())
            throw std::invalid_argument("Cannot validate DEF via geometry");
          for (const auto& rect : shape->via_payload->rectangles)
            check(ref.net, {rect.layer, rect.rectangle});
        } else {
          check(ref.net, {ref.layer, ref.bounds, kind == kPolygon});
        }
      }
      state.visit_viewport_pins({box.ll_x, box.ll_y, box.ur_x, box.ur_y}, {}, [&](const auto& ref, auto points) {
        check(ref.net, {ref.layer, ref.bounds, !points.empty()});
      });
    }
  });
  return preview;
}

}  // namespace chip_view_backend::route_contacts
