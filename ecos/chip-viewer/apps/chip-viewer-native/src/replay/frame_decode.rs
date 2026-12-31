//! Decode one frame directly from a bounded stream, retaining only selected objects.
use super::large_frame::{env_mib, infer_kind_from_key, LargeFramePolicy, SamplingSummary, MIB};
use anyhow::{ensure, Result};
use chipgeom_format::replay::{Delta, ObjectSeed};
use serde::de::{self, DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use std::{
    collections::BTreeMap,
    fmt,
    fs::File,
    io::{self, BufReader, Read},
    path::Path,
    sync::Arc,
};

struct ByteLimitReader<R> {
    inner: R,
    remaining: u64,
    limit: u64,
}

impl<R: Read> Read for ByteLimitReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.remaining == 0 {
            return match self.inner.read(&mut [0])? {
                0 => Ok(0),
                _ => Err(io::Error::other(format!(
                    "Decoded Replay frame exceeds limit ({} MiB)",
                    self.limit / MIB
                ))),
            };
        }
        let size = self.remaining.min(buf.len() as u64) as usize;
        let n = self.inner.read(&mut buf[..size])?;
        self.remaining -= n as u64;
        Ok(n)
    }
}

const BUFFER: usize = 256 * 1024;
pub fn decode_frame(
    path: &Path,
    encoding: &str,
    policy: &LargeFramePolicy,
) -> Result<(Delta, SamplingSummary)> {
    decode_with_limit(
        path,
        encoding,
        policy,
        env_mib("ECOS_REPLAY_MAX_DECODED_MIB", 4096),
    )
}

fn decode_with_limit(
    path: &Path,
    encoding: &str,
    policy: &LargeFramePolicy,
    limit: u64,
) -> Result<(Delta, SamplingSummary)> {
    ensure!(
        path.metadata()?.is_file(),
        "Replay input must be a regular file"
    );
    let file = File::open(path)?;
    ensure!(
        file.metadata()?.is_file(),
        "Replay input must be a regular file"
    );
    let input: Box<dyn Read> = match encoding {
        "json" | "json+base" | "json+geometry_ref" | "bin" | "bin+base" => Box::new(file),
        "gzip+bin" | "gzip+bin+base" | "gzip+json" | "gzip+json+base" => Box::new(
            flate2::bufread::MultiGzDecoder::new(BufReader::with_capacity(BUFFER, file)),
        ),
        _ => anyhow::bail!("Unsupported Replay frame encoding"),
    };
    let bounded = ByteLimitReader {
        inner: input,
        limit,
        remaining: limit,
    };
    let reader = BufReader::with_capacity(BUFFER, bounded);
    if encoding.split('+').any(|part| part == "bin") {
        let mut summary = SamplingSummary::default();
        let delta = chipgeom_format::replay_binary::decode_binary_delta(
            reader,
            &mut PolicyBinaryFilter(policy, &mut summary),
        )
        .map_err(anyhow::Error::msg)?;
        return Ok((delta, summary));
    }
    let mut de = serde_json::Deserializer::from_reader(reader);
    // Never let sampling hide illegal upserts or removals in a reference envelope.
    let policy = if encoding == "json+geometry_ref" {
        &LargeFramePolicy::Exact
    } else {
        policy
    };
    let result = DeltaSeed(policy).deserialize(&mut de)?;
    de.end()?;
    Ok(result)
}

struct PolicyBinaryFilter<'a>(&'a LargeFramePolicy, &'a mut SamplingSummary);
impl chipgeom_format::replay_binary::BinaryFilter for PolicyBinaryFilter<'_> {
    fn keep_grid_kind(&self, kind: &str) -> bool {
        self.0.keep_key(kind, "")
    }
    fn keep_key(&self, kind: &str, key: &str) -> bool {
        self.0
            .keep_key(infer_kind_from_key(key).unwrap_or(kind), key)
    }
    fn keep_canonical_key(&self, kind: &str, hash: u64, ord: u32) -> bool {
        self.0.keep_canonical_key(kind, hash, ord)
    }
    fn strip_instance_pins(&self) -> bool {
        self.0.strip_instance_pins()
    }
    fn record_kept(&mut self) {
        self.1.record_kept()
    }
    fn record_dropped_many(&mut self, kind: &str, count: usize) {
        self.1.record_dropped_many(kind, count)
    }
    fn record_stripped_pins(&mut self) {
        self.1.stripped_pins()
    }
}

struct DeltaSeed<'a>(&'a LargeFramePolicy);
struct UpsertSeed<'a>(&'a LargeFramePolicy);
struct RemoveSeed<'a>(&'a LargeFramePolicy);

impl<'de> DeserializeSeed<'de> for UpsertSeed<'_> {
    type Value = (super::shared_scene::Objects, SamplingSummary);
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        d.deserialize_map(self)
    }
}
impl<'de> Visitor<'de> for UpsertSeed<'_> {
    type Value = (super::shared_scene::Objects, SamplingSummary);
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a Replay upsert map")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut objects = BTreeMap::new();
        let mut summary = SamplingSummary::default();
        while let Some(key) = map.next_key::<String>()? {
            let hint = infer_kind_from_key(&key);
            if let Some(kind) = hint.filter(|kind| !self.0.keep_key(kind, &key)) {
                map.next_value::<IgnoredAny>()?;
                summary.record_dropped(kind);
                continue;
            }
            let (object, stripped) = map.next_value_seed(ObjectSeed {
                strip_instance_pins: self.0.strip_instance_pins(),
            })?;
            if hint.is_none() && !self.0.keep_key(&object.kind, &key) {
                summary.record_dropped(&object.kind);
                continue;
            }
            if stripped {
                summary.stripped_pins();
            }
            summary.record_kept();
            objects.insert(key, Arc::new(object));
        }
        Ok((Arc::new(objects), summary))
    }
}

impl<'de> DeserializeSeed<'de> for RemoveSeed<'_> {
    type Value = Vec<String>;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        d.deserialize_seq(self)
    }
}
impl<'de> Visitor<'de> for RemoveSeed<'_> {
    type Value = Vec<String>;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a Replay removal list")
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
        let mut keys = Vec::new();
        while let Some(key) = seq.next_element::<String>()? {
            if infer_kind_from_key(&key).is_none_or(|kind| self.0.keep_key(kind, &key)) {
                keys.push(key);
            }
        }
        Ok(keys)
    }
}

impl<'de> DeserializeSeed<'de> for DeltaSeed<'_> {
    type Value = (Delta, SamplingSummary);
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
        if !self.0.is_sampled() {
            let delta = Delta::deserialize(d)?;
            let count = delta.upsert.len();
            return Ok((
                delta,
                SamplingSummary {
                    kept_objects: count,
                    total_objects: count,
                    ..Default::default()
                },
            ));
        }
        d.deserialize_map(self)
    }
}
impl<'de> Visitor<'de> for DeltaSeed<'_> {
    type Value = (Delta, SamplingSummary);
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a Replay delta")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut sequence = None;
        let mut base_revision = None;
        let mut checkpoint = None;
        let mut base_checkpoint = None;
        let mut replace_scope = None;
        let mut upsert = None;
        let mut remove = None;
        let mut translate = None;
        let mut incremental_state = None;
        let mut touched_add = None;
        let mut deleted_add = None;
        let mut deleted_remove = None;
        let mut restored_add = None;
        let mut restored_remove = None;
        let mut touched = None;
        let mut deleted = None;
        let mut restored = None;
        // Keep presence separate from the value so even a repeated null is rejected.
        macro_rules! read_field {
            ($slot:ident, $value:expr) => {{
                if $slot.is_some() {
                    return Err(de::Error::duplicate_field(stringify!($slot)));
                }
                $slot = Some($value?);
            }};
        }
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "sequence" => read_field!(sequence, map.next_value()),
                "base_revision" => read_field!(base_revision, map.next_value()),
                "checkpoint" => read_field!(checkpoint, map.next_value()),
                "base_checkpoint" => read_field!(base_checkpoint, map.next_value()),
                "replace_scope" => read_field!(replace_scope, map.next_value()),
                "upsert" => read_field!(upsert, map.next_value_seed(UpsertSeed(self.0))),
                "remove" => read_field!(remove, map.next_value_seed(RemoveSeed(self.0))),
                "translate" => read_field!(translate, map.next_value()),
                "incremental_state" => read_field!(incremental_state, map.next_value()),
                "touched_add" => read_field!(touched_add, map.next_value()),
                "deleted_add" => read_field!(deleted_add, map.next_value()),
                "deleted_remove" => read_field!(deleted_remove, map.next_value()),
                "restored_add" => read_field!(restored_add, map.next_value()),
                "restored_remove" => read_field!(restored_remove, map.next_value()),
                "touched" => read_field!(touched, map.next_value()),
                "deleted" => read_field!(deleted, map.next_value()),
                "restored" => read_field!(restored, map.next_value()),
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        let (upsert, summary) = upsert.ok_or_else(|| de::Error::missing_field("upsert"))?;
        Ok((
            Delta {
                sequence: sequence.ok_or_else(|| de::Error::missing_field("sequence"))?,
                base_revision: base_revision
                    .ok_or_else(|| de::Error::missing_field("base_revision"))?,
                checkpoint: checkpoint.ok_or_else(|| de::Error::missing_field("checkpoint"))?,
                base_checkpoint: base_checkpoint.unwrap_or_default(),
                replace_scope: replace_scope.unwrap_or_default(),
                upsert,
                remove: remove.ok_or_else(|| de::Error::missing_field("remove"))?,
                translate: translate.unwrap_or_default(),
                incremental_state: incremental_state.unwrap_or_default(),
                touched_add: touched_add.unwrap_or_default(),
                deleted_add: deleted_add.unwrap_or_default(),
                deleted_remove: deleted_remove.unwrap_or_default(),
                restored_add: restored_add.unwrap_or_default(),
                restored_remove: restored_remove.unwrap_or_default(),
                touched: touched.unwrap_or_default(),
                deleted: deleted.unwrap_or_default(),
                restored: restored.unwrap_or_default(),
            },
            summary,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::data::tests::Fixture;
    use std::io::Write;

    #[test]
    fn configured_limit_includes_trailing_whitespace_in_plain_and_gzip_frames() {
        // Use a child process so concurrent decoders keep their own configured limits.
        const LIMIT_ENV: &str = "ECOS_REPLAY_MAX_DECODED_MIB";
        if std::env::var(LIMIT_ENV).as_deref() != Ok("1") {
            let thread = std::thread::current();
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", thread.name().unwrap()])
                .env(LIMIT_ENV, "1")
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stdout)
            );
            return;
        }
        let fixture = Fixture::new();
        let path = fixture.0.join("frame");
        let json=br#"{"sequence":0,"base_revision":-1,"checkpoint":true,"upsert":{},"remove":[],"future":[{"nested":true}]}"#;
        let mut bytes = json.to_vec();
        for size in [MIB as usize, MIB as usize + 1] {
            bytes.resize(size, b' ');
            for encoding in ["json", "gzip+json"] {
                if encoding == "json" {
                    std::fs::write(&path, &bytes).unwrap();
                } else {
                    let mut gzip = flate2::write::GzEncoder::new(
                        File::create(&path).unwrap(),
                        flate2::Compression::fast(),
                    );
                    gzip.write_all(&bytes).unwrap();
                    gzip.finish().unwrap();
                }
                let result = decode_frame(&path, encoding, &LargeFramePolicy::Exact);
                if size == MIB as usize {
                    let (delta, summary) = result.unwrap();
                    assert_eq!(delta.sequence, 0);
                    assert_eq!(summary, SamplingSummary::default());
                } else {
                    assert!(result
                        .unwrap_err()
                        .to_string()
                        .contains("Decoded Replay frame exceeds limit (1 MiB)"));
                }
            }
        }
        assert!(decode_frame(&fixture.0, "json", &LargeFramePolicy::Exact)
            .unwrap_err()
            .to_string()
            .contains("regular file"));
    }

    #[test]
    fn stripping_is_order_independent_and_preserves_other_attributes() {
        let fixture = Fixture::new();
        let path = fixture.0.join("pins.json");
        let bytes = br#"{"sequence":1,"checkpoint":false,"base_revision":0,"remove":[],
        "upsert":{
            "a":{"kind":"instance","bbox":[0,0,1,1],"pins":{"A":{}}, "orient":2},
            "b":{"pins":{"B":{}},"kind":"instance","bbox":[0,0,2,2],"orient":"N"},
            "m":{"pins":{"M":{}},"kind":"macro","bbox":[0,0,2,2],"other":{"x":1}},
            "g:track_grid:x":null,
            "legacy":{"kind":"track_grid","bbox":[0,0,0,0]}
        }}"#;
        std::fs::write(&path, bytes).unwrap();
        let (d, s) = decode_frame(
            &path,
            "json",
            &LargeFramePolicy::for_shared_shapes(1_000_000),
        )
        .unwrap();
        assert_eq!(
            (s.kept_objects, s.total_objects, s.skipped_track_grid),
            (3, 5, 2)
        );
        assert!(s.stripped_instance_pins && s.is_active());
        assert!(d.upsert["a"].attributes.is_empty() && d.upsert["b"].attributes.is_empty());
        assert_eq!(
            d.upsert["m"].attributes["pins"],
            serde_json::json!({"M":{}})
        );
        assert_eq!(
            d.upsert["m"].attributes["other"],
            serde_json::json!({"x":1})
        );
        assert!(decode_frame(&path, "json", &LargeFramePolicy::Exact).is_err());
    }

    #[test]
    fn malformed_frames_fail_without_publishing_a_partial_delta() {
        let fixture = Fixture::new();
        let path = fixture.0.join("frame.json");
        for fields in [
            r#""base_checkpoint":null,"base_checkpoint":null,"upsert":{}"#,
            r#""upsert":{"a":{"bbox":[0,0,0,0]}}"#,
            r#""upsert":{"a":{"kind":"pin"}}"#,
            r#""upsert":{"a":{"kind":"pin","bbox":[0,0,1,1],"orient":null,"orient":0}}"#,
        ] {
            let frame = format!(
                r#"{{"sequence":0,"checkpoint":true,"base_revision":-1,"remove":[],{fields}}}"#
            );
            std::fs::write(&path, frame).unwrap();
            for policy in [
                LargeFramePolicy::Exact,
                LargeFramePolicy::for_shared_shapes(1_000_000),
            ] {
                assert!(decode_frame(&path, "json", &policy).is_err(), "{fields}");
            }
        }
    }
}
