#pragma once

#include "rust/cxx.h"
#include <memory>

namespace chip_view_backend {

// Compatibility projection only: old captures do not contain a native design.
::rust::String read_legacy_replay_scene(::rust::Str manifest);
struct LegacyReplayEndpoint;
struct LegacyReplayNet;
struct LegacyReplayLayout;
struct ReplaySceneObject;

class LegacyReplaySession
{
 public:
  explicit LegacyReplaySession(::rust::Str manifest);
  ~LegacyReplaySession();
  LegacyReplaySession(const LegacyReplaySession&) = delete;
  LegacyReplaySession& operator=(const LegacyReplaySession&) = delete;
  [[nodiscard]] ::rust::String scene_json() const;
  [[nodiscard]] ::rust::Vec<ReplaySceneObject> scene_objects() const;
  [[nodiscard]] LegacyReplayLayout layout_metadata() const;
  [[nodiscard]] LegacyReplayEndpoint endpoint(::rust::Str instance, ::rust::Str pin) const;
  [[nodiscard]] LegacyReplayNet net_geometry(::rust::Str name, std::size_t limit) const;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

std::unique_ptr<LegacyReplaySession> open_legacy_replay(::rust::Str manifest);

}  // namespace chip_view_backend
