use anyhow::{ensure, Result};
use chipgeom_format::replay::Fingerprint;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;

pub fn verify(path: &Path, expected: &Fingerprint) -> Result<()> {
    ensure!(
        path.metadata()?.is_file(),
        "Replay asset must be a regular file"
    );
    let stream = std::fs::File::open(path)?;
    let metadata = stream.metadata()?;
    ensure!(
        metadata.is_file() && metadata.len() == expected.size,
        "Replay asset size mismatch: {}",
        path.display()
    );
    verify_contents(stream, expected, path)
}

fn verify_contents(stream: impl Read, expected: &Fingerprint, path: &Path) -> Result<()> {
    let mut stream = stream.take(expected.size.saturating_add(1));
    let mut digest = Sha256::new();
    let mut size = 0;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = stream.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        size += count as u64;
        digest.update(&buffer[..count]);
    }
    ensure!(
        size == expected.size,
        "Replay asset size mismatch: {}",
        path.display()
    );
    ensure!(
        format!("{:x}", digest.finalize()) == expected.sha256,
        "Replay asset checksum mismatch: {}",
        path.display()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verification_reads_at_most_one_byte_past_the_fingerprint_size() {
        let path = Path::new("asset");
        let expected = Fingerprint {
            size: 3,
            sha256: format!("{:x}", Sha256::digest([0; 3])),
        };
        assert!(verify_contents(&[0; 3][..], &expected, path).is_ok());
        let mut stream = std::io::Cursor::new([0; 64]);
        assert!(verify_contents(&mut stream, &expected, path)
            .unwrap_err()
            .to_string()
            .contains("size mismatch"));
        assert_eq!(stream.position(), 4);
    }
}
