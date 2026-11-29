// SPDX-License-Identifier: MulanPSL-2.0

use bytemuck::Pod;
use eccdb_format::{
    BinaryV3ChunkType, ClockEdgeRecord, ClockNodeRecord, ClockRecord, ClockTimingRecord,
    ClockTreeMetaRecord, DrcHeader, DrcViolationPod, PodTable,
};

use crate::{
    table::{byte_range, header},
    EccdbError, EccdbFile, PodTableView, Result, SymbolTableView,
};

#[derive(Debug, Clone, Copy)]
pub struct DrcPack<'a> {
    pub violations: PodTableView<'a, DrcViolationPod>,
    pub net_indices: PodTableView<'a, i32>,
    pub symbols: SymbolTableView<'a>,
}

impl<'a> DrcPack<'a> {
    pub fn violation_nets(&self, violation: &DrcViolationPod) -> Result<PodTableView<'a, i32>> {
        self.net_indices
            .subrange(violation.net_first, violation.net_count)
    }

    pub fn violation_names(
        &self,
        violation: &DrcViolationPod,
    ) -> Result<(Option<&'a str>, Option<&'a str>)> {
        Ok((
            self.symbols.get(violation.type_sym)?,
            self.symbols.get(violation.layer_sym)?,
        ))
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ClockTreePack<'a> {
    pub meta: &'a ClockTreeMetaRecord,
    pub clocks: PodTableView<'a, ClockRecord>,
    pub roots: PodTableView<'a, u32>,
    pub nodes: PodTableView<'a, ClockNodeRecord>,
    pub edges: PodTableView<'a, ClockEdgeRecord>,
    pub timing: PodTableView<'a, ClockTimingRecord>,
    pub strings: &'a [u8],
}

impl<'a> ClockTreePack<'a> {
    pub fn string(&self, offset: u32, size: u32) -> Result<&'a str> {
        let bytes = byte_range(self.strings, offset.into(), size.into())?;
        std::str::from_utf8(bytes)
            .map_err(|_| EccdbError::MalformedTable("clock tree string UTF-8"))
    }
}

impl EccdbFile {
    pub fn drc(&self) -> Result<DrcPack<'_>> {
        let bytes = self.raw_chunk(BinaryV3ChunkType::PackDrcPod)?;
        let head = header::<DrcHeader>(bytes)?;
        Ok(DrcPack {
            violations: PodTableView::new(bytes, head.violations)?,
            net_indices: PodTableView::new(bytes, head.net_indices)?,
            symbols: self.symbols()?,
        })
    }

    pub fn clock_tree(&self) -> Result<ClockTreePack<'_>> {
        let bytes = self.raw_chunk(BinaryV3ChunkType::PackClockTreePod)?;
        let meta = header::<ClockTreeMetaRecord>(bytes)?;
        if meta.schema_version != 1 {
            return Err(EccdbError::UnsupportedVersion {
                context: "clock tree",
                major: meta.schema_version,
                minor: 0,
            });
        }
        let mut offset = size_of::<ClockTreeMetaRecord>() as u64;
        let clocks = clock_table(bytes, &mut offset, meta.clock_count.into())?;
        let roots = clock_table(bytes, &mut offset, meta.root_count.into())?;
        let nodes = clock_table(bytes, &mut offset, meta.node_count)?;
        let edges = clock_table(bytes, &mut offset, meta.edge_count)?;
        let timing = clock_table(bytes, &mut offset, meta.timing_count)?;
        let strings = byte_range(bytes, offset, meta.string_size)?;
        Ok(ClockTreePack {
            meta,
            clocks,
            roots,
            nodes,
            edges,
            timing,
            strings,
        })
    }
}

fn clock_table<'a, T: Pod>(
    bytes: &'a [u8],
    offset: &mut u64,
    count: u64,
) -> Result<PodTableView<'a, T>> {
    let count =
        u32::try_from(count).map_err(|_| EccdbError::MalformedTable("clock tree record count"))?;
    let stride = size_of::<T>() as u32;
    let view = PodTableView::new(
        bytes,
        PodTable {
            offset: *offset,
            stride,
            count,
        },
    )?;
    *offset = (*offset + u64::from(count) * u64::from(stride)).next_multiple_of(8);
    Ok(view)
}
