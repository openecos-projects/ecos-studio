"""Read fixed-outline evidence from the BinaryV3Schema.h wire layout."""

from binascii import crc32
from hashlib import sha256
import mmap
from pathlib import Path
import struct
import zlib

_HEADER = struct.Struct('<8s4H5Q2I')  # BinaryV3FileHeader, 64 bytes
_CHUNK = struct.Struct('<IHHBBHIQQQ')  # BinaryV3ChunkEntry, 40 bytes
_DESIGN_GLOBAL = 0x0006
_GLOBAL_SIZE = 208
_MAX_GLOBAL_SIZE = 1 << 20
_BOUNDS = struct.Struct('<8xi4x8i')  # DBU at 8, die at 16, core at 32

Bbox = tuple[int, int, int, int]


def _find_design_global(data: mmap.mmap) -> tuple[int, int, int, int, int]:
    magic, major, _, _, _, _, _, _, _, toc, count, header_crc = _HEADER.unpack_from(data)
    if magic != b'ECCDB\x03\x00\x00' or major != 3:
        raise ValueError('EccDB Binary v3 header magic or version is invalid')
    if crc32(data[:60]) != header_crc:
        raise ValueError('EccDB Binary v3 header CRC32 mismatch')
    if toc % 8 or toc < _HEADER.size or toc + count * _CHUNK.size != len(data):
        raise ValueError('EccDB Binary v3 TOC bounds or alignment are invalid')

    global_chunk = None
    previous_end = _HEADER.size
    types = set()
    for entry_offset in range(toc, len(data), _CHUNK.size):
        kind, schema, _, codec, _, _, stored_crc, offset, stored, raw = _CHUNK.unpack_from(data, entry_offset)
        if offset % 8 or offset < previous_end or offset + stored > toc:
            raise ValueError('EccDB Binary v3 chunk bounds or alignment are invalid')
        if kind in types:
            raise ValueError('EccDB Binary v3 contains duplicate chunks')
        types.add(kind)
        previous_end = offset + stored
        if kind == _DESIGN_GLOBAL:
            if (
                schema != 1
                or not _GLOBAL_SIZE <= raw <= _MAX_GLOBAL_SIZE
                or stored == 0
                or (codec == 0 and stored != raw)
            ):
                raise ValueError('EccDB DesignGlobalPod schema or size is invalid')
            global_chunk = (offset, stored, raw, codec, stored_crc)
    if global_chunk is None:
        raise ValueError('EccDB Binary v3 is missing DesignGlobalPod')
    return global_chunk


def _decode_global(payload: memoryview, codec: int, raw_size: int) -> bytes:
    if codec == 2:
        decoder = zlib.decompressobj()
        try:
            raw = decoder.decompress(payload, raw_size + 1)
        except zlib.error as exc:
            raise ValueError('EccDB DesignGlobalPod Zlib stream is invalid') from exc
        if not decoder.eof or decoder.unused_data or len(raw) != raw_size:
            raise ValueError('EccDB DesignGlobalPod Zlib stream or size is invalid')
        return raw
    if codec == 1:
        try:
            import zstandard
        except ImportError as exc:
            raise ValueError('EccDB DesignGlobalPod has unsupported codec Zstd (1)') from exc
        try:
            content_size = zstandard.frame_content_size(payload)
            if content_size not in (raw_size, zstandard.CONTENTSIZE_UNKNOWN, -1):
                raise ValueError('EccDB DesignGlobalPod Zstd size is invalid')
            raw = zstandard.ZstdDecompressor().decompress(
                payload, max_output_size=raw_size, allow_extra_data=False,
            )
        except zstandard.ZstdError as exc:
            raise ValueError('EccDB DesignGlobalPod Zstd stream is invalid') from exc
        if len(raw) != raw_size:
            raise ValueError('EccDB DesignGlobalPod Zstd size is invalid')
        return raw
    raise ValueError(f'EccDB DesignGlobalPod has unsupported codec {codec}')


def read_eccdb_geometry(path: Path) -> tuple[int, Bbox, Bbox, str]:
    with path.open('rb') as stream:
        if stream.seek(0, 2) < _HEADER.size:
            raise ValueError('EccDB Binary v3 header is truncated')
        with mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
            offset, stored, raw_size, codec, expected_crc = _find_design_global(data)
            with memoryview(data)[offset:offset + stored] as payload:
                if crc32(payload) != expected_crc:
                    raise ValueError('EccDB DesignGlobalPod chunk CRC32 mismatch')
                if codec == 0:
                    bounds = _BOUNDS.unpack_from(data, offset)
                else:
                    bounds = _BOUNDS.unpack_from(_decode_global(payload, codec, raw_size))
            return bounds[0], bounds[1:5], bounds[5:9], 'sha256:' + sha256(data).hexdigest()
