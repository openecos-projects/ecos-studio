#include "replay_spatial.h"
#include "chip-view-backend/src/replay_spatial.rs.h"

#include <algorithm>
#include <boost/geometry.hpp>
#include <boost/geometry/index/rtree.hpp>
#include <boost/multiprecision/cpp_int.hpp>
#include <charconv>
#include <limits>
#include <map>
#include <numeric>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace chip_view_backend {
namespace {
using Bounds = std::array<int64_t, 4>;
// Use floating-point intermediates so packing differences and areas remain in
// range even when the two endpoints span the complete signed DBU range.
using Point = boost::geometry::model::point<long double, 2, boost::geometry::cs::cartesian>;
using Box = boost::geometry::model::box<Point>;
using Value = std::pair<Box, std::size_t>;
namespace bgi = boost::geometry::index;
using Tree = bgi::rtree<Value, bgi::quadratic<16>>;

std::string ascii_lower(std::string_view name)
{
  std::string result(name);
  for (auto& ch : result) {
    if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
  }
  return result;
}

std::optional<uint16_t> captured_layer_id(std::string_view name)
{
  if (name.starts_with('+')) name.remove_prefix(1);
  if (name.empty()) return std::nullopt;
  uint16_t value{};
  const auto [end, error] = std::from_chars(name.data(), name.data() + name.size(), value);
  if (error != std::errc{} || end != name.data() + name.size()) return std::nullopt;
  return value;
}

Box spatial_box(const Bounds& b)
{
  return {{static_cast<long double>(b[0]), static_cast<long double>(b[1])},
          {static_cast<long double>(b[2]), static_cast<long double>(b[3])}};
}

bool overlaps(const Bounds& a, const Bounds& b)
{
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}

bool contains(const Bounds& area, const Bounds& inner)
{
  return area[0] <= inner[0] && area[1] <= inner[1] && area[2] >= inner[2] && area[3] >= inner[3];
}
}

rust::Vec<ReplayReportStroke> project_rcx_strokes(rust::Slice<const ReplayReportStroke> shapes)
{
  rust::Vec<ReplayReportStroke> result;
  result.reserve(shapes.size());
  for (const auto& shape : shapes) {
    const auto [lx, ly, hx, hy] = shape.segment;
    // Unsigned subtraction keeps the spans defined at either signed limit.
    if (static_cast<uint64_t>(hx) - static_cast<uint64_t>(lx)
        >= static_cast<uint64_t>(hy) - static_cast<uint64_t>(ly)) {
      const auto y = std::midpoint(ly, hy);
      result.push_back({shape.layer, {lx, y, hx, y}});
    } else {
      const auto x = std::midpoint(lx, hx);
      result.push_back({shape.layer, {x, ly, x, hy}});
    }
  }
  return result;
}

class ReplayLayerCatalog::Impl
{
 public:
  explicit Impl(rust::Slice<const ReplayLayerName> layers)
  {
    ids.reserve(layers.size());
    for (const auto& layer : layers) {
      const std::string_view name(layer.name.data(), layer.name.size());
      const auto slot = ids.size();
      ids.push_back(layer.id);
      exact.try_emplace(std::string(name), slot);
      folded.try_emplace(ascii_lower(name), slot);
      numeric.try_emplace(layer.id, slot);
    }
  }

  std::size_t resolve(std::string_view name) const
  {
    if (name.empty()) return ids.size();
    if (const auto hit = exact.find(name); hit != exact.end()) return hit->second;
    if (const auto hit = folded.find(ascii_lower(name)); hit != folded.end()) return hit->second;
    if (const auto id = captured_layer_id(name)) {
      if (const auto hit = numeric.find(*id); hit != numeric.end()) return hit->second;
    }
    return ids.size();
  }

  std::vector<uint16_t> ids;
  std::map<std::string, std::size_t, std::less<>> exact;
  std::unordered_map<std::string, std::size_t> folded;
  std::unordered_map<uint16_t, std::size_t> numeric;
};

ReplayLayerCatalog::ReplayLayerCatalog(rust::Slice<const ReplayLayerName> layers)
    : impl_(std::make_unique<Impl>(layers))
{
}

ReplayLayerCatalog::~ReplayLayerCatalog() = default;

std::size_t ReplayLayerCatalog::layer_slot(rust::Str name) const
{
  return impl_->resolve({name.data(), name.size()});
}

uint32_t ReplayLayerCatalog::resolved_layer_id(rust::Str name) const
{
  const auto slot = layer_slot(name);
  return slot < impl_->ids.size() ? uint32_t(impl_->ids[slot]) : UINT32_MAX;
}

bool ReplayLayerCatalog::matches(std::string_view name, uint16_t id) const
{
  const auto slot = impl_->resolve(name);
  return slot < impl_->ids.size() && impl_->ids[slot] == id;
}

std::unique_ptr<ReplayLayerCatalog> build_replay_layers(rust::Slice<const ReplayLayerName> layers)
{
  return std::make_unique<ReplayLayerCatalog>(layers);
}

class ReplayDrcIndex::Impl
{
 public:
  Impl(rust::Slice<const ReplayDrcItem> items, const ReplayLayerCatalog& catalog,
       rust::Slice<const uint16_t> routing_layers)
  {
    std::vector<Value> values;
    offsets.reserve(items.size() + 1);
    for (const auto& item : items) {
      offsets.push_back(markers.size());
      const auto candidate = item.layer_name.empty() ? item.layer_id : catalog.resolved_layer_id(item.layer_name);
      const auto layer = std::find(routing_layers.begin(), routing_layers.end(), candidate) != routing_layers.end()
                             ? candidate
                             : UINT32_MAX;
      for (const auto& bounds : item.bounds) {
        values.emplace_back(spatial_box(bounds.rect), markers.size());
        markers.push_back({bounds.rect, layer});
      }
    }
    offsets.push_back(markers.size());
    tree = Tree(values.begin(), values.end());
  }

  std::vector<ReplayDrcMarker> markers;
  std::vector<std::size_t> offsets;
  Tree tree;
};

ReplayDrcIndex::ReplayDrcIndex(rust::Slice<const ReplayDrcItem> items, const ReplayLayerCatalog& catalog,
                               rust::Slice<const uint16_t> routing_layers)
    : impl_(std::make_unique<Impl>(items, catalog, routing_layers))
{
}

ReplayDrcIndex::~ReplayDrcIndex() = default;

rust::Vec<ReplayDrcMarker> ReplayDrcIndex::markers(const ReplayDrcQuery& query) const
{
  rust::Vec<ReplayDrcMarker> result;
  const bool all_items = query.selected_item == std::numeric_limits<std::size_t>::max();
  if (!all_items && query.selected_item >= impl_->offsets.size() - 1) return result;
  const auto append = [&](std::size_t index) {
    const auto& marker = impl_->markers[index];
    const bool visible_layer = marker.layer_id == UINT32_MAX
                                   ? query.show_unassigned
                                   : query.active_layer == UINT32_MAX || marker.layer_id == query.active_layer;
    if (visible_layer && (!query.clip_to_viewport || overlaps(marker.bounds, query.viewport))) {
      result.push_back(marker);
    }
  };
  if (all_items && query.clip_to_viewport) {
    std::vector<std::size_t> slots;
    const auto end = impl_->tree.qend();
    for (auto match = impl_->tree.qbegin(bgi::intersects(spatial_box(query.viewport))); match != end; ++match) {
      slots.push_back(match->second);
    }
    std::sort(slots.begin(), slots.end());
    for (const auto slot : slots) append(slot);
  } else {
    const auto first = all_items ? 0 : impl_->offsets[query.selected_item];
    const auto last = all_items ? impl_->markers.size() : impl_->offsets[query.selected_item + 1];
    for (auto slot = first; slot < last; ++slot) append(slot);
  }
  return result;
}

std::unique_ptr<ReplayDrcIndex> build_replay_drc_index(rust::Slice<const ReplayDrcItem> items,
                                                     const ReplayLayerCatalog& catalog,
                                                     rust::Slice<const uint16_t> routing_layers)
{
  return std::make_unique<ReplayDrcIndex>(items, catalog, routing_layers);
}

class ReplaySpatialIndex::Impl
{
 public:
  explicit Impl(rust::Slice<const ReplaySpatialBounds> bounds)
  {
    envelopes.reserve(bounds.size());
    pickable.reserve(bounds.size());
    paint_passes.reserve(bounds.size());
    paint_geometries.reserve(bounds.size());
    paintable.reserve(bounds.size());
    track_grids.reserve(bounds.size());
    std::vector<Value> values;
    values.reserve(bounds.size());
    std::unordered_map<std::string, std::vector<Value>> routing_values;
    for (const auto& record : bounds) {
      const auto& envelope = record.envelope;
      all_bounds = {std::min(all_bounds[0], envelope[0]), std::min(all_bounds[1], envelope[1]),
                    std::max(all_bounds[2], envelope[2]), std::max(all_bounds[3], envelope[3])};
      values.emplace_back(spatial_box(envelope), envelopes.size());
      envelopes.push_back(envelope);
      paint_passes.push_back(record.paint_pass);
      pickable.push_back(record.pickable);
      paint_geometries.push_back(record.geometry);
      paintable.push_back(record.paintable);
      track_grids.push_back(record.track_grid);
      if (record.has_routing_layer) {
        routing_values[std::string(record.routing_layer)].push_back(values.back());
      }
    }
    tree = Tree(values.begin(), values.end());
    for (const auto& [layer, entries] : routing_values) {
      routing.try_emplace(layer, entries.begin(), entries.end());
    }
  }

  std::vector<Bounds> envelopes;
  std::vector<bool> pickable;
  std::vector<ReplayPaintPass> paint_passes;
  std::vector<ReplayPaintGeometry> paint_geometries;
  std::vector<bool> paintable;
  std::vector<bool> track_grids;
  Bounds all_bounds{INT64_MAX, INT64_MAX, INT64_MIN, INT64_MIN};
  Tree tree;
  std::unordered_map<std::string, Tree> routing;
};

ReplaySpatialIndex::ReplaySpatialIndex(rust::Slice<const ReplaySpatialBounds> bounds)
    : impl_(std::make_unique<Impl>(bounds))
{
}
ReplaySpatialIndex::~ReplaySpatialIndex() = default;

rust::Vec<std::size_t> ReplaySpatialIndex::intersecting(const Bounds& bounds) const
{
  const Bounds query{std::min(bounds[0], bounds[2]), std::min(bounds[1], bounds[3]),
                     std::max(bounds[0], bounds[2]), std::max(bounds[1], bounds[3])};
  rust::Vec<std::size_t> slots;
  if (contains(query, impl_->all_bounds)) {
    // At full-chip zoom, keep captured order within each pass without sorting.
    slots.reserve(impl_->paint_passes.size());
    for (auto pass = uint8_t{0}; pass <= static_cast<uint8_t>(ReplayPaintPass::Markers); ++pass) {
      for (std::size_t slot = 0; slot < impl_->paint_passes.size(); ++slot) {
        if (impl_->paint_passes[slot] == static_cast<ReplayPaintPass>(pass)) slots.push_back(slot);
      }
    }
    return slots;
  }
  const auto matches = bgi::intersects(spatial_box(query));
  for (auto it = impl_->tree.qbegin(matches); it != impl_->tree.qend(); ++it) {
    if (overlaps(impl_->envelopes[it->second], query)) slots.push_back(it->second);
  }
  std::sort(slots.begin(), slots.end(), [&](std::size_t a, std::size_t b) {
    return std::pair{impl_->paint_passes[a], a} < std::pair{impl_->paint_passes[b], b};
  });
  return slots;
}

void ReplaySpatialIndex::visit_paint(const Bounds& bounds, bool show_tracks, ReplayPaintVisitor& visitor) const
{
  std::array<ReplayPaintGeometry, 256> batch{};
  std::size_t size = 0;
  const auto append = [&](std::size_t slot) {
    if (!impl_->paintable[slot] || (!show_tracks && impl_->track_grids[slot])) return;
    batch[size++] = impl_->paint_geometries[slot];
    if (size == batch.size()) {
      visitor.paint({batch.data(), size});
      size = 0;
    }
  };
  const Bounds query{std::min(bounds[0], bounds[2]), std::min(bounds[1], bounds[3]),
                     std::max(bounds[0], bounds[2]), std::max(bounds[1], bounds[3])};
  if (contains(query, impl_->all_bounds)) {
    for (auto pass = uint8_t{0}; pass <= static_cast<uint8_t>(ReplayPaintPass::Markers); ++pass) {
      for (std::size_t slot = 0; slot < impl_->paint_passes.size(); ++slot) {
        if (impl_->paint_passes[slot] == static_cast<ReplayPaintPass>(pass)) append(slot);
      }
    }
  } else {
    for (const auto slot : intersecting(bounds)) append(slot);
  }
  if (size) visitor.paint({batch.data(), size});
}

ReplayLayerHits ReplaySpatialIndex::intersecting_layer(const Bounds& bounds, const ReplayLayerCatalog& layers,
                                                      uint16_t id, std::size_t limit) const
{
  const Bounds query{std::min(bounds[0], bounds[2]), std::min(bounds[1], bounds[3]),
                     std::max(bounds[0], bounds[2]), std::max(bounds[1], bounds[3])};
  const auto matches = bgi::intersects(spatial_box(query));
  // Preserve PDN priority in the capped DRC scan independently of the 2D paint order.
  const auto scan_priority = [&](std::size_t slot) {
    const auto pass = impl_->paint_passes[slot];
    return pass == ReplayPaintPass::PowerRouting ? ReplayPaintPass::Floorplan : pass;
  };
  const auto order = [&](std::size_t a, std::size_t b) {
    return std::pair{scan_priority(a), a} < std::pair{scan_priority(b), b};
  };
  std::vector<std::size_t> slots;
  bool truncated = false;
  for (const auto& [name, tree] : impl_->routing) {
    if (!layers.matches(name, id)) continue;
    for (auto entry = tree.qbegin(matches); entry != tree.qend(); ++entry) {
      const auto slot = entry->second;
      if (!overlaps(impl_->envelopes[slot], query)) continue;
      if (slots.size() < limit) {
        slots.push_back(slot);
        std::push_heap(slots.begin(), slots.end(), order);
      } else {
        truncated = true;
        if (limit && order(slot, slots.front())) {
          std::pop_heap(slots.begin(), slots.end(), order);
          slots.back() = slot;
          std::push_heap(slots.begin(), slots.end(), order);
        }
      }
    }
  }
  std::sort_heap(slots.begin(), slots.end(), order);
  ReplayLayerHits result{};
  result.truncated = truncated;
  result.slots.reserve(slots.size());
  for (const auto slot : slots) result.slots.push_back(slot);
  return result;
}

std::size_t ReplaySpatialIndex::pick(const std::array<int64_t, 2>& point, const ReplayPick2d& visibility) const
{
  using Area = boost::multiprecision::uint128_t;
  const Bounds query{point[0], point[1], point[0], point[1]};
  const auto matches = bgi::intersects(spatial_box(query));
  Area best_area = std::numeric_limits<Area>::max();
  auto best_slot = std::numeric_limits<std::size_t>::max();
  for (auto it = impl_->tree.qbegin(matches); it != impl_->tree.qend(); ++it) {
    const auto slot = it->second;
    const auto& envelope = impl_->envelopes[slot];
    if (!impl_->pickable[slot] || !overlaps(envelope, query)) continue;
    const auto current = visibility.visible_bounds(slot);
    if (!current.visible || !overlaps(current.bounds, query)) continue;
    const Area area = Area(current.captured_width) * current.captured_height;
    if (area < best_area || (area == best_area && slot < best_slot)) {
      best_slot = slot;
      best_area = area;
    }
  }
  return best_slot;
}

std::unique_ptr<ReplaySpatialIndex> build_replay_spatial(rust::Slice<const ReplaySpatialBounds> bounds)
{
  return std::make_unique<ReplaySpatialIndex>(bounds);
}
}
