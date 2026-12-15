#pragma once

#include "rust/cxx.h"

#include <memory>

namespace chip_view_backend {

struct ReplayAnalysisObject;
struct ReplayAnalysisMatch;
struct ReplayAnalysisReference;
struct ReplayAnalysisBox;
struct ReplayReportFocus;
struct ReplayReportValues;
struct ReplayClockFocusObject;
struct ReplayClockFocusMatch;

class ReplayClockFocusIndex
{
 public:
  explicit ReplayClockFocusIndex(rust::Slice<const ReplayClockFocusObject> objects);
  ~ReplayClockFocusIndex();
  ReplayClockFocusMatch locate(rust::Str instance, rust::Str port,
                              rust::Slice<const rust::String> nets) const;

 private:
  class Impl;
  std::unique_ptr<const Impl> impl_;
};

std::unique_ptr<ReplayClockFocusIndex> build_replay_clock_focus(rust::Slice<const ReplayClockFocusObject> objects);

void validate_replay_analysis_references(rust::Str schema, rust::Slice<const ReplayAnalysisReference> references,
                                         std::size_t net_count, std::size_t instance_count);
bool replay_report_belongs_to_step(rust::Str step, rust::Str kind);
rust::Vec<rust::String> read_replay_display_records(rust::Slice<const uint8_t> bytes, rust::Str kind);
rust::Vec<rust::String> read_replay_power_names(rust::Slice<const uint8_t> bytes, std::size_t count);
ReplayReportFocus replay_report_focus(rust::Slice<const ReplayAnalysisBox> boxes);
ReplayReportValues summarize_replay_values(rust::Slice<const double> values);

class ReplayAnalysisIndex
{
 public:
  explicit ReplayAnalysisIndex(rust::Slice<const ReplayAnalysisObject> objects);
  ~ReplayAnalysisIndex();
  ReplayAnalysisMatch resolve(rust::Slice<const rust::String> instances, rust::Slice<const rust::String> nets,
                              rust::Slice<const rust::String> pins, bool append_instance_boxes) const;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

std::unique_ptr<ReplayAnalysisIndex> build_replay_analysis_index(rust::Slice<const ReplayAnalysisObject> objects);

}  // namespace chip_view_backend
