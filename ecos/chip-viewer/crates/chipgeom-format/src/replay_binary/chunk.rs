//! One bounded column group. Only retained rows materialize geometry objects.
use super::*;
use crate::replay::Orientation;

#[derive(Clone, Copy)]
enum Key {
    Explicit(usize),
    Canonical(u64, u32),
    Instance,
    Halo,
    Kind,
}
fn key(r: &mut impl Wire, s: &[String], tag: u8) -> Result<Key> {
    Ok(match tag {
        0 => Key::Explicit(r.idx(s)?),
        1 => Key::Canonical(r.long()?, r.uint()?),
        2 => Key::Instance,
        3 => Key::Halo,
        4 => Key::Kind,
        _ => return Err(invalid()),
    })
}
fn keys(r: &mut impl Wire, s: &[String], n: usize) -> Result<Vec<Key>> {
    match r.byte()? {
        1 => {
            let mut keys = (0..n)
                .map(|_| Ok(Key::Canonical(r.long()?, 0)))
                .collect::<Result<Vec<_>>>()?;
            match r.byte()? {
                0 => {}
                1 => {
                    for k in &mut keys {
                        if let Key::Canonical(_, ord) = k {
                            *ord = r.uint()?
                        }
                    }
                }
                _ => return Err(invalid()),
            }
            Ok(keys)
        }
        5 => (0..n)
            .map(|_| {
                let tag = r.byte()?;
                key(r, s, tag)
            })
            .collect(),
        mode => (0..n).map(|_| key(r, s, mode)).collect(),
    }
}
fn strings(r: &mut impl Wire, s: &[String], n: usize) -> Result<Vec<usize>> {
    match r.byte()? {
        0 => Ok(vec![0; n]),
        1 => Ok(vec![r.idx(s)?; n]),
        2 => (0..n).map(|_| r.idx(s)).collect(),
        _ => Err(invalid()),
    }
}
fn tags(r: &mut impl Wire, n: usize, per_row: u8, max: u8) -> Result<Vec<u8>> {
    let mode = r.byte()?;
    if mode == per_row {
        let tags = r.bounded_bytes(n as u64, 65536)?;
        require(tags.iter().all(|&t| t <= max))?;
        Ok(tags)
    } else {
        require(mode < per_row)?;
        Ok(vec![mode; n])
    }
}
fn skip(r: &mut impl Read, n: u64) -> Result<()> {
    require(io::copy(&mut r.take(n), &mut io::sink())? == n)
}

fn block(
    r: &mut impl Wire,
    rows: &mut [Option<(String, Object)>],
    pins: bool,
    strip: bool,
    f: &mut impl BinaryFilter,
) -> Result<()> {
    let len = r.long()?;
    if len == 0 {
        return Ok(());
    }
    require(len <= 4u64 << 30)?;
    if pins && strip {
        skip(r, len)?;
        f.record_stripped_pins();
        return Ok(());
    }
    let mut block = r.take(len);
    let mut seen = vec![false; rows.len()];
    for _ in 0..block.count(rows.len())? {
        let i = block.count(rows.len() - 1)?;
        require(!seen[i])?;
        seen[i] = true;
        let len = u64::from(block.uint()?);
        require(len <= block.limit() && len <= MAX_JSON)?;
        let Some((_, o)) = &mut rows[i] else {
            skip(&mut block, len)?;
            continue;
        };
        let bytes = block.bounded_bytes(len, MAX_JSON)?;
        if pins {
            o.attributes
                .insert("pins".into(), serde_json::from_slice(&bytes)?);
        } else {
            let extra: BTreeMap<String, Value> = serde_json::from_slice(&bytes)?;
            for (k, v) in extra {
                if k == "orient" && v.is_null() && o.orient.is_none() {
                    continue;
                }
                require(
                    !matches!(
                        k.as_str(),
                        "kind" | "bbox" | "name" | "layer" | "master" | "orient" | "pins"
                    ) && o.attributes.insert(k, v).is_none(),
                )?;
            }
        }
    }
    require(block.limit() == 0)
}

pub(super) fn decode(
    r: &mut impl Wire,
    s: &StringTable,
    left: &mut usize,
    objects: &mut Objects,
    f: &mut impl BinaryFilter,
) -> Result<()> {
    let kind = &s[r.idx(s)?];
    let n = r.count(65536)?;
    require(n > 0 && n <= *left)?;
    *left -= n;
    let wide = r.short()?;
    require(wide <= 1)?;
    let keys = keys(r, s, n)?;
    let names = strings(r, s, n)?;
    let layers = strings(r, s, n)?;
    let masters = strings(r, s, n)?;
    let orient_tags = tags(r, n, 1, 2)?;
    let mut orient = vec![None; n];
    for (i, &tag) in orient_tags.iter().enumerate() {
        if tag == 1 {
            orient[i] = Some(Orientation::Code(r.coord()?))
        }
    }
    for (i, &tag) in orient_tags.iter().enumerate() {
        if tag == 2 {
            let value = &s[r.idx(s)?];
            s.charge(value.len() as u64)?;
            orient[i] = Some(Orientation::Name(value.clone()))
        }
    }
    let base = [r.coord()?, r.coord()?];
    let mut boxes = vec![[0; 4]; n];
    for axis in 0..4 {
        let mut prev = base[axis % 2];
        for bbox in &mut boxes {
            let v = if wide == 1 {
                r.coord()?
            } else {
                i64::from(i32::from_le_bytes(r.fixed()?))
            };
            let origin = if axis < 2 {
                prev
            } else {
                require(v >= 0)?;
                bbox[axis - 2]
            };
            bbox[axis] = origin.checked_add(v).ok_or_else(invalid)?;
            prev = bbox[axis];
        }
    }
    let net_tags = tags(r, n, 4, 4)?;
    let mut nets = Vec::with_capacity(n);
    for t in net_tags {
        nets.push(match t {
            0 => None,
            1 => Some("power"),
            2 => Some("signal"),
            3 => Some("pin"),
            4 => Some(s[r.idx(s)?].as_str()),
            _ => return Err(invalid()),
        })
    }
    let placed = tags(r, n, 3, 2)?;
    let mut rows = Vec::with_capacity(n);
    for i in 0..n {
        let name = &s[names[i]];
        let key = match keys[i] {
            Key::Canonical(h, o) if f.keep_canonical_key(kind, h, o) => {
                Some(format!("g:{kind}:{h:016x}:{o}"))
            }
            Key::Canonical(..) => None,
            Key::Explicit(idx) => f.keep_key(kind, &s[idx]).then(|| s[idx].clone()),
            Key::Kind => f.keep_key(kind, kind).then(|| kind.clone()),
            implicit => {
                let prefix = if matches!(implicit, Key::Instance) {
                    "inst:"
                } else {
                    "halo:"
                };
                let key = format!("{prefix}{name}");
                f.keep_key(kind, &key).then_some(key)
            }
        };
        if let Some(k) = &key {
            s.charge(
                (k.len()
                    + kind.len()
                    + name.len()
                    + s[layers[i]].len()
                    + s[masters[i]].len()
                    + nets[i].map_or(0, str::len)) as u64,
            )?;
        }
        rows.push(key.map(|k| {
            let mut attributes = BTreeMap::new();
            if let Some(net) = nets[i] {
                attributes.insert("net_kind".into(), net.into());
            }
            if placed[i] != 0 {
                attributes.insert("placed".into(), (placed[i] == 1).into());
            }
            (
                k,
                Object {
                    kind: kind.clone(),
                    name: name.clone(),
                    bbox: boxes[i],
                    layer: s[layers[i]].clone(),
                    master: s[masters[i]].clone(),
                    orient: orient[i].take(),
                    attributes,
                },
            )
        }));
    }
    match r.byte()? {
        0 => {}
        1 => {
            let count = r.count(n)?;
            let indices = (0..count)
                .map(|_| r.count(n - 1))
                .collect::<Result<Vec<_>>>()?;
            let mut seen = vec![false; n];
            for &i in &indices {
                require(!seen[i])?;
                seen[i] = true;
            }
            let mut segments = vec![[0; 5]; count];
            for j in 0..5 {
                for seg in &mut segments {
                    seg[j] = r.coord()?
                }
            }
            for (i, [bx, by, ex, ey, w]) in indices.into_iter().zip(segments) {
                if let Some((_, obj)) = &mut rows[i] {
                    obj.attributes.insert(
                        "segment".into(),
                        json!({"begin":[bx,by],"end":[ex,ey],"width":w}),
                    );
                }
            }
        }
        _ => return Err(invalid()),
    }
    block(
        r,
        &mut rows,
        true,
        kind == "instance" && f.strip_instance_pins(),
        f,
    )?;
    block(r, &mut rows, false, false, f)?;
    let mut kept = 0;
    for (key, o) in rows.into_iter().flatten() {
        require(objects.insert(key, Arc::new(o)).is_none())?;
        f.record_kept();
        kept += 1;
    }
    if kept != n {
        f.record_dropped_many(kind, n - kept)
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct PinSummary(bool);
    impl BinaryFilter for PinSummary {
        fn record_stripped_pins(&mut self) {
            self.0 = true;
        }
    }

    #[test]
    fn sparse_pins_skip_consumes_exact_block_and_detects_short_streams() {
        let value = br#"{"A":{"position":[10,-2],"net":"clk"}}"#;
        let mut bytes = Vec::new();
        bytes.extend((12 + value.len() as u64).to_le_bytes());
        bytes.extend(1u32.to_le_bytes());
        bytes.extend(0u32.to_le_bytes());
        bytes.extend((value.len() as u32).to_le_bytes());
        bytes.extend(value);
        bytes.extend(b"next");
        let mut summary = PinSummary::default();
        for strip in [true, false] {
            let obj = serde_json::from_value(json!({"kind":"instance","bbox":[0,0,1,1]})).unwrap();
            let mut rows = [Some(("inst:a".into(), obj))];
            let mut r = bytes.as_slice();
            block(&mut r, &mut rows, true, strip, &mut summary).unwrap();
            assert_eq!(r, b"next");
            let attrs = &rows[0].as_ref().unwrap().1.attributes;
            if strip {
                assert!(summary.0 && attrs.is_empty())
            } else {
                assert_eq!(
                    attrs["pins"],
                    serde_json::from_slice::<Value>(value).unwrap()
                )
            }
            let mut short = &bytes[..bytes.len() - 5];
            assert!(block(&mut short, &mut rows, true, strip, &mut summary).is_err());
        }
    }
}
