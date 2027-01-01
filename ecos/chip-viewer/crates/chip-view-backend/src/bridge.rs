use std::sync::{RwLock, RwLockReadGuard};

#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct QueryRect {
        ll_x: i32,
        ll_y: i32,
        ur_x: i32,
        ur_y: i32,
    }

    struct PlacementInstance {
        id: u64,
        name: String,
        master: String,
        is_macro: bool,
        symmetry: u8,
        width: u32,
        height: u32,
        orientation: String,
        status: u8,
        bounds: QueryRect,
    }

    struct PlacementArea {
        has_die: bool,
        die: QueryRect,
        has_core: bool,
        core: QueryRect,
    }

    struct SavedMacroOrigin {
        name: String,
        orientation: String,
        x: f64,
        y: f64,
        in_microns: bool,
    }

    struct UnplacedStdcellStaging {
        count: u64,
        area_dbu: i64,
    }

    struct PlacementChange {
        name: String,
        orientation: String,
        status: u8,
        bounds: QueryRect,
        status_only: bool,
    }

    struct StagedMacroSlot {
        name: String,
        orientation: String,
        bounds: QueryRect,
    }

    struct MacroStagingManifest {
        schema: u32,
        has_die_area: bool,
        die_area: QueryRect,
        has_dbu_per_micron: bool,
        dbu_per_micron: u32,
        macros: Vec<MacroStagingEntry>,
        saved_macros_microns: Vec<SavedMacroMicronEntry>,
        has_stdcell_staging: bool,
        stdcell_count: u64,
        stdcell_area_dbu: i64,
    }

    struct MacroStagingEntry {
        name: String,
        master: String,
        width_dbu: i64,
        height_dbu: i64,
        has_orient: bool,
        orient: String,
        placed: bool,
        has_saved_placement: bool,
        saved_x_dbu: i32,
        saved_y_dbu: i32,
    }

    struct SavedMacroMicronEntry {
        instance: String,
        orientation: String,
        x: f64,
        y: f64,
    }

    struct MacroHit {
        id: u64,
        name: String,
        staged: bool,
    }

    struct ShapeRef {
        id: u64,
        kind: u8,
        owner_domain: u8,
        owner: u64,
        net: u64,
        wire: u64,
        layer: u64,
        drawing_category: u8,
        ll_x: i32,
        ll_y: i32,
        ur_x: i32,
        ur_y: i32,
        flags: u32,
        source_path: u32,
    }

    struct ShapeBatch {
        records: Vec<ShapeRef>,
        geometry_epoch: u64,
        spatial_candidates: usize,
    }

    struct ProbeLayerSample {
        ids: Vec<u64>,
        limit_reached: bool,
        candidates: usize,
    }

    struct ProbeSpatialStats {
        indexed_shapes: u64,
        built_layers: u64,
        overview_tiles: u64,
        viewport_full_queries: u64,
        viewport_strip_queries: u64,
        viewport_reuses: u64,
        viewport_retained_windows: u64,
        viewport_retained_candidates: u64,
        viewport_retained_candidate_bytes: u64,
        viewport_cache_current: bool,
        geometry_epoch: u64,
        revision: u64,
        spatial_record_capacity_bytes: u64,
        spatial_lookup_value_bytes: u64,
        spatial_tree_value_bytes: u64,
        overview_tile_value_bytes: u64,
        overview_vector_capacity_bytes: u64,
        coarse_overview_payload_bytes: u64,
        disk_overview_hits: u64,
        disk_overview_misses: u64,
    }

    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    struct PlacementHistoryStats {
        revision: u64,
        geometry_epoch: u64,
        undo_transactions: usize,
        redo_transactions: usize,
        saved_instance_origins: usize,
        staged_slots: usize,
    }

    struct DesignSummary {
        has_bounds: bool,
        ll_x: i32,
        ll_y: i32,
        ur_x: i32,
        ur_y: i32,
        dbu_per_micron: u32,
        site_count: u64,
        master_count: u64,
        via_count: u64,
        design_via_count: u64,
        track_grid_count: u64,
        gcell_grid_count: u64,
        instance_count: u64,
        net_count: u64,
        geometry_epoch: u64,
        projection_count: u64,
        overview_base_tile_size: i64,
    }

    struct CategoryCounts {
        values: [u64; 32],
    }

    #[derive(Clone)]
    struct DesignDiagnostics {
        design_name: String,
        def_version: String,
        manufacturing_grid_dbu: i32,
        connectivity_endpoint_count: u64,
        group_count: u32,
    }

    struct PhysicalLayerSummary {
        id: u64,
        order: u32,
        shape_count: u64,
        drawing_category_mask: u32,
        name: String,
        layer_type: String,
        direction: String,
        width: i32,
        pitch_x: i32,
        pitch_y: i32,
        min_spacing: i32,
        min_area: i64,
        min_step: i32,
        enclosure_below: String,
        enclosure_above: String,
        lef58_rule_count: u32,
    }

    struct SiteCatalogEntry {
        name: String,
        site_class: String,
        symmetry: String,
        width: i32,
        height: i32,
        is_overlap: bool,
    }

    struct MasterCatalogEntry {
        name: String,
        master_type: String,
        site: String,
        symmetry: String,
        origin_x: i64,
        origin_y: i64,
        width: u32,
        height: u32,
        term_count: u32,
        obs_count: u32,
    }

    struct ReplayScenePin {
        name: String,
        net: String,
        position: [i64; 2],
    }

    struct ReplayScenePoint {
        xy: [i64; 2],
    }

    struct ReplaySceneObject {
        key: String,
        kind: String,
        bbox: [i64; 4],
        name: String,
        layer: String,
        master: String,
        orientation: i64,
        has_orientation: bool,
        attribute_mask: u8,
        placed: bool,
        fixed: bool,
        net_kind: String,
        pins: Vec<ReplayScenePin>,
        segment_begin: [i64; 2],
        segment_end: [i64; 2],
        segment_width: i64,
        polygon: Vec<ReplayScenePoint>,
    }

    struct ReplayNetShape {
        layer: u64,
        via_id: u64,
        entity_id: u64,
        bounds: QueryRect,
    }

    struct TimingEndpointRequest {
        instance: String,
        pin: String,
    }

    struct TimingEndpoint {
        net: String,
        shapes: Vec<ReplayNetShape>,
        has_instance_bounds: bool,
        instance_bounds: QueryRect,
    }

    struct TimingNetGeometry {
        shapes: Vec<ReplayNetShape>,
        truncated: bool,
    }

    struct ResolvedReplayNet {
        id: u64,
        shapes: Vec<ReplayNetShape>,
        has_bounds: bool,
        bounds: [i32; 4],
    }

    struct ReplayLayerMetadata {
        id: u32,
        order: u32,
        name: String,
        layer_type: String,
    }

    struct ReplayLayoutMetadata {
        dbu_per_micron: u32,
        has_die: bool,
        die: QueryRect,
        layers: Vec<ReplayLayerMetadata>,
    }

    struct ViaDetail {
        name: String,
        from_design: bool,
        is_default: bool,
        layers: Vec<String>,
        generated: bool,
        rule: String,
        cut_size: [i32; 2],
        cut_spacing: [i32; 2],
        bottom_enclosure: [i32; 2],
        top_enclosure: [i32; 2],
        rows: u32,
        columns: u32,
        array_rows: u32,
        array_columns: u32,
        array_step: [i32; 2],
        placement_orientation: String,
        placement_masks: [u32; 3],
    }

    struct ViaCatalogEntry {
        name: String,
        master_name: String,
        via_type: String,
        detail: ViaDetail,
    }

    struct RouteDetail {
        status: String,
        shield_net: String,
        has_width: bool,
        width: i32,
        has_mask: bool,
        mask: u32,
        taper: bool,
        taper_rule: String,
        shape: String,
        has_style: bool,
        style: i32,
    }

    struct EntityDetail {
        found: bool,
        entity_id: u64,
        kind: u8,
        kind_label: String,
        layer: u64,
        drawing_category: u8,
        owner_domain: u8,
        owner: u64,
        net: u64,
        wire: u64,
        source_path: u32,
        flags: u32,
        ll_x: i32,
        ll_y: i32,
        ur_x: i32,
        ur_y: i32,
        owner_name: String,
        owner_type: String,
        owner_local_name: String,
        owner_aliases: Vec<String>,
        owner_terminal: u64,
        owner_port: u64,
        master_name: String,
        site_name: String,
        has_owner_flags: bool,
        owner_flags: u32,
        geometry_epoch: u64,
        route: RouteDetail,
        vias: Vec<ViaDetail>,
    }

    struct NameSearchResult {
        ids: Vec<u64>,
        truncated: bool,
    }

    struct CanvasSelectionState {
        primary_id: u64,
        area_ids: Vec<u64>,
        truncated: bool,
        revision: u64,
    }

    struct BusCatalogEntry {
        name: String,
        left: i32,
        right: i32,
        net_names: Vec<String>,
        pin_names: Vec<String>,
    }

    #[repr(u8)]
    enum ConnectivityScope {
        Net,
        Instance,
        Pin,
    }

    #[repr(u8)]
    enum CanvasSelectionOperation {
        Primary,
        ReplaceArea,
        AddArea,
        ToggleArea,
    }

    struct SelectionEndpoint {
        net_id: u64,
        net_name: String,
        instance_name: String,
        pin_name: String,
        master_name: String,
        special_net: bool,
        block_pin: bool,
        net_use: u8,
    }

    struct SelectionConnectivity {
        total: u64,
        endpoints: Vec<SelectionEndpoint>,
    }

    struct GridDefinition {
        id: u64,
        is_track: bool,
        is_x: bool,
        start: i32,
        step: i32,
        count: u32,
        has_mask: bool,
        mask: u32,
        same_mask: bool,
        layer_ids: Vec<u64>,
        layer_names: Vec<String>,
    }

    struct GridLine {
        grid_id: u64,
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
    }

    struct GuidePoint {
        x: i32,
        y: i32,
    }

    struct UnroutedGuide {
        net_name: String,
        net_kind: String,
        hub: GuidePoint,
        pin_centers: Vec<GuidePoint>,
        bounds: QueryRect,
    }

    struct NearestShape {
        found: bool,
        entity_id: u64,
        distance_squared: u64,
    }

    #[derive(Clone, Copy)]
    struct RenderVertex {
        x: i32,
        y: i32,
    }

    struct RenderPrimitive {
        entity_id: u64,
        layer: u64,
        owner_domain: u8,
        owner: u64,
        net: u64,
        wire: u64,
        source_path: u32,
        drawing_category: u8,
        kind: u8,
        first_vertex: u32,
        vertex_count: u32,
        width: i32,
        flags: u32,
        begin_cap: f64,
        end_cap: f64,
    }

    struct RulerSnapRequest {
        anchor: RenderVertex,
        pointer: RenderVertex,
        radius: i32,
        include_design: bool,
    }

    struct RulerSnapResult {
        found: bool,
        point: RenderVertex,
    }

    struct RenderBatch {
        primitives: Vec<RenderPrimitive>,
        vertices: Vec<RenderVertex>,
        geometry_epoch: u64,
    }

    struct ExactViewportResult {
        complete: bool,
        batch: RenderBatch,
    }

    struct ExactViewportCompletion {
        complete: bool,
        geometry_epoch: u64,
    }

    struct ExactViewportLimits {
        candidate_limit: usize,
        vertex_limit: usize,
    }

    struct RenderLabel {
        primitive_index: u32,
        kind: u8,
        owner: u64,
        text: String,
    }

    struct OverviewLayer {
        layer: u64,
        shape_count: u32,
        ll_x: i32,
        ll_y: i32,
        ur_x: i32,
        ur_y: i32,
        occupancy: [u64; 4],
    }

    struct OverviewTile {
        level: u8,
        ll_x: i32,
        ll_y: i32,
        ur_x: i32,
        ur_y: i32,
        occupied_ll_x: i32,
        occupied_ll_y: i32,
        occupied_ur_x: i32,
        occupied_ur_y: i32,
        shape_count: u32,
        covered_area: u64,
        occupancy: [u64; 4],
        layers: Vec<OverviewLayer>,
        geometry_epoch: u64,
    }

    struct OverviewBatch {
        tiles: Vec<OverviewTile>,
        level: u8,
        base_tile_size: i64,
        geometry_epoch: u64,
    }

    // The backend validates the archive before returning the existing clock POD
    // tables. Rust retains their order for timeline and tree presentation.
    struct ReplayClockTables {
        present: bool,
        meta: Vec<u8>,
        clocks: Vec<u8>,
        roots: Vec<u8>,
        nodes: Vec<u8>,
        edges: Vec<u8>,
        timing: Vec<u8>,
        strings: Vec<u8>,
    }

    struct ClockTablePath {
        bytes: Vec<u8>,
    }

    extern "Rust" {
        type ConnectivitySink<'a>;
        fn publish_connectivity(
            self: &mut ConnectivitySink<'_>,
            rows: Vec<SelectionEndpoint>,
        ) -> bool;
        type ExactViewportSink<'a>;
        fn publish(self: &mut ExactViewportSink<'_>, batch: RenderBatch) -> bool;
        type NameMatcher<'a>;
        fn decision(self: &NameMatcher<'_>, name: &str) -> u8;
        fn current(self: &NameMatcher<'_>) -> bool;
        type PinMatcher<'a>;
        fn instance_decision(self: &PinMatcher<'_>, instance: &str) -> u8;
        fn pin_decision(self: &PinMatcher<'_>, instance: &str, pin: &str) -> u8;
    }

    unsafe extern "C++" {
        include!("chip_view_backend.h");
        include!("macro_staging_manifest.h");
        include!("chip-view-backend/src/map_grid.rs.h");
        type MapGrid = crate::map_grid::MapGrid;

        type Session;
        type ViewportCancellation;
        fn new_viewport_cancellation() -> UniquePtr<ViewportCancellation>;
        fn cancel(self: &ViewportCancellation);
        fn is_cancelled(self: &ViewportCancellation) -> bool;
        fn placement_area(self: &Session) -> Result<PlacementArea>;
        fn placement_instance(self: &Session, name: &str) -> Result<Vec<PlacementInstance>>;
        fn placement_instances_in(
            self: &Session,
            bounds: &QueryRect,
        ) -> Result<Vec<PlacementInstance>>;
        fn placement_macros(self: &Session) -> Result<Vec<PlacementInstance>>;
        fn unplaced_stdcell_staging(self: &Session) -> UnplacedStdcellStaging;
        fn revision(self: &Session) -> u64;
        fn placement_history_stats(self: &Session) -> PlacementHistoryStats;
        fn geometry_epoch(self: &Session) -> u64;
        fn initialize_saved_macro_origins(
            self: Pin<&mut Session>,
            origins: &[SavedMacroOrigin],
            manifest_dbu: u32,
        ) -> Result<()>;
        fn initialize_macro_staging(
            self: Pin<&mut Session>,
            slots: &[StagedMacroSlot],
        ) -> Result<()>;
        fn read_macro_staging_manifest(path: &[u8]) -> Result<MacroStagingManifest>;
        fn staged_macro_slots(self: &Session) -> Vec<StagedMacroSlot>;
        fn pick_macro(self: &Session, x: i32, y: i32, tolerance: i32) -> Result<Vec<MacroHit>>;
        fn macros_in(self: &Session, bounds: &QueryRect) -> Result<Vec<MacroHit>>;
        fn preview_route_translation(
            self: &Session,
            revision: u64,
            shape: u64,
            dx: i32,
            dy: i32,
        ) -> Result<QueryRect>;
        fn apply_route_translation(
            self: Pin<&mut Session>,
            revision: u64,
            shape: u64,
            dx: i32,
            dy: i32,
        ) -> Result<u64>;
        fn validate_placements(
            self: &Session,
            revision: u64,
            changes: &[PlacementChange],
            staged_moves: &[StagedMacroSlot],
        ) -> Result<()>;
        fn apply_placements(
            self: Pin<&mut Session>,
            revision: u64,
            changes: &[PlacementChange],
            staged_moves: &[StagedMacroSlot],
        ) -> Result<u64>;
        fn step_placement_history(
            self: Pin<&mut Session>,
            revision: u64,
            redo: bool,
        ) -> Result<u64>;
        fn discard_placements(self: Pin<&mut Session>, revision: u64) -> Result<u64>;
        fn mark_placements_saved(self: Pin<&mut Session>, revision: u64) -> Result<()>;
        fn is_special_route(self: &Session, shape: u64) -> Result<bool>;
        fn has_route_changes(self: &Session) -> bool;
        fn stage_route_snapshot(self: &Session, revision: u64, path: &str) -> Result<()>;
        fn save_placement_snapshot(
            self: Pin<&mut Session>,
            revision: u64,
            path: &str,
        ) -> Result<()>;

        fn read_replay_layout_metadata(path: &str) -> Result<ReplayLayoutMetadata>;
        fn replay_layout_metadata(self: &Session) -> Result<ReplayLayoutMetadata>;
        fn read_replay_clock_tables(path: &str) -> Result<ReplayClockTables>;
        fn read_legacy_clock_tables(paths: &[ClockTablePath]) -> Result<ReplayClockTables>;
        fn is_replay_bundle(path: &str) -> Result<bool>;
        fn has_clock_tree(self: &Session) -> bool;
        fn clock_tables(self: &Session) -> ReplayClockTables;
        fn replay_scene_objects(self: &Session) -> Result<Vec<ReplaySceneObject>>;

        fn open_replay_snapshot(path: &str) -> Result<UniquePtr<Session>>;
        fn timing_endpoint(self: &Session, instance: &str, pin: &str) -> Result<TimingEndpoint>;
        fn clock_net_shapes(self: &Session, name: &str, limit: usize) -> Result<Vec<u64>>;
        fn clock_endpoint_shapes(self: &Session, instance: &str, pin: &str) -> Result<Vec<u64>>;
        fn timing_endpoints(
            self: &Session,
            requests: &[TimingEndpointRequest],
        ) -> Result<Vec<TimingEndpoint>>;
        fn timing_instance_connectivity(
            self: &Session,
            instance: &str,
        ) -> Result<SelectionConnectivity>;
        fn render_entities(self: &Session, ids: &[u64]) -> Result<RenderBatch>;
        fn render_highlights(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
            ids: &[u64],
            net: u64,
            limit: usize,
        ) -> Result<RenderBatch>;
        fn render_labels(self: &Session, batch: &RenderBatch, indices: &[u32]) -> Vec<RenderLabel>;
        fn query_scene_3d(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
            priority: &[u64],
            highlighted_net: u64,
            limit: usize,
        ) -> Result<RenderBatch>;
        fn timing_net_geometry(
            self: &Session,
            name: &str,
            limit: usize,
        ) -> Result<TimingNetGeometry>;
        fn resolve_replay_nets(self: &Session, names: &[String]) -> Result<Vec<ResolvedReplayNet>>;
        fn read_rcx_map(session: &Session, bytes: &[u8]) -> Result<MapGrid>;
        fn open_binary(technology: &str, library: &str, design: &str)
            -> Result<UniquePtr<Session>>;
        fn open_lef_def(lefs: &[String], def: &str) -> Result<UniquePtr<Session>>;
        fn summary(self: &Session) -> DesignSummary;
        fn design_diagnostics(self: &Session) -> Result<&DesignDiagnostics>;
        fn category_counts(self: &Session) -> CategoryCounts;
        fn layer_catalog(self: &Session) -> Result<Vec<PhysicalLayerSummary>>;
        fn site_catalog(self: &Session) -> Vec<SiteCatalogEntry>;
        fn master_catalog(self: &Session) -> Vec<MasterCatalogEntry>;
        fn via_catalog(self: &Session) -> Vec<ViaCatalogEntry>;
        fn grid_catalog(self: &Session) -> Result<Vec<GridDefinition>>;
        fn query_grid_lines(
            self: &Session,
            viewport: &QueryRect,
            grid_ids: &[u64],
        ) -> Result<Vec<GridLine>>;
        fn unrouted_net_guides(self: &Session) -> Result<Vec<UnroutedGuide>>;
        fn unrouted_guide_counts(self: &Session) -> Result<CategoryCounts>;
        fn query_unrouted_guides(
            self: &Session,
            bounds: &QueryRect,
            category_mask: u32,
        ) -> Result<Vec<UnroutedGuide>>;
        fn search_all(
            self: &Session,
            matcher: &NameMatcher<'_>,
            limit: usize,
        ) -> Result<NameSearchResult>;
        fn search_instances(
            self: &Session,
            matcher: &NameMatcher<'_>,
            limit: usize,
        ) -> Result<NameSearchResult>;
        fn search_groups(
            self: &Session,
            matcher: &NameMatcher<'_>,
            limit: usize,
        ) -> Result<NameSearchResult>;
        fn bus_catalog(self: &Session) -> Result<Vec<BusCatalogEntry>>;
        fn load_bus_metadata(self: Pin<&mut Session>, revision: u64, path: &str) -> Result<()>;
        fn search_buses(
            self: &Session,
            matcher: &NameMatcher<'_>,
            limit: usize,
        ) -> Result<NameSearchResult>;
        fn search_nets(
            self: &Session,
            matcher: &NameMatcher<'_>,
            limit: usize,
        ) -> Result<NameSearchResult>;
        fn search_pins(
            self: &Session,
            matcher: &PinMatcher<'_>,
            limit: usize,
            exact_instance: &str,
        ) -> Result<NameSearchResult>;
        fn nearest_shape_filtered(
            self: &Session,
            x: i32,
            y: i32,
            max_distance: i32,
            layers: &[u64],
            category_mask: u32,
        ) -> NearestShape;
        fn entity_detail(self: &Session, entity_id: u64) -> EntityDetail;
        fn apply_canvas_selection(
            self: Pin<&mut Session>,
            entity_ids: &[u64],
            operation: CanvasSelectionOperation,
            limit: usize,
            input_truncated: bool,
        ) -> CanvasSelectionState;
        fn canvas_selection(self: &Session) -> CanvasSelectionState;
        fn clear_canvas_selection(self: Pin<&mut Session>) -> CanvasSelectionState;
        fn visible_entity_detail(
            self: &Session,
            id: u64,
            layers: &[u64],
            category_mask: u32,
        ) -> EntityDetail;
        fn selection_connectivity(
            self: &Session,
            entity_id: u64,
            limit: usize,
        ) -> Result<SelectionConnectivity>;
        fn named_connectivity(
            self: &Session,
            scope: ConnectivityScope,
            name: &str,
            limit: usize,
        ) -> Result<SelectionConnectivity>;
        fn stream_connectivity(self: &Session, sink: &mut ConnectivitySink<'_>) -> Result<bool>;
        fn probe_spatial_stats(self: &Session) -> ProbeSpatialStats;
        fn probe_layer_sample(
            self: &Session,
            rect: &QueryRect,
            layer: u64,
            limit: usize,
        ) -> ProbeLayerSample;
        fn probe_owner_shapes(
            self: &Session,
            owner_type: &str,
            has_owner: bool,
            owner: u64,
        ) -> Result<Vec<u64>>;
        fn query_refs(self: &Session, rect: &QueryRect, layers: &[u64]) -> ShapeBatch;
        fn marquee(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
            limit: usize,
        ) -> Result<NameSearchResult>;
        fn query_render(self: &Session, rect: &QueryRect, layers: &[u64]) -> RenderBatch;
        fn render_pin_highlights(self: &Session, ids: &[u64]) -> RenderBatch;
        fn query_instance_details(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
            limit: usize,
        ) -> Result<RenderBatch>;
        fn query_render_filtered(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
        ) -> RenderBatch;
        fn snap_ruler(
            self: &Session,
            request: &RulerSnapRequest,
            layers: &[u64],
            category_mask: u32,
            details: &[RenderPrimitive],
            vertices: &[RenderVertex],
            report_bounds: &[QueryRect],
        ) -> Result<RulerSnapResult>;
        fn query_exact_viewport(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
            vertex_limit: usize,
            cancellation: &ViewportCancellation,
        ) -> Result<ExactViewportResult>;
        fn stream_exact_viewport(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
            limits: ExactViewportLimits,
            cancellation: &ViewportCancellation,
            sink: &mut ExactViewportSink<'_>,
        ) -> Result<ExactViewportCompletion>;
        fn sample_viewport(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
            cancellation: &ViewportCancellation,
        ) -> Result<RenderBatch>;
        fn write_thumbnail(self: &Session, path: &str) -> Result<()>;
        fn query_overview(self: &Session, rect: &QueryRect, level: u8) -> OverviewBatch;
        fn exceeds_viewport_projection_budget(
            self: &Session,
            rect: &QueryRect,
            layers: &[u64],
            category_mask: u32,
            limit: u64,
        ) -> bool;
        fn query_overview_filtered(
            self: &Session,
            rect: &QueryRect,
            level: u8,
            category_mask: u32,
        ) -> OverviewBatch;
        fn hit_test(self: &Session, x: i32, y: i32, tolerance: i32, layers: &[u64]) -> u64;
        fn hit_test_filtered(
            self: &Session,
            x: i32,
            y: i32,
            tolerance: i32,
            layers: &[u64],
            category_mask: u32,
            include_instance_obstructions: bool,
        ) -> u64;
    }
}

pub fn read_replay_layout_metadata(
    path: &str,
) -> Result<ffi::ReplayLayoutMetadata, cxx::Exception> {
    ffi::read_replay_layout_metadata(path)
}

pub fn read_replay_clock_tables(path: &str) -> Result<ffi::ReplayClockTables, cxx::Exception> {
    ffi::read_replay_clock_tables(path)
}

pub fn read_macro_staging_manifest(
    path: &std::path::Path,
) -> Result<ffi::MacroStagingManifest, cxx::Exception> {
    ffi::read_macro_staging_manifest(path.as_os_str().as_encoded_bytes())
}

pub fn is_replay_bundle(path: &str) -> Result<bool, cxx::Exception> {
    ffi::is_replay_bundle(path)
}

pub use ffi::{
    BusCatalogEntry, DesignDiagnostics, DesignSummary, EntityDetail, NearestShape, OverviewBatch,
    OverviewLayer, OverviewTile, PhysicalLayerSummary, QueryRect, RenderBatch, RenderPrimitive,
    RenderVertex, ReplayClockTables, RouteDetail, RulerSnapRequest, RulerSnapResult, ShapeBatch,
    ShapeRef,
};
pub fn read_legacy_clock_tables(
    paths: &[&std::path::Path],
) -> Result<ReplayClockTables, cxx::Exception> {
    let paths = paths
        .iter()
        .map(|path| ffi::ClockTablePath {
            bytes: path.as_os_str().as_encoded_bytes().to_vec(),
        })
        .collect::<Vec<_>>();
    ffi::read_legacy_clock_tables(&paths)
}
pub use ffi::{
    MacroHit, MacroStagingEntry, MacroStagingManifest, PlacementArea, PlacementChange,
    PlacementHistoryStats, PlacementInstance, SavedMacroMicronEntry, SavedMacroOrigin,
    StagedMacroSlot, UnplacedStdcellStaging,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProbeSpatialStats {
    pub indexed_shapes: u64,
    pub built_layers: u64,
    pub overview_tiles: u64,
    pub viewport_full_queries: u64,
    pub viewport_strip_queries: u64,
    pub viewport_reuses: u64,
    pub viewport_retained_windows: u64,
    pub viewport_retained_candidates: u64,
    pub viewport_retained_candidate_bytes: u64,
    pub viewport_cache_current: bool,
    pub geometry_epoch: u64,
    pub revision: u64,
    pub spatial_record_capacity_bytes: u64,
    pub spatial_lookup_value_bytes: u64,
    pub spatial_tree_value_bytes: u64,
    pub overview_tile_value_bytes: u64,
    pub overview_vector_capacity_bytes: u64,
    pub coarse_overview_payload_bytes: u64,
    pub disk_overview_hits: u64,
    pub disk_overview_misses: u64,
}

pub struct BackendSession {
    native: RwLock<cxx::UniquePtr<ffi::Session>>,
}

pub struct ViewportCancellation(cxx::UniquePtr<ffi::ViewportCancellation>);

// The native token only shares an atomic flag. Ownership keeps it alive while
// the worker borrows it across CXX.
unsafe impl Send for ViewportCancellation {}
unsafe impl Sync for ViewportCancellation {}

impl Default for ViewportCancellation {
    fn default() -> Self {
        Self(ffi::new_viewport_cancellation())
    }
}

impl ViewportCancellation {
    pub fn cancel(&self) {
        self.0.cancel();
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.is_cancelled()
    }
}

pub use ffi::UnroutedGuide;
pub use ffi::{CanvasSelectionOperation, CanvasSelectionState};
pub use ffi::{ConnectivityScope, SelectionConnectivity, SelectionEndpoint};
pub use ffi::{
    GridDefinition, GridLine, MasterCatalogEntry, SiteCatalogEntry, ViaCatalogEntry, ViaDetail,
};
pub use ffi::{ReplayLayoutMetadata, ReplaySceneObject, TimingEndpoint, TimingEndpointRequest};

struct ConnectivitySink<'a> {
    publish: &'a mut dyn FnMut(Vec<SelectionEndpoint>) -> bool,
}

impl ConnectivitySink<'_> {
    fn publish_connectivity(&mut self, rows: Vec<SelectionEndpoint>) -> bool {
        (self.publish)(rows)
    }
}

struct ExactViewportSink<'a> {
    publish: &'a mut dyn FnMut(RenderBatch) -> bool,
}

impl ExactViewportSink<'_> {
    fn publish(&mut self, batch: RenderBatch) -> bool {
        (self.publish)(batch)
    }
}

struct NameMatcher<'a> {
    matches: &'a dyn Fn(&str) -> bool,
    current: &'a dyn Fn() -> bool,
}

impl NameMatcher<'_> {
    fn decision(&self, name: &str) -> u8 {
        if !self.current() {
            return 0;
        }
        if (self.matches)(name) {
            2
        } else {
            1
        }
    }

    fn current(&self) -> bool {
        (self.current)()
    }
}

struct PinMatcher<'a> {
    instance_matches: &'a dyn Fn(&str) -> bool,
    matches: &'a dyn Fn(&str, &str) -> bool,
    current: &'a dyn Fn() -> bool,
}

impl PinMatcher<'_> {
    fn instance_decision(&self, instance: &str) -> u8 {
        if !(self.current)() {
            return 0;
        }
        if (self.instance_matches)(instance) {
            2
        } else {
            1
        }
    }

    fn pin_decision(&self, instance: &str, pin: &str) -> u8 {
        if !(self.current)() {
            return 0;
        }
        if (self.matches)(instance, pin) {
            2
        } else {
            1
        }
    }
}

// The native database has no thread affinity. Every CXX call holds the
// session lock, while ECCDB synchronizes its lazy indexes between readers.
unsafe impl Send for BackendSession {}
unsafe impl Sync for BackendSession {}

impl BackendSession {
    pub fn replay_layout_metadata(&self) -> Result<ReplayLayoutMetadata, cxx::Exception> {
        self.read_native().replay_layout_metadata()
    }

    fn write_native(&self) -> std::sync::RwLockWriteGuard<'_, cxx::UniquePtr<ffi::Session>> {
        self.native
            .write()
            .unwrap_or_else(|error| error.into_inner())
    }

    pub fn step_placement_history(&self, revision: u64, redo: bool) -> Result<u64, cxx::Exception> {
        self.write_native()
            .pin_mut()
            .step_placement_history(revision, redo)
    }

    pub fn discard_placements(&self, revision: u64) -> Result<u64, cxx::Exception> {
        self.write_native().pin_mut().discard_placements(revision)
    }

    pub fn mark_placements_saved(&self, revision: u64) -> Result<(), cxx::Exception> {
        self.write_native()
            .pin_mut()
            .mark_placements_saved(revision)
    }

    pub fn is_special_route(&self, shape: u64) -> Result<bool, cxx::Exception> {
        self.read_native().is_special_route(shape)
    }

    pub fn has_route_changes(&self) -> bool {
        self.read_native().has_route_changes()
    }

    pub fn stage_route_snapshot(&self, revision: u64, path: &str) -> Result<(), cxx::Exception> {
        // BinaryV3Archive freezes the design. Even const viewport queries can
        // materialize native caches, which must not overlap that freeze.
        self.write_native().stage_route_snapshot(revision, path)
    }

    pub fn save_placement_snapshot(&self, revision: u64, path: &str) -> Result<(), cxx::Exception> {
        self.write_native()
            .pin_mut()
            .save_placement_snapshot(revision, path)
    }

    pub fn geometry_epoch(&self) -> u64 {
        self.read_native().geometry_epoch()
    }

    pub fn revision(&self) -> u64 {
        self.read_native().revision()
    }

    pub fn placement_history_stats(&self) -> PlacementHistoryStats {
        self.read_native().placement_history_stats()
    }

    pub fn initialize_saved_macro_origins(
        &self,
        origins: &[SavedMacroOrigin],
        manifest_dbu: u32,
    ) -> Result<(), cxx::Exception> {
        self.write_native()
            .pin_mut()
            .initialize_saved_macro_origins(origins, manifest_dbu)
    }

    pub fn initialize_macro_staging(
        &self,
        slots: &[StagedMacroSlot],
    ) -> Result<(), cxx::Exception> {
        self.write_native()
            .pin_mut()
            .initialize_macro_staging(slots)
    }

    pub fn staged_macro_slots(&self) -> Vec<StagedMacroSlot> {
        self.read_native().staged_macro_slots()
    }

    pub fn pick_macro(
        &self,
        x: i32,
        y: i32,
        tolerance: i32,
    ) -> Result<Option<MacroHit>, cxx::Exception> {
        Ok(self.read_native().pick_macro(x, y, tolerance)?.pop())
    }

    pub fn macros_in(&self, bounds: &QueryRect) -> Result<Vec<MacroHit>, cxx::Exception> {
        self.read_native().macros_in(bounds)
    }

    pub fn preview_route_translation(
        &self,
        revision: u64,
        shape: u64,
        dx: i32,
        dy: i32,
    ) -> Result<QueryRect, cxx::Exception> {
        // The C++ preview also freezes the design while resolving contacts.
        self.write_native()
            .preview_route_translation(revision, shape, dx, dy)
    }

    pub fn apply_route_translation(
        &self,
        revision: u64,
        shape: u64,
        dx: i32,
        dy: i32,
    ) -> Result<u64, cxx::Exception> {
        self.write_native()
            .pin_mut()
            .apply_route_translation(revision, shape, dx, dy)
    }

    pub fn validate_placements(
        &self,
        revision: u64,
        changes: &[PlacementChange],
    ) -> Result<(), cxx::Exception> {
        self.validate_macro_moves(revision, changes, &[])
    }

    pub fn validate_macro_moves(
        &self,
        revision: u64,
        changes: &[PlacementChange],
        staged_moves: &[StagedMacroSlot],
    ) -> Result<(), cxx::Exception> {
        self.read_native()
            .validate_placements(revision, changes, staged_moves)
    }

    pub fn apply_placements(
        &self,
        revision: u64,
        changes: &[PlacementChange],
    ) -> Result<u64, cxx::Exception> {
        self.apply_macro_moves(revision, changes, &[])
    }

    pub fn apply_macro_moves(
        &self,
        revision: u64,
        changes: &[PlacementChange],
        staged_moves: &[StagedMacroSlot],
    ) -> Result<u64, cxx::Exception> {
        self.write_native()
            .pin_mut()
            .apply_placements(revision, changes, staged_moves)
    }
    fn read_native(&self) -> RwLockReadGuard<'_, cxx::UniquePtr<ffi::Session>> {
        self.native
            .read()
            .unwrap_or_else(|error| error.into_inner())
    }

    pub fn placement_area(&self) -> Result<PlacementArea, cxx::Exception> {
        self.read_native().placement_area()
    }

    pub fn placement_instance(
        &self,
        name: &str,
    ) -> Result<Option<PlacementInstance>, cxx::Exception> {
        Ok(self.read_native().placement_instance(name)?.pop())
    }

    pub fn placement_instances_in(
        &self,
        bounds: &QueryRect,
    ) -> Result<Vec<PlacementInstance>, cxx::Exception> {
        self.read_native().placement_instances_in(bounds)
    }

    pub fn placement_macros(&self) -> Result<Vec<PlacementInstance>, cxx::Exception> {
        self.read_native().placement_macros()
    }

    pub fn unplaced_stdcell_staging(&self) -> UnplacedStdcellStaging {
        self.read_native().unplaced_stdcell_staging()
    }

    pub fn has_clock_tree(&self) -> bool {
        self.read_native().has_clock_tree()
    }

    pub fn clock_tables(&self) -> ReplayClockTables {
        self.read_native().clock_tables()
    }

    pub fn replay_scene_objects(&self) -> Result<crate::ReplaySceneObjects, cxx::Exception> {
        self.read_native()
            .replay_scene_objects()
            .map(crate::replay_scene::into_objects)
    }

    pub fn open_replay_snapshot(path: &str) -> Result<Self, cxx::Exception> {
        Ok(Self {
            native: RwLock::new(ffi::open_replay_snapshot(path)?),
        })
    }

    pub fn clock_net_shapes(&self, name: &str, limit: usize) -> Result<Vec<u64>, cxx::Exception> {
        self.read_native().clock_net_shapes(name, limit)
    }

    pub fn clock_endpoint_shapes(
        &self,
        instance: &str,
        pin: &str,
    ) -> Result<Vec<u64>, cxx::Exception> {
        self.read_native().clock_endpoint_shapes(instance, pin)
    }

    pub fn timing_endpoint(
        &self,
        instance: &str,
        pin: &str,
    ) -> Result<ffi::TimingEndpoint, cxx::Exception> {
        self.read_native().timing_endpoint(instance, pin)
    }

    pub fn timing_endpoints(
        &self,
        requests: &[ffi::TimingEndpointRequest],
    ) -> Result<Vec<ffi::TimingEndpoint>, cxx::Exception> {
        self.read_native().timing_endpoints(requests)
    }

    pub fn timing_instance_connectivity(
        &self,
        instance: &str,
    ) -> Result<SelectionConnectivity, cxx::Exception> {
        self.read_native().timing_instance_connectivity(instance)
    }

    pub fn render_entities(&self, ids: &[u64]) -> Result<RenderBatch, cxx::Exception> {
        self.read_native().render_entities(ids)
    }

    pub fn render_highlights(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
        ids: &[u64],
        net: Option<u64>,
        limit: usize,
    ) -> Result<RenderBatch, cxx::Exception> {
        self.read_native().render_highlights(
            rect,
            layers,
            category_mask,
            ids,
            net.unwrap_or(u64::MAX),
            limit,
        )
    }

    pub fn render_labels(&self, batch: &RenderBatch, indices: &[u32]) -> Vec<ffi::RenderLabel> {
        self.read_native().render_labels(batch, indices)
    }

    pub fn query_scene_3d(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
        priority: &[u64],
        highlighted_net: Option<u64>,
        limit: usize,
    ) -> Result<RenderBatch, cxx::Exception> {
        self.read_native().query_scene_3d(
            rect,
            layers,
            category_mask,
            priority,
            highlighted_net.unwrap_or(u64::MAX),
            limit,
        )
    }

    pub fn timing_net_geometry(
        &self,
        name: &str,
        limit: usize,
    ) -> Result<ffi::TimingNetGeometry, cxx::Exception> {
        self.read_native().timing_net_geometry(name, limit)
    }

    /// Returns one row per name. Within a request, the first row for each
    /// resolved ID owns the geometry; subsequent rows refer to the same ID.
    pub fn resolve_replay_nets(
        &self,
        names: &[String],
    ) -> Result<Vec<ffi::ResolvedReplayNet>, cxx::Exception> {
        self.read_native().resolve_replay_nets(names)
    }

    pub fn read_rcx_map(&self, bytes: &[u8]) -> Result<crate::map_grid::MapGrid, cxx::Exception> {
        ffi::read_rcx_map(&self.read_native(), bytes)
    }

    pub fn open_binary(
        technology: &str,
        library: &str,
        design: &str,
    ) -> Result<Self, cxx::Exception> {
        Ok(Self {
            native: RwLock::new(ffi::open_binary(technology, library, design)?),
        })
    }

    pub fn open_lef_def(lefs: &[String], def: &str) -> Result<Self, cxx::Exception> {
        Ok(Self {
            native: RwLock::new(ffi::open_lef_def(lefs, def)?),
        })
    }

    pub fn summary(&self) -> DesignSummary {
        self.read_native().summary()
    }

    /// Lazily count diagnostics for this read-only session without delaying its first viewport.
    pub fn design_diagnostics(&self) -> Result<DesignDiagnostics, cxx::Exception> {
        self.read_native().design_diagnostics().cloned()
    }

    pub fn category_counts(&self) -> [u64; 32] {
        self.read_native().category_counts().values
    }

    pub fn layer_catalog(&self) -> Result<Vec<PhysicalLayerSummary>, cxx::Exception> {
        self.read_native().layer_catalog()
    }

    pub fn site_catalog(&self) -> Vec<SiteCatalogEntry> {
        self.read_native().site_catalog()
    }

    pub fn master_catalog(&self) -> Vec<MasterCatalogEntry> {
        self.read_native().master_catalog()
    }

    pub fn via_catalog(&self) -> Vec<ViaCatalogEntry> {
        self.read_native().via_catalog()
    }

    pub fn grid_catalog(&self) -> Result<Vec<GridDefinition>, cxx::Exception> {
        self.read_native().grid_catalog()
    }

    pub fn query_grid_lines(
        &self,
        viewport: &QueryRect,
        grid_ids: &[u64],
    ) -> Result<Vec<GridLine>, cxx::Exception> {
        self.read_native().query_grid_lines(viewport, grid_ids)
    }

    pub fn unrouted_net_guides(&self) -> Result<Vec<UnroutedGuide>, cxx::Exception> {
        self.read_native().unrouted_net_guides()
    }

    pub fn unrouted_guide_counts(&self) -> Result<[u64; 32], cxx::Exception> {
        self.read_native()
            .unrouted_guide_counts()
            .map(|counts| counts.values)
    }

    pub fn query_unrouted_guides(
        &self,
        bounds: &QueryRect,
        category_mask: u32,
    ) -> Result<Vec<UnroutedGuide>, cxx::Exception> {
        self.read_native()
            .query_unrouted_guides(bounds, category_mask)
    }

    pub fn search_all(
        &self,
        limit: usize,
        matches: &dyn Fn(&str) -> bool,
        current: &dyn Fn() -> bool,
    ) -> Result<(Vec<u64>, bool), cxx::Exception> {
        let result = self
            .read_native()
            .search_all(&NameMatcher { matches, current }, limit)?;
        Ok((result.ids, result.truncated))
    }

    pub fn search_instances(
        &self,
        limit: usize,
        matches: &dyn Fn(&str) -> bool,
        current: &dyn Fn() -> bool,
    ) -> Result<(Vec<u64>, bool), cxx::Exception> {
        let result = self
            .read_native()
            .search_instances(&NameMatcher { matches, current }, limit)?;
        Ok((result.ids, result.truncated))
    }

    pub fn search_groups(
        &self,
        limit: usize,
        matches: &dyn Fn(&str) -> bool,
        current: &dyn Fn() -> bool,
    ) -> Result<(Vec<u64>, bool), cxx::Exception> {
        let result = self
            .read_native()
            .search_groups(&NameMatcher { matches, current }, limit)?;
        Ok((result.ids, result.truncated))
    }

    pub fn search_nets(
        &self,
        limit: usize,
        matches: &dyn Fn(&str) -> bool,
        current: &dyn Fn() -> bool,
    ) -> Result<(Vec<u64>, bool), cxx::Exception> {
        let result = self
            .read_native()
            .search_nets(&NameMatcher { matches, current }, limit)?;
        Ok((result.ids, result.truncated))
    }

    pub fn bus_catalog(&self) -> Result<Vec<BusCatalogEntry>, cxx::Exception> {
        self.read_native().bus_catalog()
    }

    pub fn load_bus_metadata(&self, revision: u64, path: &str) -> Result<(), cxx::Exception> {
        self.write_native()
            .pin_mut()
            .load_bus_metadata(revision, path)
    }

    pub fn search_buses(
        &self,
        limit: usize,
        matches: &dyn Fn(&str) -> bool,
        current: &dyn Fn() -> bool,
    ) -> Result<(Vec<u64>, bool), cxx::Exception> {
        let result = self
            .read_native()
            .search_buses(&NameMatcher { matches, current }, limit)?;
        Ok((result.ids, result.truncated))
    }

    pub fn search_pins(
        &self,
        limit: usize,
        matches: &dyn Fn(&str, &str) -> bool,
        current: &dyn Fn() -> bool,
    ) -> Result<(Vec<u64>, bool), cxx::Exception> {
        self.search_instance_pins(limit, None, &|_| true, matches, current)
    }

    pub fn search_instance_pins(
        &self,
        limit: usize,
        exact_instance: Option<&str>,
        instance_matches: &dyn Fn(&str) -> bool,
        matches: &dyn Fn(&str, &str) -> bool,
        current: &dyn Fn() -> bool,
    ) -> Result<(Vec<u64>, bool), cxx::Exception> {
        let result = self.read_native().search_pins(
            &PinMatcher {
                instance_matches,
                matches,
                current,
            },
            limit,
            exact_instance.unwrap_or_default(),
        )?;
        Ok((result.ids, result.truncated))
    }

    pub fn nearest_shape_filtered(
        &self,
        x: i32,
        y: i32,
        max_distance: i32,
        layers: &[u64],
        category_mask: u32,
    ) -> Option<NearestShape> {
        let result =
            self.read_native()
                .nearest_shape_filtered(x, y, max_distance, layers, category_mask);
        result.found.then_some(result)
    }

    pub fn entity_detail(&self, entity_id: u64) -> EntityDetail {
        self.read_native().entity_detail(entity_id)
    }

    pub fn apply_canvas_selection(
        &self,
        entity_ids: &[u64],
        operation: CanvasSelectionOperation,
        limit: usize,
        input_truncated: bool,
    ) -> CanvasSelectionState {
        self.write_native().pin_mut().apply_canvas_selection(
            entity_ids,
            operation,
            limit,
            input_truncated,
        )
    }

    pub fn canvas_selection(&self) -> CanvasSelectionState {
        self.read_native().canvas_selection()
    }

    pub fn clear_canvas_selection(&self) -> CanvasSelectionState {
        self.write_native().pin_mut().clear_canvas_selection()
    }

    pub fn visible_entity_detail(
        &self,
        id: u64,
        layers: &[u64],
        category_mask: u32,
    ) -> EntityDetail {
        self.read_native()
            .visible_entity_detail(id, layers, category_mask)
    }

    pub fn selection_connectivity(
        &self,
        entity_id: u64,
        limit: usize,
    ) -> Result<SelectionConnectivity, cxx::Exception> {
        self.read_native().selection_connectivity(entity_id, limit)
    }

    pub fn render_pin_highlights(&self, ids: &[u64]) -> RenderBatch {
        self.read_native().render_pin_highlights(ids)
    }

    pub fn query_instance_details(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
        limit: usize,
    ) -> Result<RenderBatch, cxx::Exception> {
        self.read_native()
            .query_instance_details(rect, layers, category_mask, limit)
    }

    pub fn named_connectivity(
        &self,
        scope: ConnectivityScope,
        name: &str,
        limit: usize,
    ) -> Result<SelectionConnectivity, cxx::Exception> {
        self.read_native().named_connectivity(scope, name, limit)
    }

    /// Visits connected terminals in bounded batches under the session read guard.
    /// The callback can stop traversal by returning false and must not re-enter the session.
    pub fn stream_connectivity(
        &self,
        publish: &mut dyn FnMut(Vec<SelectionEndpoint>) -> bool,
    ) -> Result<bool, cxx::Exception> {
        self.read_native()
            .stream_connectivity(&mut ConnectivitySink { publish })
    }

    pub fn probe_spatial_stats(&self) -> ProbeSpatialStats {
        let stats = self.read_native().probe_spatial_stats();
        ProbeSpatialStats {
            indexed_shapes: stats.indexed_shapes,
            built_layers: stats.built_layers,
            overview_tiles: stats.overview_tiles,
            viewport_full_queries: stats.viewport_full_queries,
            viewport_strip_queries: stats.viewport_strip_queries,
            viewport_reuses: stats.viewport_reuses,
            viewport_retained_windows: stats.viewport_retained_windows,
            viewport_retained_candidates: stats.viewport_retained_candidates,
            viewport_retained_candidate_bytes: stats.viewport_retained_candidate_bytes,
            viewport_cache_current: stats.viewport_cache_current,
            geometry_epoch: stats.geometry_epoch,
            revision: stats.revision,
            spatial_record_capacity_bytes: stats.spatial_record_capacity_bytes,
            spatial_lookup_value_bytes: stats.spatial_lookup_value_bytes,
            spatial_tree_value_bytes: stats.spatial_tree_value_bytes,
            overview_tile_value_bytes: stats.overview_tile_value_bytes,
            overview_vector_capacity_bytes: stats.overview_vector_capacity_bytes,
            coarse_overview_payload_bytes: stats.coarse_overview_payload_bytes,
            disk_overview_hits: stats.disk_overview_hits,
            disk_overview_misses: stats.disk_overview_misses,
        }
    }

    pub fn probe_layer_sample(
        &self,
        rect: &QueryRect,
        layer: u64,
        limit: usize,
    ) -> ffi::ProbeLayerSample {
        self.read_native().probe_layer_sample(rect, layer, limit)
    }

    pub fn probe_owner_shapes(
        &self,
        owner_type: &str,
        owner: Option<u64>,
    ) -> Result<Vec<u64>, cxx::Exception> {
        self.read_native().probe_owner_shapes(
            owner_type,
            owner.is_some(),
            owner.unwrap_or_default(),
        )
    }

    pub fn query_refs(&self, rect: &QueryRect, layers: &[u64]) -> ShapeBatch {
        self.read_native().query_refs(rect, layers)
    }

    pub fn marquee(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
        limit: usize,
    ) -> Result<(Vec<u64>, bool), cxx::Exception> {
        let result = self
            .read_native()
            .marquee(rect, layers, category_mask, limit)?;
        Ok((result.ids, result.truncated))
    }

    pub fn query_render(&self, rect: &QueryRect, layers: &[u64]) -> RenderBatch {
        self.read_native().query_render(rect, layers)
    }

    pub fn query_render_filtered(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
    ) -> RenderBatch {
        self.read_native()
            .query_render_filtered(rect, layers, category_mask)
    }

    pub fn snap_ruler(
        &self,
        request: &RulerSnapRequest,
        layers: &[u64],
        category_mask: u32,
        details: Option<&RenderBatch>,
        report_bounds: &[QueryRect],
    ) -> Result<RulerSnapResult, cxx::Exception> {
        let (primitives, vertices) = details.map_or((&[][..], &[][..]), |batch| {
            (batch.primitives.as_slice(), batch.vertices.as_slice())
        });
        self.read_native().snap_ruler(
            request,
            layers,
            category_mask,
            primitives,
            vertices,
            report_bounds,
        )
    }

    pub fn write_thumbnail(&self, path: &str) -> Result<(), cxx::Exception> {
        self.read_native().write_thumbnail(path)
    }

    pub fn query_overview(&self, rect: &QueryRect, level: u8) -> OverviewBatch {
        self.read_native().query_overview(rect, level)
    }

    pub fn query_exact_viewport(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
        vertex_limit: usize,
        cancellation: &ViewportCancellation,
    ) -> Result<Option<RenderBatch>, cxx::Exception> {
        let result = self.read_native().query_exact_viewport(
            rect,
            layers,
            category_mask,
            vertex_limit,
            &cancellation.0,
        )?;
        Ok(result.complete.then_some(result.batch))
    }

    /// Publishes ordered chunks of each requested layer. The callback must not
    /// re-enter the session, whose read guard is held for the whole stream.
    /// Returns the geometry epoch only after the whole viewport completes.
    #[allow(clippy::too_many_arguments)]
    pub fn stream_exact_viewport(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
        candidate_limit: usize,
        vertex_limit: usize,
        cancellation: &ViewportCancellation,
        publish: &mut dyn FnMut(RenderBatch) -> bool,
    ) -> Result<Option<u64>, cxx::Exception> {
        let result = self.read_native().stream_exact_viewport(
            rect,
            layers,
            category_mask,
            ffi::ExactViewportLimits {
                candidate_limit,
                vertex_limit,
            },
            &cancellation.0,
            &mut ExactViewportSink { publish },
        )?;
        Ok(result.complete.then_some(result.geometry_epoch))
    }

    pub fn exceeds_viewport_projection_budget(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
        limit: u64,
    ) -> bool {
        self.read_native()
            .exceeds_viewport_projection_budget(rect, layers, category_mask, limit)
    }

    pub fn sample_viewport(
        &self,
        rect: &QueryRect,
        layers: &[u64],
        category_mask: u32,
        cancellation: &ViewportCancellation,
    ) -> Result<RenderBatch, cxx::Exception> {
        self.read_native()
            .sample_viewport(rect, layers, category_mask, &cancellation.0)
    }

    pub fn query_overview_filtered(
        &self,
        rect: &QueryRect,
        level: u8,
        category_mask: u32,
    ) -> OverviewBatch {
        self.read_native()
            .query_overview_filtered(rect, level, category_mask)
    }

    pub fn hit_test(&self, x: i32, y: i32, tolerance: i32, layers: &[u64]) -> u64 {
        self.read_native().hit_test(x, y, tolerance, layers)
    }

    pub fn hit_test_filtered(
        &self,
        x: i32,
        y: i32,
        tolerance: i32,
        layers: &[u64],
        category_mask: u32,
    ) -> u64 {
        self.hit_test_visible(x, y, tolerance, layers, category_mask, true)
    }

    pub fn hit_test_visible(
        &self,
        x: i32,
        y: i32,
        tolerance: i32,
        layers: &[u64],
        category_mask: u32,
        include_instance_obstructions: bool,
    ) -> u64 {
        self.read_native().hit_test_filtered(
            x,
            y,
            tolerance,
            layers,
            category_mask,
            include_instance_obstructions,
        )
    }
}
