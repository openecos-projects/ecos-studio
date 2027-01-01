// SPDX-License-Identifier: MulanPSL-2.0

use eccdb_format::{BinaryV3ChunkType, SymbolId, SymbolRange, SymbolTableHeader};

use crate::{
    table::{byte_range, header, section},
    EccdbError, EccdbFile, PodTableView, Result,
};

#[derive(Clone, Copy, Debug)]
pub struct SymbolTableView<'a> {
    ranges: PodTableView<'a, SymbolRange>,
    arena: &'a [u8],
    design_symbol_count: u32,
}

impl EccdbFile {
    pub fn symbols(&self) -> Result<SymbolTableView<'_>> {
        let bytes = self.raw_chunk(BinaryV3ChunkType::SymbolTable)?;
        let head = header::<SymbolTableHeader>(bytes)?;
        let ranges = PodTableView::<SymbolRange>::new(bytes, head.ranges)?;
        if head.design_symbol_count == 0
            || head.design_symbol_count as usize > ranges.len()
            || !matches!(ranges.get(0), Some(range) if range.offset == 0 && range.length == 0)
        {
            return Err(EccdbError::MalformedTable("symbol range count or sentinel"));
        }
        Ok(SymbolTableView {
            ranges,
            arena: section(bytes, head.arena)?,
            design_symbol_count: head.design_symbol_count - 1,
        })
    }
}

impl<'a> SymbolTableView<'a> {
    pub fn len(&self) -> usize {
        self.ranges.len() - 1
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Original design symbols, excluding projection additions and the zero sentinel.
    pub fn design_symbol_count(&self) -> u32 {
        self.design_symbol_count
    }

    pub fn get(&self, id: SymbolId) -> Result<Option<&'a str>> {
        self.get_bytes(id)?
            .map(|bytes| {
                std::str::from_utf8(bytes).map_err(|_| EccdbError::MalformedTable("symbol UTF-8"))
            })
            .transpose()
    }

    /// Binary v3 stores symbol bytes, including names that are not UTF-8.
    pub fn get_bytes(&self, id: SymbolId) -> Result<Option<&'a [u8]>> {
        if id == 0 {
            return Ok(None);
        }
        self.ranges
            .get(id as usize)
            .map(|range| byte_range(self.arena, range.offset, u64::from(range.length)))
            .transpose()
    }
}
