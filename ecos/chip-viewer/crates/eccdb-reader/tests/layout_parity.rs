// SPDX-License-Identifier: MulanPSL-2.0

use eccdb_format::*;

macro_rules! layout {
    ($ty:ty, $size:literal, $align:literal; $($field:ident: $offset:literal),+) => {{
        const _: () = {
            assert!(core::mem::size_of::<$ty>() == $size);
            assert!(core::mem::align_of::<$ty>() == $align);
            $(assert!(core::mem::offset_of!($ty, $field) == $offset);)+
        };
        stringify!($ty)
    }};
}

// Size, alignment, and every offsetof assertion from BinaryV3Schema.h.
const PODS: [&str; 49] = [
    layout!(BinaryV3FileHeader, 64, 8;
        magic: 0, format_major: 8, format_minor: 10, domain_kind: 12,
        flags: 14, self_hash_lo: 16, self_hash_hi: 24, dep_tech_hash: 32,
        dep_lib_hash: 40, toc_offset: 48, chunk_count: 56, header_crc32: 60),
    layout!(BinaryV3ChunkEntry, 40, 8;
        chunk_type: 0, schema_major: 4, schema_minor: 6, codec: 8,
        flags: 9, record_stride: 10, crc32: 12, file_offset: 16,
        stored_bytes: 24, raw_bytes: 32),
    layout!(RectPod, 16, 4;
        xl: 0, yl: 4, xh: 8, yh: 12),
    layout!(PointPod, 8, 4;
        x: 0, y: 4),
    layout!(ByteRange, 16, 8;
        offset: 0, size: 8),
    layout!(PodTable, 16, 8;
        offset: 0, count: 8, stride: 12),
    layout!(SymbolRange, 16, 8;
        offset: 0, length: 8, reserved: 12),
    layout!(SymbolTableHeader, 40, 8;
        ranges: 0, arena: 16, design_symbol_count: 32, reserved: 36),
    layout!(TechLayerPod, 48, 8;
        id: 0, name_sym: 4, order: 8, r#type: 12,
        dir: 13, flags: 14, width: 16, pitch_x: 20,
        pitch_y: 24, offset_x: 28, offset_y: 32, min_spacing: 36,
        lef58_count: 40, reserved: 44),
    layout!(TechViaPod, 24, 8;
        id: 0, name_sym: 4, rect_first: 8, rect_count: 12,
        flags: 16, reserved: 20),
    layout!(LayerRectPod, 24, 8;
        bbox: 0, layer_id: 16, flags: 20),
    layout!(LayerPolygonPod, 16, 8;
        layer_id: 0, first: 4, count: 8, flags: 12),
    layout!(TechViasHeader, 32, 8;
        vias: 0, rectangles: 16),
    layout!(SitePod, 24, 8;
        id: 0, name_sym: 8, width: 12, height: 16,
        site_class: 20, symmetry: 21, flags: 22),
    layout!(CellMasterPod, 64, 8;
        id: 0, name_sym: 8, site_index: 12, bbox: 16,
        term_first: 32, term_count: 36, obs_first: 40, obs_count: 44,
        flags: 48, polygon_first: 52, polygon_count: 56, reserved: 60),
    layout!(MasterTermPod, 32, 8;
        id: 0, name_sym: 8, rect_first: 12, rect_count: 16,
        polygon_first: 20, polygon_count: 24, direction: 28, r#use: 29,
        flags: 30),
    layout!(LibMastersHeader, 96, 8;
        masters: 0, terms: 16, rectangles: 32, polygons: 48,
        points: 64, archive: 80),
    layout!(DesignGlobalPod, 208, 8;
        design_name_sym: 0, version_sym: 4, dbu_per_micron: 8, mfg_grid: 12,
        die_bbox: 16, core_bbox: 32, category_counts: 48, instance_count: 176,
        net_count: 184, wire_count: 192, shape_count: 200),
    layout!(InstancePod, 48, 8;
        id: 0, name_sym: 8, master_idx: 12, x: 16,
        y: 20, halo: 24, orient: 40, status: 41,
        flags: 42, reserved: 44),
    layout!(InstanceTableHeader, 32, 8;
        records: 0, archive: 16),
    layout!(NetPod, 16, 8;
        id: 0, name_sym: 8, flags: 12, r#use: 14,
        special: 15),
    layout!(BlockTermPod, 24, 8;
        id: 0, name_sym: 8, net_index: 12, direction: 16,
        r#use: 17, flags: 18, reserved: 20),
    layout!(BlockPinPod, 40, 8;
        id: 0, term_index: 8, orient: 12, status: 13,
        flags: 14, bbox: 16, x: 32, y: 36),
    layout!(NetPinPod, 32, 8;
        id: 0, instance_index: 8, terminal_index: 12, net_index: 16,
        special_net_index: 20, flags: 24, reserved: 28),
    layout!(BusPod, 24, 8;
        name_sym: 0, left: 4, right: 8, bit_first: 12,
        bit_count: 16, module_index: 20),
    layout!(NetlistCsrHeader, 144, 8;
        nets: 0, block_terms: 16, block_pins: 32, pins: 48,
        net_pin_offsets: 64, net_pin_indices: 80, buses: 96, bus_bits: 112,
        archive: 128),
    layout!(FloorplanObjectPod, 80, 8;
        id: 0, name_sym: 8, kind: 12, flags: 14,
        bbox: 16, x: 32, y: 36, count_x: 40,
        count_y: 44, step_x: 48, step_y: 52, first: 56,
        count: 60, polygon_first: 64, polygon_count: 68, layer_id: 72,
        aux: 76),
    layout!(FloorplanHeader, 96, 8;
        objects: 0, rectangles: 16, polygons: 32, points: 48,
        refs: 64, archive: 80),
    layout!(WirePod, 88, 8;
        id: 0, net_index: 8, shield_sym: 12, status: 16,
        order_first: 20, order_count: 24, segment_first: 28, segment_count: 32,
        via_first: 36, via_count: 40, patch_first: 44, patch_count: 48,
        point_first: 52, point_count: 56, next_source_path: 60, last_source_path: 64,
        restore_index: 68, cold: 72),
    layout!(RouteSegmentPod, 24, 4;
        layer: 0, x0: 4, y0: 8, x1: 12,
        y1: 16, flags: 20, cold_index: 22),
    layout!(RouteViaPod, 24, 4;
        layer: 0, exit_layer: 4, x: 8, y: 12,
        via_def_packed: 16, orient: 20, flags: 21, cold_index: 22),
    layout!(RoutePatchPod, 24, 4;
        layer: 0, bbox: 4, flags: 20, cold_index: 22),
    layout!(RoutePointPod, 16, 4;
        x: 0, y: 4, flags: 8, extension: 12),
    layout!(CompactRoutingHeader, 112, 8;
        wires: 0, order: 16, segments: 32, vias: 48,
        patches: 64, points: 80, archive: 96),
    layout!(GeometryPod, 56, 8;
        id: 0, owner_id: 8, bbox: 16, layer_id: 32,
        flags: 36, first_point: 40, point_count: 44, kind: 48,
        owner_type: 49, reserved: 50, source_path: 52),
    layout!(GeometryHeader, 48, 8;
        records: 0, points: 16, archive: 32),
    layout!(RenderLayerHeader, 64, 8;
        layers: 0, shapes: 16, points: 32, owners: 48),
    layout!(RenderLayerDirectoryEntry, 160, 8;
        layer_id: 0, shape_count: 4, record_offset: 8, layer_bbox: 16,
        category_counts: 32),
    layout!(RenderOwnerPod, 16, 8;
        entity_id: 0, object_index: 8, r#type: 12, reserved: 13),
    layout!(RenderShapePod, 40, 8;
        shape_id: 0, bbox: 8, owner_index: 24, packed_meta: 28,
        payload_or_aux: 32),
    layout!(OverviewHeader, 32, 8;
        records: 0, base_tile_size: 16, reserved: 24),
    layout!(OverviewTilePod, 112, 8;
        x: 0, y: 8, layer: 16, shape_id: 24,
        bounds: 32, occupied: 48, covered_area: 64, occupancy: 72,
        shape_count: 104, lod: 108, kind: 109, shape_kind: 110,
        reserved: 111),
    layout!(DrcHeader, 32, 8;
        violations: 0, net_indices: 16),
    layout!(DrcViolationPod, 40, 8;
        bbox: 0, type_sym: 16, layer_sym: 20, net_first: 24,
        net_count: 28, required_size: 32, flags: 36),
    layout!(ClockTreeMetaRecord, 96, 8;
        schema_version: 0, stage: 4, status: 6, analysis_source: 8,
        flags: 10, dbu_per_micron: 12, node_count: 16, edge_count: 24,
        timing_count: 32, string_size: 40, temperature_c: 48, clock_count: 56,
        root_count: 60, rc_corner_offset: 64, rc_corner_size: 68, liberty_corner_offset: 72,
        liberty_corner_size: 76, diagnostics_offset: 80, diagnostics_size: 84, producer_fingerprint: 88),
    layout!(ClockRecord, 64, 8;
        clock_id: 0, master_clock_id: 4, root_node_first: 8, root_node_count: 12,
        node_first: 16, node_count: 20, edge_first: 24, edge_count: 28,
        sink_count: 32, flags: 36, source_edge: 37, reserved0: 38,
        name_offset: 40, name_size: 44, diagnostics_offset: 48, diagnostics_size: 52,
        reserved1: 56),
    layout!(ClockNodeRecord, 56, 4;
        node_id: 0, clock_id: 4, kind: 8, flags: 9,
        reserved0: 10, owner_index: 12, instance_offset: 16, instance_size: 20,
        pin_offset: 24, pin_size: 28, master_offset: 32, master_size: 36,
        x: 40, y: 44, reserved1: 48, reserved2: 52),
    layout!(ClockEdgeRecord, 40, 8;
        edge_id: 0, from_node: 4, to_node: 8, kind: 12,
        polarity: 13, flags: 14, net_offset: 16, net_size: 20,
        cell_offset: 24, cell_size: 28, object_ref: 32),
    layout!(ClockTimingRecord, 48, 8;
        node_id: 0, flags: 4, source_edge: 6, local_edge: 7,
        predecessor_node: 8, reserved0: 12, arrival_ns: 16, slew_ns: 24,
        scenario_offset: 32, scenario_size: 36, reserved1: 40, reserved2: 44),
];

#[test]
fn all_wire_pod_layouts_match_cpp() {
    assert_eq!(PODS.len(), 49);
}
