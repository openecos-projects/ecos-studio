use super::*;
use crate::canvas_gpu::{GpuBufferKey, MASKED_LAYER_SLOTS, UNMASKED_LAYER_SLOT};
use std::hash::{Hash, Hasher};

pub(super) struct GpuLayerVisibility {
    pub(super) mask: [u32; 4],
    pub(super) overflow_hash: u64,
}

pub(super) fn physical_layers(
    layers: &[LayerUiState],
) -> impl Iterator<Item = (u8, &LayerUiState)> {
    layers
        .iter()
        .filter(|layer| layer.layer_id != LAYOUT_GEOMETRY_LAYER)
        .enumerate()
        .map(|(index, layer)| (index.min(usize::from(MASKED_LAYER_SLOTS)) as u8, layer))
}

impl GpuLayerVisibility {
    pub(super) fn new(layers: &[LayerUiState]) -> Self {
        let mut mask = [0; 4];
        let mut overflow = None;
        for (slot, layer) in physical_layers(layers) {
            if slot < MASKED_LAYER_SLOTS {
                mask[usize::from(slot / 32)] |= u32::from(layer.visible) << (slot % 32);
            } else {
                let hasher =
                    overflow.get_or_insert_with(std::collections::hash_map::DefaultHasher::new);
                layer.layer_id.hash(hasher);
                layer.visible.hash(hasher);
            }
        }
        Self {
            mask,
            overflow_hash: overflow.map_or(0, |hasher| hasher.finish()),
        }
    }

    pub(super) fn query_ids(layers: &[LayerUiState]) -> Vec<LayerId> {
        let mut ids: Vec<_> = physical_layers(layers)
            .filter(|(slot, layer)| *slot != UNMASKED_LAYER_SLOT || layer.visible)
            .map(|(_, layer)| layer.layer_id)
            .chain(std::iter::once(LAYOUT_GEOMETRY_LAYER))
            .collect();
        // Keep the layer-ID paint order used by render_query_layer_ids.
        ids.sort_unstable();
        ids
    }

    pub(super) fn buffer_key(
        &self,
        epoch: u64,
        tile_x: i32,
        tile_y: i32,
        zoom_tier: u8,
    ) -> GpuBufferKey {
        GpuBufferKey {
            geometry_epoch: epoch,
            tile_x,
            tile_y,
            zoom_tier,
            layer_visibility_hash: self.overflow_hash,
            object_visibility_bits: 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::tests::layer_state;

    #[test]
    fn layer_slots_pack_across_all_four_words_and_keep_keys_stable() {
        let mut layers = (1..=128)
            .map(|id| layer_state(id, false))
            .collect::<Vec<_>>();
        let initial = GpuLayerVisibility::new(&layers);
        for index in [0, 31, 32, 63, 64, 95, 96, 127] {
            layers[index].visible = true;
        }
        let toggled = GpuLayerVisibility::new(&layers);
        assert_eq!(initial.mask, [0; 4]);
        assert_eq!(toggled.mask, [0x8000_0001; 4]);
        assert_eq!(initial.overflow_hash, 0);
        assert_eq!(toggled.overflow_hash, 0);
        assert_eq!(
            initial.buffer_key(7, -1, 2, 0),
            toggled.buffer_key(7, -1, 2, 0)
        );
        assert_ne!(
            initial.buffer_key(7, -1, 2, 0),
            toggled.buffer_key(8, -1, 2, 0)
        );
        assert_eq!(GpuLayerVisibility::query_ids(&layers).len(), 129);
    }

    #[test]
    fn overflow_layers_are_cpu_filtered_and_alone_change_the_visibility_hash() {
        let mut layers = (1..=130)
            .map(|id| layer_state(id, true))
            .collect::<Vec<_>>();
        let key = |layers: &[LayerUiState]| GpuLayerVisibility::new(layers).buffer_key(1, 2, 3, 0);
        let initial = key(&layers[..]);
        layers[127].visible = false;
        assert_eq!(initial, key(&layers[..]));
        layers[128].visible = false;
        let toggled = key(&layers[..]);
        assert_ne!(initial, toggled);
        let ids = GpuLayerVisibility::query_ids(&layers);
        assert!(ids.contains(&128));
        assert!(!ids.contains(&129));
        assert!(ids.contains(&130));
        let index = LayerRenderIndex::new(&layers);
        assert_eq!(index.gpu_slot(128), 127);
        assert_eq!(index.gpu_slot(129), UNMASKED_LAYER_SLOT);
        assert_eq!(index.gpu_slot(LAYOUT_GEOMETRY_LAYER), UNMASKED_LAYER_SLOT);
    }
}
