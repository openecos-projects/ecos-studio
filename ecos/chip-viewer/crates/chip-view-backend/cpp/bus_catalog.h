#pragma once

#include <cstdint>
#include <functional>
#include <filesystem>
#include <string>
#include <vector>

namespace eccdb {
class DesignHierarchyStorage;
class DesignNetlistStorage;
}

namespace chip_view_backend::bus_detail {

struct BusEntry
{
  std::string name;
  int32_t left = 0;
  int32_t right = 0;
  std::vector<std::string> net_names;
  std::vector<std::string> pin_names;
};

// Resolve declared module-local bits through occurrence bindings. A display
// name alone is never evidence that a flat net belongs to a bus.
std::vector<BusEntry> hierarchy_buses(const eccdb::DesignHierarchyStorage& hierarchy,
                                    const eccdb::DesignNetlistStorage& flat,
                                    const std::function<bool()>& current);
std::vector<BusEntry> read_bus_metadata(const std::filesystem::path& path);
void write_bus_metadata(const std::filesystem::path& path, const std::vector<BusEntry>& entries);
std::filesystem::path saved_bus_metadata_path(std::filesystem::path design);

}  // namespace chip_view_backend::bus_detail
