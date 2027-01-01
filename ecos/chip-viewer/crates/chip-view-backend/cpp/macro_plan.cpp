#include "chip-view-backend/src/macro_plan.rs.h"

#include <algorithm>
#include <array>
#include <boost/multiprecision/cpp_int.hpp>
#include <cmath>
#include <cstdint>
#include <limits>
#include <optional>
#include <stdexcept>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

namespace chip_view_backend {
namespace {

using Rect = std::array<int32_t, 4>;
using Items = rust::Slice<const MacroPlanItem>;
using Indices = std::vector<std::size_t>;
constexpr auto kMin = std::numeric_limits<int32_t>::min();
constexpr auto kMax = std::numeric_limits<int32_t>::max();
constexpr auto kSpan = int64_t{kMax} - kMin;

int32_t coordinate(int64_t value)
{
  return static_cast<int32_t>(std::clamp(value, int64_t{kMin}, int64_t{kMax}));
}

int64_t floor_half(int64_t value)
{
  return value / 2 - (value % 2 < 0);
}

bool inside(const Rect& rect, const Rect& bounds)
{
  return rect[0] >= bounds[0] && rect[1] >= bounds[1] && rect[2] <= bounds[2] && rect[3] <= bounds[3];
}

Rect envelope(Items items, const Indices& indices)
{
  auto bounds = items[indices.front()].rect;
  for (const auto index : indices) {
    const auto& rect = items[index].rect;
    bounds = {std::min(bounds[0], rect[0]), std::min(bounds[1], rect[1]),
              std::max(bounds[2], rect[2]), std::max(bounds[3], rect[3])};
  }
  return bounds;
}

std::optional<Rect> translate(const Rect& rect, int64_t dx, int64_t dy)
{
  if (dx < -kSpan || dx > kSpan || dy < -kSpan || dy > kSpan) return std::nullopt;
  const std::array<int64_t, 4> moved{rect[0] + dx, rect[1] + dy, rect[2] + dx, rect[3] + dy};
  if (std::ranges::any_of(moved, [](auto value) { return value < kMin || value > kMax; })) {
    return std::nullopt;
  }
  return Rect{coordinate(moved[0]), coordinate(moved[1]), coordinate(moved[2]), coordinate(moved[3])};
}

int64_t snapped_origin(int32_t value, int32_t origin, int64_t step)
{
  if (step <= 0) return value;
  const auto offset = int64_t{value} - origin;
  if (step > 2 * kSpan) return origin;
  auto quotient = offset / step;
  auto remainder = offset % step;
  if (remainder < 0) {
    --quotient;
    remainder += step;
  }
  if (2 * remainder >= step) ++quotient;
  return origin + quotient * step;
}

Rect snap_rect(const Rect& rect, const MacroGrid& grid)
{
  const auto x = snapped_origin(rect[0], grid.origin_x, grid.step_x);
  const auto y = snapped_origin(rect[1], grid.origin_y, grid.step_y);
  return {coordinate(x), coordinate(y), coordinate(x + int64_t{rect[2]} - rect[0]),
          coordinate(y + int64_t{rect[3]} - rect[1])};
}

void skip(MacroToolPlan& result, std::string reason, std::optional<std::size_t> item = std::nullopt)
{
  result.skipped.push_back({item.has_value(), item.value_or(0), rust::String(reason)});
}

void add_move(MacroToolPlan& result, Items items, std::size_t index, const Rect& rect)
{
  result.targets.push_back({index, rect, items[index].facing});
}

void translate_group(MacroToolPlan& result, Items items, int64_t dx, int64_t dy, const char* reason)
{
  for (std::size_t index = 0; index < items.size(); ++index) {
    const auto moved = translate(items[index].rect, dx, dy);
    if (!moved) {
      result.targets.clear();
      skip(result, reason);
      return;
    }
    add_move(result, items, index, *moved);
  }
}

bool y_axis(MacroEdge edge)
{
  return edge == MacroEdge::Top || edge == MacroEdge::Bottom;
}

bool high_edge(MacroEdge edge)
{
  return edge == MacroEdge::Top || edge == MacroEdge::Right;
}

bool fits_gap(const Rect& selection, const Rect& boundary, std::size_t axis, int64_t gap)
{
  const auto extra = (int64_t{boundary[axis + 2]} - boundary[axis])
                   - (int64_t{selection[axis + 2]} - selection[axis]);
  return extra >= 0 && gap <= extra / 2;
}

void boundary_plan(MacroToolPlan& result, const MacroToolInput& input, Items items, const Rect& group)
{
  const auto& bounds = input.use_die ? input.die : input.core;
  if (!bounds.present) {
    skip(result, input.use_die ? "die boundary is unavailable" : "core boundary is unavailable");
    return;
  }
  const auto axis = y_axis(input.edge) ? 1U : 0U;
  const auto high = high_edge(input.edge);
  const auto edge = axis + (high ? 2 : 0);
  const auto gap = std::max(input.gap_x, int64_t{0});
  const auto delta = [&](const Rect& rect) {
    return int64_t{bounds.rect[edge]} - rect[edge] + (high ? -gap : gap);
  };
  constexpr auto reason = "boundary position exceeds the supported coordinate range";
  if (input.per_item) {
    for (std::size_t index = 0; index < items.size(); ++index) {
      if (gap > kSpan) {
        skip(result, reason, index);
        continue;
      }
      const auto distance = delta(items[index].rect);
      const auto moved = translate(items[index].rect, axis == 0 ? distance : 0, axis == 1 ? distance : 0);
      if (moved) add_move(result, items, index, *moved);
      else skip(result, reason, index);
    }
  } else if (fits_gap(group, bounds.rect, axis, gap)) {
    const auto distance = delta(group);
    translate_group(result, items, axis == 0 ? distance : 0, axis == 1 ? distance : 0, reason);
  } else {
    skip(result, "selection does not fit inside the requested boundary");
  }
}

void center_plan(MacroToolPlan& result, const MacroToolInput& input, Items items, const Rect& group)
{
  if (!input.die.present || !input.core.present) {
    skip(result, !input.die.present ? "DIE boundary is unavailable" : "core boundary is unavailable");
    return;
  }
  const auto& die = input.die.rect;
  const auto dx = (int64_t{die[0]} + die[2] - group[0] - group[2]) / 2;
  const auto dy = (int64_t{die[1]} + die[3] - group[1] - group[3]) / 2;
  const auto centered = translate(group, dx, dy);
  if (!centered) {
    skip(result, "centered position exceeds the supported coordinate range");
  } else if (!inside(*centered, input.core.rect)) {
    skip(result, "centered selection does not fit inside the core");
  } else {
    translate_group(result, items, dx, dy, "centered position exceeds the supported coordinate range");
  }
}

void align_plan(MacroToolPlan& result, const MacroToolInput& input, Items items, const Indices& indices)
{
  if (indices.size() < 2) return;
  const auto reference = input.first_selected ? items[indices.front()].rect : envelope(items, indices);
  const auto axis = input.use_y ? 1U : 0U;
  const auto end = axis + 2;
  for (const auto index : indices) {
    auto rect = items[index].rect;
    const auto extent = int64_t{rect[end]} - rect[axis];
    switch (input.align_edge) {
      case MacroAlignEdge::Min:
        rect[axis] = reference[axis];
        break;
      case MacroAlignEdge::Center:
        rect[axis] = coordinate(floor_half(int64_t{reference[axis]} + reference[end] - extent));
        break;
      case MacroAlignEdge::Max:
        rect[axis] = coordinate(int64_t{reference[end]} - extent);
        break;
    }
    rect[end] = coordinate(rect[axis] + std::min(extent, int64_t{kMax}));
    if (input.core.present && !inside(rect, input.core.rect)) {
      skip(result, "aligned position leaves the core", index);
    } else {
      add_move(result, items, index, rect);
    }
  }
}

void corner_plan(MacroToolPlan& result, const MacroToolInput& input, Items items, const Indices& indices)
{
  if (indices.empty()) return;
  if (!input.core.present) {
    skip(result, "core boundary is unavailable");
    return;
  }
  const auto group = envelope(items, indices);
  const auto& core = input.core.rect;
  const auto gap_x = std::max(input.gap_x, int64_t{0});
  const auto gap_y = std::max(input.gap_y, int64_t{0});
  if (!fits_gap(group, core, 0, gap_x) || !fits_gap(group, core, 1, gap_y)) {
    skip(result, "selection and corner spacing do not fit inside the core");
    return;
  }
  const auto dx = input.right_corner ? int64_t{core[2]} - group[2] - gap_x
                              : int64_t{core[0]} - group[0] + gap_x;
  const auto dy = high_edge(input.edge) ? int64_t{core[3]} - group[3] - gap_y
                                        : int64_t{core[1]} - group[1] + gap_y;
  // The original corner tool calculates the envelope from operable items but
  // applies the translation to the entire selection.
  translate_group(result, items, dx, dy, "corner position exceeds the supported coordinate range");
}

int64_t extent(const Rect& rect, std::size_t axis)
{
  return int64_t{rect[axis + 2]} - rect[axis];
}

int64_t center2(const Rect& rect, std::size_t axis)
{
  return int64_t{rect[axis]} + rect[axis + 2];
}

Rect with_low(Rect rect, std::size_t axis, int64_t low)
{
  const auto length = coordinate(extent(rect, axis));
  rect[axis] = coordinate(low);
  rect[axis + 2] = coordinate(int64_t{rect[axis]} + length);
  return rect;
}

int64_t gap_size(int64_t gap)
{
  // Greater separations cannot fit between any two DBU coordinates.
  return std::clamp(gap, int64_t{0}, kSpan + 1);
}

void space_from_center(MacroToolPlan& result, const MacroToolInput& input, Items items, Indices indices)
{
  const auto& target = input.use_die ? input.die : input.core;
  if (indices.size() != 2 || items.size() != 2) {
    skip(result, "space from center requires exactly two placed macros");
    return;
  }
  const auto axis = input.use_y ? 1U : 0U;
  const auto center = floor_half(center2(target.rect, axis));
  const auto gap = gap_size(input.gap_x);
  if (center2(items[indices[1]].rect, axis) < center2(items[indices[0]].rect, axis)) {
    std::swap(indices[0], indices[1]);
  }
  const auto low = indices[0];
  const auto high = indices[1];
  add_move(result, items, low, with_low(items[low].rect, axis, center - gap - extent(items[low].rect, axis)));
  add_move(result, items, high, with_low(items[high].rect, axis, center + gap));
}

void distribute(MacroToolPlan& result, const MacroToolInput& input, Items items, Indices indices)
{
  if (indices.size() < 3) return;
  const auto axis = input.use_y ? 1U : 0U;
  std::stable_sort(indices.begin(), indices.end(), [&](auto a, auto b) {
    return items[a].rect[axis] < items[b].rect[axis];
  });
  const auto start = items[indices.front()].rect[axis];
  auto free_space = int64_t{items[indices.back()].rect[axis + 2]} - start;
  auto gap = gap_size(input.gap_x);
  if (!input.fixed_gap) {
    for (const auto index : indices) {
      free_space -= extent(items[index].rect, axis);
      if (free_space < 0) {
        skip(result, "macros overlap; distribution needs a positive span");
        return;
      }
    }
    gap = free_space / static_cast<int64_t>(indices.size() - 1);
  }
  auto cursor = int64_t{start};
  for (const auto index : indices) {
    const auto& source = items[index].rect;
    const auto rect = with_low(source, axis, cursor);
    if (input.core.present && !inside(rect, input.core.rect)) {
      skip(result, "distributed position leaves the core", index);
    } else {
      add_move(result, items, index, rect);
    }
    cursor = std::min(int64_t{kMax}, cursor + extent(source, axis) + gap);
  }
}

using Point = std::array<int64_t, 2>;
using Basis = std::array<Point, 2>;

Point transform(MacroTurn turn, Point point)
{
  const auto [x, y] = point;
  switch (turn) {
    case MacroTurn::CounterClockwise: return {-y, x};
    case MacroTurn::Clockwise: return {y, -x};
    case MacroTurn::HalfTurn: return {-x, -y};
    case MacroTurn::FlipHorizontal: return {-x, y};
    case MacroTurn::FlipVertical: return {x, -y};
  }
  throw std::logic_error("unknown macro transform");
}

constexpr std::array kBases{
    Basis{Point{1, 0}, Point{0, 1}}, Basis{Point{0, 1}, Point{-1, 0}},
    Basis{Point{-1, 0}, Point{0, -1}}, Basis{Point{0, -1}, Point{1, 0}},
    Basis{Point{-1, 0}, Point{0, 1}}, Basis{Point{1, 0}, Point{0, -1}},
    Basis{Point{0, 1}, Point{1, 0}}, Basis{Point{0, -1}, Point{-1, 0}},
};

bool allowed(MacroFacing facing, const MacroPlanItem& item)
{
  const auto [x, y, r90] = std::tuple{item.symmetry_x, item.symmetry_y, item.symmetry_r90};
  switch (facing) {
    case MacroFacing::R0: return true;
    case MacroFacing::R90:
    case MacroFacing::R270: return r90;
    case MacroFacing::R180: return r90 || (x && y);
    case MacroFacing::Mx: return x || (r90 && y);
    case MacroFacing::My: return y || (r90 && x);
    case MacroFacing::Mx90:
    case MacroFacing::My90: return r90 && (x || y);
  }
  return false;
}

Rect around(Point center, Point dimensions)
{
  const auto x = floor_half(center[0] - dimensions[0]);
  const auto y = floor_half(center[1] - dimensions[1]);
  return {coordinate(x), coordinate(y), coordinate(x + dimensions[0]), coordinate(y + dimensions[1])};
}

void transform_plan(MacroToolPlan& result, const MacroToolInput& input, Items items, const Indices& indices)
{
  if (indices.empty()) return;
  const auto group = envelope(items, indices);
  const Point pivot{center2(group, 0), center2(group, 1)};
  for (const auto index : indices) {
    const auto& item = items[index];
    const auto& basis = kBases.at(static_cast<std::size_t>(item.facing));
    const Basis next{transform(input.turn, basis[0]), transform(input.turn, basis[1])};
    const auto facing = static_cast<MacroFacing>(std::ranges::find(kBases, next) - kBases.begin());
    if (!allowed(facing, item)) {
      constexpr std::array descriptions{
          "rotate counter-clockwise", "rotate clockwise", "rotate 180°",
          "flip horizontally", "flip vertically",
      };
      skip(result, "master symmetry forbids " + std::string(descriptions.at(static_cast<std::size_t>(input.turn))), index);
      continue;
    }
    auto center = Point{center2(item.rect, 0), center2(item.rect, 1)};
    if (input.keep_relative && indices.size() > 1) {
      center = transform(input.turn, {center[0] - pivot[0], center[1] - pivot[1]});
      center[0] += pivot[0];
      center[1] += pivot[1];
    }
    Point dimensions{extent(item.rect, 0), extent(item.rect, 1)};
    if ((basis[0][0] == 0) != (next[0][0] == 0)) std::swap(dimensions[0], dimensions[1]);
    result.targets.push_back({index, around(center, dimensions), facing});
  }
}

void swap_plan(MacroToolPlan& result, Items items, const Indices& indices)
{
  if (indices.size() != 2 || items.size() != 2) {
    skip(result, "swap requires exactly two placed macros");
    return;
  }
  for (const auto index : indices) {
    const auto& source = items[index].rect;
    const auto& other = items[1 - index].rect;
    add_move(result, items, index, around({center2(other, 0), center2(other, 1)},
                                        {extent(source, 0), extent(source, 1)}));
  }
}

void pack_plan(MacroToolPlan& result, const MacroToolInput& input, Items items, Indices indices)
{
  if (indices.size() < 2) return;
  const auto axis = y_axis(input.edge) ? 1U : 0U;
  const auto high = high_edge(input.edge);
  const auto edge = axis + (high ? 2 : 0);
  std::stable_sort(indices.begin(), indices.end(), [&](auto a, auto b) {
    return high ? items[a].rect[edge] > items[b].rect[edge] : items[a].rect[edge] < items[b].rect[edge];
  });
  auto cursor = int64_t{items[indices.front()].rect[edge]};
  const auto gap = gap_size(input.gap_x);
  for (const auto index : indices) {
    const auto& rect = items[index].rect;
    const auto length = extent(rect, axis);
    const auto low = high ? cursor - length : cursor;
    add_move(result, items, index, with_low(rect, axis, low));
    cursor = high ? std::max(int64_t{kMin} - kSpan, low - gap)
                  : std::min(int64_t{kMax}, low + length + gap);
  }
}

Rect clamp_into(Rect rect, const Rect& core)
{
  for (std::size_t axis = 0; axis < 2; ++axis) {
    int64_t delta = 0;
    if (rect[axis + 2] > core[axis + 2]) delta = int64_t{core[axis + 2]} - rect[axis + 2];
    else if (rect[axis] < core[axis]) delta = int64_t{core[axis]} - rect[axis];
    rect[axis] = coordinate(rect[axis] + delta);
    rect[axis + 2] = coordinate(rect[axis + 2] + delta);
  }
  return rect;
}

bool conflict(const Rect& a, const Rect& b, int64_t gap)
{
  return a[0] < coordinate(b[2] + gap) && b[0] < coordinate(a[2] + gap)
      && a[1] < coordinate(b[3] + gap) && b[1] < coordinate(a[3] + gap);
}

void refine_plan(MacroToolPlan& result, const MacroToolInput& input, Items items, Indices indices)
{
  const auto& core = input.core.rect;
  if (indices.size() < 2) return;
  std::stable_sort(indices.begin(), indices.end(), [&](auto a, auto b) {
    const auto& first = items[a].rect;
    const auto& second = items[b].rect;
    return std::tie(first[1], first[0]) < std::tie(second[1], second[0]);
  });
  std::vector<Rect> resolved;
  resolved.reserve(indices.size());
  const auto gap = gap_size(input.gap_x);
  const auto clear = [&](const Rect& rect) {
    return std::ranges::none_of(resolved, [&](const Rect& other) {
      return conflict(rect, other, std::min(gap, int64_t{kMax}));
    });
  };
  for (const auto index : indices) {
    const auto& source = items[index].rect;
    auto base = clamp_into(source, core);
    if (!clear(base)) {
      std::optional<Rect> best;
      using Distance = boost::multiprecision::uint128_t;
      Distance best_distance{};
      const auto consider = [&](std::size_t axis, int64_t low, int64_t length) {
        auto candidate = base;
        candidate[axis] = coordinate(low);
        candidate[axis + 2] = coordinate(low + length);
        if (!inside(candidate, core) || !clear(candidate)) return;
        const auto dx = Distance(std::abs(center2(candidate, 0) - center2(source, 0)));
        const auto dy = Distance(std::abs(center2(candidate, 1) - center2(source, 1)));
        const Distance distance = dx * dx + dy * dy;
        if (!best || distance < best_distance) {
          best = candidate;
          best_distance = distance;
        }
      };
      for (const auto& other : resolved) {
        for (std::size_t axis = 0; axis < 2; ++axis) {
          const auto length = coordinate(extent(base, axis));
          consider(axis, other[axis + 2] + gap, length);
          consider(axis, other[axis] - gap - length, length);
        }
      }
      if (!best) {
        skip(result, "no legal position found during refinement", index);
        continue;
      }
      base = *best;
    }
    resolved.push_back(base);
    add_move(result, items, index, base);
  }
}

void array_plan(MacroToolPlan& result, const MacroToolInput& input, Items items, Indices indices)
{
  const auto rows = input.rows;
  const auto columns = input.columns;
  const auto limit = std::numeric_limits<std::size_t>::max();
  const auto capacity = rows > limit / columns ? limit : rows * columns;
  if (indices.size() < capacity) {
    skip(result, "array requires " + std::to_string(capacity) + " selected macros; found "
                     + std::to_string(indices.size()));
    return;
  }
  for (auto i = capacity; i < indices.size(); ++i) {
    skip(result, "not used because the array is already full", indices[i]);
  }
  indices.resize(capacity);
  const auto bounds = envelope(items, indices);
  std::vector<int64_t> widths(columns);
  std::vector<int64_t> heights(rows);
  for (std::size_t i = 0; i < capacity; ++i) {
    const auto& rect = items[indices[i]].rect;
    widths[i % columns] = std::max(widths[i % columns], extent(rect, 0));
    heights[i / columns] = std::max(heights[i / columns], extent(rect, 1));
  }
  const auto positions = [](std::vector<int64_t>& sizes, int64_t origin, int64_t gap) {
    for (auto& size : sizes) {
      const auto next = std::min(int64_t{kMax}, origin + size + gap);
      size = origin;
      origin = next;
    }
  };
  positions(widths, bounds[0], gap_size(input.gap_x));
  positions(heights, bounds[1], gap_size(input.gap_y));
  for (std::size_t i = 0; i < capacity; ++i) {
    const auto index = indices[i];
    const auto& rect = items[index].rect;
    const auto x = widths[i % columns];
    const auto y = heights[i / columns];
    add_move(result, items, index, {coordinate(x), coordinate(y),
                                  coordinate(x + extent(rect, 0)), coordinate(y + extent(rect, 1))});
  }
}

}  // namespace

rust::Vec<MacroDragRect> macro_staging_slots(const Rect& die, rust::Slice<const MacroStageSize> items)
{
  constexpr int64_t gap_fraction = 10;
  int64_t largest = 0;
  for (const auto& item : items) largest = std::max({largest, item.width, item.height});
  const auto gap = coordinate(largest / gap_fraction);
  rust::Vec<MacroDragRect> slots;
  slots.reserve(items.size());
  auto right = die[0];
  for (const auto& item : items) {
    const auto width = coordinate(item.quarter_turned ? item.height : item.width);
    const auto height = coordinate(item.quarter_turned ? item.width : item.height);
    const auto left = coordinate(int64_t{right} - width);
    slots.push_back({{left, die[1], right, coordinate(int64_t{die[1]} + height)}});
    right = coordinate(int64_t{left} - gap);
  }
  return slots;
}

MacroBounds macro_saved_rect(int32_t x, int32_t y, int64_t width, int64_t height)
{
  if (width <= 0 || height <= 0 || width > int64_t{kMax} - x || height > int64_t{kMax} - y) return {};
  return {true, {x, y, coordinate(x + width), coordinate(y + height)}};
}

MacroDragRect stdcell_staging_rect(const Rect& die, int64_t area)
{
  constexpr int64_t max_fraction = 5;
  const auto max_side = std::max(int64_t{1}, std::min(extent(die, 0), extent(die, 1)) / max_fraction);
  const auto side = static_cast<int64_t>(std::ceil(std::sqrt(static_cast<double>(std::max(area, int64_t{1})))));
  const auto length = std::min(side, max_side);
  return {{die[2], die[1], coordinate(int64_t{die[2]} + length), coordinate(int64_t{die[1]} + length)}};
}

MacroDragPreview preview_macro_drag(rust::Slice<const MacroDragRect> items,
                                    const MacroBounds& group, const MacroBounds& core,
                                    const MacroGrid& grid, int32_t dx, int32_t dy, bool contains_staged)
{
  auto offset_x = int64_t{dx};
  auto offset_y = int64_t{dy};
  if (group.present) {
    const auto positioned = translate(group.rect, offset_x, offset_y);
    if (!positioned) return {MacroDragState::CoordinateOverflow, {}};
    const auto snapped = snap_rect(*positioned, grid);
    offset_x += int64_t{snapped[0]} - (*positioned)[0];
    offset_y += int64_t{snapped[1]} - (*positioned)[1];
    if (core.present && !contains_staged) {
      const auto moved = translate(group.rect, offset_x, offset_y);
      if (!moved) return {MacroDragState::CoordinateOverflow, {}};
      const auto clamped = clamp_into(*moved, core.rect);
      offset_x += int64_t{clamped[0]} - (*moved)[0];
      offset_y += int64_t{clamped[1]} - (*moved)[1];
    }
  }
  MacroDragPreview result{core.present ? MacroDragState::Valid : MacroDragState::OutsideCore, {}};
  result.rects.reserve(items.size());
  for (const auto& item : items) {
    const auto rect = translate(item.rect, offset_x, offset_y);
    if (!rect) return {MacroDragState::CoordinateOverflow, {}};
    result.rects.push_back({*rect});
    if (core.present && !inside(*rect, core.rect)) result.state = MacroDragState::OutsideCore;
  }
  return result;
}

MacroToolPlan plan_macro_tool(const MacroToolInput& input, Items items)
{
  MacroToolPlan result;
  if (input.kind == MacroPlanKind::Array && (input.rows == 0 || input.columns == 0)) {
    skip(result, "array rows and columns must be greater than zero");
    return result;
  }
  if (input.kind == MacroPlanKind::Refine && !input.core.present) {
    skip(result, "core boundary is unavailable");
    return result;
  }
  if (input.kind == MacroPlanKind::SpaceFromCenter && !(input.use_die ? input.die : input.core).present) {
    skip(result, input.use_die ? "die boundary is unavailable" : "core boundary is unavailable");
    return result;
  }
  if (items.empty() && (input.kind == MacroPlanKind::Shift || input.kind == MacroPlanKind::Boundary
                        || input.kind == MacroPlanKind::CenterOnDie)) return result;

  if (input.kind == MacroPlanKind::Shift) {
    const auto magnitude = std::max(input.gap_x, int64_t{0});
    const auto distance = high_edge(input.edge) ? magnitude : -magnitude;
    translate_group(result, items, y_axis(input.edge) ? 0 : distance, y_axis(input.edge) ? distance : 0,
                    "shift exceeds the supported coordinate range");
  } else {
    Indices indices;
    indices.reserve(items.size());
    const auto filter = input.kind != MacroPlanKind::Boundary && input.kind != MacroPlanKind::CenterOnDie
                        && input.kind != MacroPlanKind::Transform;
    for (std::size_t index = 0; index < items.size(); ++index) {
      const auto& item = items[index];
      if (filter && item.staged && input.core.present && !inside(item.rect, input.core.rect)) {
        skip(result, "unplaced; drag it into the core first", index);
      } else {
        indices.push_back(index);
      }
    }
    switch (input.kind) {
      case MacroPlanKind::Boundary:
        boundary_plan(result, input, items, envelope(items, indices));
        break;
      case MacroPlanKind::CenterOnDie:
        center_plan(result, input, items, envelope(items, indices));
        break;
      case MacroPlanKind::Align:
        align_plan(result, input, items, indices);
        break;
      case MacroPlanKind::AlignCorner:
        corner_plan(result, input, items, indices);
        break;
      case MacroPlanKind::SpaceFromCenter:
        space_from_center(result, input, items, std::move(indices));
        break;
      case MacroPlanKind::Distribute:
        distribute(result, input, items, std::move(indices));
        break;
      case MacroPlanKind::Transform:
        transform_plan(result, input, items, indices);
        break;
      case MacroPlanKind::Swap:
        swap_plan(result, items, indices);
        break;
      case MacroPlanKind::Pack:
        pack_plan(result, input, items, std::move(indices));
        break;
      case MacroPlanKind::Refine:
        refine_plan(result, input, items, std::move(indices));
        break;
      case MacroPlanKind::Array:
        array_plan(result, input, items, std::move(indices));
        break;
      case MacroPlanKind::Shift:
        break;
    }
  }
  for (auto& target : result.targets) target.rect = snap_rect(target.rect, input.grid);
  return result;
}

}  // namespace chip_view_backend
