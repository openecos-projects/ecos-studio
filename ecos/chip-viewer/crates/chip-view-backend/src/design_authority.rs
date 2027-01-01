//! Resolve the authoritative ECCDB source shared by native design clients.

use crate::BackendSession;
use anyhow::{Context, Result};
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

const SNAPSHOT_MAGIC: [u8; 8] = *b"ECCDB\x03\0\0";
const DOMAIN_MAGIC: [u8; 8] = *b"IEDAEDB\0";

fn has_edb_extension(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("edb"))
}

fn is_route_checkpoint(path: &Path) -> bool {
    path.file_stem()
        .and_then(|stem| stem.to_str()?.rsplit_once('-'))
        .is_some_and(|(prefix, revision)| {
            prefix.eq_ignore_ascii_case("route-before")
                && !revision.is_empty()
                && revision.bytes().all(|byte| byte.is_ascii_digit())
        })
}

/// Viewer metadata exported beside an independently saved ECCDB design.
pub fn saved_bus_metadata_path(design: &Path) -> PathBuf {
    let mut name = design.as_os_str().to_os_string();
    name.push(".viewer-buses.json");
    name.into()
}

pub fn find_saved_bus_metadata(design: &Path) -> Result<Option<PathBuf>> {
    let path = saved_bus_metadata_path(design);
    match path.symlink_metadata() {
        Ok(metadata) if metadata.is_file() => Ok(Some(path)),
        Ok(_) => anyhow::bail!(
            "Saved Bus metadata is not a regular file: {}",
            path.display()
        ),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => {
            Err(error).with_context(|| format!("Inspect Bus metadata {}", path.display()))
        }
    }
}

fn directory(path: &Path) -> &Path {
    path.parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

fn file_magic(path: &Path) -> Result<[u8; 8]> {
    let mut magic = [0; 8];
    anyhow::ensure!(
        path.metadata()?.is_file(),
        "{} is not a regular file",
        path.display()
    );
    match File::open(path)?.read_exact(&mut magic) {
        Ok(()) => Ok(magic),
        Err(error) if error.kind() == ErrorKind::UnexpectedEof => Ok([0; 8]),
        Err(error) => Err(error.into()),
    }
}

fn find_snapshot(output_dir: &Path) -> Result<Option<PathBuf>> {
    let canonical = output_dir.join("design.edb");
    match canonical.symlink_metadata() {
        Ok(_) => return Ok(Some(canonical)),
        Err(error) if error.kind() == ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    let mut candidates = Vec::new();
    for entry in fs::read_dir(output_dir)? {
        let entry = entry?;
        let path = entry.path();
        if has_edb_extension(&path)
            && !is_route_checkpoint(&path)
            && !matches!(entry.file_name().to_str(), Some("tech.edb" | "library.edb"))
            && (entry.file_type()?.is_file() || entry.file_type()?.is_symlink())
        {
            candidates.push(path);
        }
    }
    anyhow::ensure!(
        candidates.len() <= 1,
        "Multiple ECCDB files in {}; expected design.edb",
        output_dir.display()
    );
    Ok(candidates.pop())
}

fn design_source(
    snapshot: PathBuf,
    magic: [u8; 8],
    containment: Option<&Path>,
) -> Result<DesignAuthority> {
    let contained_file = |path: &Path| -> Result<()> {
        if let Some(root) = containment {
            let target = path
                .canonicalize()
                .with_context(|| format!("resolve {}", path.display()))?;
            anyhow::ensure!(
                target.starts_with(root),
                "{} escapes the ECCDB output directory",
                path.display()
            );
        }
        Ok(())
    };
    contained_file(&snapshot)?;
    match magic {
        SNAPSHOT_MAGIC => Ok(DesignAuthority::Snapshot(snapshot)),
        DOMAIN_MAGIC => {
            let technology = directory(&snapshot).join("tech.edb");
            let library = directory(&snapshot).join("library.edb");
            contained_file(&technology)?;
            contained_file(&library)?;
            Ok(DesignAuthority::Domains([technology, library, snapshot]))
        }
        _ => anyhow::bail!(
            "Unrecognized ECCDB file signature in {}",
            snapshot.display()
        ),
    }
}

pub fn resolve_design_authority(manifest: &Path) -> Result<Option<ResolvedDesign>> {
    let directory_design;
    let manifest = if manifest.is_dir() {
        directory_design = manifest.join("design.edb");
        directory_design.as_path()
    } else {
        manifest
    };
    let magic = file_magic(manifest)
        .with_context(|| format!("read geometry input {}", manifest.display()))?;
    if has_edb_extension(manifest) || matches!(magic, SNAPSHOT_MAGIC | DOMAIN_MAGIC) {
        return Ok(Some(ResolvedDesign {
            authority: design_source(manifest.to_path_buf(), magic, None)?,
            companion: None,
        }));
    }

    // Workspace authorities are published in output/. The legacy manifest
    // sits in output/geometry/ and may declare separate report files.
    let manifest_dir = directory(manifest);
    let output_dir = if manifest_dir
        .file_name()
        .is_some_and(|name| name == "geometry")
    {
        directory(manifest_dir)
    } else {
        manifest_dir
    };
    let Some(snapshot) = find_snapshot(output_dir)? else {
        return Ok(None);
    };
    let root = output_dir.canonicalize()?;
    anyhow::ensure!(
        manifest.canonicalize()?.starts_with(&root) && snapshot.canonicalize()?.starts_with(&root),
        "Geometry manifest or ECCDB design escapes {}",
        root.display()
    );
    let magic = file_magic(&snapshot)
        .with_context(|| format!("read ECCDB design {}", snapshot.display()))?;
    Ok(Some(ResolvedDesign {
        authority: design_source(snapshot, magic, Some(&root))?,
        companion: Some(manifest.to_path_buf()),
    }))
}

#[derive(Clone, Debug)]
pub enum DesignAuthority {
    Snapshot(PathBuf),
    Domains([PathBuf; 3]),
}

impl DesignAuthority {
    pub fn open(&self) -> Result<BackendSession> {
        match self {
            Self::Snapshot(path) => Ok(BackendSession::open_replay_snapshot(
                path.to_str().context("ECCDB snapshot path is not UTF-8")?,
            )?),
            Self::Domains([technology, library, design]) => Ok(BackendSession::open_binary(
                &technology.to_string_lossy(),
                &library.to_string_lossy(),
                &design.to_string_lossy(),
            )?),
        }
    }

    pub fn primary_path(&self) -> &Path {
        match self {
            Self::Snapshot(path) | Self::Domains([_, _, path]) => path,
        }
    }
}

pub struct ResolvedDesign {
    pub authority: DesignAuthority,
    pub companion: Option<PathBuf>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_discovery_skips_route_checkpoints() -> Result<()> {
        let output = std::env::temp_dir().join(format!("cv-authority-{}", std::process::id()));
        let geometry = output.join("geometry");
        fs::create_dir_all(&geometry)?;
        let manifest = geometry.join("geometry.manifest");
        fs::write(&manifest, "schema_version=1\n")?;
        fs::write(output.join("route-before-42.edb"), SNAPSHOT_MAGIC)?;
        assert!(resolve_design_authority(&manifest)?.is_none());

        let named = output.join("route-before-floorplan.edb");
        fs::write(&named, SNAPSHOT_MAGIC)?;
        let resolved = resolve_design_authority(&manifest)?.unwrap();
        assert_eq!(resolved.authority.primary_path(), named);
        assert_eq!(resolved.companion, Some(manifest));
        fs::remove_dir_all(output)?;
        Ok(())
    }
}
