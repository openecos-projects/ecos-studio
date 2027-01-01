#pragma once

#include "rust/cxx.h"

#include <array>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string_view>

namespace chip_view_backend {
struct ReplaySpatialBounds;
struct ReplayLayerHits;
struct ReplayPick2d;
struct ReplayPaintVisitor;
struct ReplayLayerName;
struct ReplayDrcItem;
struct ReplayDrcMarker;
struct ReplayDrcQuery;
struct ReplayReportStroke;

rust::Vec<ReplayReportStroke> project_rcx_strokes(rust::Slice<const ReplayReportStroke> shapes);

class ReplayLayerCatalog
{
 public:
  explicit ReplayLayerCatalog(rust::Slice<const ReplayLayerName> layers);
  ~ReplayLayerCatalog();
  std::size_t layer_slot(rust::Str name) const;
  uint32_t resolved_layer_id(rust::Str name) const;
  bool matches(std::string_view name, uint16_t id) const;

 private:
  class Impl;
  std::unique_ptr<const Impl> impl_;
};

std::unique_ptr<ReplayLayerCatalog> build_replay_layers(rust::Slice<const ReplayLayerName> layers);

class ReplayDrcIndex
{
 public:
  ReplayDrcIndex(rust::Slice<const ReplayDrcItem> items, const ReplayLayerCatalog& catalog,
                 rust::Slice<const uint16_t> routing_layers);
  ~ReplayDrcIndex();
  rust::Vec<ReplayDrcMarker> markers(const ReplayDrcQuery& query) const;

 private:
  class Impl;
  std::unique_ptr<const Impl> impl_;
};

std::unique_ptr<ReplayDrcIndex> build_replay_drc_index(rust::Slice<const ReplayDrcItem> items,
                                                     const ReplayLayerCatalog& catalog,
                                                     rust::Slice<const uint16_t> routing_layers);

class ReplaySpatialIndex
{
 public:
  explicit ReplaySpatialIndex(rust::Slice<const ReplaySpatialBounds> bounds);
  ~ReplaySpatialIndex();

  void visit_paint(const std::array<int64_t, 4>& bounds, bool show_tracks,
                   ReplayPaintVisitor& visitor) const;
  rust::Vec<std::size_t> intersecting(const std::array<int64_t, 4>& bounds) const;
  ReplayLayerHits intersecting_layer(const std::array<int64_t, 4>& bounds, const ReplayLayerCatalog& layers,
                                     uint16_t id, std::size_t limit) const;
  std::size_t pick(const std::array<int64_t, 2>& point, const ReplayPick2d& visibility) const;

 private:
  class Impl;
  std::unique_ptr<Impl> impl_;
};

std::unique_ptr<ReplaySpatialIndex> build_replay_spatial(rust::Slice<const ReplaySpatialBounds> bounds);
}
