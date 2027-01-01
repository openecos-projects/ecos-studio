// SPDX-License-Identifier: MulanPSL-2.0
// Copyright (c) 2023-2025 Peng Cheng Laboratory; Copyright (c) 2023-2025 Institute of Computing Technology, Chinese Academy of Sciences; Copyright (c) 2023-2025 Beijing Institute of Open Source Chip

#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <shared_mutex>
#include <utility>
#include <vector>

#include "common/GeometryTypes.h"
#include "design/DesignIds.h"
#include "design/routing/component/ShapeHandle.h"
#include "index/SpatialQuery.h"
#include "design/GeometryOwner.h"

namespace eccdb {

class DesignStore;

// Optional filters for viewport references. UINT64_MAX means "not set" for
// numeric identifiers; kNone means no owner-domain restriction.
struct GeometryQueryFilter
{
  static constexpr uint64_t kUnspecified = UINT64_MAX;

  uint64_t layer = kUnspecified;
  // Empty means unrestricted; a nonempty list selects visible Tech layers.
  std::vector<uint64_t> layers;
  // OR of (kind mask, owner-domain mask) clauses, then AND with other fields.
  // This expresses e.g. pin rectangles alongside routed vias in one query.
  // An empty list is unrestricted; a zero mask in a clause matches nothing.
  // Local DesignVia templates stay hidden unless a matching clause uses
  // exactly the DesignVia owner bit, avoiding accidental visibility from a
  // broad GUI owner mask.
  std::vector<std::pair<uint32_t,uint32_t>> kind_owner_masks;
  uint32_t kind_mask = UINT32_MAX;
  GeometryOwnerDomain owner_domain = GeometryOwnerDomain::kNone;
  uint64_t owner = kUnspecified;
  uint64_t net = kUnspecified;
  uint64_t wire = kUnspecified;
  bool include_local_vias = false;

  [[nodiscard]] bool acceptsLayer(uint64_t value) const noexcept {
    return (layer == kUnspecified || layer == value)
        && (layers.empty() || std::find(layers.begin(), layers.end(), value) != layers.end());
  }
};

// Geometry records keep exact DBU bounds available without touching the payload.
struct GeometrySpatialRecord
{
  ShapeHandle id;
  Rect bounds{};
  GeometryShapeKind kind = GeometryShapeKind::kInvalid;
  uint64_t layer = GeometryQueryFilter::kUnspecified;
};

class DesignGeometrySpatialIndex
{
 public:
  using ShapeId = ShapeHandle;
  using ShapePredicate = std::function<bool(ShapeId)>;

  explicit DesignGeometrySpatialIndex(const DesignStore& design) noexcept;
  ~DesignGeometrySpatialIndex();

  DesignGeometrySpatialIndex(const DesignGeometrySpatialIndex&) = delete;
  DesignGeometrySpatialIndex& operator=(const DesignGeometrySpatialIndex&) = delete;

  // Prepare contiguous records and the layer directory. Trees remain cold.
  void prepare() const;
  void rebuild() const;
  [[nodiscard]] std::size_t indexedShapeCount() const;
  [[nodiscard]] std::size_t builtLayerCount() const;
  struct MemoryStats
  {
    uint64_t record_capacity_bytes = 0;
    uint64_t lookup_value_bytes = 0;
    uint64_t tree_value_bytes = 0;
  };
  // Counts retained vector capacity and logical container values without building an index.
  [[nodiscard]] MemoryStats memoryStats() const;
  [[nodiscard]] std::optional<Rect> bounds(ShapeId id) const;
  [[nodiscard]] std::vector<ShapeId> queryLayerSample(uint64_t layer, Rect box, std::size_t max_candidates,
                                                       std::size_t* examined = nullptr) const;
  [[nodiscard]] SpatialQueryPrefix<ShapeId> queryLayerPrefix(uint64_t layer, Rect box, std::size_t max_candidates,
                                                             SpatialCancel cancel = {}) const;

  [[nodiscard]] std::vector<ShapeId> query(Rect box) const;
  [[nodiscard]] std::vector<ShapeId> query(Rect box, const GeometryQueryFilter& filter) const;
  // Uses the canonical shape bounds and requires a Via to have geometry on
  // at least one selected physical layer. Counts broad-phase matches before
  // the Via layer check when requested.
  [[nodiscard]] std::vector<ShapeId> queryMatchingLayers(
      Rect box, const GeometryQueryFilter& filter, std::size_t& spatial_candidates) const;
  [[nodiscard]] bool anyMatchingLayers(Rect box, const GeometryQueryFilter& filter) const;
  // Return the first spatial candidate that passes the compact metadata
  // filter and, when supplied, the caller's exact-shape predicate.  qbegin()
  // keeps the R-tree traversal lazy, so boolean callers do not materialize a
  // full candidate batch just to ask whether one match exists.
  [[nodiscard]] std::optional<ShapeId> queryFirst(Rect box, const GeometryQueryFilter& filter = {},
                                                   const ShapePredicate& predicate = {}) const;
  [[nodiscard]] bool any(Rect box, const GeometryQueryFilter& filter = {},
                         const ShapePredicate& predicate = {}) const;
  // Visits the same canonical candidates as query(), with their index bounds.
  // Returning false from the visitor stops the query. The visitor must not
  // re-enter this index while the directory is locked.
  [[nodiscard]] bool visitRecords(Rect box, const GeometryQueryFilter& filter, SpatialCancel cancel,
                                  const std::function<bool(const GeometrySpatialRecord&)>& visitor) const;
  [[nodiscard]] std::vector<ShapeId> query(DesignNetId net, Rect box) const;
  [[nodiscard]] std::vector<ShapeId> query(DesignWireId wire, Rect box) const;
  [[nodiscard]] std::vector<ShapeId> query(GeometryOwner owner, Rect box) const;

 private:
  struct Entry;
  struct LayerSpatialSlot;
  struct Directory;
  class CompiledFilter;

  [[nodiscard]] std::shared_lock<std::shared_mutex> readDirectory() const;
  template <class Visitor>
  bool visit(Rect box, const GeometryQueryFilter& filter, Visitor&& visitor) const;
  template <class Visitor>
  bool visitMatchingLayers(Rect box, const GeometryQueryFilter& filter, Visitor&& visitor) const;

  const DesignStore& _design;
  mutable std::shared_mutex _directory_mutex;
  mutable std::unique_ptr<Directory> _directory;
};

}  // namespace eccdb
