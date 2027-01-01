#pragma once

#include "rust/cxx.h"

namespace chip_view_backend {

struct ReplayDrcData;

[[nodiscard]] ReplayDrcData read_replay_drc(::rust::Str path);
[[nodiscard]] int64_t replay_drc_count(::rust::Str path);

}  // namespace chip_view_backend
