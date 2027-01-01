#pragma once

#include <algorithm>
#include <cstdint>
#include <list>
#include <memory>
#include <mutex>
#include <span>
#include <unordered_set>
#include <utility>
#include <vector>

#include "DesignGeometrySpatialIndex.h"

namespace chip_view_backend {

class ViewportQueryCache
{
 public:
  struct Candidate
  {
    eccdb::ShapeHandle id;
    eccdb::Rect bounds;
  };

  using Candidates = std::vector<Candidate>;
  using Version = std::pair<uint64_t, uint64_t>;

  struct Statistics
  {
    uint64_t full_queries = 0;
    uint64_t strip_queries = 0;
    uint64_t reuses = 0;
    uint64_t retained_windows = 0;
    uint64_t retained_candidates = 0;
    uint64_t retained_candidate_bytes = 0;
    bool version_current = false;
  };

  [[nodiscard]] Statistics statistics(Version version) const
  {
    const std::lock_guard lock(mutex_);
    auto result = statistics_;
    result.retained_windows = windows_.size();
    result.retained_candidate_bytes = bytes_;
    result.version_current = version_ == version;
    for (const auto& window : windows_) result.retained_candidates += window.hits->size();
    return result;
  }

  [[nodiscard]] std::shared_ptr<const Candidates> query(
      const eccdb::DesignGeometrySpatialIndex& index, const std::vector<uint64_t>& layers,
      eccdb::Rect target, Version version, std::size_t limit, eccdb::SpatialCancel cancel)
  {
    if (cancel.requested()) return {};
    target = target.normalized();
    Window previous;
    {
      const std::lock_guard lock(mutex_);
      if (version_ != version) {
        version_ = version;
        windows_.clear();
        bytes_ = 0;
      }
      const auto found = find(layers);
      if (found != windows_.end()) {
        previous = *found;
        windows_.splice(windows_.end(), windows_, found);
      }
    }

    uint64_t full_queries = 0;
    uint64_t strip_queries = 0;
    const bool reuse = previous.hits && previous.bounds.intersects(target) && worth_filtering(previous, target);
    const auto report = [&] {
      const std::lock_guard lock(mutex_);
      statistics_.full_queries += full_queries;
      statistics_.strip_queries += strip_queries;
      statistics_.reuses += reuse;
    };
    if (reuse && previous.bounds == target) {
      report();
      return previous.hits->size() <= limit ? previous.hits : nullptr;
    }

    auto hits = std::make_shared<Candidates>();
    const bool contained = reuse && previous.bounds.contains(target);
    std::unordered_set<uint64_t> seen;
    if (reuse) {
      std::size_t visited = 0;
      hits->reserve(std::min(previous.hits->size(), limit));
      for (const auto& hit : *previous.hits) {
        if (visited++ % eccdb::detail::kSpatialCancelInterval == 0 && cancel.requested()) return {};
        if (!hit.bounds.intersects(target)) continue;
        if (hits->size() == limit) return {};
        hits->push_back(hit);
        if (!contained) seen.insert(hit.id.packed());
      }
    }

    eccdb::GeometryQueryFilter filter;
    filter.layers = layers;
    const auto collect = [&](eccdb::Rect bounds) {
      return index.visitRecords(bounds, filter, cancel, [&](const eccdb::GeometrySpatialRecord& record) {
        if (reuse && !seen.insert(record.id.packed()).second) return true;
        if (hits->size() == limit) return false;
        hits->push_back({record.id, record.bounds});
        return true;
      });
    };

    bool complete = true;
    if (!reuse) {
      ++full_queries;
      complete = collect(target);
    } else if (!contained) {
      complete = visit_exposed(target, previous.bounds, [&](eccdb::Rect exposed) {
        ++strip_queries;
        return collect(exposed);
      });
    }
    report();
    if (!complete || cancel.requested()) return {};

    if (!contained) {
      std::sort(hits->begin(), hits->end(), [](const Candidate& a, const Candidate& b) {
        return a.id.packed() < b.id.packed();
      });
      if (cancel.requested()) return {};
      retain({target, layers, hits}, version);
    }
    return hits;
  }

 private:
  static constexpr std::size_t kMaxBytes = 64 * 1024 * 1024;
  static constexpr std::size_t kMaxWindows = 256;

  struct Window
  {
    eccdb::Rect bounds{};
    std::vector<uint64_t> layers;
    std::shared_ptr<const Candidates> hits;

    [[nodiscard]] std::size_t bytes() const { return hits->capacity() * sizeof(Candidate); }
  };

  std::list<Window>::iterator find(std::span<const uint64_t> layers)
  {
    return std::find_if(windows_.begin(), windows_.end(), [&](const Window& window) {
      return std::ranges::equal(window.layers, layers);
    });
  }

  static bool worth_filtering(const Window& window, eccdb::Rect target)
  {
    const auto area = [](eccdb::Rect rect) {
      return static_cast<double>(rect.width()) * static_cast<double>(rect.height());
    };
    return window.hits->size() <= 4096 || area(target) * 4.0 >= area(window.bounds);
  }

  template <typename Visitor>
  static bool visit_exposed(eccdb::Rect target, eccdb::Rect old, Visitor&& visitor)
  {
    const auto overlap_left = std::max(target.ll_x, old.ll_x);
    const auto overlap_right = std::min(target.ur_x, old.ur_x);
    // Include the shared edges. Candidates touching multiple strips are deduplicated by handle.
    return (target.ll_x >= old.ll_x || visitor({target.ll_x, target.ll_y, old.ll_x, target.ur_y}))
           && (target.ur_x <= old.ur_x || visitor({old.ur_x, target.ll_y, target.ur_x, target.ur_y}))
           && (target.ll_y >= old.ll_y || visitor({overlap_left, target.ll_y, overlap_right, old.ll_y}))
           && (target.ur_y <= old.ur_y || visitor({overlap_left, old.ur_y, overlap_right, target.ur_y}));
  }

  void retain(Window window, Version version)
  {
    const auto bytes = window.bytes();
    if (bytes > kMaxBytes) return;
    const std::lock_guard lock(mutex_);
    if (version_ != version) return;
    if (auto found = find(window.layers); found != windows_.end()) {
      bytes_ -= found->bytes();
      windows_.erase(found);
    }
    while (windows_.size() >= kMaxWindows || bytes_ > kMaxBytes - bytes) {
      bytes_ -= windows_.front().bytes();
      windows_.pop_front();
    }
    windows_.push_back(std::move(window));
    bytes_ += bytes;
  }

  mutable std::mutex mutex_;
  Version version_{};
  std::list<Window> windows_;
  std::size_t bytes_ = 0;
  Statistics statistics_;
};

}  // namespace chip_view_backend
