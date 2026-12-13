#include <gtest/gtest.h>

#include <array>
#include <stdexcept>
#include <vector>

#include "def_floorplan_projection.h"
#include "design/DesignStore.h"
#include "fill/FillService.h"
#include "floorplan/FloorplanService.h"
#include "constraint/ConstraintService.h"
#include "library/LibraryStore.h"
#include "tech/TechStore.h"

namespace chip_view_backend {
namespace {
using namespace eccdb;

class OwnerProjectionTest : public testing::Test
{
 protected:
  std::vector<geometry::GeometryShapeRef> owner(GeometryOwner owner) const
  {
    std::vector<geometry::GeometryShapeRef> records;
    projection.visit_owner(static_cast<uint8_t>(owner.domain), owner.value, [&](const auto& shape) {
      records.push_back(shape);
      return true;
    });
    return records;
  }

  TechStore tech;
  LibraryStore library{tech.techRegistry()};
  DesignStore design{tech.techRegistry(), library.libraryRegistry()};
  DatabaseContext context{tech, library, design};
  DefFloorplanProjection projection{context};
  const TechRoutingLayerId routing_layer = tech.createRoutingLayer({.name = "M1", .mask_count = 3});
  const TechLayerId layer{routing_layer.entity()};
};

TEST_F(OwnerProjectionTest, FillEditsRefreshSourceValuesWithoutReassigningUnrelatedOwnerIds)
{
  FillService fills{context};
  const auto fill = fills.createFill({.layer = layer, .flags = DesignFillFlag::kHasMask,
                                     .mask = 2, .geometry = {.rects = {{0, 0, 10, 10}, {20, 0, 30, 10}}}});
  const auto original = owner(designFillOwner(fill));
  ASSERT_EQ(original.size(), 2u);
  const auto id = original.front().id;
  const auto removed_id = original.back().id;
  EXPECT_EQ(projection.payload({&id, 1}).rectangles.front().mask, 2u);

  fills.updateFill(fill, {.layer = layer, .geometry = {.rects = {{100, 100, 120, 120}}}});
  EXPECT_TRUE(projection.query({0, 0, 30, 10}, {}, UINT32_MAX, 10).handles.empty());
  const auto moved = projection.query({100, 100, 120, 120}, {}, UINT32_MAX, 10);
  ASSERT_EQ(moved.handles.size(), 1u);
  EXPECT_EQ(moved.handles.front().id, id);
  EXPECT_FALSE(projection.find(removed_id));
  EXPECT_EQ(projection.payload({&id, 1}).rectangles.front().rectangle, (Rect{100, 100, 120, 120}));

  const auto region = ConstraintService{context}.createRegion({.name = "earlier", .rectangles = {{200, 200, 220, 220}}});
  ASSERT_EQ(owner(designRegionOwner(region)).size(), 1u);
  ASSERT_TRUE(projection.find(id));
  EXPECT_EQ(projection.find(id)->ref.owner_domain, static_cast<uint8_t>(GeometryOwnerDomain::kDesignFill));
  EXPECT_EQ(projection.find(id)->ref.bounds, (Rect{100, 100, 120, 120}));

  const auto revision = context.revision();
  EXPECT_THROW(fills.updateFill(fill, {.layer = layer, .geometry = {.rects = {{0, 0, 0, 10}}}}), std::invalid_argument);
  EXPECT_EQ(context.revision(), revision);
  EXPECT_EQ(projection.find(id)->ref.bounds, (Rect{100, 100, 120, 120}));

  EXPECT_TRUE(fills.destroyFill(fill));
  EXPECT_FALSE(projection.find(id));
  EXPECT_TRUE(owner(designFillOwner(fill)).empty());
  EXPECT_TRUE(projection.payload({&id, 1}).headers.empty());
}

TEST_F(OwnerProjectionTest, OwnerProjectionReadsWhileDesignIsFrozen)
{
  const auto fill = FillService{context}.createFill({.layer = layer, .geometry = {.rects = {{0, 0, 10, 10}}}});
  const auto frozen = context.freezeReads();
  const auto records = owner(designFillOwner(fill));
  ASSERT_EQ(records.size(), 1u);
  EXPECT_EQ(projection.payload({&records.front().id, 1}).rectangles.size(), 1u);
  EXPECT_EQ(projection.query({0, 0, 10, 10}, {}, UINT32_MAX, 10).handles.size(), 1u);
}

TEST_F(OwnerProjectionTest, UnifiedFillsProjectMixedContoursAndNamedViaReferences)
{
  FillService fills{context};
  const std::vector<Point> contour{{20, 0}, {40, 0}, {40, 20}, {20, 20}};
  const auto mixed = fills.createFill({.layer = layer, .flags = DesignFillFlag::kHasMask, .mask = 2,
                                      .geometry = {.rects = {{0, 0, 10, 10}}, .polygons = {Polygon{contour}}}});
  const auto mixed_shapes = owner(designFillOwner(mixed));
  ASSERT_EQ(mixed_shapes.size(), 2u);
  const std::array mixed_ids{mixed_shapes[0].id, mixed_shapes[1].id};
  const auto mixed_payload = projection.payload(mixed_ids);
  ASSERT_EQ(mixed_payload.rectangles.size(), 1u);
  ASSERT_EQ(mixed_payload.polygons.size(), 1u);
  EXPECT_EQ(mixed_payload.polygon_points, contour);
  EXPECT_EQ(mixed_payload.polygons.front().mask, 2u);

  DesignVia definition;
  definition.name = "fillVia";
  definition.rectangles = {{.layer = layer, .rectangle = {-4, -2, 4, 2}}};
  const auto via = design.routingStorage().createVia(std::move(definition));
  const auto fill = fills.createFill({.flags = DesignFillFlag::kHasMask | DesignFillFlag::kOpc, .mask = 123,
                                     .design_via = via, .origins = {{100, 100}, {200, 200}}});
  const auto placements = owner(designFillOwner(fill));
  ASSERT_EQ(placements.size(), 2u);
  const auto first = projection.find(placements.front().id);
  ASSERT_TRUE(first);
  EXPECT_EQ(first->design_via, via);
  EXPECT_EQ(first->mask, 123u);
  EXPECT_EQ(first->ref.bounds, (Rect{96, 98, 104, 102}));
  EXPECT_TRUE(fills.destroyFill(fill));
  EXPECT_FALSE(projection.find(placements.front().id));
  EXPECT_TRUE(projection.find(mixed_shapes.front().id));
}

TEST_F(OwnerProjectionTest, RoutingBlockageKeepsConcavePointsMaskAndSpacingAcrossReplacement)
{
  ConstraintService constraints{context};
  const std::vector<Point> points{{0, 0}, {40, 0}, {40, 10}, {10, 10}, {10, 40}, {0, 40}};
  const auto blockage = constraints.createBlockage({
      .kind = DesignBlockageKind::kRouting,
      .flags = DesignBlockageFlag::kHasLayer | DesignBlockageFlag::kHasMask | DesignBlockageFlag::kHasSpacing,
      .layer = routing_layer, .component = {}, .spacing = 5, .mask = 2, .geometry = {.polygons = {Polygon{points}}}});
  const auto records = owner(designBlockageOwner(blockage));
  ASSERT_EQ(records.size(), 1u);
  const auto id = records.front().id;
  const auto payload = projection.payload({&id, 1});
  ASSERT_EQ(payload.polygons.size(), 1u);
  EXPECT_EQ(payload.polygon_points, points);
  EXPECT_EQ(payload.polygons.front().mask, 2u);
  EXPECT_EQ(payload.polygons.front().spacing, 5);
  EXPECT_EQ(geometry::hitTestGeometry(payload, {5, 30}, 0), id);
  EXPECT_FALSE(geometry::hitTestGeometry(payload, {30, 30}, 0));

  constraints.updateBlockage(blockage, {.kind = DesignBlockageKind::kPlacement, .layer = {}, .component = {},
                                       .geometry = {.rects = {{100, 100, 120, 120}}}});
  const auto replacement = projection.payload({&id, 1});
  EXPECT_TRUE(replacement.polygons.empty());
  ASSERT_EQ(replacement.rectangles.size(), 1u);
  EXPECT_EQ(replacement.rectangles.front().layer, 0u);
  EXPECT_EQ(replacement.rectangles.front().rectangle, (Rect{100, 100, 120, 120}));
}

TEST_F(OwnerProjectionTest, BoundariesKeepTwoCornerRectanglesAndSourcePolygonPoints)
{
  FloorplanService floorplan{context};
  floorplan.setDieArea({.boundary = {{0, 0}, {1000, 1000}}});
  floorplan.setCoreArea({.boundary = {{10, 10}, {900, 10}, {900, 500}, {10, 500}}});
  const auto die = owner(designDieAreaOwner(design.rootId()));
  const auto core = owner(designCoreAreaOwner(design.rootId()));
  ASSERT_EQ(die.size(), 1u);
  ASSERT_EQ(core.size(), 1u);
  const auto id = die.front().id;
  EXPECT_EQ(die.front().kind, static_cast<uint8_t>(GeometryShapeKind::kBoundary));
  const auto rect = projection.payload({&id, 1});
  ASSERT_EQ(rect.rectangles.size(), 1u);
  EXPECT_EQ(rect.rectangles.front().rectangle, (Rect{0, 0, 1000, 1000}));
  EXPECT_TRUE(geometry::intersectGeometry(rect, {20, 20, 40, 40}).empty());
  EXPECT_EQ(geometry::intersectGeometry(rect, {-10, 20, 10, 40}), (std::vector<uint64_t>{id}));
  EXPECT_EQ(projection.payload({&core.front().id, 1}).polygon_points,
            (std::vector<Point>{{10, 10}, {900, 10}, {900, 500}, {10, 500}}));

  const std::vector<Point> contour{{0, 0}, {1000, 0}, {1000, 100}, {100, 100}, {100, 1000}, {0, 1000}};
  floorplan.setDieArea({.boundary = contour});
  const auto polygon = projection.payload({&id, 1});
  EXPECT_TRUE(polygon.rectangles.empty());
  EXPECT_EQ(polygon.polygon_points, contour);
  EXPECT_EQ(geometry::hitTestGeometry(polygon, {50, 500}, 0), id);
  EXPECT_FALSE(geometry::hitTestGeometry(polygon, {500, 500}, 0));
  EXPECT_TRUE(geometry::intersectGeometry(polygon, {20, 200, 40, 250}).empty());
  EXPECT_EQ(geometry::intersectGeometry(polygon, {95, 200, 105, 250}), (std::vector<uint64_t>{id}));
}

TEST_F(OwnerProjectionTest, NetGuideValuesKeepLayersFlagsAndIdentityThroughStageReplacement)
{
  auto& guides = design.guideStorage();
  const auto net = design.netlistStorage().createNet({.name = "signal", .non_default_rule = {}, .design_non_default_rule = {}});
  const auto via_layer = tech.createRoutingLayer({.name = "M2"});
  const auto flags = DesignRouteGuideFlag::kCongested | DesignRouteGuideFlag::kConnectedToTerm;
  guides.replaceGuides(net, {{.box = {0, 0, 100, 100}, .layer = routing_layer,
                             .via_layer = via_layer, .flags = flags},
                            {.box = {200, 0, 300, 100}, .layer = via_layer, .via_layer = {}}});
  const auto records = owner(designGuideOwner(net));
  ASSERT_EQ(records.size(), 2u);
  const auto id = records.front().id;
  const auto removed = records.back().id;
  EXPECT_EQ(records.front().net, net.packed());
  EXPECT_EQ(records.front().kind, static_cast<uint8_t>(GeometryShapeKind::kGuide));
  const auto payload = projection.payload({&id, 1});
  ASSERT_EQ(payload.rectangles.size(), 1u);
  EXPECT_EQ(payload.rectangles.front().flags, flags);
  EXPECT_EQ(payload.rectangles.front().via_layer, via_layer.packed());
  const uint64_t layer_id = routing_layer.packed();
  EXPECT_EQ(projection.query({0, 0, 300, 100}, {&layer_id, 1},
      uint32_t{1} << static_cast<uint8_t>(GeometryOwnerDomain::kDesignGuide), 10).handles.size(), 1u);
  EXPECT_TRUE(projection.query({0, 0, 300, 100}, {},
      uint32_t{1} << static_cast<uint8_t>(GeometryOwnerDomain::kDesignTrackAssignment), 10).handles.empty());

  const auto revision = context.revision();
  const auto epoch = design.routingStorage().geometryEpoch();
  guides.replaceGuideStage(net, std::vector<DesignRouteGuide>{{.box = {400, 0, 500, 100}, .layer = via_layer, .via_layer = {}}},
                          {{.layer = routing_layer, .box = {0, 50, 500, 50}}});
  EXPECT_EQ(context.revision(), revision);
  EXPECT_GT(design.routingStorage().geometryEpoch(), epoch);
  ASSERT_TRUE(projection.find(id));
  EXPECT_EQ(projection.find(id)->ref.bounds, (Rect{400, 0, 500, 100}));
  EXPECT_EQ(projection.payload({&id, 1}).rectangles.front().via_layer, UINT64_MAX);
  EXPECT_FALSE(projection.find(removed));
  ASSERT_EQ(owner(designTrackAssignmentOwner(net)).size(), 1u);
  EXPECT_TRUE(projection.query({0, 0, 300, 100}, {},
      uint32_t{1} << static_cast<uint8_t>(GeometryOwnerDomain::kDesignGuide), 10).handles.empty());
  guides.clearGuides(net);
  EXPECT_FALSE(projection.find(id));
}

TEST_F(OwnerProjectionTest, TrackAssignmentsKeepDuplicateAndDegenerateValuesAcrossAppendAndClear)
{
  auto& guides = design.guideStorage();
  const auto net = design.netlistStorage().createNet({.name = "signal", .non_default_rule = {}, .design_non_default_rule = {}});
  const DesignTrackAssignmentShape line{.layer = routing_layer, .box = {0, 50, 100, 50}};
  const DesignTrackAssignmentShape point{.layer = routing_layer, .box = {200, 50, 200, 50}};
  guides.replaceTrackAssignments(net, {line, point});
  const auto records = owner(designTrackAssignmentOwner(net));
  ASSERT_EQ(records.size(), 2u);
  const auto first = records.front().id;
  EXPECT_EQ(records.front().net, net.packed());
  EXPECT_EQ(records.front().kind, static_cast<uint8_t>(GeometryShapeKind::kTrackAssignment));
  EXPECT_EQ(geometry::hitTestGeometry(projection.payload({&first, 1}), {50, 50}, 0), first);
  EXPECT_FALSE(geometry::hitTestGeometry(projection.payload({&first, 1}), {50, 51}, 0));
  guides.appendTrackAssignments(net, {line});
  const auto appended = owner(designTrackAssignmentOwner(net));
  ASSERT_EQ(appended.size(), 3u);
  EXPECT_EQ(appended[0].id, first);
  EXPECT_NE(appended[0].id, appended[2].id);
  EXPECT_EQ(appended[0].bounds, appended[2].bounds);
  const std::array<uint64_t, 3> ids{first, appended[1].id, appended[2].id};
  EXPECT_EQ(projection.payload(ids).rectangles.size(), 3u);
  guides.clearTrackAssignments(net);
  EXPECT_TRUE(owner(designTrackAssignmentOwner(net)).empty());
  EXPECT_TRUE(projection.payload(ids).headers.empty());
}

TEST_F(OwnerProjectionTest, BlockPinValuesProjectPlacedContoursAndViaLayersWithoutGeometryIds)
{
  auto& netlist = design.netlistStorage();
  const auto upper = tech.createRoutingLayer({.name = "M2", .mask_count = 3});
  DesignVia definition;
  definition.name = "fixed";
  definition.rectangles = {{.layer = layer, .rectangle = {-4, -2, 4, 2}, .mask = 2}};
  definition.polygons = {{.layer = TechLayerId{upper.entity()},
                          .points = {{-3, -3}, {3, -3}, {3, 3}, {-3, 3}}, .mask = 1}};
  const auto via = design.routingStorage().createVia(std::move(definition));
  DesignNet net_value;
  net_value.name = "signal";
  const auto net = netlist.createNet(std::move(net_value));
  DesignBlockTerm term_value;
  term_value.name = "IN";
  const auto term = netlist.createBlockTerm(std::move(term_value));
  netlist.connect(term, net);
  const std::vector<Point> contour{{20, 0}, {60, 0}, {60, 10}, {30, 10}, {30, 40}, {20, 40}};
  DesignBlockPin input;
  input.flags = DesignBlockPinFlag::kHasPlacement | DesignBlockPinFlag::kExplicit;
  input.placement_status = DesignPlacementStatus::kPlaced;
  input.origin = {100, 200};
  input.orientation = DesignOrientation::kW;
  input.rectangles = {{.layer = layer, .rectangle = {0, 0, 10, 20},
                       .flags = DesignPinShapeFlag::kHasMask | DesignPinShapeFlag::kHasSpacing,
                       .mask = 2, .spacing = 6}};
  input.polygons = {{.layer = layer, .points = contour,
                     .flags = DesignPinShapeFlag::kHasMask | DesignPinShapeFlag::kHasDesignRuleWidth,
                     .mask = 1, .design_rule_width = 9}};
  input.vias = {{.tech_via = {}, .design_via = via, .origin = {50, 0},
                 .flags = DesignPinViaFlag::kHasMask, .top_mask = 3, .cut_mask = 2, .bottom_mask = 1}};
  const auto pin = netlist.createBlockPin(term, input);
  const auto records = owner(designBlockPinOwner(pin));
  ASSERT_EQ(records.size(), 3u);
  const auto rect_id = records[0].id;
  const auto polygon_id = records[1].id;
  const auto via_id = records[2].id;
  EXPECT_EQ(records[0].net, net.packed());
  EXPECT_EQ(records[0].bounds, (Rect{80, 200, 100, 210}));
  const auto rectangle = projection.payload({&rect_id, 1});
  ASSERT_EQ(rectangle.rectangles.size(), 1u);
  EXPECT_EQ(rectangle.rectangles.front().mask, 2u);
  EXPECT_EQ(rectangle.rectangles.front().spacing, 6);
  EXPECT_EQ(projection.payload({&polygon_id, 1}).polygons.front().design_rule_width, 9);
  EXPECT_EQ(projection.payload({&polygon_id, 1}).polygon_points,
            (std::vector<Point>{{100, 220}, {100, 260}, {90, 260}, {90, 230}, {60, 230}, {60, 220}}));
  const auto expanded = projection.payload({&via_id, 1});
  ASSERT_EQ(expanded.vias.size(), 1u);
  EXPECT_EQ(expanded.vias.front().origin, (Point{100, 250}));
  EXPECT_EQ(expanded.vias.front().orientation, static_cast<uint8_t>(DesignOrientation::kW));
  EXPECT_EQ(expanded.vias.front().top_mask, 3u);
  EXPECT_EQ(expanded.rectangles.front().rectangle, (Rect{98, 246, 102, 254}));
  EXPECT_EQ(expanded.rectangles.front().mask, 2u);
  ASSERT_EQ(expanded.polygons.size(), 1u);
  EXPECT_EQ(expanded.polygons.front().mask, 1u);
  const uint64_t upper_id = upper.packed();
  const auto upper_shapes = projection.query({0, 0, 500, 500}, {&upper_id, 1}, UINT32_MAX, 10);
  ASSERT_EQ(upper_shapes.handles.size(), 1u);
  EXPECT_EQ(upper_shapes.handles.front().id, via_id);

  input.origin = {1000, 2000};
  input.polygons.clear();
  input.vias.clear();
  netlist.updateBlockPin(pin, input);
  EXPECT_TRUE(projection.query({0, 0, 500, 500}, {}, UINT32_MAX, 10).handles.empty());
  EXPECT_EQ(projection.find(rect_id)->ref.bounds, (Rect{980, 2000, 1000, 2010}));
  EXPECT_FALSE(projection.find(polygon_id));
  EXPECT_FALSE(projection.find(via_id));
  EXPECT_TRUE(netlist.destroyBlockPin(pin));
  EXPECT_FALSE(projection.find(rect_id));
}

TEST_F(OwnerProjectionTest, NetRecordsUseFullOwnerAndStableLocalSerialAcrossDeletion)
{
  auto& routing = design.routingStorage();
  auto& netlist = design.netlistStorage();
  DesignNet first_value;
  first_value.name = "VDD";
  const auto first = netlist.createSpecialNet(std::move(first_value));
  DesignNet second_value;
  second_value.name = "VSS";
  const auto second = netlist.createSpecialNet(std::move(second_value));
  const auto first_serial = routing.appendNetShape(first, DesignNetRectangle{
      .layer = routing_layer, .rectangle = {0, 0, 10, 10}, .route_status = DesignWireStatus::kShield,
      .flags = DesignNetGeometryFlag::kHasMask | DesignNetGeometryFlag::kHasShape,
      .mask = 2, .shield_net = "shield", .shape = "STRIPE"});
  const auto retained_serial = routing.appendNetShape(first, DesignNetPolygon{
      .layer = routing_layer, .points = {{20, 0}, {60, 0}, {60, 10}, {30, 10}, {30, 40}, {20, 40}},
      .shield_net = {}, .shape = {}});
  const auto second_serial = routing.appendNetShape(second, DesignNetRectangle{
      .layer = routing_layer, .rectangle = {100, 0, 110, 10}, .shield_net = {}, .shape = {}});
  ASSERT_EQ(first_serial.value, second_serial.value);
  const auto first_records = owner(designNetOwner(first));
  const auto second_records = owner(designNetOwner(second));
  ASSERT_EQ(first_records.size(), 2u);
  ASSERT_EQ(second_records.size(), 1u);
  EXPECT_NE(first_records.front().id, second_records.front().id);
  EXPECT_EQ(first_records.front().net, first.packed());
  const auto removed_id = first_records.front().id;
  const auto retained_id = first_records.back().id;
  const auto before = projection.payload({&retained_id, 1});
  EXPECT_EQ(geometry::hitTestGeometry(before, {25, 30}, 0), retained_id);
  EXPECT_FALSE(geometry::hitTestGeometry(before, {50, 30}, 0));
  EXPECT_EQ(projection.payload({&removed_id, 1}).rectangles.front().mask, 2u);
  ASSERT_TRUE(projection.find(removed_id)->net_attributes);
  EXPECT_EQ(projection.find(removed_id)->net_attributes->shield_net, "shield");
  EXPECT_EQ(projection.find(removed_id)->net_attributes->shape, "STRIPE");

  EXPECT_TRUE(routing.destroyNetShape(first, first_serial));
  ASSERT_EQ(owner(designNetOwner(first)).size(), 1u);
  EXPECT_EQ(owner(designNetOwner(first)).front().id, retained_id);
  EXPECT_FALSE(projection.find(removed_id));
  const auto appended = routing.appendNetShape(first, DesignNetRectangle{
      .layer = routing_layer, .rectangle = {200, 0, 210, 10}, .shield_net = {}, .shape = {}});
  EXPECT_GT(appended.value, retained_serial.value);
  EXPECT_NE(owner(designNetOwner(first)).back().id, removed_id);
  EXPECT_EQ(owner(designNetOwner(first)).front().id, retained_id);
  routing.clearNetGeometry(first);
  EXPECT_FALSE(projection.find(retained_id));
  EXPECT_EQ(projection.find(second_records.front().id)->ref.owner, second.packed());
  EXPECT_TRUE(netlist.destroyNet(first));
  DesignNet recycled_value;
  recycled_value.name = "replacement";
  const auto recycled = netlist.createSpecialNet(std::move(recycled_value));
  ASSERT_EQ(entt::to_entity(recycled.entity()), entt::to_entity(first.entity()));
  ASSERT_NE(recycled.packed(), first.packed());
  static_cast<void>(routing.appendNetShape(recycled, DesignNetRectangle{
      .layer = routing_layer, .rectangle = {400, 0, 410, 10}, .shield_net = {}, .shape = {}}));
  ASSERT_EQ(owner(designNetOwner(recycled)).size(), 1u);
  EXPECT_NE(owner(designNetOwner(recycled)).front().id, removed_id);
  EXPECT_FALSE(projection.find(removed_id));
  EXPECT_EQ(before.polygon_points.size(), 6u);
}

TEST_F(OwnerProjectionTest, NetViaRecordsKeepMultipleOriginsAndPhysicalLayerPayloads)
{
  const auto upper = tech.createRoutingLayer({.name = "M2", .mask_count = 3});
  DesignVia definition;
  definition.name = "net_fixed";
  definition.rectangles = {{.layer = layer, .rectangle = {-4, -2, 4, 2}, .mask = 2}};
  definition.polygons = {{.layer = TechLayerId{upper.entity()},
                          .points = {{-3, -3}, {3, -3}, {3, 3}, {-3, 3}}, .mask = 1}};
  auto& routing = design.routingStorage();
  const auto via = routing.createVia(std::move(definition));
  DesignNet value;
  value.name = "VDD";
  const auto net = design.netlistStorage().createSpecialNet(std::move(value));
  static_cast<void>(routing.appendNetShape(net, DesignNetVia{
      .tech_via = {}, .design_via = via, .origins = {{100, 200}, {300, 400}}, .orientation = DesignOrientation::kW,
      .route_status = DesignWireStatus::kFixed, .flags = DesignNetGeometryFlag::kHasMask,
      .top_mask = 3, .cut_mask = 2, .bottom_mask = 1, .shield_net = {}, .shape = {}}));
  const auto records = owner(designNetOwner(net));
  ASSERT_EQ(records.size(), 1u);
  const auto id = records.front().id;
  EXPECT_EQ(records.front().kind, static_cast<uint8_t>(GeometryShapeKind::kNetVia));
  const auto payload = projection.payload({&id, 1});
  ASSERT_EQ(payload.vias.size(), 2u);
  EXPECT_EQ(payload.vias[1].origin, (Point{300, 400}));
  EXPECT_EQ(payload.vias.front().orientation, static_cast<uint8_t>(DesignOrientation::kW));
  EXPECT_EQ(payload.vias.front().top_mask, 3u);
  ASSERT_EQ(payload.rectangles.size(), 2u);
  ASSERT_EQ(payload.polygons.size(), 2u);
  EXPECT_EQ(payload.rectangles.front().rectangle, (Rect{98, 196, 102, 204}));
  EXPECT_EQ(payload.rectangles.front().mask, 2u);
  EXPECT_EQ(geometry::hitTestGeometry(payload, {300, 400}, 0), id);
  EXPECT_FALSE(geometry::hitTestGeometry(payload, {200, 300}, 0));
  const uint64_t upper_id = upper.packed();
  const auto selected = projection.payload({&id, 1}, {&upper_id, 1});
  EXPECT_TRUE(selected.rectangles.empty());
  EXPECT_EQ(selected.polygons.size(), 2u);
  EXPECT_EQ(projection.query({299, 399, 301, 401}, {&upper_id, 1}, UINT32_MAX, 1).handles.front().id, id);
  std::size_t pieces = 0;
  projection.find(id)->visit_layer_bounds([&](uint64_t, Rect bounds) {
    ++pieces;
    EXPECT_FALSE(bounds.contains(Point{200, 300}));
  });
  EXPECT_EQ(pieces, 4u);
}

}  // namespace
}  // namespace chip_view_backend
