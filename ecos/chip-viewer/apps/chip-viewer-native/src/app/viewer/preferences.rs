//! Bounded, atomic JSON maps shared by native viewer sessions.
use serde::{de::DeserializeOwned, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const MAX_BYTES: u64 = 4 * 1024 * 1024;

pub(super) fn directory() -> Option<PathBuf> {
    if cfg!(test) {
        return None;
    }
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|p| PathBuf::from(p).join(".config")))
        .map(|p| p.join("ecos-chip-viewer"))
}

pub(super) fn read<T: DeserializeOwned>(path: &Path) -> io::Result<BTreeMap<String, T>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(e) => return Err(e),
    };
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "preference file too large",
        ));
    }
    serde_json::from_slice(&bytes).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

pub(super) fn update<T: DeserializeOwned + Serialize>(
    path: &Path,
    key: &str,
    value: Option<&T>,
) -> io::Result<()> {
    fs::create_dir_all(path.parent().unwrap())?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))?;
    lock.lock()?;
    let mut entries = match read::<T>(path) {
        Ok(map) => map,
        Err(e) if e.kind() == io::ErrorKind::InvalidData => BTreeMap::new(),
        Err(e) => return Err(e),
    };
    entries.remove(key);
    let mut entries: BTreeMap<_, _> = entries.iter().map(|(k, v)| (k.as_str(), v)).collect();
    if let Some(value) = value {
        entries.insert(key, value);
    }
    let bytes = serde_json::to_vec(&entries)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(io::Error::other("preferences exceed size limit"));
    }
    let temp = path.with_extension("tmp");
    let mut file = File::create(&temp)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, path)
}

#[test]
fn bounded_read_and_concurrent_updates_preserve_other_designs() {
    let root = crate::app::tests::temp_snapshot_dir("viewer-config");
    let path = root.join("bookmarks.json");
    std::thread::scope(|scope| {
        for i in 0..8 {
            let path = &path;
            scope.spawn(move || update(path, &i.to_string(), Some(&i)).unwrap());
        }
    });
    assert_eq!(
        read::<i32>(&path).unwrap(),
        (0..8).map(|i| (i.to_string(), i)).collect()
    );
    File::create(&path).unwrap().set_len(MAX_BYTES + 1).unwrap();
    assert_eq!(
        read::<i32>(&path).unwrap_err().kind(),
        io::ErrorKind::InvalidData
    );
    fs::remove_dir_all(root).unwrap();
}
