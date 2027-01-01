#include "replay_analysis.h"
#include "chip-view-backend/src/replay_analysis.rs.h"
#include "replay_legacy_io.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <map>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace chip_view_backend {
namespace {
using Bounds = std::array<int64_t, 4>;
using Point = std::array<int64_t, 2>;

// Match Rust's signed midpoint (truncate toward zero) without overflowing.
int64_t midpoint(int64_t a, int64_t b)
{
  if ((a < 0) != (b < 0)) return (a + b) / 2;
  return a / 2 + b / 2 + (a % 2 + b % 2) / 2;
}
}

bool replay_report_belongs_to_step(rust::Str step, rust::Str kind)
{
  const std::string_view name(step.data(), step.size());
  const std::string_view report(kind.data(), kind.size());
  const auto lower = [](char c) {
    return c >= 'A' && c <= 'Z' ? static_cast<char>(c + ('a' - 'A')) : c;
  };
  if (report == "antenna") {
    std::string normalized;
    for (const auto c : name) {
      if (c != ' ' && c != '_' && c != '-') normalized.push_back(lower(c));
    }
    return normalized == "antennacheck";
  }
  if (report == "rcx" || report == "drc") {
    return std::ranges::equal(name, report, [&](char a, char b) { return lower(a) == b; });
  }
  return true;
}

rust::Vec<rust::String> read_replay_display_records(rust::Slice<const uint8_t> bytes, rust::Str kind)
{
  rust::Vec<rust::String> rows;
  legacy_replay_io::decode_display_rows(bytes, std::string_view(kind.data(), kind.size()),
                                       [&](const auto& row) { rows.push_back(rust::String(row.dump())); });
  return rows;
}

rust::Vec<rust::String> read_replay_power_names(rust::Slice<const uint8_t> bytes, std::size_t count)
{
  rust::Vec<rust::String> names;
  if (count == 0) return names;
  names.reserve(count);
  legacy_replay_io::decode_display_rows(bytes, "power_instances", [&](const auto& row) {
    names.push_back(rust::String(row.template get<std::string>()));
  }, UINT64_MAX, count);
  if (names.size() != count) throw std::runtime_error("Missing a power instance name");
  return names;
}

ReplayReportFocus replay_report_focus(rust::Slice<const ReplayAnalysisBox> boxes)
{
  if (boxes.empty()) return {};
  auto bounds = boxes[0].bounds;
  for (const auto& box : boxes) {
    bounds[0] = std::min(bounds[0], box.bounds[0]);
    bounds[1] = std::min(bounds[1], box.bounds[1]);
    bounds[2] = std::max(bounds[2], box.bounds[2]);
    bounds[3] = std::max(bounds[3], box.bounds[3]);
  }
  return {true, bounds};
}

ReplayReportValues summarize_replay_values(rust::Slice<const double> values)
{
  ReplayReportValues summary{};
  for (std::size_t index = 0; index < values.size(); ++index) {
    const double value = values[index];
    if (!std::isfinite(value)) continue;
    if (!summary.valid) {
      summary = {true, value, value, index};
      continue;
    }
    summary.minimum = std::min(summary.minimum, value);
    if (value > summary.maximum
        || (value == summary.maximum && (!std::signbit(value) || std::signbit(summary.maximum)))) {
      summary.maximum = value;
      summary.peak_index = index;
    }
  }
  return summary;
}

void validate_replay_analysis_references(rust::Str schema, rust::Slice<const ReplayAnalysisReference> references,
                                         std::size_t net_count, std::size_t instance_count)
{
  const std::string_view version(schema.data(), schema.size());
  if (version != "ecos.replay.analysis.v1" && version != "ecos.replay.analysis.v2") {
    throw std::runtime_error("Unsupported analysis schema");
  }
  for (const auto& [net, instance, has_net, has_instance] : references) {
    if (has_net && has_instance) throw std::runtime_error("Ambiguous analysis reference");
    if (has_net && net >= net_count) throw std::runtime_error("Invalid analysis net reference");
    if (has_instance && instance >= instance_count) throw std::runtime_error("Invalid analysis instance reference");
  }
}

class ReplayClockFocusIndex::Impl
{
 public:
  struct Object
  {
    std::string id;
    Bounds bounds;
  };
  using NameIndex = std::map<std::string, std::vector<Object>, std::less<>>;

  explicit Impl(rust::Slice<const ReplayClockFocusObject> objects)
  {
    for (const auto& object : objects) {
      auto& index = index_for(object.kind);
      auto& entries = index[std::string(object.name)];
      entries.push_back({std::string(object.id), object.bounds});
    }
  }

  NameIndex& index_for(ReplayAnalysisObjectKind kind)
  {
    switch (kind) {
      case ReplayAnalysisObjectKind::Instance: return instances;
      case ReplayAnalysisObjectKind::NetShape: return nets;
      case ReplayAnalysisObjectKind::Pin: return ports;
    }
    throw std::logic_error("Unknown Replay clock object kind");
  }

  NameIndex instances;
  NameIndex ports;
  NameIndex nets;
};

ReplayClockFocusIndex::ReplayClockFocusIndex(rust::Slice<const ReplayClockFocusObject> objects)
    : impl_(std::make_unique<Impl>(objects))
{
}

ReplayClockFocusIndex::~ReplayClockFocusIndex() = default;

ReplayClockFocusMatch ReplayClockFocusIndex::locate(
    rust::Str instance, rust::Str port, rust::Slice<const rust::String> nets) const
{
  ReplayClockFocusMatch result{};
  std::set<std::string_view> ids;
  const auto include = [&](const Impl::NameIndex& index, std::string_view name) {
    if (name.empty()) return;
    const auto found = index.find(name);
    if (found == index.end()) return;
    for (const auto& object : found->second) {
      if (ids.empty()) {
        result.bounds = object.bounds;
      } else {
        for (std::size_t axis = 0; axis < 2; ++axis) {
          result.bounds[axis] = std::min(result.bounds[axis], object.bounds[axis]);
          result.bounds[axis + 2] = std::max(result.bounds[axis + 2], object.bounds[axis + 2]);
        }
      }
      ids.insert(object.id);
    }
  };
  include(impl_->instances, {instance.data(), instance.size()});
  include(impl_->ports, {port.data(), port.size()});
  for (const auto& net : nets) include(impl_->nets, {net.data(), net.size()});
  result.ids.reserve(ids.size());
  for (const auto id : ids) result.ids.push_back(rust::String(id.data(), id.size()));
  return result;
}

std::unique_ptr<ReplayClockFocusIndex> build_replay_clock_focus(rust::Slice<const ReplayClockFocusObject> objects)
{
  return std::make_unique<ReplayClockFocusIndex>(objects);
}

class ReplayAnalysisIndex::Impl
{
 public:
  std::map<std::string, Bounds, std::less<>> instances;
  std::map<std::string, std::vector<Bounds>, std::less<>> nets;
  std::map<std::string, Point, std::less<>> pins;
};

ReplayAnalysisIndex::ReplayAnalysisIndex(rust::Slice<const ReplayAnalysisObject> objects)
    : impl_(std::make_unique<Impl>())
{
  for (const auto& object : objects) {
    const std::string name(object.name.data(), object.name.size());
    switch (object.kind) {
      case ReplayAnalysisObjectKind::Instance:
        impl_->instances.insert_or_assign(name, object.bounds);
        break;
      case ReplayAnalysisObjectKind::NetShape:
        impl_->nets[name].push_back(object.bounds);
        break;
      case ReplayAnalysisObjectKind::Pin:
        impl_->pins.insert_or_assign(
            name, Point{midpoint(object.bounds[0], object.bounds[2]), midpoint(object.bounds[1], object.bounds[3])});
        break;
    }
  }
}

ReplayAnalysisIndex::~ReplayAnalysisIndex() = default;

ReplayAnalysisMatch ReplayAnalysisIndex::resolve(
    rust::Slice<const rust::String> instances, rust::Slice<const rust::String> nets,
    rust::Slice<const rust::String> pins, bool append_instance_boxes) const
{
  ReplayAnalysisMatch result{};
  for (const auto& name : instances) {
    const auto found = impl_->instances.find(std::string_view(name.data(), name.size()));
    if (found == impl_->instances.end()) {
      ++result.missing;
    } else if (append_instance_boxes) {
      result.boxes.push_back({found->second});
    }
  }
  for (const auto& name : nets) {
    const auto found = impl_->nets.find(std::string_view(name.data(), name.size()));
    if (found == impl_->nets.end()) {
      ++result.missing;
    } else {
      for (const auto box : found->second) result.boxes.push_back({box});
    }
  }
  result.pins.reserve(pins.size());
  for (const auto& name : pins) {
    const std::string_view key(name.data(), name.size());
    auto found = impl_->pins.find(key);
    if (found == impl_->pins.end()) {
      if (const auto colon = key.rfind(':'); colon != std::string_view::npos) {
        auto alternate = std::string(key);
        alternate[colon] = '/';
        found = impl_->pins.find(alternate);
      }
    }
    if (found == impl_->pins.end()) {
      ++result.missing;
      result.pins.push_back({false, {}});
    } else {
      result.pins.push_back({true, found->second});
    }
  }
  return result;
}

std::unique_ptr<ReplayAnalysisIndex> build_replay_analysis_index(rust::Slice<const ReplayAnalysisObject> objects)
{
  return std::make_unique<ReplayAnalysisIndex>(objects);
}

}  // namespace chip_view_backend
