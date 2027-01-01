#include "replay_legacy.h"

#include <algorithm>
#include <array>
#include <filesystem>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <string_view>
#include <tuple>
#include <vector>

#include "ReplayShapeKey.h"
#include "chip-view-backend/src/bridge.rs.h"
#include "chip-view-backend/src/replay_legacy.rs.h"
#include "chip_view_backend.h"
#include "json.hpp"
#include "replay_legacy_io.h"
#include "replay_scene.h"
#include "session/ClockTreePack.h"

namespace chip_view_backend {
namespace {
using Json = nlohmann::json;
using namespace legacy_replay;
using namespace legacy_replay_io;
namespace fs = std::filesystem;

std::string owner_kind(uint8_t type)
{
  constexpr std::array names{"none", "die", "core", "row", "instance", "halo", "wire", "pdn", "via", "pin",
                             "blockage", "fill", "region", "slot", "track_grid", "gcell_grid", "obs", "pin", "pin"};
  return type < names.size() ? names[type] : "unknown";
}

std::string local_master(const std::string& local)
{
  std::istringstream stream(local);
  std::string result;
  for (std::string token; stream >> token;) {
    if (token.starts_with("master:") && token.size() > 7) result = token.substr(7);
  }
  return result;
}

Json project(const Tables& tables, const LegacyReplayLayout& layout, const std::set<std::string>& macros,
             const std::map<std::pair<std::string, std::string>, std::string>& nets)
{
  const auto& shapes = tables.shapes;
  const auto& owners = tables.owners;
  const auto& payload = tables.payload;
  const auto& owner_names = tables.owner_names;
  const auto& local_names = tables.local_names;
  std::map<uint16_t, std::string> layers;
  for (const auto& layer : layout.layers) layers[layer.id] = std::string(layer.name);

  struct Average
  {
    int64_t x{}, y{}, count{};
  };
  std::map<std::pair<uint32_t, std::string>, Average> pin_averages;
  std::map<uint32_t, std::string> instances;
  Json objects = Json::object();
  ecc::replay::ShapeKeys keys;
  for (uint64_t i = 0; i < shapes.header.record_count; ++i) {
    const auto shape = shapes.at<Shape>(i);
    if (shape.state != 1) continue;
    const auto owner = owners.at<Owner>(shape.owner_index);
    const auto found_name = owner_names.find({owner.type, owner.id});
    const auto name = found_name == owner_names.end() ? "" : found_name->second;
    const auto b = shape.bounds;
    if (owner.type == 17) {
      auto& average = pin_averages[{owner.path0, name}];
      average.x += static_cast<int64_t>(b.lx) + b.hx;
      average.y += static_cast<int64_t>(b.ly) + b.hy;
      average.count += 2;
      continue;
    }
    if (owner.type == 16) continue;
    require(b.lx <= b.hx && b.ly <= b.hy, "Invalid shared geometry bounds");
    const auto kind = owner_kind(owner.type);
    Json object{{"kind", kind}, {"name", name}, {"bbox", {b.lx, b.ly, b.hx, b.hy}}};
    std::string key;
    if (owner.type == 4) {
      const auto master = owner.name_id && owner.name_id <= local_names.size()
                              ? local_master(local_names[owner.name_id - 1]) : "";
      if (!master.empty()) object["master"] = master;
      if (macros.contains(master)) object["kind"] = "macro";
      object["placed"] = true;
      object["pins"] = Json::object();
      key = "inst:" + name;
      instances[owner.path0] = key;
    } else {
      const auto layer = layers.find(shape.layer);
      object["layer"] = layer == layers.end() ? std::to_string(shape.layer) : layer->second;
      if (owner.type == 8) {
        const auto parent = static_cast<uint8_t>(owner.id >> 56);
        object["net_kind"] = parent == 6 ? "signal" : parent == 7 ? "power" : "pin";
      }
      if (shape.kind == 2 && shape.payload_size == sizeof(Line) && shape.payload_offset <= payload.header.payload_size
          && sizeof(Line) <= payload.header.payload_size - shape.payload_offset) {
        const auto line = pod<Line>(payload.bytes, sizeof(Header) + shape.payload_offset);
        object["segment"] = {{"begin", {line.begin_x, line.begin_y}}, {"end", {line.end_x, line.end_y}}, {"width", line.width}};
      }
      key = kind == "die" || kind == "core" ? kind : kind == "halo" ? "halo:" + name
                  : keys.next("g:" + kind + ":", object.dump());
    }
    objects[key] = std::move(object);
  }
  for (const auto& [pin, average] : pin_averages) {
    const auto found = instances.find(pin.first);
    if (found == instances.end()) continue;
    auto& object = objects[found->second];
    const auto net = nets.find({object["name"].get<std::string>(), pin.second});
    object["pins"][pin.second] = {{"net", net == nets.end() ? "" : net->second},
                                  {"position", {average.x / average.count, average.y / average.count}}};
  }
  return objects;
}

}  // namespace

class LegacyReplaySession::Impl
{
 public:
  explicit Impl(const fs::path& path) : snapshot(path), tables(snapshot)
  {
    if (const auto dbu = snapshot.optional_value("dbu_per_micron")) {
      const auto units = number(*dbu);
      require(units <= UINT32_MAX, "Legacy DBU per micron exceeds range");
      layout.dbu_per_micron = static_cast<uint32_t>(units);
    }
    snapshot.text_rows("layers", [&](const auto& row) {
      if (row[0] == "layer_id") return;
      require(row.size() >= 8, "Invalid legacy layer metadata");
      const auto id = number(row[0]), order = number(row[1]);
      require(id <= UINT16_MAX && order <= UINT32_MAX, "Legacy layer metadata exceeds range");
      layout.layers.push_back({static_cast<uint16_t>(id), static_cast<uint32_t>(order),
                               row[7].empty() ? "L" + row[0] : row[7],
                               row[2].empty() ? "unknown" : row[2]});
    });
    snapshot.text_rows("masters", [&](const auto& row) {
      if (row[0] == "name") return;
      require(row.size() >= 10, "Invalid legacy master metadata");
      if (row[1].starts_with("BLOCK")) macros.insert(row[0]);
    });
    snapshot.connectivity([&](const auto& net, const auto& instance, const auto& pin) {
      endpoint_nets.try_emplace({instance, pin}, net);
      scene_endpoint_nets[{instance, pin}] = net;
    });
    snapshot.net_names([&](const auto& name) {
      declared_nets.insert(name);
      auto alias = name;
      std::erase(alias, '\\');
      const auto [found, added] = net_aliases.try_emplace(alias, name);
      if (!added && found->second != name) found->second.clear();
    });
    std::map<std::tuple<uint64_t, uint32_t, uint32_t, uint32_t>, uint64_t> via_ids;
    for (uint64_t i = 0; i < tables.shapes.header.record_count; ++i) {
      const auto shape = tables.shapes.at<Shape>(i);
      if (shape.state != 1) continue;
      const auto owner = tables.owners.at<Owner>(shape.owner_index);
      if (owner.type == 1 && !layout.has_die) {
        const auto b = shape.bounds;
        require(b.lx <= b.hx && b.ly <= b.hy, "Invalid legacy die bounds");
        layout.has_die = true;
        layout.die = {b.lx, b.ly, b.hx, b.hy};
      }
      const auto names = tables.owner_aliases.find({owner.type, owner.id});
      if (names == tables.owner_aliases.end()) continue;
      const auto& canonical = names->second.front();
      if (owner.type == 4 || owner.type == 5) instance_paths[trim(canonical)].insert(owner.path0);
      if (owner.type == 17) pin_shapes[{owner.path0, trim(canonical)}].push_back(i);
      if (owner.type == 18 || (owner.type == 9 && owner.path0 == 0)) port_shapes[trim(canonical)].push_back(i);
      if (owner.type == 6 || owner.type == 8) {
        for (const auto& name : names->second) net_shapes[name].insert(i);
      }
      if (owner.type == 8) {
        const auto [id, added] = via_ids.try_emplace({owner.id, owner.path0, owner.path1, owner.path2}, via_ids.size());
        (void) added;
        shape_vias[i] = id->second;
      }
    }
  }

  LegacyReplayShape shape(uint64_t index) const
  {
    const auto value = tables.shapes.at<Shape>(index);
    const auto b = value.bounds;
    require(b.lx <= b.hx && b.ly <= b.hy, "Invalid legacy route geometry bounds");
    const auto via = shape_vias.find(index);
    return {{b.lx, b.ly, b.hx, b.hy}, value.layer, via == shape_vias.end() ? UINT64_MAX : via->second};
  }

  Snapshot snapshot;
  Tables tables;
  LegacyReplayLayout layout{};
  std::set<std::string> macros;
  std::map<std::pair<std::string, std::string>, std::string> endpoint_nets;
  std::map<std::pair<std::string, std::string>, std::string> scene_endpoint_nets;
  std::map<std::string, std::set<uint32_t>> instance_paths;
  std::map<std::pair<uint32_t, std::string>, std::vector<uint64_t>> pin_shapes;
  std::map<std::string, std::vector<uint64_t>> port_shapes;
  std::map<std::string, std::set<uint64_t>> net_shapes;
  std::map<uint64_t, uint64_t> shape_vias;
  std::set<std::string> declared_nets;
  std::map<std::string, std::string> net_aliases;
};

namespace {
std::vector<std::string> name_variants(std::string_view value)
{
  const auto name = trim(value);
  if (name.empty()) return {};
  std::vector<std::string> result{name};
  const auto slash = name.find_last_of('/');
  if (slash != name.npos && slash + 1 < name.size()) result.push_back(trim(name.substr(slash + 1)));
  return result;
}
}  // namespace

LegacyReplaySession::LegacyReplaySession(::rust::Str manifest)
    : impl_(std::make_unique<Impl>(fs::path(std::string(manifest.data(), manifest.size())))) {}
LegacyReplaySession::~LegacyReplaySession() = default;

std::unique_ptr<LegacyReplaySession> open_legacy_replay(::rust::Str manifest)
{
  return std::make_unique<LegacyReplaySession>(manifest);
}

::rust::String LegacyReplaySession::scene_json() const
{
  return ::rust::String(project(impl_->tables, impl_->layout, impl_->macros, impl_->scene_endpoint_nets).dump());
}

rust::Vec<ReplaySceneObject> LegacyReplaySession::scene_objects() const
{
  return project_replay_scene_objects(project(impl_->tables, impl_->layout, impl_->macros, impl_->scene_endpoint_nets));
}

LegacyReplayLayout LegacyReplaySession::layout_metadata() const
{
  return impl_->layout;
}

LegacyReplayEndpoint LegacyReplaySession::endpoint(::rust::Str instance_arg, ::rust::Str pin_arg) const
{
  const std::string instance(instance_arg.data(), instance_arg.size()), pin(pin_arg.data(), pin_arg.size());
  LegacyReplayEndpoint result{};
  if (const auto net = impl_->endpoint_nets.find({instance, pin}); net != impl_->endpoint_nets.end()) result.net = net->second;
  std::set<uint64_t> indices;
  const auto collect = [&](const auto& table, const auto& key) {
    if (const auto found = table.find(key); found != table.end()) indices.insert(found->second.begin(), found->second.end());
  };
  if (instance.empty()) {
    for (const auto& name : name_variants(pin)) collect(impl_->port_shapes, name);
  } else {
    auto pins = name_variants(instance + "/" + pin);
    const auto local = name_variants(pin);
    pins.insert(pins.end(), local.begin(), local.end());
    for (const auto& name : name_variants(instance)) {
      if (const auto paths = impl_->instance_paths.find(name); paths != impl_->instance_paths.end()) {
        for (const auto path : paths->second) {
          for (const auto& pin_name : pins) collect(impl_->pin_shapes, std::pair{path, pin_name});
        }
      }
    }
  }
  for (const auto index : indices) result.shapes.push_back(impl_->shape(index));
  return result;
}

LegacyReplayNet LegacyReplaySession::net_geometry(::rust::Str name_arg, std::size_t limit) const
{
  std::string name(name_arg.data(), name_arg.size());
  if (!impl_->declared_nets.contains(name)) {
    auto alias = name;
    std::erase(alias, '\\');
    const auto found = impl_->net_aliases.find(alias);
    if (found != impl_->net_aliases.end() && !found->second.empty()) name = found->second;
  }
  LegacyReplayNet result{};
  result.name = name;
  if (const auto found = impl_->net_shapes.find(name); found != impl_->net_shapes.end()) {
    result.truncated = found->second.size() > limit;
    std::vector<uint64_t> indices(found->second.begin(), found->second.end());
    std::sort(indices.begin(), indices.end(), [&](auto a, auto b) {
      return impl_->tables.shapes.at<Shape>(a).id < impl_->tables.shapes.at<Shape>(b).id;
    });
    for (const auto index : indices) {
      if (result.shapes.size() == limit) break;
      const auto shape = impl_->shape(index);
      const auto& b = shape.bounds;
      if (!result.has_bounds) {
        result.bounds = b;
        result.has_bounds = true;
      } else {
        result.bounds = {std::min(result.bounds[0], b[0]), std::min(result.bounds[1], b[1]),
                         std::max(result.bounds[2], b[2]), std::max(result.bounds[3], b[3])};
      }
      result.shapes.push_back(shape);
    }
  }
  return result;
}

::rust::String read_legacy_replay_scene(::rust::Str manifest)
{
  return open_legacy_replay(manifest)->scene_json();
}

ReplayClockTables read_legacy_clock_tables(::rust::Slice<const ClockTablePath> paths)
{
  using namespace eccdb;
  require(paths.size() == 5, "Expected five legacy clock-tree tables");
  const auto path_at = [&](std::size_t index) {
    const auto& path = paths[index].bytes;
    return fs::path(std::string(reinterpret_cast<const char*>(path.data()), path.size()));
  };
  const auto meta_path = path_at(0);
  for (std::size_t i = 1; i < paths.size(); ++i) {
    require(path_at(i).parent_path() == meta_path.parent_path(), "Clock-tree files do not belong to one epoch");
  }
  const auto raw = read_file(meta_path);
  require(raw.size() >= sizeof(Header), "Truncated clock-tree metadata file: " + meta_path.string());
  const auto header = pod<Header>(raw, 0);
  require(header.magic == 0x454347454f4d3031ULL && header.schema_version == 1
              && header.header_size == sizeof(Header) && header.file_kind == 12
              && header.record_size == sizeof(ClockTreeMetaRecord) && header.record_count == 1
              && header.payload_size == raw.size() - sizeof(Header),
          "Invalid clock-tree metadata file: " + meta_path.string());
  const auto meta = pod<ClockTreeMetaRecord>(raw, sizeof(Header));
  const auto clock_size = uint64_t{meta.clock_count} * sizeof(ClockRecord);
  const auto root_size = uint64_t{meta.root_count} * sizeof(uint32_t);
  require(meta.schema_version == kClockTreeSchemaVersion
              && header.payload_size == sizeof(meta) + clock_size + root_size,
          "Invalid clock-tree metadata schema or record counts");
  const auto bytes = [](const uint8_t* data, std::size_t size) {
    ::rust::Vec<uint8_t> out;
    out.reserve(size);
    for (std::size_t i = 0; i < size; ++i) out.push_back(data[i]);
    return out;
  };
  const auto read_records = [&](std::size_t index, uint16_t kind, uint32_t stride, uint64_t count) {
    const auto path = path_at(index);
    try {
      const Table table(path, kind, stride);
      require(table.header.record_count == count, "Invalid clock-tree record count");
      return bytes(table.bytes.data() + sizeof(Header), table.header.payload_size);
    } catch (const std::exception& error) {
      throw std::runtime_error(path.string() + ": " + error.what());
    }
  };
  const auto* payload = raw.data() + sizeof(Header);
  return {
      .present = true,
      .meta = bytes(payload, sizeof(meta)),
      .clocks = bytes(payload + sizeof(meta), clock_size),
      .roots = bytes(payload + sizeof(meta) + clock_size, root_size),
      .nodes = read_records(1, 13, sizeof(ClockNodeRecord), meta.node_count),
      .edges = read_records(2, 14, sizeof(ClockEdgeRecord), meta.edge_count),
      .timing = read_records(3, 15, sizeof(ClockTimingRecord), meta.timing_count),
      .strings = read_records(4, 16, 1, meta.string_size),
  };
}

}  // namespace chip_view_backend
