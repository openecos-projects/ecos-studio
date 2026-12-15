//! Timeline planning consumes only display assets and layer metadata. A catalog
//! is never a verified snapshot suitable for opening the physical database.
use super::{fingerprint, normalized_relative, shared_fingerprint, within, Recording};
use crate::replay::integrity::{self, Batch};
use anyhow::{ensure, Context, Result};
use chipgeom_reader::{display::DisplayAsset, read_manifest, GeometryManifest};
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

impl Recording {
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
            let mut batch = Batch::default();
            for (path, expected) in &shared.files {
                batch.add(within(root, &root.join(path))?, expected)?;
            }
            batch.verify()?;
            for path in read_manifest(&manifest)?.side_files() {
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
