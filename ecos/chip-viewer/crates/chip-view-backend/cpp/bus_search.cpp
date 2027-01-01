#include "bus_search.h"
#include "chip_view_backend.h"
#include "def_floorplan_projection.h"
#include "chip-view-backend/src/bridge.rs.h"

#include <map>
#include <set>
#include <string>

#include "context/DatabaseContext.h"
#include "design/DesignStore.h"
#include "library/LibraryStore.h"
#include "geometry/PhysicalDesignService.h"

namespace chip_view_backend::bus_detail {

NameSearchResult search_shapes(eccdb::DatabaseContext& context, const std::vector<BusEntry>& entries,
                               const NameMatcher& matcher, std::size_t limit,
                               const DefFloorplanProjection& floorplan_projection,
                               const std::function<uint64_t(uint64_t)>& pin_projection)
{
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto& routing = design.routingStorage();
  const auto& constraints = design.constraintStorage();
  const auto& floorplan = design.floorplanStorage();
  const auto* library = context.library();
  std::map<std::string, std::vector<std::size_t>> names;
  std::vector<std::string> fallbacks;
  for (const auto& entry : entries) {
    const auto decision = matcher.decision(::rust::Str{entry.name});
    if (decision == 0) return {};
    if (decision != 2) continue;
    const auto bus_index = fallbacks.size();
    const auto append = [&](const std::string& name) {
      names[name].push_back(bus_index);
      if (const auto slash = name.rfind('/'); slash != std::string::npos) names[name.substr(slash + 1)].push_back(bus_index);
    };
    for (const auto& name : entry.net_names) append(name);
    for (const auto& name : entry.pin_names) append(name);
    fallbacks.push_back(entry.name);
  }
  if (fallbacks.empty()) return {};
  std::vector<bool> produced(fallbacks.size());
  std::set<std::size_t> active_buses;
  std::set<uint64_t> ids;
  bool truncated = false;
  const auto offer = [&](uint64_t id) {
    if (truncated) return;
    for (const auto bus : active_buses) produced[bus] = true;
    ids.insert(id);
    if (ids.size() > limit) {
      ids.erase(std::prev(ids.end()));
      truncated = true;
    }
  };
  const auto matches = [&](const std::string& name) {
    const auto it = names.find(name);
    if (it == names.end()) return false;
    active_buses.insert(it->second.begin(), it->second.end());
    return true;
  };
  const auto collect = [&] {
    for (const auto net_id : netlist.nets()) {
      if (!matcher.current() || truncated) return;
      active_buses.clear();
      bool found = matches(netlist.net(net_id).name);
      if (const auto* aliases = netlist.netAliases(net_id)) {
        for (const auto& alias : aliases->names) found = matches(alias) || found;
      }
      if (!found) continue;
      for (const auto wire_id : routing.wireIds(net_id)) {
        const auto& wire = routing.wire(wire_id);
        for (uint32_t index = 0; index < wire.order.size(); ++index) {
          if (index % 256 == 0 && !matcher.current()) return;
          if (!wire.deleted(index)) offer(eccdb::DesignRoutingStorage::shapeHandle(wire_id, index).packed());
          if (truncated) return;
        }
      }
      floorplan_projection.visit_net(net_id.packed(), [&](const auto& shape) {
        if (!matcher.current() || truncated) return false;
        offer(shape.id);
        return !truncated;
      });
    }
    for (const auto term_id : netlist.blockTerms()) {
      if (!matcher.current() || truncated) return;
      active_buses.clear();
      if (!matches(netlist.blockTerm(term_id).name)) continue;
      for (const auto pin_id : netlist.blockPins(term_id)) {
        floorplan_projection.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignBlockPin),
            pin_id.packed(), [&](const auto& shape) {
              if (!matcher.current() || truncated) return false;
              offer(shape.id);
              return !truncated;
            });
      }
    }
    if (truncated) return;
    for (const auto instance_id : netlist.instances()) {
      if (!matcher.current() || truncated) return;
      const auto& instance = netlist.instance(instance_id);
      if (!eccdb::placedInstanceBounds(design.libraryRegistry(), instance)) continue;
      active_buses.clear();
      if (matches(instance.name)) {
        constexpr uint64_t payload_mask = (uint64_t{1} << 60) - 1;
        offer((uint64_t{2} << 60) | (instance_id.packed() & payload_mask));
        if ((instance.flags & eccdb::DesignInstanceFlag::kHasHalo) != 0) {
          offer((uint64_t{3} << 60) | (instance_id.packed() & payload_mask));
        }
      }
      if (!library || truncated) continue;
      for (const auto term_id : netlist.instanceTerms(instance_id)) {
        if (!matcher.current() || truncated) return;
        const auto& term = netlist.instanceTerm(term_id);
        const auto& master_term = library->masterTermStorage().masterTerm(term.master_term);
        active_buses.clear();
        const auto local = matches(master_term.name);
        const auto qualified = matches(instance.name + "/" + master_term.name);
        if (!master_term.ports.empty() && (local || qualified)) offer(pin_projection(term_id.packed()));
      }
    }
    for (const auto region_id : constraints.regions()) {
      if (!matcher.current() || truncated) return;
      active_buses.clear();
      const auto& region = constraints.region(region_id);
      if (!matches(region.name)) continue;
      floorplan_projection.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignRegion),
          region_id.packed(), [&](const auto& shape) {
            if (!matcher.current() || truncated) return false;
            offer(shape.id);
            return !truncated;
          });
    }
    for (const auto row_id : floorplan.rows()) {
      if (!matcher.current() || truncated) return;
      active_buses.clear();
      if (matches(floorplan.row(row_id).name)) {
        constexpr uint64_t payload_mask = (uint64_t{1} << 60) - 1;
        offer((uint64_t{4} << 60) | (row_id.packed() & payload_mask));
      }
    }
  };
  collect();
  if (!truncated && matcher.current()) {
    names.clear();
    for (std::size_t index = 0; index < fallbacks.size(); ++index) {
      if (!produced[index]) names[fallbacks[index]].push_back(index);
    }
    if (!names.empty()) collect();
  }
  if (!matcher.current()) return {};
  NameSearchResult result{.ids = {}, .truncated = truncated};
  result.ids.reserve(ids.size());
  for (const auto id : ids) result.ids.push_back(id);
  return result;
}

}  // namespace chip_view_backend::bus_detail
