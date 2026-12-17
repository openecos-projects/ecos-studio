use crate::Rect32;

/// Design identity, units and optional producer diagnostics.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DesignMetadata {
    pub schema_version: u32,
    pub design_name: Option<String>,
    pub design_version: Option<String>,
    pub dbu_per_micron: Option<u32>,
    pub manufacture_grid: Option<i32>,
    pub dirty_lod_tile_count: Option<u64>,
    pub dirty_lod_rebuild_candidate_count: Option<u64>,
    pub written_side_file_count: Option<u64>,
    pub reused_side_file_count: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DrcViolation {
    pub id: usize,
    pub drc_type: String,
    pub layer: String,
    pub bbox: Rect32,
    pub required_size: Option<i64>,
    pub nets: Vec<String>,
    pub insts: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LayerMetadata {
    pub layer_id: u16,
    pub order: u32,
    pub name: String,
    pub layer_type: String,
    pub direction: String,
    pub width: i32,
    pub pitch_x: i32,
    pub pitch_y: i32,
    pub min_spacing: i32,
    pub min_area: i32,
    pub min_step: i32,
    pub cut_spacing: i32,
    pub enclosure_below: String,
    pub enclosure_above: String,
    pub lef58_rule_count: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SiteMetadata {
    pub name: String,
    pub site_class: String,
    pub symmetry: String,
    pub orient: String,
    pub width: i32,
    pub height: i32,
    pub is_overlap: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MasterMetadata {
    pub name: String,
    pub master_type: String,
    pub site: String,
    pub symmetry: String,
    pub origin_x: i64,
    pub origin_y: i64,
    pub width: u32,
    pub height: u32,
    pub term_count: u32,
    pub obs_count: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ViaMetadata {
    pub name: String,
    pub master_name: String,
    pub via_type: String,
    pub rule_name: String,
    pub bottom_layer: String,
    pub cut_layer: String,
    pub top_layer: String,
    pub cut_width: i32,
    pub cut_height: i32,
    pub cut_spacing_x: i32,
    pub cut_spacing_y: i32,
    pub enclosure_bottom_x: i32,
    pub enclosure_bottom_y: i32,
    pub enclosure_top_x: i32,
    pub enclosure_top_y: i32,
    pub rows: i32,
    pub cols: i32,
    pub is_default: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GridMetadata {
    pub grid_type: String,
    pub index: u32,
    pub direction: String,
    pub start: i64,
    pub step: i64,
    pub count: u32,
    pub width: i32,
    pub layer_names: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
pub struct ConnectivityMetadata {
    pub net_name: String,
    pub net_kind: String,
    pub endpoint_type: String,
    pub instance_name: String,
    pub pin_name: String,
    #[serde(default)]
    pub pin_direction: String,
    pub master_name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
pub struct NetMetadata {
    pub name: String,
    pub kind: String,
}

impl NetMetadata {
    pub fn is_pdn(&self) -> bool {
        self.kind.eq_ignore_ascii_case("power") || self.kind.eq_ignore_ascii_case("ground")
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
pub struct BusMetadata {
    pub name: String,
    pub bus_type: String,
    pub left: u32,
    pub right: u32,
    pub net_count: u32,
    pub pin_count: u32,
    pub net_names: Vec<String>,
    pub pin_names: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
pub struct GroupMetadata {
    pub name: String,
    pub region_name: String,
    pub instance_count: u32,
    pub instance_names: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LayerSummary {
    pub layer_id: u16,
    pub shape_count: usize,
    pub order: u32,
    pub name: String,
    pub layer_type: String,
    pub direction: String,
    pub width: i32,
    pub pitch_x: i32,
    pub pitch_y: i32,
    pub min_spacing: i32,
    pub min_area: i64,
    pub min_step: i32,
    pub cut_spacing: i32,
    pub enclosure_below: String,
    pub enclosure_above: String,
    pub lef58_rule_count: u32,
}

/// DRC data attached to a design source.
#[derive(Clone, Copy, Debug)]
pub enum DrcSource<'a> {
    Sidecar(&'a std::path::Path),
    Violations(&'a [DrcViolation]),
}
