#pragma once

#include "rust/cxx.h"

#include <atomic>
#include <cstdint>
#include <memory>
#include <vector>

namespace chip_view_backend {

struct NearestShape;
struct QueryRect;
struct ShapeRef;
struct ShapeBatch;
struct DesignSummary;
struct DesignDiagnostics;
struct ProbeSpatialStats;
struct ProbeLayerSample;
struct PlacementHistoryStats;
struct MacroStagingManifest;
struct CategoryCounts;
struct PhysicalLayerSummary;
struct SiteCatalogEntry;
struct MasterCatalogEntry;
struct ViaCatalogEntry;
struct EntityDetail;
struct SelectionConnectivity;
struct CanvasSelectionState;
enum class CanvasSelectionOperation : uint8_t;
struct ConnectivitySink;
enum class ConnectivityScope : uint8_t;
struct NameSearchResult;
struct BusCatalogEntry;
struct UnroutedGuide;
struct GridDefinition;
struct GridLine;
struct NameMatcher;
struct PinMatcher;
struct NearestShape;
struct RenderVertex;
struct RulerSnapRequest;
struct RulerSnapResult;
struct RenderPrimitive;
struct RenderBatch;
struct ExactViewportResult;
struct ExactViewportCompletion;
struct ExactViewportLimits;
struct ExactViewportSink;
struct RenderLabel;
struct OverviewLayer;
struct OverviewTile;
struct OverviewBatch;

struct ReplayLayoutMetadata;
struct ReplaySceneObject;
struct ReplayClockTables;
struct ClockTablePath;
struct ResolvedReplayNet;
struct TimingEndpoint;
struct TimingEndpointRequest;
struct TimingNetGeometry;
struct PlacementArea;
struct PlacementInstance;
struct PlacementChange;
struct SavedMacroOrigin;
struct StagedMacroSlot;
struct MacroHit;
struct UnplacedStdcellStaging;
ReplayLayoutMetadata read_replay_layout_metadata(::rust::Str path);
ReplayClockTables read_replay_clock_tables(::rust::Str path);
ReplayClockTables read_legacy_clock_tables(::rust::Slice<const ClockTablePath> paths);
bool is_replay_bundle(::rust::Str path);

class Session;

class ViewportCancellation
{
 public:
  void cancel() const noexcept { cancelled.store(true, std::memory_order_relaxed); }
  [[nodiscard]] bool is_cancelled() const noexcept { return cancelled.load(std::memory_order_relaxed); }

  mutable std::atomic<bool> cancelled{false};
};

std::unique_ptr<ViewportCancellation> new_viewport_cancellation();

std::unique_ptr<Session> open_replay_snapshot(::rust::Str path);
std::unique_ptr<Session> open_binary(::rust::Str technology, ::rust::Str library, ::rust::Str design);
std::unique_ptr<Session> open_lef_def(::rust::Slice<const ::rust::String> lefs, ::rust::Str def);

class Session
{
 public:
  ~Session();
  [[nodiscard]] bool has_clock_tree() const noexcept;
  [[nodiscard]] ReplayClockTables clock_tables() const;
  [[nodiscard]] ::rust::Vec<ReplaySceneObject> replay_scene_objects() const;
  [[nodiscard]] PlacementArea placement_area() const;
  [[nodiscard]] ReplayLayoutMetadata replay_layout_metadata() const;
  [[nodiscard]] ::rust::Vec<PlacementInstance> placement_instance(::rust::Str name) const;
  [[nodiscard]] ::rust::Vec<PlacementInstance> placement_instances_in(const QueryRect& bounds) const;
  [[nodiscard]] ::rust::Vec<PlacementInstance> placement_macros() const;
  [[nodiscard]] UnplacedStdcellStaging unplaced_stdcell_staging() const;
  [[nodiscard]] uint64_t revision() const noexcept;
  [[nodiscard]] PlacementHistoryStats placement_history_stats() const;
  [[nodiscard]] uint64_t geometry_epoch() const noexcept;
  void initialize_saved_macro_origins(rust::Slice<const SavedMacroOrigin> origins, uint32_t manifest_dbu);
  void initialize_macro_staging(::rust::Slice<const StagedMacroSlot> slots);
  [[nodiscard]] ::rust::Vec<StagedMacroSlot> staged_macro_slots() const;
  [[nodiscard]] ::rust::Vec<MacroHit> pick_macro(int32_t x, int32_t y, int32_t tolerance) const;
  [[nodiscard]] ::rust::Vec<MacroHit> macros_in(const QueryRect& bounds) const;
  [[nodiscard]] QueryRect preview_route_translation(uint64_t revision, uint64_t shape, int32_t dx, int32_t dy) const;
  [[nodiscard]] uint64_t apply_route_translation(uint64_t revision, uint64_t shape, int32_t dx, int32_t dy);
  void validate_placements(uint64_t revision, ::rust::Slice<const PlacementChange> changes,
                           ::rust::Slice<const StagedMacroSlot> staged_moves) const;
  [[nodiscard]] uint64_t apply_placements(uint64_t revision, ::rust::Slice<const PlacementChange> changes,
                                           ::rust::Slice<const StagedMacroSlot> staged_moves);
  [[nodiscard]] uint64_t step_placement_history(uint64_t revision, bool redo);
  [[nodiscard]] uint64_t discard_placements(uint64_t revision);
  void mark_placements_saved(uint64_t revision);
  bool is_special_route(uint64_t shape) const;
  bool has_route_changes() const;
  void stage_route_snapshot(uint64_t revision, ::rust::Str path) const;
  void save_placement_snapshot(uint64_t revision, ::rust::Str path);
  Session(const Session&) = delete;
  Session& operator=(const Session&) = delete;

  [[nodiscard]] ::rust::Vec<uint64_t> clock_net_shapes(::rust::Str name, std::size_t limit) const;
  [[nodiscard]] ::rust::Vec<uint64_t> clock_endpoint_shapes(::rust::Str instance, ::rust::Str pin) const;
  [[nodiscard]] TimingEndpoint timing_endpoint(::rust::Str instance, ::rust::Str pin) const;
  [[nodiscard]] ::rust::Vec<TimingEndpoint> timing_endpoints(
      ::rust::Slice<const TimingEndpointRequest> requests) const;
  [[nodiscard]] SelectionConnectivity timing_instance_connectivity(::rust::Str instance) const;
  [[nodiscard]] RulerSnapResult snap_ruler(const RulerSnapRequest& request,
      ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
      ::rust::Slice<const RenderPrimitive> details, ::rust::Slice<const RenderVertex> vertices,
      ::rust::Slice<const QueryRect> report_bounds) const;
  [[nodiscard]] RenderBatch render_entities(::rust::Slice<const uint64_t> ids) const;
  [[nodiscard]] RenderBatch render_highlights(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                              uint32_t category_mask, ::rust::Slice<const uint64_t> ids,
                                              uint64_t net, std::size_t limit) const;
  [[nodiscard]] ::rust::Vec<RenderLabel> render_labels(const RenderBatch& batch,
                                                        ::rust::Slice<const uint32_t> indices) const;
  [[nodiscard]] RenderBatch query_scene_3d(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                           uint32_t category_mask, ::rust::Slice<const uint64_t> priority,
                                           uint64_t highlighted_net, std::size_t limit) const;
  [[nodiscard]] TimingNetGeometry timing_net_geometry(::rust::Str name, std::size_t limit) const;
  [[nodiscard]] ::rust::Vec<ResolvedReplayNet> resolve_replay_nets(::rust::Slice<const ::rust::String> names) const;
  [[nodiscard]] DesignSummary summary() const;
  [[nodiscard]] const DesignDiagnostics& design_diagnostics() const;
  [[nodiscard]] CategoryCounts category_counts() const;
  [[nodiscard]] ::rust::Vec<PhysicalLayerSummary> layer_catalog() const;
  [[nodiscard]] ::rust::Vec<SiteCatalogEntry> site_catalog() const;
  [[nodiscard]] ::rust::Vec<MasterCatalogEntry> master_catalog() const;
  [[nodiscard]] ::rust::Vec<ViaCatalogEntry> via_catalog() const;
  [[nodiscard]] ::rust::Vec<GridDefinition> grid_catalog() const;
  [[nodiscard]] ::rust::Vec<GridLine> query_grid_lines(const QueryRect& viewport,
                                                       ::rust::Slice<const uint64_t> grid_ids) const;
  [[nodiscard]] ::rust::Vec<UnroutedGuide> unrouted_net_guides() const;
  [[nodiscard]] CategoryCounts unrouted_guide_counts() const;
  [[nodiscard]] ::rust::Vec<UnroutedGuide> query_unrouted_guides(const QueryRect& bounds,
                                                             uint32_t category_mask) const;
  [[nodiscard]] NameSearchResult search_all(const NameMatcher& matcher, std::size_t limit) const;
  [[nodiscard]] NameSearchResult search_instances(const NameMatcher& matcher, std::size_t limit) const;
  [[nodiscard]] NameSearchResult search_groups(const NameMatcher& matcher, std::size_t limit) const;
  [[nodiscard]] ::rust::Vec<BusCatalogEntry> bus_catalog() const;
  void load_bus_metadata(uint64_t revision, ::rust::Str path);
  [[nodiscard]] NameSearchResult search_buses(const NameMatcher& matcher, std::size_t limit) const;
  [[nodiscard]] NameSearchResult search_nets(const NameMatcher& matcher, std::size_t limit) const;
  [[nodiscard]] NameSearchResult search_pins(
      const PinMatcher& matcher, std::size_t limit, ::rust::Str exact_instance) const;
  [[nodiscard]] NearestShape nearest_shape_filtered(
      int32_t x, int32_t y, int32_t max_distance, ::rust::Slice<const uint64_t> layers,
      uint32_t category_mask) const;
  [[nodiscard]] EntityDetail entity_detail(uint64_t entity_id) const;
  [[nodiscard]] CanvasSelectionState apply_canvas_selection(
      ::rust::Slice<const uint64_t> entity_ids, CanvasSelectionOperation operation, std::size_t limit,
      bool input_truncated);
  [[nodiscard]] CanvasSelectionState canvas_selection() const;
  [[nodiscard]] CanvasSelectionState clear_canvas_selection();
  [[nodiscard]] EntityDetail visible_entity_detail(uint64_t id, ::rust::Slice<const uint64_t> layers,
                                                  uint32_t category_mask) const;
  [[nodiscard]] SelectionConnectivity selection_connectivity(uint64_t entity_id, std::size_t limit) const;
  [[nodiscard]] SelectionConnectivity named_connectivity(ConnectivityScope scope, ::rust::Str name,
                                                          std::size_t limit) const;
  [[nodiscard]] bool stream_connectivity(ConnectivitySink& sink) const;
  [[nodiscard]] ProbeSpatialStats probe_spatial_stats() const;
  [[nodiscard]] ProbeLayerSample probe_layer_sample(const QueryRect& rect, uint64_t layer, std::size_t limit) const;
  [[nodiscard]] ::rust::Vec<uint64_t> probe_owner_shapes(::rust::Str type, bool has_owner, uint64_t owner) const;
  [[nodiscard]] ShapeBatch query_refs(const QueryRect& rect, ::rust::Slice<const uint64_t> layers) const;
  [[nodiscard]] NameSearchResult marquee(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                        uint32_t category_mask, std::size_t limit) const;
  [[nodiscard]] RenderBatch query_render(const QueryRect& rect, ::rust::Slice<const uint64_t> layers) const;
  [[nodiscard]] RenderBatch render_pin_highlights(::rust::Slice<const uint64_t> ids) const;
  [[nodiscard]] RenderBatch query_instance_details(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                                   uint32_t category_mask, std::size_t limit) const;
  [[nodiscard]] RenderBatch query_render_filtered(const QueryRect& rect, ::rust::Slice<const uint64_t> layers,
                                                   uint32_t category_mask) const;
  [[nodiscard]] ExactViewportResult query_exact_viewport(
      const QueryRect& rect, ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
      std::size_t vertex_limit, const ViewportCancellation& cancellation) const;
  [[nodiscard]] ExactViewportCompletion stream_exact_viewport(
      const QueryRect& rect, ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
      ExactViewportLimits limits, const ViewportCancellation& cancellation,
      ExactViewportSink& sink) const;
  [[nodiscard]] RenderBatch sample_viewport(
      const QueryRect& rect, ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
      const ViewportCancellation& cancellation) const;
  void write_thumbnail(::rust::Str path) const;
  [[nodiscard]] OverviewBatch query_overview(const QueryRect& rect, uint8_t level) const;
  [[nodiscard]] bool exceeds_viewport_projection_budget(
      const QueryRect& rect, ::rust::Slice<const uint64_t> layers, uint32_t category_mask, uint64_t limit) const;
  [[nodiscard]] OverviewBatch query_overview_filtered(const QueryRect& rect, uint8_t level, uint32_t category_mask) const;
  [[nodiscard]] uint64_t hit_test(int32_t x, int32_t y, int32_t tolerance,
                                  ::rust::Slice<const uint64_t> layers) const;
  [[nodiscard]] uint64_t hit_test_filtered(int32_t x, int32_t y, int32_t tolerance,
                                           ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
                                           bool include_instance_obstructions = true) const;

 private:
  void append_pin_highlights(RenderBatch& result, uint64_t id, const QueryRect* rect,
                             ::rust::Slice<const uint64_t> layers, std::size_t limit) const;
  void append_obstruction(RenderBatch& result, uint64_t id, const QueryRect* rect,
                          ::rust::Slice<const uint64_t> layers, std::size_t limit) const;
  [[nodiscard]] ExactViewportResult render_viewport(
      const QueryRect& rect, ::rust::Slice<const uint64_t> layers, uint32_t category_mask,
      std::size_t& remaining_vertices, const ViewportCancellation* cancellation,
      std::size_t* remaining_candidates = nullptr, ExactViewportSink* sink = nullptr) const;
  [[nodiscard]] NameSearchResult search_net_shapes(const NameMatcher& matcher, std::size_t limit, bool all_primitives) const;
  class Impl;
  explicit Session(std::unique_ptr<Impl> impl);
  std::unique_ptr<Impl> impl_;
  uint64_t canvas_primary_id_ = UINT64_MAX;
  std::vector<uint64_t> canvas_area_ids_;
  bool canvas_selection_truncated_ = false;
  friend std::unique_ptr<Session> open_replay_snapshot(::rust::Str);
  friend std::unique_ptr<Session> open_binary(::rust::Str, ::rust::Str, ::rust::Str);
  friend std::unique_ptr<Session> open_lef_def(::rust::Slice<const ::rust::String>, ::rust::Str);
};

}  // namespace chip_view_backend
