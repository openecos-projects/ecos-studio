//! Native ECCDB session boundary for the ChipViewer renderer.

mod bridge;
pub mod clock_topology;
mod design_authority;
pub use design_authority::{
    find_saved_bus_metadata, resolve_design_authority, saved_bus_metadata_path, DesignAuthority,
    ResolvedDesign,
};
mod findings;
pub mod ir_drop;
mod lvs;
pub mod macro_plan;
pub mod map_grid;
pub mod timing_report;
pub mod timing_route;
pub use bridge::{
    CanvasSelectionOperation, CanvasSelectionState, MacroHit, PlacementArea, PlacementChange,
    PlacementHistoryStats, PlacementInstance, SavedMacroOrigin, StagedMacroSlot,
    UnplacedStdcellStaging,
};
pub use findings::{
    load_findings, read_replay_findings, FindingData, FindingIndexHandle, FindingRow,
};
pub use lvs::{load_lvs, read_replay_lvs, LvsGeometryHandle, LvsReport};
pub mod rcx_geometry;
pub mod replay_analysis;
mod replay_drc;
pub use replay_analysis::{
    expand_references as expand_replay_analysis_references, read_analysis as read_replay_analysis,
    read_replay_display_records, read_replay_power_names, replay_report_belongs_to_step,
    ReplayAnalysisIndex,
};
pub mod replay_frames;
mod replay_legacy;
pub mod replay_lod;
pub mod replay_reveal;
pub mod replay_route;
mod replay_scene;
pub use replay_scene::ReplaySceneObjects;
pub mod replay_spatial;

pub use replay_drc::{read_replay_drc, replay_drc_count, ReplayDrcData, ReplayDrcViolation};
pub use replay_legacy::{
    read_legacy_replay_scene, LegacyReplayEndpoint, LegacyReplayNet, LegacyReplaySession,
    LegacyReplayShape,
};

pub use bridge::{
    is_replay_bundle, read_legacy_clock_tables, read_macro_staging_manifest,
    read_replay_clock_tables, read_replay_layout_metadata, BackendSession, BusCatalogEntry,
    ConnectivityScope, DesignDiagnostics, DesignSummary, EntityDetail, GridDefinition, GridLine,
    MacroStagingEntry, MacroStagingManifest, MasterCatalogEntry, NearestShape, OverviewBatch,
    OverviewLayer, OverviewTile, PhysicalLayerSummary, ProbeSpatialStats, QueryRect, RenderBatch,
    RenderPrimitive, RenderVertex, ReplayClockTables, ReplayLayoutMetadata, RouteDetail,
    RulerSnapRequest, RulerSnapResult, SavedMacroMicronEntry, SelectionConnectivity,
    SelectionEndpoint, ShapeBatch, ShapeRef, SiteCatalogEntry, TimingEndpoint,
    TimingEndpointRequest, UnroutedGuide, ViaCatalogEntry, ViaDetail, ViewportCancellation,
};

#[cfg(test)]
mod tests {
    use super::BackendSession;

    #[test]
    fn session_can_be_transferred_from_the_loader_thread() {
        fn assert_send<T: Send>() {}
        assert_send::<BackendSession>();
    }

    #[test]
    fn missing_binary_returns_native_error_across_cxx() {
        let result = BackendSession::open_binary(
            "/missing/technology.edb",
            "/missing/library.edb",
            "/missing/design.edb",
        );

        assert!(result.is_err());
    }
}

#[cfg(test)]
mod clock_topology_tests {
    use super::clock_topology::{analyze_clock_topology, ClockTopologyEdge, ClockTopologyNode};

    #[test]
    fn clock_topology_accounts_for_shared_nodes_cycles_and_duplicate_edges() {
        let nodes = [
            ClockTopologyNode {
                sink: false,
                buffer_output: true,
                has_arrival: false,
                arrival_ns: 0.0,
            },
            ClockTopologyNode {
                sink: true,
                buffer_output: false,
                has_arrival: true,
                arrival_ns: 0.2,
            },
            ClockTopologyNode {
                sink: true,
                buffer_output: false,
                has_arrival: false,
                arrival_ns: 0.0,
            },
        ];
        let edge = |from, to| ClockTopologyEdge { from, to };
        let tree =
            analyze_clock_topology(&nodes, &[edge(0, 2), edge(0, 1), edge(0, 1)], &[0]).unwrap();
        assert_eq!(tree.rows[0].children, [1, 2]);
        assert_eq!(tree.rows[1].parents, [0]);
        assert_eq!(tree.rows[2].depth, 1);
        assert_eq!(tree.rows[0].stats.sink_count, 2);
        assert_eq!(tree.rows[0].stats.valid_sink_count, 1);
        assert_eq!(tree.summary.issue_count, 1);
        assert_eq!(tree.summary.min_buffers, 1);
        assert!(tree.rows[0].stats.exact);

        let shared =
            analyze_clock_topology(&nodes, &[edge(0, 2), edge(0, 1), edge(1, 2)], &[0]).unwrap();
        assert_eq!(shared.rows[2].parents, [0, 1]);
        assert_eq!(shared.rows[2].depth, 2);
        assert!(!shared.rows[0].stats.exact);
        assert!(!shared.cyclic);

        let cycle = analyze_clock_topology(&nodes, &[edge(0, 1), edge(1, 0)], &[0]).unwrap();
        assert!(cycle.cyclic);
        assert!(!cycle.rows[0].stats.exact);
        assert!(analyze_clock_topology(&nodes, &[edge(0, 3)], &[0]).is_err());
    }
}
