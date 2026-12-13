#include "def_floorplan_projection.h"

#include <algorithm>
#include <limits>
#include <map>
#include <mutex>
#include <type_traits>
#include <utility>

#include "context/DatabaseContext.h"
#include "design/DesignStore.h"
#include "index/SpatialRTree.h"
#include "geometry/PhysicalDesignService.h"

namespace chip_view_backend {
using namespace eccdb;

bool DefFloorplanShape::intersects(Rect view, std::span<const uint64_t> layers) const
{
  const auto accepted = [&](uint64_t layer, Rect bounds) {
    return bounds.intersects(view) && (layers.empty() || std::ranges::find(layers, layer) != layers.end());
  };
  if (!via_payload) return accepted(ref.layer, ref.bounds);
  return std::ranges::any_of(via_layers, [&](const auto& layer) { return accepted(layer.first, layer.second); });
}

void DefFloorplanShape::visit_layer_bounds(const std::function<void(uint64_t, Rect)>& visitor) const
{
  if (!via_payload) {
    visitor(ref.layer, ref.bounds);
    return;
  }
  for (const auto& rectangle : via_payload->rectangles) visitor(rectangle.layer, rectangle.rectangle);
  for (const auto& polygon : via_payload->polygons) {
    const auto points = std::span{via_payload->polygon_points}.subspan(polygon.point_offset, polygon.point_count);
    visitor(polygon.layer, pointBounds(points));
  }
}

class DefFloorplanProjection::Impl
{
 public:
  using Tree = detail::SpatialRTree<std::size_t>;
  struct Snapshot
  {
    uint64_t revision;
    uint64_t geometry_epoch;
    std::vector<DefFloorplanShape> shapes;
    std::map<std::pair<uint8_t, uint64_t>, std::vector<std::size_t>> owners;
    std::vector<std::size_t> locations;
    Tree tree;
  };

  explicit Impl(DatabaseContext& context) : context(context) {}

  std::shared_ptr<const Snapshot> snapshot() const
  {
    const std::lock_guard lock(mutex);
    const auto& design = std::as_const(context.design());
    const auto epoch = design.routingStorage().geometryEpoch();
    if (cache && cache->revision == context.revision() && cache->geometry_epoch == epoch) return cache;
    auto next = std::make_shared<Snapshot>();
    next->revision = context.revision();
    next->geometry_epoch = epoch;
    constexpr auto missing = std::numeric_limits<std::size_t>::max();
    next->locations.resize(id_count, missing);
    auto& shapes = next->shapes;
    const auto append = [&](uint8_t domain, uint64_t owner, uint64_t layer, uint32_t flags, uint32_t mask,
                            Rect bounds, std::span<const Point> points,
                            TechViaMasterId tech_via = {}, DesignViaId design_via = {},
                            int32_t spacing = 0, int32_t design_rule_width = 0,
                            GeometryShapeKind source_kind = GeometryShapeKind::kInvalid,
                            uint64_t net = UINT64_MAX, uint64_t via_layer = UINT64_MAX,
                            std::optional<uint64_t> net_serial = {}) -> DefFloorplanShape* {
      if (!bounds.isValid()) return nullptr;
      const auto kind = source_kind != GeometryShapeKind::kInvalid ? source_kind
                          : points.empty() ? GeometryShapeKind::kRectangle : GeometryShapeKind::kPolygon;
      auto& owner_shapes = next->owners[{domain, owner}];
      const auto allocate_id = [&] {
        if (id_count >= (uint64_t{1} << 60)) throw std::length_error("DEF geometry ID space exhausted");
        const auto id = id_count++;
        next->locations.resize(id_count, missing);
        return id;
      };
      uint64_t id;
      if (net_serial) {
        const auto [it, inserted] = net_record_ids.try_emplace({owner, *net_serial}, id_count);
        if (inserted) allocate_id();
        id = it->second;
      } else {
        auto& owner_ids = ids[{domain, owner}];
        const auto ordinal = owner_shapes.size();
        if (ordinal == owner_ids.size()) owner_ids.push_back(allocate_id());
        id = owner_ids[ordinal];
      }
      next->locations[id] = shapes.size();
      owner_shapes.push_back(shapes.size());
      shapes.push_back({{.id = kDefFloorplanTag | id, .kind = static_cast<uint8_t>(kind),
                         .owner_domain = domain, .owner = owner, .net = net,
                         .layer = layer, .bounds = bounds, .flags = flags},
                        {points.begin(), points.end()}, tech_via, design_via, mask, spacing, design_rule_width, via_layer, {}, {}, {}});
      return &shapes.back();
    };
    const auto append_polygons = [&](uint8_t domain, uint64_t owner, uint64_t layer, uint32_t flags, uint32_t mask,
                                     std::span<const Polygon> polygons, int32_t spacing = 0, int32_t design_rule_width = 0) {
      for (const auto& polygon : polygons) {
        if (!polygon.points.empty()) append(domain, owner, layer, flags, mask, polygon.bounds(), polygon.points,
                                    {}, {}, spacing, design_rule_width);
      }
    };
    std::optional<PhysicalDesignService> physical;
    const auto append_via = [&](uint8_t domain, uint64_t owner, uint64_t net, GeometryShapeKind kind,
                                TechViaMasterId tech_via, DesignViaId design_via, std::span<const Point> origins,
                                DesignOrientation orientation, uint32_t flags,
                                uint32_t top_mask, uint32_t cut_mask, uint32_t bottom_mask,
                                std::optional<uint64_t> serial = {}) -> DefFloorplanShape* {
      if (!physical) physical.emplace(context);
      auto payload = std::make_shared<geometry::GeometryPayloadBatch>();
      std::map<uint64_t, Rect> layers;
      const auto include = [&](uint64_t layer, Rect bounds) {
        const auto [it, inserted] = layers.try_emplace(layer, bounds);
        if (!inserted) it->second = it->second.united(bounds);
      };
      const PhysicalGeometryVisitor visitor{
          .rectangle = [&](const PhysicalLayerRect& rect) {
            payload->rectangles.push_back({.header_index = 0, .layer = rect.layer.packed(),
                .rectangle = rect.rectangle, .flags = rect.flags, .mask = rect.mask,
                .spacing = rect.spacing, .design_rule_width = rect.design_rule_width,
                .route_attributes = std::nullopt});
            include(rect.layer.packed(), rect.rectangle);
          },
          .polygon = [&](const PhysicalLayerPolygon& polygon) {
            if (polygon.points.empty()) return;
            payload->polygons.push_back({.header_index = 0, .layer = polygon.layer.packed(),
                .point_offset = static_cast<uint32_t>(payload->polygon_points.size()),
                .point_count = static_cast<uint32_t>(polygon.points.size()),
                .flags = polygon.flags, .mask = polygon.mask, .spacing = polygon.spacing,
                .design_rule_width = polygon.design_rule_width, .route_attributes = std::nullopt});
            payload->polygon_points.insert(payload->polygon_points.end(), polygon.points.begin(), polygon.points.end());
            include(polygon.layer.packed(), pointBounds(polygon.points));
          }, .via = {}};
      for (const auto origin : origins) {
        payload->vias.push_back({.header_index = 0, .origin = origin,
            .tech_via = tech_via ? tech_via.packed() : UINT64_MAX,
            .design_via = design_via ? design_via.packed() : UINT64_MAX,
            .orientation = static_cast<uint8_t>(orientation), .flags = flags,
            .top_mask = top_mask, .cut_mask = cut_mask, .bottom_mask = bottom_mask,
            .route_attributes = std::nullopt});
        if (tech_via) physical->forEachTechViaGeometry(tech_via, origin, orientation, visitor);
        else physical->forEachDesignViaGeometry(design_via, origin, orientation, visitor);
      }
      if (layers.empty()) return nullptr;
      auto bounds = layers.begin()->second;
      for (const auto& layer : layers) bounds = bounds.united(layer.second);
      auto* shape = append(domain, owner, UINT64_MAX, flags, 0, bounds, {}, tech_via, design_via,
                           0, 0, kind, net, UINT64_MAX, serial);
      shape->via_payload = std::move(payload);
      shape->via_layers.assign(layers.begin(), layers.end());
      return shape;
    };
    const auto append_boundary = [&](GeometryOwnerDomain domain, std::span<const Point> points) {
      if (points.size() < 2) return;
      append(static_cast<uint8_t>(domain), design.rootId().packed(), 0, 0, 0, pointBounds(points),
             points.size() == 2 ? std::span<const Point>{} : points, {}, {}, 0, 0, GeometryShapeKind::kBoundary);
    };
    if (design.globalStorage().hasDieArea()) {
      append_boundary(GeometryOwnerDomain::kDesignDieArea, design.globalStorage().dieBoundary());
    }
    if (design.floorplanStorage().hasCoreArea()) {
      append_boundary(GeometryOwnerDomain::kDesignCoreArea, design.floorplanStorage().coreBoundary());
    }
    const auto instances = design.netlistStorage().instances();
    for (const auto id : instances) {
      for (const auto rect : design.netlistStorage().instance(id).region_bounds) {
        append(static_cast<uint8_t>(GeometryOwnerDomain::kDesignInstance), id.packed(), 0, 0, 0, rect, {});
      }
    }
    const auto& constraints = design.constraintStorage();
    for (const auto id : constraints.regions()) {
      for (const auto rect : constraints.region(id).rectangles) {
        append(static_cast<uint8_t>(GeometryOwnerDomain::kDesignRegion), id.packed(), 0, 0, 0, rect, {});
      }
    }
    for (const auto id : constraints.blockages()) {
      const auto& blockage = constraints.blockage(id);
      const auto domain = static_cast<uint8_t>(GeometryOwnerDomain::kDesignBlockage);
      const auto layer = blockage.layer ? static_cast<uint64_t>(blockage.layer.packed()) : uint64_t{0};
      for (const auto rect : blockage.geometry.rects) {
        append(domain, id.packed(), layer, blockage.flags, blockage.mask, rect, {}, {}, {},
               blockage.spacing, blockage.design_rule_width);
      }
      append_polygons(domain, id.packed(), layer, blockage.flags, blockage.mask, blockage.geometry.polygons,
                      blockage.spacing, blockage.design_rule_width);
    }
    for (const auto id : design.fillStorage().fills()) {
      const auto& fill = design.fillStorage().fill(id);
      const auto domain = static_cast<uint8_t>(GeometryOwnerDomain::kDesignFill);
      if (fill.isVia()) {
        if (!physical) physical.emplace(context);
        const PhysicalGeometryVisitor visitor{
            .rectangle = [&](const PhysicalLayerRect& rect) {
              append(domain, id.packed(), rect.layer.packed(), fill.flags, fill.mask, rect.rectangle, {}, fill.tech_via, fill.design_via);
            },
            .polygon = [&](const PhysicalLayerPolygon& polygon) {
              if (!polygon.points.empty()) {
                append(domain, id.packed(), polygon.layer.packed(), fill.flags, fill.mask, pointBounds(polygon.points),
                       polygon.points, fill.tech_via, fill.design_via);
              }
            },
            .via = {}};
        for (const auto origin : fill.origins) {
          if (fill.tech_via) physical->forEachTechViaGeometry(fill.tech_via, origin, DesignOrientation::kN, visitor);
          else if (fill.design_via) physical->forEachDesignViaGeometry(fill.design_via, origin, DesignOrientation::kN, visitor);
        }
        continue;
      }
      for (const auto rect : fill.geometry.rects) {
        append(domain, id.packed(), fill.layer.packed(), fill.flags, fill.mask, rect, {});
      }
      append_polygons(domain, id.packed(), fill.layer.packed(), fill.flags, fill.mask, fill.geometry.polygons);
    }
    for (const auto net : design.netlistStorage().nets()) {
      for (const auto& record : design.routingStorage().netShapes(net)) {
        std::visit([&](const auto& value) {
          using Value = std::remove_cvref_t<decltype(value)>;
          constexpr auto domain = static_cast<uint8_t>(GeometryOwnerDomain::kDesignNet);
          DefFloorplanShape* shape = nullptr;
          if constexpr (std::is_same_v<Value, DesignNetRectangle>) {
            shape = append(domain, net.packed(), value.layer.packed(), value.flags, value.mask,
                           value.rectangle, {}, {}, {}, 0, 0, GeometryShapeKind::kRectangle,
                           net.packed(), UINT64_MAX, record.id.value);
          } else if constexpr (std::is_same_v<Value, DesignNetPolygon>) {
            if (!value.points.empty()) shape = append(domain, net.packed(), value.layer.packed(), value.flags, value.mask,
                pointBounds(value.points), value.points, {}, {}, 0, 0, GeometryShapeKind::kPolygon,
                net.packed(), UINT64_MAX, record.id.value);
          } else {
            shape = append_via(domain, net.packed(), net.packed(), GeometryShapeKind::kNetVia,
                value.tech_via, value.design_via, value.origins, value.orientation, value.flags,
                value.top_mask, value.cut_mask, value.bottom_mask, record.id.value);
          }
          if (shape) shape->net_attributes = DefNetShapeAttributes{
              static_cast<uint8_t>(value.route_status), value.shield_net, value.shape};
        }, record.shape);
      }
      for (const auto& guide : design.guideStorage().guides(net)) {
        append(static_cast<uint8_t>(GeometryOwnerDomain::kDesignGuide), net.packed(), guide.layer.packed(),
               guide.flags, 0, guide.box, {}, {}, {}, 0, 0, GeometryShapeKind::kGuide, net.packed(),
               guide.via_layer ? guide.via_layer.packed() : UINT64_MAX);
      }
      for (const auto& track : design.guideStorage().trackAssignments(net)) {
        append(static_cast<uint8_t>(GeometryOwnerDomain::kDesignTrackAssignment), net.packed(), track.layer.packed(),
               0, 0, track.box, {}, {}, {}, 0, 0, GeometryShapeKind::kTrackAssignment, net.packed());
      }
    }
    for (const auto term_id : design.netlistStorage().blockTerms()) {
      const auto& term = design.netlistStorage().blockTerm(term_id);
      const auto net = term.net ? term.net : term.special_net;
      for (const auto pin_id : term.pins) {
        if (!physical) physical.emplace(context);
        const auto domain = static_cast<uint8_t>(GeometryOwnerDomain::kDesignBlockPin);
        physical->forEachBlockPinGeometry(pin_id, {
            .rectangle = [&](const PhysicalLayerRect& rect) {
              append(domain, pin_id.packed(), rect.layer.packed(), rect.flags, rect.mask, rect.rectangle, {},
                     {}, {}, rect.spacing, rect.design_rule_width, GeometryShapeKind::kRectangle,
                     net ? net.packed() : UINT64_MAX);
            },
            .polygon = [&](const PhysicalLayerPolygon& polygon) {
              if (!polygon.points.empty()) {
                append(domain, pin_id.packed(), polygon.layer.packed(), polygon.flags, polygon.mask,
                       pointBounds(polygon.points), polygon.points, {}, {}, polygon.spacing,
                       polygon.design_rule_width, GeometryShapeKind::kPolygon, net ? net.packed() : UINT64_MAX);
              }
            },
            .via = [&](const PhysicalViaPlacement& via) {
              append_via(domain, pin_id.packed(), net ? net.packed() : UINT64_MAX, GeometryShapeKind::kPinVia,
                  via.tech_via, via.design_via, {&via.origin, 1}, via.orientation, via.flags,
                  via.top_mask, via.cut_mask, via.bottom_mask);
            }});
      }
    }
    if (const auto* ext = design.floorplanStorage().defExtensions()) {
      for (std::size_t i = 0; i < ext->slots.size(); ++i) {
        const auto& slot = ext->slots[i];
        for (const auto bounds : slot.geometry.rects) append(kSlotOwner, i, slot.layer.packed(), 0, 0, bounds, {});
        append_polygons(kSlotOwner, i, slot.layer.packed(), 0, 0, slot.geometry.polygons);
      }
    }
    std::vector<Tree::value_type> boxes;
    boxes.reserve(shapes.size());
    for (std::size_t i = 0; i < shapes.size(); ++i) boxes.emplace_back(detail::spatialBox(shapes[i].ref.bounds), i);
    next->tree = Tree{boxes.begin(), boxes.end()};
    cache = next;
    return next;
  }

  DatabaseContext& context;
  mutable std::mutex mutex;
  mutable std::shared_ptr<const Snapshot> cache;
  // Source ordinals are local to an owner. Adding a different owner must not
  // retarget a selected projection; removed records are absent from locations.
  mutable std::map<std::pair<uint8_t, uint64_t>, std::vector<uint64_t>> ids;
  mutable std::map<std::pair<uint64_t, uint64_t>, uint64_t> net_record_ids;
  mutable uint64_t id_count = 0;
};

DefFloorplanProjection::DefFloorplanProjection(DatabaseContext& context) : impl_(std::make_unique<Impl>(context)) {}
DefFloorplanProjection::~DefFloorplanProjection() = default;

std::optional<DefFloorplanShape> DefFloorplanProjection::find(uint64_t id) const
{
  if (!contains_id(id)) return std::nullopt;
  const auto snapshot = impl_->snapshot();
  const auto slot = id ^ kDefFloorplanTag;
  if (slot >= snapshot->locations.size() || snapshot->locations[slot] == std::numeric_limits<std::size_t>::max()) {
    return std::nullopt;
  }
  return snapshot->shapes[snapshot->locations[slot]];
}

SpatialQueryPrefix<geometry::GeometryShapeRef> DefFloorplanProjection::query(
    Rect view, std::span<const uint64_t> layers, uint32_t owner_domains, std::size_t limit, SpatialCancel cancel,
    const std::function<bool(const geometry::GeometryShapeRef&)>& accepts) const
{
  SpatialQueryPrefix<geometry::GeometryShapeRef> result;
  result.cancelled = cancel.requested();
  if (result.cancelled || owner_domains == 0) return result;
  const auto snapshot = impl_->snapshot();
  for (auto it = snapshot->tree.qbegin(boost::geometry::index::intersects(detail::spatialBox(view.normalized())));
       it != snapshot->tree.qend(); ++it) {
    if (cancel.requested()) { result.cancelled = true; break; }
    const auto& shape = snapshot->shapes[it->second];
    const auto& ref = shape.ref;
    if ((owner_domains & (uint32_t{1} << ref.owner_domain)) == 0) continue;
    if (!shape.intersects(view.normalized(), layers)) continue;
    if (accepts && !accepts(ref)) continue;
    if (result.handles.size() == limit) { result.truncated = true; break; }
    result.handles.push_back(ref);
  }
  result.cancelled |= cancel.requested();
  std::ranges::sort(result.handles, {}, &geometry::GeometryShapeRef::id);
  return result;
}

geometry::GeometryPayloadBatch DefFloorplanProjection::payload(
    std::span<const uint64_t> ids, std::span<const uint64_t> layers) const
{
  geometry::GeometryPayloadBatch batch;
  batch.geometry_epoch = std::as_const(impl_->context.design()).routingStorage().geometryEpoch();
  if (ids.empty()) return batch;
  const auto snapshot = impl_->snapshot();
  const auto checked = [](std::size_t count) {
    if (count > UINT32_MAX) throw std::length_error("DEF geometry projection exceeds a 32-bit batch index");
    return static_cast<uint32_t>(count);
  };
  for (const auto id : ids) {
    const auto slot = id ^ kDefFloorplanTag;
    if (!contains_id(id) || slot >= snapshot->locations.size()
        || snapshot->locations[slot] == std::numeric_limits<std::size_t>::max()) continue;
    const auto& shape = snapshot->shapes[snapshot->locations[slot]];
    if (!shape.intersects(shape.ref.bounds, layers)) continue;
    const auto header = checked(batch.headers.size());
    batch.headers.push_back(shape.ref);
    if (shape.via_payload) {
      const auto& source = *shape.via_payload;
      for (auto via : source.vias) {
        via.header_index = header;
        batch.vias.push_back(std::move(via));
      }
      const auto visible = [&](uint64_t layer) {
        return layers.empty() || std::ranges::find(layers, layer) != layers.end();
      };
      for (auto rectangle : source.rectangles) {
        if (!visible(rectangle.layer)) continue;
        rectangle.header_index = header;
        batch.rectangles.push_back(std::move(rectangle));
      }
      for (auto polygon : source.polygons) {
        if (!visible(polygon.layer)) continue;
        const auto points = std::span{source.polygon_points}.subspan(polygon.point_offset, polygon.point_count);
        polygon.header_index = header;
        polygon.point_offset = checked(batch.polygon_points.size());
        batch.polygon_points.insert(batch.polygon_points.end(), points.begin(), points.end());
        batch.polygons.push_back(std::move(polygon));
      }
    } else if (shape.points.empty()) {
      batch.rectangles.push_back({.header_index = header, .layer = shape.ref.layer, .rectangle = shape.ref.bounds,
                                  .via_layer = shape.via_layer, .flags = shape.ref.flags, .mask = shape.mask, .spacing = shape.spacing,
                                  .design_rule_width = shape.design_rule_width, .route_attributes = std::nullopt});
    } else {
      batch.polygons.push_back({.header_index = header, .layer = shape.ref.layer,
                                .point_offset = checked(batch.polygon_points.size()),
                                .point_count = checked(shape.points.size()), .flags = shape.ref.flags,
                                .mask = shape.mask, .spacing = shape.spacing,
                                .design_rule_width = shape.design_rule_width, .route_attributes = std::nullopt});
      batch.polygon_points.insert(batch.polygon_points.end(), shape.points.begin(), shape.points.end());
    }
  }
  return batch;
}

void DefFloorplanProjection::visit(const std::function<void(const geometry::GeometryShapeRef&)>& visitor) const
{
  const auto snapshot = impl_->snapshot();
  for (const auto& shape : snapshot->shapes) visitor(shape.ref);
}

void DefFloorplanProjection::visit_layer_bounds(
    const std::function<void(const geometry::GeometryShapeRef&, uint64_t, Rect)>& visitor) const
{
  const auto snapshot = impl_->snapshot();
  for (const auto& shape : snapshot->shapes) {
    shape.visit_layer_bounds([&](uint64_t layer, Rect bounds) { visitor(shape.ref, layer, bounds); });
  }
}

bool DefFloorplanProjection::visit_owner(
    uint8_t domain, uint64_t owner, const std::function<bool(const geometry::GeometryShapeRef&)>& visitor) const
{
  const auto snapshot = impl_->snapshot();
  const auto found = snapshot->owners.find({domain, owner});
  if (found != snapshot->owners.end()) {
    for (const auto index : found->second) {
      if (!visitor(snapshot->shapes[index].ref)) return false;
    }
  }
  return true;
}

bool DefFloorplanProjection::visit_net(
    uint64_t net, const std::function<bool(const geometry::GeometryShapeRef&)>& visitor, bool include_pins) const
{
  if (!visit_owner(static_cast<uint8_t>(GeometryOwnerDomain::kDesignNet), net, visitor)
      || !visit_owner(static_cast<uint8_t>(GeometryOwnerDomain::kDesignGuide), net, visitor)
      || !visit_owner(static_cast<uint8_t>(GeometryOwnerDomain::kDesignTrackAssignment), net, visitor)) return false;
  if (!include_pins) return true;
  const auto id = DesignNetId{static_cast<DesignEntity>(net)};
  const auto& netlist = std::as_const(impl_->context.design()).netlistStorage();
  if (!netlist.contains(id)) return true;
  for (const auto term : netlist.blockTerms(id)) {
    for (const auto pin : netlist.blockPins(term)) {
      if (!visit_owner(static_cast<uint8_t>(GeometryOwnerDomain::kDesignBlockPin), pin.packed(), visitor)) return false;
    }
  }
  return true;
}
}  // namespace chip_view_backend
