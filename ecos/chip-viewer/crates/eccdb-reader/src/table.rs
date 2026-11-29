// SPDX-License-Identifier: MulanPSL-2.0

use std::{
    mem::{align_of, size_of},
    ops::Range,
};

use bytemuck::Pod;
use eccdb_format::{ByteRange, PodTable};

use crate::{EccdbError, Result};

pub(crate) fn byte_range(bytes: &[u8], offset: u64, size: u64) -> Result<&[u8]> {
    let end = offset
        .checked_add(size)
        .filter(|end| *end <= bytes.len() as u64)
        .ok_or(EccdbError::MalformedTable("byte range outside chunk"))?;
    Ok(&bytes[offset as usize..end as usize])
}

pub(crate) fn section(bytes: &[u8], range: ByteRange) -> Result<&[u8]> {
    if !range.offset.is_multiple_of(8) {
        return Err(EccdbError::UnalignedOffset(range.offset));
    }
    byte_range(bytes, range.offset, range.size)
}

pub(crate) fn header<T: Pod>(bytes: &[u8]) -> Result<&T> {
    let prefix = byte_range(bytes, 0, size_of::<T>() as u64)?;
    bytemuck::try_from_bytes(prefix).map_err(|_| EccdbError::MalformedTable("chunk header layout"))
}

/// A borrowed table, including the known record prefixes of a wider stride.
#[derive(Clone, Copy, Debug)]
pub struct PodTableView<'a, T> {
    bytes: &'a [u8],
    stride: usize,
    packed: Option<&'a [T]>,
}

impl<'a, T: Pod> PodTableView<'a, T> {
    pub fn new(bytes: &'a [u8], table: PodTable) -> Result<Self> {
        let bytes = section(
            bytes,
            ByteRange {
                offset: table.offset,
                size: u64::from(table.count) * u64::from(table.stride),
            },
        )?;
        Self::from_bytes(bytes, table.stride as usize)
    }

    pub(crate) fn from_bytes(bytes: &'a [u8], stride: usize) -> Result<Self> {
        if size_of::<T>() == 0
            || stride < size_of::<T>()
            || !stride.is_multiple_of(align_of::<T>())
            || !bytes.len().is_multiple_of(stride)
            || (!bytes.is_empty() && !(bytes.as_ptr() as usize).is_multiple_of(align_of::<T>()))
        {
            return Err(EccdbError::MalformedTable(
                "POD table stride, length, or alignment",
            ));
        }

        let packed = if bytes.is_empty() {
            Some(&[][..])
        } else if stride == size_of::<T>() {
            Some(bytemuck::cast_slice(bytes))
        } else {
            None
        };
        Ok(Self {
            bytes,
            stride,
            packed,
        })
    }

    pub fn len(&self) -> usize {
        self.bytes.len() / self.stride
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub fn stride(&self) -> usize {
        self.stride
    }

    pub fn as_slice(&self) -> Option<&'a [T]> {
        self.packed
    }

    pub fn get(&self, index: usize) -> Option<&'a T> {
        if let Some(records) = self.packed {
            return records.get(index);
        }
        if index >= self.len() {
            return None;
        }
        let start = index * self.stride;
        Some(bytemuck::from_bytes(
            &self.bytes[start..start + size_of::<T>()],
        ))
    }

    pub fn subrange(&self, first: u32, count: u32) -> Result<Self> {
        let first = first as usize;
        let last = first
            .checked_add(count as usize)
            .filter(|last| *last <= self.len())
            .ok_or(EccdbError::MalformedTable("POD table record range"))?;
        let range = first..last;
        Ok(Self {
            bytes: &self.bytes[first * self.stride..last * self.stride],
            stride: self.stride,
            packed: self.packed.map(|slice| &slice[range]),
        })
    }

    pub fn iter(&self) -> impl ExactSizeIterator<Item = &'a T> + DoubleEndedIterator + '_ {
        (0..self.len()).map(|index| self.get(index).expect("in-bounds record"))
    }

    pub(crate) fn partition_point(&self, mut predicate: impl FnMut(&T) -> bool) -> usize {
        if let Some(records) = self.packed {
            return records.partition_point(predicate);
        }
        let Range { mut start, mut end } = 0..self.len();
        while start < end {
            let mid = start + (end - start) / 2;
            if predicate(self.get(mid).expect("in-bounds record")) {
                start = mid + 1;
            } else {
                end = mid;
            }
        }
        start
    }
}
