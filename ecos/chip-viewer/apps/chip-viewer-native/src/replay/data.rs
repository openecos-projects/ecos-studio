#[path = "geometry.rs"]
mod geometry;
use super::large_frame::{LargeFramePolicy, SamplingSummary};
use anyhow::{ensure, Context, Result};
use chip_display::LayerRole;
use chip_view_backend::clock_topology::{
    decode_clock_tables as decode_native_clock_tables, read_companion_clock_tree,
};
use chip_view_backend::{resolve_design_authority, DesignAuthority};
use chipgeom_format::replay::{Delta, Manifest, Scene, SharedGeometry, SCHEMA, SCHEMA_V2};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Deserialize)]
pub struct Step {
    pub name: String,
    pub seconds: f64,
    pub manifest: Option<PathBuf>,
    pub reason: String,
    pub metrics: Vec<serde_json::Value>,
    #[serde(default)]
    pub nodes: Vec<Node>,
}

#[derive(Deserialize)]
pub struct Node {
    pub seconds: f64,
    pub label: String,
    #[serde(default)]
    pub sequence: Option<usize>,
}

#[derive(Deserialize)]
pub struct Catalog {
    pub schema: String,
    pub workspace: PathBuf,
    pub steps: Vec<Step>,
}

pub fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    use std::io::Read;

    const LIMIT: u64 = 256 * 1024 * 1024;
    ensure!(
        path.metadata()?.is_file(),
        "Replay input must be a regular file"
    );
    let stream = std::fs::File::open(path)?;
    let metadata = stream.metadata()?;
    ensure!(metadata.is_file(), "Replay input must be a regular file");
    ensure!(metadata.len() <= LIMIT, "Replay file exceeds 256 MiB");
    let mut bytes = Vec::new();
    stream.take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= LIMIT, "Replay file exceeds 256 MiB");
    Ok(serde_json::from_slice(&bytes)?)
}

pub fn within(root: &Path, path: &Path) -> Result<PathBuf> {
    let resolved = path.canonicalize()?;
    ensure!(
        resolved.starts_with(root.canonicalize()?),
        "Replay path escapes its root"
    );
    Ok(resolved)
}

pub(crate) fn is_native_snapshot(path: &Path) -> Result<bool> {
    if path
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("edb"))
    {
        return Ok(true);
    }
    let path = path.to_str().context("Replay snapshot path is not UTF-8")?;
    Ok(chip_view_backend::is_replay_bundle(path)?)
}

fn read_snapshot_clock_tree(path: &Path) -> Result<Option<chipgeom_reader::ClockTreeSnapshot>> {
    if !is_v3_bundle(path)? {
        return Ok(None);
    }
    let path = path
        .to_str()
        .context("Replay clock source path is not UTF-8")?;
    decode_native_clock_tables(chip_view_backend::read_replay_clock_tables(path)?)
}

pub(super) fn is_v3_bundle(path: &Path) -> Result<bool> {
    let path = path.to_str().context("Replay snapshot path is not UTF-8")?;
    Ok(chip_view_backend::is_replay_bundle(path)?)
}

fn native_authority(path: &Path) -> Result<DesignAuthority> {
    resolve_design_authority(path)?
        .filter(|source| source.companion.is_none())
        .map(|source| source.authority)
        .context("Missing native Replay design")
}

#[derive(Default)]
struct GeometryVerification {
    scopes: usize,
    manifest: Option<PathBuf>,
}

#[must_use]
pub(super) struct GeometryVerificationGuard<'a>(&'a std::cell::RefCell<GeometryVerification>);

impl Drop for GeometryVerificationGuard<'_> {
    fn drop(&mut self) {
        let mut cache = self.0.borrow_mut();
        cache.scopes -= 1;
        cache.manifest = None;
    }
}

pub(super) struct FrozenLayout {
    pub units: Option<u32>,
    pub die: Option<[i64; 4]>,
    pub layers: BTreeMap<String, (u16, LayerRole, u32)>,
}

pub struct Recording {
    policy: LargeFramePolicy,
    frame_sampling: std::cell::RefCell<std::collections::HashMap<usize, SamplingSummary>>,
    shared_sampling: std::cell::Cell<SamplingSummary>,
    scene_sampling: SamplingSummary,
    pub manifest: Manifest,
    workspace: PathBuf,
    root: PathBuf,
    pointer: PathBuf,
    manifest_path: PathBuf,
    pub(super) publication: chip_view_backend::replay_frames::ReplayPublication,
    pub scene: Scene,
    frame_state: std::cell::RefCell<chip_view_backend::replay_frames::ReplayFrameState>,
    frame_catalog: std::sync::Arc<chip_view_backend::replay_frames::ReplayFrameCatalog>,
    pub metadata3d: Option<std::sync::Arc<crate::replay::scene3d::Metadata>>,
    frozen_layout: std::cell::RefCell<Option<(PathBuf, Arc<FrozenLayout>)>>,
    cache: std::cell::RefCell<chip_view_backend::replay_frames::DeltaCache>,
    verified_geometry: std::cell::RefCell<GeometryVerification>,
    macro_io: std::cell::RefCell<Option<std::sync::Arc<super::macro_io::MacroIoCatalog>>>,
    clock_instances: std::cell::RefCell<Option<std::sync::Arc<std::collections::HashSet<String>>>>,
    shared_scene: std::cell::RefCell<Option<super::shared_scene::Objects>>,
    native_snapshot:
        std::cell::RefCell<Option<(PathBuf, std::sync::Arc<chip_view_backend::BackendSession>)>>,
    legacy_snapshot: std::cell::RefCell<
        Option<(
            PathBuf,
            std::sync::Arc<chip_view_backend::LegacyReplaySession>,
        )>,
    >,
    anchor: std::cell::RefCell<Option<Delta>>,
}

impl Recording {
    /// Counts describe decoded upserts contributing to this revision. Repeated seeks
    /// reuse the raw summaries, so resolving an anchor never double-counts it.
    pub fn sampling_summary(&self) -> SamplingSummary {
        self.scene
            .revision
            .map(|_| self.scene_sampling)
            .unwrap_or_default()
    }

    pub(super) fn set_scene(&mut self, scene: Scene, sampling: SamplingSummary) {
        self.scene = scene;
        self.scene_sampling = sampling;
    }

    fn hydrate_shared(
        &self,
        db: &chip_view_db::ChipViewDb,
        alive: &impl Fn() -> bool,
    ) -> Result<()> {
        let policy = self.policy.with_shared_shapes(db.snapshot().shapes().len());
        let (objects, sampling) = super::shared_scene::hydrate_with_policy(db, &policy, alive)?;
        *self.shared_scene.borrow_mut() = Some(objects);
        self.shared_sampling.set(sampling);
        Ok(())
    }

    pub fn current_pointer(&self) -> &Path {
        &self.pointer
    }

    pub(super) fn require_source(&self, attempt: &str) -> Result<()> {
        ensure!(
            self.manifest.attempt_id == attempt,
            "Replay attempt changed"
        );
        Ok(())
    }

    pub(super) fn require_publication(
        &self,
        expected: Option<chip_view_backend::replay_frames::ReplayPublication>,
    ) -> Result<()> {
        ensure!(
            expected.is_none_or(|publication| publication == self.publication),
            "Replay invalidated by a rerun. Reopen after completion."
        );
        Ok(())
    }

    pub(super) fn for_display(&self) -> Self {
        Self {
            manifest: self.manifest.clone(),
            workspace: self.workspace.clone(),
            root: self.root.clone(),
            pointer: self.pointer.clone(),
            manifest_path: self.manifest_path.clone(),
            publication: self.publication,
            scene: Scene::default(),
            frame_state: Default::default(),
            frame_catalog: self.frame_catalog.clone(),
            metadata3d: self.metadata3d.clone(),
            frozen_layout: self.frozen_layout.clone(),
            cache: Default::default(),
            verified_geometry: Default::default(),
            shared_scene: self.shared_scene.clone(),
            native_snapshot: self.native_snapshot.clone(),
            legacy_snapshot: self.legacy_snapshot.clone(),
            anchor: self.anchor.clone(),
        }
    }

    pub fn asset(&self, path: &str) -> Result<PathBuf> {
        self.verify_asset(Path::new(path))
    }

    fn verify_asset(&self, path: &Path) -> Result<PathBuf> {
        let relative = normalized_relative(path)?;
        let resolved = within(&self.root, &self.root.join(&relative))?;
        if let Some(expected) = fingerprint(&self.manifest, &relative) {
            crate::replay::integrity::verify(&resolved, expected)?;
        } else {
            ensure!(
                self.manifest.files.is_empty(),
                "Unindexed Replay asset: {}",
                relative.display()
            );
        }
        Ok(resolved)
    }

    fn fingerprint(&self, relative: &Path) -> Option<&chipgeom_format::replay::Fingerprint> {
        let files = &self.manifest.files;
        let key = relative.to_str()?.replace(std::path::MAIN_SEPARATOR, "/");
        files.get(&key).or_else(|| {
            files.iter().find_map(|(indexed, expected)| {
                (normalized_relative(Path::new(indexed)).ok().as_deref() == Some(relative))
                    .then_some(expected)
            })
        })
    }

    fn verify_folder(&self, folder: &Path) -> Result<()> {
        let folder = normalized_relative(folder)?;
        for (path, expected) in &self.manifest.files {
            let path = normalized_relative(Path::new(path))?;
            if path.starts_with(&folder) {
                let resolved = within(&self.root, &self.root.join(path))?;
                crate::replay::integrity::verify(&resolved, expected)?;
            }
        }
        Ok(())
    }

    fn verify_geometry(&self, path: &str) -> Result<PathBuf> {
        let manifest = self.asset(path)?;
        if !self.manifest.files.is_empty() {
            if is_native_snapshot(&manifest)? {
                if let DesignAuthority::Domains([tech, library, _]) = native_authority(&manifest)? {
                    for dependency in [tech, library] {
                        self.verify_asset(dependency.strip_prefix(&self.root)?)?;
                    }
                }
                let sidecar = manifest.with_file_name(chipgeom_reader::DISPLAY_MANIFEST);
                if sidecar.symlink_metadata().is_ok() {
                    self.verify_asset(sidecar.strip_prefix(&self.root)?)?;
                }
                if let Some(display) = chipgeom_reader::read_display_manifest(&manifest)? {
                    for side in &display.paths {
                        self.verify_asset(side.strip_prefix(&self.root)?)?;
                    }
                }
            } else {
                for side in chipgeom_reader::read_manifest(&manifest)?.side_files() {
                    self.verify_asset(side.strip_prefix(&self.root)?)?;
                }
            }
        }
        Ok(manifest)
    }

    fn resolved_delta(&self, index: usize) -> Result<(Delta, SamplingSummary)> {
        let (mut delta, mut sampling) = self.raw_delta(index)?;
        if let Some(base) = delta.base_checkpoint {
            ensure!(
                matches!(self.manifest.schema.as_str(), SCHEMA_V2 | SCHEMA_V3)
                    && base == 0
                    && index > 0
                    && delta.checkpoint,
                "Invalid Replay checkpoint base"
            );
            ensure!(
                delta.translate.is_empty(),
                "Referenced checkpoint contains translations"
            );
            let (mut baseline, base_sampling) = self.raw_delta(base)?;
            sampling.merge(base_sampling);
            ensure!(
                baseline.checkpoint && baseline.base_checkpoint.is_none(),
                "Invalid Replay anchor"
            );
            let objects = std::sync::Arc::make_mut(&mut baseline.upsert);
            for id in &delta.remove {
                objects.remove(id);
            }
            objects.extend(std::sync::Arc::unwrap_or_clone(delta.upsert));
            delta.upsert = baseline.upsert;
            delta.remove.clear();
            delta.base_checkpoint = None;
        }
        Ok((delta, sampling))
    }

    fn raw_delta(&self, index: usize) -> Result<(Delta, SamplingSummary)> {
        if index == 0 {
            if let Some(delta) = self.anchor.borrow().as_ref() {
                return Ok((delta.clone(), self.frame_sampling.borrow()[&index]));
            }
        }
        if let Some(delta) = self.cache.borrow_mut().get(index) {
            return Ok((delta, self.frame_sampling.borrow()[&index]));
        }
        let frame = self
            .manifest
            .frames
            .get(index)
            .context("Missing Replay frame")?;
        let path = self.asset(&frame.path)?;
        let gzip = match frame.encoding.as_deref().unwrap_or("json") {
            "json" | "json+base" => false,
            "gzip+json" | "gzip+json+base" => true,
            _ => anyhow::bail!("Unsupported Replay frame encoding"),
        };
        let bytes = chip_view_backend::replay_frames::read_replay_frame_bytes(
            path.as_os_str().as_encoded_bytes(),
            gzip,
        )
        .with_context(|| format!("Read Replay frame {}", path.display()))?;
        let delta: Delta = serde_json::from_slice(bytes.as_slice())?;
        ensure!(
            delta.sequence == index && delta.checkpoint == frame.checkpoint,
            "Frame identity mismatch"
        );
        ensure!(
            delta.base_checkpoint.is_some()
                == frame
                    .encoding
                    .as_deref()
                    .is_some_and(|e| e.ends_with("+base")),
            "Checkpoint base/encoding mismatch"
        );
        self.frame_sampling.borrow_mut().insert(index, sampling);
        if index == 0
            && self
                .manifest
                .frames
                .iter()
                .any(|f| f.encoding.as_deref().is_some_and(|e| e.ends_with("+base")))
        {
            // One shared immutable anchor, not a historical scene cache. Current
            // scenes share its unchanged objects; dynamic cache remains bounded.
            *self.anchor.borrow_mut() = Some(delta.clone());
        } else {
            self.cache.borrow_mut().insert(index, &delta);
        }
        Ok((delta, sampling))
    }

    /// Reuse one full shared-geometry verification during a replay load.
    pub(super) fn cache_verified_geometry(&self) -> GeometryVerificationGuard<'_> {
        let mut cache = self.verified_geometry.borrow_mut();
        cache.scopes += 1;
        cache.manifest = None;
        GeometryVerificationGuard(&self.verified_geometry)
    }

    pub fn final_geometry_path(&self) -> Result<Option<PathBuf>> {
        if let Some(shared) = &self.manifest.shared_geometry {
            self.check_current()?;
            if let Some(path) = &self.verified_geometry.borrow().manifest {
                return Ok(Some(path.clone()));
            }
            let root = self.shared_geometry_root(shared)?;
            let relative = normalized_relative(Path::new(&shared.manifest))?;
            let manifest = within(root, &root.join(relative))?;
            ensure!(
                shared.files.contains_key(&shared.manifest),
                "Unindexed geometry manifest"
            );
            for (path, expected) in &shared.files {
                let relative = normalized_relative(Path::new(path))?;
                let path = within(root, &root.join(relative))?;
                crate::replay::integrity::verify(&path, expected)?;
            }
            if is_native_snapshot(&manifest)? {
                if let DesignAuthority::Domains([tech, library, _]) = native_authority(&manifest)? {
                    for dependency in [tech, library] {
                        shared_fingerprint(root, &dependency, shared)?;
                    }
                }
                let sidecar = manifest.with_file_name(chipgeom_reader::DISPLAY_MANIFEST);
                if sidecar.symlink_metadata().is_ok() {
                    shared_fingerprint(root, &sidecar, shared)?;
                }
                if let Some(display) = chipgeom_reader::read_display_manifest(&manifest)? {
                    for path in &display.paths {
                        shared_fingerprint(root, path, shared)?;
                    }
                }
            } else {
                for path in chipgeom_reader::read_manifest(&manifest)?.side_files() {
                    shared_fingerprint(root, path, shared)?;
                }
            }
            let mut cache = self.verified_geometry.borrow_mut();
            if cache.scopes > 0 {
                cache.manifest = Some(manifest.clone());
            }
            return Ok(Some(manifest));
        }
        self.manifest
            .final_geometry
            .as_ref()
            .map(|path| {
                let folder = Path::new(path)
                    .parent()
                    .context("Missing geometry folder")?;
                self.verify_folder(folder)?;
                self.verify_geometry(path)
            })
            .transpose()
    }

    pub(super) fn frozen_layout(&self) -> Result<Option<Arc<FrozenLayout>>> {
        let Some(path) = self.final_geometry_path()? else {
            return Ok(None);
        };
        let mut cache = self.frozen_layout.borrow_mut();
        if let Some((cached_path, layout)) = cache.as_ref() {
            if *cached_path == path {
                return Ok(Some(layout.clone()));
            }
        }
        let (dbu, die, layers) = if is_native_snapshot(&path)? {
            let metadata = if is_v3_bundle(&path)? {
                let source = path.to_str().context("Replay snapshot path is not UTF-8")?;
                chip_view_backend::read_replay_layout_metadata(source)?
            } else {
                self.native_snapshot(&path)?.replay_layout_metadata()?
            };
            let bounds = metadata.die;
            let layers = metadata
                .layers
                .into_iter()
                .map(|layer| {
                    let role = LayerRole::from_metadata(&layer.name, &layer.layer_type);
                    Ok((layer.name, (u16::try_from(layer.id)?, role, layer.order)))
                })
                .collect::<Result<_>>()?;
            (
                metadata.dbu_per_micron,
                metadata
                    .has_die
                    .then_some([bounds.ll_x, bounds.ll_y, bounds.ur_x, bounds.ur_y].map(i64::from)),
                layers,
            )
        } else {
            let metadata = self.legacy_snapshot(&path)?.layout_metadata()?;
            let layers = metadata
                .layers
                .into_iter()
                .map(|layer| {
                    let role = LayerRole::from_metadata(&layer.name, &layer.layer_type);
                    (layer.name, (layer.id, role, layer.order))
                })
                .collect();
            (
                metadata.dbu_per_micron,
                metadata.has_die.then_some(metadata.die.map(i64::from)),
                layers,
            )
        };
        let layout = Arc::new(FrozenLayout {
            units: (dbu > 0).then_some(dbu),
            die,
            layers,
        });
        *cache = Some((path, layout.clone()));
        Ok(Some(layout))
    }

    /// The caller supplies the path returned by final_geometry_path so its
    /// attempt and listed file sizes have already been checked for this request.
    pub(super) fn native_snapshot(
        &self,
        path: &Path,
    ) -> Result<std::sync::Arc<chip_view_backend::BackendSession>> {
        let mut cache = self.native_snapshot.borrow_mut();
        if let Some((cached_path, session)) = &*cache {
            if cached_path == path {
                return Ok(session.clone());
            }
        }
        let session = Arc::new(native_authority(path)?.open()?);
        *cache = Some((path.to_path_buf(), session.clone()));
        Ok(session)
    }

    pub(super) fn legacy_snapshot(
        &self,
        path: &Path,
    ) -> Result<std::sync::Arc<chip_view_backend::LegacyReplaySession>> {
        let mut cache = self.legacy_snapshot.borrow_mut();
        if let Some((cached_path, session)) = &*cache {
            if cached_path == path {
                return Ok(session.clone());
            }
        }
        let path_string = path.to_str().context("Replay geometry path is not UTF-8")?;
        let session =
            std::sync::Arc::new(chip_view_backend::LegacyReplaySession::open(path_string)?);
        *cache = Some((path.to_path_buf(), session.clone()));
        Ok(session)
    }

    pub(super) fn timing_resolver(&self, path: &Path) -> Result<crate::timing_route::Resolver> {
        if is_native_snapshot(path)? {
            Ok(crate::timing_route::Resolver::native(
                self.native_snapshot(path)?,
            ))
        } else {
            Ok(crate::timing_route::Resolver::captured(
                self.legacy_snapshot(path)?,
            ))
        }
    }

    fn shared_geometry_root(&self, shared: &SharedGeometry) -> Result<&Path> {
        let output = self.root.ancestors().nth(4);
        let native_source = if Path::new(&shared.manifest)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("edb"))
        {
            true
        } else if let Some(root) =
            output.filter(|root| root.starts_with(&self.workspace) && root.ends_with("output"))
        {
            let candidate = root.join(normalized_relative(Path::new(&shared.manifest))?);
            candidate.is_file() && is_native_snapshot(&within(root, &candidate)?)?
        } else {
            false
        };
        let (depth, suffix) = if native_source {
            (4, "output")
        } else {
            (3, "output/geometry")
        };
        let root = self
            .root
            .ancestors()
            .nth(depth)
            .context("Missing step geometry directory")?;
        ensure!(
            root.starts_with(&self.workspace) && root.ends_with(suffix),
            "Invalid shared geometry root"
        );
        Ok(root)
    }

    fn shared_clock_tree(
        &self,
        shared: &SharedGeometry,
    ) -> Result<Option<chipgeom_reader::ClockTreeSnapshot>> {
        if !shared.clock_tree {
            return Ok(None);
        }
        let root = self.shared_geometry_root(shared)?;
        let source = within(root, &root.join(&shared.manifest))?;
        if is_native_snapshot(&source)? {
            let path = self
                .final_geometry_path()?
                .context("Missing shared geometry")?;
            return read_snapshot_clock_tree(&path);
        }
        self.check_current()?;
        let manifest_path = within(root, &root.join(&shared.manifest))?;
        let expected = shared
            .files
            .get(&shared.manifest)
            .context("Unindexed geometry manifest")?;
        crate::replay::integrity::verify(&manifest_path, expected)?;
        let manifest = chipgeom_reader::read_manifest(&manifest_path)?;
        for path in manifest.clock_tree_side_files() {
            let (path, expected) = shared_fingerprint(root, path, shared)?;
            crate::replay::integrity::verify(&path, expected)?;
        }
        read_companion_clock_tree(&manifest)
    }

    pub fn map_root(&self) -> Result<Option<PathBuf>> {
        self.manifest
            .maps
            .as_ref()
            .map(|path| {
                let folder = normalized_relative(Path::new(path))?;
                let declared = self.root.join(&folder);
                let root = within(&self.root, &declared)?;
                if !self.manifest.files.is_empty() {
                    let mut indexed = std::collections::BTreeSet::new();
                    for (path, expected) in &self.manifest.files {
                        let path = normalized_relative(Path::new(path))?;
                        if path.starts_with(&folder) {
                            let resolved = within(&root, &self.root.join(&path))?;
                            crate::map_data::check_map_file_size(&resolved, expected.size)?;
                            crate::replay::integrity::verify(&resolved, expected)?;
                            indexed.insert(path);
                        }
                    }
                    let mut directories = vec![declared];
                    while let Some(directory) = directories.pop() {
                        for entry in std::fs::read_dir(directory)? {
                            let entry = entry?;
                            let path = entry.path();
                            if entry.file_type()?.is_dir() {
                                directories.push(path);
                            } else {
                                let relative = path.strip_prefix(&self.root)?;
                                ensure!(
                                    indexed.contains(relative),
                                    "Unindexed Replay asset: {}",
                                    relative.display()
                                );
                            }
                        }
                    }
                }
                Ok(root)
            })
            .transpose()
    }

    pub fn clock_driver_instances(&self) -> std::sync::Arc<std::collections::HashSet<String>> {
        self.clock_instances
            .borrow_mut()
            .get_or_insert_with(|| {
                self.clock_tree()
                    .ok()
                    .flatten()
                    .map(|t| super::cell_style::clock_tree_driver_instances(&t))
                    .unwrap_or_default()
                    .into()
            })
            .clone()
    }

    pub fn macro_io_catalog(
        &self,
        alive: &impl Fn() -> bool,
    ) -> Result<Option<std::sync::Arc<super::macro_io::MacroIoCatalog>>> {
        if let Some(cat) = self.macro_io.borrow().as_ref() {
            return Ok(Some(cat.clone()));
        }
        let Some(path) = self.final_geometry_path()? else {
            return Ok(None);
        };
        self.load_macro_io_catalog(&path, alive, true).map(Some)
    }

    pub(super) fn load_macro_io_catalog(
        &self,
        path: &Path,
        alive: &impl Fn() -> bool,
        hydrate_frame: bool,
    ) -> Result<std::sync::Arc<super::macro_io::MacroIoCatalog>> {
        let db = chip_view_db::ChipViewDb::open(path)?;
        if hydrate_frame
            && self.manifest.geometry_detail.as_deref() == Some("shared_geometry")
            && self.shared_scene.borrow().is_none()
        {
            self.hydrate_shared(&db, alive)?;
        }
        let mut orients = std::collections::HashMap::new();
        if self.manifest.geometry_detail.as_deref() == Some("physical_bounds") {
            let masters: std::collections::HashSet<_> = db
                .master_metadata()
                .iter()
                .filter(|m| {
                    super::cell_style::is_macro_master_type(&m.master_type)
                        || super::cell_style::is_io_master_type(&m.master_type)
                })
                .map(|m| m.name.as_str())
                .collect();
            let last = self.manifest.frames.len().checked_sub(1);
            let objects = if masters.is_empty() {
                None
            } else if self.scene.revision == last {
                Some(self.scene.objects.clone())
            } else if let Some(i) = last.filter(|i| self.manifest.frames[*i].checkpoint) {
                Some(self.delta(i)?.upsert)
            } else {
                None
            };
            if let Some(objects) = objects {
                for o in objects
                    .values()
                    .filter(|o| masters.contains(o.master.as_str()))
                {
                    if let Some(orient) = &o.orient {
                        orients.insert(o.name.clone(), super::macro_io::orientation(orient).into());
                    }
                }
            }
        }
        let cat = std::sync::Arc::new(super::macro_io::MacroIoCatalog::from_db(
            &db, &orients, alive,
        )?);
        *self.macro_io.borrow_mut() = Some(cat.clone());
        Ok(cat)
    }

    pub fn clock_tree(&self) -> Result<Option<chipgeom_reader::ClockTreeSnapshot>> {
        if let Some(shared) = &self.manifest.shared_geometry {
            return self.shared_clock_tree(shared);
        }
        let Some(manifest_path) = self.clock_tree_path()? else {
            return Ok(None);
        };
        if is_native_snapshot(&manifest_path)? {
            return read_snapshot_clock_tree(&manifest_path);
        }
        let manifest = chipgeom_reader::read_manifest(&manifest_path)?;
        read_companion_clock_tree(&manifest)
    }

    fn clock_tree_path(&self) -> Result<Option<PathBuf>> {
        if let Some(path) = &self.manifest.frozen_clock_tree {
            return Ok(Some(self.verify_geometry(path)?));
        }
        if self.manifest.results_frozen {
            return Ok(None);
        }
        let manifest_path = if let Some(path) = &self.manifest.clock_tree_manifest {
            within(&self.workspace, &self.workspace.join(path))?
        } else {
            // Older Replay manifests only linked CTS. Other native stage trees
            // can be read from this step's own geometry snapshot if it was
            // written during this exact capture, never from a neighboring step.
            let Some(started) = self
                .manifest
                .capture_started_fs_ns
                .or(self.manifest.started_at_unix_ns)
            else {
                return Ok(None);
            };
            let geometry = self
                .root
                .ancestors()
                .nth(3)
                .context("Missing geometry directory")?;
            let candidate = geometry.join("geometry.manifest");
            if !candidate.exists() {
                return Ok(None);
            }
            let path = within(&self.workspace, &candidate)?;
            let modified = path.metadata()?.modified()?;
            let published = self.root.join("manifest.json").metadata()?.modified()?;
            let stamp = modified.duration_since(std::time::UNIX_EPOCH)?.as_nanos();
            if stamp < u128::from(started) || modified > published {
                return Ok(None);
            }
            path
        };
        Ok(Some(manifest_path))
    }

    pub fn open(workspace: &Path, path: &Path) -> Result<Self> {
        let canonical_workspace = workspace.canonicalize()?;
        let path = within(&canonical_workspace, path)?;
        let root = path
            .parent()
            .context("Missing attempt directory")?
            .to_path_buf();
        let source = path.as_os_str().as_encoded_bytes();
        let publication = chip_view_backend::replay_frames::replay_publication(source)?;
        let bytes = chip_view_backend::replay_frames::read_replay_frame_bytes(source, false)
            .with_context(|| format!("Read Replay attempt {}", path.display()))?;
        let manifest: Manifest = serde_json::from_slice(bytes.as_slice())?;
        ensure!(
            matches!(manifest.schema.as_str(), SCHEMA | SCHEMA_V2 | SCHEMA_V3)
                && (manifest.status == "complete"
                    || (manifest.status == "diagnostic_only"
                        && manifest.diagnostic_only
                        && manifest.flow_state.as_deref() == Some("Incomplete"))),
            "Replay attempt is incomplete or unsupported"
        );
        let frames = manifest
            .frames
            .iter()
            .map(
                |frame| chip_view_backend::replay_frames::ReplayFrameIdentity {
                    sequence: frame.sequence,
                    elapsed_ns: frame.elapsed_ns,
                    checkpoint: frame.checkpoint,
                    committed: matches!(
                        frame.state_domain.as_str(),
                        "native_committed" | "analysis_complete"
                    ),
                },
            )
            .collect::<Vec<_>>();
        let frame_catalog =
            chip_view_backend::replay_frames::open_replay_frames(&frames, manifest.duration_ns)?;
        let pointer = root
            .parent()
            .and_then(Path::parent)
            .context("Invalid attempt path")?
            .join("manifest.json");
        let pointer = within(&canonical_workspace, &pointer)?;
        let result = Self {
            policy: LargeFramePolicy::for_manifest(&root, &manifest),
            frame_sampling: Default::default(),
            shared_sampling: Default::default(),
            scene_sampling: Default::default(),
            manifest,
            workspace: canonical_workspace,
            root,
            pointer,
            manifest_path: path,
            publication,
            scene: Scene::default(),
            frame_state: Default::default(),
            frame_catalog: std::sync::Arc::new(frame_catalog),
            metadata3d: None,
            frozen_layout: Default::default(),
            cache: Default::default(),
            verified_geometry: Default::default(),
            macro_io: Default::default(),
            clock_instances: Default::default(),
            validated_pointer: Default::default(),
            shared_scene: Default::default(),
            native_snapshot: Default::default(),
            legacy_snapshot: Default::default(),
            anchor: Default::default(),
        };
        result.check_current()?;
        Ok(result)
    }

    pub fn check_current(&self) -> Result<()> {
        chip_view_backend::replay_frames::check_replay_attempt(
            self.pointer.as_os_str().as_encoded_bytes(),
            self.manifest_path.as_os_str().as_encoded_bytes(),
            &self.manifest.status,
            &self.manifest.attempt_id,
            &self.publication,
        )?;
        Ok(())
    }

    /// Restore by identity, including distinct samples with equal timestamps.
    #[cfg(test)]
    pub fn seek_frame(&mut self, target: usize) -> Result<()> {
        self.seek_frame_if(target, || true)
    }

    pub(super) fn scene_delta(
        &self,
        index: usize,
        alive: &impl Fn() -> bool,
    ) -> Result<(Delta, SamplingSummary)> {
        let (mut delta, mut sampling) = self.resolved_delta(index)?;
        if delta.checkpoint
            && delta.upsert.is_empty()
            && !sampling.sampled
            && self.manifest.geometry_detail.as_deref() == Some("shared_geometry")
        {
            if self.shared_scene.borrow().is_none() {
                let path = self
                    .final_geometry_path()?
                    .context("Missing shared geometry")?;
                let objects = if is_native_snapshot(&path)? {
                    self.native_snapshot(&path)?.replay_scene_objects()?
                } else {
                    self.legacy_snapshot(&path)?.scene_objects()?
                };
                *self.shared_scene.borrow_mut() = Some(objects);
            }
            delta.upsert = self
                .shared_scene
                .borrow()
                .as_ref()
                .context("Missing shared scene")?
                .clone();
            sampling.merge(self.shared_sampling.get());
        }
        Ok((delta, sampling))
    }

    pub fn seek_frame_if(&mut self, target: usize, alive: impl Fn() -> bool) -> Result<()> {
        let mut state = self.frame_state.borrow_mut();
        self.scene = state
            .restore(
                &self.frame_catalog,
                target,
                chip_view_backend::replay_frames::ReplaySeek {
                    alive: &alive,
                    verify: &|| self.check_current().map_err(|error| format!("{error:#}")),
                    read: &|frame| {
                        self.scene_delta(frame)
                            .map_err(|error| format!("{error:#}"))
                    },
                },
            )?
            .clone();
        Ok(())
    }
}

pub(super) fn fingerprint<'a>(
    manifest: &'a Manifest,
    relative: &Path,
) -> Option<&'a chipgeom_format::replay::Fingerprint> {
    let files = &manifest.files;
    let key = relative.to_str()?.replace(std::path::MAIN_SEPARATOR, "/");
    files.get(&key).or_else(|| {
        files.iter().find_map(|(indexed, expected)| {
            (normalized_relative(Path::new(indexed)).ok().as_deref() == Some(relative))
                .then_some(expected)
        })
    })
}

pub(super) fn normalized_relative(path: &Path) -> Result<PathBuf> {
    use std::path::Component;

    path.components()
        .filter_map(|component| match component {
            Component::CurDir => None,
            Component::Normal(name) => Some(Ok(name)),
            _ => Some(Err(anyhow::anyhow!(
                "Invalid relative Replay path: {}",
                path.display()
            ))),
        })
        .collect()
}

fn shared_fingerprint<'a>(
    root: &Path,
    path: &Path,
    shared: &'a SharedGeometry,
) -> Result<(PathBuf, &'a chipgeom_format::replay::Fingerprint)> {
    let path = within(root, path)?;
    let relative = path
        .strip_prefix(root.canonicalize()?)?
        .to_string_lossy()
        .replace('\\', "/");
    let expected = shared
        .files
        .get(relative.as_str())
        .with_context(|| format!("Unindexed shared geometry side file: {relative}"))?;
    Ok((path, expected))
}

#[cfg(test)]
#[path = "shared_geometry_tests.rs"]
mod shared_geometry_tests;

#[cfg(test)]
#[path = "data_tests.rs"]
pub(crate) mod tests;
