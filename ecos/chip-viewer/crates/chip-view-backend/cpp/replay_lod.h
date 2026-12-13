#pragma once

#include "rust/cxx.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>

namespace chip_view_backend {
struct ReplayLodInput;
struct ReplayLodSource;
struct ReplayLodBatch;
struct ReplayRayBox;
struct ReplayPickObject;
struct ReplayPickView;
struct ReplayWorldProjection;

class ReplayPicker3d
{
 public:
  explicit ReplayPicker3d(rust::Vec<ReplayPickObject> objects);
  ~ReplayPicker3d();
  std::size_t pick(const std::array<float, 3>& origin, const std::array<float, 3>& direction,
                   rust::Slice<const uint16_t> hidden_layers, const ReplayPickView& view) const;

 private:
  rust::Vec<ReplayPickObject> objects_;
};

std::unique_ptr<ReplayPicker3d> build_replay_picker_3d(rust::Vec<ReplayPickObject> objects);

std::size_t pick_replay_3d(const std::array<float, 3>& origin, const std::array<float, 3>& direction,
                           rust::Slice<const ReplayRayBox> boxes);
ReplayWorldProjection replay_world_projection(const std::array<int64_t, 4>& bounds);
std::array<int32_t, 4> project_replay_bounds(const ReplayWorldProjection& projection,
                                            const std::array<int64_t, 4>& bounds);

ReplayLodBatch plan_replay_lod(rust::Slice<const ReplayLodInput> items, const ReplayLodSource& source,
                              const ReplayWorldProjection& projection, const std::array<int64_t, 4>& frame_bounds,
                              std::size_t budget);
}
