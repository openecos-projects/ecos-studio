#include "findings.h"
#include "chip-view-backend/src/findings.rs.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include "index/SpatialRTree.h"
#include "replay_legacy_io.h"

namespace chip_view_backend {
namespace {

using legacy_replay_io::Json;
using legacy_replay_io::fields;
using legacy_replay_io::require;
using legacy_replay_io::fs::path;

struct Count
{
  uint64_t total = 0;
  std::map<std::string, uint64_t> layers;

  void use_layer_total()
  {
    if (!total) {
      for (const auto& [layer, count] : layers) total += count;
    }
  }
};
using Counts = std::map<std::string, Count>;

const Json& field(const Json& value, std::string_view key)
{
  static const Json missing;
  const auto found = value.find(key);
  return found == value.end() ? missing : *found;
}

const Json& first_field(const Json& value, std::string_view key, const Json& fallback, std::string_view other)
{
  const auto found = value.find(key);
  return found == value.end() ? field(fallback, other) : *found;
}

std::string lower(std::string value)
{
  for (auto& c : value) if ('A' <= c && c <= 'Z') c += 'a' - 'A';
  return value;
}

std::string string_or(const Json& value, const char* fallback)
{
  return value.is_string() ? value.get<std::string>() : fallback;
}

std::optional<int32_t> coordinate(const Json& value)
{
  if (!value.is_number_integer()) return {};
  if (value.is_number_unsigned() && value.get<uint64_t>() > INT32_MAX) return {};
  const auto n = value.get<int64_t>();
  if (n < INT32_MIN || n > INT32_MAX) return {};
  return static_cast<int32_t>(n);
}

int64_t size_value(const Json& value)
{
  if (value.is_number_integer() && (!value.is_number_unsigned() || value.get<uint64_t>() <= INT64_MAX)) {
    return value.get<int64_t>();
  }
  const double rounded = std::round(value.get<double>());
  if (rounded >= static_cast<double>(INT64_MAX)) return INT64_MAX;
  if (rounded <= static_cast<double>(INT64_MIN)) return INT64_MIN;
  return static_cast<int64_t>(rounded);
}

::rust::Vec<::rust::String> names(const Json& value, bool allow_single)
{
  ::rust::Vec<::rust::String> result;
  if (allow_single && value.is_string()) result.push_back(value.get<std::string>());
  if (value.is_array()) {
    for (const auto& item : value) if (item.is_string()) result.push_back(item.get<std::string>());
  }
  return result;
}

std::optional<FindingRow> parse_row(const Json& item, const std::string& kind, const std::string& layer, bool antenna)
{
  const auto& location = antenna && item.contains("location") ? item["location"] : item;
  const auto lx = coordinate(antenna ? first_field(location, "lx", item, "llx") : field(item, "llx"));
  const auto ly = coordinate(antenna ? first_field(location, "ly", item, "lly") : field(item, "lly"));
  const auto hx = coordinate(antenna ? first_field(location, "hx", item, "urx") : field(item, "urx"));
  const auto hy = coordinate(antenna ? first_field(location, "hy", item, "ury") : field(item, "ury"));
  if (!lx || !ly || !hx || !hy) return {};
  const auto& size = field(item, "required_size");
  return FindingRow{
      .kind = kind,
      .layer = lower(layer),
      .bounds = {std::min(*lx, *hx), std::min(*ly, *hy), std::max(*lx, *hx), std::max(*ly, *hy)},
      .has_required_size = size.is_number(),
      .required_size = size.is_number() ? size_value(size) : 0,
      .nets = names(field(item, "net"), antenna),
      .instances = names(antenna ? first_field(item, "inst", item, "instance") : field(item, "inst"), antenna),
  };
}

uint64_t number(const Json& value)
{
  return value.is_number_unsigned() ? value.get<uint64_t>() : 0;
}

Counts located_counts(const ::rust::Vec<FindingRow>& rows)
{
  Counts counts;
  for (const auto& row : rows) {
    auto& entry = counts[std::string(row.kind)];
    ++entry.total;
    ++entry.layers[std::string(row.layer)];
  }
  return counts;
}

void merge(Counts& target, const Counts& source)
{
  for (const auto& [kind, count] : source) {
    auto& entry = target[kind];
    if (!entry.total) entry.total = count.total;
    entry.layers.insert(count.layers.begin(), count.layers.end());
  }
}

Counts read_data(const path& source, bool antenna, ::rust::Vec<FindingRow>& rows)
{
  if (source.extension() == ".gdisplay") {
    legacy_replay_io::read_display_rows(source, antenna ? "antenna" : "drc", [&](const Json& row) {
      const auto& kind = field(row, "type");
      const auto& layer = field(row, "layer");
      require(antenna || (kind.is_string() && layer.is_string()), "Missing DRC rule or layer");
      auto finding = parse_row(row, string_or(kind, "unknown"), string_or(layer, "unknown"), antenna);
      require(finding.has_value(), "Invalid finding record");
      rows.push_back(std::move(*finding));
    });
    return located_counts(rows);
  }

  const auto bytes = legacy_replay_io::read_file(source);
  const auto root = Json::parse(legacy_replay_io::as_chars(bytes.data()), legacy_replay_io::as_chars(bytes.data() + bytes.size()));
  const auto& report = field(root, antenna ? "antenna" : "drc");
  const auto& distribution = field(report, "distribution");
  const auto& violations = field(root, "violations");
  require(distribution.is_object() || (antenna && !report.contains("distribution") && violations.is_array()),
          antenna ? "Expected antenna.distribution or violations" : "Expected an object at drc.distribution");
  Counts counts;
  if (distribution.is_object()) {
    for (const auto& [kind, type] : distribution.items()) {
      auto& count = counts[kind];
      count.total = number(field(type, "number"));
      const auto& layers = field(type, "layers");
      if (layers.is_object()) {
        for (const auto& [layer, node] : layers.items()) {
          const auto reported = number(field(node, "number"));
          if (reported) count.layers[antenna ? layer : lower(layer)] += reported;
          const auto& items = field(node, "list");
          if (items.is_array()) {
            for (const auto& item : items) {
              if (auto finding = parse_row(item, kind, layer, antenna)) rows.push_back(std::move(*finding));
            }
          }
        }
      }
      count.use_layer_total();
    }
  }
  if (antenna && violations.is_array()) {
    for (const auto& item : violations) {
      auto finding = parse_row(item, string_or(field(item, "type"), "Unknown"),
                               string_or(field(item, "layer"), "unknown"), true);
      if (finding) rows.push_back(std::move(*finding));
    }
  }
  if (antenna) merge(counts, located_counts(rows));
  return counts;
}

Counts read_stats(const path& source, bool antenna)
{
  const auto bytes = legacy_replay_io::read_file(source);
  std::istringstream input(std::string(bytes.begin(), bytes.end()));
  const auto csv_fields = [](const std::string& line) {
    auto result = fields(line, ',');
    for (auto& value : result) {
      const auto begin = value.find_first_not_of('"');
      value = begin == value.npos ? "" : value.substr(begin, value.find_last_not_of('"') - begin + 1);
    }
    return result;
  };
  std::string line;
  while (std::getline(input, line) && legacy_replay_io::trim(line).empty()) {}
  const auto headers = csv_fields(line);
  Counts counts;
  while (std::getline(input, line)) {
    const auto columns = csv_fields(line);
    const auto kind = legacy_replay_io::trim(columns.front());
    if (kind.empty() || lower(kind) == "total") continue;
    auto& count = counts[kind];
    count = {};
    for (std::size_t i = 1; i < std::min(headers.size(), columns.size()); ++i) {
      const auto trimmed = legacy_replay_io::trim(columns[i]);
      auto field = std::string_view{trimmed};
      if (field.starts_with('+')) field.remove_prefix(1);
      uint64_t value = 0;
      const auto [end, error] = std::from_chars(field.data(), field.data() + field.size(), value);
      if (error != std::errc{} || end != field.data() + field.size()) continue;
      if (lower(headers[i]) == "total") count.total = value;
      else if (value && antenna) count.layers[headers[i]] = value;
      else if (value) count.layers[lower(headers[i])] += value;
    }
    count.use_layer_total();
  }
  return counts;
}

}  // namespace

class FindingIndex::Impl
{
 public:
  using Tree = eccdb::detail::SpatialRTree<std::size_t>;
  static std::vector<Tree::value_type> entries(const ::rust::Vec<FindingRow>& rows)
  {
    std::vector<Tree::value_type> result;
    result.reserve(rows.size());
    for (std::size_t i = 0; i < rows.size(); ++i) {
      const auto& b = rows[i].bounds;
      result.emplace_back(eccdb::detail::spatialBox({b[0], b[1], b[2], b[3]}), i);
    }
    return result;
  }

  explicit Impl(const ::rust::Vec<FindingRow>& rows) : tree(entries(rows)), counts(located_counts(rows)) {}
  Tree tree;
  Counts counts;
};

FindingIndex::FindingIndex(const ::rust::Vec<FindingRow>& rows) : impl_(std::make_unique<Impl>(rows)) {}
FindingIndex::~FindingIndex() = default;

::rust::Vec<std::size_t> FindingIndex::intersecting(const std::array<int32_t, 4>& b) const
{
  ::rust::Vec<std::size_t> result;
  const auto query = boost::geometry::index::intersects(eccdb::detail::spatialBox({b[0], b[1], b[2], b[3]}));
  for (auto it = impl_->tree.qbegin(query); it != impl_->tree.qend(); ++it) result.push_back(it->second);
  return result;
}

std::size_t FindingIndex::visible_count(::rust::Slice<const ::rust::String> types,
                                        ::rust::Slice<const ::rust::String> hidden_layers) const noexcept
{
  std::size_t result = 0;
  for (const auto& [kind, count] : impl_->counts) {
    const auto matches = [](const auto& names, std::string_view name) {
      return std::ranges::any_of(names, [&](const auto& item) {
        return std::string_view{item.data(), item.size()} == name;
      });
    };
    if (!matches(types, kind)) continue;
    for (const auto& [layer, located] : count.layers) {
      if (!matches(hidden_layers, layer)) result += located;
    }
  }
  return result;
}

FindingData load_findings(bool antenna, ::rust::Str data, ::rust::Str fallback_data,
                          ::rust::Str stats, ::rust::Vec<FindingRow> embedded)
{
  FindingData result{};
  result.rows = std::move(embedded);
  Counts counts;
  const auto name = antenna ? "Antenna" : "DRC";
  std::string error;
  const auto load_data = [&](::rust::Str source) {
    try {
      ::rust::Vec<FindingRow> parsed;
      merge(counts, read_data(path(std::string(source)), antenna, parsed));
      if (!parsed.empty()) result.rows = std::move(parsed);
    } catch (const std::exception& e) {
      if (!error.empty()) error += "; ";
      error += std::string("failed to load ") + name + " data " + std::string(source) + ": " + e.what();
    }
  };
  if (!data.empty()) load_data(data);
  if (result.rows.empty() && !fallback_data.empty() && fallback_data != data) load_data(fallback_data);
  if (!stats.empty()) {
    try {
      merge(counts, read_stats(path(std::string(stats)), antenna));
    } catch (const std::exception& e) {
      if (!error.empty()) error += "; ";
      error += std::string("failed to load ") + name + " statistics " + std::string(stats) + ": " + e.what();
    }
  }
  merge(counts, located_counts(result.rows));
  for (const auto& [kind, count] : counts) {
    if (!count.total && count.layers.empty()) continue;
    FindingTypeCount entry{.kind = kind, .total = count.total, .layers = {}};
    for (const auto& [layer, value] : count.layers) entry.layers.push_back({layer, value});
    result.counts.push_back(std::move(entry));
  }
  result.index = std::make_unique<FindingIndex>(result.rows);
  result.error = error;
  return result;
}

::rust::Vec<ReplayFinding> read_replay_findings(::rust::Str source, bool antenna)
{
  ::rust::Vec<ReplayFinding> result;
  legacy_replay_io::read_display_rows(path(std::string(source)), antenna ? "antenna" : "drc", [&](const Json& row) {
    auto finding = parse_row(row, string_or(field(row, "type"), antenna ? "Antenna" : "DRC"),
                             string_or(field(row, "layer"), "unknown"), antenna);
    require(finding.has_value(), "Invalid Replay finding record");
    const auto replay_names = [](const Json& value) {
      if (value.is_string() && value.get_ref<const std::string&>().empty()) {
        return ::rust::Vec<::rust::String>{};
      }
      return names(value, true);
    };
    finding->nets = replay_names(field(row, "net"));
    finding->instances = replay_names(field(row, antenna ? "instance" : "inst"));
    result.push_back({.finding = std::move(*finding), .details_json = row.dump()});
  });
  return result;
}

}  // namespace chip_view_backend
