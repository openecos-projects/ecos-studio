"""Actual ECC geometry evidence and fixed-outline constraints."""
from binascii import crc32
import struct
import zlib
from pathlib import Path

import pytest
import zstandard

from ecos_agent.hashing import canonical_sha256, file_sha256
from ecos_agent.optimization.geometry import read_terminal_geometry, validate_fixed_geometry

HEADER = struct.Struct('<QIIHHIQQQQ')
SHAPE = struct.Struct('<QIHBBH2xIQII4i')
OWNER = struct.Struct('<BBH4xQIIIII4x')


def write_snapshot(root: Path, *, die=(0, 0, 1000, 1000), core=(100, 100, 900, 900), dbu=1000, step='filler_ecc'):
    directory = root / step / 'output/geometry'
    directory.mkdir(parents=True, exist_ok=True)
    for name, kind, record, values in (
        ('shapes', 2, SHAPE, [SHAPE.pack(i + 1, 1, 0, 3, 1, 0, i, 0, 0, 0, *bbox) for i, bbox in enumerate((die, core))]),
        ('owners', 4, OWNER, [OWNER.pack(t, 0, 0, 0, 0, 0, 0, 0, 0) for t in (1, 2)]),
    ):
        payload = b''.join(values)
        (directory / f'{name}.bin').write_bytes(HEADER.pack(0x454347454f4d3031, 1, 56, kind, 0, record.size, len(values), len(payload), 0, 0) + payload)
    (directory / 'geometry.manifest').write_text(f'schema_version=1\ndbu_per_micron={dbu}\nshape_count=2\nowner_count=2\nshapes=shapes.bin\nowners=owners.bin\n')
    return directory


def test_actual_geometry_and_evidence_hash(tmp_path):
    directory = write_snapshot(tmp_path)
    geometry = read_terminal_geometry(tmp_path)
    assert geometry.die_bbox == (0, 0, 1000, 1000)
    assert geometry.core_bbox == (100, 100, 900, 900)
    assert geometry.dbu_per_micron == 1000
    assert len(geometry.evidence_refs) == 3
    (directory / 'geometry.manifest').write_text((directory / 'geometry.manifest').read_text() + 'design_name=changed\n')
    changed = read_terminal_geometry(tmp_path)
    assert geometry.evidence_sha256 != changed.evidence_sha256
    validate_fixed_geometry(geometry, changed)


@pytest.mark.parametrize('kwargs', [dict(die=(0, 0, 500, 2000)), dict(die=(1, 0, 1001, 1000)), dict(core=(101, 100, 901, 900)), dict(dbu=2000)])
def test_shape_translation_core_and_units_changes_rejected(tmp_path, kwargs):
    write_snapshot(tmp_path)
    original = read_terminal_geometry(tmp_path)
    write_snapshot(tmp_path, **kwargs)
    with pytest.raises(ValueError, match='geometry'):
        validate_fixed_geometry(original, read_terminal_geometry(tmp_path))


def test_missing_geometry_never_satisfies_fixed_policy(tmp_path):
    assert read_terminal_geometry(tmp_path) is None
    with pytest.raises(ValueError, match='missing'):
        validate_fixed_geometry(None, None)


@pytest.mark.parametrize('mutation', ['version', 'truncated', 'duplicate', 'outside', 'symlink', 'parent_symlink', 'units', 'bounds'])
def test_invalid_or_unsafe_evidence_rejected(tmp_path, mutation):
    directory = write_snapshot(tmp_path)
    manifest = directory / 'geometry.manifest'
    if mutation == 'version':
        manifest.write_text(manifest.read_text().replace('schema_version=1', 'schema_version=2'))
    elif mutation == 'truncated':
        (directory / 'shapes.bin').write_bytes(b'bad')
    elif mutation == 'duplicate':
        manifest.write_text(manifest.read_text() + 'dbu_per_micron=1000\n')
    elif mutation == 'outside':
        manifest.write_text(manifest.read_text().replace('shapes=shapes.bin', 'shapes=../shapes.bin'))
    elif mutation == 'symlink':
        target = directory / 'shapes.bin'
        target.rename(directory / 'target.bin')
        target.symlink_to(directory / 'target.bin')
    elif mutation == 'parent_symlink':
        directory.rename(directory.with_name('target'))
        directory.symlink_to(directory.with_name('target'), target_is_directory=True)
    elif mutation == 'units':
        write_snapshot(tmp_path, dbu=0)
    else:
        write_snapshot(tmp_path, core=(100, 100, 1200, 900))
    with pytest.raises(ValueError):
        read_terminal_geometry(tmp_path)


from tests.optimization.observation_support import frozen_workspace


def test_terminal_binds_geometry_and_legacy_serialization(frozen_workspace):
    from ecos_agent.optimization.observations import build_terminal_observation
    from ecos_agent.optimization.observation_contracts import TerminalObservation
    legacy = build_terminal_observation(frozen_workspace)
    assert 'geometry' not in legacy.model_dump(mode='json')
    write_snapshot(frozen_workspace)
    observation = build_terminal_observation(frozen_workspace)
    assert observation.geometry is not None
    assert observation.evidence_manifest_sha256 != legacy.evidence_manifest_sha256
    assert TerminalObservation.model_validate_json(observation.model_dump_json()) == observation
    write_snapshot(frozen_workspace, core=(110, 100, 910, 900))
    changed = build_terminal_observation(frozen_workspace)
    assert observation.evidence_manifest_sha256 != changed.evidence_manifest_sha256


ECCDB_REF = 'filler_ecc/output/design.edb'


def eccdb_snapshot(*, codec=0, core=(100, 100, 900, 900), chunk_type=6, raw_size=208):
    # BinaryV3Schema.h: DesignGlobalPod is 208 B with die/core at 16/32,
    # followed by 32 category counts and four uint64 totals.
    raw = struct.pack('<IIii8i32I4Q', 1, 2, 1000, 5, -10, -20, 1000, 1000, *core, *range(36))
    raw = raw[:raw_size].ljust(raw_size, b'\xa5')
    if codec == 1:
        stored = zstandard.ZstdCompressor().compress(raw)
    elif codec == 2:
        stored = zlib.compress(raw)
    else:
        stored = raw
    toc = (64 + len(stored) + 7) & ~7
    header = struct.pack('<8s4H5QI', b'ECCDB\x03\x00\x00', 3, 0, 4, 1, 0, 0, 0, 0, toc, 1)
    entry = struct.pack(
        '<IHHBBHIQQQ', chunk_type, 1, int(raw_size > 208), codec, 0,
        max(208, raw_size), crc32(stored), 64, len(stored), len(raw),
    )
    return bytearray(header + struct.pack('<I', crc32(header)) + stored + bytes(toc - 64 - len(stored)) + entry)


def write_eccdb(root, data, *, step='filler_ecc'):
    path = root / step / 'output/design.edb'
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


@pytest.mark.parametrize('codec', [0, 1, 2], ids=['None', 'Zstd', 'Zlib'])
@pytest.mark.parametrize('raw_size', [208, 224])
def test_binary_v3_geometry(tmp_path, codec, raw_size):
    path = write_eccdb(tmp_path, eccdb_snapshot(codec=codec, raw_size=raw_size))
    geometry = read_terminal_geometry(tmp_path)
    assert geometry.dbu_per_micron == 1000
    assert geometry.die_bbox == (-10, -20, 1000, 1000)
    assert geometry.core_bbox == (100, 100, 900, 900)
    assert geometry.evidence_refs == (ECCDB_REF,)
    assert geometry.evidence_sha256 == canonical_sha256({ECCDB_REF: file_sha256(path)})
    write_eccdb(tmp_path, eccdb_snapshot(codec=2 if codec == 0 else 0))
    changed = read_terminal_geometry(tmp_path)
    assert geometry.evidence_sha256 != changed.evidence_sha256
    validate_fixed_geometry(geometry, changed)


@pytest.mark.parametrize('codec', [0, 1, 2], ids=['None', 'Zstd', 'Zlib'])
def test_binary_v3_rejects_short_design_global(tmp_path, codec):
    write_eccdb(tmp_path, eccdb_snapshot(codec=codec, raw_size=207))
    with pytest.raises(ValueError, match='DesignGlobalPod schema or size'):
        read_terminal_geometry(tmp_path)


@pytest.mark.parametrize(('raw_size', 'message'), [
    (208, 'Zlib stream or size'),
    (225, 'Zlib stream or size'),
    ((1 << 20) + 1, 'DesignGlobalPod schema or size'),
])
def test_binary_v3_rejects_invalid_zlib_raw_size(tmp_path, raw_size, message):
    data = eccdb_snapshot(codec=2, raw_size=224)
    toc = struct.unpack_from('<Q', data, 48)[0]
    struct.pack_into('<Q', data, toc + 32, raw_size)
    write_eccdb(tmp_path, data)
    with pytest.raises(ValueError, match=message):
        read_terminal_geometry(tmp_path)


def test_binary_v3_precedence_and_legacy_fallback(tmp_path):
    assert read_terminal_geometry(tmp_path) is None
    write_snapshot(tmp_path, dbu=2000)
    legacy = read_terminal_geometry(tmp_path)
    assert legacy.dbu_per_micron == 2000
    path = write_eccdb(tmp_path, eccdb_snapshot())
    assert read_terminal_geometry(tmp_path).dbu_per_micron == 1000
    path.unlink()
    assert read_terminal_geometry(tmp_path) == legacy


@pytest.mark.parametrize(('mutation', 'message'), [
    ('magic', 'magic or version'),
    ('major', 'magic or version'),
    ('header_crc', 'header CRC32'),
    ('chunk_crc', 'chunk CRC32'),
    ('short_header', 'header is truncated'),
    ('truncated_toc', 'TOC bounds'),
    ('unaligned_toc', 'TOC bounds or alignment'),
    ('unaligned_chunk', 'chunk bounds or alignment'),
    ('overlapping_toc', 'chunk bounds or alignment'),
    ('missing_global', 'missing DesignGlobalPod'),
    ('outside', 'core bounds must lie inside die bounds'),
    ('bad_zlib', 'Zlib stream'),
    ('unknown_codec', 'unsupported codec'),
])
def test_invalid_binary_v3_evidence_fails_closed(tmp_path, mutation, message):
    write_snapshot(tmp_path)
    data = eccdb_snapshot(
        core=(100, 100, 1200, 900) if mutation == 'outside' else (100, 100, 900, 900),
        chunk_type=5 if mutation == 'missing_global' else 6,
        codec=2 if mutation == 'bad_zlib' else 7 if mutation == 'unknown_codec' else 0,
    )
    toc = struct.unpack_from('<Q', data, 48)[0]
    if mutation == 'magic':
        data[0] ^= 1
    elif mutation == 'major':
        data[8] = 2
    elif mutation == 'header_crc':
        data[60] ^= 1
    elif mutation == 'chunk_crc':
        data[64] ^= 1
    elif mutation == 'short_header':
        del data[20:]
    elif mutation == 'truncated_toc':
        data.pop()
    elif mutation == 'unaligned_toc':
        struct.pack_into('<Q', data, 48, toc - 1)
        struct.pack_into('<I', data, 60, crc32(data[:60]))
    elif mutation == 'unaligned_chunk':
        struct.pack_into('<Q', data, toc + 16, 65)
    elif mutation == 'overlapping_toc':
        struct.pack_into('<Q', data, toc + 24, toc - 63)
    elif mutation == 'bad_zlib':
        data[64] ^= 1
        stored = struct.unpack_from('<Q', data, toc + 24)[0]
        struct.pack_into('<I', data, toc + 12, crc32(data[64:64 + stored]))
    write_eccdb(tmp_path, data)
    with pytest.raises(ValueError, match=message):
        read_terminal_geometry(tmp_path)


def test_numbered_filler_binary_preferred(tmp_path):
    write_eccdb(tmp_path, eccdb_snapshot())
    write_eccdb(tmp_path, eccdb_snapshot(), step='9_filler_ecc')
    path = write_eccdb(
        tmp_path, eccdb_snapshot(codec=1, core=(110, 110, 890, 890)), step='12_filler_ecc',
    )
    geometry = read_terminal_geometry(tmp_path)
    ref = path.relative_to(tmp_path).as_posix()
    assert geometry.core_bbox == (110, 110, 890, 890)
    assert geometry.evidence_refs == (ref,)
    assert geometry.evidence_sha256 == canonical_sha256({ref: file_sha256(path)})


def test_numbered_filler_legacy_fallback(tmp_path):
    write_eccdb(tmp_path, eccdb_snapshot())
    directory = write_snapshot(tmp_path, dbu=2000, step='12_filler_ecc')
    geometry = read_terminal_geometry(tmp_path)
    assert geometry.dbu_per_micron == 2000
    assert geometry.evidence_refs == tuple(
        (directory / name).relative_to(tmp_path).as_posix()
        for name in ('geometry.manifest', 'shapes.bin', 'owners.bin')
    )
