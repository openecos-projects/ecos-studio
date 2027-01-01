#include "bus_catalog.h"

#include <algorithm>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "design/hierarchy/DesignHierarchyStorage.h"
#include "design/netlist/storage/DesignNetlistStorage.h"

namespace chip_view_backend::bus_detail {
namespace {

class Occurrences
{
 public:
  Occurrences(const eccdb::DesignHierarchyStorage& hierarchy, const eccdb::DesignNetlistStorage& flat,
              const std::function<bool()>& current)
      : hierarchy_(hierarchy), flat_(flat), current_(current) {}

  std::vector<BusEntry> collect()
  {
    if (const auto root = hierarchy_.top()) visit(*root, "", {});
    if (!current_()) return {};
    std::ranges::sort(entries_, {}, &BusEntry::name);
    return std::move(entries_);
  }

 private:
  bool check() const { return current_(); }

  void visit(eccdb::DesignModuleId id, const std::string& path,
             std::map<std::string, std::string> bindings)
  {
    if (!check()) return;
    if (!ancestors_.insert(id).second) throw std::runtime_error("recursive Bus hierarchy at " + path);
    const auto& module = hierarchy_.module(id);
    std::vector<std::optional<std::string>> nets(module.nets.size());
    for (const auto& port : module.ports) {
      auto& net = nets.at(port.net);
      if (auto binding = bindings.extract(port.name); !binding.empty()) {
        if (net && *net != binding.mapped()) throw std::runtime_error("conflicting Bus port bindings");
        net = std::move(binding.mapped());
      }
    }
    if (!bindings.empty()) throw std::runtime_error("unknown Bus hierarchy port");

    std::vector<std::string> local_names;
    local_names.reserve(module.nets.size());
    for (const auto& net : module.nets) local_names.push_back(net.name);
    std::set<std::size_t> bit_indices;
    for (const auto& bus : module.buses) {
      const auto width = std::max<int64_t>(bus.left, bus.right) - std::min<int64_t>(bus.left, bus.right) + 1;
      if (std::cmp_not_equal(width, bus.bits.size())) throw std::runtime_error("Bus width differs from declared bits");
      int64_t bit = bus.left;
      for (const auto index : bus.bits) {
        if (!bit_indices.insert(index).second) throw std::runtime_error("net occurs in multiple Bus declarations");
        local_names.at(index) = bus.name + "[" + std::to_string(bit) + "]";
        bit += bus.left <= bus.right ? 1 : -1;
      }
    }
    for (std::size_t index = 0; index < nets.size(); ++index) {
      if (!nets[index]) nets[index] = path + local_names[index];
      if (const auto flat = flat_.findNet(*nets[index])) nets[index] = flat_.net(flat).name;
    }
    for (const auto& bus : module.buses) {
      if (!check()) return;
      BusEntry entry{.name = path + bus.name, .left = bus.left, .right = bus.right, .net_names = {}, .pin_names = {}};
      for (const auto index : bus.bits) {
        const auto& name = *nets.at(index);
        if (flat_.findNet(name)) entry.net_names.push_back(name);
        if (path.empty()) {
          for (const auto& port : module.ports) {
            if (port.net == index && flat_.findBlockTerm(port.name)) entry.pin_names.push_back(port.name);
          }
        }
      }
      entries_.push_back(std::move(entry));
    }
    for (const auto& instance : module.instances) {
      if (!check()) return;
      if (!instance.module) continue;
      std::map<std::string, std::string> child_bindings;
      for (const auto& binding : instance.bindings) {
        if (!child_bindings.emplace(binding.port, *nets.at(binding.net)).second) {
          throw std::runtime_error("duplicate Bus hierarchy binding");
        }
      }
      visit(*instance.module, path + instance.name + "/", std::move(child_bindings));
    }
    ancestors_.erase(id);
  }

  const eccdb::DesignHierarchyStorage& hierarchy_;
  const eccdb::DesignNetlistStorage& flat_;
  const std::function<bool()>& current_;
  std::set<eccdb::DesignModuleId> ancestors_;
  std::vector<BusEntry> entries_;
};

}  // namespace

std::vector<BusEntry> hierarchy_buses(const eccdb::DesignHierarchyStorage& hierarchy,
                                    const eccdb::DesignNetlistStorage& flat,
                                    const std::function<bool()>& current)
{
  return Occurrences{hierarchy, flat, current}.collect();
}

}  // namespace chip_view_backend::bus_detail
