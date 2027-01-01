#pragma once

#include "rust/cxx.h"

namespace chip_view_backend {
struct ReplayTimingRow;
struct ReplayTimingView;
struct ReplayTimingKey;
struct ReplayTimingGroup;
struct TimingFile;
struct TimingReport;

TimingReport load_timing_report(rust::Slice<const TimingFile> files);
rust::Vec<ReplayTimingRow> read_replay_timing(rust::Slice<const uint8_t> path);
rust::Vec<ReplayTimingGroup> plan_replay_timing(rust::Slice<const ReplayTimingView> views,
                                              rust::Slice<const ReplayTimingKey> paths);
}
