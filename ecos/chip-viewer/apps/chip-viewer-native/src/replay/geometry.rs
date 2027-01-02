//! Verify physical Replay bundles independently of the lighter timeline catalog.
use super::{
    fingerprint, normalized_relative, shared_fingerprint, within, GeometryVerification,
    LargeFramePolicy, Objects, Recording, SamplingSummary,
};
use crate::replay::integrity::{self, Batch};
use crate::replay::shared_scene;
use anyhow::{ensure, Context, Result};
use chip_view_db::{ChipViewDb, SnapshotStats};
use chipgeom_format::replay::{Frame, Manifest, SharedGeometry};
use chipgeom_format::OwnerType;
use chipgeom_reader::{display::DisplayAsset, read_manifest, GeometryManifest};
use std::cell::RefCell;
use std::path::{Path, PathBuf};

pub(in crate::replay) struct CatalogGeometry {
    pub path: PathBuf,
    pub assets: Vec<(PathBuf, DisplayAsset)>,
    pub drc: Option<PathBuf>,
    pub layers: Option<PathBuf>,
}

impl CatalogGeometry {
    pub fn routing_layer_count(&self) -> usize {
        crate::replay::layer_focus::layers_from_manifest(&self.path, self.layers.as_deref())
            .map_or(0, |layers| layers.len())
    }

    fn open(snapshot: GeometryManifest) -> Result<Self> {
        let assets = crate::geometry_maps::display_assets(&snapshot)?;
        Ok(Self {
            path: snapshot.path,
            assets,
            drc: snapshot.drc,
            layers: snapshot.layers,
        })
    }
}

pub(super) fn validate_geometry_ref(manifest: &Manifest, frame: &Frame) -> Result<()> {
    ensure!(
        frame.geometry_ref.is_some() == (frame.encoding.as_deref() == Some("json+geometry_ref")),
        "Replay geometry_ref/encoding mismatch"
    );
    let Some(kind) = frame.geometry_ref.as_deref() else {
        return Ok(());
    };
    ensure!(frame.checkpoint, "Replay geometry_ref must be a checkpoint");
    match kind {
        "input" => {
            ensure!(
                frame.sequence == 0,
                "Replay input geometry_ref must be frame zero"
            );
            ensure!(
                manifest.input_geometry.is_some(),
                "Missing Replay input_geometry"
            );
        }
        "final" => ensure!(
            manifest.shared_geometry.is_some() || manifest.final_geometry.is_some(),
            "Missing Replay final geometry"
        ),
        _ => anyhow::bail!("Unknown Replay geometry_ref: {kind}"),
    }
    Ok(())
}

fn verify_shared_geometry_bundle(root: &Path, shared: &SharedGeometry) -> Result<PathBuf> {
    let manifest = within(root, &root.join(&shared.manifest))?;
    ensure!(
        shared.files.contains_key(&shared.manifest),
        "Unindexed geometry manifest"
    );
    let mut batch = Batch::default();
    for (path, expected) in &shared.files {
        batch.add(within(root, &root.join(path))?, expected)?;
    }
    batch.verify()?;
    for path in read_manifest(&manifest)?.side_files() {
        shared_fingerprint(root, path, shared)?;
    }
    Ok(manifest)
}

pub(super) fn replay_object_count(stats: &SnapshotStats) -> usize {
    // Pin rectangles contribute to instance attributes, not separate Replay objects.
    let count = |kind: OwnerType| {
        stats
            .owner_type_counts
            .get(&(kind as u8))
            .copied()
            .unwrap_or(0)
    };
    stats.shape_count - count(OwnerType::InstancePinPortShape) - count(OwnerType::Obs)
}

impl Recording {
    fn open_geometry_ref(&self, kind: &str) -> Result<ChipViewDb> {
        let path = match kind {
            "input" => self.input_geometry_path()?,
            "final" => self
                .final_geometry_path()?
                .context("Missing shared geometry")?,
            _ => anyhow::bail!("Unknown Replay geometry_ref: {kind}"),
        };
        ChipViewDb::open(path)
    }

    fn ensure_policy(
        &self,
        current: Option<&str>,
        mut snapshot_count: impl FnMut(&str) -> Result<usize>,
    ) -> Result<LargeFramePolicy> {
        if let Some(policy) = self.policy.get() {
            return Ok(*policy);
        }
        // Count the current anchor last so only one spatial index needs to be live.
        let kinds = if current == Some("input") {
            ["final", "input"]
        } else {
            ["input", "final"]
        };
        let mut max_count = None;
        for kind in kinds {
            if self
                .manifest
                .frames
                .iter()
                .any(|f| f.geometry_ref.as_deref() == Some(kind) && f.object_count.is_none())
            {
                max_count = max_count.max(Some(snapshot_count(kind)?));
            }
        }
        Ok(*self.policy.get_or_init(|| {
            let policy = LargeFramePolicy::for_manifest(&self.root, &self.manifest);
            match max_count {
                Some(count) => policy.merge(LargeFramePolicy::for_object_count(count)),
                None => policy,
            }
        }))
    }

    pub(super) fn prepare_policy(
        &self,
        reference: Option<&str>,
    ) -> Result<(LargeFramePolicy, Option<Box<ChipViewDb>>)> {
        // Reuse the verified database only for this decode, after envelope validation.
        let mut prepared = None;
        let policy = self.ensure_policy(reference, |kind| {
            let db = self.open_geometry_ref(kind)?;
            let count = replay_object_count(&db.stats());
            if reference == Some(kind) {
                prepared = Some(Box::new(db));
            }
            Ok(count)
        })?;
        Ok((policy, prepared))
    }

    pub(super) fn shared_geometry_root(&self) -> Result<&Path> {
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

    fn verified_bundle(
        &self,
        root: &Path,
        shared: &SharedGeometry,
        cache: &RefCell<GeometryVerification>,
    ) -> Result<PathBuf> {
        self.check_current()?;
        if let Some(path) = &cache.borrow().manifest {
            return Ok(path.clone());
        }
        let manifest = verify_shared_geometry_bundle(root, shared)?;
        let mut cache = cache.borrow_mut();
        if cache.scopes > 0 {
            cache.manifest = Some(manifest.clone());
        }
        Ok(manifest)
    }

    pub(super) fn input_geometry_path(&self) -> Result<PathBuf> {
        let shared = self
            .manifest
            .input_geometry
            .as_ref()
            .context("Missing Replay input_geometry")?;
        let root = within(&self.root, &self.root.join("input_geometry"))?;
        self.verified_bundle(&root, shared, &self.verified_input_geometry)
    }

    pub(super) fn hydrate_shared(&self, db: &ChipViewDb, alive: &impl Fn() -> bool) -> Result<()> {
        // A macro catalog can hydrate the final anchor before the first seek.
        let policy = self.ensure_policy(Some("final"), |kind| {
            if kind == "final" {
                Ok(replay_object_count(&db.stats()))
            } else {
                Ok(replay_object_count(&self.open_geometry_ref(kind)?.stats()))
            }
        })?;
        let legacy_shared = self.manifest.geometry_detail.as_deref() == Some("shared_geometry")
            && !self
                .manifest
                .frames
                .iter()
                .any(|f| f.geometry_ref.is_some());
        let (objects, sampling) = if legacy_shared {
            let policy = policy.merge(LargeFramePolicy::for_shared_shapes(db.stats().shape_count));
            shared_scene::hydrate_with_policy(db, &policy, alive)?
        } else {
            shared_scene::hydrate_physical(db, &policy, alive)?
        };
        *self.shared_scene.borrow_mut() = Some(objects);
        self.shared_sampling.set(sampling);
        Ok(())
    }

    pub(super) fn hydrate_geometry_ref(
        &self,
        kind: &str,
        prepared: Option<Box<ChipViewDb>>,
        policy: &LargeFramePolicy,
        alive: &impl Fn() -> bool,
    ) -> Result<(Objects, SamplingSummary)> {
        let open = || prepared.map_or_else(|| self.open_geometry_ref(kind), |db| Ok(*db));
        match kind {
            "input" => {
                if let Some(objects) = self.input_scene.borrow().as_ref() {
                    return Ok((objects.clone(), self.input_sampling.get()));
                }
                let (objects, sampling) = shared_scene::hydrate_physical(&open()?, policy, alive)?;
                *self.input_scene.borrow_mut() = Some(objects.clone());
                self.input_sampling.set(sampling);
                Ok((objects, sampling))
            }
            "final" => {
                if self.shared_scene.borrow().is_none() {
                    self.hydrate_shared(&open()?, alive)?;
                }
                let objects = self
                    .shared_scene
                    .borrow()
                    .as_ref()
                    .context("Missing shared scene")?
                    .clone();
                Ok((objects, self.shared_sampling.get()))
            }
            _ => anyhow::bail!("Unknown Replay geometry_ref: {kind}"),
        }
    }

    pub(in crate::replay) fn full_catalog_geometry(&self) -> Result<Option<CatalogGeometry>> {
        self.final_geometry_path()?
            .map(|path| CatalogGeometry::open(read_manifest(&path)?))
            .transpose()
    }

    pub(in crate::replay) fn catalog_geometry(&self) -> Result<Option<CatalogGeometry>> {
        let Some(shared) = &self.manifest.shared_geometry else {
            // Older captures can store additional files anywhere in the frozen
            // folder. Retain the full folder check for those recordings.
            return self.full_catalog_geometry();
        };
        self.check_current()?;
        let root = self.shared_geometry_root()?;
        let path = within(root, &root.join(&shared.manifest))?;
        let expected = shared
            .files
            .get(&shared.manifest)
            .context("Unindexed geometry manifest")?;
        integrity::verify(&path, expected)?;
        let snapshot = read_manifest(&path)?;

        // Check containment, indexing, type and size even for deferred files.
        // No content from those files is consumed until final_geometry_path.
        for (relative, fp) in &shared.files {
            let file = within(root, &root.join(relative))?;
            let metadata = file.metadata()?;
            ensure!(metadata.is_file(), "Replay asset must be a regular file");
            ensure!(
                metadata.len() == fp.size,
                "Replay asset size mismatch: {}",
                file.display()
            );
        }
        for side in snapshot.side_files() {
            shared_fingerprint(root, side, shared)?;
        }
        let mut batch = Batch::default();
        for side in snapshot
            .display
            .iter()
            .chain(&snapshot.drc)
            .chain(&snapshot.layers)
        {
            let (file, fp) = shared_fingerprint(root, side, shared)?;
            batch.add(file, fp)?;
        }
        batch.verify()?;
        CatalogGeometry::open(snapshot).map(Some)
    }

    pub fn final_geometry_path(&self) -> Result<Option<PathBuf>> {
        if let Some(shared) = &self.manifest.shared_geometry {
            return self
                .verified_bundle(
                    self.shared_geometry_root()?,
                    shared,
                    &self.verified_geometry,
                )
                .map(Some);
        }
        self.manifest
            .final_geometry
            .as_deref()
            .map(|path| self.verify_geometry(path))
            .transpose()
    }

    pub(super) fn verify_geometry(&self, path: &str) -> Result<PathBuf> {
        let folder = normalized_relative(
            Path::new(path)
                .parent()
                .context("Missing geometry folder")?,
        )?;
        let manifest = self.asset(path)?;
        if self.manifest.files.is_empty() {
            return Ok(manifest);
        }
        let relative = normalized_relative(Path::new(path))?;
        let verified =
            fingerprint(&self.manifest, &relative).context("Unindexed geometry manifest")?;
        let mut batch = Batch::default();
        for (entry, expected) in &self.manifest.files {
            let entry = normalized_relative(Path::new(entry))?;
            if entry == relative {
                ensure!(
                    expected.size == verified.size && expected.sha256 == verified.sha256,
                    "Conflicting Replay asset fingerprints"
                );
            } else if entry.starts_with(&folder) {
                batch.add(within(&self.root, &self.root.join(entry))?, expected)?;
            }
        }
        // A side file may be outside the indexed folder when the manifest
        // itself is a symlink. Check every reference, deduplicating only after
        // resolving it against the attempt root and finding its fingerprint.
        for side in read_manifest(&manifest)?.side_files() {
            let entry = normalized_relative(side.strip_prefix(&self.root)?)?;
            let expected = fingerprint(&self.manifest, &entry)
                .with_context(|| format!("Unindexed Replay asset: {}", entry.display()))?;
            batch.add(within(&self.root, side)?, expected)?;
        }
        batch.verify()?;
        Ok(manifest)
    }
}
