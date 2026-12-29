use crate::tile_engine::{TileKey, TileQuality};
use std::{
    collections::{hash_map::DefaultHasher, BTreeMap, HashMap},
    fs::{self, File, OpenOptions},
    hash::{Hash, Hasher},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

const MAX_TILE_BYTES: usize = 2 * 1024 * 1024;
const MEMORY_LIMIT: usize = 128 * 1024 * 1024;
const ENTRY_OVERHEAD: usize = 256;

pub(crate) struct CachedTile {
    pub quality: TileQuality,
    pub png: Vec<u8>,
}

pub(crate) struct TileCache {
    memory: Mutex<Lru<Arc<CachedTile>>>,
    disk: Option<Mutex<Disk>>,
}

impl TileCache {
    pub fn new(max_bytes: usize, disk: Option<&Path>) -> std::io::Result<Self> {
        Ok(Self {
            memory: Mutex::new(Lru::new(max_bytes.min(MEMORY_LIMIT))),
            disk: disk
                .filter(|_| max_bytes > 0)
                .map(|dir| Disk::open(dir, max_bytes))
                .transpose()?
                .map(Mutex::new),
        })
    }

    pub fn len(&self) -> usize {
        self.memory.lock().unwrap().entries.len()
    }

    pub fn get(&self, key: &TileKey) -> Option<Arc<CachedTile>> {
        let id = disk_key(key);
        if let Some(tile) = self.memory.lock().unwrap().get(id) {
            return Some(Arc::clone(tile));
        }
        let tile = Arc::new(self.disk.as_ref()?.lock().unwrap().get(id)?);
        self.memory
            .lock()
            .unwrap()
            .insert(id, Arc::clone(&tile), tile.png.len());
        Some(tile)
    }

    pub fn insert(&self, key: &TileKey, tile: Arc<CachedTile>) {
        debug_assert_ne!(tile.quality, TileQuality::Preview);
        let id = disk_key(key);
        if let Some(disk) = &self.disk {
            disk.lock().unwrap().insert(id, &tile);
        }
        let size = tile.png.len();
        self.memory.lock().unwrap().insert(id, tile, size);
    }
}

fn disk_key(key: &TileKey) -> u128 {
    fn hash(key: &TileKey, salt: u8) -> u64 {
        let mut hasher = DefaultHasher::new();
        ("chip-viewer-tiles-v1", salt, key).hash(&mut hasher);
        hasher.finish()
    }
    (u128::from(hash(key, 0)) << 64) | u128::from(hash(key, 1))
}

struct Lru<T> {
    entries: HashMap<u128, (u64, usize, T)>,
    order: BTreeMap<u64, u128>,
    next: u64,
    bytes: usize,
    limit: usize,
}

impl<T> Lru<T> {
    fn new(limit: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: BTreeMap::new(),
            next: 0,
            bytes: 0,
            limit,
        }
    }

    fn get(&mut self, id: u128) -> Option<&T> {
        let (stamp, _, value) = self.entries.get_mut(&id)?;
        self.order.remove(stamp);
        *stamp = self.next;
        self.order.insert(self.next, id);
        self.next += 1;
        Some(value)
    }

    fn remove(&mut self, id: u128) {
        if let Some((stamp, bytes, _)) = self.entries.remove(&id) {
            self.order.remove(&stamp);
            self.bytes -= bytes;
        }
    }

    fn make_room(
        &mut self,
        size: usize,
        mut evict: impl FnMut(u128) -> std::io::Result<()>,
    ) -> std::io::Result<()> {
        while self.bytes > self.limit - size {
            let (_, &oldest) = self.order.first_key_value().unwrap();
            evict(oldest)?;
            self.remove(oldest);
        }
        Ok(())
    }

    fn insert(&mut self, id: u128, value: T, size: usize) {
        let size = size.saturating_add(ENTRY_OVERHEAD);
        if size > self.limit {
            return;
        }
        self.remove(id);
        self.make_room(size, |_| Ok(())).unwrap();
        self.entries.insert(id, (self.next, size, value));
        self.order.insert(self.next, id);
        self.next += 1;
        self.bytes += size;
    }
}

struct Disk {
    root: PathBuf,
    index: Lru<()>,
}

fn tile_path(root: &Path, id: u128) -> PathBuf {
    root.join(format!("{id:032x}.tile"))
}

fn remove_cached(root: &Path, id: u128) -> std::io::Result<()> {
    match fs::remove_file(tile_path(root, id)) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

impl Disk {
    fn open(dir: &Path, max_bytes: usize) -> std::io::Result<Self> {
        fs::create_dir_all(dir)?;
        let root = dir.canonicalize()?;
        let mut existing = Vec::new();
        for entry in fs::read_dir(&root)? {
            let entry = entry?;
            if !entry.file_type()?.is_file() {
                continue;
            }
            let filename = entry.file_name();
            let filename = filename.to_string_lossy();
            if let Some(hex) = filename.strip_suffix(".tile") {
                if hex.len() == 32 {
                    if let Ok(id) = u128::from_str_radix(hex, 16) {
                        let metadata = entry.metadata()?;
                        let size = usize::try_from(metadata.len()).unwrap_or(usize::MAX);
                        if size > MAX_TILE_BYTES || size.saturating_add(ENTRY_OVERHEAD) > max_bytes
                        {
                            fs::remove_file(entry.path())?;
                        } else {
                            existing.push((
                                metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                                id,
                                size,
                            ));
                        }
                    }
                }
            } else if filename.strip_prefix(".pending-").is_some_and(|hex| {
                hex.len() == 32 && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
            }) {
                fs::remove_file(entry.path())?;
            }
        }
        existing.sort_unstable();
        let mut index = Lru::new(max_bytes);
        for (_, id, size) in existing {
            index.make_room(size + ENTRY_OVERHEAD, |oldest| remove_cached(&root, oldest))?;
            index.insert(id, (), size);
        }
        Ok(Self { root, index })
    }

    fn get(&mut self, id: u128) -> Option<CachedTile> {
        self.index.get(id)?;
        let path = tile_path(&self.root, id);
        let tile = Self::read(&path);
        if tile.is_none() && remove_cached(&self.root, id).is_ok() {
            self.index.remove(id);
        }
        tile
    }

    fn read(path: &Path) -> Option<CachedTile> {
        let mut file = File::open(path).ok()?;
        let mut tag = [0];
        file.read_exact(&mut tag).ok()?;
        let quality = match tag[0] {
            b'L' => TileQuality::Lod,
            b'E' => TileQuality::Exact,
            _ => return None,
        };
        let mut png = Vec::new();
        file.take(MAX_TILE_BYTES as u64)
            .read_to_end(&mut png)
            .ok()?;
        (png.len() < MAX_TILE_BYTES && png.starts_with(b"\x89PNG\r\n\x1a\n"))
            .then_some(CachedTile { png, quality })
    }

    fn insert(&mut self, id: u128, tile: &CachedTile) {
        let size = tile.png.len().saturating_add(1);
        if size > MAX_TILE_BYTES
            || size.saturating_add(ENTRY_OVERHEAD) > self.index.limit
            || self.index.get(id).is_some()
        {
            return;
        }
        if self
            .index
            .make_room(size + ENTRY_OVERHEAD, |oldest| {
                remove_cached(&self.root, oldest)
            })
            .is_err()
        {
            return;
        }
        let pending = self.root.join(format!(".pending-{id:032x}"));
        let result = (|| -> std::io::Result<()> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&pending)?;
            file.write_all(&[if tile.quality == TileQuality::Lod {
                b'L'
            } else {
                b'E'
            }])?;
            file.write_all(&tile.png)?;
            fs::rename(&pending, tile_path(&self.root, id))
        })();
        if result.is_ok() {
            self.index.insert(id, (), size);
        } else {
            let _ = fs::remove_file(pending);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_limit_evicts_the_least_recently_used_tile() {
        let mut cache = Lru::new(2 * (100 + ENTRY_OVERHEAD));
        cache.insert(1, "first", 100);
        cache.insert(2, "second", 100);
        assert_eq!(cache.get(1), Some(&"first"));
        cache.insert(3, "third", 100);
        assert_eq!(cache.get(2), None);
        assert_eq!(cache.get(1), Some(&"first"));
        assert_eq!(cache.get(3), Some(&"third"));
        cache.insert(4, "oversized", cache.limit);
        assert_eq!(cache.get(4), None);
        assert_eq!(cache.bytes, cache.limit);
    }
}
