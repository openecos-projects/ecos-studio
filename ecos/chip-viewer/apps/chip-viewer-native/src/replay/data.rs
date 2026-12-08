use anyhow::{ensure, Context, Result};
use chipgeom_format::replay::{Delta, Manifest, Scene, SharedGeometry, SCHEMA, SCHEMA_V2};
use serde::Deserialize;
use std::path::{Path, PathBuf};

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

pub struct Recording {
    pub manifest: Manifest,
    workspace: PathBuf,
    root: PathBuf,
    pointer: PathBuf,
    validated_pointer: std::cell::Cell<Option<(std::time::SystemTime, u64)>>,
    pub scene: Scene,
    pub metadata3d: Option<std::sync::Arc<crate::replay::scene3d::Metadata>>,
    cache: std::cell::RefCell<crate::replay::cache::DeltaCache>,
    verified_geometry: std::cell::RefCell<GeometryVerification>,
    macro_io: std::cell::RefCell<Option<std::sync::Arc<super::macro_io::MacroIoCatalog>>>,
    clock_instances: std::cell::RefCell<Option<std::sync::Arc<std::collections::HashSet<String>>>>,
    shared_scene: std::cell::RefCell<Option<super::shared_scene::Objects>>,
    anchor: std::cell::RefCell<Option<Delta>>,
}

impl Recording {
    pub fn current_pointer(&self) -> &Path {
        &self.pointer
    }

    pub fn asset(&self, path: &str) -> Result<PathBuf> {
        self.verify_asset(Path::new(path))
    }

    fn verify_asset(&self, path: &Path) -> Result<PathBuf> {
        let relative = normalized_relative(path)?;
        let resolved = within(&self.root, &self.root.join(&relative))?;
        if let Some(expected) = self.fingerprint(&relative) {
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
            for side in chipgeom_reader::read_manifest(&manifest)?.side_files() {
                self.verify_asset(side.strip_prefix(&self.root)?)?;
            }
        }
        Ok(manifest)
    }

    pub fn delta(&self, index: usize) -> Result<Delta> {
        let mut delta = self.raw_delta(index)?;
        if let Some(base) = delta.base_checkpoint {
            ensure!(
                self.manifest.schema == SCHEMA_V2 && base == 0 && index > 0 && delta.checkpoint,
                "Invalid Replay checkpoint base"
            );
            ensure!(
                delta.translate.is_empty(),
                "Referenced checkpoint contains translations"
            );
            let mut baseline = self.raw_delta(base)?;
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
        Ok(delta)
    }

    fn raw_delta(&self, index: usize) -> Result<Delta> {
        if index == 0 {
            if let Some(delta) = self.anchor.borrow().as_ref() {
                return Ok(delta.clone());
            }
        }
        if let Some(delta) = self.cache.borrow_mut().get(index) {
            return Ok(delta);
        }
        let frame = self
            .manifest
            .frames
            .get(index)
            .context("Missing Replay frame")?;
        let path = self.asset(&frame.path)?;
        let delta: Delta = match frame.encoding.as_deref().unwrap_or("json") {
            "json" | "json+base" => read(&path)?,
            "gzip+json" | "gzip+json+base" => {
                use std::io::Read;
                let decoder = flate2::read::GzDecoder::new(std::fs::File::open(&path)?);
                let mut data = Vec::new();
                decoder.take(256 * 1024 * 1024 + 1).read_to_end(&mut data)?;
                ensure!(
                    data.len() <= 256 * 1024 * 1024,
                    "Decoded Replay frame exceeds 256 MiB"
                );
                serde_json::from_slice(&data)?
            }
            _ => anyhow::bail!("Unsupported Replay frame encoding"),
        };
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
        Ok(delta)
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
            let root = self.shared_geometry_root()?;
            let manifest = within(root, &root.join(&shared.manifest))?;
            ensure!(
                shared.files.contains_key(&shared.manifest),
                "Unindexed geometry manifest"
            );
            for (path, expected) in &shared.files {
                let path = within(root, &root.join(path))?;
                crate::replay::integrity::verify(&path, expected)?;
            }
            for path in chipgeom_reader::read_manifest(&manifest)?.side_files() {
                shared_fingerprint(root, path, shared)?;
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

    fn shared_geometry_root(&self) -> Result<&Path> {
        let root = self
            .root
            .ancestors()
            .nth(3)
            .context("Missing step geometry directory")?;
        ensure!(
            root.starts_with(&self.workspace) && root.ends_with("output/geometry"),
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
        self.check_current()?;
        let root = self.shared_geometry_root()?;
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
        chipgeom_reader::read_clock_tree(&manifest)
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
            *self.shared_scene.borrow_mut() = Some(super::shared_scene::hydrate(&db)?);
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
        let database = chipgeom_reader::GeometrySnapshot::open(manifest_path)?;
        Ok(database.clock_tree()?.cloned())
    }

    fn clock_tree_path(&self) -> Result<Option<PathBuf>> {
        if let Some(path) = &self.manifest.frozen_clock_tree {
            self.verify_folder(
                std::path::Path::new(path)
                    .parent()
                    .context("Missing tree folder")?,
            )?;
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
        let manifest: Manifest = read(&path)?;
        ensure!(
            (manifest.schema == SCHEMA || manifest.schema == SCHEMA_V2)
                && (manifest.status == "complete"
                    || (manifest.status == "diagnostic_only"
                        && manifest.diagnostic_only
                        && manifest.flow_state.as_deref() == Some("Incomplete"))),
            "Replay attempt is incomplete or unsupported"
        );
        ensure!(!manifest.frames.is_empty(), "Empty Replay attempt");
        let mut elapsed = 0;
        for (i, frame) in manifest.frames.iter().enumerate() {
            ensure!(
                frame.sequence == i && frame.elapsed_ns >= elapsed,
                "Invalid Replay ordering"
            );
            ensure!(
                i != 0 || frame.checkpoint,
                "Replay must start at a checkpoint"
            );
            elapsed = frame.elapsed_ns;
        }
        ensure!(
            elapsed <= manifest.duration_ns
                && manifest.frames.last().is_some_and(|f| {
                    matches!(
                        f.state_domain.as_str(),
                        "native_committed" | "analysis_complete"
                    )
                }),
            "Missing committed or analysis result"
        );
        let pointer = root
            .parent()
            .and_then(Path::parent)
            .context("Invalid attempt path")?
            .join("manifest.json");
        let pointer = within(&canonical_workspace, &pointer)?;
        let result = Self {
            manifest,
            workspace: canonical_workspace,
            root,
            pointer,
            scene: Scene::default(),
            metadata3d: None,
            cache: Default::default(),
            verified_geometry: Default::default(),
            macro_io: Default::default(),
            clock_instances: Default::default(),
            validated_pointer: Default::default(),
            shared_scene: Default::default(),
            anchor: Default::default(),
        };
        result.check_current()?;
        let pointer: serde_json::Value = read(&result.pointer)?;
        if let Some(digest) = pointer["manifest_sha256"].as_str() {
            crate::replay::integrity::verify(
                &path,
                &chipgeom_format::replay::Fingerprint {
                    size: path.metadata()?.len(),
                    sha256: digest.into(),
                },
            )?;
        }
        Ok(result)
    }

    pub fn check_current(&self) -> Result<()> {
        let metadata = self.pointer.metadata()?;
        let stamp = metadata.modified().ok().map(|t| (t, metadata.len()));
        if stamp.is_some() && self.validated_pointer.get() == stamp {
            return Ok(());
        }
        let pointer: serde_json::Value = read(&self.pointer)?;
        ensure!(
            pointer["status"] == self.manifest.status
                && pointer["attempt_id"] == self.manifest.attempt_id,
            "Replay invalidated by a rerun. Reopen after completion."
        );
        self.validated_pointer.set(stamp);
        Ok(())
    }

    /// Restore by identity, including distinct samples with equal timestamps.
    #[cfg(test)]
    pub fn seek_frame(&mut self, target: usize) -> Result<()> {
        self.seek_frame_if(target, || true)
    }

    pub(super) fn scene_delta(&self, index: usize) -> Result<Delta> {
        let mut delta = self.delta(index)?;
        if delta.checkpoint
            && delta.upsert.is_empty()
            && self.manifest.geometry_detail.as_deref() == Some("shared_geometry")
        {
            if self.shared_scene.borrow().is_none() {
                let path = self
                    .final_geometry_path()?
                    .context("Missing shared geometry")?;
                let objects = super::shared_scene::hydrate(&chip_view_db::ChipViewDb::open(path)?)?;
                *self.shared_scene.borrow_mut() = Some(objects);
            }
            delta.upsert = self
                .shared_scene
                .borrow()
                .as_ref()
                .context("Missing shared scene")?
                .clone();
        }
        Ok(delta)
    }

    pub fn seek_frame_if(&mut self, target: usize, alive: impl Fn() -> bool) -> Result<()> {
        self.check_current()?;
        ensure!(target < self.manifest.frames.len(), "Missing Replay frame");
        if self.scene.revision == Some(target) {
            return Ok(());
        }
        let checkpoint = (0..=target)
            .rev()
            .find(|&i| self.manifest.frames[i].checkpoint)
            .context("Missing checkpoint")?;
        let (start, mut next) = if self
            .scene
            .revision
            .is_some_and(|r| r < target && r >= checkpoint)
        {
            (self.scene.revision.unwrap() + 1, self.scene.clone())
        } else {
            (checkpoint, Scene::default())
        };
        for i in start..=target {
            ensure!(alive(), "Seek superseded");
            next.apply(self.scene_delta(i)?)
                .map_err(anyhow::Error::msg)?;
        }
        self.scene = next;
        Ok(())
    }
}

fn normalized_relative(path: &Path) -> Result<PathBuf> {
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
