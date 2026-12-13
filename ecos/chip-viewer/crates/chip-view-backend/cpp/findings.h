#pragma once

#include <array>
#include <cstdint>
#include <memory>
#include "rust/cxx.h"

namespace chip_view_backend {

struct FindingRow;
struct FindingData;
struct ReplayFinding;

class FindingIndex
{
 public:
  explicit FindingIndex(const ::rust::Vec<FindingRow>& rows);
  ~FindingIndex();
  ::rust::Vec<std::size_t> intersecting(const std::array<int32_t, 4>& bounds) const;
  std::size_t visible_count(::rust::Slice<const ::rust::String> types,
                            ::rust::Slice<const ::rust::String> hidden_layers) const noexcept;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

FindingData load_findings(bool antenna, ::rust::Str data, ::rust::Str fallback_data,
                          ::rust::Str stats, ::rust::Vec<FindingRow> embedded);
::rust::Vec<ReplayFinding> read_replay_findings(::rust::Str path, bool antenna);

}  // namespace chip_view_backend
