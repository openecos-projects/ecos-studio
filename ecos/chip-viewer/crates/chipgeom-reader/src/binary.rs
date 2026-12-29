use std::fs::File;
use std::io::Read;
use std::mem::size_of;
use std::path::Path;

use anyhow::{Context, Result};
use bytemuck::Pod;
use chipgeom_format::{
    supported_geometry_schema, GeometryFileHeader, GeometryFileKind, GEOMETRY_FILE_FLAG_ZLIB,
    GEOMETRY_FILE_HEADER_SIZE, GEOMETRY_FILE_MAGIC,
};
use memmap2::{Mmap, MmapOptions};

use crate::compression::{check_zlib_bounds, inflate_exact, MAX_DECODED_BYTES};
use crate::GeometryReadError;

pub(crate) enum Table<T: Pod> {
    Mapped(Mmap),
    Owned(Vec<T>),
}

impl<T: Pod> Table<T> {
    pub(crate) fn from_vec(records: Vec<T>) -> Self {
        Self::Owned(records)
    }

    pub(crate) fn as_slice(&self) -> &[T] {
        match self {
            Self::Mapped(mmap) => bytemuck::cast_slice(&mmap[GEOMETRY_FILE_HEADER_SIZE..]),
            Self::Owned(records) => records.as_slice(),
        }
    }

    pub(crate) fn mapped_bytes(&self) -> usize {
        match self {
            Self::Mapped(mmap) => mmap.len(),
            Self::Owned(_) => 0,
        }
    }

    pub(crate) fn owned_bytes(&self) -> usize {
        match self {
            Self::Mapped(_) => 0,
            Self::Owned(records) => records.len().saturating_mul(size_of::<T>()),
        }
    }

    pub(crate) fn into_vec(self) -> Result<Vec<T>> {
        match self {
            Self::Owned(records) => Ok(records),
            Self::Mapped(mmap) => {
                let slice: &[T] = bytemuck::cast_slice(&mmap[GEOMETRY_FILE_HEADER_SIZE..]);
                let mut vec = Vec::new();
                vec.try_reserve_exact(slice.len())
                    .context("failed to allocate hydrated table")?;
                vec.extend_from_slice(slice);
                Ok(vec)
            }
        }
    }
}

pub(crate) struct BinaryTable<T: Pod> {
    pub(crate) header: GeometryFileHeader,
    pub(crate) records: Table<T>,
}

impl<T: Pod> BinaryTable<T> {
    pub(crate) fn as_slice(&self) -> &[T] {
        self.records.as_slice()
    }

    pub(crate) fn mapped_bytes(&self) -> usize {
        self.records.mapped_bytes()
    }

    pub(crate) fn owned_bytes(&self) -> usize {
        self.records.owned_bytes()
    }

    pub(crate) fn into_vec(self) -> Result<Vec<T>> {
        self.records.into_vec()
    }
}

pub(crate) fn open_regular_file(path: &Path) -> Result<(File, u64)> {
    let file = File::open(path).with_context(|| format!("failed to open {}", path.display()))?;
    let metadata = file
        .metadata()
        .with_context(|| format!("failed to stat {}", path.display()))?;
    if !metadata.is_file() {
        return Err(invalid_header_err(
            path,
            "snapshot file is not a regular file",
        ));
    }
    Ok((file, metadata.len()))
}

pub(crate) fn open_table<T: Pod>(
    path: &Path,
    expected_schema: u32,
    expected_kind: GeometryFileKind,
) -> Result<BinaryTable<T>> {
    let expected_record_size = u32::try_from(size_of::<T>()).context("record size overflow")?;
    let (file, file_len) = open_regular_file(path)?;
    // Safety: snapshot epoch files are immutable and published before the manifest.
    let mmap = unsafe { MmapOptions::new().map(&file) }
        .with_context(|| format!("failed to mmap {}", path.display()))?;
    if mmap.len() as u64 != file_len {
        return Err(invalid_header_err(path, "file size changed during open"));
    }

    let header = validate_header_bytes(
        path,
        &mmap,
        file_len,
        expected_schema,
        expected_kind,
        expected_record_size,
        false,
    )?;

    let payload_bytes = &mmap[GEOMETRY_FILE_HEADER_SIZE..];
    if (header.flags & GEOMETRY_FILE_FLAG_ZLIB) == 0 {
        bytemuck::try_cast_slice::<u8, T>(payload_bytes).map_err(|err| {
            invalid_header_err(path, &format!("unaligned or invalid record slice: {err}"))
        })?;
        return Ok(BinaryTable {
            header,
            records: Table::Mapped(mmap),
        });
    }

    let record_count = usize::try_from(header.record_count)
        .map_err(|_| invalid_header_err(path, "record count does not fit this platform"))?;
    let payload_size = usize::try_from(header.payload_size)
        .map_err(|_| invalid_header_err(path, "payload size does not fit this platform"))?;
    check_zlib_bounds(payload_bytes.len(), payload_size, MAX_DECODED_BYTES)
        .with_context(|| format!("invalid compressed payload in {}", path.display()))?;

    let mut records = Vec::<T>::new();
    records.try_reserve_exact(record_count).with_context(|| {
        format!(
            "failed to allocate {} records for {}",
            record_count,
            path.display()
        )
    })?;
    records.resize(record_count, T::zeroed());

    inflate_exact(payload_bytes, bytemuck::cast_slice_mut(&mut records))
        .with_context(|| format!("failed to decompress {}", path.display()))?;

    Ok(BinaryTable {
        header,
        records: Table::Owned(records),
    })
}

pub(crate) fn read_variable_payload(
    path: &Path,
    expected_schema: u32,
    expected_kind: GeometryFileKind,
    expected_record_size: u32,
) -> Result<(GeometryFileHeader, Vec<u8>)> {
    let (file, file_len) = open_regular_file(path)?;
    let mmap = unsafe { MmapOptions::new().map(&file) }
        .with_context(|| format!("failed to mmap {}", path.display()))?;
    if mmap.len() as u64 != file_len {
        return Err(invalid_header_err(path, "file size changed during open"));
    }

    let header = validate_header_bytes(
        path,
        &mmap,
        file_len,
        expected_schema,
        expected_kind,
        expected_record_size,
        true,
    )?;

    let payload_bytes = &mmap[GEOMETRY_FILE_HEADER_SIZE..];
    let payload_size = usize::try_from(header.payload_size)
        .map_err(|_| invalid_header_err(path, "payload size does not fit this platform"))?;
    if (header.flags & GEOMETRY_FILE_FLAG_ZLIB) == 0 {
        let mut out = Vec::new();
        out.try_reserve_exact(payload_size)
            .with_context(|| format!("failed to allocate payload for {}", path.display()))?;
        out.extend_from_slice(payload_bytes);
        return Ok((header, out));
    }

    check_zlib_bounds(payload_bytes.len(), payload_size, MAX_DECODED_BYTES)
        .with_context(|| format!("invalid compressed payload in {}", path.display()))?;
    let mut out = Vec::new();
    out.try_reserve_exact(payload_size)
        .with_context(|| format!("failed to allocate payload for {}", path.display()))?;
    out.resize(payload_size, 0);
    inflate_exact(payload_bytes, &mut out)
        .with_context(|| format!("failed to decompress {}", path.display()))?;
    Ok((header, out))
}

pub(crate) fn inspect_table_header(
    path: &Path,
    expected_schema: u32,
    expected_kind: GeometryFileKind,
    expected_record_size: u32,
    expected_record_count: Option<u64>,
) -> Result<GeometryFileHeader> {
    let (mut file, file_len) = open_regular_file(path)?;
    if file_len < GEOMETRY_FILE_HEADER_SIZE as u64 {
        return Err(invalid_header_err(path, "file is smaller than header"));
    }
    let mut header_bytes = [0u8; GEOMETRY_FILE_HEADER_SIZE];
    file.read_exact(&mut header_bytes)
        .with_context(|| format!("failed to read header of {}", path.display()))?;
    let header = validate_header_bytes(
        path,
        &header_bytes,
        file_len,
        expected_schema,
        expected_kind,
        expected_record_size,
        false,
    )?;
    if let Some(expected_count) = expected_record_count {
        if header.record_count != expected_count {
            return Err(invalid_header_err(path, "unexpected record count"));
        }
    }
    Ok(header)
}

fn validate_header_bytes(
    path: &Path,
    bytes: &[u8],
    file_len: u64,
    expected_schema: u32,
    expected_kind: GeometryFileKind,
    expected_record_size: u32,
    variable_payload: bool,
) -> Result<GeometryFileHeader> {
    if bytes.len() < GEOMETRY_FILE_HEADER_SIZE || file_len < GEOMETRY_FILE_HEADER_SIZE as u64 {
        return Err(invalid_header_err(path, "file is smaller than header"));
    }

    let header: GeometryFileHeader =
        bytemuck::pod_read_unaligned(&bytes[..GEOMETRY_FILE_HEADER_SIZE]);
    if header.magic != GEOMETRY_FILE_MAGIC {
        return Err(invalid_header_err(path, "bad magic"));
    }
    if !supported_geometry_schema(expected_schema) || header.schema_version != expected_schema {
        return Err(invalid_header_err(path, "unsupported schema version"));
    }
    if header.header_size as usize != GEOMETRY_FILE_HEADER_SIZE {
        return Err(invalid_header_err(path, "unexpected header size"));
    }
    if header.file_kind != expected_kind as u16 {
        return Err(invalid_header_err(path, "unexpected file kind"));
    }
    if (header.flags & !GEOMETRY_FILE_FLAG_ZLIB) != 0 {
        return Err(invalid_header_err(path, "unsupported file flags"));
    }
    if expected_record_size == 0 || header.record_size != expected_record_size {
        return Err(invalid_header_err(path, "unexpected record size"));
    }

    if variable_payload {
        if header.record_count != 1 || header.payload_size < u64::from(expected_record_size) {
            return Err(invalid_header_err(
                path,
                "invalid variable record count or payload size",
            ));
        }
    } else if !header
        .payload_size
        .is_multiple_of(u64::from(expected_record_size))
        || header
            .record_count
            .checked_mul(u64::from(expected_record_size))
            != Some(header.payload_size)
    {
        return Err(invalid_header_err(
            path,
            "invalid record count or payload size",
        ));
    }

    let stored = file_len - GEOMETRY_FILE_HEADER_SIZE as u64;
    if (header.flags & GEOMETRY_FILE_FLAG_ZLIB) == 0 {
        if stored != header.payload_size {
            return Err(invalid_header_err(
                path,
                "payload length is invalid: payload size does not match file size",
            ));
        }
        usize::try_from(header.payload_size)
            .ok()
            .and_then(|n| GEOMETRY_FILE_HEADER_SIZE.checked_add(n))
            .ok_or_else(|| invalid_header_err(path, "payload size does not fit this platform"))?;
    } else {
        let stored_usize = usize::try_from(stored)
            .map_err(|_| invalid_header_err(path, "stored payload size does not fit platform"))?;
        let payload_usize = usize::try_from(header.payload_size)
            .map_err(|_| invalid_header_err(path, "payload size does not fit platform"))?;
        check_zlib_bounds(stored_usize, payload_usize, MAX_DECODED_BYTES).map_err(|err| {
            invalid_header_err(path, &format!("payload length is invalid: {err}"))
        })?;
    }

    Ok(header)
}

fn invalid_header_err(path: &Path, reason: &str) -> anyhow::Error {
    GeometryReadError::InvalidHeader {
        path: path.to_path_buf(),
        reason: reason.to_string(),
    }
    .into()
}
