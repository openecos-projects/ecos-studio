//! Recorded bounds adapted to the existing 3D renderer. No final shapes are read.
use crate::canvas_gpu3d::{slab_instance, GpuShapeInstance3d, FLAG_REPLAY_CHANGED};
use crate::replay::data::Recording;
use crate::replay::motion::Motion;
use crate::replay::reveal::Reveal;
use anyhow::{ensure, Result};
use chip_display::{ColorTheme, LayerRole, LayerStack, LayerStyle, MaterialKind};
use chip_view_backend::replay_lod::{
    build_replay_picker_3d, plan_replay_lod, project_replay_bounds, replay_world_projection,
    ReplayLodInput, ReplayLodSource, ReplayPickObject, ReplayPicker3d, ReplayWorldProjection,
};
use chip_view_backend::replay_spatial::ReplayLayerCatalog;
use chipgeom_format::{
    replay::{Object, Scene},
    Rect32,
};
use std::{collections::BTreeMap, sync::Arc};

pub struct Metadata {
    pub layers: BTreeMap<String, (u16, LayerRole, u32)>,
    pub stack: LayerStack,
    layer_catalog: ReplayLayerCatalog,
    layers_by_slot: Vec<(u16, LayerRole, u32)>,
    pub projection: ReplayWorldProjection,
    pub units: Option<u32>,
}
impl Metadata {
    pub fn open(record: &Recording, alive: &impl Fn() -> bool) -> Result<Self> {
        let mut layers = BTreeMap::new();
        let mut units = None;
        let mut die = None;
        if let Some(layout) = record.frozen_layout()? {
            layers.clone_from(&layout.layers);
            units = layout.units;
            if record.manifest.geometry_detail.as_deref() == Some("shared_geometry") {
                die = record
                    .scene
                    .objects
                    .get("die")
                    .map(|o| o.bbox)
                    .or(layout.die);
            }
        }
        // For legacy captures collect the complete layer vocabulary, not the
        // layers visible in one frame. Heights must not jump as routing appears.
        let legacy = layers.is_empty();
        let mut names = std::collections::BTreeSet::new();
        if legacy || die.is_none() {
            for i in 0..record.manifest.frames.len() {
                ensure!(alive(), "Seek superseded");
                let delta = record.delta(i)?;
                if die.is_none() {
                    die = delta.upsert.get("die").map(|o| o.bbox);
                }
                if legacy {
                    names.extend(
                        delta
                            .upsert
                            .values()
                            .filter(|o| !o.layer.is_empty())
                            .map(|o| o.layer.clone()),
                    );
                } else if die.is_some() {
                    break;
                }
            }
        }
        for (i, name) in names.into_iter().enumerate() {
            let id = u16::try_from(i + 1)?;
            layers.insert(
                name.clone(),
                (id, LayerRole::from_layer_name(&name), i as u32),
            );
        }
        let bounds = die.unwrap_or([0, 0, 1000, 1000]);
        let projection = replay_world_projection(&bounds)?;
        Ok(Self::from_layers(layers, projection, units))
    }

    pub(super) fn from_layers(
        layers: BTreeMap<String, (u16, LayerRole, u32)>,
        projection: ReplayWorldProjection,
        units: Option<u32>,
    ) -> Self {
        let layer_catalog = super::layer_focus::layer_catalog(
            layers.iter().map(|(name, layer)| (name.as_str(), layer.0)),
        );
        let stack = chip_display::heuristic_layer_stack(layers.values().copied());
        let layers_by_slot = layers.values().copied().collect();
        Self {
            layers,
            stack,
            layer_catalog,
            layers_by_slot,
            projection,
            units,
        }
    }
    pub fn rect(&self, b: [i64; 4]) -> Result<Rect32> {
        Ok(local_rect(project_replay_bounds(&self.projection, &b)?))
    }
    pub fn height(&self) -> f32 {
        self.stack.height().max(1000.0) + 400.0
    }
    pub(super) fn layer(&self, name: &str) -> Option<&(u16, LayerRole, u32)> {
        self.layers_by_slot
            .get(self.layer_catalog.as_ref()?.layer_slot(name))
    }
    pub fn band(&self, object: &Object) -> (f32, f32, LayerRole, u16) {
        if matches!(object.kind.as_str(), "instance" | "macro") {
            return (20.0, 220.0, LayerRole::Overlap, 0);
        }
        self.layer_band(&object.layer)
    }
    pub(super) fn layer_band(&self, name: &str) -> (f32, f32, LayerRole, u16) {
        if let Some(&(id, role, _)) = self.layer(name) {
            if let Some(band) = self.stack.band(id) {
                return (band.z0 + 300.0, band.z1 + 300.0, role, id);
            }
        }
        (5.0, 15.0, LayerRole::Unknown, 0)
    }
}

pub struct Scene3d {
    pub active_band: Option<[f32; 2]>,
    pub instances: Arc<Vec<GpuShapeInstance3d>>,
    pub ids: Vec<Option<String>>,
    pub(super) picker: ReplayPicker3d,
    pub metadata: Arc<Metadata>,
    pub world: Rect32,
    pub simplified: bool,
    pub boundaries: Vec<(String, Arc<Object>)>,
    pub(super) pins: Vec<(String, Arc<Object>)>,
}
impl Scene3d {
    pub fn build(
        scene: &Scene,
        motion: &Motion,
        reveal: &Reveal,
        metadata: Arc<Metadata>,
        budget: usize,
        alive: &impl Fn() -> bool,
    ) -> Result<Self> {
        let frame_bounds = scene
            .objects
            .get("die")
            .map_or([0, 0, 1000, 1000], |o| o.bbox);
        let mut objects = Vec::with_capacity(scene.objects.len());
        let mut inputs = Vec::with_capacity(scene.objects.len());
        for (id, object) in scene.objects.iter() {
            ensure!(alive(), "Seek superseded");
            let touched = scene.touched.contains(id);
            objects.push((id, object, touched));
            inputs.push(ReplayLodInput {
                bounds: object.bbox,
                placed: object
                    .attributes
                    .get("placed")
                    .and_then(|value| value.as_bool())
                    != Some(false),
                active: touched || motion.contains(id) || reveal.contains(id),
            });
        }
        let lod = plan_replay_lod(
            &inputs,
            &ReplayLodSource {
                current: alive,
                kind_at: &|slot| &objects[slot].1.kind,
                layer_at: &|slot| &objects[slot].1.layer,
                band_at: &|slot| {
                    let (lo, hi, _, _) = metadata.band(objects[slot].1);
                    [lo, hi]
                },
            },
            &metadata.projection,
            &frame_bounds,
            budget,
        )?;
        let mut instances = Vec::with_capacity(lod.exact.len() + lod.overflow.len());
        let mut ids = Vec::with_capacity(instances.capacity());
        let mut pick_objects = Vec::with_capacity(lod.exact.len());
        for shape in lod.exact {
            ensure!(alive(), "Seek superseded");
            let (id, object, touched) = objects[shape.slot];
            let item = instance(
                id,
                object,
                local_rect(shape.bounds),
                touched,
                motion,
                reveal,
                &metadata,
            )?;
            pick_objects.push(ReplayPickObject {
                slot: instances.len(),
                bounds: item.rect_dbu,
                from: item.from_rect,
                animation: [item.animation[0], item.animation[1], item.animation[2]],
                height: [item.z0, item.z1],
                layer: item._pad[0] as u16,
                drawing_class: item._pad[1],
            });
            instances.push(item);
            ids.push(Some(id.clone()));
        }
        let static_motion = Motion::default();
        let static_reveal = Reveal::default();
        for shape in lod.overflow {
            ensure!(alive(), "Seek superseded");
            let (_, object, _) = objects[shape.slot];
            instances.push(instance(
                "",
                object,
                local_rect(shape.bounds),
                false,
                &static_motion,
                &static_reveal,
                &metadata,
            )?);
            ids.push(None);
        }
        Ok(Self {
            instances: Arc::new(instances),
            active_band: lod.has_active_band.then_some(lod.active_band),
            ids,
            picker: build_replay_picker_3d(pick_objects),
            metadata,
            world: local_rect(lod.world),
            simplified: lod.simplified,
            boundaries: scene
                .objects
                .iter()
                .filter(|(_, o)| matches!(o.kind.as_str(), "die" | "core" | "row" | "halo"))
                .map(|(id, o)| (id.clone(), o.clone()))
                .collect(),
            pins: scene
                .objects
                .iter()
                .filter(|(id, o)| o.kind == "pin" && reveal.contains(id))
                .map(|(id, o)| (id.clone(), o.clone()))
                .collect(),
        })
    }
}
fn instance(
    id: &str,
    object: &Object,
    mut rect: Rect32,
    touched: bool,
    motion: &Motion,
    reveal: &Reveal,
    meta: &Metadata,
) -> Result<GpuShapeInstance3d> {
    let (z0, z1, role, layer) = meta.band(object);
    let material = MaterialKind::from_role(role);
    let style = LayerStyle::default_for_metadata(
        layer,
        &object.layer,
        usize::from(layer),
        ColorTheme::Vivid,
    );
    let mut color = style.rgba;
    if matches!(object.kind.as_str(), "instance" | "macro") {
        color = [70, 147, 129, 255];
    }
    if touched && matches!(object.kind.as_str(), "instance" | "macro") {
        color = [237, 179, 198, 255];
    }
    if object.kind == "guide" {
        for (channel, cyan) in color[..3].iter_mut().zip([74.0, 224.0, 245.0]) {
            *channel = (f32::from(*channel) * 0.55 + cyan * 0.45).round() as u8;
        }
        color[3] = 160;
    }
    // Points need visible marker geometry; keep their captured center.
    if matches!(object.kind.as_str(), "access_point" | "access_candidate") {
        let radius = 35;
        rect = Rect32 {
            lx: rect.lx.saturating_sub(radius),
            ly: rect.ly.saturating_sub(radius),
            hx: rect.hx.saturating_add(radius),
            hy: rect.hy.saturating_add(radius),
        };
    }
    let mut out = slab_instance(
        rect,
        z0,
        z1,
        color,
        MaterialKind::pack_params(material.default_params()),
        MaterialKind::pack_semantic_info(role, material, 0, layer),
        if touched { FLAG_REPLAY_CHANGED } else { 0 },
    );
    out._pad[0] = u32::from(layer);
    out._pad[1] = super::layer_focus::class(object);
    if let Some(start) = motion.start_bounds(id) {
        out.from_rect = rect_array(meta.rect(start)?);
        out.animation = [0.0, 1.0, 2.0, 0.0];
    } else if let Some((start, duration)) = reveal.interval(id) {
        out.from_rect = rect_array(meta.rect(Reveal::bounds_at(object, 0.0))?);
        out.animation = [start, duration, 1.0, 0.0];
    }
    Ok(out)
}
fn local_rect([lx, ly, hx, hy]: [i32; 4]) -> Rect32 {
    Rect32 { lx, ly, hx, hy }
}
pub fn rect_array(b: Rect32) -> [f32; 4] {
    [b.lx as f32, b.ly as f32, b.hx as f32, b.hy as f32]
}
#[cfg(test)]
pub fn bounds_at(instance: &GpuShapeInstance3d, progress: f32) -> [f32; 4] {
    let target = instance.rect_dbu.map(|x| x as f32);
    let [start, duration, _, _] = instance.animation;
    if duration <= 0.0 {
        return target;
    }
    let t = ((progress - start) / duration).clamp(0.0, 1.0);
    let t = t * t * (3.0 - 2.0 * t);
    std::array::from_fn(|i| instance.from_rect[i] + (target[i] - instance.from_rect[i]) * t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::data::tests::Fixture;
    use serde_json::json;
    #[test]
    fn animation_uses_the_same_world_bounds_as_2d_and_never_moves_static_context() {
        let fixture = Fixture::new();
        let mut record = fixture.open();
        record.seek_frame(0).unwrap();
        let before = record.scene.clone();
        record.seek_frame(1).unwrap();
        let mut frames = record.manifest.frames.clone();
        for f in &mut frames {
            f.phase = "pre_optimizer_step".into();
        }
        let mut motion = Motion::default();
        motion.begin(&before, &record.scene, &frames);
        let metadata = Arc::new(Metadata::open(&record, &|| true).unwrap());
        let scene = Scene3d::build(
            &record.scene,
            &motion,
            &Reveal::default(),
            metadata,
            100,
            &|| true,
        )
        .unwrap();
        for progress in [0.0, 0.25, 0.5, 0.75, 1.0] {
            motion.set_progress(progress);
            let gpu = bounds_at(&scene.instances[0], progress as f32);
            let cpu = motion.bounds("inst:a", record.scene.objects["inst:a"].bbox);
            for axis in 0..4 {
                assert!((gpu[axis] - cpu[axis] as f32).abs() <= 0.5);
            }
        }
        assert!(Scene3d::build(
            &record.scene,
            &motion,
            &Reveal::default(),
            scene.metadata.clone(),
            100,
            &|| false
        )
        .is_err());
    }
    #[test]
    fn important_objects_spill_within_budget_and_keep_the_active_band() {
        let fixture = Fixture::new();
        let metadata = Metadata::open(&fixture.open(), &|| true).unwrap();
        let layers = BTreeMap::from([
            ("M1".into(), (1, LayerRole::Metal { level: 1 }, 1)),
            ("M8".into(), (8, LayerRole::Metal { level: 8 }, 2)),
        ]);
        let metadata = Arc::new(Metadata::from_layers(
            layers,
            metadata.projection,
            metadata.units,
        ));
        let objects = [
            ("die", "die", "", [0, 0, 1000, 1000]),
            ("a-pin", "pin", "M1", [10, 10, 20, 20]),
            ("b-wire", "wire", "M1", [20, 20, 30, 30]),
            ("c-macro", "macro", "", [40, 40, 50, 50]),
            ("d-wire", "wire", "M8", [100, 100, 110, 110]),
            ("e-wire", "wire", "M8", [120, 120, 130, 130]),
            ("f-wire", "wire", "M8", [400, 400, 410, 410]),
            ("g-static", "wire", "M1", [500, 500, 510, 510]),
        ];
        let mut scene = Scene::default();
        for (id, kind, layer, bbox) in objects {
            let object =
                serde_json::from_value(json!({"kind":kind, "layer":layer, "bbox":bbox})).unwrap();
            Arc::make_mut(&mut scene.objects).insert(id.into(), Arc::new(object));
            if id != "g-static" {
                Arc::make_mut(&mut scene.touched).insert(id.into());
            }
        }
        Arc::make_mut(&mut scene.objects).insert(
            "unplaced".into(),
            Arc::new(
                serde_json::from_value(json!({
                    "kind": "instance", "bbox": [600, 600, 610, 610], "placed": false
                }))
                .unwrap(),
            ),
        );
        let build = |budget| {
            Scene3d::build(
                &scene,
                &Motion::default(),
                &Reveal::default(),
                metadata.clone(),
                budget,
                &|| true,
            )
            .unwrap()
        };
        let (lo, _, _, _) = metadata.band(&scene.objects["b-wire"]);
        let (_, hi, _, _) = metadata.band(&scene.objects["d-wire"]);
        let small = build(3);
        assert!(small.simplified);
        assert_eq!(small.instances.len(), 3);
        assert_eq!(
            small.ids,
            [Some("b-wire".into()), Some("c-macro".into()), None]
        );
        assert_eq!(small.instances[2].rect_dbu, [100, 100, 130, 130]);
        assert_eq!(small.active_band, Some([lo, hi]));
        assert_eq!(small.boundaries[0].0, "die");

        let full = build(7);
        assert!(!full.simplified);
        assert_eq!(full.instances.len(), 7);
        assert!(full.ids.iter().all(Option::is_some));
        assert_eq!(full.active_band, small.active_band);

        let empty = build(0);
        assert!(empty.simplified && empty.instances.is_empty());
        assert_eq!(empty.active_band, small.active_band);
    }

    #[test]
    fn legacy_layer_heights_do_not_depend_on_current_revision_and_large_origins_are_safe() {
        let fixture = Fixture::new();
        let mut record = fixture.open();
        fixture.write("attempts/a/frames/2.json",json!({"sequence":2,"base_revision":1,"checkpoint":false,
            "upsert":{"wire":{"kind":"wire","layer":"M8","bbox":[0,0,20,2]}},"remove":[],"touched":[]}));
        let meta = Metadata::open(&record, &|| true).unwrap();
        assert!(meta.layers.contains_key("M8"));
        record.seek_frame(2).unwrap();
        let later = Metadata::open(&record, &|| true).unwrap();
        assert_eq!(meta.stack, later.stack);
        let huge = Metadata {
            projection: ReplayWorldProjection {
                origin: [i64::MAX - 100, i64::MIN + 100],
                divisor: 1.0,
            },
            ..meta
        };
        assert_eq!(
            huge.rect([
                i64::MAX - 100,
                i64::MIN + 100,
                i64::MAX - 90,
                i64::MIN + 110
            ])
            .unwrap(),
            Rect32 {
                lx: 0,
                ly: 0,
                hx: 10,
                hy: 10
            }
        );
        assert!(huge.rect([i64::MIN, 0, i64::MAX, 0]).is_err());
    }
    #[test]
    fn numeric_capture_layers_match_named_snapshot_layers_and_overlay_height() {
        let fixture = Fixture::new();
        let meta = Metadata::open(&fixture.open(), &|| true).unwrap();
        let layers = BTreeMap::from([("MET2".into(), (10, LayerRole::Metal { level: 2 }, 9))]);
        let meta = Metadata::from_layers(layers, meta.projection, meta.units);
        let mut object: Object =
            serde_json::from_value(json!({"kind":"wire","layer":"10","bbox":[0,0,20,2]})).unwrap();
        let numeric = meta.band(&object);
        object.layer = "MET2".into();
        assert_eq!(numeric, meta.band(&object));
        assert_eq!(numeric.1, meta.stack.band(10).unwrap().z1 + 300.0);
    }

    #[test]
    fn reveal_keeps_filler_batch_hidden_at_start_and_preserves_each_instance() {
        let fixture = Fixture::new();
        let mut record = fixture.open();
        record.seek_frame(0).unwrap();
        let before = record.scene.clone();
        record.seek_frame(2).unwrap();
        let mut frames = record.manifest.frames.clone();
        for frame in &mut frames[1..] {
            frame.phase = "filler_row".into();
        }
        let mut reveal = Reveal::default();
        reveal.begin_filler(&before, &record.scene, &frames);
        let metadata = Arc::new(Metadata::open(&record, &|| true).unwrap());
        let scene = Scene3d::build(
            &record.scene,
            &Motion::default(),
            &reveal,
            metadata,
            100,
            &|| true,
        )
        .unwrap();
        assert_eq!(scene.ids, vec![Some("inst:a".into())]);
        let instance = &scene.instances[0];
        assert_eq!(instance.animation[2], 1.0);
        for progress in [0.0, 0.25, 0.5, 0.75, 1.0] {
            reveal.set_progress(progress);
            let expected = reveal.bounds("inst:a", &record.scene.objects["inst:a"]);
            let actual = bounds_at(instance, progress as f32);
            for axis in 0..4 {
                assert!((actual[axis] - expected[axis] as f32).abs() <= 1.0);
            }
        }
    }
}

#[cfg(test)]
mod metadata_tests {
    use super::*;
    use crate::replay::data::{read, tests::Fixture};
    use serde_json::json;
    #[test]
    fn frozen_metadata_must_be_indexed_and_cannot_read_outside_attempt() {
        let fixture = Fixture::new();
        let mut manifest: serde_json::Value =
            read(&fixture.0.join("attempts/a/manifest.json")).unwrap();
        manifest["final_geometry"] = json!("../../manifest.json");
        fixture.write("attempts/a/manifest.json", manifest);
        let record = fixture.open();
        assert!(Metadata::open(&record, &|| true).is_err());
    }
}

#[cfg(test)]
#[test]
fn recorded_layer_names_resolve_to_the_same_3d_band_across_casing() {
    let layers = BTreeMap::from([("Metal1".into(), (7, LayerRole::Metal { level: 1 }, 1))]);
    let meta = Metadata::from_layers(
        layers,
        replay_world_projection(&[0, 0, 1000, 1000]).unwrap(),
        None,
    );
    assert_eq!(meta.layer("METAL1"), meta.layer("Metal1"));
    assert_eq!(meta.layer("metal1"), meta.layer("7"));
    assert_eq!(meta.layer("METAL1").unwrap().0, 7);
}
