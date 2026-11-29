// SPDX-License-Identifier: MulanPSL-2.0

use eccdb_format::{BinaryV3ChunkType, OverviewHeader, OverviewTilePod};

use crate::{table::header, EccdbError, EccdbFile, PodTableView, Result};

/// The persisted multi-LOD tile pyramid and large-shape summaries.
#[derive(Debug, Clone, Copy)]
pub struct OverviewView<'a> {
    pub base_tile_size: i64,
    pub records: PodTableView<'a, OverviewTilePod>,
}

impl EccdbFile {
    pub fn overview(&self) -> Result<OverviewView<'_>> {
        let bytes = self.raw_chunk(BinaryV3ChunkType::OverviewTilesPod)?;
        let head = header::<OverviewHeader>(bytes)?;
        if head.base_tile_size <= 0 {
            return Err(EccdbError::MalformedTable("overview base tile size"));
        }
        let records = PodTableView::<OverviewTilePod>::new(bytes, head.records)?;
        if !records.iter().map(group_key).is_sorted() {
            return Err(EccdbError::MalformedTable("overview record order"));
        }
        Ok(OverviewView {
            base_tile_size: head.base_tile_size,
            records,
        })
    }
}

impl<'a> OverviewView<'a> {
    pub fn totals(&self, lod: u8) -> PodTableView<'a, OverviewTilePod> {
        self.group(0, lod, 0)
    }

    pub fn tiles(&self, lod: u8, layer_id: u64) -> PodTableView<'a, OverviewTilePod> {
        self.group(1, lod, layer_id)
    }

    pub fn large_shapes(&self, lod: u8, layer_id: u64) -> PodTableView<'a, OverviewTilePod> {
        self.group(2, lod, layer_id)
    }

    fn group(&self, kind: u8, lod: u8, layer_id: u64) -> PodTableView<'a, OverviewTilePod> {
        let key = (kind, lod, layer_id);
        let first = self.records.partition_point(|row| group_key(row) < key);
        let end = self.records.partition_point(|row| group_key(row) <= key);
        self.records
            .subrange(first as u32, (end - first) as u32)
            .expect("overview range")
    }
}

fn group_key(row: &OverviewTilePod) -> (u8, u8, u64) {
    (row.kind, row.lod, row.layer)
}
