#pragma once

#include <array>

#include "rust/cxx.h"

namespace chip_view_backend {

struct MacroBounds;
struct MacroDragPreview;
struct MacroDragRect;
struct MacroGrid;
struct MacroPlanItem;
struct MacroStageSize;
struct MacroToolInput;
struct MacroToolPlan;

rust::Vec<MacroDragRect> macro_staging_slots(const std::array<int32_t, 4>& die,
                                             rust::Slice<const MacroStageSize> items);
MacroBounds macro_saved_rect(int32_t x, int32_t y, int64_t width, int64_t height);
MacroDragRect stdcell_staging_rect(const std::array<int32_t, 4>& die, int64_t area);
MacroDragPreview preview_macro_drag(rust::Slice<const MacroDragRect> items,
                                    const MacroBounds& group, const MacroBounds& core,
                                    const MacroGrid& grid, int32_t dx, int32_t dy, bool contains_staged);

MacroToolPlan plan_macro_tool(const MacroToolInput& input, rust::Slice<const MacroPlanItem> items);

}  // namespace chip_view_backend
