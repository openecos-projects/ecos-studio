#pragma once

#include "DesignGeometrySpatialIndex.h"
#include "design/DesignStore.h"
#include "design/routing/RouteViaArray.h"
#include "geometry/PhysicalDesignService.h"
#include "routing/RoutingService.h"
#include "routing/RouteContacts.h"
#include <algorithm>
#include <limits>
#include <stdexcept>
#include <variant>

namespace chip_view_backend::route_contacts {

using eccdb::route_contacts::Footprint;
using eccdb::route_contacts::visit_metal;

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
    const auto after = eccdb::route_contacts::translated(before, move.dx, move.dy);
    eccdb::route_contacts::requireInsideDie(physical, after);
    const auto check = [&](uint64_t other_net, Footprint other) {
      if (other.layer == source.layer)
        eccdb::route_contacts::checkContact(other_net == net, before, after, other, other.bounds);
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
