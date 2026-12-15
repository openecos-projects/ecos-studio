use anyhow::{ensure, Result};
use chipgeom_format::replay::Fingerprint;
use std::path::Path;

pub fn verify(path: &Path, expected: &Fingerprint) -> Result<()> {
    let metadata = path.metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() == expected.size,
        "Replay asset size mismatch: {}",
        path.display()
    );
    Ok(())
}
