//! Resolve the authoritative ECCDB source for the compatibility startup argument.

use super::NativeCanvasSource;
use anyhow::{Context, Result};
use chip_view_backend::{resolve_design_authority, DesignAuthority};
use std::path::{Path, PathBuf};

pub(super) fn resolve(
    manifest: &Path,
    explicit_buses: Option<PathBuf>,
) -> Result<Option<NativeCanvasSource>> {
    let Some(resolved) = resolve_design_authority(manifest)? else {
        return Ok(None);
    };
    let design = native_source(resolved.authority, explicit_buses.clone());
    match resolved.companion {
        Some(path) => attach(path, design, explicit_buses, true).map(Some),
        None => Ok(Some(design)),
    }
}

pub(super) fn resolve_saved(path: &Path, buses: Option<PathBuf>) -> Result<NativeCanvasSource> {
    let resolved = resolve_design_authority(path)?
        .filter(|resolved| resolved.companion.is_none())
        .with_context(|| {
            format!(
                "expected an ECCDB design file or directory at {}",
                path.display()
            )
        })?;
    Ok(native_source(resolved.authority, buses))
}

fn native_source(authority: DesignAuthority, buses: Option<PathBuf>) -> NativeCanvasSource {
    match authority {
        DesignAuthority::Snapshot(path) => NativeCanvasSource::Snapshot { path, buses },
        DesignAuthority::Domains(files) => NativeCanvasSource::Binary { files, buses },
    }
}

pub(super) fn attach(
    path: PathBuf,
    mut design: NativeCanvasSource,
    explicit_buses: Option<PathBuf>,
    resolve_design_on_reload: bool,
) -> Result<NativeCanvasSource> {
    let metadata = chipgeom_reader::read_geometry_companion(&path)
        .with_context(|| format!("read geometry companion {}", path.display()))?;
    if let NativeCanvasSource::Snapshot { buses, .. } | NativeCanvasSource::Binary { buses, .. } =
        &mut design
    {
        if buses.is_none() {
            buses.clone_from(&metadata.buses);
        }
    }
    Ok(NativeCanvasSource::Manifest {
        path,
        design: Box::new(design),
        metadata: metadata.into(),
        explicit_buses,
        resolve_design_on_reload,
    })
}

pub(super) fn missing_design(manifest: &Path) -> anyhow::Error {
    anyhow::anyhow!(
        "No authoritative ECCDB design beside {}. Regenerate the workspace layout or open its LEF and DEF inputs.",
        manifest.display()
    )
}
