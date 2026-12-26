//! Immutable binary tables. Only compressed payloads need aligned heap storage.
use std::{marker::PhantomData, path::Path};

use anyhow::{ensure, Context, Result};
use bytemuck::Pod;
use chipgeom_format::{
    GeometryFileHeader, GeometryFileKind, GEOMETRY_FILE_FLAG_ZLIB, GEOMETRY_FILE_HEADER_SIZE,
    GEOMETRY_FILE_MAGIC,
};
use flate2::{Decompress, FlushDecompress, Status};
use memmap2::Mmap;

use crate::{map_snapshot_file, GeometryReadError};

pub(super) enum TableBytes {
    Mapped(Mmap),
    Owned { words: Vec<u64>, byte_len: usize },
}

impl TableBytes {
    pub(super) fn open(
        path: &Path,
        kind: GeometryFileKind,
        version: u32,
    ) -> Result<(GeometryFileHeader, Self)> {
        let map = map_snapshot_file(path)?;
        let invalid = |reason: &str| GeometryReadError::InvalidHeader {
            path: path.into(),
            reason: reason.into(),
        };
        let bytes = map
            .get(..GEOMETRY_FILE_HEADER_SIZE)
            .ok_or_else(|| invalid("file is smaller than header"))?;
        let header = *bytemuck::from_bytes::<GeometryFileHeader>(bytes);
        if header.magic != GEOMETRY_FILE_MAGIC
            || header.header_size as usize != GEOMETRY_FILE_HEADER_SIZE
        {
            return Err(invalid("bad magic or header size").into());
        }
        if header.schema_version != version || header.file_kind != kind as u16 {
            return Err(invalid("unexpected schema version or file kind").into());
        }
        if header.flags & !GEOMETRY_FILE_FLAG_ZLIB != 0 {
            return Err(invalid("unknown geometry file flags").into());
        }
        let byte_len = usize::try_from(header.payload_size)?;
        let payload = &map[GEOMETRY_FILE_HEADER_SIZE..];
        let storage = if header.flags & GEOMETRY_FILE_FLAG_ZLIB != 0 {
            let words = inflate(payload, byte_len)
                .with_context(|| format!("invalid zlib payload in {}", path.display()))?;
            Self::Owned { words, byte_len }
        } else {
            if payload.len() != byte_len {
                return Err(
                    invalid("payload length is invalid: size does not match file size").into(),
                );
            }
            Self::Mapped(map)
        };
        Ok((header, storage))
    }

    pub(super) fn payload(&self) -> &[u8] {
        match self {
            Self::Mapped(map) => &map[GEOMETRY_FILE_HEADER_SIZE..],
            Self::Owned { words, byte_len } => &bytemuck::cast_slice(words)[..*byte_len],
        }
    }
}

/// Inflate one complete stream directly into byte or aligned word storage. Grow
/// initialized output in chunks: a forged length must not zero-fill a huge buffer.
pub(super) fn inflate<T: Pod>(input: &[u8], expected: usize) -> Result<Vec<T>> {
    let mut decoder = Decompress::new(true);
    let mut output = Vec::<T>::new();
    let words = expected.div_ceil(size_of::<T>());
    output.try_reserve_exact(words)?;
    loop {
        let start = decoder.total_out() as usize;
        let consumed = decoder.total_in() as usize;
        let end = expected.min(start.saturating_add(1024 * 1024));
        output.resize(end.div_ceil(size_of::<T>()), T::zeroed());
        // Even an empty stream must consume its trailer. Allow one probe byte
        // after the declared end so an overlong stream cannot pass validation.
        let mut probe = [0];
        let target = if start == expected {
            &mut probe[..]
        } else {
            &mut bytemuck::cast_slice_mut(&mut output)[start..end]
        };
        let status = decoder.decompress(&input[consumed..], target, FlushDecompress::None)?;
        let produced = decoder.total_out() as usize;
        ensure!(produced <= expected, "zlib output exceeds declared length");
        if status == Status::StreamEnd {
            ensure!(produced == expected, "zlib output length mismatch");
            ensure!(
                decoder.total_in() == input.len() as u64,
                "trailing zlib bytes"
            );
            return Ok(output);
        }
        ensure!(
            produced > start || decoder.total_in() as usize > consumed,
            "truncated zlib stream"
        );
    }
}

pub(super) struct Table<T> {
    pub(super) header: GeometryFileHeader,
    bytes: TableBytes,
    record: PhantomData<T>,
}

impl<T: Pod> Table<T> {
    pub(super) fn open(path: &Path, kind: GeometryFileKind, version: u32) -> Result<Self> {
        let (header, bytes) = TableBytes::open(path, kind, version)?;
        ensure!(
            size_of::<T>() != 0
                && header.record_size as usize == size_of::<T>()
                && header.record_count.checked_mul(header.record_size.into())
                    == Some(header.payload_size),
            "invalid record size or count in {}",
            path.display()
        );
        Ok(Self {
            header,
            bytes,
            record: PhantomData,
        })
    }

    pub(super) fn records(&self) -> &[T] {
        bytemuck::cast_slice(self.bytes.payload())
    }

    pub(super) fn mapped_len(&self) -> usize {
        match &self.bytes {
            TableBytes::Mapped(map) => map.len(),
            TableBytes::Owned { .. } => 0,
        }
    }

    pub(super) fn decoded_len(&self) -> usize {
        match &self.bytes {
            TableBytes::Mapped(_) => 0,
            TableBytes::Owned { words, .. } => words.capacity() * size_of::<u64>(),
        }
    }
}

pub(super) struct OptionalRecords<T>(Option<Table<T>>);

impl<T: Pod> OptionalRecords<T> {
    pub(super) fn open(path: Option<&Path>, kind: GeometryFileKind, version: u32) -> Result<Self> {
        path.map(|path| Table::open(path, kind, version))
            .transpose()
            .map(Self)
    }

    pub(super) fn records(&self) -> &[T] {
        self.0.as_ref().map_or(&[], Table::records)
    }
    pub(super) fn base_id(&self) -> u64 {
        self.0.as_ref().map_or(0, |t| t.header.reserved0)
    }
    pub(super) fn mapped_len(&self) -> usize {
        self.0.as_ref().map_or(0, Table::mapped_len)
    }
    pub(super) fn decoded_len(&self) -> usize {
        self.0.as_ref().map_or(0, Table::decoded_len)
    }
}
