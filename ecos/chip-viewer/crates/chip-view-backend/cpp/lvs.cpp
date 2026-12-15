#include "lvs.h"
#include "chip-view-backend/src/lvs.rs.h"

#include <algorithm>
#include <array>
#include <set>
#include "index/SpatialRTree.h"
#include "replay_legacy_io.h"

namespace chip_view_backend {
namespace {

using legacy_replay_io::Json;
using legacy_replay_io::require;

const Json& field(const Json& row, const char* name)
{
  static const Json missing;
  const auto found = row.find(name);
  return found == row.end() ? missing : *found;
}

std::string text(const Json& value, const char* fallback)
{
  return value.is_string() ? value.get<std::string>() : fallback;
}

std::optional<std::size_t> count(const Json& value)
{
  if (value.is_number_unsigned() && value.get<uint64_t>() <= SIZE_MAX) return value.get<std::size_t>();
  if (!value.is_number_unsigned() && value.is_number_integer() && value.get<int64_t>() >= 0
      && static_cast<uint64_t>(value.get<int64_t>()) <= SIZE_MAX) return value.get<std::size_t>();
  return {};
}

std::optional<int64_t> integer(const Json& value)
{
  if (!value.is_number_integer() || (value.is_number_unsigned() && value.get<uint64_t>() > INT64_MAX)) return {};
  return value.get<int64_t>();
}

double percentage(const Json& value)
{
  return value.is_number() ? value.get<double>() : 0.0;
}

void append_summary(LvsReport& report, const Json& root)
{
  const auto& connectivity = field(root, "connectivity");
  if (connectivity.is_array()) {
    for (const auto& row : connectivity) {
      if (!row.contains("open") || !row.contains("short")) continue;
      const auto& open = row["open"];
      const auto& short_data = row["short"];
      const auto open_count = count(field(open, "count")).value_or(0);
      const auto short_count = count(field(short_data, "count")).value_or(0);
      if (!open_count && !short_count) continue;
      report.connectivity.push_back({
          .name = text(field(row, "connectivity"), "Unknown connectivity"),
          .total = count(field(row, "total")).value_or(0),
          .open = open_count,
          .open_percentage = percentage(field(open, "percentage")),
          .short_count = short_count,
          .short_percentage = percentage(field(short_data, "percentage")),
      });
    }
  }

  const auto& entities = field(root, "entity");
  if (entities.is_array()) {
    for (const auto& row : entities) {
      const auto def = integer(field(row, "def")).value_or(0);
      const auto netlist = integer(field(row, "netlist")).value_or(0);
      auto difference = integer(field(row, "difference"));
      if (!difference) {
        if (netlist > 0 && def < INT64_MIN + netlist) difference = INT64_MIN;
        else if (netlist < 0 && def > INT64_MAX + netlist) difference = INT64_MAX;
        else difference = def - netlist;
      }
      if (*difference) {
        report.entities.push_back({
            .entity = text(field(row, "entity"), "Unknown entity"),
            .def_count = def,
            .netlist_count = netlist,
            .difference = *difference,
        });
      }
    }
  }
}

template <typename Coordinate>
std::optional<std::array<Coordinate, 4>> read_rect(const Json& rect)
{
  if (!rect.is_array() || rect.size() != 4) return {};
  std::array<Coordinate, 4> bounds{};
  for (std::size_t i = 0; i < bounds.size(); ++i) {
    const auto value = integer(rect[i]);
    if (!value || *value < std::numeric_limits<Coordinate>::min()
        || *value > std::numeric_limits<Coordinate>::max()) return {};
    bounds[i] = static_cast<Coordinate>(*value);
  }
  return bounds;
}

void include_bounds(bool& present, std::array<int32_t, 4>& bounds, const std::array<int32_t, 4>& next)
{
  if (present) {
    bounds = {std::min(bounds[0], next[0]), std::min(bounds[1], next[1]),
              std::max(bounds[2], next[2]), std::max(bounds[3], next[3])};
  } else {
    bounds = next;
    present = true;
  }
}

struct Group
{
  LvsFault fault{};
  std::set<std::size_t> components;
  std::vector<std::array<int32_t, 4>> shapes;
};

void append_fault(Group& group, const Json& row)
{
  const auto& components = field(row, "components");
  if (components.is_array()) {
    for (const auto& item : components) {
      if (const auto id = count(item)) group.components.insert(*id);
    }
  }

  auto& fault = group.fault;
  const auto& terminals = field(row, "terminals");
  if (terminals.is_array()) {
    fault.terminal_count += terminals.size();
    for (const auto& terminal : terminals) {
      if (fault.terminal_examples.size() == 3) break;
      if (terminal.is_string()) fault.terminal_examples.push_back(terminal.get<std::string>());
    }
  }

  const auto& shapes = field(row, "shapes");
  if (shapes.is_array()) {
    fault.shape_count += shapes.size();
    for (const auto& shape : shapes) {
      auto bounds = read_rect<int32_t>(field(shape, "rect"));
      if (!bounds) continue;
      if ((*bounds)[0] > (*bounds)[2]) std::swap((*bounds)[0], (*bounds)[2]);
      if ((*bounds)[1] > (*bounds)[3]) std::swap((*bounds)[1], (*bounds)[3]);
      include_bounds(fault.has_bbox, fault.bbox, *bounds);
      group.shapes.push_back(*bounds);
    }
  }
}

::rust::Vec<::rust::String> replay_names(const Json& value)
{
  ::rust::Vec<::rust::String> names;
  if (value.is_string() && !value.get_ref<const std::string&>().empty()) {
    names.push_back(value.get<std::string>());
  }
  if (value.is_array()) {
    for (const auto& item : value) if (item.is_string()) names.push_back(item.get<std::string>());
  }
  return names;
}

}  // namespace

class LvsGeometry::Impl
{
 public:
  using Key = std::pair<std::size_t, std::size_t>;
  using Tree = eccdb::detail::SpatialRTree<Key>;

  explicit Impl(std::vector<std::vector<std::array<int32_t, 4>>> shapes)
      : groups(std::move(shapes)), tree(entries())
  {}

  std::vector<Tree::value_type> entries() const
  {
    std::vector<Tree::value_type> result;
    for (std::size_t group = 0; group < groups.size(); ++group) {
      for (std::size_t index = 0; index < groups[group].size(); ++index) {
        const auto& b = groups[group][index];
        result.emplace_back(eccdb::detail::spatialBox({b[0], b[1], b[2], b[3]}), Key{group, index});
      }
    }
    return result;
  }

  std::vector<std::vector<std::array<int32_t, 4>>> groups;
  Tree tree;
};

LvsGeometry::LvsGeometry(std::vector<std::vector<std::array<int32_t, 4>>> groups)
    : impl_(std::make_unique<Impl>(std::move(groups)))
{}
LvsGeometry::~LvsGeometry() = default;

::rust::Vec<LvsRect> LvsGeometry::intersecting(const std::array<int32_t, 4>& bounds, std::size_t group) const
{
  ::rust::Vec<LvsRect> result;
  const auto query = boost::geometry::index::intersects(
      eccdb::detail::spatialBox({bounds[0], bounds[1], bounds[2], bounds[3]}));
  std::vector<Impl::Key> keys;
  for (auto it = impl_->tree.qbegin(query); it != impl_->tree.qend(); ++it) {
    if (group == SIZE_MAX || it->second.first == group) keys.push_back(it->second);
  }
  // Preserve the original drawing order when translucent rectangles overlap.
  std::sort(keys.begin(), keys.end());
  result.reserve(keys.size());
  for (const auto& [row, column] : keys) result.push_back({impl_->groups[row][column]});
  return result;
}

LvsReport load_lvs(::rust::Str source)
{
  const std::filesystem::path path{std::string(source)};
  LvsReport result{};
  std::map<std::pair<std::string, std::string>, Group> groups;
  const auto visit = [&](const Json& row) {
    auto key = std::pair{text(field(row, "type"), "Unknown violation"), text(field(row, "net"), "unknown")};
    append_fault(groups[std::move(key)], row);
  };
  if (path.extension() == ".gdisplay") {
    append_summary(result, legacy_replay_io::read_display_rows(path, "lvs", visit));
  } else {
    const auto bytes = legacy_replay_io::read_file(path);
    const auto root = Json::parse(legacy_replay_io::as_chars(bytes.data()),
                                  legacy_replay_io::as_chars(bytes.data() + bytes.size()));
    const auto& run_state = field(field(root, "run"), "state");
    result.has_run_state = run_state.is_string();
    if (result.has_run_state) result.run_state = run_state.get<std::string>();
    append_summary(result, root);
    const auto& rows = field(root, "violations");
    if (rows.is_array()) for (const auto& row : rows) visit(row);
  }
  result.groups.reserve(groups.size());
  std::vector<std::vector<std::array<int32_t, 4>>> shapes;
  shapes.reserve(groups.size());
  for (auto& [key, group] : groups) {
    auto& fault = group.fault;
    fault.violation_type = key.first;
    fault.net = key.second;
    fault.component_count = group.components.size();
    for (const auto id : group.components) {
      if (fault.component_examples.size() == 8) break;
      fault.component_examples.push_back(id);
    }
    if (fault.has_bbox) include_bounds(result.has_bbox, result.bbox, fault.bbox);
    result.groups.push_back(std::move(fault));
    shapes.push_back(std::move(group.shapes));
  }
  result.geometry = std::make_unique<LvsGeometry>(std::move(shapes));
  return result;
}

::rust::Vec<ReplayLvsFault> read_replay_lvs(::rust::Str source)
{
  ::rust::Vec<ReplayLvsFault> result;
  legacy_replay_io::read_display_rows(std::filesystem::path{std::string(source)}, "lvs", [&](const Json& row) {
    ReplayLvsFault item{
        .label = text(field(row, "type"), "LVS"),
        .nets = replay_names(field(row, "net")),
        .instances = replay_names(field(row, "instance")),
        .bboxes = {},
        .details_json = row.dump(),
    };
    const auto& shapes = field(row, "shapes");
    if (shapes.is_array()) {
      for (const auto& shape : shapes) {
        const auto bounds = read_rect<int64_t>(field(shape, "rect"));
        require(bounds.has_value(), "Invalid Replay LVS shape rectangle");
        item.bboxes.push_back({*bounds});
      }
    }
    result.push_back(std::move(item));
  });
  return result;
}

}  // namespace chip_view_backend
