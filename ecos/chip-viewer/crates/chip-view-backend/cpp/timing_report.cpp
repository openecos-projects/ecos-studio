#include "timing_report.h"
#include "chip-view-backend/src/timing_report.rs.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <exception>
#include <map>
#include <set>
#include <tuple>
#include <utility>
#include <vector>

#include "replay_legacy_io.h"

namespace chip_view_backend {
namespace {

using legacy_replay_io::Json;
using legacy_replay_io::require;
namespace fs = std::filesystem;

constexpr std::size_t kMaxFiles = 128;
constexpr std::size_t kMaxPaths = 1024;
constexpr std::size_t kMaxStages = 4096;

std::string_view view(const rust::String& text)
{
  return {text.data(), text.size()};
}

fs::path path_from_bytes(const uint8_t* bytes, std::size_t size)
{
  return fs::path(std::string_view(reinterpret_cast<const char*>(bytes), size));
}

bool blank(std::string_view text)
{
  constexpr std::array spaces{
      std::string_view{" "}, std::string_view{"\xC2\x85"}, std::string_view{"\xC2\xA0"},
      std::string_view{"\xE1\x9A\x80"}, std::string_view{"\xE2\x80\xA8"},
      std::string_view{"\xE2\x80\xA9"}, std::string_view{"\xE2\x80\xAF"},
      std::string_view{"\xE2\x81\x9F"}, std::string_view{"\xE3\x80\x80"},
  };
  while (!text.empty()) {
    if (text.front() >= '\t' && text.front() <= '\r') {
      text.remove_prefix(1);
      continue;
    }
    // U+2000 through U+200A are the remaining Unicode whitespace characters.
    if (text.size() >= 3 && text.starts_with("\xE2\x80")
        && static_cast<unsigned char>(text[2]) >= 0x80 && static_cast<unsigned char>(text[2]) <= 0x8A) {
      text.remove_prefix(3);
      continue;
    }
    const auto space = std::find_if(spaces.begin(), spaces.end(),
                                    [&](auto candidate) { return text.starts_with(candidate); });
    if (space == spaces.end()) return false;
    text.remove_prefix(space->size());
  }
  return true;
}

const Json& field(const Json& row, const char* name)
{
  static const Json missing;
  const auto found = row.find(name);
  return found == row.end() ? missing : *found;
}

std::string optional_pin(const Json& row, const char* name)
{
  const auto& value = field(row, name);
  if (value.is_null()) return {};
  auto pin = value.get<std::string>();
  return blank(pin) ? std::string{} : std::move(pin);
}

TimingOptionalNumber optional_number(const Json& row, const char* name)
{
  const auto& value = field(row, name);
  if (value.is_null()) return {};
  require(value.is_number(), std::string("invalid numeric field ") + name);
  const auto number = value.get<double>();
  require(std::isfinite(number), std::string("non-finite ") + name);
  return {true, number};
}

rust::Vec<TimingReportStage> read_stages(const Json& rows)
{
  require(rows.is_array(), "timing stages must be an array");
  require(rows.size() <= kMaxStages, "timing path contains too many stages (limit 4096)");
  rust::Vec<TimingReportStage> stages;
  stages.reserve(rows.size());
  for (const auto& row : rows) {
    auto kind = row.value("kind", std::string{});
    auto pin = row.at("pin").get<std::string>();
    auto instance = row.value("instance", std::string{});
    auto cell = row.at("cell").get<std::string>();
    auto lower_kind = kind;
    for (auto& c : lower_kind) {
      if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
    const bool port = blank(instance) && (lower_kind == "point" || lower_kind == "net_arc");
    require(!blank(pin) && (port || !blank(cell)), "timing stage has an empty pin or cell");
    stages.push_back({
        .kind = std::move(kind), .pin = std::move(pin), .instance = std::move(instance), .cell = std::move(cell),
        .delay_ns = optional_number(row, "incremental_delay_ns"),
        .arrival_ns = optional_number(row, "arrival_ns"),
        .transition = row.value("transition", std::string{}),
    });
  }
  return stages;
}

TimingReportClock read_clock(const Json& row, const std::string& prefix)
{
  TimingReportClock result{};
  result.virtual_clock = row.value(prefix + "_virtual", false);
  result.source_pin = optional_pin(row, (prefix + "_source_pin").c_str());
  result.endpoint_pin = optional_pin(row, (prefix + "_endpoint_pin").c_str());
  result.network_delay_ns = optional_number(row, (prefix + "_network_delay_ns").c_str());
  const auto& stages = field(row, (prefix + "_path").c_str());
  result.has_path = !stages.is_null();
  if (result.has_path) result.stages = read_stages(stages);
  return result;
}

TimingReportPath read_path(const Json& row, std::size_t source)
{
  const auto kind = row.at("analysis_type").get<std::string>();
  require(kind == "setup" || kind == "hold", "unsupported timing analysis_type " + kind);
  TimingReportPath path{};
  path.source = source;
  path.hold = kind == "hold";
  path.path_id = row.at("path_id").get<std::string>();
  path.path_group = row.at("path_group").get<std::string>();
  path.start_point = row.at("start_point").get<std::string>();
  path.end_point = row.at("end_point").get<std::string>();
  path.launch_clock = row.at("launch_clock").get<std::string>();
  path.capture_clock = row.at("capture_clock").get<std::string>();
  path.check_type = row.at("check_type").get<std::string>();
  for (const auto* field : {&path.path_id, &path.path_group, &path.start_point, &path.end_point,
                            &path.launch_clock, &path.capture_clock, &path.check_type}) {
    require(!blank(view(*field)), "timing path has an empty required field");
  }
  const auto& slack = row.at("slack_ns");
  require(slack.is_number(), "invalid timing slack_ns");
  path.slack_ns = slack.get<double>();
  require(std::isfinite(path.slack_ns), "timing path has non-finite slack_ns");
  path.arrival_ns = optional_number(row, "arrival_ns");
  path.required_ns = optional_number(row, "required_ns");
  path.cppr_ns = optional_number(row, "cppr_ns");
  path.launch = read_clock(row, "launch_clock");
  path.capture = read_clock(row, "capture_clock");
  path.stages = read_stages(row.at("stages"));
  return path;
}

std::vector<TimingReportPath> read_file(const fs::path& path, std::size_t source)
{
  std::vector<TimingReportPath> paths;
  std::set<std::string> ids;
  const auto append = [&](const Json& row) {
    auto entry = read_path(row, source);
    require(ids.emplace(std::string(entry.path_id)).second, "duplicate path_id " + std::string(entry.path_id));
    paths.push_back(std::move(entry));
  };
  std::string corner;
  if (path.extension() == ".gdisplay") {
    const auto metadata = legacy_replay_io::read_display_rows(path, "timing", append, kMaxPaths);
    corner = metadata.at("corner").get<std::string>();
  } else {
    std::ifstream input(path);
    require(input.is_open(), "cannot open timing report");
    const auto root = Json::parse(input);
    const auto& version = root.at("schema_version");
    require(version.is_number_integer() && version == 1, "unsupported timing schema_version " + version.dump());
    corner = root.at("corner").get<std::string>();
    const auto& rows = root.at("paths");
    require(rows.is_array() && rows.size() <= kMaxPaths, "timing report must contain at most 1024 paths");
    paths.reserve(rows.size());
    for (const auto& row : rows) append(row);
  }
  require(!blank(corner), "timing corner is empty");
  for (auto& entry : paths) entry.corner = corner;
  return paths;
}

bool path_less(const TimingReportPath& left, const TimingReportPath& right)
{
  if (left.slack_ns != right.slack_ns) return left.slack_ns < right.slack_ns;
  if (std::signbit(left.slack_ns) != std::signbit(right.slack_ns)) return std::signbit(left.slack_ns);
  // The text order of analysis types is "hold" followed by "setup".
  return std::tuple{view(left.corner), !left.hold, view(left.path_id)}
         < std::tuple{view(right.corner), !right.hold, view(right.path_id)};
}

}  // namespace

TimingReport load_timing_report(rust::Slice<const TimingFile> files)
{
  TimingReport report;
  if (files.size() > kMaxFiles) report.errors.emplace_back("Skipped timing files beyond the limit of 128");
  std::vector<TimingReportPath> paths;
  std::set<std::string> seen_ids;
  for (std::size_t i = 0; i < std::min(files.size(), kMaxFiles); ++i) {
    const auto& file = files[i];
    std::vector<TimingReportPath> entries;
    try {
      entries = read_file(path_from_bytes(file.path.data(), file.path.size()), i);
    } catch (const std::runtime_error& error) {
      report.errors.emplace_back(std::string(file.label) + ": " + error.what());
      continue;
    } catch (const Json::exception& error) {
      report.errors.emplace_back(std::string(file.label) + ": " + error.what());
      continue;
    }
    for (auto& entry : entries) {
      if (!seen_ids.emplace(std::string(entry.corner) + ":" + std::string(entry.path_id)).second) {
        report.errors.emplace_back("Skipped duplicate timing path id in " + std::string(file.label));
        continue;
      }
      paths.push_back(std::move(entry));
    }
  }
  std::ranges::sort(paths, path_less);
  std::map<std::string, TimingReportCorner> corners;
  report.paths.reserve(paths.size());
  for (auto& path : paths) {
    auto [entry, inserted] = corners.try_emplace(std::string(path.corner));
    auto& corner = entry->second;
    if (inserted) {
      corner.name = path.corner;
      corner.worst_slack_ns = path.slack_ns;
    }
    ++corner.path_count;
    corner.violation_count += path.slack_ns < 0.0;
    corner.hold_count += path.hold;
    corner.setup_count += !path.hold;
    report.paths.push_back(std::move(path));
  }
  for (auto& [name, corner] : corners) report.corners.push_back(std::move(corner));
  return report;
}

rust::Vec<ReplayTimingRow> read_replay_timing(rust::Slice<const uint8_t> source)
{
  rust::Vec<ReplayTimingRow> paths;
  legacy_replay_io::read_display_rows(path_from_bytes(source.data(), source.size()), "timing", [&](const Json& row) {
    const auto& type = field(row, "analysis_type");
    if (type != "setup" && type != "hold") return;
    const auto& start = field(row, "start_point");
    const auto& end = field(row, "end_point");
    const auto& slack = field(row, "slack_ns");
    const auto value = slack.is_number() ? slack.get<double>() : 0.0;
    paths.push_back({
        .start_point = start.is_string() ? start.get<std::string>() : "?",
        .end_point = end.is_string() ? end.get<std::string>() : "?",
        .slack_ns = {slack.is_number() && std::isfinite(value), value},
        .hold = type == "hold",
        .details_json = row.dump(),
    });
  });
  return paths;
}

rust::Vec<ReplayTimingGroup> plan_replay_timing(rust::Slice<const ReplayTimingView> views,
                                              rust::Slice<const ReplayTimingKey> paths)
{
  struct Group
  {
    ReplayTimingGroup plan;
    std::vector<std::size_t> paths;
  };
  std::vector<Group> groups;
  std::map<std::string_view, std::size_t> corner_groups;
  std::size_t next_path = 0;
  for (std::size_t index = 0; index < views.size(); ++index) {
    const auto& input = views[index];
    if (!input.timing) {
      groups.emplace_back().plan.views.push_back(index);
      continue;
    }
    const std::string_view corner(input.corner.data(), input.corner.size());
    auto [entry, inserted] = corner_groups.try_emplace(corner, groups.size());
    if (inserted) groups.emplace_back();
    auto& group = groups[entry->second];
    group.plan.views.push_back(index);
    for (std::size_t i = 0; i < input.path_count; ++i) group.paths.push_back(next_path++);
  }

  rust::Vec<ReplayTimingGroup> result;
  result.reserve(groups.size());
  for (auto& group : groups) {
    auto& order = group.plan.path_order;
    order.reserve(group.paths.size());
    for (std::size_t i = 0; i < group.paths.size(); ++i) order.push_back(i);
    std::stable_sort(order.begin(), order.end(), [&](std::size_t a, std::size_t b) {
      const auto& left = paths[group.paths[a]];
      const auto& right = paths[group.paths[b]];
      if (left.setup != right.setup) return left.setup;
      if (left.slack != right.slack) return left.slack < right.slack;
      return std::signbit(left.slack) && !std::signbit(right.slack);
    });
    result.push_back(std::move(group.plan));
  }
  return result;
}

}  // namespace chip_view_backend
