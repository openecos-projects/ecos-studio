//! Streaming reader for little-endian ERB1 v1 replay deltas.
use crate::replay::{Delta, Object};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{self, Read},
    sync::Arc,
};

mod chunk;

/// Select retained geometry. Canonical and explicit key predicates must agree.
pub trait BinaryFilter {
    fn keep_grid_kind(&self, _kind: &str) -> bool {
        true
    }
    fn keep_key(&self, _kind: &str, _key: &str) -> bool {
        true
    }
    fn keep_canonical_key(&self, kind: &str, hash: u64, ord: u32) -> bool {
        self.keep_key(kind, &format!("g:{kind}:{hash:016x}:{ord}"))
    }
    fn strip_instance_pins(&self) -> bool {
        false
    }
    fn record_kept(&mut self) {}
    fn record_dropped_many(&mut self, _kind: &str, _count: usize) {}
    fn record_stripped_pins(&mut self) {}
}
pub struct ExactBinaryFilter;
impl BinaryFilter for ExactBinaryFilter {
    fn keep_canonical_key(&self, _: &str, _: u64, _: u32) -> bool {
        true
    }
}

type Result<T> = io::Result<T>;
fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "Invalid ERB1 column, length or value",
    )
}
fn require(condition: bool) -> Result<()> {
    if condition {
        Ok(())
    } else {
        Err(invalid())
    }
}
const MAX_OBJECTS: usize = 16_000_000;
const MAX_JSON: u64 = 256 << 20;

// A tiny encoded stream can reference the same long string millions of times.
// Bound the expanded text as well as the on-wire string table.
struct StringTable {
    entries: Vec<String>,
    remaining: std::cell::Cell<u64>,
}
impl std::ops::Deref for StringTable {
    type Target = [String];
    fn deref(&self) -> &[String] {
        &self.entries
    }
}
impl StringTable {
    fn charge(&self, bytes: u64) -> Result<()> {
        self.remaining.set(
            self.remaining
                .get()
                .checked_sub(bytes)
                .ok_or_else(invalid)?,
        );
        Ok(())
    }
}

trait Wire: Read + Sized {
    fn fixed<const N: usize>(&mut self) -> Result<[u8; N]> {
        let mut bytes = [0; N];
        self.read_exact(&mut bytes)?;
        Ok(bytes)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.fixed::<1>()?[0])
    }
    fn short(&mut self) -> Result<u16> {
        Ok(u16::from_le_bytes(self.fixed()?))
    }
    fn uint(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.fixed()?))
    }
    fn long(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.fixed()?))
    }
    fn coord(&mut self) -> Result<i64> {
        Ok(i64::from_le_bytes(self.fixed()?))
    }
    fn count(&mut self, max: usize) -> Result<usize> {
        let n = self.uint()? as usize;
        require(n <= max)?;
        Ok(n)
    }
    fn bounded_bytes(&mut self, n: u64, limit: u64) -> Result<Vec<u8>> {
        require(n <= limit)?;
        let mut data = Vec::new();
        self.take(n).read_to_end(&mut data)?;
        require(data.len() as u64 == n)?;
        Ok(data)
    }
    fn idx(&mut self, strings: &[String]) -> Result<usize> {
        self.count(strings.len() - 1)
    }
    fn key(&mut self, s: &StringTable) -> Result<String> {
        match self.byte()? {
            0 => {
                let key = &s[self.idx(s)?];
                s.charge(key.len() as u64)?;
                Ok(key.clone())
            }
            1 => {
                let kind = &s[self.idx(s)?];
                s.charge(kind.len() as u64 + 30)?;
                Ok(format!("g:{kind}:{:016x}:{}", self.long()?, self.uint()?))
            }
            _ => Err(invalid()),
        }
    }
    fn keys(&mut self, s: &StringTable) -> Result<Vec<String>> {
        let mut keys = Vec::new();
        for _ in 0..self.count(MAX_OBJECTS)? {
            keys.push(self.key(s)?);
        }
        Ok(keys)
    }
    fn deleted(&mut self) -> Result<BTreeMap<String, Object>> {
        let n = self.long()?;
        if n == 0 {
            return Ok(Default::default());
        }
        Ok(serde_json::from_slice(&self.bounded_bytes(n, MAX_JSON)?)?)
    }
}
impl<R: Read> Wire for R {}

type Objects = BTreeMap<String, Arc<Object>>;

struct Grid<'a> {
    kind: &'a str,
    layer: Option<&'a str>,
    name: Option<&'a str>,
    axis: u8,
    segment: bool,
    lo: i64,
    hi: i64,
    width: i64,
    pad: i64,
}
impl Grid<'_> {
    fn shape(&self, c: i64) -> Result<Value> {
        let point = |along, varying| {
            if self.axis == 0 {
                [along, varying]
            } else {
                [varying, along]
            }
        };
        let (a, b) = if self.segment {
            (
                point(
                    self.lo.checked_sub(self.pad).ok_or_else(invalid)?,
                    c.checked_sub(self.pad).ok_or_else(invalid)?,
                ),
                point(
                    self.hi.checked_add(self.pad).ok_or_else(invalid)?,
                    c.checked_add(self.pad).ok_or_else(invalid)?,
                ),
            )
        } else {
            (
                point(self.lo, c),
                point(self.hi, c.checked_add(self.width).ok_or_else(invalid)?),
            )
        };
        let mut value = json!({"kind":self.kind,"bbox":[a[0],a[1],b[0],b[1]]});
        if let Some(v) = self.layer {
            value["layer"] = v.into()
        }
        if let Some(v) = self.name {
            value["name"] = v.into()
        }
        if self.segment {
            value["segment"] =
                json!({"begin":point(self.lo,c),"end":point(self.hi,c),"width":self.width})
        }
        Ok(value)
    }
}

fn grid(
    r: &mut impl Wire,
    s: &StringTable,
    left: &mut usize,
    objects: &mut Objects,
    f: &mut impl BinaryFilter,
) -> Result<()> {
    let kind = &s[r.idx(s)?];
    let layer = r.idx(s)?;
    let name = r.idx(s)?;
    let axis = r.byte()?;
    let segment = r.byte()?;
    let g = Grid {
        kind,
        layer: (layer != 0).then(|| s[layer].as_str()),
        name: (name != 0).then(|| s[name].as_str()),
        axis,
        segment: segment == 1,
        lo: r.coord()?,
        hi: r.coord()?,
        width: r.coord()?,
        pad: r.coord()?,
    };
    let origin = r.coord()?;
    let pitch = r.coord()?;
    let n = r.count(10_000_000)?;
    require(
        matches!(kind.as_str(), "track_grid" | "gcell_grid" | "row")
            && axis <= 1
            && segment <= 1
            && g.hi >= g.lo
            && g.width >= 0
            && g.pad >= 0
            && pitch > 0
            && n > 0
            && n <= *left,
    )?;
    *left -= n;
    let coord = |i: usize| {
        i64::try_from(i128::from(origin) + i as i128 * i128::from(pitch)).map_err(|_| invalid())
    };
    let end = coord(n - 1)?;
    // Validate endpoint arithmetic even for grids omitted by the viewer.
    if g.segment {
        require(
            g.lo.checked_sub(g.pad).is_some()
                && g.hi.checked_add(g.pad).is_some()
                && origin.checked_sub(g.pad).is_some()
                && end.checked_add(g.pad).is_some(),
        )?;
    } else {
        require(end.checked_add(g.width).is_some())?
    }
    if !f.keep_grid_kind(kind) {
        f.record_dropped_many(kind, n);
        return Ok(());
    }
    s.charge((s[layer].len() + s[name].len() + 2 * kind.len() + 30) as u64 * n as u64)?;
    for i in 0..n {
        let mut shape = g.shape(coord(i)?)?;
        shape.sort_all_objects();
        let hash = serde_json::to_vec(&shape)?
            .iter()
            .fold(14695981039346656037u64, |h, &b| {
                (h ^ u64::from(b)).wrapping_mul(1099511628211)
            });
        if f.keep_canonical_key(kind, hash, 0) {
            let key = format!("g:{kind}:{hash:016x}:0");
            require(
                objects
                    .insert(key, Arc::new(serde_json::from_value(shape)?))
                    .is_none(),
            )?;
            f.record_kept();
        } else {
            f.record_dropped_many(kind, 1)
        }
    }
    Ok(())
}

pub fn decode_binary_delta<R: Read, F: BinaryFilter>(
    reader: R,
    filter: &mut F,
) -> std::result::Result<Delta, String> {
    decode(reader, filter).map_err(|e| e.to_string())
}
fn decode(mut r: impl Wire, f: &mut impl BinaryFilter) -> Result<Delta> {
    require(r.fixed::<4>()? == *b"ERB1" && r.short()? == 1)?;
    let flags = r.short()?;
    require(flags & !7 == 0)?;
    let mut d = Delta {
        sequence: r.uint()? as usize,
        base_revision: r.coord()?,
        checkpoint: flags & 1 != 0,
        incremental_state: flags & 4 != 0,
        ..Default::default()
    };
    let base = r.uint()? as usize;
    if flags & 2 != 0 {
        d.base_checkpoint = Some(base)
    } else {
        require(base == 0)?
    }
    let mut left = r.count(MAX_OBJECTS)?;
    let count = r.count(8_000_000)?;
    require(count > 0)?;
    let mut s = Vec::new();
    let mut string_bytes = 0u64;
    for _ in 0..count {
        let len = u64::from(r.uint()?);
        string_bytes += len;
        require(string_bytes <= 512 << 20)?;
        s.push(String::from_utf8(r.bounded_bytes(len, 64 << 20)?).map_err(|_| invalid())?);
    }
    require(s[0].is_empty())?;
    let s = StringTable {
        entries: s,
        remaining: std::cell::Cell::new(4u64 << 30),
    };
    let objects = Arc::make_mut(&mut d.upsert);
    for _ in 0..r.count(1_000_000)? {
        grid(&mut r, &s, &mut left, objects, f)?
    }
    for _ in 0..r.count(left)? {
        chunk::decode(&mut r, &s, &mut left, objects, f)?
    }
    require(left == 0)?;
    for _ in 0..r.count(MAX_OBJECTS)? {
        let key = r.key(&s)?;
        let kind = key
            .strip_prefix("g:")
            .and_then(|v| v.split_once(':'))
            .map(|(k, _)| k);
        if kind.is_none_or(|k| f.keep_key(k, &key)) {
            d.remove.push(key)
        }
    }
    for _ in 0..r.count(MAX_OBJECTS)? {
        let key = r.key(&s)?;
        require(d.translate.insert(key, [r.coord()?, r.coord()?]).is_none())?;
    }
    if d.checkpoint || !d.incremental_state {
        d.touched = Arc::new(r.keys(&s)?.into_iter().collect());
        d.restored = Arc::new(r.keys(&s)?.into_iter().collect());
        d.deleted = Arc::new(r.deleted()?);
    }
    if d.incremental_state {
        d.touched_add = r.keys(&s)?;
        d.deleted_remove = r.keys(&s)?;
        d.restored_add = r.keys(&s)?;
        d.restored_remove = r.keys(&s)?;
        d.deleted_add = r.deleted()?;
    }
    require(r.read(&mut [0])? == 0)?;
    Ok(d)
}

#[cfg(test)]
mod tests {
    use super::*;

    // A single horizontal row descriptor with omitted layer/name.
    fn grid_frame(origin: i64, pitch: i64, n: u32) -> Vec<u8> {
        let mut bytes = b"ERB1\x01\x00\x01\x00".to_vec();
        bytes.extend(0u32.to_le_bytes());
        bytes.extend((-1i64).to_le_bytes());
        for v in [0, n, 2, 0, 3] {
            bytes.extend(v.to_le_bytes())
        }
        bytes.extend(b"row");
        for v in [1u32, 1, 0, 0] {
            bytes.extend(v.to_le_bytes())
        }
        bytes.extend([0, 0]);
        for v in [0, 10, 2, 0, origin, pitch] {
            bytes.extend(v.to_le_bytes())
        }
        bytes.extend(n.to_le_bytes());
        bytes.extend([0; 28]); // chunks, remove, translate, touched, restored, deleted length
        bytes
    }
    #[test]
    fn grid_hash_matches_python_and_truncations_fail() {
        let data = grid_frame(0, 3, 4);
        let d = decode_binary_delta(data.as_slice(), &mut ExactBinaryFilter).unwrap();
        assert_eq!(d.upsert["g:row:e7da784e750fd67d:0"].bbox, [0, 0, 10, 2]);
        for cut in 0..data.len() {
            assert!(
                decode_binary_delta(&data[..cut], &mut ExactBinaryFilter).is_err(),
                "cut {cut}"
            )
        }
        for (offset, bytes) in [
            (0, &b"NOPE"[..]),
            (4, &[2]),
            (6, &[128]),
            (28, &u32::MAX.to_le_bytes()),
            (40, &[255]),
            (47, &u32::MAX.to_le_bytes()),
            (59, &[2]),
        ] {
            let mut bad = data.clone();
            bad[offset..offset + bytes.len()].copy_from_slice(bytes);
            assert!(
                decode_binary_delta(bad.as_slice(), &mut ExactBinaryFilter).is_err(),
                "offset {offset}"
            )
        }
        let mut trailing = data;
        trailing.push(0);
        assert!(decode_binary_delta(trailing.as_slice(), &mut ExactBinaryFilter).is_err());
    }

    #[test]
    fn chunk_columns_reject_bad_lengths_modes_indices_and_coordinate_overflow() {
        // Reuse the header/table ("row" at index 1), followed by one ordinary object.
        let mut data = grid_frame(0, 1, 1);
        data.truncate(43);
        for v in [0u32, 1, 1, 1] {
            data.extend(v.to_le_bytes());
        } // grids, chunks, kind, rows
        data.extend([0, 0, 4, 0, 0, 0, 0]); // narrow bbox, key=kind, absent strings/orient
        let base = data.len();
        data.extend([0; 32]); // two i64 origins and four i32 columns
        data.extend([0; 3]); // net, placed, segment
        let pins = data.len();
        data.extend([0; 16 + 24]); // pins, extra, remove, translate, touched, restored, deleted
        assert_eq!(
            decode_binary_delta(data.as_slice(), &mut ExactBinaryFilter)
                .unwrap()
                .upsert["row"]
                .bbox,
            [0; 4]
        );
        for (offset, value) in [
            (51, 2),
            (55, 0),
            (59, 2),
            (61, 6),
            (62, 3),
            (65, 2),
            (base + 32, 5),
            (base + 33, 4),
            (base + 34, 2),
            (pins, 3),
            (pins + 8, 1),
        ] {
            let mut corrupt = data.clone();
            corrupt[offset] = value;
            assert!(
                decode_binary_delta(corrupt.as_slice(), &mut ExactBinaryFilter).is_err(),
                "offset {offset}"
            );
        }
        data[base..base + 8].copy_from_slice(&i64::MAX.to_le_bytes());
        data[base + 24] = 1;
        assert!(decode_binary_delta(data.as_slice(), &mut ExactBinaryFilter).is_err());
    }

    #[test]
    fn skipped_grid_is_accounted_once_and_checked_for_overflow() {
        #[derive(Default)]
        struct Skip(Vec<usize>);
        impl BinaryFilter for Skip {
            fn keep_grid_kind(&self, _: &str) -> bool {
                false
            }
            fn record_dropped_many(&mut self, _: &str, n: usize) {
                self.0.push(n)
            }
            fn keep_canonical_key(&self, _: &str, _: u64, _: u32) -> bool {
                panic!("expanded skipped grid")
            }
        }
        let mut filter = Skip::default();
        let d = decode_binary_delta(grid_frame(0, 3, 10_000_000).as_slice(), &mut filter).unwrap();
        assert!(d.upsert.is_empty());
        assert_eq!(filter.0, [10_000_000]);
        for (origin, pitch, n) in [(i64::MAX - 1, 1, 1), (0, i64::MAX, 3), (0, 1, 10_000_001)] {
            assert!(
                decode_binary_delta(grid_frame(origin, pitch, n).as_slice(), &mut filter).is_err()
            )
        }
    }
}
