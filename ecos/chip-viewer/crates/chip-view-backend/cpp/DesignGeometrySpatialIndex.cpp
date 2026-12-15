// SPDX-License-Identifier: MulanPSL-2.0
// Copyright (c) 2023-2025 Peng Cheng Laboratory; Copyright (c) 2023-2025 Institute of Computing Technology, Chinese Academy of Sciences; Copyright (c) 2023-2025 Beijing Institute of Open Source Chip

#include "DesignGeometrySpatialIndex.h"

#include <array>
#include <boost/iterator/transform_iterator.hpp>
#include <map>
#include <mutex>
#include <unordered_map>

#include "design/DesignStore.h"
#include "index/SpatialRTree.h"

namespace eccdb {

namespace {

constexpr Rect kEmptyBounds{1, 1, 0, 0};

bool isVia(GeometryShapeKind kind) noexcept
{
  return kind == GeometryShapeKind::kVia || kind == GeometryShapeKind::kNetVia || kind == GeometryShapeKind::kPinVia;
}

void sortHandles(std::vector<ShapeHandle>& ids)
{
  std::sort(ids.begin(), ids.end(), [](ShapeHandle a, ShapeHandle b) { return a.packed() < b.packed(); });
}

}  // namespace

struct DesignGeometrySpatialIndex::Entry
{
  ShapeHandle id;
  Rect bounds;
  DesignNetId net;
  uint64_t owner_id;
  uint32_t layer;
  GeometryShapeKind kind;
  GeometryOwnerDomain owner_domain;

  Entry(ShapeHandle id, Rect bounds, GeometryShapeKind kind, uint64_t layer, DesignNetId net, GeometryOwner owner) noexcept
      : id(id), bounds(bounds), net(net), owner_id(owner.value), layer(static_cast<uint32_t>(layer)),
        kind(kind), owner_domain(owner.domain)
  {
    static_assert(sizeof(TechEntity) == sizeof(uint32_t));
    static_assert(sizeof(Entry) <= 48);
  }

  [[nodiscard]] GeometrySpatialRecord record() const noexcept { return {id, bounds, kind, layer}; }

  [[nodiscard]] uint64_t wire() const noexcept
  {
    return owner_domain == GeometryOwnerDomain::kDesignWire ? owner_id : DesignWireId{}.packed();
  }
};

struct DesignGeometrySpatialIndex::LayerSpatialSlot
{
  using RTree = detail::SpatialRTree<std::size_t>;

  struct LayerRTreeSnapshot
  {
    uint64_t epoch;
    RTree tree;
  };

  // The directory read lock protects the contiguous records. Only snapshot
  // construction and publication take the layer lock.
  std::vector<Entry> records;
  Rect bbox = kEmptyBounds;
  uint64_t epoch = 1;
  mutable std::shared_mutex mutex;
  mutable std::shared_ptr<const LayerRTreeSnapshot> snapshot;

  [[nodiscard]] std::shared_ptr<const LayerRTreeSnapshot> tree(bool build) const
  {
    if (!build) {
      std::shared_lock lock(mutex, std::try_to_lock);
      return lock ? snapshot : nullptr;
    }
    {
      std::shared_lock lock(mutex);
      if (snapshot)
        return snapshot;
    }
    std::unique_lock lock(mutex);
    if (!snapshot) {
      struct ValueFor
      {
        const Entry* base;
        RTree::value_type operator()(const Entry& entry) const
        {
          return {detail::spatialBox(entry.bounds), static_cast<std::size_t>(&entry - base)};
        }
      };
      const ValueFor value{records.data()};
      snapshot = std::make_shared<const LayerRTreeSnapshot>(LayerRTreeSnapshot{
          epoch, RTree(boost::make_transform_iterator(records.begin(), value), boost::make_transform_iterator(records.end(), value))});
    }
    return snapshot;
  }

  template <class Visitor>
  bool visit(Rect box, Visitor&& visitor) const
  {
    if (box.contains(bbox)) {
      for (const auto& record : records) {
        if (!visitor(record))
          return false;
      }
    } else {
      const auto current = tree(true);
      const auto& index = current->tree;
      for (auto it = index.qbegin(boost::geometry::index::intersects(detail::spatialBox(box))); it != index.qend(); ++it) {
        if (!visitor(records[it->second]))
          return false;
      }
    }
    return true;
  }
};

struct DesignGeometrySpatialIndex::Directory
{
  struct Location
  {
    LayerSpatialSlot* slot;
    std::size_t index;
  };

  uint64_t epoch = 0;
  std::unordered_map<uint64_t, LayerSpatialSlot> layers;
  // The legacy broad-phase API uses one union box per via. Layer queries
  // use the physical layer records below and never build this tree.
  LayerSpatialSlot canonical_vias;
  std::unordered_map<uint64_t, Location> locations;
  std::unordered_multimap<uint64_t, Location> via_layers;

  static Location push(LayerSpatialSlot& slot, Entry entry)
  {
    const Location location{&slot, slot.records.size()};
    slot.records.push_back(std::move(entry));
    slot.bbox = slot.bbox.united(slot.records.back().bounds);
    return location;
  }

  void append(Entry entry, const DesignRoutingStorage& routing)
  {
    const auto id = entry.id.packed();
    auto& slot = isVia(entry.kind) ? canonical_vias : layers[entry.layer];
    locations.emplace(id, push(slot, entry));
    if (!isVia(entry.kind))
      return;

    std::map<uint64_t, Rect> envelopes;
    static_cast<void>(routing.forEachViaLayerBounds(
        entry.id, [&](TechLayerId layer, Rect bounds) {
          const auto [position, inserted] = envelopes.try_emplace(layer.packed(), bounds);
          if (!inserted) position->second = position->second.united(bounds);
        }, true));
    for (const auto& [layer, bounds] : envelopes) {
      auto& physical_slot = layers[layer];
      entry.layer = static_cast<uint32_t>(layer);
      entry.bounds = bounds;
      via_layers.emplace(id, push(physical_slot, entry));
    }
  }

};

class DesignGeometrySpatialIndex::CompiledFilter
{
 public:
  explicit CompiledFilter(const GeometryQueryFilter& filter) : _filter(filter)
  {
    const auto design_via_bit = uint32_t{1} << static_cast<uint32_t>(GeometryOwnerDomain::kDesignVia);
    for (const auto& clause : _filter.kind_owner_masks) {
      if (clause.second == design_via_bit) _explicitly_requested_local_via_kinds |= clause.first;
      for (uint32_t owner_bit = 0; owner_bit < _accepted_kinds_by_owner.size(); ++owner_bit) {
        if ((clause.second & (uint32_t{1} << owner_bit)) != 0) {
          _accepted_kinds_by_owner[owner_bit] |= clause.first;
        }
      }
    }
  }

  [[nodiscard]] bool accepts(const Entry& entry) const noexcept
  {
    const auto kind_bit = uint32_t{1} << static_cast<uint32_t>(entry.kind);
    // Via-definition coordinates are local templates, not placed layout.
    // An exact DesignVia-only clause is an explicit request; broad aggregate
    // GUI masks must not accidentally expose template geometry.
    if (entry.owner_domain == GeometryOwnerDomain::kDesignVia && !_filter.include_local_vias
        && _filter.owner_domain != GeometryOwnerDomain::kDesignVia
        && (_explicitly_requested_local_via_kinds & kind_bit) == 0) {
      return false;
    }
    // A VIA owns geometry on multiple layers. It is a spatial candidate for
    // a layer-filtered payload query; expansion applies the exact layer test.
    if (!_filter.acceptsLayer(entry.layer) && !isVia(entry.kind))
      return false;
    if (!_filter.kind_owner_masks.empty()) {
      const auto owner_bit = static_cast<uint32_t>(entry.owner_domain);
      if (owner_bit >= _accepted_kinds_by_owner.size()
          || (_accepted_kinds_by_owner[owner_bit] & kind_bit) == 0) {
        return false;
      }
    }
    if (_filter.kind_mask != UINT32_MAX) {
      const auto bit = static_cast<uint32_t>(entry.kind);
      if (bit >= 32u || (_filter.kind_mask & (uint32_t{1} << bit)) == 0) return false;
    }
    if (_filter.owner_domain != GeometryOwnerDomain::kNone && entry.owner_domain != _filter.owner_domain) return false;
    if (_filter.owner != GeometryQueryFilter::kUnspecified && entry.owner_id != _filter.owner) return false;
    if (_filter.net != GeometryQueryFilter::kUnspecified && static_cast<uint64_t>(entry.net.packed()) != _filter.net) return false;
    if (_filter.wire != GeometryQueryFilter::kUnspecified && entry.wire() != _filter.wire) return false;
    return true;
  }

 private:
  const GeometryQueryFilter& _filter;
  uint32_t _explicitly_requested_local_via_kinds = 0;
  std::array<uint32_t, 32> _accepted_kinds_by_owner{};
};

DesignGeometrySpatialIndex::DesignGeometrySpatialIndex(const DesignStore& design) noexcept : _design(design)
{
}
DesignGeometrySpatialIndex::~DesignGeometrySpatialIndex() = default;

std::shared_lock<std::shared_mutex> DesignGeometrySpatialIndex::readDirectory() const
{
  for (;;) {
    const auto& routing = _design.routingStorage();
    const auto epoch = routing.geometryEpoch();
    std::shared_lock read(_directory_mutex);
    if (_directory && _directory->epoch == epoch)
      return read;
    read.unlock();

    std::unique_lock write(_directory_mutex);
    if (_directory && _directory->epoch == epoch)
      continue;
    auto next = std::make_unique<Directory>();
    for (const auto wire : routing.wires()) {
      const auto net = routing.wire(wire).net;
      routing.forEachShape(wire, [&](ShapeHandle id, const DesignRouteShape& route, const DesignRouteShapeAttributes*) {
        next->append(
            Entry{id, routing.shapeBoundingBox(id), routeShapeKind(route), route.layer.packed(), net, designWireOwner(wire)},
            routing);
      });
    }
    next->epoch = epoch;
    _directory = std::move(next);
  }
}

void DesignGeometrySpatialIndex::prepare() const
{
  const auto read = readDirectory();
}

void DesignGeometrySpatialIndex::rebuild() const
{
  const auto read = readDirectory();
  for (const auto& [layer, slot] : _directory->layers) {
    if (!slot.records.empty())
      static_cast<void>(slot.tree(true));
  }
  if (!_directory->canonical_vias.records.empty())
    static_cast<void>(_directory->canonical_vias.tree(true));
}

std::size_t DesignGeometrySpatialIndex::indexedShapeCount() const
{
  std::shared_lock lock(_directory_mutex);
  return _directory ? _directory->locations.size() : 0;
}

std::size_t DesignGeometrySpatialIndex::builtLayerCount() const
{
  std::shared_lock lock(_directory_mutex);
  if (!_directory || _directory->epoch != _design.routingStorage().geometryEpoch())
    return 0;
  return std::count_if(_directory->layers.begin(), _directory->layers.end(),
                       [](const auto& layer) { return bool(layer.second.tree(false)); });
}

DesignGeometrySpatialIndex::MemoryStats DesignGeometrySpatialIndex::memoryStats() const
{
  std::shared_lock lock(_directory_mutex);
  MemoryStats stats;
  if (!_directory)
    return stats;
  const auto count_slot = [&](const LayerSpatialSlot& slot) {
    stats.record_capacity_bytes += slot.records.capacity() * sizeof(Entry);
    std::shared_lock snapshot_lock(slot.mutex);
    if (slot.snapshot)
      stats.tree_value_bytes += slot.snapshot->tree.size() * sizeof(LayerSpatialSlot::RTree::value_type);
  };
  count_slot(_directory->canonical_vias);
  for (const auto& [layer, slot] : _directory->layers) {
    count_slot(slot);
  }
  stats.lookup_value_bytes = _directory->locations.size() * sizeof(decltype(_directory->locations)::value_type)
                             + _directory->via_layers.size() * sizeof(decltype(_directory->via_layers)::value_type);
  return stats;
}

std::optional<Rect> DesignGeometrySpatialIndex::bounds(ShapeId id) const
{
  const auto read = readDirectory();
  const auto found = _directory->locations.find(id.packed());
  if (found == _directory->locations.end())
    return std::nullopt;
  return found->second.slot->records[found->second.index].bounds;
}

template <class Visitor>
bool DesignGeometrySpatialIndex::visit(Rect box, const GeometryQueryFilter& filter, Visitor&& visitor) const
{
  if (!box.isValid())
    return true;
  const auto read = readDirectory();
  for (const auto& [layer, slot] : _directory->layers) {
    if (!filter.acceptsLayer(layer) || !slot.bbox.intersects(box))
      continue;
    if (!slot.visit(box, [&](const Entry& entry) { return isVia(entry.kind) || visitor(entry); }))
      return false;
  }
  const auto& vias = _directory->canonical_vias;
  return !vias.bbox.intersects(box) || vias.visit(box, visitor);
}

template <class Visitor>
bool DesignGeometrySpatialIndex::visitMatchingLayers(
    Rect box, const GeometryQueryFilter& filter, Visitor&& visitor) const
{
  const auto has_layer_filter = filter.layer != GeometryQueryFilter::kUnspecified || !filter.layers.empty();
  const CompiledFilter compiled{filter};
  return visit(box, filter, [&](const Entry& entry) {
    if (!compiled.accepts(entry)) return true;
    if (!has_layer_filter || !isVia(entry.kind)) return visitor(entry.id, true);
    // visit() holds the directory lock. Layer slots share the same epoch as
    // the canonical Via record and change with it after an edit.
    const auto [begin, end] = _directory->via_layers.equal_range(entry.id.packed());
    const auto matches = std::any_of(begin, end, [&](const auto& location) {
      return filter.acceptsLayer(location.second.slot->records[location.second.index].layer);
    });
    return visitor(entry.id, matches);
  });
}

std::vector<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::queryMatchingLayers(
    Rect box, const GeometryQueryFilter& filter, std::size_t& spatial_candidates) const
{
  spatial_candidates = 0;
  std::vector<ShapeId> result;
  visitMatchingLayers(box, filter, [&](ShapeId id, bool layer_matches) {
    ++spatial_candidates;
    if (layer_matches) result.push_back(id);
    return true;
  });
  sortHandles(result);
  return result;
}

bool DesignGeometrySpatialIndex::anyMatchingLayers(Rect box, const GeometryQueryFilter& filter) const
{
  return !visitMatchingLayers(box, filter, [](ShapeId, bool layer_matches) { return !layer_matches; });
}

std::vector<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::query(Rect box) const
{
  return query(box, {});
}

std::vector<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::query(Rect box, const GeometryQueryFilter& filter) const
{
  std::vector<ShapeId> result;
  const CompiledFilter compiled{filter};
  visit(box, filter, [&](const Entry& entry) {
    if (compiled.accepts(entry))
      result.push_back(entry.id);
    return true;
  });
  sortHandles(result);
  return result;
}

std::optional<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::queryFirst(
    Rect box, const GeometryQueryFilter& filter, const ShapePredicate& predicate) const
{
  std::optional<ShapeId> result;
  const CompiledFilter compiled{filter};
  visit(box, filter, [&](const Entry& entry) {
    if (!compiled.accepts(entry) || (predicate && !predicate(entry.id)))
      return true;
    result = entry.id;
    return false;
  });
  return result;
}

bool DesignGeometrySpatialIndex::any(Rect box, const GeometryQueryFilter& filter, const ShapePredicate& predicate) const
{
  return queryFirst(box, filter, predicate).has_value();
}

bool DesignGeometrySpatialIndex::visitRecords(Rect box, const GeometryQueryFilter& filter, SpatialCancel cancel,
                                             const std::function<bool(const GeometrySpatialRecord&)>& visitor) const
{
  if (cancel.requested()) return false;
  const CompiledFilter compiled{filter};
  std::size_t visited = 0;
  return visit(box, filter, [&](const Entry& entry) {
    if (visited++ % detail::kSpatialCancelInterval == 0 && cancel.requested()) return false;
    return !compiled.accepts(entry) || visitor(entry.record());
  }) && !cancel.requested();
}

std::vector<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::queryLayerSample(uint64_t layer, Rect box,
                                                                                              std::size_t max_candidates,
                                                                                              std::size_t* examined) const
{
  if (examined) *examined = 0;
  if (!box.isValid() || max_candidates == 0)
    return {};
  const auto read = readDirectory();
  const auto found = _directory->layers.find(layer);
  if (found == _directory->layers.end() || !found->second.bbox.intersects(box))
    return {};
  const auto& slot = found->second;
  std::vector<ShapeId> result;
  const auto budget = std::min(max_candidates, slot.records.size());
  result.reserve(budget);
  const auto snapshot = slot.tree(false);
  std::size_t probes = 0;
  if (snapshot && !box.contains(slot.bbox)) {
    const auto& tree = snapshot->tree;
    for (auto it = tree.qbegin(boost::geometry::index::intersects(detail::spatialBox(box))); it != tree.qend() && probes < budget;
         ++it, ++probes) {
      const auto& record = slot.records[it->second];
      if (record.owner_domain != GeometryOwnerDomain::kDesignVia)
        result.push_back(record.id);
    }
  } else {
    // Select one record from the middle of each stratum, in at most budget
    // probes, even when most of the layer is outside the viewport.
    const auto stride = slot.records.size() / budget;
    const auto remainder = slot.records.size() % budget;
    probes = budget;
    std::size_t offset = 0;
    for (std::size_t i = 0; i < budget; ++i) {
      const auto width = stride + (i < remainder);
      const auto& record = slot.records[offset + width / 2];
      if (record.owner_domain != GeometryOwnerDomain::kDesignVia && record.bounds.intersects(box)) {
        result.push_back(record.id);
      }
      offset += width;
    }
  }
  if (examined) *examined = probes;
  sortHandles(result);
  return result;
}

SpatialQueryPrefix<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::queryLayerPrefix(uint64_t layer, Rect box,
                                                                                                     std::size_t max_candidates,
                                                                                                     SpatialCancel cancel) const
{
  SpatialQueryPrefix<ShapeId> result;
  result.cancelled = detail::spatialQueryCancelled(cancel);
  if (result.cancelled || !box.isValid())
    return result;
  const auto read = readDirectory();
  const auto found = _directory->layers.find(layer);
  if (found == _directory->layers.end() || !found->second.bbox.intersects(box))
    return result;

  std::size_t examined = 0;
  found->second.visit(box, [&](const Entry& entry) {
    if (examined++ % detail::kSpatialCancelInterval == 0 && detail::spatialQueryCancelled(cancel)) {
      result.cancelled = true;
      return false;
    }
    if (entry.owner_domain == GeometryOwnerDomain::kDesignVia)
      return true;
    if (result.handles.size() == max_candidates) {
      result.truncated = true;
      return false;
    }
    result.handles.push_back(entry.id);
    return true;
  });
  sortHandles(result.handles);
  return result;
}

std::vector<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::query(DesignNetId net, Rect box) const
{
  GeometryQueryFilter filter;
  filter.net = static_cast<uint64_t>(net.packed());
  return query(box, filter);
}

std::vector<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::query(DesignWireId wire, Rect box) const
{
  GeometryQueryFilter filter;
  filter.wire = static_cast<uint64_t>(wire.packed());
  return query(box, filter);
}

std::vector<DesignGeometrySpatialIndex::ShapeId> DesignGeometrySpatialIndex::query(GeometryOwner owner, Rect box) const
{
  GeometryQueryFilter filter;
  filter.owner_domain = owner.domain;
  filter.owner = owner.value;
  return query(box, filter);
}

}  // namespace eccdb
