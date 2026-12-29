use anyhow::{ensure, Context, Result};
use flate2::{Decompress, FlushDecompress, Status};

#[cfg(target_pointer_width = "64")]
pub(crate) const MAX_DECODED_BYTES: usize = 4 * 1024 * 1024 * 1024;
#[cfg(not(target_pointer_width = "64"))]
pub(crate) const MAX_DECODED_BYTES: usize = 512 * 1024 * 1024;

#[cfg(target_pointer_width = "64")]
pub(crate) const MAX_HYDRATED_BYTES: usize = 8 * 1024 * 1024 * 1024;
#[cfg(not(target_pointer_width = "64"))]
pub(crate) const MAX_HYDRATED_BYTES: usize = 512 * 1024 * 1024;

/// DEFLATE's maximum theoretical compression ratio is 1032:1 (258 bytes per 2 bits).
/// Validate before allocating `decoded_len` bytes.
pub(crate) fn check_zlib_bounds(
    stored_len: usize,
    decoded_len: usize,
    max_decoded_bytes: usize,
) -> Result<()> {
    ensure!(stored_len > 0, "empty zlib stream");
    ensure!(
        decoded_len <= max_decoded_bytes,
        "decoded payload size {decoded_len} exceeds limit {max_decoded_bytes}"
    );
    ensure!(
        decoded_len / 1032 <= stored_len,
        "impossible zlib size ({decoded_len} decoded bytes from {stored_len} stored bytes)"
    );
    Ok(())
}

/// Decompress a single zlib stream that must decode to exactly `dst.len()` bytes
/// and consume all `src.len()` input bytes with a valid Adler32 checksum.
pub(crate) fn inflate_exact(src: &[u8], dst: &mut [u8]) -> Result<()> {
    ensure!(!src.is_empty(), "empty zlib stream");
    ensure!(dst.len() / 1032 <= src.len(), "impossible zlib size");

    let mut decoder = Decompress::new(true);
    let mut scratch = [0u8; 1];

    loop {
        let input = usize::try_from(decoder.total_in()).context("zlib input offset overflow")?;
        let output = usize::try_from(decoder.total_out()).context("zlib output offset overflow")?;
        ensure!(
            input <= src.len() && output <= dst.len(),
            "zlib stream state out of bounds"
        );

        let out = if output == dst.len() {
            &mut scratch[..]
        } else {
            &mut dst[output..]
        };

        let status = decoder
            .decompress(&src[input..], out, FlushDecompress::None)
            .context("zlib decompression failed")?;

        ensure!(
            decoder.total_out() <= dst.len() as u64,
            "excess decoded bytes in zlib stream"
        );

        if status == Status::StreamEnd {
            ensure!(
                decoder.total_in() == src.len() as u64,
                "trailing bytes after zlib stream"
            );
            ensure!(decoder.total_out() == dst.len() as u64, "short zlib output");
            return Ok(());
        }

        ensure!(
            decoder.total_in() != input as u64 || decoder.total_out() != output as u64,
            "truncated or stalled zlib stream"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use std::io::Write;

    fn compress(input: &[u8]) -> Vec<u8> {
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(input).unwrap();
        encoder.finish().unwrap()
    }

    #[test]
    fn inflate_exact_roundtrips_empty_and_nonempty_payloads() {
        let empty_compressed = compress(&[]);
        let mut empty_dst = Vec::new();
        inflate_exact(&empty_compressed, &mut empty_dst).unwrap();

        let payload: Vec<u8> = (0..10_000).map(|i| (i % 251) as u8).collect();
        let compressed = compress(&payload);
        let mut decoded = vec![0u8; payload.len()];
        inflate_exact(&compressed, &mut decoded).unwrap();
        assert_eq!(decoded, payload);
    }

    #[test]
    fn inflate_exact_rejects_empty_truncated_trailing_concatenated_and_wrong_length() {
        let payload = b"geometry snapshot payload repeated repeated repeated";
        let compressed = compress(payload);

        // Empty input stream
        assert!(inflate_exact(&[], &mut []).is_err());

        // Truncated Adler32 checksum (1 byte missing)
        let mut dst = vec![0u8; payload.len()];
        assert!(inflate_exact(&compressed[..compressed.len() - 1], &mut dst).is_err());

        // Corrupted checksum byte
        let mut bad_crc = compressed.clone();
        *bad_crc.last_mut().unwrap() ^= 0xff;
        assert!(inflate_exact(&bad_crc, &mut dst).is_err());

        // Trailing byte after valid stream
        let mut trailing = compressed.clone();
        trailing.push(0x00);
        assert!(inflate_exact(&trailing, &mut dst).is_err());

        // Concatenated second valid zlib stream
        let mut concatenated = compressed.clone();
        concatenated.extend_from_slice(&compress(b"second"));
        assert!(inflate_exact(&concatenated, &mut dst).is_err());

        // Decoded output shorter than dst
        let mut too_long = vec![0u8; payload.len() + 1];
        assert!(inflate_exact(&compressed, &mut too_long).is_err());

        // Decoded output longer than dst
        let mut too_short = vec![0u8; payload.len() - 1];
        assert!(inflate_exact(&compressed, &mut too_short).is_err());

        // Decoded output non-empty when dst is empty
        assert!(inflate_exact(&compressed, &mut []).is_err());

        // Impossible compression ratio
        assert!(check_zlib_bounds(1, 1032 * 2, MAX_DECODED_BYTES).is_err());
        assert!(inflate_exact(&compressed[..1], &mut vec![0u8; 4096]).is_err());
    }
}
