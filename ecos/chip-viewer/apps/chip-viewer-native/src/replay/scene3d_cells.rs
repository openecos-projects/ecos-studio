//! Emit protected cell slabs and their snapshot details before spending the remaining budget.
use super::*;
use crate::cell_style::{inset_special_obs_rect, special_detail_rgba_3d, special_detail_z_band};
use crate::replay::{cell_style::CellClassifier, macro_io::MacroIoCatalog};

pub(super) struct CellGeometry {
    pub instances: Vec<GpuShapeInstance3d>,
    pub ids: Vec<Option<String>>,
    pub parent_count: usize,
    pub simplified: bool,
}

pub(super) fn emit(
    scene: &Scene,
    motion: &Motion,
    reveal: &Reveal,
    metadata: &Metadata,
    budget: usize,
    catalog: &MacroIoCatalog,
    classifier: &CellClassifier,
    alive: &impl Fn() -> bool,
) -> Result<CellGeometry> {
    let mut instances = Vec::new();
    let mut ids = Vec::new();
    let mut simplified = false;
    let mut parents = Vec::new();
    for (id, o) in scene.objects.iter() {
        ensure!(alive(), "Seek superseded");
        if !matches!(o.kind.as_str(), "instance" | "macro")
            || !supported(o)
            || classifier.special_kind(o).is_none()
        {
            continue;
        }
        if instances.len() == budget {
            simplified = true;
            continue;
        }
        let parent = instance(
            id,
            o,
            scene.touched.contains(id),
            motion,
            reveal,
            metadata,
            classifier,
        )?;
        instances.push(parent);
        ids.push(Some(id.clone()));
        parents.push((id, o, parent));
    }
    let parent_count = parents.len();
    let mut pins = Vec::new();
    let mut obs_emitted = 0;
    for &(id, o, ref parent) in &parents {
        let Some(shapes) = catalog.resolve_shapes(o) else {
            continue;
        };
        for (i, (bbox, shape)) in shapes.enumerate() {
            if i % 16384 == 0 {
                ensure!(alive(), "Seek superseded");
            }
            if instances.len() == budget {
                simplified = true;
                break;
            }
            let Some(&(layer, role, _)) = metadata.layer(&shape.layer_name) else {
                continue;
            };
            let Some(band) = metadata.stack.band(layer) else {
                continue;
            };
            let detail = Detail {
                id,
                parent,
                bbox: if shape.is_pin {
                    bbox
                } else {
                    inset_special_obs_rect(bbox, o.bbox)
                },
                shape,
                layer,
                role,
                band: [band.z0 + 300., band.z1 + 300.],
            };
            if shape.is_pin {
                pins.push(detail);
            } else {
                instances.push(detail.instance(metadata)?);
                ids.push(Some(id.clone()));
                obs_emitted += 1;
            }
        }
    }
    let remaining = budget - instances.len();
    let pin_cap = (budget.saturating_mul(3) / 10)
        .saturating_sub(obs_emitted)
        .min(remaining);
    if pins.len() > pin_cap {
        simplified = true;
        if pin_cap > 0 {
            pins.select_nth_unstable_by_key(pin_cap, |d| std::cmp::Reverse(d.shape.area));
        }
        pins.truncate(pin_cap);
    }
    for pin in pins {
        instances.push(pin.instance(metadata)?);
        ids.push(Some(pin.id.clone()));
    }
    Ok(CellGeometry {
        instances,
        ids,
        parent_count,
        simplified,
    })
}
struct Detail<'a> {
    id: &'a String,
    parent: &'a GpuShapeInstance3d,
    bbox: [i64; 4],
    shape: &'a crate::replay::macro_io::SpecialDetailShape,
    layer: u16,
    role: LayerRole,
    band: [f32; 2],
}
impl Detail<'_> {
    fn instance(&self, meta: &Metadata) -> Result<GpuShapeInstance3d> {
        let [lo, hi] = self.band;
        let (z0, z1) = special_detail_z_band(lo, hi, self.shape.is_pin);
        let color = special_detail_rgba_3d(self.layer, &self.shape.layer_name, self.shape.is_pin);
        let mat = MaterialKind::from_role(self.role);
        let rect = meta.rect(self.bbox)?;
        let mut out = slab_instance(
            rect,
            z0,
            z1,
            color,
            MaterialKind::pack_params(mat.default_params()),
            MaterialKind::pack_semantic_info(self.role, mat, 0, self.layer),
            self.parent.flags,
        );
        out._pad = [u32::from(self.layer), 1];
        out.animation = self.parent.animation;
        out.from_rect = rect_array(rect);
        if out.animation[2] == 2. {
            for i in 0..4 {
                out.from_rect[i] +=
                    self.parent.from_rect[i % 2] - self.parent.rect_dbu[i % 2] as f32;
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::inset_special_obs_rect;

    #[test]
    fn pad_seams_only_inset_flush_edges_of_wide_obstructions() {
        let pad = [100, 200, 20_100, 30_200];
        assert_eq!(
            inset_special_obs_rect([101, 202, 20_000, 30_201], pad),
            [351, 202, 20_000, 29_951]
        );
        let narrow = [100, 200, 600, 30_200];
        assert_eq!(inset_special_obs_rect(narrow, pad), narrow);
        let small_pad = [0, 0, 3999, 5000];
        assert_eq!(inset_special_obs_rect(small_pad, small_pad), small_pad);
    }
}
