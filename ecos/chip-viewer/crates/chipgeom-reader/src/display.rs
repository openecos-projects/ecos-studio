//! Indexed, immutable display data; opening a catalog never deserializes records.
use anyhow::{ensure, Context, Result};
use chipgeom_format::{display::*, Rect32};
use memmap2::Mmap;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::{
    path::Path,
    sync::{Arc, Mutex, OnceLock},
};

#[derive(Clone, Debug)]
pub struct DisplayAsset {
    bytes: Arc<Mmap>,
    decoded: Arc<OnceLock<Vec<u8>>>,
    pub metadata: Value,
    pub encoding: u32,
    pub count: usize,
    data: usize,
    index: usize,
}

impl DisplayAsset {
    pub fn open(path: &Path) -> Result<Self> {
        let bytes = Arc::new(crate::map_snapshot_file(path)?);
        ensure!(bytes.len() >= HEADER_SIZE, "Truncated display header");
        ensure!(
            &bytes[..8] == MAGIC && u32_at(&bytes, 8)? == VERSION,
            "Unsupported display schema"
        );
        let encoding = u32_at(&bytes, 12)?;
        let metadata_size = u32_at(&bytes, 16)? as usize;
        let record_size = u32_at(&bytes, 20)? as usize;
        let count = usize::try_from(u64_at(&bytes, 24)?)?;
        let index = usize::try_from(u64_at(&bytes, 32)?)?;
        ensure!(
            metadata_size <= MAX_METADATA_BYTES,
            "Display metadata exceeds limit"
        );
        let data = HEADER_SIZE
            .checked_add(metadata_size)
            .context("Display offset overflow")?;
        ensure!(data <= bytes.len(), "Truncated display metadata");
        match encoding {
            CELLS => {
                ensure!(
                    record_size == CELL_SIZE && index == 0,
                    "Invalid display cell header"
                );
                let end = count
                    .checked_mul(CELL_SIZE)
                    .and_then(|n| data.checked_add(n));
                ensure!(end == Some(bytes.len()), "Display cell count/size mismatch");
            }
            RECORDS_ZLIB => {
                ensure!(
                    record_size == 0 && data < bytes.len(),
                    "Invalid compressed display header"
                );
                record_stream_size(index, count)?;
            }
            RECORDS => {
                ensure!(
                    record_size == 0 && index >= data,
                    "Invalid display record header"
                );
                ensure!(
                    record_stream_size(index, count)? == bytes.len(),
                    "Display record index/size mismatch"
                );
                ensure!(
                    u64_at(&bytes, index)? == 0,
                    "Invalid first display record offset"
                );
                ensure!(
                    u64_at(&bytes, bytes.len() - 8)? == (index - data) as u64,
                    "Invalid final display record offset"
                );
            }
            _ => anyhow::bail!("Unsupported display encoding"),
        }
        let metadata: Value = serde_json::from_slice(&bytes[HEADER_SIZE..data])?;
        ensure!(metadata.is_object(), "Display metadata must be an object");
        ensure!(
            metadata["key"].as_str().is_some_and(|key| !key.is_empty()),
            "Missing geometry dataset key"
        );
        for field in ["kind", "label"] {
            ensure!(
                metadata[field].as_str().is_some_and(|s| !s.is_empty()),
                "Missing display {field}"
            );
        }
        Ok(Self {
            decoded: Arc::default(),
            bytes,
            metadata,
            encoding,
            count,
            data,
            index,
        })
    }

    pub fn cell(&self, index: usize) -> Result<DisplayCell> {
        ensure!(
            self.encoding == CELLS && index < self.count,
            "Invalid display cell index"
        );
        let offset = self.data + index * CELL_SIZE;
        let bounds = Rect32 {
            lx: u32_at(&self.bytes, offset + 8)? as i32,
            ly: u32_at(&self.bytes, offset + 12)? as i32,
            hx: u32_at(&self.bytes, offset + 16)? as i32,
            hy: u32_at(&self.bytes, offset + 20)? as i32,
        };
        let value = f64::from_bits(u64_at(&self.bytes, offset + 24)?);
        ensure!(
            bounds.lx <= bounds.hx && bounds.ly <= bounds.hy && value.is_finite(),
            "Invalid display cell value/bounds"
        );
        Ok(DisplayCell {
            row: u32_at(&self.bytes, offset)?,
            column: u32_at(&self.bytes, offset + 4)?,
            bounds,
            value,
        })
    }

    /// Declared uncompressed byte length of a `RECORDS_ZLIB` payload, or 0 for
    /// uncompressed encodings that stay memory-mapped. Does not decode records.
    pub fn decoded_records_bytes(&self) -> usize {
        if self.encoding == RECORDS_ZLIB {
            record_stream_size(self.index, self.count).unwrap_or(0)
        } else {
            0
        }
    }

    fn decoded_records(&self) -> Result<&[u8]> {
        if let Some(bytes) = self.decoded.get() {
            return Ok(bytes);
        }
        let size = record_stream_size(self.index, self.count)?;
        let bytes = crate::table::inflate::<u8>(&self.bytes[self.data..], size)?;
        ensure!(
            u64_at(&bytes, self.index)? == 0,
            "Invalid first display record offset"
        );
        let mut previous = 0;
        for i in 1..=self.count {
            let next = usize::try_from(u64_at(&bytes, self.index + i * 8)?)?;
            ensure!(
                previous < next && next <= self.index && next - previous <= MAX_RECORD_BYTES,
                "Invalid compressed display record offsets"
            );
            previous = next;
        }
        ensure!(
            previous == self.index,
            "Invalid final display record offset"
        );
        Ok(self.decoded.get_or_init(|| bytes))
    }

    pub fn record<T: DeserializeOwned>(&self, index: usize) -> Result<T> {
        ensure!(index < self.count, "Invalid display record index");
        let (bytes, data) = match self.encoding {
            RECORDS => (&self.bytes[..], self.data),
            RECORDS_ZLIB => (self.decoded_records()?, 0),
            _ => anyhow::bail!("Invalid display record encoding"),
        };
        let first = usize::try_from(u64_at(bytes, self.index + index * 8)?)?;
        let last = usize::try_from(u64_at(bytes, self.index + (index + 1) * 8)?)?;
        ensure!(
            first < last && last <= self.index - data,
            "Invalid display record offsets"
        );
        ensure!(
            last - first <= MAX_RECORD_BYTES,
            "Display record exceeds limit"
        );
        Ok(rmp_serde::from_slice(&bytes[data + first..data + last])?)
    }
}

fn record_stream_size(index: usize, count: usize) -> Result<usize> {
    count
        .checked_add(1)
        .and_then(|n| n.checked_mul(8))
        .and_then(|n| index.checked_add(n))
        .context("Display index overflow")
}

fn u32_at(bytes: &[u8], offset: usize) -> Result<u32> {
    Ok(u32::from_le_bytes(
        bytes
            .get(offset..offset + 4)
            .context("Truncated display u32")?
            .try_into()?,
    ))
}
fn u64_at(bytes: &[u8], offset: usize) -> Result<u64> {
    Ok(u64::from_le_bytes(
        bytes
            .get(offset..offset + 8)
            .context("Truncated display u64")?
            .try_into()?,
    ))
}

#[cfg(test)]
#[path = "display_tests.rs"]
mod tests;

impl DisplayAsset {
    pub(super) fn open_table(path: &Path, kind: &str) -> Result<Self> {
        let asset = Self::open(path)?;
        ensure!(asset.metadata["kind"] == kind, "Wrong geometry table kind");
        Ok(asset)
    }

    pub(super) fn into_records<T: DeserializeOwned>(self) -> Result<Vec<T>> {
        // Even an empty compressed table has an offset and a zlib trailer.
        if self.encoding == RECORDS_ZLIB && self.count == 0 {
            self.decoded_records()?;
        }
        (0..self.count).map(|i| self.record(i)).collect()
    }
}

#[derive(Clone, Copy)]
pub(super) enum MetadataLoad {
    Eager,
    Viewer,
}

pub(super) enum LazyDisplayTable<T> {
    Eager(Vec<T>),
    Deferred {
        kind: &'static str,
        count: usize,
        state: Mutex<Option<DisplayAsset>>,
        records: OnceLock<Result<Vec<T>, String>>,
    },
}

impl<T: DeserializeOwned> LazyDisplayTable<T> {
    pub(super) fn open(
        path: Option<&Path>,
        kind: &'static str,
        load: MetadataLoad,
        read_text: fn(&Path) -> Result<Vec<T>>,
    ) -> Result<Self> {
        let Some(path) = path else {
            return Ok(Self::Eager(Vec::new()));
        };
        if path.extension().is_none_or(|e| e != "gdisplay") {
            return read_text(path).map(Self::Eager);
        }
        let asset = DisplayAsset::open_table(path, kind)?;
        match load {
            MetadataLoad::Eager => asset.into_records().map(Self::Eager),
            MetadataLoad::Viewer => Ok(Self::Deferred {
                kind,
                count: asset.count,
                state: Mutex::new(Some(asset)),
                records: OnceLock::new(),
            }),
        }
    }

    pub(super) fn count(&self) -> usize {
        match self {
            Self::Eager(records) => records.len(),
            Self::Deferred { count, .. } => *count,
        }
    }

    fn records_result(&self) -> Result<&[T], &str> {
        match self {
            Self::Eager(records) => Ok(records),
            Self::Deferred {
                kind,
                state,
                records,
                ..
            } => records
                .get_or_init(|| {
                    // Only the initializer takes ownership. Drop the mmap and inflated
                    // MessagePack buffer before publishing either records or an error.
                    let asset = state
                        .lock()
                        .ok()
                        .and_then(|mut slot| slot.take())
                        .context("display table unavailable");
                    asset.and_then(DisplayAsset::into_records).map_err(|error| {
                        let message = format!("Failed to decode {kind} metadata: {error:#}");
                        eprintln!("{message}");
                        message
                    })
                })
                .as_deref()
                .map_err(String::as_str),
        }
    }

    pub(super) fn records(&self) -> &[T] {
        self.records_result().unwrap_or(&[])
    }

    pub(super) fn error(&self) -> Option<&str> {
        match self {
            Self::Eager(_) => None,
            Self::Deferred { records, .. } => records.get()?.as_ref().err().map(String::as_str),
        }
    }
}
