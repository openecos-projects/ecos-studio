use std::ops::Range;

use super::*;

#[derive(Clone, Debug)]
pub(super) enum LayerIndices {
    Sparse(Arc<[usize]>),
    Contiguous {
        range: Range<usize>,
        shared: OnceLock<Arc<[usize]>>,
    },
}

impl LayerIndices {
    pub(super) fn len(&self) -> usize {
        match self {
            Self::Sparse(indices) => indices.len(),
            Self::Contiguous { range, .. } => range.len(),
        }
    }

    pub(super) fn get(&self, offset: usize) -> usize {
        match self {
            Self::Sparse(indices) => indices[offset],
            Self::Contiguous { range, .. } => range.start + offset,
        }
    }

    pub(super) fn iter(&self) -> impl ExactSizeIterator<Item = usize> + '_ {
        (0..self.len()).map(|offset| self.get(offset))
    }

    pub(super) fn shared(&self) -> Arc<[usize]> {
        match self {
            Self::Sparse(indices) => Arc::clone(indices),
            Self::Contiguous { range, shared } => {
                Arc::clone(shared.get_or_init(|| range.clone().collect()))
            }
        }
    }

    pub(super) fn heap_bytes(&self) -> usize {
        (match self {
            Self::Sparse(indices) => indices.len(),
            Self::Contiguous { shared, .. } => shared.get().map_or(0, |indices| indices.len()),
        }) * size_of::<usize>()
    }
}

impl LayerShapeIndex {
    pub(super) fn from_ranges(ranges: &[LayerRange]) -> Self {
        let by_layer = ranges
            .iter()
            .map(|layer| {
                (
                    layer.layer_id,
                    LayerIndices::Contiguous {
                        range: layer.records.clone(),
                        shared: OnceLock::new(),
                    },
                )
            })
            .collect();
        let spatial_by_layer = ranges
            .iter()
            .map(|layer| (layer.layer_id, OnceLock::new()))
            .collect();
        let layer_bboxes = RTree::bulk_load(
            ranges
                .iter()
                .map(|layer| LayerBBoxEntry {
                    layer_id: layer.layer_id,
                    envelope: rect_envelope(layer.bbox),
                })
                .collect(),
        );
        Self {
            by_layer,
            spatial_by_layer,
            layer_bboxes,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory_setup_retains_only_ranges_even_for_large_layers() {
        let index = LayerShapeIndex::from_ranges(&[
            LayerRange {
                layer_id: 7,
                records: 0..10_000_000,
                bbox: Rect32 {
                    lx: 0,
                    ly: 0,
                    hx: 100_000,
                    hy: 100_000,
                },
            },
            LayerRange {
                layer_id: 9,
                records: 10_000_000..20_000_000,
                bbox: Rect32 {
                    lx: -50_000,
                    ly: -50_000,
                    hx: 0,
                    hy: 0,
                },
            },
        ]);
        assert_eq!(index.candidate_count(7), 10_000_000);
        assert_eq!(index.candidate_count(9), 10_000_000);
        assert!(index.estimated_heap_bytes() < 1024);
        assert_eq!(index.initialized_spatial_tree_count(), 0);
    }
}
