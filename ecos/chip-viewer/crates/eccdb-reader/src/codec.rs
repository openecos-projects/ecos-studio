// SPDX-License-Identifier: MulanPSL-2.0

use bytemuck::{Pod, Zeroable};
use eccdb_format::BinaryCodec;
use flate2::{Decompress, FlushDecompress, Status};

type DecodeResult<T> = std::result::Result<T, &'static str>;

#[repr(C, align(8))]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub(crate) struct AlignedBytes([u8; 8]);

pub(crate) fn decode(
    codec: BinaryCodec,
    stored: &[u8],
    raw_size: usize,
) -> DecodeResult<Vec<AlignedBytes>> {
    match codec {
        BinaryCodec::None => unreachable!("uncompressed data is mapped"),
        BinaryCodec::Zlib => zlib(stored, raw_size),
        BinaryCodec::Zstd => zstd(stored, raw_size),
    }
}

fn zlib(stored: &[u8], raw_size: usize) -> DecodeResult<Vec<AlignedBytes>> {
    let mut decoder = Decompress::new(true);
    let mut finished = false;
    decode_aligned(raw_size, |buf| {
        if finished {
            return Ok(0);
        }
        loop {
            let input = decoder.total_in() as usize;
            let output = decoder.total_out();
            let status = decoder
                .decompress(&stored[input..], buf, FlushDecompress::None)
                .map_err(|_| "invalid zlib stream")?;
            let written = (decoder.total_out() - output) as usize;
            finished = status == Status::StreamEnd;
            if finished && decoder.total_in() != stored.len() as u64 {
                return Err("trailing bytes in zlib stream");
            }
            if !finished && written == 0 && decoder.total_in() == input as u64 {
                return Err("truncated zlib stream");
            }
            if finished || written != 0 {
                return Ok(written);
            }
        }
    })
}

#[cfg(feature = "zstd")]
fn zstd(stored: &[u8], raw_size: usize) -> DecodeResult<Vec<AlignedBytes>> {
    use std::io::Read;

    // The high descriptor bits encode the content-size flag and the
    // single-segment flag. A Binary v3 frame must declare its content size.
    if stored
        .get(4)
        .is_none_or(|descriptor| descriptor & 0xe0 == 0)
    {
        return Err("missing zstd frame content size");
    }
    let mut decoder =
        ruzstd::decoding::StreamingDecoder::new(stored).map_err(|_| "invalid zstd frame header")?;
    if decoder.decoder.content_size() != raw_size as u64 {
        return Err("zstd frame content size mismatch");
    }
    let decoded = decode_aligned(raw_size, |buf| {
        decoder.read(buf).map_err(|_| "invalid zstd frame")
    })?;
    if !decoder.get_ref().is_empty() {
        return Err("trailing bytes in zstd frame");
    }
    if let Some(checksum) = decoder.decoder.get_checksum_from_data() {
        if decoder.decoder.get_calculated_checksum() != Some(checksum) {
            return Err("zstd frame checksum mismatch");
        }
    }
    Ok(decoded)
}

#[cfg(not(feature = "zstd"))]
fn zstd(_: &[u8], _: usize) -> DecodeResult<Vec<AlignedBytes>> {
    Err("zstd support disabled")
}

// Incremental allocation follows actual decoder output, and aligned storage
// guarantees the same alignment as an uncompressed map.
fn decode_aligned(
    raw_size: usize,
    mut read: impl FnMut(&mut [u8]) -> DecodeResult<usize>,
) -> DecodeResult<Vec<AlignedBytes>> {
    let mut words = Vec::<AlignedBytes>::new();
    let mut written = 0;
    while written < raw_size {
        let end = written + (raw_size - written).min(8192);
        let needed = end.div_ceil(8);
        words
            .try_reserve(needed - words.len())
            .map_err(|_| "decoded allocation exceeds host limits")?;
        words.resize(needed, AlignedBytes::zeroed());
        let bytes: &mut [u8] = bytemuck::cast_slice_mut(&mut words);
        let n = read(&mut bytes[written..end])?;
        if n == 0 {
            return Err("decoded chunk shorter than declared size");
        }
        written += n;
    }
    if read(&mut [0u8; 1])? != 0 {
        return Err("decoded chunk exceeds declared size");
    }
    Ok(words)
}
