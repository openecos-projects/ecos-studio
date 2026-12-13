#pragma once

#include "rust/cxx.h"

#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <optional>
#include <vector>

namespace chip_view_backend {
struct ReplayFrameIdentity;
struct ReplayPublication;
struct ReplayPreparedIdentity;
struct ReplaySeek;
struct ReplaySceneStorage;
struct SceneDelta;
struct ReplayLoadRequest;
struct ReplayLogRead;

struct ReplayCacheUpdate;
struct ReplayMotionInput;
struct ReplayMotionTrail;
struct ReplayRouteShapeKey;
struct ReplayRouteMatches;

rust::Vec<ReplayMotionTrail> sample_motion_trails(rust::Slice<const ReplayMotionInput> moves);
ReplayRouteMatches match_replay_routes(rust::Slice<const ReplayRouteShapeKey> before,
                                     rust::Slice<const ReplayRouteShapeKey> after);

struct ReplayWork
{
  std::optional<rust::Box<ReplayLoadRequest>> request;
  uint64_t generation;
  uint64_t cache_epoch;
  bool speculative;
  bool is_invalidation() const noexcept { return !request.has_value(); }
  uint64_t token() const noexcept { return generation; }
  uint64_t prefetch_epoch() const noexcept { return cache_epoch; }
  bool is_speculative() const noexcept { return speculative; }
};

class ReplayRequestQueue
{
 public:
  uint64_t submit(rust::Box<ReplayLoadRequest> request) const;
  void prefetch(rust::Box<ReplayLoadRequest> request) const;
  bool is_current(uint64_t token) const noexcept;
  std::unique_ptr<ReplayWork> wait_for_work(uint64_t cache_epoch) const;
  void invalidate() const;
  void close() const;

 private:
  mutable std::mutex mutex_;
  mutable std::condition_variable ready_;
  mutable std::atomic<uint64_t> generation_{0};
  mutable uint64_t cache_epoch_ = 0;
  mutable bool closed_ = false;
  mutable std::optional<ReplayWork> foreground_;
  mutable std::optional<ReplayWork> speculative_;
};

std::shared_ptr<ReplayRequestQueue> new_replay_request_queue();
rust::Box<ReplayLoadRequest> take_replay_request(std::unique_ptr<ReplayWork> work);

class ReplayCachePolicy
{
 public:
  ReplayCachePolicy(std::size_t limit, std::size_t checkpoint_limit);
  bool hit(std::size_t index);
  ReplayCacheUpdate retain_frame(std::size_t index, std::size_t size, bool checkpoint);

 private:
  struct Entry
  {
    std::size_t index;
    std::size_t size;
  };
  struct Pool
  {
    std::deque<Entry> entries;
    std::size_t bytes = 0;
    std::size_t limit;
    std::size_t entry_limit;
    bool touch(std::size_t index);
    void remove(std::size_t index);
    void insert(Entry entry, rust::Vec<std::size_t>& evicted);
  };
  Pool ordinary_;
  Pool checkpoints_;
};

std::unique_ptr<ReplayCachePolicy> new_replay_cache(std::size_t limit, std::size_t checkpoint_limit);

class ReplayFrameCatalog
{
 public:
  ReplayFrameCatalog(rust::Slice<const ReplayFrameIdentity> frames, uint64_t duration_ns);
  std::size_t checkpoint_for(std::size_t frame) const;

 private:
  std::vector<std::size_t> checkpoints_;
};

class ReplayFrameState
{
 public:
  explicit ReplayFrameState(rust::Box<ReplaySceneStorage> scene);
  ~ReplayFrameState();
  const ReplaySceneStorage& current_scene() const noexcept;
  void restore(const ReplayFrameCatalog& catalog, const ReplaySeek& seek, std::size_t target);

 private:
  rust::Box<ReplaySceneStorage> scene_;
};

std::unique_ptr<ReplayFrameState> new_replay_frame_state(rust::Box<ReplaySceneStorage> scene);

std::unique_ptr<ReplayFrameCatalog> open_replay_frames(rust::Slice<const ReplayFrameIdentity> frames, uint64_t duration_ns);
void validate_replay_catalog(rust::Str schema, rust::Slice<const double> durations);
void check_replay_flow(rust::Slice<const uint8_t> path, rust::Str step, rust::Str expected_state);
ReplayPublication replay_publication(rust::Slice<const uint8_t> path);
void check_replay_attempt(rust::Slice<const uint8_t> pointer, rust::Slice<const uint8_t> manifest,
                          rust::Str status, rust::Str attempt, const ReplayPublication& publication);
void validate_replay_prepared(const ReplayPreparedIdentity& expected, const ReplayPreparedIdentity& prepared,
                             rust::Str expected_attempt, rust::Str prepared_attempt, std::size_t geometry_sequence);
std::unique_ptr<std::vector<uint8_t>> read_replay_frame_bytes(rust::Slice<const uint8_t> path, bool gzip);
std::unique_ptr<std::vector<uint8_t>> read_replay_gzip_log(rust::Slice<const uint8_t> path, const ReplayLogRead& log);
void apply_replay_delta(SceneDelta& scene, std::size_t sequence, int64_t base_revision, std::size_t revision,
                         bool checkpoint, bool incremental, bool unresolved_base);
}
