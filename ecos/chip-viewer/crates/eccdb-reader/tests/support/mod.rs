// SPDX-License-Identifier: MulanPSL-2.0

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

use bytemuck::{bytes_of, cast_slice, Pod, Zeroable};
use eccdb_format::*;
use eccdb_reader::EccdbFile;
use flate2::{write::ZlibEncoder, Compression};
use xxhash_rust::xxh3::Xxh3;

pub const TECH_HASH: u64 = 123;
pub const LIB_HASH: u64 = 456;

pub struct TestFile(PathBuf);

impl TestFile {
    pub fn new(bytes: &[u8]) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        loop {
            let counter = NEXT.fetch_add(1, Ordering::Relaxed);
            let directory = option_env!("CARGO_TARGET_TMPDIR")
                .map(PathBuf::from)
                .unwrap_or_else(std::env::temp_dir);
            let path = directory.join(format!("eccdb-test-{}-{counter}.edb", std::process::id()));
            match OpenOptions::new().create_new(true).write(true).open(&path) {
                Ok(mut file) => {
                    let test = Self(path);
                    file.write_all(bytes).unwrap();
                    return test;
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => panic!("creating fixture {path:?}: {error}"),
            }
        }
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

pub fn open_snapshot(path: &Path) -> eccdb_reader::Result<EccdbFile> {
    // SAFETY: These fixtures are fully written before opening and never
    // edited while the reader is alive.
    unsafe { EccdbFile::open(path) }
}

pub struct Chunk {
    pub kind: u32,
    pub flags: u8,
    pub bytes: Vec<u8>,
    pub record_stride: u16,
}

impl Chunk {
    pub fn public(kind: BinaryV3ChunkType, bytes: Vec<u8>) -> Self {
        Self {
            kind: kind as u32,
            flags: 0,
            bytes,
            record_stride: 0,
        }
    }
}

pub fn file_bytes(chunks: &[Chunk], codec: BinaryCodec) -> Vec<u8> {
    let mut bytes = vec![0; size_of::<BinaryV3FileHeader>()];
    let mut entries = Vec::new();
    let mut hasher = Xxh3::new();
    for chunk in chunks {
        let stored = match codec {
            BinaryCodec::None => chunk.bytes.clone(),
            BinaryCodec::Zlib => {
                let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
                encoder.write_all(&chunk.bytes).unwrap();
                encoder.finish().unwrap()
            }
            BinaryCodec::Zstd => {
                // A single-segment frame with a 4-byte content size and one
                // uncompressed block. Production compressed frames are
                // exercised by the C++ golden exports.
                assert!(chunk.bytes.len() <= 128 * 1024);
                let len = chunk.bytes.len() as u32;
                let mut frame = vec![0x28, 0xb5, 0x2f, 0xfd, 0xa0];
                frame.extend(len.to_le_bytes());
                frame.extend(&((len << 3) | 1).to_le_bytes()[..3]);
                frame.extend(&chunk.bytes);
                frame
            }
        };
        let offset = bytes.len().next_multiple_of(8);
        bytes.resize(offset, 0);
        hasher.update(&stored);
        bytes.extend_from_slice(&stored);
        entries.push(BinaryV3ChunkEntry {
            chunk_type: chunk.kind,
            schema_major: 1,
            schema_minor: 1,
            codec: codec as u8,
            flags: chunk.flags,
            record_stride: chunk.record_stride,
            crc32: crc32fast::hash(&stored),
            file_offset: offset as u64,
            stored_bytes: stored.len() as u64,
            raw_bytes: chunk.bytes.len() as u64,
        });
    }
    let toc_offset = bytes.len().next_multiple_of(8);
    let toc = cast_slice(&entries);
    hasher.update(toc);
    bytes.resize(toc_offset, 0);
    bytes.extend_from_slice(toc);
    let hash = hasher.digest128();
    let head = BinaryV3FileHeader {
        magic: MAGIC,
        format_major: 3,
        format_minor: 1,
        domain_kind: BinaryDomainKind::Bundle as u16,
        flags: ENTITY64
            | if codec == BinaryCodec::None {
                VIEWER_MMAP
            } else {
                0
            },
        self_hash_lo: hash as u64,
        self_hash_hi: (hash >> 64) as u64,
        dep_tech_hash: TECH_HASH,
        dep_lib_hash: LIB_HASH,
        toc_offset: toc_offset as u64,
        chunk_count: entries.len() as u32,
        header_crc32: 0,
    };
    bytes[..size_of::<BinaryV3FileHeader>()].copy_from_slice(bytes_of(&head));
    fix_header_crc(&mut bytes);
    bytes
}

pub fn fix_header_crc(bytes: &mut [u8]) {
    let crc = crc32fast::hash(&bytes[..60]);
    bytes[60..64].copy_from_slice(&crc.to_le_bytes());
}

pub fn toc_offset(bytes: &[u8]) -> usize {
    u64::from_le_bytes(bytes[48..56].try_into().unwrap()) as usize
}

pub fn rect(xl: i32, yl: i32, xh: i32, yh: i32) -> RectPod {
    RectPod { xl, yl, xh, yh }
}

pub struct Sections(Vec<u8>);

impl Sections {
    pub fn new<T: Pod>() -> Self {
        Self(vec![0; size_of::<T>()])
    }

    pub fn add(&mut self, bytes: &[u8]) -> ByteRange {
        let offset = self.0.len().next_multiple_of(8);
        self.0.resize(offset, 0);
        self.0.extend_from_slice(bytes);
        ByteRange {
            offset: offset as u64,
            size: bytes.len() as u64,
        }
    }

    pub fn table<T: Pod>(&mut self, rows: &[T]) -> PodTable {
        self.strided(rows, 0)
    }

    pub fn strided<T: Pod>(&mut self, rows: &[T], extension: usize) -> PodTable {
        let stride = size_of::<T>() + extension;
        let mut bytes = Vec::new();
        for row in rows {
            bytes.extend_from_slice(bytes_of(row));
            bytes.resize(bytes.len() + extension, 0x55);
        }
        PodTable {
            offset: self.add(&bytes).offset,
            count: rows.len() as u32,
            stride: stride as u32,
        }
    }

    pub fn finish(mut self, head: impl Pod) -> Vec<u8> {
        let head = bytes_of(&head);
        self.0[..head.len()].copy_from_slice(head);
        self.0
    }
}

pub fn fixture() -> Vec<Chunk> {
    fixture_with_analysis("M1", Some(2), 120)
}

pub fn fixture_with_analysis(layer_name: &str, drc_type: Option<u32>, clock_x: i32) -> Vec<Chunk> {
    use BinaryV3ChunkType as Kind;

    let mut symbols = Sections::new::<SymbolTableHeader>();
    let ranges = symbols.strided(
        &[
            SymbolRange::zeroed(),
            SymbolRange {
                offset: 0,
                length: 3,
                reserved: 0,
            },
            SymbolRange {
                offset: 3,
                length: 7,
                reserved: 0,
            },
            SymbolRange {
                offset: 10,
                length: layer_name.len() as u32,
                reserved: 0,
            },
        ],
        8,
    );
    let arena = symbols.add(format!("topspacing{layer_name}").as_bytes());
    let symbols = symbols.finish(SymbolTableHeader {
        ranges,
        arena,
        design_symbol_count: 4,
        reserved: 0,
    });

    let mut layer = TechLayerPod::zeroed();
    layer.name_sym = 3;
    layer.id = 7;
    layer.width = 95;
    let mut layer_bytes = bytes_of(&layer).to_vec();
    layer_bytes.extend([0; 8]);

    let mut render = Sections::new::<RenderLayerHeader>();
    let extent = rect(i32::MIN, i32::MIN, i32::MAX, i32::MAX);
    let mut categories = [0; 32];
    categories[RenderDrawingCategory::NetSignal.index()] = 3;
    let layers = render.table(&[RenderLayerDirectoryEntry {
        layer_id: 7,
        shape_count: 3,
        record_offset: 0,
        layer_bbox: extent,
        category_counts: categories,
    }]);
    let shapes = render.strided(
        &[
            RenderShapePod {
                shape_id: 1,
                bbox: rect(i32::MIN, i32::MIN, -1, -1),
                owner_index: 0,
                packed_meta: 4 << 8,
                payload_or_aux: 0,
            },
            RenderShapePod {
                shape_id: 2,
                bbox: rect(0, 0, 5, 5),
                owner_index: 0,
                packed_meta: 1 | (6 << 3) | (4 << 8) | (1 << 13) | (0x3ffff << 14),
                payload_or_aux: 2 << 32,
            },
            RenderShapePod {
                shape_id: 3,
                bbox: rect(10, 10, i32::MAX, i32::MAX),
                owner_index: 0,
                packed_meta: 4 << 8,
                payload_or_aux: 0,
            },
        ],
        8,
    );
    let points = render.table(&[PointPod { x: 0, y: 0 }, PointPod { x: 5, y: 5 }]);
    let owners = render.table(&[RenderOwnerPod {
        entity_id: 7,
        object_index: NO_INDEX,
        r#type: 6,
        reserved: [0; 3],
    }]);
    let render = render.finish(RenderLayerHeader {
        layers,
        shapes,
        points,
        owners,
    });

    let mut overview = Sections::new::<OverviewHeader>();
    let mut tile = OverviewTilePod::zeroed();
    tile.layer = 7;
    tile.kind = 1;
    tile.lod = 2;
    tile.shape_count = 1;
    tile.bounds = rect(0, 0, 16384, 16384);
    tile.occupied = rect(0, 0, 16384, 16384);
    tile.occupancy = [1, 0, 0, 1 << 63];
    let records = overview.strided(&[tile], 8);
    let overview = overview.finish(OverviewHeader {
        records,
        base_tile_size: 4096,
        reserved: 0,
    });

    let mut drc = Sections::new::<DrcHeader>();
    let violation = drc_type.map(|type_sym| DrcViolationPod {
        bbox: rect(10, 20, 40, 50),
        type_sym,
        layer_sym: 3,
        net_first: 0,
        net_count: 2,
        required_size: 20,
        flags: 1,
    });
    let violations = drc.table(violation.as_slice());
    let net_indices = drc.table(&[-1i32, 0]);
    let drc = drc.finish(DrcHeader {
        violations,
        net_indices,
    });

    let mut clock = Sections::new::<ClockTreeMetaRecord>();
    let mut clock_row = ClockRecord::zeroed();
    clock_row.name_size = 3;
    let mut node = ClockNodeRecord::zeroed();
    node.x = clock_x;
    clock.table(&[clock_row]);
    clock.table(&[0u32]);
    clock.table(&[node]);
    clock.table(&[ClockEdgeRecord::zeroed()]);
    clock.table(&[ClockTimingRecord::zeroed()]);
    clock.add(b"clk");
    let clock = clock.finish(ClockTreeMetaRecord {
        schema_version: 1,
        dbu_per_micron: 1000,
        clock_count: 1,
        root_count: 1,
        node_count: 1,
        edge_count: 1,
        timing_count: 1,
        string_size: 3,
        ..ClockTreeMetaRecord::zeroed()
    });

    vec![
        Chunk::public(Kind::SymbolTable, symbols),
        Chunk {
            record_stride: 56,
            ..Chunk::public(Kind::TechLayersPod, layer_bytes)
        },
        Chunk::public(Kind::RenderLayerShapesPod, render),
        Chunk::public(Kind::OverviewTilesPod, overview),
        Chunk::public(Kind::PackDrcPod, drc),
        Chunk::public(Kind::PackClockTreePod, clock),
        Chunk::public(Kind::TechRulesOpaque, vec![1, 2, 3]),
        Chunk {
            kind: 0x8888,
            flags: OPTIONAL,
            bytes: vec![0x55],
            record_stride: 0,
        },
    ]
}
