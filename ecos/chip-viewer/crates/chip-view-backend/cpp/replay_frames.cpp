#include "replay_frames.h"
#include "chip-view-backend/src/replay_frames.rs.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <limits>
#include <map>
#include <stdexcept>
#include <string_view>
#include <tuple>
#ifndef _WIN32
#include <sys/stat.h>
#endif
#include <zlib.h>

#include "json.hpp"

namespace chip_view_backend {

namespace {
double motion_difference(int64_t a, int64_t b) noexcept
{
  if (a >= b) return static_cast<double>(uint64_t(a) - uint64_t(b));
  return -static_cast<double>(uint64_t(b) - uint64_t(a));
}
}

rust::Vec<ReplayMotionTrail> sample_motion_trails(rust::Slice<const ReplayMotionInput> moves)
{
  constexpr std::size_t kTrailLimit = 128;
  constexpr std::size_t kLongestTrails = kTrailLimit / 2;
  struct Candidate
  {
    std::size_t slot;
    double distance;
  };
  std::vector<Candidate> candidates;
  candidates.reserve(moves.size());
  for (std::size_t slot = 0; slot < moves.size(); ++slot) {
    const auto& [start, end] = moves[slot];
    candidates.push_back({slot, std::hypot(motion_difference(end[0], start[0]),
                                           motion_difference(end[1], start[1]))});
  }
  rust::Vec<ReplayMotionTrail> result;
  if (candidates.empty()) return result;
  std::sort(candidates.begin(), candidates.end(), [](const auto& a, const auto& b) {
    return a.distance == b.distance ? a.slot < b.slot : a.distance > b.distance;
  });
  const auto scale = std::max(candidates.front().distance, 1.0);
  const auto append = [&](std::size_t rank) {
    const auto& candidate = candidates[rank];
    result.push_back({candidate.slot, static_cast<float>(candidate.distance / scale)});
  };
  const auto count = candidates.size();
  result.reserve(std::min(count, kTrailLimit));
  if (count <= kTrailLimit) {
    for (std::size_t rank = 0; rank < count; ++rank) append(rank);
  } else {
    const auto tail = count - kLongestTrails;
    for (std::size_t rank = 0; rank < kLongestTrails; ++rank) append(rank);
    for (std::size_t sample = 0; sample < kLongestTrails; ++sample) {
      append(kLongestTrails + sample * tail / kLongestTrails);
    }
  }
  return result;
}

ReplayRouteMatches match_replay_routes(rust::Slice<const ReplayRouteShapeKey> before,
                                     rust::Slice<const ReplayRouteShapeKey> after)
{
  const auto key = [](const ReplayRouteShapeKey& shape) {
    const auto view = [](rust::Str value) { return std::string_view(value.data(), value.size()); };
    return std::tuple{view(shape.kind), view(shape.layer), view(shape.net), shape.bounds};
  };
  std::map<decltype(key(std::declval<const ReplayRouteShapeKey&>())), std::array<std::size_t, 2>> counts;
  for (const auto& shape : before) ++counts[key(shape)][0];
  for (const auto& shape : after) ++counts[key(shape)][1];

  const auto consume = [&](auto shapes, std::size_t other_side, auto& matches) {
    for (const auto& shape : shapes) {
      auto& available = counts.find(key(shape))->second[other_side];
      if (available == 0) continue;
      --available;
      matches.push_back(shape.slot);
    }
  };
  ReplayRouteMatches matches;
  consume(before, 1, matches.before);
  consume(after, 0, matches.after);
  return matches;
}

std::shared_ptr<ReplayRequestQueue> new_replay_request_queue()
{
  return std::make_shared<ReplayRequestQueue>();
}

rust::Box<ReplayLoadRequest> take_replay_request(std::unique_ptr<ReplayWork> work)
{
  return std::move(*work->request);
}

uint64_t ReplayRequestQueue::submit(rust::Box<ReplayLoadRequest> request) const
{
  const std::lock_guard lock(mutex_);
  if (closed_) throw std::runtime_error("Replay loader stopped");
  const auto token = ++generation_;
  speculative_.reset();
  foreground_.emplace(ReplayWork{std::move(request), token, cache_epoch_, false});
  ready_.notify_one();
  return token;
}

void ReplayRequestQueue::prefetch(rust::Box<ReplayLoadRequest> request) const
{
  const std::lock_guard lock(mutex_);
  if (closed_) return;
  speculative_.emplace(ReplayWork{std::move(request), generation_.load(), cache_epoch_, true});
  ready_.notify_one();
}

bool ReplayRequestQueue::is_current(uint64_t token) const noexcept
{
  return generation_.load(std::memory_order_acquire) == token;
}

std::unique_ptr<ReplayWork> ReplayRequestQueue::wait_for_work(uint64_t cache_epoch) const
{
  std::unique_lock lock(mutex_);
  ready_.wait(lock, [&] { return closed_ || foreground_ || speculative_ || cache_epoch != cache_epoch_; });
  if (closed_) return {};
  if (!foreground_ && !speculative_) {
    return std::make_unique<ReplayWork>(ReplayWork{std::nullopt, 0, cache_epoch_, false});
  }
  auto& slot = foreground_ ? foreground_ : speculative_;
  auto work = std::make_unique<ReplayWork>(std::move(*slot));
  slot.reset();
  return work;
}

void ReplayRequestQueue::invalidate() const
{
  const std::lock_guard lock(mutex_);
  ++generation_;
  ++cache_epoch_;
  foreground_.reset();
  speculative_.reset();
  ready_.notify_one();
}

void ReplayRequestQueue::close() const
{
  const std::lock_guard lock(mutex_);
  if (closed_) return;
  closed_ = true;
  ++generation_;
  foreground_.reset();
  speculative_.reset();
  ready_.notify_all();
}

ReplayCachePolicy::ReplayCachePolicy(std::size_t limit, std::size_t checkpoint_limit)
    : ordinary_{.entries = {}, .limit = limit, .entry_limit = std::numeric_limits<std::size_t>::max()},
      checkpoints_{.entries = {}, .limit = checkpoint_limit, .entry_limit = 2}
{
}

bool ReplayCachePolicy::Pool::touch(std::size_t index)
{
  const auto found = std::ranges::find(entries, index, &Entry::index);
  if (found == entries.end()) return false;
  const auto entry = *found;
  entries.erase(found);
  entries.push_back(entry);
  return true;
}

void ReplayCachePolicy::Pool::remove(std::size_t index)
{
  const auto found = std::ranges::find(entries, index, &Entry::index);
  if (found == entries.end()) return;
  bytes -= found->size;
  entries.erase(found);
}

void ReplayCachePolicy::Pool::insert(Entry entry, rust::Vec<std::size_t>& evicted)
{
  while (entries.size() >= entry_limit || entry.size > limit - bytes) {
    evicted.push_back(entries.front().index);
    bytes -= entries.front().size;
    entries.pop_front();
  }
  entries.push_back(entry);
  bytes += entry.size;
}

bool ReplayCachePolicy::hit(std::size_t index)
{
  return checkpoints_.touch(index) || ordinary_.touch(index);
}

ReplayCacheUpdate ReplayCachePolicy::retain_frame(std::size_t index, std::size_t size, bool checkpoint)
{
  auto& pool = size <= ordinary_.limit ? ordinary_ : checkpoints_;
  ReplayCacheUpdate update{};
  if (ordinary_.limit == 0 || size > pool.limit || (&pool == &checkpoints_ && !checkpoint)) return update;
  ordinary_.remove(index);
  checkpoints_.remove(index);
  pool.insert({index, size}, update.evicted);
  update.retained = true;
  return update;
}

std::unique_ptr<ReplayCachePolicy> new_replay_cache(std::size_t limit, std::size_t checkpoint_limit)
{
  return std::make_unique<ReplayCachePolicy>(limit, checkpoint_limit);
}

ReplayFrameCatalog::ReplayFrameCatalog(rust::Slice<const ReplayFrameIdentity> frames, uint64_t duration_ns)
{
  if (frames.empty()) throw std::runtime_error("Empty Replay attempt");
  checkpoints_.reserve(frames.size());
  uint64_t elapsed = 0;
  std::size_t last_checkpoint = 0;
  for (std::size_t i = 0; i < frames.size(); ++i) {
    const auto& frame = frames[i];
    if (frame.sequence != i || frame.elapsed_ns < elapsed) throw std::runtime_error("Invalid Replay ordering");
    if (i == 0 && !frame.checkpoint) throw std::runtime_error("Replay must start at a checkpoint");
    if (frame.checkpoint) last_checkpoint = i;
    checkpoints_.push_back(last_checkpoint);
    elapsed = frame.elapsed_ns;
  }
  if (elapsed > duration_ns || !frames[frames.size() - 1].committed) {
    throw std::runtime_error("Missing committed or analysis result");
  }
}

std::size_t ReplayFrameCatalog::checkpoint_for(std::size_t frame) const
{
  if (frame >= checkpoints_.size()) throw std::runtime_error("Missing Replay frame");
  return checkpoints_[frame];
}

std::unique_ptr<ReplayFrameCatalog> open_replay_frames(rust::Slice<const ReplayFrameIdentity> frames, uint64_t duration_ns)
{
  return std::make_unique<ReplayFrameCatalog>(frames, duration_ns);
}

void validate_replay_catalog(rust::Str schema, rust::Slice<const double> durations)
{
  if (std::string_view(schema.data(), schema.size()) != "ecos.replay.catalog.v1" || durations.empty()) {
    throw std::runtime_error("Invalid Replay catalog");
  }
  if (std::ranges::any_of(durations, [](double seconds) { return !std::isfinite(seconds) || seconds < 0; })) {
    throw std::runtime_error("Invalid step duration");
  }
}

namespace {
constexpr auto kNoFrame = std::numeric_limits<std::size_t>::max();

int64_t translate_coordinate(int64_t value, int64_t offset, const char* error)
{
  constexpr auto min = std::numeric_limits<int64_t>::min();
  constexpr auto max = std::numeric_limits<int64_t>::max();
  if ((offset > 0 && value > max - offset) || (offset < 0 && value < min - offset)) {
    throw std::runtime_error(error);
  }
  return value + offset;
}
}  // namespace

void validate_replay_prepared(const ReplayPreparedIdentity& expected, const ReplayPreparedIdentity& prepared,
                             rust::Str expected_attempt, rust::Str prepared_attempt, std::size_t geometry_sequence)
{
  if (expected_attempt != prepared_attempt || expected.step != prepared.step || expected.sequence != prepared.sequence) {
    throw std::runtime_error("Replay prepared the wrong step, attempt or frame");
  }
  if (prepared.has_frame != expected.has_frame || prepared.has_results != expected.has_results
      || prepared.has_3d != expected.has_3d) {
    throw std::runtime_error("Replay prepared a different set of frame assets than requested");
  }
  if (geometry_sequence != (prepared.has_frame ? prepared.sequence : kNoFrame)) {
    throw std::runtime_error("Replay geometry revision disagrees with the prepared frame");
  }
}

ReplayFrameState::ReplayFrameState(rust::Box<ReplaySceneStorage> scene) : scene_(std::move(scene)) {}
ReplayFrameState::~ReplayFrameState() = default;

std::unique_ptr<ReplayFrameState> new_replay_frame_state(rust::Box<ReplaySceneStorage> scene)
{
  return std::make_unique<ReplayFrameState>(std::move(scene));
}

const ReplaySceneStorage& ReplayFrameState::current_scene() const noexcept
{
  return *scene_;
}

void ReplayFrameState::restore(const ReplayFrameCatalog& catalog, const ReplaySeek& seek, std::size_t target)
{
  seek.verify_source();
  if (!seek.current()) throw std::runtime_error("Seek superseded");
  const auto checkpoint = catalog.checkpoint_for(target);
  const auto revision = scene_sequence(*scene_);
  if (revision == target) return;

  auto next = clone_scene(*scene_);
  const auto start = revision >= checkpoint && revision < target ? revision + 1 : checkpoint;
  for (auto frame = start; frame <= target; ++frame) {
    if (frame != start && !seek.current()) throw std::runtime_error("Seek superseded");
    seek.apply_frame(*next, frame);
  }
  if (!seek.current()) throw std::runtime_error("Seek superseded");
  seek.verify_source();
  scene_ = std::move(next);
}

void apply_replay_delta(SceneDelta& scene, std::size_t sequence, int64_t base_revision, std::size_t revision,
                         bool checkpoint, bool incremental, bool unresolved_base)
{
  if (unresolved_base) throw std::runtime_error("Replay checkpoint base was not resolved");
  if (!checkpoint && (revision == kNoFrame || static_cast<int64_t>(revision) != base_revision)) {
    throw std::runtime_error("Replay revision gap");
  }
  if (!scene.validate_bounds()) throw std::runtime_error("Invalid Replay bounds");
  auto translations = scene.translation_inputs();
  if (checkpoint && !translations.empty()) throw std::runtime_error("Checkpoint cannot contain translations");
  for (auto& translation : translations) {
    if (translation.conflicting) throw std::runtime_error("Conflicting Replay translation");
    if (!translation.exists) throw std::runtime_error("Translation references absent object");
    if (!translation.movable) throw std::runtime_error("Only instances can be translated");
    const auto [dx, dy] = translation.offset;
    for (std::size_t axis = 0; axis < translation.bbox.size(); ++axis) {
      const auto offset = axis % 2 == 0 ? dx : dy;
      translation.bbox[axis] = translate_coordinate(translation.bbox[axis], offset, "Translation coordinate overflow");
    }
    for (auto& pin : translation.pins) {
      if (!pin.valid) throw std::runtime_error("Invalid pin position");
      pin.x = translate_coordinate(pin.x, dx, "Pin translation overflow");
      pin.y = translate_coordinate(pin.y, dy, "Pin translation overflow");
    }
  }

  scene.replace_or_patch_objects(checkpoint);
  scene.translate_objects({translations.data(), translations.size()});
  scene.publish_change_markers(checkpoint || !incremental);
  scene.set_revision(sequence);
}

namespace {

constexpr std::size_t kFrameLimit = 256 * 1024 * 1024;
constexpr std::size_t kReadBlockBytes = 64 * 1024;

class GzipInflater
{
 public:
  GzipInflater()
  {
    if (inflateInit2(&stream, MAX_WBITS + 16) != Z_OK) {
      throw std::runtime_error("Cannot initialize Replay gzip decoder");
    }
    // Keep the gzip framing and consume the trailer without checking its CRC.
    inflateValidate(&stream, 0);
  }

  ~GzipInflater() { inflateEnd(&stream); }
  GzipInflater(const GzipInflater&) = delete;
  GzipInflater& operator=(const GzipInflater&) = delete;

  z_stream stream{};
};

std::unique_ptr<std::vector<uint8_t>> read_gzip(std::istream& input, std::size_t limit,
                                                const ReplayLogRead* log = nullptr)
{
  std::array<uint8_t, kReadBlockBytes> compressed;
  std::array<uint8_t, kReadBlockBytes> output;
  auto bytes = std::make_unique<std::vector<uint8_t>>();
  GzipInflater inflater;
  auto& stream = inflater.stream;
  for (;;) {
    if (log && log->cancelled()) throw std::runtime_error("Replay log loading was cancelled");
    if (stream.avail_in == 0 && !input.eof()) {
      input.read(reinterpret_cast<char*>(compressed.data()), compressed.size());
      if (input.bad() || (input.fail() && !input.eof())) {
        throw std::runtime_error("Cannot read Replay gzip frame");
      }
      stream.next_in = compressed.data();
      stream.avail_in = static_cast<uInt>(input.gcount());
    }
    stream.next_out = output.data();
    stream.avail_out = output.size();
    const auto status = inflate(&stream, Z_NO_FLUSH);
    if (status != Z_OK && status != Z_STREAM_END) {
      throw std::runtime_error(status == Z_BUF_ERROR ? "Truncated Replay gzip frame" : "Invalid Replay gzip frame");
    }
    const auto size = output.size() - stream.avail_out;
    if (size > limit - bytes->size()) {
      if (log) throw std::runtime_error("Log exceeds 64 MiB; open the original log externally");
      throw std::runtime_error("Decoded Replay frame exceeds 256 MiB");
    }
    bytes->insert(bytes->end(), output.begin(), output.begin() + size);
    // The format permits one gzip member. Stop where the original GzDecoder stops.
    if (status == Z_STREAM_END) return bytes;
  }
}

}  // namespace

std::unique_ptr<std::vector<uint8_t>> read_replay_frame_bytes(rust::Slice<const uint8_t> path, bool gzip)
{
  const auto filename = std::filesystem::path(std::string_view(
      reinterpret_cast<const char*>(path.data()), path.size()));
  if (!std::filesystem::is_regular_file(filename)) {
    throw std::runtime_error("Replay input must be a regular file");
  }
  std::ifstream input(filename, std::ios::binary);
  if (!input) throw std::runtime_error("Cannot open Replay frame");
  if (gzip) return read_gzip(input, kFrameLimit);

  const auto size = std::filesystem::file_size(filename);
  if (size > kFrameLimit) throw std::runtime_error("Replay file exceeds 256 MiB");
  auto bytes = std::make_unique<std::vector<uint8_t>>();
  bytes->reserve(size);
  std::array<uint8_t, kReadBlockBytes> block;
  while (input.read(reinterpret_cast<char*>(block.data()), block.size()) || input.gcount() != 0) {
    const auto count = static_cast<std::size_t>(input.gcount());
    if (count > kFrameLimit - bytes->size()) throw std::runtime_error("Replay file exceeds 256 MiB");
    bytes->insert(bytes->end(), block.begin(), block.begin() + count);
  }
  if (input.bad() || !input.eof()) throw std::runtime_error("Cannot read Replay frame");
  return bytes;
}

std::unique_ptr<std::vector<uint8_t>> read_replay_gzip_log(rust::Slice<const uint8_t> path,
                                                          const ReplayLogRead& log)
{
  const auto filename = std::filesystem::path(std::string_view(
      reinterpret_cast<const char*>(path.data()), path.size()));
  if (!std::filesystem::is_regular_file(filename)) {
    throw std::runtime_error("Replay log must be a regular file");
  }
  std::ifstream input(filename, std::ios::binary);
  if (!input) throw std::runtime_error("Cannot open Replay log");
  return read_gzip(input, 64 * 1024 * 1024, &log);
}

namespace {
std::filesystem::path replay_path(rust::Slice<const uint8_t> bytes)
{
  return std::filesystem::path(std::string_view(reinterpret_cast<const char*>(bytes.data()), bytes.size()));
}
}

ReplayPublication replay_publication(rust::Slice<const uint8_t> path)
{
  const auto file = replay_path(path);
#ifdef _WIN32
  return {0, 0, std::filesystem::file_size(file),
          {std::filesystem::last_write_time(file).time_since_epoch().count(), 0}, {}};
#else
  struct stat info {};
  if (::stat(file.c_str(), &info) != 0 || !S_ISREG(info.st_mode)) {
    throw std::runtime_error("Replay manifest must be a readable regular file");
  }
#ifdef __APPLE__
  const auto modified = info.st_mtimespec;
  const auto changed = info.st_ctimespec;
#else
  const auto modified = info.st_mtim;
  const auto changed = info.st_ctim;
#endif
  return {static_cast<uint64_t>(info.st_dev), static_cast<uint64_t>(info.st_ino),
          static_cast<uint64_t>(info.st_size), {modified.tv_sec, modified.tv_nsec},
          {changed.tv_sec, changed.tv_nsec}};
#endif
}

void check_replay_attempt(rust::Slice<const uint8_t> path, rust::Slice<const uint8_t> manifest,
                          rust::Str status, rust::Str attempt, const ReplayPublication& publication)
{
  const auto bytes = read_replay_frame_bytes(path, false);
  const auto pointer = nlohmann::json::parse(reinterpret_cast<const char*>(bytes->data()),
                                             reinterpret_cast<const char*>(bytes->data() + bytes->size()));
  const auto matches = [&](const char* key, rust::Str value) {
    const auto field = pointer.find(key);
    if (field == pointer.end() || !field->is_string()) return false;
    return field->get_ref<const std::string&>() == std::string_view(value.data(), value.size());
  };
  constexpr auto invalidated = "Replay invalidated by a rerun. Reopen after completion.";
  if (!matches("status", status) || !matches("attempt_id", attempt)) {
    throw std::runtime_error(invalidated);
  }
  if (const auto target = pointer.find("manifest"); target != pointer.end()) {
    if (!target->is_string()) throw std::runtime_error(invalidated);
    const std::filesystem::path relative(target->get_ref<const std::string&>());
    std::error_code error;
    if (relative.empty() || relative.is_absolute()
        || std::filesystem::canonical(replay_path(path).parent_path() / relative, error)
               != replay_path(manifest) || error) {
      throw std::runtime_error(invalidated);
    }
  }
  if (replay_publication(manifest) != publication) throw std::runtime_error(invalidated);
}

void check_replay_flow(rust::Slice<const uint8_t> path, rust::Str step, rust::Str expected_state)
{
  const auto bytes = read_replay_frame_bytes(path, false);
  const auto flow = nlohmann::json::parse(reinterpret_cast<const char*>(bytes->data()),
                                          reinterpret_cast<const char*>(bytes->data() + bytes->size()));
  const auto steps = flow.find("steps");
  if (steps == flow.end() || !steps->is_array()) throw std::runtime_error("Missing flow steps");
  const std::string_view name(step.data(), step.size());
  const std::string_view expected(expected_state.data(), expected_state.size());
  bool matched = name.empty();
  for (const auto& item : *steps) {
    if (!item.is_object()) continue;
    const auto state = item.find("state");
    if (state == item.end() || !state->is_string()) continue;
    if (*state == "Ongoing" || *state == "Running") {
      throw std::runtime_error("Flow is running. Reopen Replay after completion.");
    }
    const auto candidate = item.find("name");
    if (candidate != item.end() && *candidate == name
        && (!expected.empty() ? *state == expected : (*state == "Success" || *state == "Incomplete"))) {
      matched = true;
    }
  }
  if (!matched) throw std::runtime_error("This step result is no longer current. Rerun and reopen Replay.");
}

}  // namespace chip_view_backend
