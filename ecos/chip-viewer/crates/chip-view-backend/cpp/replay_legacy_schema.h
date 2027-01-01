#pragma once

#include <cstdint>

namespace chip_view_backend::legacy_replay {

// Frozen little-endian ecgeom v1 layout. These records are compatibility input,
// not the native ECCDB storage model or the renderer's live shape table.
struct Header
{
  uint64_t magic;
  uint32_t schema_version, header_size;
  uint16_t file_kind, flags;
  uint32_t record_size;
  uint64_t record_count, payload_size, reserved0, reserved1;
};
struct Rect
{
  int32_t lx, ly, hx, hy;
};
struct Shape
{
  uint64_t id;
  uint32_t version;
  uint16_t layer;
  uint8_t kind, state;
  uint16_t flags, padding0;
  uint32_t owner_index;
  uint64_t payload_offset;
  uint32_t payload_size, style;
  Rect bounds;
};
struct Owner
{
  uint8_t type, reserved0;
  uint16_t flags;
  uint32_t padding0;
  uint64_t id;
  uint32_t path0, path1, path2, path3, name_id, padding1;
};
struct Name
{
  uint8_t type, reserved0;
  uint16_t flags;
  uint32_t padding0;
  uint64_t id, offset;
  uint32_t size, reserved1;
};
struct Meta
{
  uint64_t shapes, owners, payload, names, name_bytes, next_shape_id, reserved0, reserved1;
};
struct Line
{
  int32_t begin_x, begin_y, end_x, end_y, width;
  uint32_t flags;
};
static_assert(sizeof(Header) == 56 && sizeof(Shape) == 56 && sizeof(Owner) == 40);
static_assert(sizeof(Name) == 32 && sizeof(Meta) == 64 && sizeof(Line) == 24);

}  // namespace chip_view_backend::legacy_replay
