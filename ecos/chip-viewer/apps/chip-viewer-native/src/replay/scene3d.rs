//! Replay bounds and side-loaded cell detail adapted to the 3D renderer.
use crate::canvas_gpu3d::{slab_instance, GpuShapeInstance3d, FLAG_REPLAY_CHANGED};
use crate::replay::data::Recording;
use crate::replay::motion::Motion;
use crate::replay::reveal::Reveal;
use anyhow::{ensure, Result};
use chip_display::{ColorTheme, LayerRole, LayerStack, LayerStyle, MaterialKind};
use chipgeom_format::{
    replay::{Object, Scene},
    Rect32,
};
use std::{collections::BTreeMap, sync::Arc};

#[path = "scene3d_cells.rs"]
mod cells;

pub struct Metadata {
    pub layers: BTreeMap<String, (u16, LayerRole, u32)>,
    pub stack: LayerStack,
    pub origin: [i64; 2],
    pub divisor: f64,
    pub units: Option<u32>,
}
impl Metadata {
    pub fn open(record: &Recording, alive: &impl Fn() -> bool) -> Result<Self> {
        let mut layers = BTreeMap::new();
        let mut units = None;
        let mut die = None;
        let mut snapshot_metadata = false;
        let mut names = std::collections::BTreeSet::new();
        if let Some(file) = record.final_geometry_path()? {
            let manifest = chipgeom_reader::read_manifest(&file)?;
            units = manifest.dbu_per_micron;
            snapshot_metadata = record.manifest.geometry_detail.as_deref()
                == Some("shared_geometry")
                || record
                    .manifest
                    .frames
                    .iter()
                    .any(|frame| frame.geometry_ref.is_some());
            if snapshot_metadata {
                // Read only the verified snapshot tables; the current scene may
                // still be an input or intermediate placement with another die.
                die = chipgeom_reader::read_die_bounds(&manifest)?
                    .map(|b| [b.lx, b.ly, b.hx, b.hy].map(i64::from));
            }
            if let Some(layer_path) = manifest.layers {
                let verified = crate::replay::data::within(file.parent().unwrap(), &layer_path)?;
                for layer in chipgeom_reader::read_layer_metadata(Some(&verified))? {
                    layers.insert(
                        layer.name.clone(),
                        (
                            layer.layer_id,
                            LayerRole::from_metadata(&layer.name, &layer.layer_type),
                            layer.order,
                        ),
                    );
                }
            }
            if snapshot_metadata && layers.is_empty() {
                // Older snapshots without a layer catalog use numeric layer IDs.
                let db = chip_view_db::ChipViewDb::open(file)?;
                names.extend(db.layer_summaries().iter().map(|l| l.layer_id.to_string()));
            }
        }
        // For legacy captures collect the complete layer vocabulary, not the
        // layers visible in one frame. Heights must not jump as routing appears.
        let legacy = layers.is_empty();
        if !snapshot_metadata && (legacy || die.is_none()) {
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
        let stack = chip_display::heuristic_layer_stack(layers.values().copied());
        let [lx, ly, hx, hy] = die.unwrap_or([0, 0, 1000, 1000]);
        let extent = ((hx as i128 - lx as i128).max(hy as i128 - ly as i128)) as f64;
        Ok(Self {
            layers,
            stack,
            origin: [lx, ly],
            divisor: (extent / 1_000_000.0).max(1.0),
            units,
        })
    }
    pub fn rect(&self, b: [i64; 4]) -> Result<Rect32> {
        let mut out = [0; 4];
        for i in 0..4 {
            let x = ((b[i] as i128 - self.origin[i % 2] as i128) as f64 / self.divisor).round();
            ensure!(
                x.is_finite() && x >= i32::MIN as f64 && x <= i32::MAX as f64,
                "3D coordinates exceed the local display range"
            );
            out[i] = x as i32;
        }
        Ok(Rect32 {
            lx: out[0],
            ly: out[1],
            hx: out[2],
            hy: out[3],
        })
    }
    pub fn height(&self) -> f32 {
        self.stack.height().max(1000.0) + 400.0
    }
    pub(super) fn layer(&self, name: &str) -> Option<&(u16, LayerRole, u32)> {
        // Early captures recorded the native layer ID as text. Match it to the
        // frozen layer catalog so the base mesh and routed overlays share Z.
        self.layers
            .get(name)
            .or_else(|| {
                self.layers
                    .iter()
                    .find_map(|(key, layer)| key.eq_ignore_ascii_case(name).then_some(layer))
            })
            .or_else(|| {
                let id = name.parse::<u16>().ok()?;
                self.layers.values().find(|(layer, _, _)| *layer == id)
            })
    }
    pub fn band(&self, object: &Object) -> (f32, f32, LayerRole, u16) {
        if matches!(object.kind.as_str(), "instance" | "macro") {
            return (20.0, 220.0, LayerRole::Overlap, 0);
        }
        if let Some(&(id, role, _)) = self.layer(&object.layer) {
            if let Some(band) = self.stack.band(id) {
                return (band.z0 + 300.0, band.z1 + 300.0, role, id);
            }
        }
        (5.0, 15.0, LayerRole::Unknown, 0)
    }
}

pub struct Scene3d {
    pub pick_index: rstar::RTree<
        rstar::primitives::GeomWithData<rstar::primitives::Rectangle<[f32; 2]>, usize>,
    >,
    pub pick_z: [f32; 2],
    pub layer_slots: BTreeMap<u16, u8>,
    pub active_band: Option<[f32; 2]>,
    pub instances: Arc<Vec<GpuShapeInstance3d>>,
    pub ids: Vec<Option<String>>,
    pub metadata: Arc<Metadata>,
    pub world: Rect32,
    pub simplified: bool,
    pub boundaries: Vec<(String, Arc<Object>)>,
    pub(super) pins: Vec<(String, Arc<Object>)>,
}
impl Scene3d {
    #[cfg(test)]
    pub fn build(
        scene: &Scene,
        motion: &Motion,
        reveal: &Reveal,
        metadata: Arc<Metadata>,
        budget: usize,
        alive: &impl Fn() -> bool,
    ) -> Result<Self> {
        Self::build_with_details(
            scene,
            motion,
            reveal,
            metadata,
            budget,
            &Default::default(),
            Default::default(),
            alive,
        )
    }
    pub fn build_with_details(
        scene: &Scene,
        motion: &Motion,
        reveal: &Reveal,
        metadata: Arc<Metadata>,
        budget: usize,
        catalog: &super::macro_io::MacroIoCatalog,
        clocks: Arc<std::collections::HashSet<String>>,
        alive: &impl Fn() -> bool,
    ) -> Result<Self> {
        let world = metadata.rect(
            scene
                .objects
                .get("die")
                .map_or([0, 0, 1000, 1000], |o| o.bbox),
        )?;
        let mut active_band: Option<[f32; 2]> = None;
        let mut overflow: BTreeMap<(&str, &str, i64, i64), Object> = BTreeMap::new();
        let cell = ((world.hx as i64 - world.lx as i64).max(world.hy as i64 - world.ly as i64)
            / 24)
            .max(1);
        let classifier = super::cell_style::CellClassifier::new(
            catalog.macro_masters.clone(),
            catalog.io_masters.clone(),
            clocks,
        );
        let cells::CellGeometry {
            mut instances,
            mut ids,
            parent_count,
            mut simplified,
        } = cells::emit(
            scene,
            motion,
            reveal,
            &metadata,
            budget,
            catalog,
            &classifier,
            alive,
        )?;
        let remaining = budget - instances.len();
        let overflow_budget = if scene.objects.len().saturating_sub(parent_count) > remaining {
            (budget / 3).min(remaining)
        } else {
            0
        };
        let direct = budget - overflow_budget;
        // Preserve important physical geometry before spending slots on markers
        // or static context. Die and other boundaries have their own outline pass.
        for pass in [Priority::Physical, Priority::Animated, Priority::Background] {
            for (id, object) in scene.objects.iter() {
                ensure!(alive(), "Seek superseded");
                if !supported(object)
                    || ((object.kind == "macro" || object.kind == "instance")
                        && classifier.special_kind(object).is_some())
                    || Priority::of(scene, motion, reveal, id, object) != pass
                {
                    continue;
                }
                if pass != Priority::Background
                    && matches!(super::layer_focus::class(object), 2 | 3)
                {
                    let (lo, hi, _, _) = metadata.band(object);
                    active_band =
                        Some(active_band.map_or([lo, hi], |b| [b[0].min(lo), b[1].max(hi)]));
                }
                if instances.len() < direct {
                    instances.push(instance(
                        id,
                        object,
                        scene.touched.contains(id),
                        motion,
                        reveal,
                        &metadata,
                        &classifier,
                    )?);
                    ids.push(Some(id.clone()));
                } else {
                    simplified = true;
                    if overflow_budget > 0 {
                        let b = metadata.rect(object.bbox)?;
                        let key = (
                            object.kind.as_str(),
                            object.layer.as_str(),
                            i64::from(b.lx).div_euclid(cell),
                            i64::from(b.ly).div_euclid(cell),
                        );
                        if let Some(previous) = overflow.get_mut(&key) {
                            previous.bbox = union(previous.bbox, object.bbox);
                        } else if overflow.len() < overflow_budget {
                            overflow.insert(key, (**object).clone());
                        }
                    }
                }
            }
        }
        let static_motion = Motion::default();
        let static_reveal = Reveal::default();
        for object in overflow.values() {
            instances.push(instance(
                "",
                object,
                false,
                &static_motion,
                &static_reveal,
                &metadata,
                &classifier,
            )?);
            ids.push(None);
        }
        // Keep the recording's layer ID in the low word for picking and inspectors.
        // The shader indexes its four visibility words using the compact high word.
        let layer_slots: BTreeMap<_, _> = metadata
            .layers
            .values()
            .map(|v| v.0)
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .enumerate()
            .map(|(slot, id)| (id, slot.min(128) as u8))
            .collect();
        for inst in &mut instances {
            let id = inst._pad[0] as u16;
            inst._pad[0] |= u32::from(layer_slots.get(&id).copied().unwrap_or(128)) << 16;
        }
        let mut pick_z = [f32::MAX, f32::MIN];
        let entries = instances
            .iter()
            .enumerate()
            .filter(|(i, _)| ids[*i].is_some())
            .map(|(index, inst)| {
                let a = bounds_at(inst, 0.0);
                let b = inst.rect_dbu.map(|v| v as f32);
                pick_z[0] = pick_z[0].min(inst.z0);
                pick_z[1] = pick_z[1].max(inst.z1);
                rstar::primitives::GeomWithData::new(
                    rstar::primitives::Rectangle::from_corners(
                        [a[0].min(b[0]), a[1].min(b[1])],
                        [a[2].max(b[2]), a[3].max(b[3])],
                    ),
                    index,
                )
            })
            .collect();
        Ok(Self {
            pick_index: rstar::RTree::bulk_load(entries),
            pick_z,
            layer_slots,
            instances: Arc::new(instances),
            active_band,
            ids,
            metadata,
            world,
            simplified,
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
#[derive(PartialEq, Eq)]
enum Priority {
    Physical,
    Animated,
    Background,
}

impl Priority {
    fn of(scene: &Scene, motion: &Motion, reveal: &Reveal, id: &str, object: &Object) -> Self {
        if !(scene.touched.contains(id) || motion.contains(id) || reveal.contains(id)) {
            Self::Background
        } else if matches!(
            object.kind.as_str(),
            "macro" | "wire" | "via" | "pdn" | "route" | "route_patch"
        ) {
            Self::Physical
        } else {
            Self::Animated
        }
    }
}

fn supported(object: &Object) -> bool {
    object.attributes.get("placed").and_then(|v| v.as_bool()) != Some(false)
        && matches!(
            object.kind.as_str(),
            "instance"
                | "macro"
                | "wire"
                | "via"
                | "pdn"
                | "route"
                | "route_patch"
                | "guide"
                | "pin"
                | "access_point"
                | "access_candidate"
        )
}
fn union(a: [i64; 4], b: [i64; 4]) -> [i64; 4] {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}
fn instance(
    id: &str,
    object: &Object,
    touched: bool,
    motion: &Motion,
    reveal: &Reveal,
    meta: &Metadata,
    classifier: &super::cell_style::CellClassifier,
) -> Result<GpuShapeInstance3d> {
    let (mut z0, mut z1, role, layer) = meta.band(object);
    let material = MaterialKind::from_role(role);
    let mut color = if matches!(object.kind.as_str(), "instance" | "macro") {
        let kind = classifier.classify(object);
        (z0, z1) = kind.z_band_3d();
        kind.rgba_3d()
    } else {
        LayerStyle::default_for_metadata(
            layer,
            &object.layer,
            usize::from(layer),
            ColorTheme::Vivid,
        )
        .rgba
    };
    if touched && object.kind == "instance" && classifier.special_kind(object).is_none() {
        color = [237, 179, 198, 255];
    }
    if object.kind == "guide" {
        for (channel, cyan) in color[..3].iter_mut().zip([74.0, 224.0, 245.0]) {
            *channel = (f32::from(*channel) * 0.55 + cyan * 0.45).round() as u8;
        }
        color[3] = 160;
    }
    let mut rect = meta.rect(object.bbox)?;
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
    if matches!(object.kind.as_str(), "instance" | "macro")
        && classifier.special_kind(object).is_some()
    {
        out.flags |= crate::canvas_gpu3d::FLAG_REPLAY_FULL_LAYERS;
    }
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
pub fn rect_array(b: Rect32) -> [f32; 4] {
    [b.lx as f32, b.ly as f32, b.hx as f32, b.hy as f32]
}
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
        let mut metadata = Metadata::open(&fixture.open(), &|| true).unwrap();
        metadata.layers = BTreeMap::from([
            ("M1".into(), (1, LayerRole::Metal { level: 1 }, 1)),
            ("M8".into(), (8, LayerRole::Metal { level: 8 }, 2)),
        ]);
        metadata.stack = chip_display::heuristic_layer_stack(metadata.layers.values().copied());
        let metadata = Arc::new(metadata);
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
            [Some("c-macro".into()), Some("b-wire".into()), None]
        );
        assert_eq!(small.instances[2].rect_dbu, [100, 100, 130, 130]);
        assert_eq!(small.active_band, Some([lo, hi]));
        assert_eq!(small.boundaries[0].0, "die");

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
            origin: [i64::MAX - 100, i64::MIN + 100],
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
        let mut meta = Metadata::open(&fixture.open(), &|| true).unwrap();
        meta.layers = BTreeMap::from([("MET2".into(), (10, LayerRole::Metal { level: 2 }, 9))]);
        meta.stack = chip_display::heuristic_layer_stack(meta.layers.values().copied());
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
    let meta = Metadata {
        stack: chip_display::heuristic_layer_stack(layers.values().copied()),
        layers,
        origin: [0, 0],
        divisor: 1.0,
        units: None,
    };
    assert_eq!(meta.layer("METAL1"), meta.layer("Metal1"));
    assert_eq!(meta.layer("metal1"), meta.layer("7"));
    assert_eq!(meta.layer("METAL1").unwrap().0, 7);
}

#[cfg(test)]
#[test]
fn placed_detail_moves_with_parent_and_respects_pin_budget() {
    use super::macro_io::*;
    use crate::canvas_gpu3d::FLAG_REPLAY_FULL_LAYERS;
    use serde_json::json;
    let fixture = super::data::tests::Fixture::new();
    let record = fixture.open();
    let mut frames = record.manifest.frames.clone();
    for f in &mut frames {
        f.phase = "pre_optimizer_step".into();
    }
    let mut meta = Metadata::open(&record, &|| true).unwrap();
    meta.layers = BTreeMap::from([("M4".into(), (4, LayerRole::Metal { level: 4 }, 4))]);
    meta.stack = chip_display::heuristic_layer_stack(meta.layers.values().copied());
    meta.origin = [0; 2];
    meta.divisor = 1.;
    let meta = Arc::new(meta);
    let mut cat = MacroIoCatalog::default();
    Arc::make_mut(&mut cat.io_masters).insert("PAD".into());
    let before = Scene {
        objects: serde_json::from_value(
            json!({"inst:u":{"kind":"instance","name":"u","master":"PAD","bbox":[0,0,100,50]}}),
        )
        .unwrap(),
        revision: Some(0),
        ..Default::default()
    };
    let mut after = before.clone();
    after.revision = Some(1);
    Arc::make_mut(Arc::make_mut(&mut after.objects).get_mut("inst:u").unwrap()).bbox =
        [20, 5, 120, 55];
    cat.instances.insert(
        "u".into(),
        SpecialInstanceGeometry {
            kind: SpecialKind::IoCell,
            master: "PAD".into(),
            snapshot_bbox: [0, 0, 100, 50],
            snapshot_orient: None,
            shapes: [(false, 10), (true, 4), (true, 8), (true, 6)]
                .into_iter()
                .map(|(is_pin, n)| SpecialDetailShape {
                    layer_id: 4,
                    layer_name: "M4".into(),
                    is_pin,
                    area: n as u64 * 10,
                    rel_bbox: [0, 0, n, 10],
                })
                .collect(),
        },
    );
    let mut motion = Motion::default();
    motion.begin(&before, &after, &frames);
    let build = |budget| {
        Scene3d::build_with_details(
            &after,
            &motion,
            &Reveal::default(),
            meta.clone(),
            budget,
            &cat,
            Default::default(),
            &|| true,
        )
        .unwrap()
    };
    for budget in 0..15 {
        assert!(build(budget).instances.len() <= budget);
    }
    let s = build(7); // Two detail slots: one obstruction and the largest pin.
    assert_eq!(s.ids, vec![Some("inst:u".into()); 3]);
    assert!(s.active_band.is_none());
    for i in s.instances.iter() {
        assert_ne!(i.flags & FLAG_REPLAY_FULL_LAYERS, 0);
        assert_eq!(i.animation, [0., 1., 2., 0.]);
    }
    let obs = &s.instances[1];
    let pin = &s.instances[2];
    assert_eq!([pin._pad[0] & 0xffff, pin._pad[1]], [4, 1]);
    assert!(obs.z1 < pin.z1 && obs.z0 < pin.z0);
    assert_eq!(pin.rect_dbu, [20, 5, 28, 15]);
    assert_eq!(pin.from_rect, [0., 0., 8., 10.]);
}
