// SPDX-License-Identifier: MulanPSL-2.0

use thiserror::Error;

pub type Result<T> = std::result::Result<T, EccdbError>;

#[derive(Debug, Error)]
pub enum EccdbError {
    #[error("EccDB I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid Binary v3 magic")]
    InvalidMagic,
    #[error("unsupported Binary v3 version {major}.{minor} in {context}")]
    UnsupportedVersion {
        context: &'static str,
        major: u32,
        minor: u32,
    },
    #[error("unaligned Binary v3 offset {0:#x}")]
    UnalignedOffset(u64),
    #[error("Binary v3 header CRC mismatch")]
    HeaderCrcMismatch,
    #[error("Binary v3 chunk {0:#x} CRC mismatch")]
    ChunkCrcMismatch(u32),
    #[error("Binary v3 file XXH3-128 mismatch")]
    FileHashMismatch,
    #[error("missing Binary v3 chunk {0:#x}")]
    MissingChunk(u32),
    #[error(
        "Binary v3 {dependency} dependency hash mismatch: expected {expected:#x}, got {actual:#x}"
    )]
    DependencyHashMismatch {
        dependency: &'static str,
        expected: u64,
        actual: u64,
    },
    #[error("malformed Binary v3 data: {0}")]
    MalformedTable(&'static str),
    #[error("unsupported Binary v3 codec {0}")]
    UnsupportedCodec(u8),
    #[error("physical coordinate exceeds the signed 32-bit DBU range")]
    CoordinateOverflow,
}
