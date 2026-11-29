// SPDX-License-Identifier: MulanPSL-2.0

use std::{borrow::Cow, fs::File, path::Path, sync::OnceLock};

use eccdb_format::{
    BinaryCodec, BinaryDomainKind, BinaryV3ChunkEntry, BinaryV3ChunkType, BinaryV3FileHeader, MAGIC,
};
use memmap2::Mmap;
use xxhash_rust::xxh3::Xxh3;

use crate::{
    codec::{self, AlignedBytes},
    table::byte_range,
    EccdbError, Result,
};

#[derive(Debug, Default)]
struct ChunkState {
    crc_valid: OnceLock<bool>,
    decoded: OnceLock<std::result::Result<Vec<AlignedBytes>, &'static str>>,
}

/// A read-only memory map of a Binary v3 snapshot.
#[derive(Debug)]
pub struct EccdbFile {
    mmap: Mmap,
    header: BinaryV3FileHeader,
    public_chunks: [Option<usize>; BinaryV3ChunkType::PackClockTreePod as usize + 1],
    chunks: Vec<ChunkState>,
}

impl EccdbFile {
    /// Maps a snapshot and validates its header and TOC. Payload integrity is
    /// checked on first access or by an explicit call to [Self::verify_file_hash].
    ///
    /// # Safety
    ///
    /// The caller must ensure the mapped file is neither modified nor truncated
    /// for the lifetime of the returned file. Publish new snapshots by replacing
    /// the path with a new file, keeping the existing mapped file immutable.
    pub unsafe fn open(path: impl AsRef<Path>) -> Result<Self> {
        let file = File::open(path)?;
        if file.metadata()?.len() < size_of::<BinaryV3FileHeader>() as u64 {
            return Err(EccdbError::MalformedTable("truncated file header"));
        }
        // SAFETY: The caller guarantees that the backing file stays immutable.
        let mmap = unsafe { Mmap::map(&file)? };
        let header = *mmap
            .get(..size_of::<BinaryV3FileHeader>())
            .and_then(|bytes| bytemuck::try_from_bytes::<BinaryV3FileHeader>(bytes).ok())
            .ok_or(EccdbError::MalformedTable("file header"))?;
        if header.magic != MAGIC {
            return Err(EccdbError::InvalidMagic);
        }
        if header.format_major != 3 {
            return Err(EccdbError::UnsupportedVersion {
                context: "container",
                major: header.format_major.into(),
                minor: header.format_minor.into(),
            });
        }
        if crc32fast::hash(&mmap[..std::mem::offset_of!(BinaryV3FileHeader, header_crc32)])
            != header.header_crc32
        {
            return Err(EccdbError::HeaderCrcMismatch);
        }
        if BinaryDomainKind::from_raw(header.domain_kind).is_none() {
            return Err(EccdbError::MalformedTable("domain kind"));
        }
        let start = header.toc_offset;
        let length = u64::from(header.chunk_count) * size_of::<BinaryV3ChunkEntry>() as u64;
        if !start.is_multiple_of(8) {
            return Err(EccdbError::UnalignedOffset(start));
        }
        if start < size_of::<BinaryV3FileHeader>() as u64
            || start.checked_add(length) != Some(mmap.len() as u64)
        {
            return Err(EccdbError::MalformedTable("TOC bounds"));
        }
        let entries: &[BinaryV3ChunkEntry] = bytemuck::try_cast_slice(&mmap[start as usize..])
            .map_err(|_| EccdbError::MalformedTable("TOC layout"))?;
        let mut public_chunks = [None; BinaryV3ChunkType::PackClockTreePod as usize + 1];
        let mut types = std::collections::HashSet::new();
        let mut previous_end = size_of::<BinaryV3FileHeader>() as u64;

        for (index, entry) in entries.iter().enumerate() {
            let offset = entry.file_offset;
            if !offset.is_multiple_of(8) {
                return Err(EccdbError::UnalignedOffset(offset));
            }
            if offset < previous_end || offset > start || entry.stored_bytes > start - offset {
                return Err(EccdbError::MalformedTable("chunk bounds or order"));
            }
            previous_end = offset + entry.stored_bytes;
            if !types.insert(entry.chunk_type) {
                return Err(EccdbError::MalformedTable("duplicate chunk type"));
            }
            let Some(kind) = BinaryV3ChunkType::from_raw(entry.chunk_type) else {
                if entry.optional() {
                    continue;
                }
                return Err(EccdbError::MalformedTable("unknown required chunk type"));
            };
            if kind.is_opaque() {
                continue;
            }
            if entry.schema_major != 1 {
                if entry.optional() {
                    continue;
                }
                return Err(EccdbError::UnsupportedVersion {
                    context: "chunk",
                    major: entry.schema_major.into(),
                    minor: entry.schema_minor.into(),
                });
            }
            if BinaryCodec::from_raw(entry.codec).is_none() {
                if entry.optional() {
                    continue;
                }
                return Err(EccdbError::UnsupportedCodec(entry.codec));
            }
            if (header.viewer_mmap() && entry.codec != BinaryCodec::None as u8)
                || (entry.codec == BinaryCodec::None as u8 && entry.raw_bytes != entry.stored_bytes)
                || entry.raw_bytes > isize::MAX as u64
            {
                return Err(EccdbError::MalformedTable("chunk codec or raw length"));
            }
            public_chunks[entry.chunk_type as usize] = Some(index);
        }

        Ok(Self {
            mmap,
            header,
            public_chunks,
            chunks: (0..header.chunk_count)
                .map(|_| ChunkState::default())
                .collect(),
        })
    }

    pub fn header(&self) -> &BinaryV3FileHeader {
        &self.header
    }

    /// Raw TOC entries, including skipped opaque and optional entries.
    pub fn entries(&self) -> &[BinaryV3ChunkEntry] {
        bytemuck::cast_slice(&self.mmap[self.header.toc_offset as usize..])
    }

    pub fn entry(&self, kind: BinaryV3ChunkType) -> Option<&BinaryV3ChunkEntry> {
        self.chunk_index(kind).map(|index| &self.entries()[index])
    }

    pub fn mapped_bytes(&self) -> &[u8] {
        &self.mmap
    }

    /// Returns a borrowed view into the map or into the cached decompression.
    pub fn chunk_bytes(&self, kind: BinaryV3ChunkType) -> Result<Cow<'_, [u8]>> {
        self.raw_chunk(kind).map(Cow::Borrowed)
    }

    pub(crate) fn raw_chunk(&self, kind: BinaryV3ChunkType) -> Result<&[u8]> {
        let index = self
            .chunk_index(kind)
            .ok_or(EccdbError::MissingChunk(kind as u32))?;
        let entry = &self.entries()[index];
        let state = &self.chunks[index];
        let stored = self.stored(entry);
        if !state
            .crc_valid
            .get_or_init(|| crc32fast::hash(stored) == entry.crc32)
        {
            return Err(EccdbError::ChunkCrcMismatch(entry.chunk_type));
        }
        let codec =
            BinaryCodec::from_raw(entry.codec).ok_or(EccdbError::UnsupportedCodec(entry.codec))?;
        if codec == BinaryCodec::None {
            return Ok(stored);
        }
        if codec == BinaryCodec::Zstd && !cfg!(feature = "zstd") {
            return Err(EccdbError::UnsupportedCodec(entry.codec));
        }
        let raw_size = entry.raw_bytes as usize;
        let decoded = state
            .decoded
            .get_or_init(|| codec::decode(codec, stored, raw_size));
        match decoded {
            Ok(words) => Ok(&bytemuck::cast_slice(words)[..raw_size]),
            Err(message) => Err(EccdbError::MalformedTable(message)),
        }
    }

    /// Hashes all stored payloads in TOC order, then the serialized TOC.
    pub fn verify_file_hash(&self) -> Result<()> {
        let mut hasher = Xxh3::new();
        for entry in self.entries() {
            hasher.update(self.stored(entry));
        }
        hasher.update(&self.mmap[self.header.toc_offset as usize..]);
        let hash =
            u128::from(self.header.self_hash_hi) << 64 | u128::from(self.header.self_hash_lo);
        if hasher.digest128() != hash {
            return Err(EccdbError::FileHashMismatch);
        }
        Ok(())
    }

    /// Matches both dependency fingerprints against the values in the header.
    /// Pass zero for an absent dependency.
    pub fn validate_dependencies(&self, tech_hash: u64, lib_hash: u64) -> Result<()> {
        for (dependency, expected, actual) in [
            ("technology", self.header.dep_tech_hash, tech_hash),
            ("library", self.header.dep_lib_hash, lib_hash),
        ] {
            if expected != actual {
                return Err(EccdbError::DependencyHashMismatch {
                    dependency,
                    expected,
                    actual,
                });
            }
        }
        Ok(())
    }

    fn chunk_index(&self, kind: BinaryV3ChunkType) -> Option<usize> {
        self.public_chunks.get(kind as usize).copied().flatten()
    }

    fn stored(&self, entry: &BinaryV3ChunkEntry) -> &[u8] {
        byte_range(&self.mmap, entry.file_offset, entry.stored_bytes).expect("validated TOC range")
    }
}
