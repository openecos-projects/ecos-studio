#include "chip_view_backend.h"
#include "ThumbnailRenderer.h"
#include "chip-view-backend/src/bridge.rs.h"
#include "bus_catalog.h"
#include "bus_search.h"
#include "def_floorplan_projection.h"
#include "floorplan_projection.h"
#include "overview_disk_cache.h"
#include "replay_scene.h"
#include "pin_projection.h"
#include "viewport_query_cache.h"

#include <algorithm>
#include <cmath>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <future>
#include <limits>
#include <map>
#include <mutex>
#include <memory>
#include <numeric>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <thread>
#include <tuple>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <variant>
#include <vector>

#include "binary/v3/BinaryV3Archive.h"
#include "binary/v3/BinaryV3Reader.h"
#include "binary/v3/ChunkData.h"
#include "binary/v3/Projection.h"
#include "ReplayCapture.h"
#include "database/Database.h"
#include "design/DesignStore.h"
#include "design/DesignIds.h"
#include "design/DesignTypes.h"
#include "design/Orientation.h"
#include "design/routing/component/ShapeHandle.h"
#include "routing/RoutingService.h"
#include "DesignGeometrySpatialIndex.h"
#include "design/netlist/storage/DesignInstanceSpatialIndex.h"
#include "design/netlist/model/NetlistComponents.h"
#include "geometry_projection.h"
#include "route_contacts.h"
#include "geometry/PhysicalDesignService.h"
#include "instance/InstanceService.h"
#include "design/floorplan/model/FloorplanComponents.h"
#include "design/netlist/model/NetlistComponents.h"
#include "library/LibraryStore.h"
#include "library/cell_master/model/CellMasterComponents.h"
#include "session/ClockTreePack.h"
#include "tech/TechStore.h"
#include "tech/TechRuleRelations.h"
#include "tech/cut_layer/model/CutRuleComponents.h"
#include "tech/routing_layer/model/RoutingRuleComponents.h"
#include "tech/via_master/model/ViaMasterComponents.h"

namespace chip_view_backend {

namespace {

enum class ViewerDrawingCategory : uint8_t
{
  kInstanceMacro = 0,
  kInstanceStdCell = 1,
  kInstanceFiller = 2,
  kHalo = 3,
  kNetSignal = 4,
  kNetClock = 5,
  kNetOther = 6,
  kVias = 7,
  kIoPins = 8,
  kPlacement = 9,
  kTracks = 10,
  kObstructions = 12,
  kBoundaries = 13,
  kFill = 14,
  kRegions = 15,
  kPdnPower = 16,
  kPdnGround = 17,
  kUncategorized = 31,
};

constexpr uint8_t category_value(ViewerDrawingCategory category) noexcept
{
  return static_cast<uint8_t>(category);
}

bool block_master(const eccdb::LibraryCellMaster& master)
{
  using enum eccdb::LibraryCellMasterType;
  return master.type == kBlock || master.type == kBlockBlackbox || master.type == kBlockSoft;
}

bool has_filler_name(std::string name)
{
  std::transform(name.begin(), name.end(), name.begin(), [](unsigned char value) {
    return static_cast<char>(std::tolower(value));
  });
  return name.find("fill") != std::string::npos || name.find("decap") != std::string::npos
         || name.find("tapcell") != std::string::npos || name.find("welltap") != std::string::npos
         || name.find("tapvpwr") != std::string::npos || name.find("tapvgnd") != std::string::npos
         || name.find("endcap") != std::string::npos || name.starts_with("tap_")
         || (name.starts_with("tap") && name.find('_') != std::string::npos) || name.ends_with("_tap")
         || name.find("__tap") != std::string::npos || name.starts_with("phy_")
         || name.starts_with("filler");
}

uint8_t instance_category(eccdb::DesignInstanceId instance_id, const eccdb::DatabaseContext& context)
{
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto& instance = netlist.instance(instance_id);
  if (has_filler_name(instance.name)) return category_value(ViewerDrawingCategory::kInstanceFiller);
  const auto* library = context.library();
  if (library == nullptr || !library->cellMasterStorage().contains(instance.master)) {
    return category_value(ViewerDrawingCategory::kInstanceStdCell);
  }
  using enum eccdb::LibraryCellMasterType;
  const auto& master = library->cellMasterStorage().cellMaster(instance.master);
  if (has_filler_name(master.name) || master.core_filler || master.pad_filler
      || master.type == kCoreSpacer || master.type == kPadSpacer || master.type == kCoreWelltap
      || (master.type >= kEndcap && master.type <= kEndcapBottomRight)) {
    return category_value(ViewerDrawingCategory::kInstanceFiller);
  }
  if (block_master(master)) return category_value(ViewerDrawingCategory::kInstanceMacro);
  return category_value(ViewerDrawingCategory::kInstanceStdCell);
}

uint64_t instance_projection_id(uint64_t instance_id, bool halo = false)
{
  constexpr uint64_t kIdPayloadMask = (uint64_t{1} << 60) - 1;
  const uint64_t tag = halo ? (uint64_t{3} << 60) : (uint64_t{2} << 60);
  return tag | (instance_id & kIdPayloadMask);
}

uint64_t squared_distance_to_bounds(eccdb::Rect shape, int32_t x, int32_t y)
{
  const auto lx = std::min(shape.ll_x, shape.ur_x);
  const auto hx = std::max(shape.ll_x, shape.ur_x);
  const auto ly = std::min(shape.ll_y, shape.ur_y);
  const auto hy = std::max(shape.ll_y, shape.ur_y);
  const auto dx = x < lx ? int64_t{lx} - x : x > hx ? int64_t{x} - hx : int64_t{0};
  const auto dy = y < ly ? int64_t{ly} - y : y > hy ? int64_t{y} - hy : int64_t{0};
  const auto square = [](int64_t value) {
    const auto magnitude = static_cast<uint64_t>(value < 0 ? -value : value);
    return magnitude * magnitude;
  };
  const auto x_squared = square(dx);
  const auto y_squared = square(dy);
  return x_squared > UINT64_MAX - y_squared ? UINT64_MAX : x_squared + y_squared;
}

// Die and core are drawn as outlines. Their bounding boxes would win every
// interior hover at distance zero because logical layer 0 wins ties.
uint64_t hover_distance_squared(const ShapeRef& shape, const eccdb::DesignStore& design, int32_t x, int32_t y)
{
  if (shape.kind != static_cast<uint8_t>(eccdb::GeometryShapeKind::kBoundary)) {
    return squared_distance_to_bounds({shape.ll_x, shape.ll_y, shape.ur_x, shape.ur_y}, x, y);
  }
  const auto points = shape.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignDieArea)
                          ? design.globalStorage().dieBoundary()
                          : design.floorplanStorage().coreBoundary();
  const auto edge = [&](eccdb::Point a, eccdb::Point b) {
    return squared_distance_to_bounds({a.x, a.y, b.x, b.y}, x, y);
  };
  if (points.size() == 2) {
    const auto a = points.front();
    const auto b = points.back();
    const eccdb::Point c{a.x, b.y}, d{b.x, a.y};
    return std::min({edge(a, c), edge(c, b), edge(b, d), edge(d, a)});
  }
  // ECCDB validates orthogonal outlines, including concave die polygons.
  uint64_t distance = UINT64_MAX;
  for (std::size_t i = 0; i < points.size(); ++i) {
    distance = std::min(distance, edge(i == 0 ? points.back() : points[i - 1], points[i]));
  }
  return distance;
}

uint64_t row_projection_id(uint64_t row_id)
{
  constexpr uint64_t kIdPayloadMask = (uint64_t{1} << 60) - 1;
  return (uint64_t{4} << 60) | (row_id & kIdPayloadMask);
}

constexpr uint64_t kPinTag = uint64_t{5} << 60;
constexpr uint64_t kObstructionTag = uint64_t{6} << 60;
constexpr uint64_t kProjectionPayloadMask = (uint64_t{1} << 60) - 1;
constexpr uint8_t kPinCategory = category_value(ViewerDrawingCategory::kIoPins);
constexpr uint8_t kObstructionCategory = category_value(ViewerDrawingCategory::kObstructions);
constexpr uint8_t kHaloCategory = category_value(ViewerDrawingCategory::kHalo);
constexpr uint8_t kRowCategory = category_value(ViewerDrawingCategory::kPlacement);
constexpr uint8_t kRowOwnerDomain = 15;
constexpr uint32_t kSlotMask = uint32_t{1} << category_value(ViewerDrawingCategory::kRegions);
constexpr uint32_t kFillMask = uint32_t{1} << category_value(ViewerDrawingCategory::kFill);
using ObstructionKey = std::pair<uint64_t, uint64_t>;
uint64_t normalize_layer_id(uint64_t layer);

uint32_t def_floorplan_owner_mask(uint32_t categories)
{
  using enum eccdb::GeometryOwnerDomain;
  const auto bit = [](auto domain) { return uint32_t{1} << static_cast<uint8_t>(domain); };
  uint32_t owners = 0;
  if (categories & kSlotMask) owners |= bit(kDesignRegion) | bit(kSlotOwner);
  if (categories & (uint32_t{1} << kObstructionCategory)) owners |= bit(kDesignBlockage);
  if (categories & kFillMask) owners |= bit(kDesignFill);
  if (categories & (uint32_t{1} << category_value(ViewerDrawingCategory::kBoundaries))) {
    owners |= bit(kDesignDieArea) | bit(kDesignCoreArea);
  }
  if (categories & 0x7U) owners |= bit(kDesignInstance);
  constexpr uint32_t net_categories = (uint32_t{1} << category_value(ViewerDrawingCategory::kNetSignal))
      | (uint32_t{1} << category_value(ViewerDrawingCategory::kNetClock))
      | (uint32_t{1} << category_value(ViewerDrawingCategory::kNetOther))
      | (uint32_t{1} << category_value(ViewerDrawingCategory::kPdnPower))
      | (uint32_t{1} << category_value(ViewerDrawingCategory::kPdnGround));
  if (categories & net_categories) owners |= bit(kDesignGuide);
  if (categories & (net_categories | (uint32_t{1} << category_value(ViewerDrawingCategory::kVias)))) {
    owners |= bit(kDesignNet);
  }
  if (categories & (uint32_t{1} << category_value(ViewerDrawingCategory::kTracks))) owners |= bit(kDesignTrackAssignment);
  if (categories & ((uint32_t{1} << kPinCategory) | (uint32_t{1} << category_value(ViewerDrawingCategory::kVias)))) {
    owners |= bit(kDesignBlockPin);
  }
  return owners;
}

uint64_t floorplan_projection_id(const FloorplanProjection& record)
{
  return record.halo ? instance_projection_id(record.owner, true) : row_projection_id(record.owner);
}

std::vector<uint64_t> shape_ids(const eccdb::SpatialQueryPrefix<geometry::GeometryShapeRef>& projection)
{
  std::vector<uint64_t> ids;
  ids.reserve(projection.handles.size());
  for (const auto& ref : projection.handles) ids.push_back(ref.id);
  return ids;
}

// The source traversal is independent of viewport and placement. Assign the
// ordinal before clipping or filtering so the same clause keeps its identity.
template <typename Visit>
void visit_placed_obstructions(const eccdb::DatabaseContext& context, eccdb::DesignInstanceId id, Visit visit)
{
  using namespace eccdb;
  const auto physical = PhysicalDesignService{context};
  uint64_t ordinal = 0;
  const PhysicalGeometryVisitor shapes{
      .rectangle = [&](const PhysicalLayerRect& shape) {
        visit(ordinal++, normalize_layer_id(shape.layer.packed()), shape.flags, shape.rectangle, std::span<const Point>{});
      },
      .polygon = [&](const PhysicalLayerPolygon& shape) {
        const auto index = ordinal++;
        if (shape.points.empty()) return;
        const auto first = shape.points.front();
        Rect bounds{first.x, first.y, first.x, first.y};
        for (const auto point : shape.points) bounds = bounds.united({point.x, point.y, point.x, point.y});
        visit(index, normalize_layer_id(shape.layer.packed()), shape.flags, bounds, shape.points);
      },
      .via = {}};
  auto visitor = shapes;
  visitor.via = [&](const PhysicalViaPlacement& via) {
    if (via.tech_via) physical.forEachTechViaGeometry(via.tech_via, via.origin, via.orientation, shapes);
  };
  physical.forEachPlacedMasterObstructionGeometry(id, visitor);
}
bool layer_visible(uint64_t layer, ::rust::Slice<const uint64_t> layers)
{
  return layers.empty() || std::find(layers.begin(), layers.end(), layer) != layers.end();
}

EntityDetail empty_detail(uint64_t entity_id)
{
  return EntityDetail{
      .found = false,
      .entity_id = entity_id,
      .kind = 0,
      .kind_label = {},
      .layer = UINT64_MAX,
      .drawing_category = category_value(ViewerDrawingCategory::kUncategorized),
      .owner_domain = 0,
      .owner = UINT64_MAX,
      .net = UINT64_MAX,
      .wire = UINT64_MAX,
      .source_path = UINT32_MAX,
      .flags = 0,
      .ll_x = 0,
      .ll_y = 0,
      .ur_x = 0,
      .ur_y = 0,
      .owner_name = {},
      .owner_type = {},
      .owner_local_name = {},
      .owner_aliases = {},
      .owner_terminal = UINT64_MAX,
      .owner_port = UINT64_MAX,
      .master_name = {},
      .site_name = {},
      .has_owner_flags = false,
      .owner_flags = 0,
      .geometry_epoch = 0,
      .route = {},
      .vias = {},
  };
}

bool intersects(const eccdb::Rect& left, const QueryRect& right)
{
  return left.ll_x <= right.ur_x && left.ur_x >= right.ll_x && left.ll_y <= right.ur_y
         && left.ur_y >= right.ll_y;
}

uint64_t normalize_layer_id(uint64_t layer)
{
  return layer == std::numeric_limits<uint32_t>::max() ? UINT64_MAX : layer;
}

template <typename... RuleIds>
uint32_t count_layer_rules(const eccdb::TechRegistry::registry_type& registry, eccdb::TechEntity layer)
{
  const auto count = [&]<typename Id>() -> std::size_t {
    const auto* refs = registry.try_get<eccdb::TechRuleRefs<Id>>(layer);
    return refs ? refs->values.size() : registry.all_of<eccdb::TechRuleRef<Id>>(layer);
  };
  const auto total = (count.template operator()<RuleIds>() + ... + std::size_t{0});
  if (total > UINT32_MAX) throw std::overflow_error("physical layer rule count exceeds 32 bits");
  return static_cast<uint32_t>(total);
}

template <typename Id, typename Component, typename Value>
Value min_positive_layer_rule(const eccdb::TechRegistry::registry_type& registry, eccdb::TechEntity layer,
                              Value Component::*value)
{
  const auto* refs = registry.try_get<eccdb::TechRuleRefs<Id>>(layer);
  Value minimum{};
  if (!refs) return minimum;
  for (const auto id : refs->values) {
    const auto candidate = registry.get<Component>(id.entity()).*value;
    if (candidate > 0 && (minimum == 0 || candidate < minimum)) minimum = candidate;
  }
  return minimum;
}

const char* routing_direction(eccdb::TechRoutingDirection direction)
{
  using enum eccdb::TechRoutingDirection;
  switch (direction) {
    case kHorizontal: return "horizontal";
    case kVertical: return "vertical";
    case kDiag45: return "diag45";
    case kDiag135: return "diag135";
    case kUnknown: return "";
  }
  return "";
}

uint8_t drawing_category(const geometry::GeometryShapeRef& shape, const eccdb::DatabaseContext& context)
{
  using eccdb::GeometryOwnerDomain;
  if (shape.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kPinVia)
      || shape.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kNetVia)) {
    return category_value(ViewerDrawingCategory::kVias);
  }
  if (shape.owner_domain == kSlotOwner) return category_value(ViewerDrawingCategory::kRegions);
  const auto& design = context.design();
  switch (static_cast<GeometryOwnerDomain>(shape.owner_domain)) {
    case GeometryOwnerDomain::kDesignWire:
    case GeometryOwnerDomain::kDesignNet:
    case GeometryOwnerDomain::kDesignGuide: {
      if (shape.net == UINT64_MAX) return category_value(ViewerDrawingCategory::kNetOther);
      const auto net_id = eccdb::DesignNetId{static_cast<eccdb::DesignEntity>(shape.net)};
      const auto& netlist = design.netlistStorage();
      if (!netlist.contains(net_id)) return category_value(ViewerDrawingCategory::kNetOther);
      if (netlist.isSpecialNet(net_id)) {
        return category_value(netlist.net(net_id).use == eccdb::DesignSignalUse::kGround
                                   ? ViewerDrawingCategory::kPdnGround
                                   : ViewerDrawingCategory::kPdnPower);
      }
      switch (netlist.net(net_id).use) {
        case eccdb::DesignSignalUse::kClock: return category_value(ViewerDrawingCategory::kNetClock);
        case eccdb::DesignSignalUse::kSignal: return category_value(ViewerDrawingCategory::kNetSignal);
        default: return category_value(ViewerDrawingCategory::kNetOther);
      }
    }
    case GeometryOwnerDomain::kTechnologyVia:
    case GeometryOwnerDomain::kDesignVia: return category_value(ViewerDrawingCategory::kVias);
    case GeometryOwnerDomain::kDesignBlockPin: return category_value(ViewerDrawingCategory::kIoPins);
    case GeometryOwnerDomain::kDesignInstance: {
      const auto instance_id = eccdb::DesignInstanceId{static_cast<eccdb::DesignEntity>(shape.owner)};
      return instance_category(instance_id, context);
    }
    case GeometryOwnerDomain::kDesignRegion: return category_value(ViewerDrawingCategory::kRegions);
    case GeometryOwnerDomain::kDesignBlockage: return category_value(ViewerDrawingCategory::kObstructions);
    case GeometryOwnerDomain::kDesignFill: return category_value(ViewerDrawingCategory::kFill);
    case GeometryOwnerDomain::kDesignDieArea:
    case GeometryOwnerDomain::kDesignCoreArea: return category_value(ViewerDrawingCategory::kBoundaries);
    case GeometryOwnerDomain::kDesignTrackAssignment: return category_value(ViewerDrawingCategory::kTracks);
    default: return category_value(ViewerDrawingCategory::kUncategorized);
  }
}

int64_t tile_coordinate(int32_t coordinate, int64_t size)
{
  return coordinate / size - (coordinate % size < 0);
}

void mark_occupancy(std::array<uint64_t, 4>& occupancy, int64_t tile_ll_x, int64_t tile_ll_y,
                    int64_t tile_ur_x, int64_t tile_ur_y, eccdb::Rect bounds, bool thin)
{
  if (!bounds.isValid()) return;
  const auto width = std::max<int64_t>(1, tile_ur_x - tile_ll_x);
  const auto height = std::max<int64_t>(1, tile_ur_y - tile_ll_y);
  const auto column = [&](int32_t coordinate) {
    const auto offset = static_cast<int64_t>(coordinate) - tile_ll_x;
    return static_cast<uint32_t>(std::clamp(offset * 16 / width, int64_t{0}, int64_t{15}));
  };
  const auto row = [&](int32_t coordinate) {
    const auto offset = static_cast<int64_t>(coordinate) - tile_ll_y;
    return static_cast<uint32_t>(std::clamp(offset * 16 / height, int64_t{0}, int64_t{15}));
  };
  const auto first_column = column(bounds.ll_x);
  const auto last_column = column(bounds.ur_x);
  const auto first_row = row(bounds.ll_y);
  const auto last_row = row(bounds.ur_y);
  const auto mark = [&](uint32_t x, uint32_t y) {
    const auto bit = y * 16 + x;
    occupancy[bit / 64] |= uint64_t{1} << (bit % 64);
  };
  if (thin && (last_column - first_column > 2 || last_row - first_row > 2)) {
    const auto center_column = column(static_cast<int32_t>(
        (static_cast<int64_t>(bounds.ll_x) + bounds.ur_x) / 2));
    const auto center_row = row(static_cast<int32_t>(
        (static_cast<int64_t>(bounds.ll_y) + bounds.ur_y) / 2));
    if (last_column - first_column >= last_row - first_row) {
      for (auto x = first_column; x <= last_column; ++x) mark(x, center_row);
    } else {
      for (auto y = first_row; y <= last_row; ++y) mark(center_column, y);
    }
    return;
  }
  for (auto y = first_row; y <= last_row; ++y) {
    for (auto x = first_column; x <= last_column; ++x) mark(x, y);
  }
}

class CoarseOverview
{
 public:
  static constexpr int64_t base_size = 4096;

  explicit CoarseOverview(eccdb::Rect bounds, uint8_t minimum_level = 0, uint64_t tile_budget = 512)
  {
    level = minimum_level;
    for (;;) {
      // All inputs are int32 DBU. A tile of 2^32 spans each side of
      // the origin, so larger powers only risk overflowing tile math.
      tile_size = base_size << std::min<unsigned>(level, 20);
      first_x = tile_coordinate(bounds.ll_x, tile_size);
      first_y = tile_coordinate(bounds.ll_y, tile_size);
      last_x = tile_coordinate(bounds.ur_x, tile_size);
      last_y = tile_coordinate(bounds.ur_y, tile_size);
      columns = last_x - first_x + 1;
      const auto rows = last_y - first_y + 1;
      if (static_cast<uint64_t>(columns) <= tile_budget / rows) {
        tiles.resize(columns * rows);
        break;
      }
      ++level;
    }
  }

  void add(uint64_t layer, uint8_t category, eccdb::Rect bounds)
  {
    if (!bounds.isValid()) return;
    const auto x0 = std::max(tile_coordinate(bounds.ll_x, tile_size), first_x);
    const auto y0 = std::max(tile_coordinate(bounds.ll_y, tile_size), first_y);
    const auto x1 = std::min(tile_coordinate(bounds.ur_x, tile_size), last_x);
    const auto y1 = std::min(tile_coordinate(bounds.ur_y, tile_size), last_y);
    for (auto y = y0; y <= y1; ++y) {
      for (auto x = x0; x <= x1; ++x) {
        const eccdb::Rect clipped{
            x == first_x ? bounds.ll_x : static_cast<int32_t>(std::max<int64_t>(bounds.ll_x, x * tile_size)),
            y == first_y ? bounds.ll_y : static_cast<int32_t>(std::max<int64_t>(bounds.ll_y, y * tile_size)),
            x == last_x ? bounds.ur_x : static_cast<int32_t>(std::min<int64_t>(bounds.ur_x, (x + 1) * tile_size)),
            y == last_y ? bounds.ur_y : static_cast<int32_t>(std::min<int64_t>(bounds.ur_y, (y + 1) * tile_size)),
        };
        auto& tile = tiles[(y - first_y) * columns + x - first_x];
        auto& entry = tile[{layer, category}];
        entry.bounds = entry.count == 0 ? clipped : entry.bounds.united(clipped);
        mark_occupancy(entry.occupancy, x * tile_size, y * tile_size,
                       (x + 1) * tile_size, (y + 1) * tile_size, clipped,
                       (category >= category_value(ViewerDrawingCategory::kNetSignal)
                        && category <= category_value(ViewerDrawingCategory::kNetOther))
                           || (category >= category_value(ViewerDrawingCategory::kPdnPower)
                               && category <= category_value(ViewerDrawingCategory::kPdnGround)));
        if (entry.count != UINT32_MAX) ++entry.count;
        if (x == x0 && y == y0 && entry.anchored_count != UINT32_MAX) ++entry.anchored_count;
      }
    }
  }

  // Both summaries were built for the same grid and category definitions.
  void merge(const CoarseOverview& other)
  {
    for (size_t index = 0; index < tiles.size(); ++index) {
      auto& tile = tiles[index];
      for (const auto& [key, incoming] : other.tiles[index]) {
        const auto [found, inserted] = tile.try_emplace(key, incoming);
        if (inserted) continue;
        auto& entry = found->second;
        entry.bounds = entry.bounds.united(incoming.bounds);
        entry.count += std::min(incoming.count, UINT32_MAX - entry.count);
        entry.anchored_count += std::min(incoming.anchored_count, UINT32_MAX - entry.anchored_count);
        for (size_t word = 0; word < entry.occupancy.size(); ++word) {
          entry.occupancy[word] |= incoming.occupancy[word];
        }
      }
    }
  }

  bool exceeds_projection_budget(eccdb::Rect viewport, ::rust::Slice<const uint64_t> layers,
                                  uint32_t category_mask, uint64_t limit) const
  {
    uint64_t count = 0;
    for (const auto& tile : tiles) {
      for (const auto& [key, entry] : tile) {
        const auto [layer, category] = key;
        if (entry.anchored_count == 0 || !(category_mask & (uint32_t{1} << category))
            || !viewport.contains(entry.bounds)
            || (!layers.empty() && std::find(layers.begin(), layers.end(), layer) == layers.end())) continue;
        // Count a projection once, even if its bounds span several tiles.
        count += entry.anchored_count;
        if (count > limit) return true;
      }
    }
    return false;
  }

  OverviewBatch query(eccdb::Rect viewport, uint32_t category_mask, uint64_t epoch) const
  {
    OverviewBatch batch{
        .tiles = {},
        .level = level,
        .base_tile_size = base_size,
        .geometry_epoch = epoch,
    };
    for (size_t tile_index = 0; tile_index < tiles.size(); ++tile_index) {
      const auto& tile = tiles[tile_index];
      OverviewTile projected{};
      projected.level = level;
      projected.geometry_epoch = epoch;
      eccdb::Rect occupied{1, 1, 0, 0};
      for (const auto& [key, entry] : tile) {
        const auto [layer, category] = key;
        if ((category_mask & (uint32_t{1} << category)) == 0 || !entry.bounds.intersects(viewport)) continue;
        const auto bounds = entry.bounds;
        occupied = occupied.united(bounds);
        projected.shape_count += std::min(entry.count, UINT32_MAX - projected.shape_count);
        for (size_t word = 0; word < projected.occupancy.size(); ++word) {
          projected.occupancy[word] |= entry.occupancy[word];
        }
        if (!projected.layers.empty() && projected.layers.back().layer == layer) {
          auto& summary = projected.layers.back();
          summary.shape_count += std::min(entry.count, UINT32_MAX - summary.shape_count);
          summary.ll_x = std::min(summary.ll_x, bounds.ll_x);
          summary.ll_y = std::min(summary.ll_y, bounds.ll_y);
          summary.ur_x = std::max(summary.ur_x, bounds.ur_x);
          summary.ur_y = std::max(summary.ur_y, bounds.ur_y);
          for (size_t word = 0; word < summary.occupancy.size(); ++word) {
            summary.occupancy[word] |= entry.occupancy[word];
          }
          continue;
        }
        projected.layers.push_back(OverviewLayer{
            .layer = layer,
            .shape_count = entry.count,
            .ll_x = bounds.ll_x,
            .ll_y = bounds.ll_y,
            .ur_x = bounds.ur_x,
            .ur_y = bounds.ur_y,
            .occupancy = entry.occupancy,
        });
      }
      if (!occupied.isValid()) continue;
      const auto x = first_x + static_cast<int64_t>(tile_index % columns);
      const auto y = first_y + static_cast<int64_t>(tile_index / columns);
      projected.ll_x = static_cast<int32_t>(std::clamp(x * tile_size,
          static_cast<int64_t>(INT32_MIN), static_cast<int64_t>(INT32_MAX)));
      projected.ll_y = static_cast<int32_t>(std::clamp(y * tile_size,
          static_cast<int64_t>(INT32_MIN), static_cast<int64_t>(INT32_MAX)));
      projected.ur_x = static_cast<int32_t>(std::clamp((x + 1) * tile_size,
          static_cast<int64_t>(INT32_MIN), static_cast<int64_t>(INT32_MAX)));
      projected.ur_y = static_cast<int32_t>(std::clamp((y + 1) * tile_size,
          static_cast<int64_t>(INT32_MIN), static_cast<int64_t>(INT32_MAX)));
      projected.occupied_ll_x = occupied.ll_x;
      projected.occupied_ll_y = occupied.ll_y;
      projected.occupied_ur_x = occupied.ur_x;
      projected.occupied_ur_y = occupied.ur_y;
      batch.tiles.push_back(std::move(projected));
    }
    return batch;
  }

  uint8_t level = 0;

  uint64_t occupied_tile_count() const
  {
    return std::ranges::count_if(tiles, [](const auto& tile) { return !tile.empty(); });
  }

  uint64_t retained_payload_bytes() const
  {
    uint64_t bytes = tiles.capacity() * sizeof(decltype(tiles)::value_type);
    for (const auto& tile : tiles) {
      bytes += tile.size() * sizeof(decltype(tiles)::value_type::value_type);
    }
    return bytes;
  }

  bool read_cache(std::istream& input)
  {
    using overview_disk_cache::read;
    uint32_t tile_count;
    if (!read(input, tile_count) || tile_count != tiles.size()) return false;
    constexpr auto max_entries = overview_disk_cache::kMaxBytes / (sizeof(uint64_t) * 5 + sizeof(uint32_t) * 6 + sizeof(uint8_t));
    std::size_t remaining = max_entries;
    for (auto& tile : tiles) {
      uint32_t entries;
      if (!read(input, entries) || entries > remaining) return false;
      remaining -= entries;
      for (uint32_t i = 0; i < entries; ++i) {
        uint64_t layer;
        uint8_t category;
        LayerBounds data;
        if (!read(input, layer) || !read(input, category) || category >= 32
            || !read(input, data.bounds.ll_x) || !read(input, data.bounds.ll_y)
            || !read(input, data.bounds.ur_x) || !read(input, data.bounds.ur_y)
            || !read(input, data.count) || !read(input, data.anchored_count)
            || !data.bounds.isValid() || data.count == 0 || data.anchored_count > data.count) {
          return false;
        }
        for (auto& word : data.occupancy) {
          if (!read(input, word)) return false;
        }
        if (!tile.try_emplace({layer, category}, data).second) return false;
      }
    }
    return true;
  }

  void write_cache(std::ostream& output) const
  {
    using overview_disk_cache::write;
    write(output, static_cast<uint32_t>(tiles.size()));
    for (const auto& tile : tiles) {
      write(output, static_cast<uint32_t>(tile.size()));
      for (const auto& [layer_category, data] : tile) {
        write(output, layer_category.first);
        write(output, layer_category.second);
        write(output, data.bounds.ll_x);
        write(output, data.bounds.ll_y);
        write(output, data.bounds.ur_x);
        write(output, data.bounds.ur_y);
        write(output, data.count);
        write(output, data.anchored_count);
        for (const auto word : data.occupancy) write(output, word);
      }
    }
  }

 private:
  struct LayerBounds
  {
    eccdb::Rect bounds{};
    uint32_t count = 0;
    uint32_t anchored_count = 0;
    std::array<uint64_t, 4> occupancy{};
  };
  int64_t tile_size = 0;
  int64_t first_x = 0;
  int64_t first_y = 0;
  int64_t last_x = 0;
  int64_t last_y = 0;
  int64_t columns = 0;
  std::vector<std::map<std::pair<uint64_t, uint8_t>, LayerBounds>> tiles;
};

std::optional<eccdb::Rect> camera_design_bounds(const eccdb::DesignStore& design)
{
  if (design.globalStorage().hasDieArea()) {
    return design.globalStorage().dieBounds();
  }
  try {
    const auto bounds = design.floorplanStorage().coreBounds();
    if (bounds.hasArea()) return bounds;
  } catch (const std::exception&) {
    // A partial design may have neither DIEAREA nor a core/row extent.
  }
  return std::nullopt;
}

}  // namespace

class Session::Impl
{
 public:
  enum class SnapshotFormat { kThreeFiles, kBundle };

  Impl(std::unique_ptr<eccdb::ChipSession> session, SnapshotFormat format, overview_disk_cache::Source disk_cache_value = {})
      : source(std::move(session)), save_format(format), context(source->context()),
        shape_index(context.design()), def_floorplan(context), disk_cache(std::move(disk_cache_value)),
        disk_revision(context.revision()), disk_epoch(context.design().routingStorage().geometryEpoch())
  {
  }

  void prepare_overview() const
  {
    const std::lock_guard lock(overview_mutex);
    if (overview) return;
    const bool persistent = !disk_cache.identity.empty()
        && context.revision() == disk_revision && context.design().routingStorage().geometryEpoch() == disk_epoch;
    if (persistent && restore_overview()) {
      ++disk_overview_hits;
      return;
    }
    build_overview();
    if (persistent) {
      ++disk_overview_misses;
      publish_overview();
    }
  }

  bool restore_overview() const
  {
    using overview_disk_cache::read;
    try {
      auto input = disk_cache.open();
      if (!input) return false;
      CoarseOverview restored(camera_design_bounds(context.design()).value_or(eccdb::Rect{}));
      uint8_t level;
      if (!read(input, level) || level != restored.level) return false;
      decltype(category_counts) counts{};
      for (auto& count : counts) {
        if (!read(input, count)) return false;
      }
      decltype(layer_statistics) layers;
      uint32_t layer_count;
      if (!read(input, layer_count) || layer_count > 65536) return false;
      for (uint32_t i = 0; i < layer_count; ++i) {
        uint64_t layer;
        LayerStatistics stats;
        if (!read(input, layer) || !read(input, stats.shape_count) || !read(input, stats.categories)
            || !layers.try_emplace(layer, stats).second) return false;
      }
      if (!restored.read_cache(input) || input.peek() != std::char_traits<char>::eof()
          || input.bad() || !disk_cache.current()) return false;
      overview.emplace(std::move(restored));
      category_counts = counts;
      layer_statistics = std::move(layers);
      return true;
    } catch (const std::exception&) {
      return false;
    }
  }

  void publish_overview() const
  {
    using overview_disk_cache::write;
    try {
      if (overview->retained_payload_bytes() > overview_disk_cache::kMaxBytes
          || layer_statistics.size() > 65536) return;
      std::ostringstream output;
      write(output, overview->level);
      for (const auto count : category_counts) write(output, count);
      write(output, static_cast<uint32_t>(layer_statistics.size()));
      for (const auto& [layer, stats] : layer_statistics) {
        write(output, layer);
        write(output, stats.shape_count);
        write(output, stats.categories);
      }
      overview->write_cache(output);
      if (!output) return;
      disk_write = std::async(std::launch::async, [cache = disk_cache, data = std::move(output).str()] {
        try {
          cache.publish(data);
        } catch (const std::exception&) {
          // An unavailable cache directory must not prevent the design from opening.
        }
      });
    } catch (const std::exception&) {
      // The in-memory overview is already available to the caller.
    }
  }

  template <typename Add>
  void project_overview_shape(eccdb::ShapeHandle id, Add&& add) const
  {
    const auto& design = context.design();
    const auto& routing = design.routingStorage();
    const auto shape = routing.shape(id);
    if (eccdb::routeShapeKind(shape) == eccdb::GeometryShapeKind::kVia) {
      const auto via_category = category_value(ViewerDrawingCategory::kVias);
      if (routing.forEachViaLayerBounds(id, [&](eccdb::TechLayerId layer, eccdb::Rect bounds) {
            if (bounds.isValid()) add(layer, via_category, bounds);
          })) return;
    }
    const auto wire = eccdb::DesignRoutingStorage::shapeWire(id);
    const auto bounds = routing.shapeBoundingBox(id);
    if (!bounds.isValid()) return;
    const auto layer = eccdb::TechLayerId{shape.layer.entity()};
    const auto ref = geometry::GeometryShapeRef{
        .kind = static_cast<uint8_t>(eccdb::routeShapeKind(shape)),
        .owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignWire),
        .owner = wire.packed(),
        .net = routing.wire(wire).net.packed(),
        .wire = wire.packed(),
        .layer = layer.packed(),
    };
    add(layer, drawing_category(ref, context), bounds);
  }

  void build_overview() const
  {
    const auto& design = context.design();
    const auto bounds = camera_design_bounds(context.design()).value_or(eccdb::Rect{});
    struct Shard
    {
      CoarseOverview overview;
      std::array<uint64_t, 32> counts{};
      std::unordered_map<uint64_t, LayerStatistics> layers;

      void add(eccdb::TechLayerId layer, uint8_t category, eccdb::Rect bounds)
      {
        auto& statistics = layers[layer.packed()];
        ++statistics.shape_count;
        if (category != category_value(ViewerDrawingCategory::kBoundaries)
            && category != category_value(ViewerDrawingCategory::kRegions)) {
          statistics.categories |= uint32_t{1} << category;
        }
        ++counts[category];
        overview.add(normalize_layer_id(layer.packed()), category, bounds);
      }
    };
    Shard combined{CoarseOverview(bounds), {}, {}};
    const auto& routing = design.routingStorage();
    const auto wires = routing.wires();
    const auto worker_count = std::clamp<size_t>(
        wires.size() / 4096, 1, std::clamp(std::thread::hardware_concurrency(), 1u, 8u));
    constexpr size_t kWireChunk = 256;
    std::atomic_size_t next_wire{0};
    const auto collect_routes = [&](Shard& shard) {
      const auto count_shape = [&](eccdb::ShapeHandle id) {
        project_overview_shape(id, [&](eccdb::TechLayerId layer, uint8_t category, eccdb::Rect shape_bounds) {
          shard.add(layer, category, shape_bounds);
        });
      };
      if (worker_count == 1) {
        for (const auto wire : wires) routing.forEachShapeId(wire, count_shape);
        return;
      }
      for (auto begin = next_wire.fetch_add(kWireChunk, std::memory_order_relaxed); begin < wires.size();
           begin = next_wire.fetch_add(kWireChunk, std::memory_order_relaxed)) {
        const auto end = std::min(begin + kWireChunk, wires.size());
        for (auto index = begin; index < end; ++index) routing.forEachShapeId(wires[index], count_shape);
      }
    };
    // All jobs borrow the session while its read guard is held. Each worker
    // owns its accumulator and exceptions are propagated before publication.
    std::vector<std::future<Shard>> pending;
    pending.reserve(worker_count - 1);
    for (size_t worker = 1; worker < worker_count; ++worker) {
      pending.push_back(std::async(std::launch::async, [&] {
        Shard shard{CoarseOverview(bounds), {}, {}};
        collect_routes(shard);
        return shard;
      }));
    }
    collect_routes(combined);
    def_floorplan.visit_layer_bounds([&](const auto& shape, uint64_t layer, eccdb::Rect bounds) {
      combined.add(eccdb::TechLayerId{static_cast<eccdb::TechEntity>(layer)}, drawing_category(shape, context), bounds);
    });
    for (auto& worker : pending) {
      const auto shard = worker.get();
      combined.overview.merge(shard.overview);
      for (size_t category = 0; category < combined.counts.size(); ++category) {
        combined.counts[category] += shard.counts[category];
      }
      for (const auto& [layer, stats] : shard.layers) {
        auto& total = combined.layers[layer];
        total.shape_count += stats.shape_count;
        total.categories |= stats.categories;
      }
    }

    auto& statistics = combined.layers;
    if (const auto* tech = context.technology()) {
      for (const auto entity : tech->techRegistry().registry().view<const eccdb::TechLayerInfo>()) {
        statistics.try_emplace(eccdb::TechLayerId{entity}.packed());
      }
    }

    const auto& netlist = design.netlistStorage();
    for (const auto instance_id : netlist.instances()) {
      const auto& instance = netlist.instance(instance_id);
      const auto footprint = eccdb::placedInstanceBounds(design.libraryRegistry(), instance);
      if (!footprint) continue;
      const auto category = instance_category(instance_id, context);
      ++combined.counts[category];
      combined.overview.add(0, category, *footprint);
      if ((instance.flags & eccdb::DesignInstanceFlag::kHasHalo) != 0) {
        ++combined.counts[kHaloCategory];
        combined.overview.add(0, kHaloCategory, instance_halo_bounds(*footprint, instance));
      }
    }
    const auto& floorplan = design.floorplanStorage();
    for (const auto id : floorplan.rows()) {
      ++combined.counts[kRowCategory];
      combined.overview.add(0, kRowCategory, floorplan.rowBounds(id));
    }
    overview.emplace(std::move(combined.overview));
    category_counts = combined.counts;
    layer_statistics = std::move(statistics);
  }

  uint64_t pin_id(const PinKey& key) const
  {
    const std::lock_guard lock(pin_mutex);
    const auto next = pin_keys.size();
    if (next > kProjectionPayloadMask) throw std::overflow_error("placed pin projection ID space exhausted");
    const auto [it, inserted] = pin_ids.try_emplace(key, kPinTag | next);
    if (inserted) {
      try {
        pin_keys.push_back(key);
      } catch (...) {
        pin_ids.erase(it);
        throw;
      }
    }
    return it->second;
  }

  std::optional<PinKey> pin_key(uint64_t id) const
  {
    if ((id & ~kProjectionPayloadMask) != kPinTag) return std::nullopt;
    const auto index = id & kProjectionPayloadMask;
    const std::lock_guard lock(pin_mutex);
    if (index >= pin_keys.size()) return std::nullopt;
    return pin_keys[index];
  }

  uint64_t obstruction_id(ObstructionKey key) const
  {
    const std::lock_guard lock(obstruction_mutex);
    const auto next = obstruction_keys.size();
    if (next > kProjectionPayloadMask) throw std::overflow_error("placed obstruction projection ID space exhausted");
    const auto [it, inserted] = obstruction_ids.try_emplace(key, kObstructionTag | next);
    if (inserted) {
      try {
        obstruction_keys.push_back(key);
      } catch (...) {
        obstruction_ids.erase(it);
        throw;
      }
    }
    return it->second;
  }

  template <typename Visit>
  void visit_obstruction(uint64_t id, Visit visit) const
  {
    ObstructionKey key;
    {
      const std::lock_guard lock(obstruction_mutex);
      const auto index = id & kProjectionPayloadMask;
      if ((id & ~kProjectionPayloadMask) != kObstructionTag || index >= obstruction_keys.size()) return;
      key = obstruction_keys[index];
    }
    const auto& design = context.design();
    const auto& netlist = design.netlistStorage();
    const auto instance = eccdb::DesignInstanceId{static_cast<eccdb::DesignEntity>(key.first)};
    if (!netlist.contains(instance)
        || !eccdb::placedInstanceBounds(design.libraryRegistry(), netlist.instance(instance))) return;
    visit_placed_obstructions(context, instance, [&](uint64_t ordinal, auto layer, auto flags, auto bounds, auto points) {
      if (ordinal == key.second) visit(instance, layer, flags, bounds, points);
    });
  }

  void check_route_obstructions(uint64_t layer, const eccdb::Rect& box) const
  {
    for (const auto id : context.design().instanceIndex().queryInstances(box)) {
      visit_placed_obstructions(context, id, [&](auto, auto obs_layer, auto, auto bounds, auto) {
        if (layer == obs_layer && bounds.intersects(box))
          throw std::invalid_argument("Move would touch a placed instance obstruction");
      });
    }
  }

  template <typename Visit>
  void visit_viewport_pins(const QueryRect& rect, ::rust::Slice<const uint64_t> layers, Visit visit) const
  {
    const auto instances = context.design().instanceIndex().queryInstances({rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y});
    const auto& netlist = std::as_const(context.design()).netlistStorage();
    project_instance_pins(context, instances).visit(
        [&](const PinKey& key, uint64_t instance, uint64_t layer, uint32_t flags, eccdb::Rect bounds,
            std::span<const eccdb::Point> points, std::optional<std::size_t>) {
          layer = normalize_layer_id(layer);
          if (!intersects(bounds, rect) || !layer_visible(layer, layers)) return;
          const auto term_id = eccdb::DesignInstanceTermId{static_cast<eccdb::DesignEntity>(std::get<0>(key))};
          const auto& term = netlist.instanceTerm(term_id);
          const auto net = term.net ? term.net : term.special_net;
          visit(geometry::GeometryShapeRef{.id = pin_id(key),
                                       .kind = static_cast<uint8_t>(std::get<2>(key)),
                                       .owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance),
                                       .owner = instance,
                                       .net = net ? net.packed() : UINT64_MAX,
                                       .layer = layer,
                                       .bounds = bounds,
                                       .flags = flags},
                points);
        });
  }

  std::vector<bus_detail::BusEntry> buses(const std::function<bool()>& current) const
  {
    std::map<std::string, bus_detail::BusEntry> entries;
    for (auto& entry : bus_detail::hierarchy_buses(source->hierarchy(), context.design().netlistStorage(), current)) {
      const auto name = entry.name;
      entries.emplace(name, std::move(entry));
    }
    for (const auto& entry : bus_metadata) {
      if (!current()) return {};
      entries.insert_or_assign(entry.name, entry);
    }
    std::vector<bus_detail::BusEntry> result;
    result.reserve(entries.size());
    for (auto& [name, entry] : entries) result.push_back(std::move(entry));
    return result;
  }

  eccdb::SpatialQueryPrefix<geometry::GeometryShapeRef> query_projected(
      eccdb::Rect view, std::span<const uint64_t> layers, uint32_t categories,
      std::size_t limit, eccdb::SpatialCancel cancel = {}) const
  {
    return def_floorplan.query(view, layers, def_floorplan_owner_mask(categories), limit, cancel, [&](const auto& ref) {
      const auto category = drawing_category(ref, context);
      return category < 32 && (categories & (uint32_t{1} << category));
    });
  }

  std::vector<bus_detail::BusEntry> bus_metadata;
  bool has_bus_metadata = false;
  std::unique_ptr<eccdb::ChipSession> source;
  const SnapshotFormat save_format;
  eccdb::DatabaseContext& context;
  eccdb::DesignGeometrySpatialIndex shape_index;
  DefFloorplanProjection def_floorplan;
  FloorplanProjectionIndex floorplan_projections;
  mutable ViewportQueryCache viewport_cache;
  mutable std::mutex overview_mutex;
  mutable std::optional<CoarseOverview> overview;
  mutable std::array<uint64_t, 32> category_counts{};
  struct LayerStatistics
  {
    uint64_t shape_count = 0;
    uint32_t categories = 0;
  };
  mutable std::unordered_map<uint64_t, LayerStatistics> layer_statistics;
  const overview_disk_cache::Source disk_cache;
  const uint64_t disk_revision;
  const uint64_t disk_epoch;
  mutable std::future<void> disk_write;
  mutable uint64_t disk_overview_hits = 0;
  mutable uint64_t disk_overview_misses = 0;
  std::once_flag design_diagnostics_initialized;
  DesignDiagnostics design_diagnostics;
  mutable std::mutex pin_mutex;
  mutable std::map<PinKey, uint64_t> pin_ids;
  mutable std::vector<PinKey> pin_keys;
  mutable std::mutex obstruction_mutex;
  mutable std::map<ObstructionKey, uint64_t> obstruction_ids;
  mutable std::vector<ObstructionKey> obstruction_keys;
  struct UnroutedGuideCache
  {
    uint64_t revision;
    uint64_t geometry_epoch;
    std::vector<UnroutedGuide> guides;
    std::array<uint64_t, 32> counts{};
  };
  [[nodiscard]] std::vector<UnroutedGuide> build_unrouted_guides() const;
  void prepare_unrouted_guides() const;
  mutable std::mutex unrouted_mutex;
  mutable std::optional<UnroutedGuideCache> unrouted_cache;
  struct MacroCandidate
  {
    MacroHit hit;
    QueryRect bounds;
  };
  [[nodiscard]] std::vector<MacroCandidate> macro_candidates(const QueryRect& bounds) const;
  using StageSlots = std::vector<StagedMacroSlot>;
  struct PlacementTransaction
  {
    std::vector<eccdb::InstancePlacement> before;
    std::vector<eccdb::InstancePlacement> after;
    std::optional<StageSlots> staged_before;
    std::optional<StageSlots> staged_after;
    std::optional<eccdb::RouteTranslation> route;
  };
  StageSlots stage_slots;
  StageSlots saved_stage_slots;
  bool staging_initialized = false;
  uint64_t staging_revision = 0;
  [[nodiscard]] PlacementTransaction prepare_placements(
      const PlacementArea& area, rust::Slice<const PlacementChange> changes,
      rust::Slice<const StagedMacroSlot> staged_moves = {}) const;
  std::vector<PlacementTransaction> undo_placements;
  std::vector<PlacementTransaction> redo_placements;
  std::map<uint32_t, eccdb::InstancePlacement> saved_placements;
  // Reverse the session's accumulated movement, without retaining storage slots.
  std::map<uint64_t, eccdb::RouteTranslation> route_undo;
};

Session::Session(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}
Session::~Session() = default;

std::unique_ptr<Session> open_binary(::rust::Str technology, ::rust::Str library, ::rust::Str design)
{
  eccdb::BinaryFiles files{
      std::string(technology.data(), technology.size()),
      std::string(library.data(), library.size()),
      std::string(design.data(), design.size()),
  };
  auto cache = overview_disk_cache::Source::capture({files.technology, files.library, files.design});
  auto database = eccdb::Database::open(
      {.input = eccdb::BinaryInput{.files = std::move(files)}, .binary_cache = std::nullopt});
  if (!cache.current()) cache = {};
  return std::unique_ptr<Session>{new Session{std::make_unique<Session::Impl>(
      std::move(database).takeSession(), Session::Impl::SnapshotFormat::kThreeFiles, std::move(cache))}};
}

std::unique_ptr<Session> open_lef_def(::rust::Slice<const ::rust::String> lefs, ::rust::Str def)
{
  if (lefs.empty()) throw std::invalid_argument("LEF/DEF import requires at least one LEF file");
  std::vector<std::filesystem::path> lef_paths;
  lef_paths.reserve(lefs.size());
  for (const auto& lef : lefs) lef_paths.emplace_back(std::string(lef.data(), lef.size()));
  auto database = eccdb::Database::open(
      {.input = eccdb::LefDefInput{
           .lef_files = std::move(lef_paths),
           .def_file = std::string(def.data(), def.size())},
       .binary_cache = std::nullopt});
  return std::unique_ptr<Session>{new Session{std::make_unique<Session::Impl>(
      std::move(database).takeSession(), Session::Impl::SnapshotFormat::kThreeFiles)}};
}

std::unique_ptr<Session> open_replay_snapshot(::rust::Str path)
{
  using namespace eccdb::binary_v3;
  const std::filesystem::path filename(std::string(path.data(), path.size()));
  auto cache = overview_disk_cache::Source::capture({filename});
  BinaryV3Reader reader(filename);
  auto snapshot = BinaryV3Archive::load(reader);
  if (!cache.current()) cache = {};
  return std::unique_ptr<Session>{new Session{std::make_unique<Session::Impl>(
      std::move(snapshot), Session::Impl::SnapshotFormat::kBundle, std::move(cache))}};
}

namespace {

constexpr std::array<std::string_view, 8> kPlacementOrientations{
    "R0", "R180", "R270", "R90", "MY", "MX", "MY90", "MX90"};

eccdb::DesignOrientation placement_orientation(rust::Str value, std::string_view name)
{
  const auto found = std::ranges::find(kPlacementOrientations, std::string_view(value.data(), value.size()));
  if (found == kPlacementOrientations.end()) throw std::invalid_argument("invalid orientation for " + std::string(name));
  return static_cast<eccdb::DesignOrientation>(std::distance(kPlacementOrientations.begin(), found));
}

PlacementInstance summarize_placement(const eccdb::DesignStore& design, eccdb::DesignInstanceId id,
                                       const eccdb::DesignInstance& instance, const eccdb::LibraryCellMaster& master)
{
  constexpr std::array orientations{"R0", "R180", "R270", "R90", "MY", "MX", "MY90", "MX90"};
  const auto bounds = eccdb::placedInstanceBounds(design.libraryRegistry(), instance);
  return {
      .id = instance_projection_id(id.packed()), .name = instance.name, .master = master.name,
      .is_macro = block_master(master),
      .symmetry = static_cast<uint8_t>(master.symmetry_x | (master.symmetry_y << 1) | (master.symmetry_r90 << 2)),
      .width = master.width, .height = master.height,
      .orientation = ::rust::String(orientations.at(static_cast<uint8_t>(instance.orientation))),
      .status = static_cast<uint8_t>(instance.placement_status),
      .bounds = bounds ? QueryRect{bounds->ll_x, bounds->ll_y, bounds->ur_x, bounds->ur_y}
                       : QueryRect{instance.origin.x, instance.origin.y, instance.origin.x, instance.origin.y},
  };
}

}  // namespace

PlacementArea Session::placement_area() const
{
  const auto physical = eccdb::PhysicalDesignService{impl_->context};
  PlacementArea result{};
  if (physical.hasDieArea()) {
    const auto bounds = physical.dieBounds();
    result.has_die = true;
    result.die = {bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y};
  }
  if (physical.hasCoreArea()) {
    const auto bounds = physical.coreBounds();
    result.has_core = true;
    result.core = {bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y};
  }
  return result;
}

::rust::Vec<PlacementInstance> Session::placement_instance(::rust::Str name) const
{
  const auto& design = impl_->context.design();
  const auto id = design.netlistStorage().findInstance({name.data(), name.size()});
  ::rust::Vec<PlacementInstance> result;
  if (!id) return result;
  const auto& instance = design.netlistStorage().instance(id);
  const auto* master = design.libraryRegistry().registry().try_get<const eccdb::LibraryCellMaster>(instance.master.entity());
  if (master) result.push_back(summarize_placement(design, id, instance, *master));
  return result;
}

::rust::Vec<PlacementInstance> Session::placement_instances_in(const QueryRect& bounds) const
{
  const auto& design = impl_->context.design();
  const auto ids = impl_->context.design().instanceIndex().queryInstances({bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y});
  ::rust::Vec<PlacementInstance> result;
  result.reserve(ids.size());
  for (const auto id : ids) {
    const auto& instance = design.netlistStorage().instance(id);
    const auto* master = design.libraryRegistry().registry().try_get<const eccdb::LibraryCellMaster>(instance.master.entity());
    if (master) result.push_back(summarize_placement(design, id, instance, *master));
  }
  return result;
}

::rust::Vec<PlacementInstance> Session::placement_macros() const
{
  const auto& design = impl_->context.design();
  if (!impl_->context.library()) return {};
  std::unordered_set<uint32_t> macro_masters;
  const auto masters = design.libraryRegistry().registry().view<const eccdb::LibraryCellMaster>();
  masters.each([&](auto id, const eccdb::LibraryCellMaster& master) {
    if (block_master(master)) macro_masters.insert(static_cast<uint32_t>(id));
  });
  ::rust::Vec<PlacementInstance> result;
  if (macro_masters.empty()) return result;
  for (const auto id : design.netlistStorage().instances()) {
    const auto& instance = design.netlistStorage().instance(id);
    if (macro_masters.contains(instance.master.packed())) {
      result.push_back(summarize_placement(design, id, instance, masters.get<const eccdb::LibraryCellMaster>(instance.master.entity())));
    }
  }
  std::ranges::sort(result, [](const auto& left, const auto& right) {
    return std::string_view(left.name.data(), left.name.size()) < std::string_view(right.name.data(), right.name.size());
  });
  return result;
}

uint64_t Session::revision() const noexcept
{
  return impl_->context.revision() + impl_->staging_revision;
}

PlacementHistoryStats Session::placement_history_stats() const
{
  return {.revision = revision(),
          .geometry_epoch = geometry_epoch(),
          .undo_transactions = impl_->undo_placements.size(),
          .redo_transactions = impl_->redo_placements.size(),
          .saved_instance_origins = impl_->saved_placements.size(),
          .staged_slots = impl_->stage_slots.size()};
}

uint64_t Session::geometry_epoch() const noexcept
{
  return impl_->context.design().routingStorage().geometryEpoch();
}

UnplacedStdcellStaging Session::unplaced_stdcell_staging() const
{
  UnplacedStdcellStaging result{};
  const auto& design = impl_->context.design();
  if (!impl_->context.library()) return result;
  const auto& netlist = design.netlistStorage();
  const auto& library = design.libraryRegistry().registry();
  for (const auto id : netlist.instances()) {
    const auto& instance = netlist.instance(id);
    if (instance.placement_status != eccdb::DesignPlacementStatus::kUnplaced) continue;
    const auto* master = library.try_get<const eccdb::LibraryCellMaster>(instance.master.entity());
    if (!master || block_master(*master)) continue;
    ++result.count;
    const auto area = uint64_t{master->width} * master->height;
    const auto available = static_cast<uint64_t>(INT64_MAX - result.area_dbu);
    result.area_dbu += static_cast<int64_t>(std::min(area, available));
  }
  return result;
}

void Session::initialize_macro_staging(rust::Slice<const StagedMacroSlot> slots)
{
  if (impl_->staging_initialized || !impl_->undo_placements.empty()) {
    throw std::logic_error("macro staging must be initialized before editing");
  }
  Impl::StageSlots initial(slots.begin(), slots.end());
  impl_->saved_stage_slots = initial;
  impl_->stage_slots = std::move(initial);
  impl_->staging_initialized = true;
}

rust::Vec<StagedMacroSlot> Session::staged_macro_slots() const
{
  rust::Vec<StagedMacroSlot> result;
  const auto& netlist = impl_->context.design().netlistStorage();
  for (const auto& slot : impl_->stage_slots) {
    const auto id = netlist.findInstance(std::string_view(slot.name.data(), slot.name.size()));
    if (id && netlist.instance(id).placement_status == eccdb::DesignPlacementStatus::kUnplaced) {
      result.push_back(slot);
    }
  }
  return result;
}

std::vector<Session::Impl::MacroCandidate> Session::Impl::macro_candidates(const QueryRect& bounds) const
{
  using namespace eccdb;
  std::vector<MacroCandidate> result;
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto intersects = [&](const QueryRect& rect) {
    return rect.ll_x <= bounds.ur_x && rect.ur_x >= bounds.ll_x
           && rect.ll_y <= bounds.ur_y && rect.ur_y >= bounds.ll_y;
  };
  for (const auto& slot : stage_slots) {
    if (!intersects(slot.bounds)) continue;
    const auto id = netlist.findInstance(std::string_view(slot.name.data(), slot.name.size()));
    if (id && netlist.instance(id).placement_status == DesignPlacementStatus::kUnplaced) {
      result.push_back({{instance_projection_id(id.packed()), slot.name, true}, slot.bounds});
    }
  }
  for (const auto id : context.design().instanceIndex().queryInstances({bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y})) {
    const auto& instance = netlist.instance(id);
    const auto* master = design.libraryRegistry().registry().try_get<const LibraryCellMaster>(instance.master.entity());
    if (!master || !block_master(*master)) continue;
    const auto placed = placedInstanceBounds(design.libraryRegistry(), instance);
    if (!placed) continue;
    const QueryRect rect{placed->ll_x, placed->ll_y, placed->ur_x, placed->ur_y};
    if (intersects(rect)) result.push_back({{instance_projection_id(id.packed()), instance.name, false}, rect});
  }
  return result;
}

rust::Vec<MacroHit> Session::pick_macro(int32_t x, int32_t y, int32_t tolerance) const
{
  const auto extent = std::max(tolerance, 0);
  const auto clamp = [](int64_t value) { return static_cast<int32_t>(std::clamp(value, int64_t{INT32_MIN}, int64_t{INT32_MAX})); };
  auto candidates = impl_->macro_candidates({clamp(int64_t{x} - extent), clamp(int64_t{y} - extent),
                                             clamp(int64_t{x} + extent), clamp(int64_t{y} + extent)});
  const auto score = [](const Impl::MacroCandidate& candidate) {
    const auto& rect = candidate.bounds;
    return std::pair{uint64_t(int64_t{rect.ur_x} - rect.ll_x) * uint64_t(int64_t{rect.ur_y} - rect.ll_y), candidate.hit.id};
  };
  rust::Vec<MacroHit> result;
  if (!candidates.empty()) {
    // Preserve manifest order for overlapping slot hit tolerances.
    auto selected = candidates.front().hit.staged ? candidates.begin() : std::ranges::min_element(candidates, {}, score);
    result.push_back(std::move(selected->hit));
  }
  return result;
}

rust::Vec<MacroHit> Session::macros_in(const QueryRect& bounds) const
{
  auto candidates = impl_->macro_candidates(bounds);
  std::ranges::sort(candidates, [](const auto& left, const auto& right) {
    const auto& a = left.hit;
    const auto& b = right.hit;
    return std::pair{a.staged, std::string_view(a.name.data(), a.name.size())}
           < std::pair{b.staged, std::string_view(b.name.data(), b.name.size())};
  });
  rust::Vec<MacroHit> result;
  result.reserve(candidates.size());
  for (auto& candidate : candidates) result.push_back(std::move(candidate.hit));
  return result;
}

Session::Impl::PlacementTransaction Session::Impl::prepare_placements(
    const PlacementArea& area, rust::Slice<const PlacementChange> changes,
    rust::Slice<const StagedMacroSlot> staged_moves) const
{
  using namespace eccdb;
  PlacementTransaction result;
  auto& before = result.before;
  auto& next = result.after;
  std::unordered_set<uint32_t> moving;
  next.reserve(changes.size());
  before.reserve(changes.size());
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto contained = [](const QueryRect& a, const QueryRect& b) {
    return a.ll_x >= b.ll_x && a.ll_y >= b.ll_y && a.ur_x <= b.ur_x && a.ur_y <= b.ur_y;
  };
  const auto overlaps = [](const QueryRect& a, const QueryRect& b) {
    return a.ll_x < b.ur_x && a.ur_x > b.ll_x && a.ll_y < b.ur_y && a.ur_y > b.ll_y;
  };
  std::vector<std::pair<DesignInstanceId, QueryRect>> projected;
  for (const auto& change : changes) {
    const std::string_view name(change.name.data(), change.name.size());
    const auto id = netlist.findInstance(name);
    if (!id || !moving.insert(id.packed()).second) throw std::invalid_argument("invalid or duplicate instance: " + std::string(name));
    const auto& previous = netlist.instance(id);
    const auto* master = design.libraryRegistry().registry().try_get<const LibraryCellMaster>(previous.master.entity());
    if (!master) throw std::invalid_argument("missing library master for " + std::string(name));
    if (change.status > static_cast<uint8_t>(DesignPlacementStatus::kCover)) {
      throw std::invalid_argument("invalid placement status for " + std::string(name));
    }
    auto status = static_cast<DesignPlacementStatus>(change.status);
    auto origin = previous.origin;
    auto orientation = previous.orientation;
    if (!change.status_only) {
      orientation = placement_orientation({change.orientation.data(), change.orientation.size()}, name);
      origin = {change.bounds.ll_x, change.bounds.ll_y};
      const auto width = isQuarterTurnOrientation(orientation) ? master->height : master->width;
      const auto height = isQuarterTurnOrientation(orientation) ? master->width : master->height;
      if (int64_t{origin.x} + width != change.bounds.ur_x || int64_t{origin.y} + height != change.bounds.ur_y) {
        throw std::invalid_argument("placement dimensions do not match the master for " + std::string(name));
      }
    }
    if (status != DesignPlacementStatus::kUnplaced && (!change.status_only || previous.placement_status == DesignPlacementStatus::kUnplaced)) {
      const auto width = isQuarterTurnOrientation(orientation) ? master->height : master->width;
      const auto height = isQuarterTurnOrientation(orientation) ? master->width : master->height;
      const auto right = int64_t{origin.x} + width;
      const auto top = int64_t{origin.y} + height;
      if (right > INT32_MAX || top > INT32_MAX) throw std::invalid_argument("placement exceeds DBU range for " + std::string(name));
      const QueryRect proposed{origin.x, origin.y, static_cast<int32_t>(right), static_cast<int32_t>(top)};
      if ((!area.has_core && !area.has_die) || !contained(proposed, area.has_core ? area.core : area.die)) {
        throw std::invalid_argument("placement is outside the core for " + std::string(name));
      }
      projected.emplace_back(id, proposed);
    }
    next.push_back({id, origin, orientation, status});
    before.push_back({id, previous.origin, previous.orientation, previous.placement_status});
  }
  for (std::size_t index = 0; index < projected.size(); ++index) {
    const auto& [id, bounds] = projected[index];
    for (std::size_t other = 0; other < index; ++other) {
      if (overlaps(bounds, projected[other].second)) {
        throw std::invalid_argument(netlist.instance(id).name + " overlaps " + netlist.instance(projected[other].first).name);
      }
    }
    for (const auto other : context.design().instanceIndex().queryInstances({bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y})) {
      const auto changed = std::ranges::find(next, other, &InstancePlacement::instance);
      if (changed != next.end()) {
        if (std::ranges::find(projected, other, &decltype(projected)::value_type::first) != projected.end()
            || changed->status == DesignPlacementStatus::kUnplaced) continue;
      }
      const auto& instance = netlist.instance(other);
      const auto other_bounds = placedInstanceBounds(design.libraryRegistry(), instance);
      if (other_bounds && overlaps(bounds, {other_bounds->ll_x, other_bounds->ll_y, other_bounds->ur_x, other_bounds->ur_y})) {
        throw std::invalid_argument(netlist.instance(id).name + " overlaps " + instance.name);
      }
    }
  }
  if (staging_initialized) {
    const auto name_view = [](const rust::String& name) { return std::string_view{name.data(), name.size()}; };
    using NamedBounds = std::pair<std::string_view, QueryRect>;
    std::vector<NamedBounds> candidates;
    for (const auto& [id, bounds] : projected) candidates.emplace_back(netlist.instance(id).name, bounds);
    const auto reject_overlap = [&](const NamedBounds& target, const NamedBounds& obstacle) {
      if (overlaps(target.second, obstacle.second)) {
        throw std::invalid_argument(std::string(target.first) + " overlaps staged macro " + std::string(obstacle.first));
      }
    };
    const auto stage_after = [&]() -> StageSlots& {
      if (!result.staged_after) {
        result.staged_before = stage_slots;
        result.staged_after = stage_slots;
      }
      return *result.staged_after;
    };
    for (const auto& stage : staged_moves) {
      const auto name = name_view(stage.name);
      const auto id = netlist.findInstance(name);
      const auto existing = std::ranges::find(stage_slots, stage.name, &StagedMacroSlot::name);
      if (!id || existing == stage_slots.end() || netlist.instance(id).placement_status != DesignPlacementStatus::kUnplaced
          || !moving.insert(id.packed()).second) {
        throw std::invalid_argument("invalid or duplicate staged macro: " + std::string(name));
      }
      const auto& instance = netlist.instance(id);
      const auto& master = design.libraryRegistry().registry().get<const LibraryCellMaster>(instance.master.entity());
      const auto orientation = placement_orientation({stage.orientation.data(), stage.orientation.size()}, name);
      const auto width = isQuarterTurnOrientation(orientation) ? master.height : master.width;
      const auto height = isQuarterTurnOrientation(orientation) ? master.width : master.height;
      if (int64_t{stage.bounds.ur_x} - stage.bounds.ll_x != width
          || int64_t{stage.bounds.ur_y} - stage.bounds.ll_y != height) {
        throw std::invalid_argument("placement dimensions do not match the master for " + std::string(name));
      }
      const NamedBounds target{name, stage.bounds};
      for (const auto& candidate : candidates) reject_overlap(target, candidate);
      candidates.push_back(target);
      const auto& old = existing->bounds;
      if (existing->orientation != stage.orientation || old.ll_x != stage.bounds.ll_x || old.ll_y != stage.bounds.ll_y
          || old.ur_x != stage.bounds.ur_x || old.ur_y != stage.bounds.ur_y) {
        stage_after()[static_cast<std::size_t>(existing - stage_slots.begin())] = stage;
      }
    }
    for (const auto& slot : stage_slots) {
      const auto name = name_view(slot.name);
      const auto id = netlist.findInstance(name);
      if (!id || moving.contains(id.packed()) || netlist.instance(id).placement_status != DesignPlacementStatus::kUnplaced) continue;
      for (const auto& target : candidates) reject_overlap(target, {name, slot.bounds});
    }
    for (const auto& placement : next) {
      const auto& instance = netlist.instance(placement.instance);
      if (placement.status != DesignPlacementStatus::kUnplaced || instance.placement_status == DesignPlacementStatus::kUnplaced) continue;
      const auto* master = design.libraryRegistry().registry().try_get<const LibraryCellMaster>(instance.master.entity());
      if (!master || !block_master(*master)) continue;
      auto& slots = stage_after();
      if (std::ranges::any_of(slots, [&](const auto& slot) { return name_view(slot.name) == instance.name; })) continue;
      const auto width = isQuarterTurnOrientation(placement.orientation) ? master->height : master->width;
      const auto height = isQuarterTurnOrientation(placement.orientation) ? master->width : master->height;
      const auto& boundary = area.has_die ? area.die : area.core;
      int64_t right = boundary.ll_x;
      for (const auto& slot : slots) right = std::min(right, int64_t{slot.bounds.ll_x} - std::max(width, height) / 10);
      const auto left = right - width;
      const auto top = int64_t{boundary.ll_y} + height;
      if (left < INT32_MIN || top > INT32_MAX) throw std::invalid_argument("staging slot exceeds DBU range for " + instance.name);
      const auto orientation = kPlacementOrientations.at(static_cast<uint8_t>(placement.orientation));
      slots.push_back({instance.name, rust::String{orientation.data(), orientation.size()},
                       {static_cast<int32_t>(left), boundary.ll_y, static_cast<int32_t>(right), static_cast<int32_t>(top)}});
    }
  } else if (!staged_moves.empty()) {
    throw std::logic_error("macro staging is unavailable");
  }
  return result;
}

void Session::initialize_saved_macro_origins(rust::Slice<const SavedMacroOrigin> origins, uint32_t manifest_dbu)
{
  using namespace eccdb;
  if (!impl_->undo_placements.empty() || !impl_->redo_placements.empty() || !impl_->saved_placements.empty()) {
    throw std::logic_error("saved macro locations must be loaded before editing");
  }
  const auto& design = impl_->context.design();
  const auto& netlist = design.netlistStorage();
  std::vector<PlacementChange> changes;
  changes.reserve(origins.size());
  const auto& global = design.globalStorage();
  const auto units = global.hasInfo() ? global.info().database_units_per_micron : 0;
  if (manifest_dbu != 0 && (units <= 0 || manifest_dbu != static_cast<uint32_t>(units))) {
    throw std::invalid_argument("saved macro DBU scale differs from the ECCDB design");
  }
  for (const auto& saved : origins) {
    const std::string_view name(saved.name.data(), saved.name.size());
    const auto id = netlist.findInstance(name);
    if (!id) throw std::invalid_argument("unknown saved macro " + std::string(name));
    const auto& instance = netlist.instance(id);
    // Workspace Tcl is the committed edit handoff. The stage snapshot can
    // still hold coordinates from before that save. Legacy slot origins
    // only supplement a snapshot that has not placed the macro.
    if (!saved.in_microns && instance.placement_status != DesignPlacementStatus::kUnplaced) continue;
    const auto* master = design.libraryRegistry().registry().try_get<const LibraryCellMaster>(instance.master.entity());
    if (!master || !block_master(*master)) {
      throw std::invalid_argument("saved instance is not a block macro: " + std::string(name));
    }
    const auto orientation = placement_orientation({saved.orientation.data(), saved.orientation.size()}, name);
    const auto quarter_turned = isQuarterTurnOrientation(orientation);
    if (saved.in_microns && units <= 0) throw std::invalid_argument("invalid ECCDB DBU scale for saved macros");
    const auto scale = saved.in_microns ? units : 1;
    const auto coordinate = [&](double value) {
      const auto scaled = value * scale;
      // Match the workspace handoff's Math.round, including negative ties.
      auto rounded = std::floor(scaled);
      if (scaled - rounded >= 0.5) ++rounded;
      if (!std::isfinite(rounded) || rounded < INT32_MIN || rounded > INT32_MAX) {
        throw std::invalid_argument("saved macro exceeds DBU range: " + std::string(name));
      }
      return static_cast<int32_t>(rounded);
    };
    const auto x = coordinate(saved.x);
    const auto y = coordinate(saved.y);
    const auto right = int64_t{x} + (quarter_turned ? master->height : master->width);
    const auto top = int64_t{y} + (quarter_turned ? master->width : master->height);
    if (right > INT32_MAX || top > INT32_MAX) {
      throw std::invalid_argument("saved macro exceeds DBU range: " + std::string(name));
    }
    const bool same_geometry = instance.placement_status != DesignPlacementStatus::kUnplaced
                               && instance.origin.x == x && instance.origin.y == y && instance.orientation == orientation;
    changes.push_back({saved.name, saved.orientation, static_cast<uint8_t>(DesignPlacementStatus::kFixed),
                       {x, y, static_cast<int32_t>(right), static_cast<int32_t>(top)}, same_geometry});
  }
  if (changes.empty()) return;
  const auto expected = revision();
  const auto prepared = impl_->prepare_placements(placement_area(), {changes.data(), changes.size()});
  InstanceService{impl_->context}.placeBatch(prepared.after);
  if (revision() != expected) impl_->overview.reset();
}

QueryRect Session::preview_route_translation(uint64_t expected, uint64_t shape, int32_t dx, int32_t dy) const
{
  const auto freeze = impl_->context.freezeReads();
  if (expected != revision()) throw std::runtime_error("layout changed since the edit began");
  const auto bounds = route_contacts::validate(*impl_, {eccdb::ShapeHandle{shape}, dx, dy});
  return {bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y};
}

uint64_t Session::apply_route_translation(uint64_t expected, uint64_t shape, int32_t dx, int32_t dy)
{
  const auto write = impl_->context.writeGuard();
  if (expected != revision()) throw std::runtime_error("layout changed since the edit began");
  const eccdb::RouteTranslation move{eccdb::ShapeHandle{shape}, dx, dy};
  route_contacts::validate(*impl_, move);
  if (!dx && !dy) return revision();
  impl_->undo_placements.reserve(impl_->undo_placements.size() + 1);
  auto& undo = impl_->route_undo;
  const auto [entry, inserted] = undo.try_emplace(shape, eccdb::RouteTranslation{move.shape, 0, 0});
  try {
    eccdb::RoutingService{impl_->context}.translateRoutes({&move, 1});
  } catch (...) {
    if (inserted) undo.erase(entry);
    throw;
  }
  entry->second.dx -= move.dx;
  entry->second.dy -= move.dy;
  if (!entry->second.dx && !entry->second.dy) undo.erase(entry);
  impl_->undo_placements.emplace_back().route = move;
  impl_->redo_placements.clear();
  impl_->overview.reset();
  return revision();
}

void Session::validate_placements(uint64_t expected, rust::Slice<const PlacementChange> changes,
                                  rust::Slice<const StagedMacroSlot> staged_moves) const
{
  if (expected != revision()) throw std::runtime_error("layout changed since the edit began");
  static_cast<void>(impl_->prepare_placements(placement_area(), changes, staged_moves));
}

uint64_t Session::apply_placements(uint64_t expected, rust::Slice<const PlacementChange> changes,
                                   rust::Slice<const StagedMacroSlot> staged_moves)
{
  using namespace eccdb;
  if (expected != revision()) throw std::runtime_error("layout changed since the edit began");
  auto transaction = impl_->prepare_placements(placement_area(), changes, staged_moves);
  auto saved = impl_->saved_placements;
  for (const auto& placement : transaction.before) saved.try_emplace(placement.instance.packed(), placement);
  auto slots = transaction.staged_after;
  impl_->undo_placements.reserve(impl_->undo_placements.size() + 1);
  InstanceService{impl_->context}.placeBatch(transaction.after);
  const bool eccdb_changed = revision() != expected;
  if (slots) {
    impl_->stage_slots.swap(*slots);
    ++impl_->staging_revision;
  }
  if (eccdb_changed || slots) {
    impl_->saved_placements.swap(saved);
    impl_->undo_placements.push_back(std::move(transaction));
    impl_->redo_placements.clear();
    if (eccdb_changed) impl_->overview.reset();
  }
  return revision();
}

uint64_t Session::step_placement_history(uint64_t expected, bool redo)
{
  if (expected != revision()) throw std::runtime_error("layout changed since the edit began");
  auto& source = redo ? impl_->redo_placements : impl_->undo_placements;
  auto& destination = redo ? impl_->undo_placements : impl_->redo_placements;
  if (source.empty()) return expected;
  destination.reserve(destination.size() + 1);
  const auto& transaction = source.back();
  auto slots = redo ? transaction.staged_after : transaction.staged_before;
  if (transaction.route) {
    // Undo the accepted operation exactly, even if it created a new contact.
    const auto write = impl_->context.writeGuard();
    auto move = *transaction.route;
    if (!redo) {
      move.dx = -move.dx;
      move.dy = -move.dy;
    }
    const auto [entry, inserted] = impl_->route_undo.try_emplace(
        move.shape.raw, eccdb::RouteTranslation{move.shape, 0, 0});
    try {
      eccdb::RoutingService{impl_->context}.translateRoutes({&move, 1});
    } catch (...) {
      if (inserted) impl_->route_undo.erase(entry);
      throw;
    }
    entry->second.dx -= move.dx;
    entry->second.dy -= move.dy;
    if (!entry->second.dx && !entry->second.dy) impl_->route_undo.erase(entry);
  } else {
    eccdb::InstanceService{impl_->context}.placeBatch(redo ? transaction.after : transaction.before);
  }
  const bool eccdb_changed = revision() != expected;
  if (slots) {
    impl_->stage_slots.swap(*slots);
    ++impl_->staging_revision;
  }
  destination.push_back(std::move(source.back()));
  source.pop_back();
  if (eccdb_changed) impl_->overview.reset();
  return revision();
}

uint64_t Session::discard_placements(uint64_t expected)
{
  const auto write = impl_->context.writeGuard();
  if (expected != revision()) throw std::runtime_error("layout changed since the edit began");
  eccdb::RoutingService routing{impl_->context};
  std::vector<eccdb::RouteTranslation> routes;
  routes.reserve(impl_->route_undo.size());
  for (const auto& [_, move] : impl_->route_undo) {
    static_cast<void>(routing.previewTranslation(move));
    routes.push_back(move);
  }
  std::vector<eccdb::InstancePlacement> saved;
  saved.reserve(impl_->saved_placements.size());
  for (const auto& entry : impl_->saved_placements) saved.push_back(entry.second);
  auto slots = impl_->saved_stage_slots;
  const bool staged_changed = std::ranges::any_of(impl_->undo_placements, [](const auto& edit) {
    return edit.staged_before.has_value();
  });
  eccdb::InstanceService{impl_->context}.placeBatch(saved);
  if (!routes.empty()) routing.translateRoutes(routes);
  const bool eccdb_changed = revision() != expected;
  if (staged_changed) {
    impl_->stage_slots.swap(slots);
    ++impl_->staging_revision;
  }
  impl_->saved_placements.clear();
  impl_->route_undo.clear();
  impl_->undo_placements.clear();
  impl_->redo_placements.clear();
  if (eccdb_changed) impl_->overview.reset();
  return revision();
}

void Session::mark_placements_saved(uint64_t expected)
{
  if (expected != revision()) throw std::runtime_error("layout changed during save");
  impl_->saved_stage_slots = impl_->stage_slots;
  impl_->saved_placements.clear();
  impl_->route_undo.clear();
  impl_->undo_placements.clear();
  impl_->redo_placements.clear();
}

bool Session::is_special_route(uint64_t shape) const
{
  const auto& design = impl_->context.design();
  const auto& storage = design.routingStorage();
  return design.netlistStorage().isSpecialNet(storage.wire(storage.shape(eccdb::ShapeHandle{shape}).wire).net);
}

bool Session::has_route_changes() const { return !impl_->route_undo.empty(); }

void Session::stage_route_snapshot(uint64_t expected, ::rust::Str path) const
{
  using namespace eccdb::binary_v3;
  if (expected != revision()) throw std::runtime_error("layout changed during save");
  if (!has_route_changes() || !impl_->saved_placements.empty())
    throw std::invalid_argument("A workspace route save requires only routing edits");
  const std::filesystem::path output{std::string(path.data(), path.size())};
  if (output.empty() || std::filesystem::exists(std::filesystem::symlink_status(output)))
    throw std::invalid_argument("Invalid or occupied route staging path");
  // BinaryV3Archive freezes reads and atomically renames its pending file.
  // Only ECC's successful publication receipt may clear undo/dirty state.
  BinaryV3Archive::save(output, *impl_->source, BinaryDomainKind::kBundle, {.codec = BinaryCodec::kNone});
}

void Session::save_placement_snapshot(uint64_t expected, ::rust::Str path)
{
  using namespace eccdb::binary_v3;
  if (expected != revision()) throw std::runtime_error("layout changed during save");
  const std::filesystem::path output{std::string(path.data(), path.size())};
  if (output.empty()) throw std::invalid_argument("snapshot output path is empty");
  const auto sidecar = bus_detail::saved_bus_metadata_path(output);
  if (std::filesystem::exists(output) || std::filesystem::exists(std::filesystem::symlink_status(sidecar))) {
    throw std::runtime_error("ECCDB output or its Bus attachment already exists");
  }
  const bool three_files = impl_->save_format == Impl::SnapshotFormat::kThreeFiles;
  const auto save_v3 = [&](const std::filesystem::path& destination) {
    BinaryV3Archive::save(destination, *impl_->source,
                          BinaryDomainKind::kBundle, {.codec = BinaryCodec::kNone});
  };
  if (!three_files && !impl_->has_bus_metadata) {
    save_v3(output);
  } else {
    const auto parent = output.parent_path().empty() ? std::filesystem::path{"."} : output.parent_path();
    std::filesystem::create_directories(parent);
    static std::atomic_uint64_t save_sequence{0};
    auto staging = output;
    staging += ".staging-" + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count())
        + "-" + std::to_string(save_sequence.fetch_add(1, std::memory_order_relaxed));
    if (!std::filesystem::create_directory(staging)) throw std::runtime_error("ECCDB staging path already exists");
    struct Cleanup {
      const std::filesystem::path& path;
      ~Cleanup()
      {
        std::error_code ignored;
        std::filesystem::remove_all(path, ignored);
      }
    } cleanup{staging};
    const auto design = staging / "design.edb";
    const auto attachment = bus_detail::saved_bus_metadata_path(design);
    if (three_files) {
      eccdb::Database::writeBinary(*impl_->source, {staging / "tech.edb", staging / "library.edb", design});
      if (impl_->has_bus_metadata) {
        bus_detail::write_bus_metadata(attachment, impl_->bus_metadata);
      }
      std::filesystem::rename(staging, output);
    } else {
      save_v3(design);
      bus_detail::write_bus_metadata(attachment, impl_->bus_metadata);
      // Publish the immutable attachment first. A design published by this
      // save is never visible before its attachment, and links cannot overwrite.
      std::filesystem::create_hard_link(attachment, sidecar);
      try {
        std::filesystem::create_hard_link(design, output);
      } catch (...) {
        std::error_code ignored;
        std::filesystem::remove(sidecar, ignored);
        throw;
      }
    }
  }
  mark_placements_saved(expected);
}

namespace {

void append_timing_shape(::rust::Vec<ReplayNetShape>& shapes, uint64_t layer, eccdb::Rect bounds,
                         uint64_t via_id = UINT64_MAX, uint64_t entity_id = UINT64_MAX)
{
  if (bounds.isValid()) {
    shapes.push_back({layer, via_id, entity_id, {bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y}});
  }
}

TimingNetGeometry collect_timing_net_geometry(const eccdb::DesignStore& design, const DefFloorplanProjection& projection,
                                             eccdb::DesignNetId net,
                                             std::size_t limit, bool include_special_wires)
{
  TimingNetGeometry result{};
  if (!net) return result;
  const auto& routing = design.routingStorage();
  const bool regular = !design.netlistStorage().isSpecialNet(net);
  const auto append = [&](uint64_t layer, eccdb::Rect bounds, uint64_t via_id, uint64_t id) {
    if (!bounds.isValid()) return;
    if (result.shapes.size() == limit) {
      result.truncated = true;
      return;
    }
    append_timing_shape(result.shapes, layer, bounds, via_id, id);
  };
  const auto visit = [&](eccdb::ShapeHandle id) {
    if (result.truncated || !routing.contains(id)) return;
    if (design.routingStorage().forEachViaLayerBounds(id, [&](eccdb::TechLayerId layer, eccdb::Rect bounds) {
          append(layer.packed(), bounds, id.packed(), id.packed());
        })) {
      return;
    }
    const auto shape = routing.shape(id);
    if ((!regular && !include_special_wires) || eccdb::routeShapeKind(shape) == eccdb::GeometryShapeKind::kPoint) return;
    append(shape.layer ? shape.layer.packed() : 0, routing.shapeBoundingBox(id), UINT64_MAX, id.packed());
  };
  for (const auto wire : routing.wireIds(net)) {
    routing.forEachShapeId(wire, visit);
    if (result.truncated) return result;
  }
  projection.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignNet), net.packed(), [&](const auto& ref) {
    if (result.truncated) return false;
    const auto source = projection.find(ref.id);
    if (source->via_payload) {
      source->visit_layer_bounds([&](uint64_t layer, eccdb::Rect bounds) { append(layer, bounds, ref.id, ref.id); });
    } else if (regular || include_special_wires) {
      append(ref.layer, ref.bounds, UINT64_MAX, ref.id);
    }
    return !result.truncated;
  });
  return result;
}

}  // namespace

namespace {

TimingEndpoint query_timing_endpoint(const eccdb::DatabaseContext& context,
                                    const DefFloorplanProjection& projection,
                                    ::rust::Str instance, ::rust::Str pin)
{

  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const std::string_view pin_name(pin.data(), pin.size());
  TimingEndpoint result{};
  eccdb::DesignNetId net;
  if (instance.empty()) {
    const auto id = netlist.findBlockTerm(pin_name);
    if (!id) return result;
    const auto& term = netlist.blockTerm(id);
    net = term.net ? term.net : term.special_net;
    netlist.forEachBlockPin(id, [&](eccdb::DesignBlockPinId pin, const eccdb::DesignBlockPin&) {
      projection.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignBlockPin), pin.packed(), [&](const auto& ref) {
        const auto shape = projection.find(ref.id);
        if (shape && shape->via_payload) {
          for (const auto& [layer, bounds] : shape->via_layers) append_timing_shape(result.shapes, layer, bounds);
        } else if (shape) {
          append_timing_shape(result.shapes, ref.layer, ref.bounds);
        }
        return true;
      });
    });
  } else {
    const auto inst = netlist.findInstance({instance.data(), instance.size()});
    if (!inst) return result;
    const auto bounds = eccdb::placedInstanceBounds(design.libraryRegistry(), netlist.instance(inst));
    if (bounds) {
      result.has_instance_bounds = true;
      result.instance_bounds = {bounds->ll_x, bounds->ll_y, bounds->ur_x, bounds->ur_y};
    }
    const auto id = netlist.findInstanceTerm(inst, pin_name);
    if (!id) return result;
    const auto& term = netlist.instanceTerm(id);
    net = term.net ? term.net : term.special_net;
    if (result.has_instance_bounds) {
      project_instance_pin(context, id).visit(
          [&](const PinKey&, uint64_t, uint64_t layer, uint32_t, eccdb::Rect bounds,
              std::span<const eccdb::Point>, std::optional<std::size_t>) {
            append_timing_shape(result.shapes, layer, bounds);
          });
    }
  }
  if (net) result.net = netlist.net(net).name;
  return result;

}

}  // namespace

namespace {

template <typename Visit>
void visit_clock_block_pin_shapes(const eccdb::DesignStore& design, const DefFloorplanProjection& projection,
                                  eccdb::DesignBlockTermId term, Visit visit)
{
  for (const auto pin : design.netlistStorage().blockPins(term)) {
    if (!projection.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignBlockPin), pin.packed(),
                                [&](const auto& shape) { return visit(shape.id); })) return;
  }
}

bool clock_instance_pin_has_bounds(const eccdb::DatabaseContext& context,
                                  eccdb::DesignInstanceTermId term)
{
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto& instance = netlist.instance(netlist.instanceTerm(term).instance);
  if (!eccdb::placedInstanceBounds(design.libraryRegistry(), instance)) return false;
  return project_instance_pin(context, term).bounds().has_value();
}

}  // namespace

::rust::Vec<uint64_t> Session::clock_endpoint_shapes(::rust::Str instance, ::rust::Str pin) const
{
  const auto& design = impl_->context.design();
  const auto& netlist = design.netlistStorage();
  const auto pin_name = std::string_view(pin.data(), pin.size());
  ::rust::Vec<uint64_t> result;
  if (instance.empty()) {
    if (const auto term = netlist.findBlockTerm(pin_name)) {
      visit_clock_block_pin_shapes(design, impl_->def_floorplan, term, [&](uint64_t id) {
        result.push_back(id);
        return true;
      });
    }
    return result;
  }
  const auto id = netlist.findInstance({instance.data(), instance.size()});
  if (!id) return result;
  const auto term = netlist.findInstanceTerm(id, pin_name);
  if (term && clock_instance_pin_has_bounds(impl_->context, term)) {
    result.push_back(impl_->pin_id(pin_term_key(term)));
  }
  return result;
}

::rust::Vec<uint64_t> Session::clock_net_shapes(::rust::Str name, std::size_t limit) const
{
  const auto& design = impl_->context.design();
  const auto& netlist = design.netlistStorage();
  const std::string_view key(name.data(), name.size());
  const std::array nets{netlist.findRegularNet(key), netlist.findSpecialNet(key)};
  ::rust::Vec<uint64_t> result;
  std::unordered_set<uint64_t> seen;
  const auto append = [&](uint64_t id) {
    if (result.size() == limit) return false;
    if (seen.insert(id).second) result.push_back(id);
    return result.size() < limit;
  };

  // Keep positioned endpoints in the result even when a net is unrouted.
  for (const auto net : nets) {
    if (!net) continue;
    for (const auto term : netlist.blockTerms(net)) {
      if (result.size() == limit) return result;
      visit_clock_block_pin_shapes(design, impl_->def_floorplan, term, append);
    }
    for (const auto term : netlist.instanceTerms(net)) {
      if (result.size() == limit) return result;
      if (clock_instance_pin_has_bounds(impl_->context, term)) {
        append(impl_->pin_id(pin_term_key(term)));
      }
    }
  }
  for (const auto net : nets) {
    if (!net) continue;
    if (result.size() == limit) break;
    const auto route = collect_timing_net_geometry(design, impl_->def_floorplan, net, limit - result.size(), true);
    for (const auto& shape : route.shapes) {
      if (!append(shape.entity_id)) break;
    }
  }
  return result;
}

TimingEndpoint Session::timing_endpoint(::rust::Str instance, ::rust::Str pin) const
{
  return query_timing_endpoint(impl_->context, impl_->def_floorplan, instance, pin);
}

::rust::Vec<TimingEndpoint> Session::timing_endpoints(
    ::rust::Slice<const TimingEndpointRequest> requests) const
{
  ::rust::Vec<TimingEndpoint> result;
  result.reserve(requests.size());
  for (const auto& request : requests) {
    result.push_back(query_timing_endpoint(impl_->context, impl_->def_floorplan, request.instance, request.pin));
  }
  return result;
}

TimingNetGeometry Session::timing_net_geometry(::rust::Str name, std::size_t limit) const
{
  const auto& design = impl_->context.design();
  return collect_timing_net_geometry(design, impl_->def_floorplan,
      design.netlistStorage().findNet({name.data(), name.size()}), limit, true);
}

SelectionConnectivity Session::timing_instance_connectivity(::rust::Str instance) const
{
  return named_connectivity(ConnectivityScope::Instance, instance, std::numeric_limits<std::size_t>::max());
}

::rust::Vec<ResolvedReplayNet> Session::resolve_replay_nets(::rust::Slice<const ::rust::String> names) const
{
  const auto& design = impl_->context.design();
  const auto& netlist = design.netlistStorage();
  const auto unescape = [](std::string_view name) {
    std::string alias(name);
    std::erase(alias, '\\');
    return alias;
  };
  using eccdb::DesignNetId;
  std::vector<DesignNetId> net_ids;
  net_ids.reserve(names.size());
  std::unordered_map<std::string, DesignNetId> aliases;
  for (const auto& name : names) {
    const std::string_view key(name.data(), name.size());
    const auto id = netlist.findNet(key);
    net_ids.push_back(id);
    if (!id) aliases.try_emplace(unescape(key));
  }
  if (!aliases.empty()) {
    std::set<std::string> ambiguous;
    const auto register_name = [&](DesignNetId id, const eccdb::DesignNet& net) {
      const auto it = aliases.find(unescape(net.name));
      if (it == aliases.end()) return;
      if (it->second && netlist.net(it->second).name != net.name) {
        ambiguous.insert(it->first);
      } else if (!it->second || !netlist.isSpecialNet(id)) {
        it->second = id;
      }
    };
    netlist.forEachRegularNet(register_name);
    netlist.forEachSpecialNet(register_name);
    for (const auto& name : ambiguous) aliases.erase(name);
    for (std::size_t index = 0; index < names.size(); ++index) {
      if (net_ids[index]) continue;
      const auto& name = names[index];
      const auto it = aliases.find(unescape(std::string_view(name.data(), name.size())));
      if (it != aliases.end()) net_ids[index] = it->second;
    }
  }

  ::rust::Vec<ResolvedReplayNet> result;
  result.reserve(net_ids.size());
  std::set<uint64_t> emitted_geometry;
  for (const auto net : net_ids) {
    ResolvedReplayNet row{};
    row.id = net ? static_cast<uint64_t>(net.packed()) : UINT64_MAX;
    if (net && emitted_geometry.insert(net.packed()).second) {
      row.shapes = collect_timing_net_geometry(design, impl_->def_floorplan,
          net, std::numeric_limits<std::size_t>::max(), false).shapes;
      for (const auto& shape : row.shapes) {
        const auto& b = shape.bounds;
        if (!row.has_bounds) {
          row.bounds = {b.ll_x, b.ll_y, b.ur_x, b.ur_y};
          row.has_bounds = true;
        } else {
          row.bounds = {std::min(row.bounds[0], b.ll_x), std::min(row.bounds[1], b.ll_y),
                        std::max(row.bounds[2], b.ur_x), std::max(row.bounds[3], b.ur_y)};
        }
      }
    }
    result.push_back(std::move(row));
  }
  return result;
}

bool is_replay_bundle(::rust::Str path)
{
  using eccdb::binary_v3::kMagic;
  const std::filesystem::path file(std::string(path.data(), path.size()));
  std::ifstream stream(file, std::ios::binary);
  if (!stream) throw std::runtime_error("cannot open Replay input: " + file.string());
  std::array<char, sizeof(kMagic)> magic{};
  stream.read(magic.data(), magic.size());
  if (stream.bad()) throw std::runtime_error("cannot read Replay input: " + file.string());
  return stream && std::equal(magic.begin(), magic.end(), std::begin(kMagic));
}

namespace {

ReplayClockTables project_clock_tables(const eccdb::ClockTreePack& clock)
{
  const auto copy = [](auto records) {
    const auto bytes = std::as_bytes(std::span{records});
    ::rust::Vec<uint8_t> result;
    result.reserve(bytes.size());
    for (const auto byte : bytes) result.push_back(std::to_integer<uint8_t>(byte));
    return result;
  };
  return {
      .present = true,
      .meta = copy(std::span{&clock.meta, 1}),
      .clocks = copy(std::span{clock.clocks}),
      .roots = copy(std::span{clock.roots}),
      .nodes = copy(std::span{clock.nodes}),
      .edges = copy(std::span{clock.edges}),
      .timing = copy(std::span{clock.timing}),
      .strings = copy(std::span{clock.strings}),
  };
}

}  // namespace

bool Session::has_clock_tree() const noexcept
{
  return impl_->source->findPack<eccdb::ClockTreePack>();
}

ReplayClockTables Session::clock_tables() const
{
  const auto* clock = impl_->source->findPack<eccdb::ClockTreePack>();
  return clock ? project_clock_tables(*clock) : ReplayClockTables{};
}

rust::Vec<ReplaySceneObject> Session::replay_scene_objects() const
{
  rust::Vec<ReplaySceneObject> result;
  ecc::replay::visitGeometry(eccdb::PhysicalDesignService{impl_->context},
      [&](std::string key, const nlohmann::json& object) {
        result.push_back(project_replay_scene_object(std::move(key), object));
      });
  return result;
}

ReplayClockTables read_replay_clock_tables(::rust::Str path)
{
  using namespace eccdb::binary_v3;
  BinaryV3Reader reader(std::filesystem::path(std::string(path.data(), path.size())));
  if (reader.header().domain_kind != static_cast<uint16_t>(BinaryDomainKind::kBundle)) {
    throw std::runtime_error("Replay clock data requires a self-contained Binary v3 bundle");
  }
  if (!reader.find(BinaryV3ChunkType::kPackClockTreePod)) return {};

  eccdb::ChipSession clock_session;
  detail::restorePack(reader.read(BinaryV3ChunkType::kPackClockTreePod), clock_session);
  const auto& clock = *clock_session.findPack<eccdb::ClockTreePack>();
  return project_clock_tables(clock);
}

ReplayLayoutMetadata read_replay_layout_metadata(::rust::Str path)
{
  using namespace eccdb::binary_v3;
  BinaryV3Reader reader(std::filesystem::path(std::string(path.data(), path.size())));
  if (reader.header().domain_kind != static_cast<uint16_t>(BinaryDomainKind::kBundle)) {
    throw std::runtime_error("Replay layout metadata requires a self-contained Binary v3 bundle");
  }
  const auto global_chunk = reader.read(BinaryV3ChunkType::kDesignGlobalPod);
  const auto global = detail::ChunkView(global_chunk.bytes).at<DesignGlobalPod>();
  ReplayLayoutMetadata result{};
  result.dbu_per_micron = static_cast<uint32_t>(std::max(global.dbu_per_micron, 0));
  const auto die = global.die_bbox;
  result.has_die = die.xl < die.xh && die.yl < die.yh;
  result.die = {die.xl, die.yl, die.xh, die.yh};

  if (!reader.find(BinaryV3ChunkType::kTechLayersPod)) return result;
  const auto layers_chunk = reader.read(BinaryV3ChunkType::kTechLayersPod);
  const auto stride = layers_chunk.entry.record_stride;
  if (stride != sizeof(TechLayerPod) || layers_chunk.bytes.size() % stride != 0) {
    throw std::runtime_error("invalid Binary v3 layer table stride");
  }
  const auto symbols_chunk = reader.read(BinaryV3ChunkType::kSymbolTable);
  const detail::ChunkView symbols(symbols_chunk.bytes);
  const auto table = symbols.at<SymbolTableHeader>();
  if (table.ranges.stride != sizeof(SymbolRange)) {
    throw std::runtime_error("invalid Binary v3 symbol table stride");
  }
  const detail::ChunkView ranges(symbols.slice(
      {table.ranges.offset, uint64_t{table.ranges.count} * table.ranges.stride}));
  const auto arena = symbols.slice(table.arena);
  const detail::ChunkView layers(layers_chunk.bytes);
  constexpr std::array<const char*, 6> types{"unknown", "routing", "cut", "implant", "masterslice", "other"};
  for (std::size_t offset = 0; offset < layers_chunk.bytes.size(); offset += stride) {
    const auto layer = layers.at<TechLayerPod>(offset);
    if (layer.name_sym >= table.ranges.count) throw std::runtime_error("invalid Binary v3 layer name index");
    const auto name = ranges.at<SymbolRange>(uint64_t{layer.name_sym} * table.ranges.stride);
    if (name.offset > arena.size() || name.length > arena.size() - name.offset) {
      throw std::runtime_error("invalid Binary v3 layer name range");
    }
    result.layers.push_back(ReplayLayerMetadata{
        .id = layer.id,
        .order = layer.order,
        .name = ::rust::String(arena.data() + name.offset, name.length),
        .layer_type = ::rust::String(types[layer.type < types.size() ? layer.type : 0]),
    });
  }
  return result;
}

ReplayLayoutMetadata Session::replay_layout_metadata() const
{
  using namespace eccdb;
  ReplayLayoutMetadata result{};
  const auto area = placement_area();
  result.has_die = area.has_die;
  result.die = area.die;
  const auto& global = impl_->context.design().globalStorage();
  if (global.hasInfo()) {
    result.dbu_per_micron = static_cast<uint32_t>(std::max(global.info().database_units_per_micron, 0));
  }
  const auto* tech = impl_->context.technology();
  if (!tech) return result;
  const auto& registry = tech->techRegistry().registry();
  for (const auto [entity, info] : registry.view<const TechLayerInfo>().each()) {
    const auto layer = TechLayerId{entity};
    const auto id = layer.packed();
    if (id > UINT32_MAX) throw std::runtime_error("Replay layer ID exceeds its supported range");
    const auto* type = registry.all_of<TechRoutingLayer>(entity) ? "routing"
                       : registry.all_of<TechCutLayer>(entity) ? "cut"
                       : registry.all_of<TechImplantLayer>(entity) ? "implant"
                       : registry.all_of<TechMastersliceLayer>(entity) ? "masterslice"
                       : "other";
    result.layers.push_back({static_cast<uint32_t>(id), tech->layerPosition(layer).value_or(UINT32_MAX),
                             ::rust::String(info.name), ::rust::String(type)});
  }
  return result;
}

DesignSummary Session::summary() const
{
  impl_->prepare_overview();
  const auto bounds = camera_design_bounds(impl_->context.design());
  const auto& design = impl_->context.design();
  const auto& global = design.globalStorage();
  const auto dbu = global.hasInfo() ? global.info().database_units_per_micron : 0;
  const auto& context = impl_->context;
  const auto* library = context.library();
  uint64_t tech_via_count = 0;
  if (const auto* tech = context.technology()) {
    // Count the same definitions as the v3 TechViasPod table.
    const auto vias = tech->techRegistry().registry().view<const eccdb::TechViaMaster, const eccdb::TechViaGeometry>();
    tech_via_count = std::distance(vias.begin(), vias.end());
  }
  uint64_t projection_count = 0;
  for (const auto count : impl_->category_counts) projection_count += count;
  return DesignSummary{
      .has_bounds = bounds.has_value(),
      .ll_x = bounds ? bounds->ll_x : 0,
      .ll_y = bounds ? bounds->ll_y : 0,
      .ur_x = bounds ? bounds->ur_x : 0,
      .ur_y = bounds ? bounds->ur_y : 0,
      .dbu_per_micron = static_cast<uint32_t>(std::max(dbu, 0)),
      .site_count = library ? library->siteStorage().siteCount() : 0,
      .master_count = library ? library->cellMasterStorage().cellMasterCount() : 0,
      .via_count = tech_via_count,
      .design_via_count = design.routingStorage().viaCount(),
      .track_grid_count = design.floorplanStorage().trackGridCount(),
      .gcell_grid_count = design.floorplanStorage().gcellGridCount(),
      .instance_count = design.netlistStorage().instanceCount(),
      .net_count = design.netlistStorage().netCount(),
      .geometry_epoch = geometry_epoch(),
      .projection_count = projection_count,
      .overview_base_tile_size = CoarseOverview::base_size,
  };
}

const DesignDiagnostics& Session::design_diagnostics() const
{
  std::call_once(impl_->design_diagnostics_initialized, [this] {
    const auto& context = impl_->context;
    const auto& design = context.design();
    const auto& global = design.globalStorage();
    DesignDiagnostics result{};
    if (global.hasInfo()) result.design_name = global.info().name;
    const auto version = global.defVersion();
    if (!version.empty()) result.def_version = ::rust::String(version.data(), version.size());
    if (const auto* tech = context.technology()) {
      if (const auto* grid = tech->globalStorage().tryGetManufacturingGrid()) {
        result.manufacturing_grid_dbu = grid->value;
      }
    }
    result.group_count = design.constraintStorage().groupCount();

    // Match the v3 netlist CSR: one endpoint per distinct net on the terminal.
    const auto count_connections = [&result](auto, const auto& term) {
      result.connectivity_endpoint_count += static_cast<bool>(term.net);
      result.connectivity_endpoint_count += term.special_net && term.special_net != term.net;
    };
    const auto& netlist = design.netlistStorage();
    netlist.forEachInstanceTerm(count_connections);
    netlist.forEachBlockTerm(count_connections);
    impl_->design_diagnostics = std::move(result);
  });
  return impl_->design_diagnostics;
}

::rust::Vec<PhysicalLayerSummary> Session::layer_catalog() const
{
  impl_->prepare_overview();
  using namespace eccdb;
  ::rust::Vec<PhysicalLayerSummary> rows;
  const auto* tech = impl_->context.technology();
  if (!tech) return rows;
  const auto& registry = tech->techRegistry().registry();
  rows.reserve(impl_->layer_statistics.size());
  for (const auto [entity, info] : registry.view<const TechLayerInfo>().each()) {
    const auto layer = TechLayerId{entity};
    const auto statistics = [&] {
      const auto found = impl_->layer_statistics.find(layer.packed());
      return found == impl_->layer_statistics.end() ? Impl::LayerStatistics{} : found->second;
    }();
    PhysicalLayerSummary row{
        .id = layer.packed(),
        .order = tech->layerPosition(layer).value_or(UINT32_MAX),
        .shape_count = statistics.shape_count,
        .drawing_category_mask = statistics.categories,
        .name = ::rust::String(info.name),
        .layer_type = ::rust::String("other"),
        .direction = {},
        .width = 0,
        .pitch_x = 0,
        .pitch_y = 0,
        .min_spacing = 0,
        .min_area = 0,
        .min_step = 0,
        .enclosure_below = {},
        .enclosure_above = {},
        .lef58_rule_count = 0,
    };
    if (const auto* routing = registry.try_get<const TechRoutingLayer>(entity)) {
      row.layer_type = "routing";
      row.direction = routing_direction(routing->direction);
      row.width = routing->width;
      row.pitch_x = routing->pitch_x;
      row.pitch_y = routing->pitch_y;
      row.min_spacing = min_positive_layer_rule<TechRoutingSpacingRuleId>(registry, entity, &TechRoutingSpacingRule::min_spacing);
      row.min_area = routing->area;
      if (row.min_area <= 0) {
        row.min_area = min_positive_layer_rule<TechRoutingMinEncloseAreaRuleId>(
            registry, entity, &TechRoutingMinEncloseAreaRule::area);
      }
      row.min_step = min_positive_layer_rule<TechRoutingMinStepRuleId>(
          registry, entity, &TechRoutingMinStepRule::min_step_length);
      if (row.min_step == 0) {
        row.min_step = min_positive_layer_rule<TechRoutingLef58MinStepRuleId>(
            registry, entity, &TechRoutingLef58MinStepRule::min_step_length);
      }
      row.lef58_rule_count =
          count_layer_rules<TechRoutingLef58AreaRuleId, TechRoutingLef58CornerFillSpacingRuleId,
                            TechRoutingLef58CornerSpacingRuleId, TechRoutingLef58MinimumCutRuleId,
                            TechRoutingLef58MinStepRuleId, TechRoutingLef58WidthTableRuleId,
                            TechRoutingLef58SpacingEolRuleId, TechRoutingLef58SpacingNotchLengthRuleId,
                            TechRoutingLef58SpacingTableJogToJogRuleId>(registry, entity);
    } else if (const auto* cut = registry.try_get<const TechCutLayer>(entity)) {
      row.layer_type = "cut";
      row.width = cut->width;
      std::string below;
      std::string above;
      const auto& storage = tech->cutLayerStorage();
      for (const auto id : storage.enclosureRules(TechCutLayerId{entity})) {
        const auto& rule = registry.get<TechCutEnclosureRule>(id.entity());
        if (rule.side == CutLayerSide::kUnknown) continue;
        auto& summary = rule.side == CutLayerSide::kAbove ? above : below;
        if (!summary.empty()) summary += " / ";
        summary += std::to_string(rule.overhang1) + "," + std::to_string(rule.overhang2);
      }
      row.enclosure_below = ::rust::String(below);
      row.enclosure_above = ::rust::String(above);
      row.min_spacing = min_positive_layer_rule<TechCutSpacingRuleId>(registry, entity, &TechCutSpacingRule::spacing);
      row.lef58_rule_count =
          count_layer_rules<TechCutLef58CutClassRuleId, TechCutLef58EnclosureRuleId, TechCutLef58EnclosureEdgeRuleId,
                            TechCutLef58EolEnclosureRuleId, TechCutLef58EolSpacingRuleId,
                            TechCutLef58SpacingTableRuleId>(registry, entity);
    } else if (registry.all_of<TechImplantLayer>(entity)) {
      row.layer_type = "implant";
    } else if (registry.all_of<TechMastersliceLayer>(entity)) {
      row.layer_type = "masterslice";
    }
    rows.push_back(std::move(row));
  }
  std::sort(rows.begin(), rows.end(), [](const auto& a, const auto& b) {
    return std::pair{a.order, a.id} < std::pair{b.order, b.id};
  });
  return rows;
}

namespace {

std::string symmetry_label(bool x, bool y, bool r90)
{
  std::string result;
  if (x) result = "X";
  if (y) { if (!result.empty()) result += " "; result += "Y"; }
  if (r90) { if (!result.empty()) result += " "; result += "R90"; }
  return result;
}

const char* site_class_label(eccdb::LibrarySiteClass value)
{
  using enum eccdb::LibrarySiteClass;
  switch (value) {
    case kCore: return "CORE";
    case kPad: return "PAD";
    case kCorner: return "CORNER";
    case kVirtual: return "VIRTUAL";
    case kNone: return "NONE";
  }
  return "NONE";
}

const char* master_type_label(eccdb::LibraryCellMasterType value)
{
  using enum eccdb::LibraryCellMasterType;
  switch (value) {
    case kNone: return "NONE";
    case kCover: return "COVER";
    case kCoverBump: return "COVER BUMP";
    case kRing: return "RING";
    case kBlock: return "BLOCK";
    case kBlockBlackbox: return "BLOCK BLACKBOX";
    case kBlockSoft: return "BLOCK SOFT";
    case kPad: return "PAD";
    case kPadInput: return "PAD INPUT";
    case kPadOutput: return "PAD OUTPUT";
    case kPadInOut: return "PAD INOUT";
    case kPadPower: return "PAD POWER";
    case kPadSpacer: return "PAD SPACER";
    case kPadAreaIo: return "PAD AREAIO";
    case kCore: return "CORE";
    case kCoreFeedThru: return "CORE FEEDTHRU";
    case kCoreTieHigh: return "CORE TIEHIGH";
    case kCoreTieLow: return "CORE TIELOW";
    case kCoreSpacer: return "CORE SPACER";
    case kCoreAntennaCell: return "CORE ANTENNACELL";
    case kCoreWelltap: return "CORE WELLTAP";
    case kEndcap: return "ENDCAP";
    case kEndcapPre: return "ENDCAP PRE";
    case kEndcapPost: return "ENDCAP POST";
    case kEndcapTopLeft: return "ENDCAP TOPLEFT";
    case kEndcapTopRight: return "ENDCAP TOPRIGHT";
    case kEndcapBottomLeft: return "ENDCAP BOTTOMLEFT";
    case kEndcapBottomRight: return "ENDCAP BOTTOMRIGHT";
  }
  return "NONE";
}

const char* via_type_label(const eccdb::TechViaMasterStorage& storage, eccdb::TechViaMasterId id)
{
  return storage.hasGeneratedViaMaster(id) ? "generated" : "fixed";
}

}  // namespace

::rust::Vec<SiteCatalogEntry> Session::site_catalog() const
{
  ::rust::Vec<SiteCatalogEntry> rows;
  const auto* library = impl_->context.library();
  if (!library) return rows;
  const auto& storage = library->siteStorage();
  const auto ids = storage.sites();
  rows.reserve(ids.size());
  for (const auto id : ids) {
    const auto& value = storage.site(id);
    rows.push_back({.name = value.name, .site_class = site_class_label(value.site_class),
                    .symmetry = symmetry_label(value.symmetry_x, value.symmetry_y, value.symmetry_r90),
                    .width = value.width, .height = value.height, .is_overlap = value.overlap});
  }
  return rows;
}

::rust::Vec<MasterCatalogEntry> Session::master_catalog() const
{
  ::rust::Vec<MasterCatalogEntry> rows;
  const auto* library = impl_->context.library();
  if (!library) return rows;
  const auto& storage = library->cellMasterStorage();
  const auto ids = storage.cellMasters();
  rows.reserve(ids.size());
  for (const auto id : ids) {
    const auto& value = storage.cellMaster(id);
    const auto obs_count = storage.hasObs(id) ? [&] {
      const auto& obs = storage.obs(id);
      std::size_t count = 0;
      for (const auto& layer : obs.layer_clauses) count += layer.geometry.rects.size() + layer.geometry.polygons.size();
      return count;
    }() : 0;
    std::string site;
    if (value.site && library->siteStorage().contains(*value.site)) {
      site = library->siteStorage().site(*value.site).name;
    }
    rows.push_back({.name = value.name, .master_type = master_type_label(value.type), .site = site,
                    .symmetry = symmetry_label(value.symmetry_x, value.symmetry_y, value.symmetry_r90),
                    .origin_x = value.origin_x, .origin_y = value.origin_y, .width = value.width,
                    .height = value.height, .term_count = static_cast<uint32_t>(value.terms.size()),
                    .obs_count = static_cast<uint32_t>(obs_count)});
  }
  return rows;
}


namespace {

template <typename GeneratedVia>
void fill_generated_via(ViaDetail& detail, const GeneratedVia& via, const eccdb::TechStore& tech,
                        eccdb::TechViaRuleGenerateId rule)
{
  detail.generated = true;
  const auto& rules = tech.viaRuleGenerateStorage();
  if (rule && rules.contains(rule)) detail.rule = rules.viaRuleGenerate(rule).name;
  detail.cut_size = {via.cut_size_x, via.cut_size_y};
  detail.cut_spacing = {via.cut_spacing_x, via.cut_spacing_y};
  detail.bottom_enclosure = {via.bottom_enclosure_x, via.bottom_enclosure_y};
  detail.top_enclosure = {via.top_enclosure_x, via.top_enclosure_y};
  detail.rows = via.row_count;
  detail.columns = via.column_count;
}

ViaDetail* append_via_detail(EntityDetail& entity, const eccdb::DatabaseContext& context,
                       eccdb::TechViaMasterId tech_via, eccdb::DesignViaId design_via,
                       uint32_t array_rows = 0, uint32_t array_columns = 0)
{
  using namespace eccdb;
  const auto* tech = context.technology();
  if (!tech) return nullptr;
  ViaDetail detail{};
  detail.array_rows = array_rows;
  detail.array_columns = array_columns;
  const auto append_layer = [&](TechLayerId layer) {
    if (layer && tech->contains(layer)) detail.layers.push_back(tech->layerInfo(layer).name);
  };
  if (tech_via) {
    const auto& masters = tech->viaMasterStorage();
    if (!masters.contains(tech_via)) return nullptr;
    const auto& master = masters.viaMaster(tech_via);
    const auto& geometry = masters.geometry(tech_via);
    detail.name = master.name;
    detail.is_default = (master.flags & TechViaMasterFlag::kDefault) != 0;
    append_layer(geometry.bottom_layer.layer());
    append_layer(TechLayerId{geometry.cut_layer.entity()});
    append_layer(geometry.top_layer.layer());
    if (masters.hasGeneratedViaMaster(tech_via)) {
      const auto& generated = masters.generatedViaMaster(tech_via);
      fill_generated_via(detail, generated, *tech, generated.via_rule_generate);
    }
  } else {
    const auto& design = context.design();
    const auto& routing = design.routingStorage();
    if (!design_via || !routing.contains(design_via)) return nullptr;
    const auto& via = routing.via(design_via);
    detail.name = via.name;
    detail.from_design = true;
    if (via.flags & DesignViaFlag::kGenerated) {
      const auto& generated = via.generated;
      append_layer(TechLayerId{generated.bottom_layer.entity()});
      append_layer(TechLayerId{generated.cut_layer.entity()});
      append_layer(TechLayerId{generated.top_layer.entity()});
      fill_generated_via(detail, generated, *tech, generated.via_rule);
    } else {
      std::map<uint32_t, TechLayerId> layers;
      const auto remember_layer = [&](TechLayerId layer) {
        if (const auto order = tech->layerPosition(layer)) layers.try_emplace(*order, layer);
      };
      for (const auto& shape : via.rectangles) remember_layer(shape.layer);
      for (const auto& shape : via.polygons) remember_layer(shape.layer);
      for (const auto& entry : layers) append_layer(entry.second);
    }
  }
  entity.vias.push_back(std::move(detail));
  return &entity.vias[entity.vias.size() - 1];
}

void set_via_placement(ViaDetail* detail, eccdb::DesignOrientation orientation,
                       uint32_t top_mask, uint32_t cut_mask, uint32_t bottom_mask)
{
  if (!detail) return;
  const auto label = kPlacementOrientations.at(static_cast<uint8_t>(orientation));
  detail->placement_orientation = rust::String{label.data(), label.size()};
  detail->placement_masks = {top_mask, cut_mask, bottom_mask};
}

}  // namespace

::rust::Vec<ViaCatalogEntry> Session::via_catalog() const
{
  ::rust::Vec<ViaCatalogEntry> rows;
  const auto* tech = impl_->context.technology();
  if (!tech) return rows;
  const auto& masters = tech->viaMasterStorage();
  const auto tech_ids = masters.viaMasters();
  rows.reserve(tech_ids.size() + impl_->context.design().routingStorage().vias().size());
  for (const auto id : tech_ids) {
    EntityDetail owner{};
    append_via_detail(owner, impl_->context, id, {});
    if (owner.vias.empty()) continue;
    const auto& master = masters.viaMaster(id);
    ViaCatalogEntry row{.name = master.name, .master_name = master.name,
                        .via_type = via_type_label(masters, id), .detail = std::move(owner.vias.front())};
    rows.push_back(std::move(row));
  }
  const auto& routing = impl_->context.design().routingStorage();
  for (const auto id : routing.vias()) {
    EntityDetail owner{};
    append_via_detail(owner, impl_->context, {}, id);
    if (owner.vias.empty()) continue;
    ViaCatalogEntry row{.name = owner.vias.front().name, .master_name = {},
                        .via_type = owner.vias.front().generated ? "generated" : "fixed",
                        .detail = std::move(owner.vias.front())};
    rows.push_back(std::move(row));
  }
  std::sort(rows.begin(), rows.end(), [](const auto& lhs, const auto& rhs) {
    return lhs.name < rhs.name;
  });
  return rows;
}

namespace {

void set_detail_kind(EntityDetail& detail, eccdb::GeometryShapeKind kind)
{
  detail.kind = static_cast<uint8_t>(kind);
  using enum eccdb::GeometryShapeKind;
  switch (kind) {
    case kSegment: detail.kind_label = "line"; break;
    case kVia:
    case kNetVia:
    case kPinVia:
    case kLibraryVia: detail.kind_label = "via"; break;
    case kPatch: detail.kind_label = "patch"; break;
    case kPoint: detail.kind_label = "point"; break;
    case kRectangle: detail.kind_label = "rect"; break;
    case kPolygon: detail.kind_label = "polygon"; break;
    case kBoundary: detail.kind_label = "boundary"; break;
    case kGuide: detail.kind_label = "guide"; break;
    case kTrackAssignment: detail.kind_label = "track assignment"; break;
    case kInvalid: break;
  }
}

const char* route_status_name(eccdb::DesignWireStatus status)
{
  using enum eccdb::DesignWireStatus;
  switch (status) {
    case kRouted: return "ROUTED";
    case kFixed: return "FIXED";
    case kCover: return "COVER";
    case kShield: return "SHIELD";
    case kNoShield: return "NOSHIELD";
  }
  return "";
}

bool is_via_kind(eccdb::GeometryShapeKind kind)
{
  using enum eccdb::GeometryShapeKind;
  return kind == kVia || kind == kNetVia || kind == kPinVia || kind == kLibraryVia;
}

const char* owner_type_label(uint8_t domain, uint64_t id, eccdb::GeometryShapeKind kind, bool special_net)
{
  using enum eccdb::GeometryOwnerDomain;
  if (id >> 60 == 5) return "instance_pin_port_shape";
  if (domain == 15) return "row";
  if (domain == kSlotOwner) return "slot";
  switch (static_cast<eccdb::GeometryOwnerDomain>(domain)) {
    case kDesignInstance: return id >> 60 == 3 ? "instance_halo" : "instance_bbox";
    case kDesignBlockPin: return "io_pin_port_shape";
    case kDesignWire:
    case kDesignNet:
      if (is_via_kind(kind)) return "via";
      return special_net ? "special_wire_segment" : "net_wire_segment";
    case kTechnologyVia:
    case kDesignVia: return "via";
    case kLibraryMaster: return "obs";
    case kDesignRegion: return "region";
    case kDesignBlockage: return "blockage";
    case kDesignFill: return "fill";
    case kDesignDieArea: return "die";
    case kDesignCoreArea: return "core";
    case kDesignGuide: return "route_guide";
    case kDesignTrackAssignment: return "track_assignment";
    case kNone: return "";
  }
  return "";
}

}  // namespace

EntityDetail Session::entity_detail(uint64_t entity_id) const
{
  auto detail = empty_detail(entity_id);
  detail.geometry_epoch = geometry_epoch();
  const auto& context = impl_->context;
  const auto& design = context.design();
  const auto assign_bounds = [&](eccdb::Rect bounds) {
    detail.ll_x = bounds.ll_x;
    detail.ll_y = bounds.ll_y;
    detail.ur_x = bounds.ur_x;
    detail.ur_y = bounds.ur_y;
  };
  const auto& netlist = design.netlistStorage();
  const auto& floorplan = design.floorplanStorage();
  const auto* library = context.library();
  const auto set_owner_flags = [&](uint32_t flags) {
    detail.has_owner_flags = true;
    detail.owner_flags = flags;
  };
  const auto set_site = [&](eccdb::LibrarySiteId site) {
    if (library && library->siteStorage().contains(site)) {
      detail.site_name = library->siteStorage().site(site).name;
    }
  };
  const auto set_master = [&](eccdb::LibraryCellMasterId id) {
    if (library && library->cellMasterStorage().contains(id)) {
      const auto& master = library->cellMasterStorage().cellMaster(id);
      detail.master_name = master.name;
      if (master.site) set_site(*master.site);
    }
  };
  const auto set_net_owner = [&](eccdb::DesignNetId id) {
    detail.net = id.packed();
    if (!netlist.contains(id)) return;
    const auto& net = netlist.net(id);
    detail.owner_name = net.name;
    set_owner_flags(net.flags);
    if (const auto* aliases = netlist.netAliases(id)) {
      detail.owner_aliases.reserve(aliases->names.size());
      for (const auto& alias : aliases->names) detail.owner_aliases.push_back(::rust::String{alias});
    }
  };

  if (DefFloorplanProjection::contains_id(entity_id)) {
    const auto placed = impl_->def_floorplan.find(entity_id);
    if (!placed) return detail;
    const auto& ref = placed->ref;
    detail.found = true;
    set_detail_kind(detail, static_cast<eccdb::GeometryShapeKind>(ref.kind));
    detail.layer = ref.layer;
    detail.drawing_category = drawing_category(ref, context);
    detail.owner = ref.owner;
    detail.owner_domain = ref.owner_domain;
    const auto net_id = eccdb::DesignNetId{static_cast<eccdb::DesignEntity>(ref.net)};
    detail.owner_type = owner_type_label(ref.owner_domain, entity_id,
        static_cast<eccdb::GeometryShapeKind>(ref.kind),
        ref.net != UINT64_MAX && netlist.contains(net_id) && netlist.isSpecialNet(net_id));
    detail.flags = ref.flags;
    set_owner_flags(ref.flags);
    assign_bounds(ref.bounds);
    if (ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignRegion)) {
      const auto id = eccdb::DesignRegionId{static_cast<eccdb::DesignEntity>(ref.owner)};
      detail.owner_name = design.constraintStorage().region(id).name;
    } else if (ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignBlockage)) {
      const auto id = eccdb::DesignBlockageId{static_cast<eccdb::DesignEntity>(ref.owner)};
      const auto& blockage = design.constraintStorage().blockage(id);
      detail.owner_local_name = blockage.kind == eccdb::DesignBlockageKind::kRouting ? "routing" : "placement";
      if (blockage.component && netlist.contains(blockage.component)) {
        detail.owner_name = netlist.instance(blockage.component).name;
      }
    } else if (ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance)) {
      const auto id = eccdb::DesignInstanceId{static_cast<eccdb::DesignEntity>(ref.owner)};
      const auto& instance = netlist.instance(id);
      detail.owner_name = instance.name;
      set_owner_flags(instance.flags);
      set_master(instance.master);
    } else if (ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignNet)) {
      set_net_owner(net_id);
      if (placed->net_attributes) {
        const auto& attributes = *placed->net_attributes;
        detail.route.status = route_status_name(static_cast<eccdb::DesignWireStatus>(attributes.route_status));
        detail.route.shield_net = attributes.shield_net;
        detail.route.shape = attributes.shape;
        detail.route.has_mask = !placed->via_payload && (ref.flags & eccdb::DesignNetGeometryFlag::kHasMask);
        detail.route.mask = placed->mask;
      }
      if (placed->via_payload) {
        const auto& placement = placed->via_payload->vias.front();
        set_via_placement(append_via_detail(detail, context, placed->tech_via, placed->design_via),
            static_cast<eccdb::DesignOrientation>(placement.orientation), placement.top_mask,
            placement.cut_mask, placement.bottom_mask);
      }
    } else if (ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignGuide)
               || ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignTrackAssignment)) {
      set_net_owner(eccdb::DesignNetId{static_cast<eccdb::DesignEntity>(ref.owner)});
    } else if (ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignBlockPin)) {
      const auto id = eccdb::DesignBlockPinId{static_cast<eccdb::DesignEntity>(ref.owner)};
      const auto& port = netlist.blockPin(id);
      const auto& term = netlist.blockTerm(port.term);
      detail.owner_name = term.name;
      detail.owner_local_name = term.name;
      detail.owner_terminal = port.term.packed();
      detail.owner_port = id.packed();
      detail.net = ref.net;
      set_owner_flags(port.flags);
      if (placed->via_payload) {
        const auto& placement = placed->via_payload->vias.front();
        set_via_placement(append_via_detail(detail, context, placed->tech_via, placed->design_via),
                          static_cast<eccdb::DesignOrientation>(placement.orientation), placement.top_mask,
                          placement.cut_mask, placement.bottom_mask);
      }
    } else if (ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignDieArea)
               || ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignCoreArea)) {
      if (design.globalStorage().hasInfo()) detail.owner_name = design.globalStorage().info().name;
    } else if (ref.owner_domain == static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignFill)
               && (placed->tech_via || placed->design_via)) {
      if (auto* via = append_via_detail(detail, context, placed->tech_via, placed->design_via)) {
        const auto mask = placed->mask;
        set_via_placement(via, eccdb::DesignOrientation::kN, mask / 100, mask / 10 % 10, mask % 10);
      }
    }
    return detail;
  }

  if ((entity_id >> 60) == 2 || (entity_id >> 60) == 3) {
    constexpr uint64_t kIdPayloadMask = (uint64_t{1} << 60) - 1;
    const auto instance = eccdb::DesignInstanceId{static_cast<eccdb::DesignEntity>(entity_id & kIdPayloadMask)};
    if (!netlist.contains(instance)) return detail;
    const auto& value = netlist.instance(instance);
    const auto bounds = eccdb::placedInstanceBounds(design.libraryRegistry(), value);
    if (!bounds || ((entity_id >> 60) == 3 && (value.flags & eccdb::DesignInstanceFlag::kHasHalo) == 0)) {
      return detail;
    }
    detail.found = true;
    set_detail_kind(detail, eccdb::GeometryShapeKind::kRectangle);
    detail.layer = 0;
    detail.drawing_category = (entity_id >> 60) == 3 ? category_value(ViewerDrawingCategory::kHalo)
                                                     : instance_category(instance, context);
    detail.owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance);
    detail.owner = instance.packed();
    detail.flags = value.flags;
    detail.owner_name = value.name;
    detail.owner_type = owner_type_label(detail.owner_domain, entity_id, eccdb::GeometryShapeKind::kRectangle, false);
    set_owner_flags(value.flags);
    set_master(value.master);
    assign_bounds((entity_id >> 60) == 3 ? instance_halo_bounds(*bounds, value) : *bounds);
    return detail;
  }

  if ((entity_id >> 60) == 4) {
    constexpr uint64_t kIdPayloadMask = (uint64_t{1} << 60) - 1;
    const auto row = eccdb::DesignRowId{static_cast<eccdb::DesignEntity>(entity_id & kIdPayloadMask)};
    if (!floorplan.contains(row)) return detail;
    const auto& value = floorplan.row(row);
    detail.found = true;
    set_detail_kind(detail, eccdb::GeometryShapeKind::kRectangle);
    detail.layer = 0;
    detail.drawing_category = category_value(ViewerDrawingCategory::kPlacement);
    detail.owner_domain = 15;
    detail.owner = row.packed();
    detail.owner_name = value.name;
    detail.owner_type = "row";
    set_owner_flags(value.flags);
    set_site(value.site);
    assign_bounds(floorplan.rowBounds(row));
    return detail;
  }

  if ((entity_id >> 60) == 5) {
    const auto found_key = impl_->pin_key(entity_id);
    if (!found_key) return detail;
    const auto& key = *found_key;
    const auto term_id = eccdb::DesignInstanceTermId{static_cast<eccdb::DesignEntity>(std::get<0>(key))};
    if (!netlist.contains(term_id)) return detail;
    const auto& term = netlist.instanceTerm(term_id);
    const auto& master_term = context.library()->masterTermStorage().masterTerm(term.master_term);
    const bool whole_pin = key == pin_term_key(term_id);
    const auto occurrence = project_instance_pin(context, term_id);
    const auto include_via = [&](const eccdb::PhysicalViaPlacement& via) {
      auto* placement = append_via_detail(detail, context, via.tech_via, via.design_via);
      set_via_placement(placement, via.orientation, via.top_mask, via.cut_mask, via.bottom_mask);
    };
    occurrence.visit([&](const PinKey& candidate, uint64_t instance, uint64_t layer, uint32_t flags,
                         eccdb::Rect bounds, std::span<const eccdb::Point>, std::optional<std::size_t> via) {
      if (candidate != key && !whole_pin) return;
      if (detail.found) {
        assign_bounds(eccdb::Rect{detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y}.united(bounds));
        if (detail.layer != normalize_layer_id(layer)) detail.layer = UINT64_MAX;
        return;
      }
      const auto net = term.net ? term.net : term.special_net;
      detail.found = true;
      set_detail_kind(detail, std::get<2>(key));
      if (whole_pin) detail.kind_label = "pin";
      detail.layer = normalize_layer_id(layer);
      detail.drawing_category = kPinCategory;
      detail.owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance);
      detail.owner = instance;
      detail.net = net ? net.packed() : UINT64_MAX;
      detail.flags = flags;
      const auto& placed = netlist.instance(term.instance);
      detail.owner_name = placed.name + "/" + master_term.name;
      detail.owner_type = "instance_pin_port_shape";
      detail.owner_local_name = master_term.name;
      detail.owner_terminal = term_id.packed();
      if (!whole_pin) detail.owner_port = std::get<1>(key);
      set_owner_flags(placed.flags);
      set_master(placed.master);
      assign_bounds(bounds);
      if (!whole_pin && via) include_via(occurrence.vias[*via]);
    });
    if (detail.found && whole_pin) {
      for (const auto& via : occurrence.vias) include_via(via);
    }
    return detail;
  }

  if ((entity_id & ~kProjectionPayloadMask) == kObstructionTag) {
    impl_->visit_obstruction(entity_id, [&](auto id, auto layer, auto flags, auto bounds, auto points) {
      const auto& instance = netlist.instance(id);
      detail.found = true;
      set_detail_kind(detail, points.empty() ? eccdb::GeometryShapeKind::kRectangle : eccdb::GeometryShapeKind::kPolygon);
      detail.layer = layer;
      detail.drawing_category = kObstructionCategory;
      detail.owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance);
      detail.owner = id.packed();
      detail.owner_type = "obs";
      detail.owner_name = instance.name;
      detail.flags = flags;
      set_owner_flags(instance.flags);
      set_master(instance.master);
      assign_bounds(bounds);
    });
    return detail;
  }

  const eccdb::ShapeHandle id{entity_id};
  const auto& routing = design.routingStorage();
  if (!routing.contains(id)) return detail;
  const auto shape = routing.shape(id);
  const auto kind = eccdb::routeShapeKind(shape);
  const auto wire = eccdb::DesignRoutingStorage::shapeWire(id);
  const auto& value = routing.wire(wire);
  detail.found = true;
  detail.entity_id = id.packed();
  set_detail_kind(detail, kind);
  detail.layer = shape.layer.packed();
  detail.owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignWire);
  detail.owner = wire.packed();
  detail.flags = shape.flags;
  detail.source_path = shape.source_path;
  assign_bounds(routing.shapeBoundingBox(id));
  if (kind == eccdb::GeometryShapeKind::kVia) {
    detail.drawing_category = category_value(ViewerDrawingCategory::kVias);
    if (const auto* placed = std::get_if<eccdb::DesignRouteVia>(&shape.geometry)) {
      const auto& via = placed->via;
      const bool array = (via.flags & eccdb::DesignWireViaFlag::kHasArray) != 0;
      auto* placement = append_via_detail(detail, context, via.tech_via, via.design_via,
                                          array ? via.rows : 0, array ? via.columns : 0);
      set_via_placement(placement, via.orientation, via.top_mask, via.cut_mask, via.bottom_mask);
      if (placement && array) placement->array_step = {via.step_x, via.step_y};
    }
  }
  detail.wire = wire.packed();
  set_net_owner(value.net);
  auto& route = detail.route;
  route.status = route_status_name(value.status);
  if (value.shield_net != eccdb::SymbolId::kInvalid) {
    const auto name = routing.shieldNet(value);
    route.shield_net = ::rust::String{name.data(), name.size()};
  }
  route.has_width = shape.flags & eccdb::DesignWirePathFlag::kHasWidth;
  route.has_mask = shape.flags & eccdb::DesignWirePathFlag::kHasMask;
  route.taper = shape.flags & eccdb::DesignWirePathFlag::kTaper;
  route.has_style = shape.flags & eccdb::DesignWirePathFlag::kHasStyle;
  if (const auto* extra = routing.shapeAttributes(id)) {
    route.width = extra->width;
    route.mask = extra->mask;
    route.taper_rule = extra->taper_rule;
    route.shape = extra->shape;
    route.style = extra->style;
  }
  if (detail.drawing_category != category_value(ViewerDrawingCategory::kVias)) {
    detail.drawing_category = drawing_category(
        geometry::GeometryShapeRef{.owner_domain = detail.owner_domain, .owner = wire.packed(), .net = value.net.packed()},
        context);
  }
  const auto net_id = eccdb::DesignNetId{static_cast<eccdb::DesignEntity>(detail.net)};
  detail.owner_type = owner_type_label(detail.owner_domain, entity_id, kind,
                                      detail.net != UINT64_MAX && netlist.contains(net_id) && netlist.isSpecialNet(net_id));
  return detail;
}

CanvasSelectionState Session::apply_canvas_selection(::rust::Slice<const uint64_t> entity_ids,
                                                       CanvasSelectionOperation operation,
                                                       std::size_t limit,
                                                       bool input_truncated)
{
  const auto valid_ids = [&](::rust::Slice<const uint64_t> ids) {
    std::vector<uint64_t> valid;
    valid.reserve(std::min(ids.size(), limit));
    for (const auto id : ids) {
      if (id == UINT64_MAX) continue;
      if (std::find(valid.begin(), valid.end(), id) != valid.end()) continue;
      valid.push_back(id);
    }
    return valid;
  };
  const auto incoming = valid_ids(entity_ids);
  if (operation == CanvasSelectionOperation::Primary) {
    canvas_area_ids_.clear();
    canvas_primary_id_ = incoming.empty() ? UINT64_MAX : incoming.front();
    canvas_selection_truncated_ = input_truncated || incoming.size() > 1;
    return canvas_selection();
  }
  if (operation == CanvasSelectionOperation::ReplaceArea) {
    canvas_primary_id_ = UINT64_MAX;
    canvas_area_ids_.clear();
    canvas_selection_truncated_ = false;
  } else if (canvas_primary_id_ != UINT64_MAX) {
    canvas_area_ids_.push_back(canvas_primary_id_);
    canvas_primary_id_ = UINT64_MAX;
  }
  canvas_selection_truncated_ = input_truncated || canvas_selection_truncated_;
  for (const auto id : incoming) {
    const auto existing = std::find(canvas_area_ids_.begin(), canvas_area_ids_.end(), id);
    if (operation == CanvasSelectionOperation::ToggleArea && existing != canvas_area_ids_.end()) {
      canvas_area_ids_.erase(existing);
      continue;
    }
    if (existing != canvas_area_ids_.end()) continue;
    if (canvas_area_ids_.size() < limit) {
      canvas_area_ids_.push_back(id);
    } else {
      canvas_selection_truncated_ = true;
    }
  }
  return canvas_selection();
}

CanvasSelectionState Session::canvas_selection() const
{
  CanvasSelectionState state{};
  state.primary_id = canvas_primary_id_;
  for (const auto id : canvas_area_ids_) state.area_ids.push_back(id);
  state.truncated = canvas_selection_truncated_;
  state.revision = revision();
  return state;
}

CanvasSelectionState Session::clear_canvas_selection()
{
  canvas_primary_id_ = UINT64_MAX;
  canvas_area_ids_.clear();
  canvas_selection_truncated_ = false;
  return canvas_selection();
}

EntityDetail Session::visible_entity_detail(uint64_t id, ::rust::Slice<const uint64_t> layers,
                                            uint32_t category_mask) const
{
  if (layers.empty()) return empty_detail(id);
  auto detail = entity_detail(id);
  if (!detail.found || (category_mask & (uint32_t{1} << detail.drawing_category)) == 0) {
    return empty_detail(id);
  }
  const auto tag = id >> 60;
  if (DefFloorplanProjection::contains_id(id)) {
    const auto shape = impl_->def_floorplan.find(id);
    return shape && shape->intersects(shape->ref.bounds, {layers.data(), layers.size()}) ? detail : empty_detail(id);
  }
  if (tag == 5 && detail.layer == UINT64_MAX) {
    const auto single = id;
    const auto pins = render_pin_highlights({&single, 1});
    for (const auto& pin : pins.primitives) {
      if (layer_visible(pin.layer, layers)) return detail;
    }
    return empty_detail(id);
  }
  if (detail.drawing_category == category_value(ViewerDrawingCategory::kVias)) {
    bool visible = false;
    const auto& design = impl_->context.design();
    if (design.routingStorage().forEachViaLayerBounds(eccdb::ShapeHandle{id}, [&](eccdb::TechLayerId layer, eccdb::Rect bounds) {
          visible |= bounds.isValid() && layer_visible(normalize_layer_id(layer.packed()), layers);
        })) {
      return visible ? detail : empty_detail(id);
    }
  }
  const auto layer = detail.layer == std::numeric_limits<uint32_t>::max() ? uint64_t{0} : detail.layer;
  return layer_visible(layer, layers) ? detail : empty_detail(id);
}

namespace {

using namespace eccdb;

class ConnectivityRows
{
 public:
  ConnectivityRows(const DatabaseContext& context, std::size_t limit, ConnectivitySink* sink = nullptr)
      : netlist_(context.design().netlistStorage()), library_(context.library()), limit_(limit), sink_(sink)
  {
  }

  void net(DesignNetId id)
  {
    if (stopped_ || !netlist_.contains(id)) return;
    const auto pins = netlist_.instanceTerms(id);
    const auto block_terms = netlist_.blockTerms(id);
    result_.total += uint64_t{pins.size()} + block_terms.size();
    const bool special = netlist_.isSpecialNet(id);
    for (const auto pin : pins.first(std::min(pins.size(), remaining()))) {
      if (stopped_) return;
      append(pin, id, special);
    }
    for (const auto term : block_terms.first(std::min(block_terms.size(), remaining()))) {
      if (stopped_) return;
      append(term, id, special);
    }
  }

  void instance(DesignInstanceId id)
  {
    if (!netlist_.contains(id)) return;
    for (const auto term : netlist_.instanceTerms(id)) instance_term(term);
  }

  void instance_term(DesignInstanceTermId id)
  {
    if (netlist_.contains(id)) term_nets(id, netlist_.instanceTerm(id));
  }

  void block_term(DesignBlockTermId id)
  {
    if (netlist_.contains(id)) term_nets(id, netlist_.blockTerm(id));
  }

  void pin_name(std::string_view name)
  {
    auto slash = name.rfind('/');
    if (slash == std::string_view::npos) {
      block_term(netlist_.findBlockTerm(name));
      if (!library_) return;
      netlist_.forEachInstanceTerm([&](DesignInstanceTermId id, const DesignInstanceTerm& term) {
        if (library_->masterTermStorage().masterTerm(term.master_term).name == name) term_nets(id, term);
      });
      return;
    }
    // A qualified key can have slashes in its instance or terminal name.
    for (;;) {
      const auto instance = netlist_.findInstance(name.substr(0, slash));
      if (instance) instance_term(netlist_.findInstanceTerm(instance, name.substr(slash + 1)));
      if (slash == 0) break;
      slash = name.rfind('/', slash - 1);
      if (slash == std::string_view::npos) break;
    }
  }

  SelectionConnectivity finish() && { return std::move(result_); }

  [[nodiscard]] bool stopped() const { return stopped_; }

  bool flush()
  {
    if (stopped_) return false;
    if (sink_ && !result_.endpoints.empty()) {
      stopped_ = !sink_->publish_connectivity(std::move(result_.endpoints));
      result_.endpoints = {};
    }
    return !stopped_;
  }

 private:
  void emit(SelectionEndpoint endpoint)
  {
    result_.endpoints.push_back(std::move(endpoint));
    if (sink_ && result_.endpoints.size() == 1024) flush();
  }

  [[nodiscard]] std::size_t remaining() const { return limit_ - result_.endpoints.size(); }

  void append(DesignInstanceTermId id, DesignNetId net, bool special)
  {
    const auto& term = netlist_.instanceTerm(id);
    const auto& instance = netlist_.instance(term.instance);
    const auto& pin = library_->masterTermStorage().masterTerm(term.master_term);
    const auto& master = library_->cellMasterStorage().cellMaster(instance.master);
    const auto& record = netlist_.net(net);
    emit({net.packed(), record.name, instance.name, pin.name, master.name,
          special, false, static_cast<uint8_t>(record.use)});
  }

  void append(DesignBlockTermId id, DesignNetId net, bool special)
  {
    const auto& record = netlist_.net(net);
    emit({net.packed(), record.name, {}, netlist_.blockTerm(id).name, {},
          special, true, static_cast<uint8_t>(record.use)});
  }

  template <typename Id, typename Term>
  void term_nets(Id id, const Term& term)
  {
    const auto visit = [&](DesignNetId net) {
      ++result_.total;
      if (remaining()) append(id, net, netlist_.isSpecialNet(net));
    };
    if (term.net) visit(term.net);
    if (term.special_net && term.special_net != term.net) visit(term.special_net);
  }

  const DesignNetlistStorage& netlist_;
  const LibraryStore* library_;
  std::size_t limit_;
  ConnectivitySink* sink_;
  bool stopped_ = false;
  SelectionConnectivity result_{};
};

}  // namespace

SelectionConnectivity Session::named_connectivity(ConnectivityScope scope, ::rust::Str name, std::size_t limit) const
{
  const auto key = std::string_view{name.data(), name.size()};
  const auto& netlist = impl_->context.design().netlistStorage();
  ConnectivityRows rows(impl_->context, limit);
  switch (scope) {
    case ConnectivityScope::Net:
      rows.net(netlist.findRegularNet(key));
      rows.net(netlist.findSpecialNet(key));
      break;
    case ConnectivityScope::Instance:
      rows.instance(netlist.findInstance(key));
      break;
    case ConnectivityScope::Pin:
      rows.pin_name(key);
      break;
  }
  return std::move(rows).finish();
}

bool Session::stream_connectivity(ConnectivitySink& sink) const
{
  const auto& context = impl_->context;
  const auto& netlist = context.design().netlistStorage();
  ConnectivityRows rows(context, std::numeric_limits<std::size_t>::max(), &sink);
  for (const auto net : netlist.nets()) {
    rows.net(net);
    if (rows.stopped()) return false;
  }
  return rows.flush();
}

SelectionConnectivity Session::selection_connectivity(uint64_t entity_id, std::size_t limit) const
{
  using namespace eccdb;
  const auto& context = impl_->context;
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  ConnectivityRows rows(context, limit);

  constexpr uint64_t kInstanceIdMask = (uint64_t{1} << 60) - 1;
  switch (entity_id >> 60) {
    case 2:
    case 3:
      rows.instance(DesignInstanceId{static_cast<DesignEntity>(entity_id & kInstanceIdMask)});
      return std::move(rows).finish();
    case 5:
      if (const auto key = impl_->pin_key(entity_id)) {
        const auto pin = DesignInstanceTermId{static_cast<DesignEntity>(std::get<0>(*key))};
        if (netlist.contains(pin)) rows.instance_term(pin);
      }
      return std::move(rows).finish();
    case 7:
      if (const auto shape = impl_->def_floorplan.find(entity_id)) {
        const auto owner = static_cast<DesignEntity>(shape->ref.owner);
        if (shape->ref.owner_domain == static_cast<uint8_t>(GeometryOwnerDomain::kDesignBlockPin)) {
          const DesignBlockPinId pin{owner};
          if (netlist.contains(pin)) rows.block_term(netlist.blockPin(pin).term);
        } else if (shape->ref.owner_domain == static_cast<uint8_t>(GeometryOwnerDomain::kDesignInstance)) {
          rows.instance(DesignInstanceId{owner});
        } else if (shape->ref.net != UINT64_MAX) {
          rows.net(DesignNetId{static_cast<DesignEntity>(shape->ref.net)});
        }
      }
      return std::move(rows).finish();
    default:
      break;
  }
  const ShapeHandle shape{entity_id};
  const auto& routing = design.routingStorage();
  if (routing.contains(shape)) {
    rows.net(routing.wire(DesignRoutingStorage::shapeWire(shape)).net);
  }
  return std::move(rows).finish();
}

::rust::Vec<GridDefinition> Session::grid_catalog() const
{
  using namespace eccdb;
  const auto& context = impl_->context;
  const auto& floorplan = context.design().floorplanStorage();
  const auto& tech = context.technology()->techRegistry().registry();
  const auto tracks = floorplan.trackGrids();
  const auto gcells = floorplan.gcellGrids();
  ::rust::Vec<GridDefinition> result;
  result.reserve(tracks.size() + gcells.size());
  for (const auto id : tracks) {
    const auto& grid = floorplan.trackGrid(id);
    GridDefinition entry{.id = id.packed(), .is_track = true, .is_x = grid.axis == DesignAxis::kX,
                         .start = grid.start, .step = grid.step, .count = grid.track_count,
                         .has_mask = bool(grid.flags & DesignTrackGridFlag::kHasMask), .mask = grid.mask,
                         .same_mask = bool(grid.flags & DesignTrackGridFlag::kSameMask),
                         .layer_ids = {}, .layer_names = {}};
    entry.layer_ids.reserve(grid.layers.size());
    entry.layer_names.reserve(grid.layers.size());
    for (const auto layer : grid.layers) {
      const auto& info = tech.get<const TechLayerInfo>(layer.entity());
      entry.layer_ids.push_back(layer.packed());
      entry.layer_names.push_back(::rust::String(info.name));
    }
    result.push_back(std::move(entry));
  }
  for (const auto id : gcells) {
    const auto& grid = floorplan.gcellGrid(id);
    result.push_back(GridDefinition{.id = id.packed(), .is_track = false, .is_x = grid.axis == DesignAxis::kX,
                                    .start = grid.start, .step = grid.step, .count = grid.line_count,
                                    .has_mask = false, .mask = 0, .same_mask = false,
                                    .layer_ids = {}, .layer_names = {}});
  }
  return result;
}

::rust::Vec<GridLine> Session::query_grid_lines(const QueryRect& viewport,
                                               ::rust::Slice<const uint64_t> grid_ids) const
{
  using namespace eccdb;
  ::rust::Vec<GridLine> result;
  if (grid_ids.empty()) return result;
  const auto bounds = camera_design_bounds(impl_->context.design());
  if (!bounds) return result;
  const auto lx = std::max(viewport.ll_x, bounds->ll_x);
  const auto ly = std::max(viewport.ll_y, bounds->ll_y);
  const auto hx = std::min(viewport.ur_x, bounds->ur_x);
  const auto hy = std::min(viewport.ur_y, bounds->ur_y);
  if (lx > hx || ly > hy) return result;

  const auto append = [&](uint64_t id, DesignAxis axis, int64_t start, int64_t step, uint32_t count) {
    if (step <= 0 || count == 0) return;
    const bool x = axis == DesignAxis::kX;
    const int64_t from = int64_t{x ? lx : ly} - start;
    const int64_t to = int64_t{x ? hx : hy} - start;
    const auto first = std::max(int64_t{0}, from / step + (from % step > 0));
    const auto last = std::min(int64_t{count} - 1, to / step - (to % step < 0));
    if (first > last) return;
    constexpr int64_t kMaxLinesPerGrid = 4096;
    const auto stride = (last - first + kMaxLinesPerGrid) / kMaxLinesPerGrid;
    for (auto index = first; index <= last; index += stride) {
      const auto coordinate = static_cast<int32_t>(start + index * step);
      if (x) {
        result.push_back({id, coordinate, ly, coordinate, hy});
      } else {
        result.push_back({id, lx, coordinate, hx, coordinate});
      }
    }
  };

  const auto& floorplan = impl_->context.design().floorplanStorage();
  for (const auto id : grid_ids) {
    if (id > std::numeric_limits<DesignEntityUnderlying>::max()) continue;
    const auto entity = static_cast<DesignEntity>(id);
    const DesignTrackGridId track{entity};
    const DesignGCellGridId gcell{entity};
    if (floorplan.contains(track)) {
      const auto& grid = floorplan.trackGrid(track);
      append(id, grid.axis, grid.start, grid.step, grid.track_count);
    } else if (floorplan.contains(gcell)) {
      const auto& grid = floorplan.gcellGrid(gcell);
      append(id, grid.axis, grid.start, grid.step, grid.line_count);
    }
  }
  return result;
}

CategoryCounts Session::category_counts() const
{
  impl_->prepare_overview();
  return CategoryCounts{.values = impl_->category_counts};
}

std::vector<UnroutedGuide> Session::Impl::build_unrouted_guides() const
{
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto& routing = design.routingStorage();
  const auto has_route = [&](eccdb::DesignNetId net) {
    for (const auto wire_id : routing.wireIds(net)) {
      const auto& wire = routing.wire(wire_id);
      for (uint32_t i = 0; i < wire.order.size(); ++i) {
        if (eccdb::wireOrderKind(wire.order[i]) != eccdb::RoutePrimitiveKind::kVia && !wire.deleted(i)) return true;
      }
    }
    return std::ranges::any_of(routing.netShapes(net), [&](const auto& record) {
      return !std::holds_alternative<eccdb::DesignNetVia>(record.shape);
    });
  };

  std::vector<UnroutedGuide> guides;
  for (const auto id : netlist.nets()) {
    const auto terms = netlist.instanceTerms(id);
    const auto block_terms = netlist.blockTerms(id);
    if (terms.size() + block_terms.size() < 2 || has_route(id)) continue;
    std::set<std::array<int32_t, 4>> endpoint_bounds;
    const auto append_bounds = [&](const auto& collect) {
      std::optional<eccdb::Rect> combined;
      collect([&](eccdb::Rect rect) {
        if (rect.isValid()) combined = combined ? combined->united(rect) : rect;
      });
      if (combined) endpoint_bounds.insert({combined->ll_x, combined->ll_y, combined->ur_x, combined->ur_y});
    };
    for (const auto term : block_terms) {
      append_bounds([&](const auto& include) {
        for (const auto pin_id : netlist.blockTerm(term).pins) {
          def_floorplan.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignBlockPin),
              pin_id.packed(), [&](const auto& shape) { include(shape.bounds); return true; });
        }
      });
    }
    for (const auto term : terms) {
      const auto& instance = netlist.instance(netlist.instanceTerm(term).instance);
      if (!eccdb::placedInstanceBounds(design.libraryRegistry(), instance)) continue;
      append_bounds([&](const auto& include) {
        if (const auto bounds = project_instance_pin(context, term).bounds()) include(*bounds);
      });
    }
    if (endpoint_bounds.size() < 2) continue;
    const auto& net = netlist.net(id);
    const char* kind = net.use == eccdb::DesignSignalUse::kClock ? "clock"
        : net.use == eccdb::DesignSignalUse::kSignal ? "signal" : "other";
    UnroutedGuide guide{.net_name = net.name, .net_kind = kind, .hub = {}, .pin_centers = {}, .bounds = {}};
    guide.pin_centers.reserve(endpoint_bounds.size());
    int64_t sum_x = 0;
    int64_t sum_y = 0;
    const auto& [lx, ly, hx, hy] = *endpoint_bounds.begin();
    eccdb::Rect bounds{lx, ly, hx, hy};
    for (const auto& [x0, y0, x1, y1] : endpoint_bounds) {
      const auto x = static_cast<int32_t>((int64_t{x0} + x1) / 2);
      const auto y = static_cast<int32_t>((int64_t{y0} + y1) / 2);
      guide.pin_centers.push_back(GuidePoint{.x = x, .y = y});
      sum_x += x;
      sum_y += y;
      bounds = bounds.united({x0, y0, x1, y1});
    }
    const auto count = static_cast<int64_t>(endpoint_bounds.size());
    guide.hub = {static_cast<int32_t>(sum_x / count), static_cast<int32_t>(sum_y / count)};
    guide.bounds = {bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y};
    guides.push_back(std::move(guide));
  }
  std::ranges::sort(guides, [](const UnroutedGuide& lhs, const UnroutedGuide& rhs) {
    return std::string_view{lhs.net_name.data(), lhs.net_name.size()}
         < std::string_view{rhs.net_name.data(), rhs.net_name.size()};
  });
  return guides;
}

namespace {
uint8_t unrouted_category(const UnroutedGuide& guide)
{
  const std::string_view kind(guide.net_kind.data(), guide.net_kind.size());
  return category_value(kind == "clock" ? ViewerDrawingCategory::kNetClock
                        : kind == "signal" ? ViewerDrawingCategory::kNetSignal
                                           : ViewerDrawingCategory::kNetOther);
}

UnroutedGuide copy_unrouted_guide(const UnroutedGuide& source)
{
  UnroutedGuide result{.net_name = source.net_name, .net_kind = source.net_kind,
                      .hub = source.hub, .pin_centers = {}, .bounds = source.bounds};
  result.pin_centers.reserve(source.pin_centers.size());
  for (const auto pin : source.pin_centers) result.pin_centers.push_back(pin);
  return result;
}
}  // namespace

void Session::Impl::prepare_unrouted_guides() const
{
  const auto current_revision = context.revision();
  const auto epoch = context.design().routingStorage().geometryEpoch();
  if (unrouted_cache && unrouted_cache->revision == current_revision
      && unrouted_cache->geometry_epoch == epoch) return;
  UnroutedGuideCache prepared{current_revision, epoch, build_unrouted_guides()};
  for (const auto& guide : prepared.guides) {
    prepared.counts[unrouted_category(guide)] += guide.pin_centers.size();
  }
  unrouted_cache = std::move(prepared);
}

::rust::Vec<UnroutedGuide> Session::unrouted_net_guides() const
{
  const std::lock_guard lock(impl_->unrouted_mutex);
  impl_->prepare_unrouted_guides();
  ::rust::Vec<UnroutedGuide> result;
  result.reserve(impl_->unrouted_cache->guides.size());
  for (const auto& guide : impl_->unrouted_cache->guides) result.push_back(copy_unrouted_guide(guide));
  return result;
}

CategoryCounts Session::unrouted_guide_counts() const
{
  const std::lock_guard lock(impl_->unrouted_mutex);
  impl_->prepare_unrouted_guides();
  return {.values = impl_->unrouted_cache->counts};
}

::rust::Vec<UnroutedGuide> Session::query_unrouted_guides(const QueryRect& bounds,
                                                       uint32_t category_mask) const
{
  ::rust::Vec<UnroutedGuide> result;
  constexpr uint32_t net_categories = (1u << 4) | (1u << 5) | (1u << 6);
  if ((category_mask & net_categories) == 0) return result;
  const std::lock_guard lock(impl_->unrouted_mutex);
  impl_->prepare_unrouted_guides();
  for (const auto& guide : impl_->unrouted_cache->guides) {
    if ((category_mask & (1u << unrouted_category(guide))) == 0) continue;
    const auto& rect = guide.bounds;
    if (!intersects(eccdb::Rect{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}, bounds)) continue;
    result.push_back(copy_unrouted_guide(guide));
  }
  return result;
}

NameSearchResult Session::search_instances(const NameMatcher& matcher, std::size_t limit) const
{
  const auto& design = impl_->context.design();
  const auto& netlist = design.netlistStorage();
  std::set<uint64_t> ids;
  const auto offer = [&](uint64_t id) {
    ids.insert(id);
    if (ids.size() <= limit) return false;
    ids.erase(std::prev(ids.end()));
    return true;
  };
  bool truncated = false;
  for (const auto instance_id : netlist.instances()) {
    const auto& instance = netlist.instance(instance_id);
    const auto decision = matcher.decision(::rust::Str{instance.name.data(), instance.name.size()});
    if (decision == 0) return {};
    if (decision != 2 || !eccdb::placedInstanceBounds(design.libraryRegistry(), instance)) continue;
    truncated = offer(instance_projection_id(instance_id.packed()))
        || ((instance.flags & eccdb::DesignInstanceFlag::kHasHalo) != 0
            && offer(instance_projection_id(instance_id.packed(), true)));
    if (truncated) break;
  }
  if (!matcher.current()) return {};
  NameSearchResult result{.ids = {}, .truncated = truncated};
  result.ids.reserve(ids.size());
  for (const auto id : ids) result.ids.push_back(id);
  return result;
}

NameSearchResult Session::search_groups(const NameMatcher& matcher, std::size_t limit) const
{
  const auto& design = impl_->context.design();
  const auto& constraints = design.constraintStorage();
  const auto& netlist = design.netlistStorage();
  std::set<uint64_t> ids;
  const auto offer = [&](uint64_t id) {
    ids.insert(id);
    if (ids.size() <= limit) return false;
    ids.erase(std::prev(ids.end()));
    return true;
  };
  const auto finish = [&](bool truncated) {
    NameSearchResult result{.ids = {}, .truncated = truncated};
    result.ids.reserve(ids.size());
    for (const auto id : ids) result.ids.push_back(id);
    return result;
  };
  for (const auto group_id : constraints.groups()) {
    const auto& group = constraints.group(group_id);
    const auto decision = matcher.decision(::rust::Str{group.name.data(), group.name.size()});
    if (decision == 0) return {};
    if (decision != 2) continue;
    for (std::size_t index = 0; index < group.instances.size(); ++index) {
      if (index % 256 == 0 && !matcher.current()) return {};
      const auto instance_id = group.instances[index];
      if (!netlist.contains(instance_id)) continue;
      const auto& instance = netlist.instance(instance_id);
      if (!eccdb::placedInstanceBounds(design.libraryRegistry(), instance)) continue;
      if (offer(instance_projection_id(instance_id.packed()))
          || ((instance.flags & eccdb::DesignInstanceFlag::kHasHalo) != 0
              && offer(instance_projection_id(instance_id.packed(), true)))) {
        return finish(true);
      }
    }
    if ((group.flags & eccdb::DesignGroupFlag::kHasRegion) != 0 && constraints.contains(group.region)) {
      bool truncated = false;
      impl_->def_floorplan.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignRegion),
          group.region.packed(), [&](const auto& shape) {
            if (!matcher.current()) return false;
            truncated = offer(shape.id);
            return !truncated;
          });
      if (!matcher.current()) return {};
      if (truncated) return finish(true);
    }
  }
  return matcher.current() ? finish(false) : NameSearchResult{};
}

::rust::Vec<BusCatalogEntry> Session::bus_catalog() const
{
  ::rust::Vec<BusCatalogEntry> result;
  const auto entries = impl_->buses([] { return true; });
  result.reserve(entries.size());
  for (const auto& entry : entries) {
    BusCatalogEntry row{.name = entry.name, .left = entry.left, .right = entry.right, .net_names = {}, .pin_names = {}};
    row.net_names.reserve(entry.net_names.size());
    for (const auto& name : entry.net_names) row.net_names.push_back(name);
    row.pin_names.reserve(entry.pin_names.size());
    for (const auto& name : entry.pin_names) row.pin_names.push_back(name);
    result.push_back(std::move(row));
  }
  return result;
}

void Session::load_bus_metadata(uint64_t expected, ::rust::Str path)
{
  if (expected != revision()) throw std::runtime_error("layout changed before Bus metadata attachment");
  auto entries = bus_detail::read_bus_metadata(std::filesystem::path{std::string(path.data(), path.size())});
  if (expected != revision()) throw std::runtime_error("layout changed during Bus metadata attachment");
  impl_->bus_metadata.swap(entries);
  impl_->has_bus_metadata = true;
}

NameSearchResult Session::search_buses(const NameMatcher& matcher, std::size_t limit) const
{
  if (!matcher.current()) return {};
  const auto entries = impl_->buses([&] { return matcher.current(); });
  return bus_detail::search_shapes(impl_->context, entries, matcher, limit, impl_->def_floorplan, [&](uint64_t term) {
    return impl_->pin_id(pin_term_key(eccdb::DesignInstanceTermId{static_cast<eccdb::DesignEntity>(term)}));
  });
}

NameSearchResult Session::search_all(const NameMatcher& matcher, std::size_t limit) const
{
  const auto& design = impl_->context.design();
  const auto& netlist = design.netlistStorage();
  const auto& floorplan = design.floorplanStorage();
  const auto& constraints = design.constraintStorage();
  std::set<uint64_t> ids;
  const auto offer = [&](uint64_t id) {
    ids.insert(id);
    if (ids.size() <= limit) return false;
    ids.erase(std::prev(ids.end()));
    return true;
  };
  const auto finish = [&](bool truncated) {
    if (!matcher.current()) return NameSearchResult{};
    NameSearchResult result{.ids = {}, .truncated = truncated};
    result.ids.reserve(ids.size());
    for (const auto id : ids) result.ids.push_back(id);
    return result;
  };
  const auto instances = search_instances(matcher, limit);
  for (const auto id : instances.ids) offer(id);
  if (instances.truncated) return finish(true);
  if (!matcher.current()) return {};

  const auto nets = search_net_shapes(matcher, limit, true);
  for (const auto id : nets.ids) {
    if (offer(id)) return finish(true);
  }
  if (nets.truncated) return finish(true);
  if (!matcher.current()) return {};

  const auto matches = [&](std::string_view name) {
    return !name.empty() && matcher.decision(::rust::Str{name.data(), name.size()}) == 2;
  };
  for (const auto term : netlist.blockTerms()) {
    if (!matcher.current()) return {};
    if (!matches(netlist.blockTerm(term).name)) continue;
    for (const auto pin_id : netlist.blockPins(term)) {
      const auto complete = impl_->def_floorplan.visit_owner(
          static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignBlockPin), pin_id.packed(),
          [&](const auto& shape) { return matcher.current() && !offer(shape.id); });
      if (!matcher.current()) return {};
      if (!complete) return finish(true);
    }
  }
  for (const auto region_id : constraints.regions()) {
    if (!matcher.current()) return {};
    const auto& region = constraints.region(region_id);
    if (!matches(region.name)) continue;
    bool truncated = false;
    impl_->def_floorplan.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignRegion),
        region_id.packed(), [&](const auto& shape) {
          if (!matcher.current()) return false;
          truncated = offer(shape.id);
          return !truncated;
        });
    if (truncated) return finish(true);
  }
  for (const auto row_id : floorplan.rows()) {
    if (!matcher.current()) return {};
    if (matches(floorplan.row(row_id).name) && offer(row_projection_id(row_id.packed()))) return finish(true);
  }
  return finish(false);
}

NameSearchResult Session::search_nets(const NameMatcher& matcher, std::size_t limit) const
{
  return search_net_shapes(matcher, limit, false);
}

NameSearchResult Session::search_net_shapes(const NameMatcher& matcher, std::size_t limit, bool all_primitives) const
{
  const auto& design = impl_->context.design();
  const auto& netlist = design.netlistStorage();
  const auto& routing = design.routingStorage();
  std::set<uint64_t> ids;
  const auto offer = [&](uint64_t id) {
    ids.insert(id);
    if (ids.size() <= limit) return false;
    ids.erase(std::prev(ids.end()));
    return true;
  };
  const auto finish = [&](bool truncated) {
    NameSearchResult result{.ids = {}, .truncated = truncated};
    result.ids.reserve(ids.size());
    for (const auto id : ids) result.ids.push_back(id);
    return result;
  };
  for (const auto net_id : netlist.nets()) {
    const auto& name = netlist.net(net_id).name;
    const auto decision = matcher.decision(::rust::Str{name.data(), name.size()});
    if (decision == 0) return {};
    if (decision != 2) {
      const auto* aliases = netlist.netAliases(net_id);
      if (!aliases) continue;
      bool matches_alias = false;
      for (const auto& alias : aliases->names) {
        const auto alias_decision = matcher.decision(::rust::Str{alias.data(), alias.size()});
        if (alias_decision == 0) return {};
        if (alias_decision != 2) continue;
        matches_alias = true;
        break;
      }
      if (!matches_alias) continue;
    }
    for (const auto wire_id : routing.wireIds(net_id)) {
      const auto& wire = routing.wire(wire_id);
      const auto* permutation = wire.cold && !wire.cold->permutation.empty() ? &wire.cold->permutation : nullptr;
      for (uint32_t ordinal = 0; ordinal < wire.order.size(); ++ordinal) {
        if (ordinal % 256 == 0 && !matcher.current()) return {};
        const auto index = permutation ? (*permutation)[ordinal] : ordinal;
        if ((all_primitives || eccdb::wireOrderKind(wire.order[index]) == eccdb::RoutePrimitiveKind::kSegment)
            && !wire.deleted(index)
            && offer(eccdb::DesignRoutingStorage::shapeHandle(wire_id, index).packed())) {
          return finish(true);
        }
      }
    }
    const auto complete = impl_->def_floorplan.visit_net(net_id.packed(), [&](const auto& shape) {
      if (!all_primitives && (shape.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kNetVia)
          || shape.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kPinVia)
          || shape.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kVia))) return true;
      return matcher.current() && !offer(shape.id);
    });
    if (!matcher.current()) return {};
    if (!complete) return finish(true);
  }
  return matcher.current() ? finish(false) : NameSearchResult{};
}

NameSearchResult Session::search_pins(
    const PinMatcher& matcher, std::size_t limit, ::rust::Str exact_instance) const
{
  const auto& context = impl_->context;
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto& routing = design.routingStorage();
  const auto* library = context.library();
  std::set<uint64_t> ids;
  std::set<uint64_t> visited_nets;
  bool truncated = false;
  bool cancelled = false;
  const auto offer = [&](uint64_t id) {
    ids.insert(id);
    if (ids.size() <= limit) return;
    ids.erase(std::prev(ids.end()));
    truncated = true;
  };
  const auto match = [&](std::string_view instance, std::string_view pin) {
    const auto decision = matcher.pin_decision(
        ::rust::Str{instance.data() ? instance.data() : "", instance.size()},
        ::rust::Str{pin.data(), pin.size()});
    cancelled = decision == 0;
    return decision == 2;
  };
  const auto append_net = [&](eccdb::DesignNetId net) {
    if (!net || truncated || !visited_nets.insert(net.packed()).second) return;
    for (const auto wire : routing.wireIds(net)) {
      routing.forEachShape(wire, [&](eccdb::ShapeHandle handle, const eccdb::DesignRouteShape& shape,
                                     const eccdb::DesignRouteShapeAttributes*) {
        if (!truncated && std::holds_alternative<eccdb::DesignRouteSegment>(shape.geometry)) offer(handle.packed());
      });
      if (truncated) return;
    }
    impl_->def_floorplan.visit_net(net.packed(), [&](const auto& shape) {
      if (cancelled || truncated) return false;
      if (shape.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kNetVia)
          || shape.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kPinVia)
          || shape.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kVia)) return true;
      offer(shape.id);
      return !truncated;
    });
  };
  if (exact_instance.empty()) {
    for (const auto id : netlist.blockTerms()) {
      const auto& term = netlist.blockTerm(id);
      if (match("", term.name)) {
        for (const auto pin_id : term.pins) {
          impl_->def_floorplan.visit_owner(static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignBlockPin),
              pin_id.packed(), [&](const auto& shape) {
                if (truncated) return false;
                offer(shape.id);
                return !truncated;
              });
          if (truncated) break;
        }
        append_net(term.net);
        append_net(term.special_net);
      }
      if (cancelled || truncated) break;
    }
  }
  if (library && !cancelled && !truncated) {
    const auto visit_instance = [&](const eccdb::DesignInstance& instance,
                                    std::span<const eccdb::DesignInstanceTermId> terms) {
      const auto decision = matcher.instance_decision(::rust::Str{instance.name});
      cancelled = decision == 0;
      if (decision != 2) return;
      const bool placed = eccdb::placedInstanceBounds(design.libraryRegistry(), instance).has_value();
      for (const auto id : terms) {
        const auto& term = netlist.instanceTerm(id);
        const auto& master_term = library->masterTermStorage().masterTerm(term.master_term);
        if (match(instance.name, master_term.name)) {
          if (placed && !master_term.ports.empty()) offer(impl_->pin_id(pin_term_key(id)));
          append_net(term.net);
          append_net(term.special_net);
        }
        if (cancelled || truncated) break;
      }
    };
    if (exact_instance.empty()) {
      const auto instances = design.designRegistry().registry()
          .view<const eccdb::DesignInstance, const eccdb::DesignInstanceTerms>();
      for (const auto entity : instances) {
        visit_instance(instances.get<const eccdb::DesignInstance>(entity),
                       instances.get<const eccdb::DesignInstanceTerms>(entity).values);
        if (cancelled || truncated) break;
      }
    } else if (const auto id = netlist.findInstance({exact_instance.data(), exact_instance.size()})) {
      visit_instance(netlist.instance(id), netlist.instanceTerms(id));
    }
  }
  NameSearchResult result{.ids = {}, .truncated = truncated};
  if (cancelled) return result;
  result.ids.reserve(ids.size());
  for (const auto id : ids) result.ids.push_back(id);
  return result;
}

NearestShape Session::nearest_shape_filtered(int32_t x, int32_t y, int32_t max_distance,
                                             ::rust::Slice<const uint64_t> layers,
                                             uint32_t category_mask) const
{
  const auto radius = std::max(max_distance, 0);
  const auto clip = [](int64_t value) {
    return static_cast<int32_t>(std::clamp(value, int64_t{INT32_MIN}, int64_t{INT32_MAX}));
  };
  const QueryRect search{clip(int64_t{x} - radius), clip(int64_t{y} - radius),
                         clip(int64_t{x} + radius), clip(int64_t{y} + radius)};
  const auto refs = query_refs(max_distance < 0 ? QueryRect{INT32_MIN, INT32_MIN, INT32_MAX, INT32_MAX} : search, layers);
  const auto limit = max_distance < 0 ? UINT64_MAX : static_cast<uint64_t>(radius) * static_cast<uint64_t>(radius);
  NearestShape nearest{.found = false, .entity_id = UINT64_MAX, .distance_squared = UINT64_MAX};
  uint64_t best_layer = UINT64_MAX;
  for (const auto& shape : refs.records) {
    if (shape.kind < 1 || shape.kind > 12) continue;
    const auto category = shape.drawing_category;
    if (category < 32 && (category_mask & (uint32_t{1} << category)) == 0) continue;
    const auto distance = hover_distance_squared(shape, impl_->context.design(), x, y);
    if (distance > limit) continue;
    if (!nearest.found || std::tie(distance, shape.layer, shape.id)
                              < std::tie(nearest.distance_squared, best_layer, nearest.entity_id)) {
      nearest = NearestShape{.found = true, .entity_id = shape.id, .distance_squared = distance};
      best_layer = shape.layer;
    }
  }
  return nearest;
}

ProbeSpatialStats Session::probe_spatial_stats() const
{
  const auto& index = impl_->shape_index;
  const auto viewport = impl_->viewport_cache.statistics({impl_->context.revision(), geometry_epoch()});
  const auto spatial_memory = index.memoryStats();
  const std::lock_guard overview_lock(impl_->overview_mutex);
  return {.indexed_shapes = index.indexedShapeCount(), .built_layers = index.builtLayerCount(),
          .overview_tiles = impl_->overview ? impl_->overview->occupied_tile_count() : 0,
          .viewport_full_queries = viewport.full_queries, .viewport_strip_queries = viewport.strip_queries,
          .viewport_reuses = viewport.reuses, .viewport_retained_windows = viewport.retained_windows,
          .viewport_retained_candidates = viewport.retained_candidates,
          .viewport_retained_candidate_bytes = viewport.retained_candidate_bytes,
          .viewport_cache_current = viewport.version_current,
          .geometry_epoch = geometry_epoch(), .revision = revision(),
          .spatial_record_capacity_bytes = spatial_memory.record_capacity_bytes,
          .spatial_lookup_value_bytes = spatial_memory.lookup_value_bytes,
          .spatial_tree_value_bytes = spatial_memory.tree_value_bytes,
          .overview_tile_value_bytes = 0,
          .overview_vector_capacity_bytes = 0,
          .coarse_overview_payload_bytes = impl_->overview ? impl_->overview->retained_payload_bytes() : 0,
          .disk_overview_hits = impl_->disk_overview_hits,
          .disk_overview_misses = impl_->disk_overview_misses};
}

ProbeLayerSample Session::probe_layer_sample(const QueryRect& rect, uint64_t layer, std::size_t limit) const
{
  ProbeLayerSample result{};
  if (limit == 0) return result;
  if (layer == 0) {
    const std::array<uint64_t, 1> layers{0};
    const auto refs = query_refs(rect, ::rust::Slice<const uint64_t>{layers.data(), layers.size()});
    result.candidates = refs.spatial_candidates;
    for (const auto& shape : refs.records) {
      if (result.ids.size() == limit) { result.limit_reached = true; break; }
      result.ids.push_back(shape.id);
    }
    return result;
  }
  const auto projected = impl_->def_floorplan.query({rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}, {&layer, 1},
                                                   UINT32_MAX, limit);
  for (const auto& shape : projected.handles) result.ids.push_back(shape.id);
  const auto remaining = limit - result.ids.size();
  result.candidates = projected.handles.size();
  result.limit_reached = projected.truncated || remaining == 0;
  if (remaining == 0) return result;
  std::size_t examined = 0;
  const auto sample = impl_->shape_index.queryLayerSample(layer, {rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}, remaining,
                                                         &examined);
  result.candidates += examined;
  result.limit_reached |= examined == remaining;
  for (const auto id : sample) result.ids.push_back(id.packed());
  return result;
}

::rust::Vec<uint64_t> Session::probe_owner_shapes(::rust::Str type, bool has_owner, uint64_t owner) const
{
  using namespace eccdb;
  const std::string_view requested{type.data(), type.size()};
  const QueryRect full{INT32_MIN, INT32_MIN, INT32_MAX, INT32_MAX};
  std::set<uint64_t> ids;
  const auto offer = [&](uint64_t id, uint64_t actual, std::string_view label, uint64_t alternate = UINT64_MAX) {
    if (!label.empty() && requested == label
        && (!has_owner || owner == actual || (alternate != UINT64_MAX && owner == alternate))) ids.insert(id);
  };
  if (requested == "instance_pin_port_shape" || requested == "pin_port_shape" || requested == "obs") {
    std::vector<uint64_t> layers;
    for (const auto& layer : layer_catalog()) layers.push_back(layer.id);
    const auto category = requested == "obs" ? category_value(ViewerDrawingCategory::kObstructions) : kPinCategory;
    const auto details = query_instance_details(full, ::rust::Slice<const uint64_t>{layers.data(), layers.size()},
                                                 uint32_t{1} << category, UINT32_MAX);
    for (const auto& primitive : details.primitives) {
      offer(primitive.entity_id, primitive.owner, requested);
    }
  }
  const auto& design = impl_->context.design();
  const auto& netlist = design.netlistStorage();
  for (const auto& shape : query_refs(full, {}).records) {
    const auto domain = static_cast<GeometryOwnerDomain>(shape.owner_domain);
    const auto kind = static_cast<GeometryShapeKind>(shape.kind);
    const auto is_via = is_via_kind(kind);
    if (is_via) offer(shape.id, shape.owner, "via", shape.net);
    if (domain == GeometryOwnerDomain::kDesignWire || domain == GeometryOwnerDomain::kDesignNet) {
      const DesignNetId net{static_cast<DesignEntity>(shape.net)};
      if (!is_via && netlist.contains(net)) {
        offer(shape.id, shape.owner, owner_type_label(shape.owner_domain, shape.id, kind, netlist.isSpecialNet(net)),
              shape.net);
      }
    } else {
      offer(shape.id, shape.owner, owner_type_label(shape.owner_domain, shape.id, kind, false));
      if (domain == GeometryOwnerDomain::kDesignBlockPin) offer(shape.id, shape.owner, "pin_port_shape");
      if (domain == GeometryOwnerDomain::kDesignTrackAssignment) offer(shape.id, shape.owner, "track_grid");
    }
  }
  ::rust::Vec<uint64_t> result;
  result.reserve(ids.size());
  for (const auto id : ids) result.push_back(id);
  return result;
}

ShapeBatch Session::query_refs(const QueryRect& rect, ::rust::Slice<const uint64_t> layers) const
{
  eccdb::GeometryQueryFilter filter;
  filter.layers.reserve(layers.size());
  for (const auto layer : layers) filter.layers.push_back(layer);

  std::size_t spatial_candidates = 0;
  const auto ids = impl_->shape_index.queryMatchingLayers(
      eccdb::Rect{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}.normalized(), filter, spatial_candidates);
  const geometry::GeometryProjection projection{impl_->context, impl_->shape_index};
  ShapeBatch result;
  result.geometry_epoch = geometry_epoch();
  result.spatial_candidates = spatial_candidates;
  result.records.reserve(ids.size());
  const auto append = [&](const geometry::GeometryShapeRef& ref) {
    result.records.push_back(ShapeRef{
        .id = ref.id,
        .kind = ref.kind,
        .owner_domain = ref.owner_domain,
        .owner = ref.owner,
        .net = ref.net,
        .wire = ref.wire,
        .layer = normalize_layer_id(ref.layer),
        .drawing_category = drawing_category(ref, impl_->context),
        .ll_x = ref.bounds.ll_x,
        .ll_y = ref.bounds.ll_y,
        .ur_x = ref.bounds.ur_x,
        .ur_y = ref.bounds.ur_y,
        .flags = ref.flags,
        .source_path = ref.source_path,
    });
  };
  for (const auto id : ids) append(projection.shapeRef(id));
  const auto projected = impl_->def_floorplan.query({rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y},
      {layers.data(), layers.size()}, UINT32_MAX, std::numeric_limits<std::size_t>::max());
  result.spatial_candidates += projected.handles.size();
  for (const auto& ref : projected.handles) append(ref);
  if (layers.empty() || std::find(layers.begin(), layers.end(), uint64_t{0}) != layers.end()) {
    const auto& context = impl_->context;
    const auto& design = context.design();
    const auto& netlist = design.netlistStorage();
    const auto instances = impl_->context.design().instanceIndex().queryInstances({rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y});
    result.records.reserve(result.records.size() + instances.size() * 2);
    for (const auto instance_id : instances) {
      const auto& instance = netlist.instance(instance_id);
      const auto bounds = eccdb::placedInstanceBounds(design.libraryRegistry(), instance);
      if (!bounds) continue;
      const auto packed_id = instance_id.packed();
      result.records.push_back(ShapeRef{
          .id = instance_projection_id(packed_id),
          .kind = 5,
          .owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance),
          .owner = packed_id,
          .net = UINT64_MAX,
          .wire = UINT64_MAX,
          .layer = 0,
          .drawing_category = instance_category(instance_id, context),
          .ll_x = bounds->ll_x,
          .ll_y = bounds->ll_y,
          .ur_x = bounds->ur_x,
          .ur_y = bounds->ur_y,
          .flags = instance.flags,
          .source_path = UINT32_MAX,
      });
    }
    const auto projections = impl_->floorplan_projections.query(context,
        eccdb::Rect{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}.normalized(),
        true, true, std::numeric_limits<std::size_t>::max());
    for (const auto& item : projections.handles) {
      const auto owner_domain = item.halo ? static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance) : kRowOwnerDomain;
      const auto flags = item.halo
          ? netlist.instance(eccdb::DesignInstanceId{static_cast<eccdb::DesignEntity>(item.owner)}).flags : 0;
      result.records.push_back(ShapeRef{
          .id = floorplan_projection_id(item),
          .kind = item.halo ? uint8_t{5} : uint8_t{2},
          .owner_domain = owner_domain,
          .owner = item.owner,
          .net = UINT64_MAX,
          .wire = UINT64_MAX,
          .layer = 0,
          .drawing_category = item.halo ? kHaloCategory : kRowCategory,
          .ll_x = item.bounds.ll_x,
          .ll_y = item.bounds.ll_y,
          .ur_x = item.bounds.ur_x,
          .ur_y = item.bounds.ur_y,
          .flags = flags,
          .source_path = UINT32_MAX,
      });
    }
  }
  return result;
}

NameSearchResult Session::marquee(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                  uint32_t category_mask, std::size_t limit) const
{
  using namespace eccdb;
  NameSearchResult result{};
  if (category_mask == 0) return result;

  constexpr std::size_t kCandidateLimit = 16384;
  const auto box = Rect{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}.normalized();
  auto& context = impl_->context;
  const auto& design = context.design();
  const auto category_visible = [&](uint8_t category) { return (category_mask & (uint32_t{1} << category)) != 0; };
  const auto append = [&](uint64_t id) {
    if (result.ids.size() == limit) {
      result.truncated = true;
      return false;
    }
    result.ids.push_back(id);
    return true;
  };

  GeometryQueryFilter filter;
  filter.layers.assign(layers.begin(), layers.end());
  std::vector<uint64_t> candidates;
  candidates.reserve(std::min<std::size_t>(limit, kCandidateLimit));
  (void)impl_->shape_index.queryFirst(box, filter, [&](ShapeHandle id) {
    if (candidates.size() == kCandidateLimit) {
      result.truncated = true;
      return true;
    }
    candidates.push_back(id.packed());
    return false;
  });
  std::sort(candidates.begin(), candidates.end());
  auto payload = geometry::GeometryProjection{context, impl_->shape_index}.fetchShapes(candidates);
  std::vector<bool> via_headers(payload.headers.size(), false);
  for (const auto& via : payload.vias) via_headers[via.header_index] = true;
  const auto visible = [&](uint32_t header, uint64_t layer) {
    const auto category = via_headers[header] ? category_value(ViewerDrawingCategory::kVias)
                                             : drawing_category(payload.headers[header], context);
    return category_visible(category) && layer_visible(normalize_layer_id(layer), layers);
  };
  std::erase_if(payload.segments, [&](const auto& value) {
    return !visible(value.header_index, payload.headers[value.header_index].layer);
  });
  const auto hidden = [&](const auto& value) { return !visible(value.header_index, value.layer); };
  std::erase_if(payload.rectangles, hidden);
  std::erase_if(payload.polygons, hidden);
  std::erase_if(payload.points, hidden);
  for (const auto id : geometry::intersectGeometry(payload, box)) {
    if (!append(id)) return result;
  }
  const auto def_shapes = impl_->query_projected(box, {layers.data(), layers.size()},
      category_mask, kCandidateLimit - candidates.size());
  result.truncated |= def_shapes.truncated;
  for (const auto id : geometry::intersectGeometry(impl_->def_floorplan.payload(shape_ids(def_shapes), {layers.data(), layers.size()}), box)) {
    if (!append(id)) return result;
  }

  if (!layer_visible(0, layers)) return result;
  const auto& netlist = design.netlistStorage();
  const auto instances = impl_->context.design().instanceIndex().queryInstancesPrefix(box, kCandidateLimit);
  result.truncated |= instances.truncated;
  for (const auto id : instances.handles) {
    const auto& instance = netlist.instance(id);
    const auto bounds = placedInstanceBounds(design.libraryRegistry(), instance);
    if (!bounds) continue;
    if (category_visible(instance_category(id, context)) && !append(instance_projection_id(id.packed()))) return result;
  }
  const auto projected = impl_->floorplan_projections.query(context, box, category_visible(kHaloCategory),
                                                            category_visible(kRowCategory), kCandidateLimit);
  result.truncated |= projected.truncated;
  for (const auto& item : projected.handles) {
    if (!append(floorplan_projection_id(item))) break;
  }
  return result;
}

namespace {

constexpr std::size_t kRenderChunkPrimitives = 512;
constexpr std::size_t kRenderChunkVertices = 2048;

bool publish_render_batch(RenderBatch& batch, ExactViewportSink& sink)
{
  if (batch.primitives.empty()) return true;
  const auto epoch = batch.geometry_epoch;
  if (!sink.publish(std::move(batch))) return false;
  batch = RenderBatch{};
  batch.geometry_epoch = epoch;
  return true;
}

bool publish_full_render_batch(RenderBatch& batch, ExactViewportSink* sink)
{
  return !sink || (batch.primitives.size() < kRenderChunkPrimitives && batch.vertices.size() < kRenderChunkVertices)
         || publish_render_batch(batch, *sink);
}

bool charge_render_vertices(std::size_t* remaining_vertices, std::size_t count)
{
  if (!remaining_vertices) return true;
  if (count > *remaining_vertices) return false;
  *remaining_vertices -= count;
  return true;
}

bool append_render_payload(RenderBatch& result, const geometry::GeometryPayloadBatch& batch,
                           const eccdb::DatabaseContext& context, uint32_t category_mask,
                           std::size_t limit = std::numeric_limits<std::size_t>::max(),
                           const ViewportCancellation* cancellation = nullptr,
                           std::size_t* remaining_vertices = nullptr, ExactViewportSink* sink = nullptr)
{
  result.geometry_epoch = batch.geometry_epoch;
  const auto cancelled = [&] { return cancellation && cancellation->is_cancelled(); };
  std::vector<bool> via_headers(batch.headers.size(), false);
  for (const auto& via : batch.vias) {
    if (cancelled()) return false;
    if (via.header_index >= via_headers.size()) throw std::logic_error("geometry payload VIA header index is invalid");
    via_headers[via.header_index] = true;
  }
  const auto header_category = [&](uint32_t header_index) {
    if (header_index >= batch.headers.size()) throw std::logic_error("geometry payload header index is invalid");
    return via_headers[header_index] ? category_value(ViewerDrawingCategory::kVias)
                                    : drawing_category(batch.headers[header_index], context);
  };
  const auto category_visible = [&](uint32_t header_index) {
    const auto category = header_category(header_index);
    return category >= 32 || (category_mask & (uint32_t{1} << category)) != 0;
  };
  const auto count = batch.segments.size() + batch.rectangles.size() + batch.polygons.size() + batch.points.size();
  const auto reserve = std::min(count, limit - result.primitives.size());
  result.primitives.reserve(result.primitives.size() + (sink ? std::min(reserve, kRenderChunkPrimitives) : reserve));

  const auto append_vertex = [&](int32_t x, int32_t y) {
    result.vertices.push_back(RenderVertex{.x = x, .y = y});
  };
  const auto append_primitive = [&](uint32_t header_index, uint64_t layer, uint8_t kind, int32_t width,
                                    uint32_t flags, uint32_t first_vertex, uint32_t vertex_count,
                                    double begin_cap = 0.0, double end_cap = 0.0) {
    if (header_index >= batch.headers.size()) throw std::logic_error("geometry payload header index is invalid");
    const auto& header = batch.headers[header_index];
    const auto category = header_category(header_index);
    result.primitives.push_back(RenderPrimitive{
        .entity_id = header.id,
        .layer = normalize_layer_id(layer),
        .owner_domain = header.owner_domain,
        .owner = header.owner,
        .net = header.net,
        .wire = header.wire,
        .source_path = header.source_path,
        .drawing_category = category,
        .kind = kind,
        .first_vertex = first_vertex,
        .vertex_count = vertex_count,
        .width = width,
        .flags = flags,
        .begin_cap = begin_cap,
        .end_cap = end_cap,
    });
    return publish_full_render_batch(result, sink);
  };

  for (const auto& segment : batch.segments) {
    if (result.primitives.size() == limit) return true;
    if (cancelled()) return false;
    if (segment.header_index >= batch.headers.size()) throw std::logic_error("geometry payload header index is invalid");
    if (!category_visible(segment.header_index)) continue;
    if (!charge_render_vertices(remaining_vertices, 2)) return false;
    const auto first = static_cast<uint32_t>(result.vertices.size());
    append_vertex(segment.p0.x, segment.p0.y);
    append_vertex(segment.p1.x, segment.p1.y);
    if (!append_primitive(segment.header_index, batch.headers[segment.header_index].layer, 1, segment.width,
                          segment.begin_flags | segment.end_flags, first, 2, segment.begin_cap, segment.end_cap)) {
      return false;
    }
  }
  for (const auto& rectangle : batch.rectangles) {
    if (result.primitives.size() == limit) return true;
    if (cancelled()) return false;
    if (!category_visible(rectangle.header_index)) continue;
    if (!charge_render_vertices(remaining_vertices, 4)) return false;
    const auto first = static_cast<uint32_t>(result.vertices.size());
    append_vertex(rectangle.rectangle.ll_x, rectangle.rectangle.ll_y);
    append_vertex(rectangle.rectangle.ur_x, rectangle.rectangle.ll_y);
    append_vertex(rectangle.rectangle.ur_x, rectangle.rectangle.ur_y);
    append_vertex(rectangle.rectangle.ll_x, rectangle.rectangle.ur_y);
    if (!append_primitive(rectangle.header_index, rectangle.layer, 2, 0, rectangle.flags, first, 4)) return false;
  }
  for (const auto& polygon : batch.polygons) {
    if (result.primitives.size() == limit) return true;
    if (cancelled()) return false;
    if (!category_visible(polygon.header_index)) continue;
    if (!charge_render_vertices(remaining_vertices, polygon.point_count)) return false;
    const auto first = static_cast<uint32_t>(result.vertices.size());
    for (uint32_t index = 0; index < polygon.point_count; ++index) {
      const auto point_index = static_cast<std::size_t>(polygon.point_offset) + index;
      const auto& point = batch.polygon_points.at(point_index);
      append_vertex(point.x, point.y);
    }
    if (!append_primitive(polygon.header_index, polygon.layer, 3, 0, polygon.flags, first, polygon.point_count)) {
      return false;
    }
  }
  for (const auto& point : batch.points) {
    if (result.primitives.size() == limit) return true;
    if (cancelled()) return false;
    if (!category_visible(point.header_index)) continue;
    if (!charge_render_vertices(remaining_vertices, 17)) return false;
    const auto first = static_cast<uint32_t>(result.vertices.size());
    append_vertex(point.point.x, point.point.y);
    if (!append_primitive(point.header_index, point.layer, 4, 0, point.flags, first, 1)) return false;
  }
  return !cancelled();
}

}  // namespace

namespace {
void append_instance_geometry(RenderBatch& result, uint64_t id, uint64_t instance, uint64_t layer, uint64_t net,
                              uint8_t category, uint32_t flags, eccdb::Rect bounds,
                              std::span<const eccdb::Point> points)
{
  const auto first = static_cast<uint32_t>(result.vertices.size());
  if (points.empty()) {
    result.vertices.push_back({bounds.ll_x, bounds.ll_y});
    result.vertices.push_back({bounds.ur_x, bounds.ll_y});
    result.vertices.push_back({bounds.ur_x, bounds.ur_y});
    result.vertices.push_back({bounds.ll_x, bounds.ur_y});
  } else {
    for (const auto point : points) result.vertices.push_back({point.x, point.y});
  }
  result.primitives.push_back({
      .entity_id = id, .layer = layer, .owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance),
      .owner = instance, .net = net, .wire = UINT64_MAX, .source_path = UINT32_MAX,
      .drawing_category = category, .kind = points.empty() ? uint8_t{2} : uint8_t{3},
      .first_vertex = first, .vertex_count = static_cast<uint32_t>(result.vertices.size() - first),
      .width = 0, .flags = flags});
}
}  // namespace

void Session::append_obstruction(RenderBatch& result, uint64_t id, const QueryRect* rect,
                                 ::rust::Slice<const uint64_t> layers, std::size_t limit) const
{
  if (result.primitives.size() >= limit) return;
  impl_->visit_obstruction(id, [&](auto instance, auto layer, auto flags, auto bounds, auto points) {
    if (layer_visible(layer, layers) && (!rect || intersects(bounds, *rect))) {
      append_instance_geometry(result, id, instance.packed(), layer, UINT64_MAX,
                               kObstructionCategory, flags, bounds, points);
    }
  });
}

RenderBatch Session::render_entities(::rust::Slice<const uint64_t> ids) const
{
  RenderBatch result;
  std::vector<uint64_t> canonical;
  std::vector<uint64_t> floorplan;
  canonical.reserve(ids.size());
  for (const auto id : ids) {
    if ((id & ~kProjectionPayloadMask) == kObstructionTag) {
      append_obstruction(result, id, nullptr, {}, std::numeric_limits<std::size_t>::max());
    } else if (DefFloorplanProjection::contains_id(id)) {
      floorplan.push_back(id);
    } else {
      canonical.push_back(id);
    }
  }
  const auto payload = geometry::GeometryProjection{impl_->context, impl_->shape_index}.fetchShapes(canonical);
  append_render_payload(result, payload, impl_->context, UINT32_MAX);
  if (!floorplan.empty()) {
    append_render_payload(result, impl_->def_floorplan.payload(floorplan), impl_->context, UINT32_MAX);
  }
  return result;
}

RenderBatch Session::render_highlights(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                       uint32_t category_mask, ::rust::Slice<const uint64_t> ids,
                                       uint64_t net, std::size_t limit) const
{
  using namespace eccdb;
  RenderBatch result;
  result.geometry_epoch = geometry_epoch();
  if (limit == 0 || layers.empty() || category_mask == 0) return result;
  const auto& context = impl_->context;
  const auto& design = context.design();
  const auto& routing = design.routingStorage();
  const Rect viewport{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y};
  std::unordered_set<uint64_t> seen;
  std::vector<uint64_t> shapes;
  for (const auto id : ids) {
    if (shapes.size() + result.primitives.size() >= limit) break;
    if (!seen.insert(id).second) continue;
    const auto tag = id >> 60;
    if (tag >= 2 && tag <= 4) {
      if (!layer_visible(0, layers)) continue;
      const auto detail = entity_detail(id);
      const Rect bounds{detail.ll_x, detail.ll_y, detail.ur_x, detail.ur_y};
      if (!detail.found || (category_mask & (uint32_t{1} << detail.drawing_category)) == 0
          || !bounds.intersects(viewport)) continue;
      const auto first = static_cast<uint32_t>(result.vertices.size());
      result.vertices.push_back({bounds.ll_x, bounds.ll_y});
      result.vertices.push_back({bounds.ur_x, bounds.ll_y});
      result.vertices.push_back({bounds.ur_x, bounds.ur_y});
      result.vertices.push_back({bounds.ll_x, bounds.ur_y});
      result.primitives.push_back({
          .entity_id = id, .layer = 0, .owner_domain = detail.owner_domain, .owner = detail.owner,
          .net = detail.net, .wire = detail.wire, .source_path = detail.source_path,
          .drawing_category = detail.drawing_category, .kind = 2, .first_vertex = first,
          .vertex_count = 4, .flags = detail.flags});
    } else if (tag == 5) {
      if (category_mask & (uint32_t{1} << kPinCategory)) {
        append_pin_highlights(result, id, &rect, layers, limit - shapes.size());
      }
    } else if ((id & ~kProjectionPayloadMask) == kObstructionTag) {
      if (category_mask & (uint32_t{1} << kObstructionCategory)) {
        append_obstruction(result, id, &rect, layers, limit - shapes.size());
      }
    } else if (DefFloorplanProjection::contains_id(id)) {
      const auto shape = impl_->def_floorplan.find(id);
      if (shape && shape->intersects(viewport, {layers.data(), layers.size()})) {
        append_render_payload(result, impl_->def_floorplan.payload({&id, 1}, {layers.data(), layers.size()}), context,
                              category_mask, limit - shapes.size());
      }
    } else if (routing.contains(ShapeHandle{id}) && routing.shapeBoundingBox(ShapeHandle{id}).intersects(viewport)) {
      shapes.push_back(id);
    }
  }
  const auto append_shapes = [&] {
    if (shapes.empty()) return;
    auto payload = geometry::GeometryProjection{impl_->context, impl_->shape_index}.fetchShapes(shapes);
    std::erase_if(payload.segments, [&](const auto& item) {
      return !layer_visible(normalize_layer_id(payload.headers[item.header_index].layer), layers);
    });
    const auto hidden = [&](const auto& item) { return !layer_visible(normalize_layer_id(item.layer), layers); };
    std::erase_if(payload.rectangles, hidden);
    std::erase_if(payload.polygons, hidden);
    std::erase_if(payload.points, hidden);
    append_render_payload(result, payload, context, category_mask, limit);
    shapes.clear();
  };
  append_shapes();
  if (net != UINT64_MAX && result.primitives.size() < limit) {
    GeometryQueryFilter filter;
    filter.net = net;
    filter.layers.assign(layers.begin(), layers.end());
    const auto remaining = limit - result.primitives.size();
    (void)impl_->shape_index.queryFirst(viewport, filter, [&](ShapeHandle id) {
      if (seen.insert(id.packed()).second) shapes.push_back(id.packed());
      return shapes.size() >= remaining;
    });
    append_shapes();
    impl_->def_floorplan.visit_net(net, [&](const auto& shape) {
      if (result.primitives.size() >= limit) return false;
      const auto projected = impl_->def_floorplan.find(shape.id);
      if (projected && projected->intersects(viewport, {layers.data(), layers.size()}) && seen.insert(shape.id).second) {
        append_render_payload(result, impl_->def_floorplan.payload({&shape.id, 1}, {layers.data(), layers.size()}), context, category_mask, limit);
      }
      return result.primitives.size() < limit;
    }, true);
  }
  return result;
}

::rust::Vec<RenderLabel> Session::render_labels(const RenderBatch& batch, ::rust::Slice<const uint32_t> indices) const
{
  using namespace eccdb;
  ::rust::Vec<RenderLabel> result;
  if (batch.geometry_epoch != geometry_epoch()) return result;
  const auto& netlist = impl_->context.design().netlistStorage();
  // Must match the bridge's UI label kinds in order.
  enum class Kind : uint8_t { kIoPin, kPin, kNet, kPdn, kInstance };
  result.reserve(indices.size());
  for (const auto index : indices) {
    if (index >= batch.primitives.size()) continue;
    const auto& primitive = batch.primitives[index];
    const auto tagged_kind = primitive.entity_id >> 60;
    const auto domain = static_cast<GeometryOwnerDomain>(primitive.owner_domain);
    const auto owner = static_cast<DesignEntity>(primitive.owner);
    std::string_view name;
    Kind kind{};
    uint64_t label_owner = primitive.owner;
    if (tagged_kind == 5 && primitive.kind == 2) {
      const auto key = impl_->pin_key(primitive.entity_id);
      if (!key || !impl_->context.library()) continue;
      const auto id = DesignInstanceTermId{static_cast<DesignEntity>(std::get<0>(*key))};
      if (!netlist.contains(id)) continue;
      name = impl_->context.library()->masterTermStorage().masterTerm(netlist.instanceTerm(id).master_term).name;
      kind = Kind::kPin;
      label_owner = id.packed();
    } else if (domain == GeometryOwnerDomain::kDesignBlockPin && primitive.kind == 2) {
      const auto id = DesignBlockPinId{owner};
      if (!netlist.contains(id)) continue;
      name = netlist.blockTerm(netlist.blockPin(id).term).name;
      kind = Kind::kIoPin;
    } else if (domain == GeometryOwnerDomain::kDesignInstance && tagged_kind == 2 && primitive.kind == 2) {
      const auto id = DesignInstanceId{owner};
      if (!netlist.contains(id)) continue;
      name = netlist.instance(id).name;
      kind = Kind::kInstance;
    } else if (domain == GeometryOwnerDomain::kDesignWire && primitive.kind == 1) {
      const auto id = DesignNetId{static_cast<DesignEntity>(primitive.net)};
      if (primitive.net == UINT64_MAX || !netlist.contains(id)) continue;
      name = netlist.net(id).name;
      kind = netlist.isSpecialNet(id) ? Kind::kPdn : Kind::kNet;
    }
    if (!name.empty()) {
      result.push_back({index, static_cast<uint8_t>(kind), label_owner, ::rust::String{name.data(), name.size()}});
    }
  }
  return result;
}

RenderBatch Session::query_scene_3d(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                   uint32_t category_mask, ::rust::Slice<const uint64_t> priority,
                                   uint64_t highlighted_net, std::size_t limit) const
{
  using namespace eccdb;
  RenderBatch result;
  result.geometry_epoch = geometry_epoch();
  if (limit == 0 || layers.empty() || category_mask == 0) return result;
  const auto& context = impl_->context;
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto& routing = design.routingStorage();
  const auto box = Rect{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y};
  const auto category_visible = [category_mask](uint8_t category) {
    return category < 32 && (category_mask & (uint32_t{1} << category));
  };
  const auto instance_visible = [&](DesignInstanceId id) {
    return netlist.contains(id) && category_visible(instance_category(id, context));
  };
  const auto offer_instance = [&](DesignInstanceId id) {
    if (!instance_visible(id)) return;
    const auto& instance = netlist.instance(id);
    const auto bounds = placedInstanceBounds(design.libraryRegistry(), instance);
    if (!bounds || !intersects(*bounds, rect)) return;
    const auto first = static_cast<uint32_t>(result.vertices.size());
    result.vertices.push_back({bounds->ll_x, bounds->ll_y});
    result.vertices.push_back({bounds->ur_x, bounds->ll_y});
    result.vertices.push_back({bounds->ur_x, bounds->ur_y});
    result.vertices.push_back({bounds->ll_x, bounds->ur_y});
    result.primitives.push_back({
        .entity_id = instance_projection_id(id.packed()), .layer = 0,
        .owner_domain = static_cast<uint8_t>(GeometryOwnerDomain::kDesignInstance), .owner = id.packed(),
        .net = UINT64_MAX, .wire = UINT64_MAX, .source_path = UINT32_MAX,
        .drawing_category = instance_category(id, context), .kind = 2, .first_vertex = first,
        .vertex_count = 4, .width = 0, .flags = instance.flags});
  };

  GeometryQueryFilter filter;
  filter.layers.assign(layers.begin(), layers.end());
  std::unordered_set<uint64_t> seen;
  std::vector<uint64_t> candidates;
  const auto append_candidates = [&] {
    auto payload = geometry::GeometryProjection{impl_->context, impl_->shape_index}.fetchShapes(candidates);
    std::erase_if(payload.segments, [&](const auto& value) {
      return !layer_visible(normalize_layer_id(payload.headers[value.header_index].layer), layers);
    });
    const auto hidden = [&](const auto& value) { return !layer_visible(normalize_layer_id(value.layer), layers); };
    std::erase_if(payload.rectangles, hidden);
    std::erase_if(payload.polygons, hidden);
    std::erase_if(payload.points, hidden);
    append_render_payload(result, payload, context, category_mask, limit);
    candidates.clear();
  };
  const bool instances_visible = layer_visible(0, layers) && (category_mask & 0x7U);
  for (const auto id : priority) {
    if (candidates.size() + result.primitives.size() >= limit) break;
    if (!seen.insert(id).second) continue;
    const auto tag = id >> 60;
    if (tag == 2 && instances_visible) {
      offer_instance(DesignInstanceId{static_cast<DesignEntity>(id & kProjectionPayloadMask)});
    } else if (tag == 5 && category_visible(kPinCategory)) {
      append_pin_highlights(result, id, &rect, layers, limit - candidates.size());
    } else if ((id & ~kProjectionPayloadMask) == kObstructionTag && category_visible(kObstructionCategory)) {
      append_obstruction(result, id, &rect, layers, limit - candidates.size());
    } else if (DefFloorplanProjection::contains_id(id)) {
      const auto shape = impl_->def_floorplan.find(id);
      if (shape && shape->intersects(box, {layers.data(), layers.size()})) {
        append_render_payload(result, impl_->def_floorplan.payload({&id, 1}, {layers.data(), layers.size()}), context,
                              category_mask, limit - candidates.size());
      }
    } else if (routing.contains(ShapeHandle{id})) {
      if (const auto bounds = impl_->shape_index.bounds(ShapeHandle{id}); bounds && intersects(*bounds, rect)) {
        candidates.push_back(id);
      }
    }
  }
  if (!candidates.empty()) append_candidates();
  if (highlighted_net != UINT64_MAX && result.primitives.size() < limit) {
    auto net_filter = filter;
    net_filter.net = highlighted_net;
    const auto net_budget = std::min(std::size_t{4096}, limit - result.primitives.size());
    (void)impl_->shape_index.queryFirst(box, net_filter, [&](ShapeHandle id) {
      if (seen.insert(id.packed()).second) candidates.push_back(id.packed());
      return candidates.size() >= net_budget;
    });
    if (!candidates.empty()) append_candidates();
    impl_->def_floorplan.visit_net(highlighted_net, [&](const auto& shape) {
      if (result.primitives.size() >= limit) return false;
      const auto projected = impl_->def_floorplan.find(shape.id);
      if (projected && projected->intersects(box, {layers.data(), layers.size()}) && seen.insert(shape.id).second) {
        append_render_payload(result, impl_->def_floorplan.payload({&shape.id, 1}, {layers.data(), layers.size()}), context, category_mask, limit);
      }
      return result.primitives.size() < limit;
    }, true);
  }
  const auto remaining = limit - result.primitives.size();
  const auto instance_budget = instances_visible ? std::min(remaining, std::max(remaining / 8, std::size_t{1})) : 0;
  if (instance_budget) {
    const auto instances = impl_->context.design().instanceIndex().queryInstancesPrefix(box, instance_budget);
    for (const auto id : instances.handles) {
      if (seen.insert(instance_projection_id(id.packed())).second) offer_instance(id);
    }
  }
  const auto candidate_budget = limit - result.primitives.size();
  if (candidates.size() < candidate_budget) {
    (void)impl_->shape_index.queryFirst(box, filter, [&](ShapeHandle id) {
      if (seen.insert(id.packed()).second) candidates.push_back(id.packed());
      return candidates.size() >= candidate_budget;
    });
  }
  if (!candidates.empty()) append_candidates();
  if (result.primitives.size() < limit) {
    const auto projected = impl_->query_projected(box, {layers.data(), layers.size()},
        category_mask, limit - result.primitives.size());
    auto ids = shape_ids(projected);
    std::erase_if(ids, [&](uint64_t id) { return seen.contains(id); });
    if (!ids.empty()) append_render_payload(result, impl_->def_floorplan.payload(ids, {layers.data(), layers.size()}), context, category_mask, limit);
  }
  return result;
}

std::unique_ptr<ViewportCancellation> new_viewport_cancellation()
{
  return std::make_unique<ViewportCancellation>();
}

RenderBatch Session::query_render(const QueryRect& rect, ::rust::Slice<const uint64_t> layers) const
{
  return query_render_filtered(rect, layers, UINT32_MAX);
}

RenderBatch Session::query_render_filtered(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                           uint32_t category_mask) const
{
  auto remaining_vertices = std::numeric_limits<std::size_t>::max();
  return render_viewport(rect, layers, category_mask, remaining_vertices, nullptr).batch;
}

RulerSnapResult Session::snap_ruler(const RulerSnapRequest& request, ::rust::Slice<const uint64_t> layers,
    uint32_t category_mask, ::rust::Slice<const RenderPrimitive> details, ::rust::Slice<const RenderVertex> vertices,
    ::rust::Slice<const QueryRect> report_bounds) const
{
  const auto& [anchor, pointer, radius_dbu, include_design] = request;
  const int64_t radius = std::max(radius_dbu, 0);
  const bool horizontal = std::abs(int64_t{pointer.x} - anchor.x) >= std::abs(int64_t{pointer.y} - anchor.y);
  RulerSnapResult result{};
  auto best = radius * radius;
  const auto consider = [&](int32_t x, int32_t y) {
    const auto dx = std::abs(int64_t{x} - pointer.x);
    const auto dy = std::abs(int64_t{y} - pointer.y);
    if (dx > radius || dy > radius) return;
    const auto distance = dx * dx + dy * dy;
    if (distance < best || (distance == best && !result.found)) {
      result = {true, {x, y}};
      best = distance;
    }
  };
  const auto rectangle = [&](int32_t lx, int32_t ly, int32_t hx, int32_t hy) {
    if (horizontal && ly <= anchor.y && anchor.y <= hy) {
      consider(lx, anchor.y);
      consider(hx, anchor.y);
    } else if (!horizontal && lx <= anchor.x && anchor.x <= hx) {
      consider(anchor.x, ly);
      consider(anchor.x, hy);
    }
  };
  const auto consume = [&](const auto& primitives, const auto& points) {
    for (const auto& primitive : primitives) {
      const std::size_t first = primitive.first_vertex;
      if (primitive.kind != 2 || primitive.vertex_count != 4 ||
          first > points.size() || points.size() - first < 4) continue;
      const auto& a = points[first];
      const auto& b = points[first + 2];
      rectangle(std::min(a.x, b.x), std::min(a.y, b.y), std::max(a.x, b.x), std::max(a.y, b.y));
    }
  };
  if (include_design && !layers.empty()) {
    const auto coordinate = [](int64_t value) { return static_cast<int32_t>(std::clamp(value, int64_t{INT32_MIN}, int64_t{INT32_MAX})); };
    const QueryRect window{coordinate(pointer.x - radius), coordinate(pointer.y - radius),
                           coordinate(pointer.x + radius), coordinate(pointer.y + radius)};
    const auto batch = query_render_filtered(window, layers, category_mask);
    consume(batch.primitives, batch.vertices);
    consume(details, vertices);
  }
  for (const auto& box : report_bounds) rectangle(box.ll_x, box.ll_y, box.ur_x, box.ur_y);
  return result;
}

ExactViewportResult Session::query_exact_viewport(
    const QueryRect& rect, ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
    std::size_t vertex_limit, const ViewportCancellation& cancellation) const
{
  return render_viewport(rect, layers, category_mask, vertex_limit, &cancellation);
}

ExactViewportCompletion Session::stream_exact_viewport(
    const QueryRect& rect, ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
    std::size_t candidate_limit, std::size_t vertex_limit, const ViewportCancellation& cancellation,
    ExactViewportSink& sink) const
{
  const auto epoch = geometry_epoch();
  std::unordered_set<uint64_t> seen;
  auto remaining_vertices = std::min(vertex_limit, std::size_t{UINT32_MAX});
  for (const auto layer : layers) {
    if (cancellation.is_cancelled()) return {};
    if (!seen.insert(layer).second) continue;
    auto layer_result = render_viewport(rect, {&layer, 1}, category_mask, remaining_vertices,
                                        &cancellation, &candidate_limit, &sink);
    if (!layer_result.complete || cancellation.is_cancelled() || !publish_render_batch(layer_result.batch, sink)) {
      return {};
    }
  }
  return {.complete = !cancellation.is_cancelled(), .geometry_epoch = epoch};
}

RenderBatch Session::sample_viewport(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                     uint32_t category_mask, const ViewportCancellation& cancellation) const
{
  constexpr std::size_t candidate_budget = 131072;
  constexpr std::size_t shape_budget = 4096;
  constexpr uint32_t instance_categories = (uint32_t{1} << category_value(ViewerDrawingCategory::kInstanceStdCell))
                                           | (uint32_t{1} << category_value(ViewerDrawingCategory::kInstanceMacro))
                                           | (uint32_t{1} << category_value(ViewerDrawingCategory::kInstanceFiller));
  const bool logical_layer = layer_visible(0, layers);
  const bool sample_instances = (category_mask & instance_categories) && logical_layer;
  const bool sample_floorplan = (category_mask & ((uint32_t{1} << kHaloCategory) | (uint32_t{1} << kRowCategory)))
                               && logical_layer;
  const bool sample_logical_owners = logical_layer && def_floorplan_owner_mask(category_mask);
  const auto physical_layers = static_cast<std::size_t>(std::count_if(
      layers.begin(), layers.end(), [](uint64_t layer) { return layer != 0; }));
  const auto sampled_layers = physical_layers + static_cast<std::size_t>(sample_instances)
                              + static_cast<std::size_t>(sample_floorplan)
                              + static_cast<std::size_t>(sample_logical_owners);
  if (sampled_layers == 0 || category_mask == 0 || cancellation.is_cancelled()) return {};

  const auto candidates_per_layer = candidate_budget / sampled_layers;
  const auto shapes_per_layer = shape_budget / sampled_layers;
  if (shapes_per_layer == 0) return {};
  const auto viewport = eccdb::Rect{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}.normalized();
  std::vector<uint64_t> ids;
  ids.reserve(shape_budget);
  if (sample_logical_owners) {
    constexpr uint64_t layer = 0;
    const auto projected = impl_->query_projected(viewport, {&layer, 1}, category_mask,
                                                     shapes_per_layer, &cancellation.cancelled);
    if (projected.cancelled) return {};
    for (const auto& shape : projected.handles) ids.push_back(shape.id);
  }
  if (sample_floorplan) {
    const auto projected = impl_->floorplan_projections.query(impl_->context, viewport,
        (category_mask & (uint32_t{1} << kHaloCategory)) != 0,
        (category_mask & (uint32_t{1} << kRowCategory)) != 0, shapes_per_layer, &cancellation.cancelled);
    if (projected.cancelled) return {};
    for (const auto& item : projected.handles) ids.push_back(floorplan_projection_id(item));
  }
  if (sample_instances) {
    constexpr std::size_t grid = 4;
    constexpr std::size_t grid_cells = grid * grid;
    const auto cells = std::min(grid_cells, shapes_per_layer);
    const auto per_cell = shapes_per_layer / cells;
    const auto coordinate = [](int32_t low, int32_t high, std::size_t index) {
      const auto offset = (int64_t{high} - low) * static_cast<int64_t>(index) / static_cast<int64_t>(grid);
      return static_cast<int32_t>(low + offset);
    };
    for (std::size_t i = 0; i < cells; ++i) {
      if (cancellation.is_cancelled()) return {};
      const auto cell = i * grid_cells / cells;
      const auto column = cell % grid;
      const auto row = cell / grid;
      const eccdb::Rect bounds{coordinate(viewport.ll_x, viewport.ur_x, column),
                               coordinate(viewport.ll_y, viewport.ur_y, row),
                               coordinate(viewport.ll_x, viewport.ur_x, column + 1),
                               coordinate(viewport.ll_y, viewport.ur_y, row + 1)};
      const auto instances = impl_->context.design().instanceIndex().queryInstancesPrefix(bounds, per_cell, &cancellation.cancelled);
      if (instances.cancelled) return {};
      for (const auto id : instances.handles) ids.push_back(instance_projection_id(id.packed()));
    }
  }
  for (const auto layer : layers) {
    if (cancellation.is_cancelled()) return {};
    if (layer == 0) continue;
    const auto projected = impl_->query_projected(viewport, {&layer, 1}, category_mask,
        shapes_per_layer, &cancellation.cancelled);
    if (projected.cancelled) return {};
    for (const auto& ref : projected.handles) ids.push_back(ref.id);
    const auto sample = impl_->shape_index.queryLayerSample(layer, viewport, candidates_per_layer);
    const auto count = std::min(sample.size(), shapes_per_layer - projected.handles.size());
    for (std::size_t i = 0; i < count; ++i) {
      ids.push_back(sample[i * sample.size() / count].packed());
    }
  }
  if (cancellation.is_cancelled()) return {};
  const QueryRect normalized{viewport.ll_x, viewport.ll_y, viewport.ur_x, viewport.ur_y};
  auto batch = render_highlights(normalized, layers, category_mask, {ids.data(), ids.size()}, UINT64_MAX, shape_budget);
  if (cancellation.is_cancelled()) return {};
  return batch;
}

ExactViewportResult Session::render_viewport(
    const QueryRect& rect, ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
    std::size_t& remaining_vertices, const ViewportCancellation* cancellation,
    std::size_t* remaining_candidates, ExactViewportSink* sink) const
{
  const auto cancelled = [&] { return cancellation && cancellation->is_cancelled(); };
  if (cancelled()) return {};
  eccdb::GeometryQueryFilter filter;
  filter.layers.assign(layers.begin(), layers.end());
  RenderBatch result;
  const eccdb::Rect viewport{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y};
  const geometry::GeometryProjection payload{impl_->context, impl_->shape_index};
  const auto candidate_limit = remaining_candidates ? *remaining_candidates : remaining_vertices;
  if (cancellation) {
    const auto hits = impl_->viewport_cache.query(
        impl_->shape_index, filter.layers, viewport,
        {impl_->context.revision(), geometry_epoch()}, candidate_limit, &cancellation->cancelled);
    if (!hits || cancelled()) return {};
    std::vector<eccdb::ShapeHandle> ids;
    ids.reserve(hits->size());
    for (const auto& hit : *hits) ids.push_back(hit.id);
    const auto batch = payload.fetchViewportShapes(ids, filter, &cancellation->cancelled);
    if (!batch || cancelled()
        || !append_render_payload(result, *batch, impl_->context, category_mask,
                                  std::numeric_limits<std::size_t>::max(), cancellation, &remaining_vertices, sink)) {
      return {};
    }
    if (remaining_candidates) *remaining_candidates -= hits->size();
  } else {
    append_render_payload(result, payload.queryGeometry(viewport, filter), impl_->context, category_mask);
  }
  const auto def_shapes = impl_->query_projected(viewport, {layers.data(), layers.size()}, category_mask,
      remaining_candidates ? *remaining_candidates : remaining_vertices,
      cancellation ? &cancellation->cancelled : nullptr);
  if (def_shapes.truncated || def_shapes.cancelled) return {};
  if (!def_shapes.handles.empty()
      && !append_render_payload(result, impl_->def_floorplan.payload(shape_ids(def_shapes), {layers.data(), layers.size()}), impl_->context,
                                category_mask, std::numeric_limits<std::size_t>::max(), cancellation,
                                &remaining_vertices, sink)) return {};
  if (remaining_candidates) *remaining_candidates -= def_shapes.handles.size();
  const auto append_vertex = [&](int32_t x, int32_t y) {
    result.vertices.push_back(RenderVertex{.x = x, .y = y});
  };
  if (layers.empty() || std::find(layers.begin(), layers.end(), uint64_t{0}) != layers.end()) {
    const auto& context = impl_->context;
    const auto& design = context.design();
    const auto& netlist = design.netlistStorage();
    eccdb::SpatialQueryPrefix<eccdb::DesignInstanceId> instances;
    if (category_mask & 0x7U) {
      instances = impl_->context.design().instanceIndex().queryInstancesPrefix(
          viewport, remaining_candidates ? *remaining_candidates : candidate_limit,
          cancellation ? &cancellation->cancelled : nullptr);
      if (instances.truncated || instances.cancelled || cancelled()) return {};
      if (remaining_candidates) *remaining_candidates -= instances.handles.size();
    }
    const auto reserve = std::min(instances.handles.size(), remaining_vertices / 4);
    result.primitives.reserve(result.primitives.size() + (sink ? std::min(reserve, kRenderChunkPrimitives) : reserve));
    const auto append_instance_rectangle = [&](uint64_t entity_id, uint64_t owner, uint8_t owner_domain,
                                               uint8_t category, uint32_t flags, eccdb::Rect bounds) {
      if (category < 32 && (category_mask & (uint32_t{1} << category)) == 0) return true;
      if (!charge_render_vertices(&remaining_vertices, 4)) return false;
      const auto first = static_cast<uint32_t>(result.vertices.size());
      append_vertex(bounds.ll_x, bounds.ll_y);
      append_vertex(bounds.ur_x, bounds.ll_y);
      append_vertex(bounds.ur_x, bounds.ur_y);
      append_vertex(bounds.ll_x, bounds.ur_y);
      result.primitives.push_back(RenderPrimitive{
          .entity_id = entity_id,
          .layer = 0,
          .owner_domain = owner_domain,
          .owner = owner,
          .net = UINT64_MAX,
          .wire = UINT64_MAX,
          .source_path = UINT32_MAX,
          .drawing_category = category,
          .kind = 2,
          .first_vertex = first,
          .vertex_count = 4,
          .width = 0,
          .flags = flags,
      });
      return publish_full_render_batch(result, sink);
    };
    for (const auto instance_id : instances.handles) {
      if (cancelled()) return {};
      const auto& instance = netlist.instance(instance_id);
      const auto bounds = eccdb::placedInstanceBounds(design.libraryRegistry(), instance);
      if (!bounds) continue;
      const auto packed_id = instance_id.packed();
      if (!append_instance_rectangle(instance_projection_id(packed_id), packed_id,
                                     static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance),
                                     instance_category(instance_id, context), instance.flags, *bounds)) return {};
    }
    const auto projected = impl_->floorplan_projections.query(context, viewport.normalized(),
        (category_mask & (uint32_t{1} << kHaloCategory)) != 0,
        (category_mask & (uint32_t{1} << kRowCategory)) != 0,
        remaining_candidates ? *remaining_candidates : remaining_vertices / 4,
        cancellation ? &cancellation->cancelled : nullptr);
    if (projected.truncated || projected.cancelled) return {};
    if (remaining_candidates) *remaining_candidates -= projected.handles.size();
    for (const auto& item : projected.handles) {
      if (cancelled()) return {};
      const auto owner_domain = item.halo ? static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance) : kRowOwnerDomain;
      const auto flags = item.halo
          ? netlist.instance(eccdb::DesignInstanceId{static_cast<eccdb::DesignEntity>(item.owner)}).flags : 0;
      if (!append_instance_rectangle(floorplan_projection_id(item), item.owner, owner_domain,
                                     item.halo ? kHaloCategory : kRowCategory, flags, item.bounds)) return {};
    }
  }
  if (cancelled()) return {};
  return {.complete = true, .batch = std::move(result)};
}

RenderBatch Session::query_instance_details(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                            uint32_t category_mask, std::size_t limit) const
{
  using namespace eccdb;
  RenderBatch result;
  result.geometry_epoch = geometry_epoch();
  const bool pins_visible = category_mask & (uint32_t{1} << kPinCategory);
  const bool obstructions_visible = category_mask & (uint32_t{1} << kObstructionCategory);
  if (!limit || (!pins_visible && !obstructions_visible)) return result;
  const auto& context = impl_->context;
  const auto& netlist = context.design().netlistStorage();
  const auto instances = impl_->context.design().instanceIndex().queryInstancesPrefix(
      {rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}, limit);
  for (const auto id : instances.handles) {
    if (result.primitives.size() == limit) break;
    if (pins_visible) {
      for (const auto term : netlist.instanceTerms(id)) {
        if (result.primitives.size() == limit) break;
        const auto& terminal = netlist.instanceTerm(term);
        const auto net = terminal.net ? terminal.net : terminal.special_net;
        project_instance_pin(context, term).visit(
            [&](const PinKey& key, uint64_t instance, uint64_t layer, uint32_t flags, Rect bounds, std::span<const Point> points, std::optional<std::size_t>) {
          layer = normalize_layer_id(layer);
          if (result.primitives.size() < limit && layer_visible(layer, layers) && intersects(bounds, rect)) {
            append_instance_geometry(result, impl_->pin_id(key), instance, layer, net ? net.packed() : UINT64_MAX,
                                     kPinCategory, flags, bounds, points);
          }
        });
      }
    }
    if (!obstructions_visible || result.primitives.size() == limit) continue;
    visit_placed_obstructions(context, id, [&](auto ordinal, auto layer, auto flags, auto bounds, auto points) {
      if (result.primitives.size() < limit && layer_visible(layer, layers) && intersects(bounds, rect)) {
        append_instance_geometry(result, impl_->obstruction_id({id.packed(), ordinal}), id.packed(), layer, UINT64_MAX,
                                 kObstructionCategory, flags, bounds, points);
      }
    });
  }
  return result;
}

RenderBatch Session::render_pin_highlights(::rust::Slice<const uint64_t> ids) const
{
  RenderBatch result;
  result.geometry_epoch = geometry_epoch();
  for (const auto id : ids) {
    append_pin_highlights(result, id, nullptr, {}, std::numeric_limits<std::size_t>::max());
  }
  return result;
}

void Session::append_pin_highlights(RenderBatch& result, uint64_t id, const QueryRect* rect,
                                    ::rust::Slice<const uint64_t> layers, std::size_t limit) const
{
  const auto& netlist = impl_->context.design().netlistStorage();
  const auto found_key = impl_->pin_key(id);
  if (!found_key) return;
  const auto& key = *found_key;
  const auto term_id = eccdb::DesignInstanceTermId{static_cast<eccdb::DesignEntity>(std::get<0>(key))};
  if (!netlist.contains(term_id)) return;
  const auto& term = netlist.instanceTerm(term_id);
  const auto net = term.net ? term.net : term.special_net;
  project_instance_pin(impl_->context, term_id).visit(
      [&](const PinKey& component, uint64_t instance, uint64_t layer, uint32_t flags, eccdb::Rect bounds,
          std::span<const eccdb::Point> points, std::optional<std::size_t>) {
      layer = normalize_layer_id(layer);
      if (result.primitives.size() >= limit || (key != pin_term_key(term_id) && key != component)
          || (rect && (!layer_visible(layer, layers) || !intersects(bounds, *rect)))) return;
      const auto first = static_cast<uint32_t>(result.vertices.size());
      const auto append_vertex = [&](int32_t x, int32_t y) { result.vertices.push_back({.x = x, .y = y}); };
      if (points.empty()) {
        append_vertex(bounds.ll_x, bounds.ll_y);
        append_vertex(bounds.ur_x, bounds.ll_y);
        append_vertex(bounds.ur_x, bounds.ur_y);
        append_vertex(bounds.ll_x, bounds.ur_y);
      } else {
        for (const auto point : points) append_vertex(point.x, point.y);
      }
      result.primitives.push_back(RenderPrimitive{
          .entity_id = id, .layer = layer,
          .owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance),
          .owner = instance, .net = net ? net.packed() : UINT64_MAX, .wire = UINT64_MAX,
          .source_path = UINT32_MAX,
          .drawing_category = kPinCategory, .kind = points.empty() ? uint8_t{2} : uint8_t{3},
          .first_vertex = first, .vertex_count = static_cast<uint32_t>(result.vertices.size() - first),
          .width = 0, .flags = flags,
      });
    });
}

uint64_t Session::hit_test(int32_t x, int32_t y, int32_t tolerance,
                           ::rust::Slice<const uint64_t> layers) const
{
  return hit_test_filtered(x, y, tolerance, layers, UINT32_MAX);
}

uint64_t Session::hit_test_filtered(int32_t x, int32_t y, int32_t tolerance,
                                    ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
                                    bool include_instance_obstructions) const
{
  eccdb::GeometryQueryFilter filter;
  filter.layers.reserve(layers.size());
  for (const auto layer : layers) filter.layers.push_back(layer);
  auto& context = impl_->context;
  const auto& design = context.design();
  const auto& netlist = design.netlistStorage();
  const auto radius = std::max(tolerance, 0);
  const auto clip = [](int64_t value) {
    return static_cast<int32_t>(std::clamp(value, int64_t{INT32_MIN}, int64_t{INT32_MAX}));
  };
  const eccdb::Rect search{clip(int64_t{x} - radius), clip(int64_t{y} - radius),
                           clip(int64_t{x} + radius), clip(int64_t{y} + radius)};
  const auto append_detail = [](geometry::GeometryPayloadBatch& batch, const geometry::GeometryShapeRef& ref,
                                 std::span<const eccdb::Point> points) {
    const auto header = static_cast<uint32_t>(batch.headers.size());
    batch.headers.push_back(ref);
    if (points.empty()) {
      batch.rectangles.push_back({.header_index = header, .layer = ref.layer, .rectangle = ref.bounds,
                                       .route_attributes = std::nullopt});
    } else {
      batch.polygons.push_back({.header_index = header, .layer = ref.layer,
                                     .point_offset = static_cast<uint32_t>(batch.polygon_points.size()),
                                     .point_count = static_cast<uint32_t>(points.size()),
                                     .route_attributes = std::nullopt});
      batch.polygon_points.insert(batch.polygon_points.end(), points.begin(), points.end());
    }
  };
  const QueryRect neighborhood{search.ll_x, search.ll_y, search.ur_x, search.ur_y};
  if ((category_mask & (uint32_t{1} << kPinCategory)) != 0) {
    geometry::GeometryPayloadBatch pins;
    impl_->visit_viewport_pins(neighborhood, layers,
        [&](const auto& ref, std::span<const eccdb::Point> points) {
          append_detail(pins, ref, points);
        });
    if (const auto hit = geometry::hitTestGeometry(pins, {x, y}, radius)) return *hit;
  }
  if (include_instance_obstructions && (category_mask & (uint32_t{1} << kObstructionCategory)) != 0) {
    geometry::GeometryPayloadBatch obs;
    for (const auto id : impl_->context.design().instanceIndex().queryInstances(search)) {
      visit_placed_obstructions(context, id, [&](auto ordinal, auto layer, auto flags, auto bounds, auto points) {
        if (!layer_visible(layer, layers) || !bounds.intersects(search)) return;
        append_detail(obs, geometry::GeometryShapeRef{.id = impl_->obstruction_id({id.packed(), ordinal}),
                     .kind = static_cast<uint8_t>(points.empty() ? eccdb::GeometryShapeKind::kRectangle
                                                                : eccdb::GeometryShapeKind::kPolygon),
                     .owner_domain = static_cast<uint8_t>(eccdb::GeometryOwnerDomain::kDesignInstance),
                     .owner = id.packed(), .layer = layer, .bounds = bounds, .flags = flags}, points);
      });
    }
    if (const auto hit = geometry::hitTestGeometry(obs, {x, y}, radius)) return *hit;
  }
  const auto instances = layer_visible(0, layers) ? impl_->context.design().instanceIndex().queryInstances(search)
                                                  : std::vector<eccdb::DesignInstanceId>{};
  std::optional<uint64_t> instance_hit;
  for (auto it = instances.rbegin(); it != instances.rend(); ++it) {
    const auto& instance = netlist.instance(*it);
    const auto category = instance_category(*it, context);
    if ((category_mask & (uint32_t{1} << category)) == 0) continue;
    const auto bounds = eccdb::placedInstanceBounds(design.libraryRegistry(), instance);
    if (bounds && int64_t{x} >= int64_t{bounds->ll_x} - radius && int64_t{x} <= int64_t{bounds->ur_x} + radius
        && int64_t{y} >= int64_t{bounds->ll_y} - radius && int64_t{y} <= int64_t{bounds->ur_y} + radius) {
      instance_hit = instance_projection_id(it->packed());
      break;
    }
  }
  auto payload = geometry::GeometryProjection{context, impl_->shape_index}.queryGeometry(search, filter);
  std::vector<bool> via_headers(payload.headers.size(), false);
  for (const auto& via : payload.vias) {
    if (via.header_index < via_headers.size()) via_headers[via.header_index] = true;
  }
  const auto header_visible = [&](uint32_t header_index) {
    if (header_index >= payload.headers.size()) return false;
    const auto category = via_headers[header_index] ? category_value(ViewerDrawingCategory::kVias)
                                                     : drawing_category(payload.headers[header_index], context);
    return category >= 32 || (category_mask & (uint32_t{1} << category)) != 0;
  };
  std::erase_if(payload.segments, [&](const auto& value) { return !header_visible(value.header_index); });
  std::erase_if(payload.vias, [&](const auto& value) { return !header_visible(value.header_index); });
  std::erase_if(payload.rectangles, [&](const auto& value) { return !header_visible(value.header_index); });
  std::erase_if(payload.polygons, [&](const auto& value) { return !header_visible(value.header_index); });
  std::erase_if(payload.points, [&](const auto& value) { return !header_visible(value.header_index); });
  const auto shape_hit = geometry::hitTestGeometry(payload, {x, y}, radius);
  const auto projected = impl_->query_projected(search, {layers.data(), layers.size()},
      category_mask, std::numeric_limits<std::size_t>::max());
  std::optional<uint64_t> projected_boundary_hit;
  if (!projected.handles.empty()) {
    std::vector<uint64_t> shapes;
    std::vector<uint64_t> boundaries;
    for (const auto& ref : projected.handles) {
      (ref.kind == static_cast<uint8_t>(eccdb::GeometryShapeKind::kBoundary) ? boundaries : shapes).push_back(ref.id);
    }
    const auto hit = geometry::hitTestGeometry(impl_->def_floorplan.payload(shapes, {layers.data(), layers.size()}), {x, y}, radius);
    if (hit) return *hit;
    projected_boundary_hit = geometry::hitTestGeometry(impl_->def_floorplan.payload(boundaries, {layers.data(), layers.size()}), {x, y}, radius);
  }
  if (shape_hit) {
    const auto background = std::ranges::find(payload.headers, *shape_hit, &geometry::GeometryShapeRef::id);
    if (background == payload.headers.end()) return *shape_hit;
    const auto category = drawing_category(*background, context);
    if (category != category_value(ViewerDrawingCategory::kBoundaries)) {
      const bool power = background->net != UINT64_MAX
                         && (category == category_value(ViewerDrawingCategory::kPdnPower)
                             || category == category_value(ViewerDrawingCategory::kPdnGround));
      return power && instance_hit ? *instance_hit : *shape_hit;
    }
  }
  if (instance_hit) return *instance_hit;
  if (layer_visible(0, layers)) {
    const auto projected = impl_->floorplan_projections.query(context, search,
        (category_mask & (uint32_t{1} << kHaloCategory)) != 0,
        (category_mask & (uint32_t{1} << kRowCategory)) != 0,
        std::numeric_limits<std::size_t>::max());
    // A halo is the placement constraint for a specific instance. It wins
    // over a repeating row when the footprint itself was not picked.
    if (!projected.handles.empty()) {
      const auto last_halo = std::ranges::find_if(projected.handles.rbegin(), projected.handles.rend(),
                                                 [](const auto& item) { return item.halo; });
      return floorplan_projection_id(last_halo == projected.handles.rend() ? projected.handles.back() : *last_halo);
    }
  }
  return projected_boundary_hit.value_or(shape_hit.value_or(UINT64_MAX));
}

void Session::write_thumbnail(::rust::Str path) const
{
  const auto image_bounds = [](eccdb::Rect rect) {
    return ThumbnailRenderer::Bounds{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y};
  };
  const auto die = camera_design_bounds(impl_->context.design()).value_or(eccdb::Rect{});
  const auto& floorplan = impl_->context.design().floorplanStorage();
  std::optional<ThumbnailRenderer::Bounds> core;
  if (floorplan.hasCoreArea()) core = image_bounds(floorplan.coreBounds());

  std::vector<ThumbnailRenderer::Rectangle> shapes;
  if (die.hasArea()) {
    impl_->prepare_overview();
    constexpr uint32_t excluded = (uint32_t{1} << kRowCategory) | (uint32_t{1} << kHaloCategory)
                                | (uint32_t{1} << category_value(ViewerDrawingCategory::kBoundaries));
    const auto overview = impl_->overview->query(die, ~excluded, geometry_epoch());
    // Rasterize the existing occupancy grid. Drawing each tile's union box
    // would fill empty space between unrelated shapes and expose tile seams.
    constexpr int64_t cells = 16;
    for (const auto& tile : overview.tiles) {
      const auto width = int64_t{tile.ur_x} - tile.ll_x;
      const auto height = int64_t{tile.ur_y} - tile.ll_y;
      const auto occupied = [&](int64_t x, int64_t y) {
        const auto bit = y * cells + x;
        return (tile.occupancy[bit / 64] & (uint64_t{1} << (bit % 64))) != 0;
      };
      for (int64_t y = 0; y < cells; ++y) {
        for (int64_t x = 0; x < cells;) {
          if (!occupied(x, y)) {
            ++x;
            continue;
          }
          const auto first_x = x++;
          while (x < cells && occupied(x, y)) ++x;
          const eccdb::Rect cell{
              static_cast<int32_t>(tile.ll_x + width * first_x / cells),
              static_cast<int32_t>(tile.ll_y + height * y / cells),
              static_cast<int32_t>(tile.ll_x + width * x / cells),
              static_cast<int32_t>(tile.ll_y + height * (y + 1) / cells)};
          if (cell.hasArea() && cell.intersects(die))
            shapes.push_back({image_bounds(cell), {102, 166, 198, 160}});
        }
      }
    }
  }
  const auto png = ThumbnailRenderer::render(image_bounds(die), core, shapes, {});
  const std::filesystem::path filename(std::string(path.data(), path.size()));
  std::ofstream output(filename, std::ios::binary);
  output.exceptions(std::ios::failbit | std::ios::badbit);
  output.write(reinterpret_cast<const char*>(png.data()), png.size());
  output.close();
}

OverviewBatch Session::query_overview(const QueryRect& rect, uint8_t level) const
{
  return query_overview_filtered(rect, level, UINT32_MAX);
}

bool Session::exceeds_viewport_projection_budget(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                                 uint32_t category_mask, uint64_t limit) const
{
  if (category_mask == 0) return false;
  impl_->prepare_overview();
  const auto viewport = eccdb::Rect{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}.normalized();
  return impl_->overview->exceeds_projection_budget(viewport, layers, category_mask, limit);
}

OverviewBatch Session::query_overview_filtered(const QueryRect& rect, uint8_t level, uint32_t category_mask) const
{
  constexpr uint64_t kTileBudget = 4096;
  const auto viewport = eccdb::Rect{rect.ll_x, rect.ll_y, rect.ur_x, rect.ur_y}.normalized();
  const auto& design = impl_->context.design();
  const auto epoch = geometry_epoch();
  if (category_mask == 0) {
    return OverviewBatch{.tiles = {}, .level = level, .base_tile_size = CoarseOverview::base_size,
                         .geometry_epoch = epoch};
  }
  impl_->prepare_overview();
  if (level >= impl_->overview->level) {
    return impl_->overview->query(viewport, category_mask, epoch);
  }

  CoarseOverview local(viewport, level, kTileBudget);
  if (local.level >= impl_->overview->level) {
    return impl_->overview->query(viewport, category_mask, epoch);
  }
  const auto visible = [category_mask](uint8_t category) {
    return (category_mask & (uint32_t{1} << category)) != 0;
  };
  const auto add = [&](uint64_t layer, uint8_t category, eccdb::Rect bounds) {
    if (!visible(category)) return;
    local.add(layer, category, {std::max(bounds.ll_x, viewport.ll_x), std::max(bounds.ll_y, viewport.ll_y),
                                std::min(bounds.ur_x, viewport.ur_x), std::min(bounds.ur_y, viewport.ur_y)});
  };
  constexpr auto no_limit = std::numeric_limits<std::size_t>::max();
  // Visit each intersecting canonical shape once, including shapes that span tiles.
  (void)impl_->shape_index.queryFirst(viewport, {}, [&](eccdb::ShapeHandle id) {
    impl_->project_overview_shape(id, [&](eccdb::TechLayerId layer, uint8_t category, eccdb::Rect bounds) {
      add(normalize_layer_id(layer.packed()), category, bounds);
    });
    return false;
  });
  const auto def = impl_->query_projected(viewport, {}, category_mask, no_limit);
  for (const auto& shape : def.handles) {
    if (const auto source = impl_->def_floorplan.find(shape.id)) {
      source->visit_layer_bounds([&](uint64_t layer, eccdb::Rect bounds) {
        if (bounds.intersects(viewport)) add(normalize_layer_id(layer), drawing_category(shape, impl_->context), bounds);
      });
    }
  }
  if (category_mask & 0x7U) {
    const auto& netlist = design.netlistStorage();
    for (const auto id : impl_->context.design().instanceIndex().queryInstancesPrefix(viewport, no_limit).handles) {
      if (const auto bounds = eccdb::placedInstanceBounds(design.libraryRegistry(), netlist.instance(id))) {
        add(0, instance_category(id, impl_->context), *bounds);
      }
    }
  }
  const auto floorplan = impl_->floorplan_projections.query(impl_->context, viewport,
      visible(kHaloCategory), visible(kRowCategory), no_limit);
  for (const auto& item : floorplan.handles) {
    add(0, item.halo ? kHaloCategory : kRowCategory, item.bounds);
  }
  return local.query(viewport, category_mask, epoch);
}

}  // namespace chip_view_backend
