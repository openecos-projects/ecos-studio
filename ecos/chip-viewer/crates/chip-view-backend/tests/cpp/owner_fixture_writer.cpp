#include <filesystem>
#include <iostream>

#include "binary/v3/BinaryV3Archive.h"

int main(int argc, char** argv)
{
  if (argc != 2 && (argc != 3 || std::string_view{argv[2]} != "special-nets")) {
    std::cerr << "usage: owner_fixture_writer OUTPUT.eccdb [special-nets]\n";
    return 2;
  }
  using namespace eccdb;
  ChipSession session;
  auto& tech = session.technology();
  auto& design = session.design();
  auto& netlist = design.netlistStorage();
  design.globalStorage().setInfo({.name = "net_owner_projection", .database_units_per_micron = 1000});
  design.globalStorage().setDieArea({.boundary = {{-100, -100}, {2000, 2000}}});
  const auto m1 = tech.createRoutingLayer({.name = "M1", .mask_count = 3});
  const auto cut = tech.createCutLayer({.name = "V1", .mask_count = 3});
  const auto m2 = tech.createRoutingLayer({.name = "M2", .mask_count = 3});
  DesignNet signal_value;
  signal_value.name = "signal";
  signal_value.use = DesignSignalUse::kSignal;
  const auto signal = netlist.createNet(std::move(signal_value));
  DesignNet clock_value;
  clock_value.name = "clock";
  clock_value.use = DesignSignalUse::kClock;
  const auto clock = netlist.createNet(std::move(clock_value));
  DesignNet power_value;
  power_value.name = "VDD";
  power_value.use = DesignSignalUse::kPower;
  const auto power = netlist.createSpecialNet(std::move(power_value));
  design.guideStorage().replaceGuides(signal,
      {{.box = {0, 0, 100, 100}, .layer = m1, .via_layer = m2,
        .flags = DesignRouteGuideFlag::kCongested | DesignRouteGuideFlag::kConnectedToTerm},
       {.box = {200, 0, 300, 100}, .layer = m2}});
  design.guideStorage().replaceGuides(clock, {{.box = {0, 200, 100, 300}, .layer = m1}});
  design.guideStorage().replaceGuides(power, {{.box = {200, 200, 300, 300}, .layer = m1}});
  design.guideStorage().replaceTrackAssignments(signal,
      {{.layer = m1, .box = {0, 150, 300, 150}}, {.layer = m2, .box = {350, 150, 350, 150}},
       {.layer = m1, .box = {0, 150, 300, 150}}});
  DesignVia definition;
  definition.name = "fixed";
  definition.rectangles = {{.layer = TechLayerId{m1.entity()}, .rectangle = {-4, -2, 4, 2}, .mask = 2},
                           {.layer = TechLayerId{cut.entity()}, .rectangle = {-1, -1, 1, 1}, .mask = 3}};
  definition.polygons = {{.layer = TechLayerId{m2.entity()},
                         .points = {{-3, -3}, {3, -3}, {3, 3}, {-3, 3}}, .mask = 1}};
  const auto via = design.routingStorage().createVia(std::move(definition));
  if (argc == 3) {
    design.globalStorage().setDieArea({.boundary = {{-100, -100}, {2000000, 2000000}}});
    auto& routing = design.routingStorage();
    static_cast<void>(routing.appendNetShape(power, DesignNetRectangle{
        .layer = m1, .rectangle = {400, 400, 450, 450}, .route_status = DesignWireStatus::kShield,
        .flags = DesignNetGeometryFlag::kHasMask | DesignNetGeometryFlag::kHasShape,
        .mask = 2, .shield_net = "VSS", .shape = "STRIPE"}));
    static_cast<void>(routing.appendNetShape(power, DesignNetPolygon{
        .layer = m2, .points = {{500, 400}, {560, 400}, {560, 410}, {510, 410}, {510, 460}, {500, 460}},
        .route_status = DesignWireStatus::kFixed, .flags = DesignNetGeometryFlag::kHasMask,
        .mask = 1, .shield_net = {}, .shape = {}}));
    static_cast<void>(routing.appendNetShape(power, DesignNetVia{
        .tech_via = {}, .design_via = via, .origins = {{600, 500}, {800, 700}},
        .orientation = DesignOrientation::kW, .route_status = DesignWireStatus::kShield,
        .flags = DesignNetGeometryFlag::kHasMask | DesignNetGeometryFlag::kHasShape,
        .top_mask = 3, .cut_mask = 2, .bottom_mask = 1, .shield_net = "VSS", .shape = "STRIPE"}));
    DesignBlockTerm power_term;
    power_term.name = "POWER_IN";
    netlist.connect(netlist.createBlockTerm(std::move(power_term)), power);
    DesignNet ground_value;
    ground_value.name = "VSS";
    ground_value.use = DesignSignalUse::kGround;
    const auto ground = netlist.createSpecialNet(std::move(ground_value));
    static_cast<void>(routing.appendNetShape(ground, DesignNetRectangle{
        .layer = m1, .rectangle = {900, 400, 950, 450}, .shield_net = {}, .shape = {}}));
  }
  DesignBlockTerm term_value;
  term_value.name = "IN";
  const auto term = netlist.createBlockTerm(std::move(term_value));
  netlist.connect(term, signal);
  DesignBlockPin pin;
  pin.flags = DesignBlockPinFlag::kHasPlacement | DesignBlockPinFlag::kExplicit;
  pin.origin = {1000, 1000};
  pin.orientation = DesignOrientation::kW;
  pin.placement_status = DesignPlacementStatus::kPlaced;
  pin.rectangles = {{.layer = TechLayerId{m1.entity()}, .rectangle = {0, 0, 10, 20},
                    .flags = DesignPinShapeFlag::kHasMask, .mask = 2}};
  pin.polygons = {{.layer = TechLayerId{m1.entity()},
                  .points = {{20, 0}, {60, 0}, {60, 10}, {30, 10}, {30, 40}, {20, 40}}}};
  pin.vias = {{.design_via = via, .origin = {50, 0}, .flags = DesignPinViaFlag::kHasMask,
               .top_mask = 3, .cut_mask = 2, .bottom_mask = 1}};
  static_cast<void>(netlist.createBlockPin(term, std::move(pin)));
  binary_v3::BinaryV3Archive::save(std::filesystem::path{argv[1]}, session,
      binary_v3::BinaryDomainKind::kBundle, {binary_v3::BinaryCodec::kNone});
}
