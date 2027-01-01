#pragma once

#include "rust/cxx.h"
#include <array>
#include <memory>
#include <vector>

namespace chip_view_backend {

struct LvsReport;
struct ReplayLvsFault;
struct LvsRect;

class LvsGeometry
{
 public:
  explicit LvsGeometry(std::vector<std::vector<std::array<int32_t, 4>>> groups);
  ~LvsGeometry();
  ::rust::Vec<LvsRect> intersecting(const std::array<int32_t, 4>& bounds, std::size_t group) const;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

LvsReport load_lvs(::rust::Str source);
::rust::Vec<ReplayLvsFault> read_replay_lvs(::rust::Str source);

}  // namespace chip_view_backend
