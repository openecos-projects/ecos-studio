// SPDX-License-Identifier: MulanPSL-2.0
// Copyright (c) 2023-2025 Peng Cheng Laboratory; Copyright (c) 2023-2025 Institute of Computing Technology, Chinese Academy of Sciences; Copyright (c) 2023-2025 Beijing Institute of Open Source Chip

#pragma once

#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <vector>

#include "context/DatabaseContext.h"
#include "DesignGeometrySpatialIndex.h"

namespace chip_view_backend::geometry {

using eccdb::DatabaseContext;
using eccdb::GeometryQueryFilter;
using eccdb::Point;
using eccdb::Rect;
using eccdb::ShapeHandle;
using eccdb::SpatialCancel;

// Copy of the optional DEF route fields.  Keeping this separate from the
// canonical storage component makes every payload batch safe to retain after
// the database is edited.
struct GeometryShapeRef
{
  uint64_t id = UINT64_MAX;
  uint8_t kind = 0;
  uint8_t owner_domain = 0;
  uint64_t owner = UINT64_MAX;
  uint64_t net = UINT64_MAX;
  uint64_t wire = UINT64_MAX;
  uint64_t layer = UINT64_MAX;
  Rect bounds{};
  uint32_t flags = 0;
  uint32_t source_path = UINT32_MAX;
};

struct GeometryPayloadRouteAttributes
{
  int32_t width = 0;
  uint32_t mask = 0;
  std::string taper_rule;
  std::string shape;
  int32_t style = 0;
};

struct GeometryPayloadSegment
{
  uint32_t header_index = UINT32_MAX;
  Point p0;
  Point p1;
  int32_t width = 0;
  // Resolved along-centerline cap distances. These already account for
  // SHAPE truncation, endpoint extensions, direction, and default width.
  double begin_cap = 0.0;
  double end_cap = 0.0;
  uint32_t begin_flags = 0;
  uint32_t end_flags = 0;
  int32_t begin_extension = 0;
  int32_t end_extension = 0;
  uint32_t mask = 0;
  int32_t style = 0;
  std::optional<GeometryPayloadRouteAttributes> attributes;
};

struct GeometryPayloadRectangle
{
  uint32_t header_index = UINT32_MAX;
  uint64_t layer = UINT64_MAX;
  Rect rectangle;
  uint64_t via_layer = UINT64_MAX;
  uint32_t flags = 0;
  uint32_t mask = 0;
  int32_t spacing = 0;
  int32_t design_rule_width = 0;
  std::optional<GeometryPayloadRouteAttributes> route_attributes;
};

struct GeometryPayloadPolygon
{
  uint32_t header_index = UINT32_MAX;
  uint64_t layer = UINT64_MAX;
  uint32_t point_offset = 0;
  uint32_t point_count = 0;
  uint32_t flags = 0;
  uint32_t mask = 0;
  int32_t spacing = 0;
  int32_t design_rule_width = 0;
  std::optional<GeometryPayloadRouteAttributes> route_attributes;
};

struct GeometryPayloadPoint
{
  uint32_t header_index = UINT32_MAX;
  uint64_t layer = UINT64_MAX;
  Point point;
  uint32_t flags = 0;
  int32_t extension = 0;
  uint32_t mask = 0;
  int32_t style = 0;
  std::optional<GeometryPayloadRouteAttributes> attributes;
};

struct GeometryPayloadVia
{
  uint32_t header_index = UINT32_MAX;
  Point origin;
  uint64_t tech_via = UINT64_MAX;
  uint64_t design_via = UINT64_MAX;
  uint8_t orientation = 0;
  uint32_t flags = 0;
  uint32_t top_mask = 0;
  uint32_t cut_mask = 0;
  uint32_t bottom_mask = 0;
  uint32_t rows = 1;
  uint32_t columns = 1;
  int32_t step_x = 0;
  int32_t step_y = 0;
  uint64_t exit_layer = UINT64_MAX;
  std::optional<GeometryPayloadRouteAttributes> route_attributes;
};

// A detached exact-geometry snapshot.  `headers` owns the common metadata;
// each primitive stores the index of the header it was expanded from.  VIA
// templates may expand into several rectangle/polygon entries on distinct
// physical layers, while retaining one logical VIA placement record.
struct GeometryPayloadBatch
{
  std::vector<GeometryShapeRef> headers;
  std::vector<GeometryPayloadSegment> segments;
  std::vector<GeometryPayloadRectangle> rectangles;
  std::vector<GeometryPayloadPolygon> polygons;
  std::vector<Point> polygon_points;
  std::vector<GeometryPayloadPoint> points;
  std::vector<GeometryPayloadVia> vias;
  uint64_t geometry_epoch = 0;
};

class GeometryProjection
{
 public:
  GeometryProjection(DatabaseContext& context, const eccdb::DesignGeometrySpatialIndex& index) noexcept
      : _context(&context), _index(&index) {}

  [[nodiscard]] GeometryShapeRef shapeRef(ShapeHandle id) const;

  [[nodiscard]] GeometryPayloadBatch fetchShapes(std::span<const uint64_t> ids) const;
  [[nodiscard]] GeometryPayloadBatch queryGeometry(Rect box, const GeometryQueryFilter& filter = {}) const;
  // Expands ordered viewport candidates from the current geometry epoch.
  [[nodiscard]] std::optional<GeometryPayloadBatch> fetchViewportShapes(
      std::span<const ShapeHandle> ids, const GeometryQueryFilter& filter, SpatialCancel cancel) const;
  // An empty optional means the query was cancelled or the candidate limit
  // was exceeded. An engaged result always represents the full viewport.
  [[nodiscard]] std::optional<GeometryPayloadBatch> queryGeometryLimited(
      Rect box, const GeometryQueryFilter& filter, std::size_t candidate_limit, SpatialCancel cancel) const;
  // Reports the candidate count before payload filtering on a successful query.
  [[nodiscard]] std::optional<GeometryPayloadBatch> queryGeometryLimited(
      Rect box, const GeometryQueryFilter& filter, std::size_t candidate_limit, SpatialCancel cancel,
      std::size_t& candidate_count) const;

 private:
  DatabaseContext* _context;
  const eccdb::DesignGeometrySpatialIndex* _index;
};

[[nodiscard]] std::optional<uint64_t> hitTestGeometry(const GeometryPayloadBatch& batch, Point point,
                                                      int32_t tolerance,
                                                      std::span<const uint64_t> layer_order = {});
[[nodiscard]] std::vector<uint64_t> intersectGeometry(const GeometryPayloadBatch& batch, Rect box);

}  // namespace chip_view_backend::geometry
