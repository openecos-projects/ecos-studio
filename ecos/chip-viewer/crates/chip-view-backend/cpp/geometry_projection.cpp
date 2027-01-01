// SPDX-License-Identifier: MulanPSL-2.0
// Copyright (c) 2023-2025 Peng Cheng Laboratory; Copyright (c) 2023-2025 Institute of Computing Technology, Chinese Academy of Sciences; Copyright (c) 2023-2025 Beijing Institute of Open Source Chip

#include "geometry_projection.h"

#include <algorithm>
#include <array>
#include <cstddef>
#include <functional>
#include <iterator>
#include <limits>
#include <optional>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>

#include "context/DatabaseContext.h"
#include "design/DesignStore.h"
#include "design/netlist/model/NetlistComponents.h"
#include "design/routing/component/RoutingComponents.h"
#include "design/routing/storage/DesignRoutingStorage.h"
#include "design/routing/via/ViaComponents.h"
#include "design/routing/via/GeneratedViaGeometry.h"
#include "design/GeometryTransform.h"
#include "library/LibraryStore.h"
#include "service/geometry/PhysicalDesignService.h"
#include "tech/TechStore.h"
#include "tech/non_default_rule/model/NonDefaultRuleComponents.h"
#include "tech/routing_layer/model/RoutingLayerComponents.h"

namespace chip_view_backend::geometry {
using namespace eccdb;
namespace {

constexpr uint64_t kNoId = std::numeric_limits<uint64_t>::max();

template <typename Id>
[[nodiscard]] uint64_t packedOrNone(Id id) noexcept
{
  return id ? static_cast<uint64_t>(id.packed()) : kNoId;
}

[[nodiscard]] uint32_t checkedIndex(std::size_t value, const char* field)
{
  if (value > std::numeric_limits<uint32_t>::max()) {
    throw std::overflow_error(std::string{"geometry payload "} + field + " exceeds uint32 range");
  }
  return static_cast<uint32_t>(value);
}

template <typename Transform>
[[nodiscard]] Rect transformRectangle(Rect rectangle, Transform&& transform)
{
  const std::array corners{std::invoke(transform, Point{.x = rectangle.ll_x, .y = rectangle.ll_y}),
                           std::invoke(transform, Point{.x = rectangle.ll_x, .y = rectangle.ur_y}),
                           std::invoke(transform, Point{.x = rectangle.ur_x, .y = rectangle.ll_y}),
                           std::invoke(transform, Point{.x = rectangle.ur_x, .y = rectangle.ur_y})};
  return pointBounds(corners);
}

[[nodiscard]] Point offsetPoint(Point point, int64_t dx, int64_t dy)
{
  return checkedDbuPoint(static_cast<int64_t>(point.x) + dx, static_cast<int64_t>(point.y) + dy);
}

[[nodiscard]] std::optional<GeometryPayloadRouteAttributes> copiedAttributes(const DesignRouteShapeAttributes* attributes)
{
  if (attributes == nullptr) {
    return std::nullopt;
  }
  return GeometryPayloadRouteAttributes{.width = attributes->width,
                                        .mask = attributes->mask,
                                        .taper_rule = attributes->taper_rule,
                                        .shape = attributes->shape,
                                        .style = attributes->style};
}

[[nodiscard]] int32_t resolvedSegmentWidth(const DesignStore& design, const DesignRouteShape& shape,
                                            const DesignRouteShapeAttributes* attributes)
{
  if ((shape.flags & DesignWirePathFlag::kHasWidth) != 0u) {
    if (attributes == nullptr) {
      throw std::logic_error("route segment declares a width without route attributes");
    }
    return attributes->width;
  }

  const auto& routing = design.routingStorage();
  const auto& net = design.netlistStorage().net(routing.wire(shape.wire).net);
  if (net.design_non_default_rule) {
    const auto& rule = routing.nonDefaultRule(net.design_non_default_rule);
    for (const auto& layer_rule : rule.layer_rules) {
      if (layer_rule.layer.entity() == shape.layer.entity() && layer_rule.width > 0) {
        return layer_rule.width;
      }
    }
  }

  const auto& technology = design.techRegistry().registry();
  if (net.non_default_rule && technology.valid(net.non_default_rule.entity())
      && technology.all_of<TechNdrRoutingRules>(net.non_default_rule.entity())) {
    const auto& rules = technology.get<const TechNdrRoutingRules>(net.non_default_rule.entity()).values;
    for (const auto& layer_rule : rules) {
      if (layer_rule.layer == shape.layer && layer_rule.width > 0) {
        return layer_rule.width;
      }
    }
  }

  if (!shape.layer || !technology.valid(shape.layer.entity()) || !technology.all_of<TechRoutingLayer>(shape.layer.entity())) {
    throw std::logic_error("route segment has no valid routing layer for width resolution");
  }
  return technology.get<const TechRoutingLayer>(shape.layer.entity()).width;
}

struct ResolvedSegmentCaps
{
  double begin_cap = 0.0;
  double end_cap = 0.0;
};

[[nodiscard]] ResolvedSegmentCaps resolvedSegmentCaps(const DesignStore& design, const DesignRouteShape& shape,
                                                       const DesignRouteSegment& segment, int32_t width)
{
  const auto& registry = design.designRegistry().registry();
  const auto& wire = registry.get<const DesignWire>(shape.wire.entity());
  const bool truncated = registry.all_of<DesignSpecialNet>(wire.net.entity())
                         && (segment.begin.position.x == segment.end.position.x || segment.begin.position.y == segment.end.position.y);
  const auto capFor = [truncated](const DesignWirePoint& point) -> std::optional<double> {
    if ((point.flags & DesignWirePointFlag::kHasExtension) == 0u) {
      return truncated ? std::optional<double>{0.0} : std::nullopt;
    }
    return static_cast<double>(point.extension);
  };
  const auto begin_extension = capFor(segment.begin);
  const auto end_extension = capFor(segment.end);
  const auto lower_half = static_cast<int64_t>(width) / 2;
  const auto upper_half = static_cast<int64_t>(width) - lower_half;
  const auto half_width = static_cast<double>(width) / 2.0;

  if (segment.begin.position == segment.end.position) {
    // A coincident endpoint is a width-by-width square, not a point.  The
    // consumer recognizes coincident endpoints and uses width for that square.
    return {.begin_cap = half_width, .end_cap = half_width};
  }

  if (segment.begin.position.y == segment.end.position.y) {
    const bool forward = segment.begin.position.x < segment.end.position.x;
    return {.begin_cap = begin_extension.value_or(static_cast<double>(forward ? lower_half : upper_half)),
            .end_cap = end_extension.value_or(static_cast<double>(forward ? upper_half : lower_half))};
  }
  if (segment.begin.position.x == segment.end.position.x) {
    const bool forward = segment.begin.position.y < segment.end.position.y;
    return {.begin_cap = begin_extension.value_or(static_cast<double>(forward ? lower_half : upper_half)),
            .end_cap = end_extension.value_or(static_cast<double>(forward ? upper_half : lower_half))};
  }

  return {.begin_cap = begin_extension.value_or(half_width), .end_cap = end_extension.value_or(half_width)};
}

[[nodiscard]] GeometryShapeRef headerFor(const DesignStore& design, ShapeHandle id)
{
  const auto& routing = design.routingStorage();
  const auto shape = routing.shape(id);
  const auto wire = DesignRoutingStorage::shapeWire(id);
  return {.id = id.packed(), .kind = static_cast<uint8_t>(routeShapeKind(shape)),
          .owner_domain = static_cast<uint8_t>(GeometryOwnerDomain::kDesignWire), .owner = wire.packed(),
          .net = routing.wire(wire).net.packed(), .wire = wire.packed(), .layer = packedOrNone(shape.layer),
          .bounds = routing.shapeBoundingBox(id), .flags = shape.flags, .source_path = shape.source_path};
}

class PayloadBuilder
{
 public:
  PayloadBuilder(const DesignStore& design, const TechStore* technology, const LibraryStore* library, GeometryPayloadBatch& batch)
      : _design(design), _batch(batch)
  {
    if (technology != nullptr && library != nullptr) {
      _physical.emplace(*technology, *library, design);
    }
  }

  void appendShape(ShapeHandle id)
  {
    const auto& routing = _design.routingStorage();
    if (!routing.contains(id)) {
      throw std::out_of_range("geometry payload references a missing shape");
    }
    const auto header_index = checkedIndex(_batch.headers.size(), "header index");
    _batch.headers.push_back(headerFor(_design, id));
    appendRouteShape(header_index, routing.shape(id), routing.shapeAttributes(id));
  }

 private:
  void appendRectangle(uint32_t header_index, uint64_t layer, Rect rectangle, uint32_t flags = 0, uint32_t mask = 0,
                       int32_t spacing = 0, int32_t design_rule_width = 0,
                       std::optional<GeometryPayloadRouteAttributes> route_attributes = std::nullopt,
                       uint64_t via_layer = kNoId)
  {
    _batch.rectangles.push_back(GeometryPayloadRectangle{.header_index = header_index,
                                                         .layer = layer,
                                                         .rectangle = rectangle,
                                                         .via_layer = via_layer,
                                                         .flags = flags,
                                                         .mask = mask,
                                                         .spacing = spacing,
                                                         .design_rule_width = design_rule_width,
                                                         .route_attributes = std::move(route_attributes)});
  }

  void appendPolygon(uint32_t header_index, uint64_t layer, std::span<const Point> points, uint32_t flags = 0, uint32_t mask = 0,
                     int32_t spacing = 0, int32_t design_rule_width = 0,
                     std::optional<GeometryPayloadRouteAttributes> route_attributes = std::nullopt)
  {
    const auto offset = checkedIndex(_batch.polygon_points.size(), "polygon point offset");
    const auto count = checkedIndex(points.size(), "polygon point count");
    _batch.polygon_points.insert(_batch.polygon_points.end(), points.begin(), points.end());
    _batch.polygons.push_back(GeometryPayloadPolygon{.header_index = header_index,
                                                      .layer = layer,
                                                      .point_offset = offset,
                                                      .point_count = count,
                                                      .flags = flags,
                                                      .mask = mask,
                                                      .spacing = spacing,
                                                      .design_rule_width = design_rule_width,
                                                      .route_attributes = std::move(route_attributes)});
  }

  void appendRouteShape(uint32_t header_index, const DesignRouteShape& shape,
                        const DesignRouteShapeAttributes* attributes)
  {
    const auto copied = copiedAttributes(attributes);
    const auto mask = (shape.flags & DesignWirePathFlag::kHasMask) != 0u && attributes != nullptr ? attributes->mask : 0u;
    const auto style = (shape.flags & DesignWirePathFlag::kHasStyle) != 0u && attributes != nullptr ? attributes->style : 0;
    std::visit(
        [&](const auto& value) {
          using Geometry = std::remove_cvref_t<decltype(value)>;
          if constexpr (std::is_same_v<Geometry, DesignRouteSegment>) {
            const auto width = resolvedSegmentWidth(_design, shape, attributes);
            const auto caps = resolvedSegmentCaps(_design, shape, value, width);
            _batch.segments.push_back(GeometryPayloadSegment{.header_index = header_index,
                                                              .p0 = value.begin.position,
                                                              .p1 = value.end.position,
                                                              .width = width,
                                                              .begin_cap = caps.begin_cap,
                                                              .end_cap = caps.end_cap,
                                                              .begin_flags = value.begin.flags,
                                                              .end_flags = value.end.flags,
                                                              .begin_extension = value.begin.extension,
                                                              .end_extension = value.end.extension,
                                                              .mask = mask,
                                                              .style = style,
                                                              .attributes = copied});
          } else if constexpr (std::is_same_v<Geometry, DesignRoutePatch>) {
            appendRectangle(header_index, packedOrNone(shape.layer), value.rectangle, shape.flags, mask, 0, 0, copied);
          } else if constexpr (std::is_same_v<Geometry, DesignRoutePoint>) {
            _batch.points.push_back(GeometryPayloadPoint{.header_index = header_index,
                                                         .layer = packedOrNone(shape.layer),
                                                         .point = value.point.position,
                                                         .flags = value.point.flags,
                                                         .extension = value.point.extension,
                                                         .mask = mask,
                                                         .style = style,
                                                         .attributes = copied});
          } else {
            appendVia(header_index, value.origin.position, value.via.tech_via, value.via.design_via, value.via.orientation, value.via.flags,
                      value.via.top_mask, value.via.cut_mask, value.via.bottom_mask,
                      (value.via.flags & DesignWireViaFlag::kHasArray) != 0u ? value.via.rows : 1u,
                      (value.via.flags & DesignWireViaFlag::kHasArray) != 0u ? value.via.columns : 1u,
                      (value.via.flags & DesignWireViaFlag::kHasArray) != 0u ? value.via.step_x : 0,
                      (value.via.flags & DesignWireViaFlag::kHasArray) != 0u ? value.via.step_y : 0,
                      packedOrNone(value.exit_layer), copied);
          }
        },
        shape.geometry);
  }

  void appendVia(uint32_t header_index, Point origin, TechViaMasterId tech_via, DesignViaId design_via, DesignOrientation orientation,
                 uint32_t flags, uint32_t top_mask, uint32_t cut_mask, uint32_t bottom_mask, uint32_t rows, uint32_t columns,
                 int32_t step_x, int32_t step_y, uint64_t exit_layer,
                 std::optional<GeometryPayloadRouteAttributes> route_attributes)
  {
    if (static_cast<bool>(tech_via) == static_cast<bool>(design_via)) {
      throw std::runtime_error("geometry VIA placement must reference exactly one definition");
    }
    if (rows == 0u || columns == 0u) {
      throw std::runtime_error("geometry VIA placement has zero array dimensions");
    }
    _batch.vias.push_back(GeometryPayloadVia{.header_index = header_index,
                                             .origin = origin,
                                             .tech_via = packedOrNone(tech_via),
                                             .design_via = packedOrNone(design_via),
                                             .orientation = static_cast<uint8_t>(orientation),
                                             .flags = flags,
                                             .top_mask = top_mask,
                                             .cut_mask = cut_mask,
                                             .bottom_mask = bottom_mask,
                                             .rows = rows,
                                             .columns = columns,
                                             .step_x = step_x,
                                             .step_y = step_y,
                                             .exit_layer = exit_layer,
                                             .route_attributes = std::move(route_attributes)});
    for (uint32_t row = 0; row < rows; ++row) {
      for (uint32_t column = 0; column < columns; ++column) {
        const auto placement = offsetPoint(origin, static_cast<int64_t>(column) * step_x, static_cast<int64_t>(row) * step_y);
        appendExpandedVia(header_index, tech_via, design_via, placement, orientation);
      }
    }
  }

  void appendExpandedVia(uint32_t header_index, TechViaMasterId tech_via, DesignViaId design_via, Point origin,
                         DesignOrientation orientation)
  {
    const auto visitor = PhysicalGeometryVisitor{
        .rectangle = [this, header_index](const PhysicalLayerRect& rectangle) {
          appendRectangle(header_index, packedOrNone(rectangle.layer), rectangle.rectangle, rectangle.flags, rectangle.mask,
                          rectangle.spacing, rectangle.design_rule_width);
        },
        .polygon = [this, header_index](const PhysicalLayerPolygon& polygon) {
          appendPolygon(header_index, packedOrNone(polygon.layer), polygon.points, polygon.flags, polygon.mask, polygon.spacing,
                        polygon.design_rule_width);
        },
        .via = {}};
    if (tech_via) {
      if (!_physical.has_value()) {
        throw std::logic_error("cannot expand a technology VIA from a borrowed database without technology storage");
      }
      _physical->forEachTechViaGeometry(tech_via, origin, orientation, visitor);
      return;
    }
    if (_physical.has_value()) {
      _physical->forEachDesignViaGeometry(design_via, origin, orientation, visitor);
      return;
    }
    appendBorrowedDesignVia(header_index, design_via, origin, orientation);
  }

  void appendBorrowedDesignVia(uint32_t header_index, DesignViaId via_id, Point origin, DesignOrientation orientation)
  {
    const auto& via = _design.routingStorage().via(via_id);
    if ((via.flags & DesignViaFlag::kGenerated) != 0u) {
      appendBorrowedGeneratedVia(header_index, via.generated, origin, orientation);
      return;
    }

    const auto transform = [origin, orientation](Point point) { return placeOrientedPoint(point, origin, orientation); };
    for (const auto& rectangle : via.rectangles) {
      appendRectangle(header_index, packedOrNone(rectangle.layer), transformRectangle(rectangle.rectangle, transform), 0, rectangle.mask);
    }
    for (const auto& polygon : via.polygons) {
      std::vector<Point> points;
      points.reserve(polygon.points.size());
      for (const auto point : polygon.points) {
        points.push_back(transform(point));
      }
      appendPolygon(header_index, packedOrNone(polygon.layer), points, 0, polygon.mask);
    }
  }

  void appendBorrowedGeneratedVia(uint32_t header_index, const DesignGeneratedVia& via, Point origin, DesignOrientation orientation)
  {
    const auto transform = [origin, orientation](Point point) { return placeOrientedPoint(point, origin, orientation); };
    eccdb::detail::visitGeneratedViaRectangles(via, false, [&](TechLayerId layer, Rect local) {
      appendRectangle(header_index, packedOrNone(layer), transformRectangle(local, transform));
    });
  }

  const DesignStore& _design;
  GeometryPayloadBatch& _batch;
  std::optional<PhysicalDesignService> _physical;
};

[[nodiscard]] bool touchesLayer(const GeometryPayloadBatch& batch, std::size_t header_index,
                               const GeometryQueryFilter& filter, std::size_t rectangle_count, std::size_t polygon_count)
{
  if (filter.acceptsLayer(batch.headers.at(header_index).layer)) {
    return true;
  }
  const auto matches = [&filter](const auto& primitive) {
    return filter.acceptsLayer(primitive.layer);
  };
  return std::any_of(batch.rectangles.begin() + static_cast<std::ptrdiff_t>(rectangle_count), batch.rectangles.end(), matches)
         || std::any_of(batch.polygons.begin() + static_cast<std::ptrdiff_t>(polygon_count), batch.polygons.end(), matches);
}

void restrictNewPrimitivesToLayer(GeometryPayloadBatch& batch, std::size_t header_index, const GeometryQueryFilter& filter,
                                  std::size_t segment_count, std::size_t rectangle_count, std::size_t polygon_count,
                                  std::size_t polygon_point_count, std::size_t point_count)
{
  if (!filter.acceptsLayer(batch.headers.at(header_index).layer)) {
    batch.segments.resize(segment_count);
    batch.points.resize(point_count);
  }

  auto rectangle_begin = batch.rectangles.begin() + static_cast<std::ptrdiff_t>(rectangle_count);
  batch.rectangles.erase(std::remove_if(rectangle_begin, batch.rectangles.end(), [&filter](const auto& rectangle) {
                          return !filter.acceptsLayer(rectangle.layer);
                        }),
                        batch.rectangles.end());

  std::vector<GeometryPayloadPolygon> retained_polygons;
  std::vector<Point> retained_points;
  retained_polygons.reserve(batch.polygons.size() - polygon_count);
  for (auto index = polygon_count; index < batch.polygons.size(); ++index) {
    const auto& polygon = batch.polygons[index];
    if (!filter.acceptsLayer(polygon.layer)) {
      continue;
    }
    const auto begin = static_cast<std::size_t>(polygon.point_offset);
    const auto count = static_cast<std::size_t>(polygon.point_count);
    if (begin > batch.polygon_points.size() || count > batch.polygon_points.size() - begin) {
      throw std::runtime_error("geometry payload polygon points are out of range");
    }
    auto retained = polygon;
    retained.point_offset = checkedIndex(polygon_point_count + retained_points.size(), "polygon point offset");
    retained_points.insert(retained_points.end(), batch.polygon_points.begin() + static_cast<std::ptrdiff_t>(begin),
                           batch.polygon_points.begin() + static_cast<std::ptrdiff_t>(begin + count));
    retained_polygons.push_back(std::move(retained));
  }
  batch.polygons.resize(polygon_count);
  batch.polygon_points.resize(polygon_point_count);
  batch.polygons.insert(batch.polygons.end(), std::make_move_iterator(retained_polygons.begin()),
                        std::make_move_iterator(retained_polygons.end()));
  batch.polygon_points.insert(batch.polygon_points.end(), std::make_move_iterator(retained_points.begin()),
                              std::make_move_iterator(retained_points.end()));
}

}  // namespace

GeometryShapeRef GeometryProjection::shapeRef(ShapeHandle id) const
{
  return headerFor(_context->design(), id);
}

GeometryPayloadBatch GeometryProjection::fetchShapes(std::span<const uint64_t> ids) const
{
  if (_context == nullptr) {
    throw std::logic_error("GeometryProjection has no database");
  }
  const auto& state = *_context;
  const auto& design = state.design();
  GeometryPayloadBatch result;
  result.geometry_epoch = design.routingStorage().geometryEpoch();
  result.headers.reserve(ids.size());
  PayloadBuilder builder{design, state.technology(), state.library(), result};
  for (const auto value : ids) {
    builder.appendShape(ShapeHandle{value});
  }
  return result;
}

namespace {

std::optional<GeometryPayloadBatch> buildViewportPayload(const DatabaseContext& state, const GeometryQueryFilter& filter,
                                                        std::span<const ShapeHandle> ids, SpatialCancel cancel = {})
{
  const auto& design = state.design();
  GeometryPayloadBatch result;
  result.geometry_epoch = design.routingStorage().geometryEpoch();

  result.headers.reserve(ids.size());
  PayloadBuilder builder{design, state.technology(), state.library(), result};
  std::size_t processed = 0;
  for (const auto id : ids) {
    if (processed++ % detail::kSpatialCancelInterval == 0 && cancel.requested()) {
      return std::nullopt;
    }
    const auto header_count = result.headers.size();
    const auto segment_count = result.segments.size();
    const auto rectangle_count = result.rectangles.size();
    const auto polygon_count = result.polygons.size();
    const auto polygon_point_count = result.polygon_points.size();
    const auto point_count = result.points.size();
    const auto via_count = result.vias.size();
    builder.appendShape(id);
    const bool layer_filtered = filter.layer != GeometryQueryFilter::kUnspecified || !filter.layers.empty();
    if (layer_filtered && !touchesLayer(result, header_count, filter, rectangle_count, polygon_count)) {
      result.headers.resize(header_count);
      result.segments.resize(segment_count);
      result.rectangles.resize(rectangle_count);
      result.polygons.resize(polygon_count);
      result.polygon_points.resize(polygon_point_count);
      result.points.resize(point_count);
      result.vias.resize(via_count);
    } else if (layer_filtered) {
      restrictNewPrimitivesToLayer(result, header_count, filter, segment_count, rectangle_count, polygon_count,
                                   polygon_point_count, point_count);
    }
  }
  if (cancel.requested()) return std::nullopt;
  return result;
}

}  // namespace

GeometryPayloadBatch GeometryProjection::queryGeometry(Rect box, const GeometryQueryFilter& filter) const
{
  if (!_context) throw std::logic_error("GeometryProjection has no database");
  const auto ids = _index->query(box.normalized(), filter);
  return std::move(*buildViewportPayload(*_context, filter, ids));
}

std::optional<GeometryPayloadBatch> GeometryProjection::queryGeometryLimited(
    Rect box, const GeometryQueryFilter& filter, std::size_t candidate_limit, SpatialCancel cancel) const
{
  std::size_t candidate_count = 0;
  return queryGeometryLimited(box, filter, candidate_limit, cancel, candidate_count);
}

std::optional<GeometryPayloadBatch> GeometryProjection::queryGeometryLimited(
    Rect box, const GeometryQueryFilter& filter, std::size_t candidate_limit, SpatialCancel cancel,
    std::size_t& candidate_count) const
{
  if (!_context) throw std::logic_error("GeometryProjection has no database");
  if (cancel.requested()) return std::nullopt;
  std::vector<ShapeHandle> ids;
  const auto stopped = _index->queryFirst(box.normalized(), filter, [&](ShapeHandle id) {
    if (ids.size() == candidate_limit || cancel.requested()) return true;
    ids.push_back(id);
    return false;
  });
  if (stopped || cancel.requested()) return std::nullopt;
  std::sort(ids.begin(), ids.end(), [](auto left, auto right) { return left.packed() < right.packed(); });
  auto batch = fetchViewportShapes(ids, filter, cancel);
  if (batch) candidate_count = ids.size();
  return batch;
}

std::optional<GeometryPayloadBatch> GeometryProjection::fetchViewportShapes(
    std::span<const ShapeHandle> ids, const GeometryQueryFilter& filter, SpatialCancel cancel) const
{
  if (!_context) throw std::logic_error("GeometryProjection has no database");
  return buildViewportPayload(*_context, filter, ids, cancel);
}

}  // namespace chip_view_backend::geometry
