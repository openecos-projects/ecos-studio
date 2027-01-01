use crate::ShapeId;

/// Bounds both returned IDs and spatial candidates visited by a prefix query.
#[derive(Clone, Copy, Debug)]
pub struct QueryPrefixLimits {
    pub max_results: usize,
    pub max_candidates: usize,
}

/// Bounded spatial sample for previews, never an exact query prefix. IDs are
/// sorted only within the sample so a caller can preserve record paint order.
/// Before the spatial tree is initialized, a stratified directory sample
/// avoids building it on callers such as the UI preview path.
#[derive(Debug)]
pub struct LayerQuerySample {
    pub ids: Vec<ShapeId>,
    pub visited_candidates: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BoundedShapeSearch {
    pub shape_ids: Vec<ShapeId>,
    /// At least one additional matching shape was found.
    pub truncated: bool,
}
