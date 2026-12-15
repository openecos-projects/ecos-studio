// Standalone fixture producer: compile against the same ECCDB used by the
// bridge, then pass placed_pin.lef, bus_search.def and the output bundle path.
#include <filesystem>
#include <stdexcept>

#include "binary/v3/BinaryV3Archive.h"
#include "def/DefDesignImporter.h"
#include "lef/LefLibraryImporter.h"
#include "lef/LefTechImporter.h"
#include "session/ChipSession.h"

int main(int argc, char** argv)
{
  if (argc != 4) throw std::invalid_argument("expected LEF DEF OUTPUT");
  eccdb::ChipSession session;
  eccdb::LefTechImporter(session.technology()).import(std::filesystem::path{argv[1]});
  eccdb::LefLibraryImporter(session.technology(), session.library()).import(std::filesystem::path{argv[1]});
  eccdb::DefDesignImporter(session.design()).import(std::filesystem::path{argv[2]});
  auto& hierarchy = session.hierarchy();
  const auto child = hierarchy.addModule({
      .name = "child",
      .nets = {{"in0"}, {"in1"}, {"local"}},
      .ports = {{"I0", 0}, {"I1", 1}},
      .buses = {{"DATA", 3, 2, {0, 1}}, {"LOCAL", 0, 0, {2}}},
  });
  const auto top = hierarchy.addModule({
      .name = "top",
      .nets = {{"low"}, {"high"}, {"other"}, {"missing"}},
      .ports = {{"INPUT[0]", 0}, {"INPUT[1]", 1}},
      .instances = {{.name = "u", .module = child, .bindings = {{"I0", 0}, {"I1", 1}}},
                    {.name = "v", .module = child, .bindings = {{"I0", 1}, {"I1", 2}}}},
      .buses = {{"BUS", 1, 0, {1, 0}}, {"FALLBACK", 0, 0, {3}}},
  });
  hierarchy.setTop(top);
  eccdb::binary_v3::BinaryV3Archive::save(
      std::filesystem::path{argv[3]}, session, eccdb::binary_v3::BinaryDomainKind::kBundle,
      {eccdb::binary_v3::BinaryCodec::kNone});
}
