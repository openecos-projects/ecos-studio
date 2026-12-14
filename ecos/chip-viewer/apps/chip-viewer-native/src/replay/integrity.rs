use anyhow::{ensure, Result};
use chipgeom_format::replay::Fingerprint;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

const BUFFER_SIZE: usize = 1024 * 1024;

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
    // Keep the buffer off the worker stack and avoid allocating a MiB for
    // small manifests. Leave room for the trailing-byte check even at size 0.
    let mut buffer = vec![0u8; expected.size.saturating_add(1).min(BUFFER_SIZE as u64) as usize];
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

/// One snapshot only. Canonical aliases must agree on the complete fingerprint.
#[derive(Default)]
pub(super) struct Batch<'a>(std::collections::BTreeMap<PathBuf, &'a Fingerprint>);

impl<'a> Batch<'a> {
    pub fn add(&mut self, path: PathBuf, expected: &'a Fingerprint) -> Result<()> {
        if let Some(previous) = self.0.insert(path, expected) {
            ensure!(
                previous.size == expected.size && previous.sha256 == expected.sha256,
                "Conflicting Replay asset fingerprints"
            );
        }
        Ok(())
    }

    pub fn verify(self) -> Result<()> {
        // Only one batch may borrow helpers at a time. Concurrent steps can
        // always make progress on their own thread without waiting for a permit.
        static HELPERS: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let mut files: Vec<_> = self.0.into_iter().collect();
        let large = files
            .iter()
            .filter(|(_, fp)| fp.size >= BUFFER_SIZE as u64)
            .count();
        let permit = (large > 1).then(|| HELPERS.try_lock().ok()).flatten();
        let workers = if permit.is_some() {
            std::thread::available_parallelism()
                .map_or(1, usize::from)
                .min(4)
                .min(large)
        } else {
            1
        };
        if workers == 1 {
            return files.iter().try_for_each(|(path, fp)| verify(path, fp));
        }
        files.sort_unstable_by_key(|(_, fp)| std::cmp::Reverse(fp.size));
        let next = AtomicUsize::new(0);
        let run = || -> Result<()> {
            while let Some((path, fp)) = files.get(next.fetch_add(1, Ordering::Relaxed)) {
                verify(path, fp)?;
            }
            Ok(())
        };
        std::thread::scope(|scope| {
            let helpers = (1..workers).map(|_| scope.spawn(run)).collect::<Vec<_>>();
            run()?;
            for helper in helpers {
                helper
                    .join()
                    .expect("Replay verification worker panicked")?;
            }
            Ok(())
        })
    }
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

    #[test]
    fn batch_rejects_conflicting_aliases_and_same_size_edits_past_one_mib() {
        let fixture = crate::replay::data::tests::Fixture::new();
        let mut bytes = vec![0u8; BUFFER_SIZE + 1];
        let original = Fingerprint {
            size: bytes.len() as u64,
            sha256: format!("{:x}", Sha256::digest(&bytes)),
        };
        let first = fixture.0.join("a");
        let second = fixture.0.join("b");
        std::fs::write(&first, &bytes).unwrap();
        bytes[BUFFER_SIZE] = 1;
        std::fs::write(&second, &bytes).unwrap();
        let changed = Fingerprint {
            size: original.size,
            sha256: format!("{:x}", Sha256::digest(&bytes)),
        };
        let mut batch = Batch::default();
        batch.add(first.clone(), &original).unwrap();
        batch.add(first.clone(), &original).unwrap();
        assert!(batch.add(first.clone(), &changed).is_err());
        let mut batch = Batch::default();
        batch.add(first, &original).unwrap();
        batch.add(second, &original).unwrap();
        assert!(batch.verify().unwrap_err().to_string().contains("checksum"));
    }
}
