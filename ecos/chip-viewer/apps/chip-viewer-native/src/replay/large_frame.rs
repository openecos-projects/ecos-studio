//! Choose one stable sampling predicate for a recording, including its checkpoints.
use super::data::{fingerprint, normalized_relative, within};
use chipgeom_format::replay::Manifest;
use std::path::Path;

pub(super) const MIB: u64 = 1 << 20;

pub(super) fn env_mib(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(default)
        .saturating_mul(MIB)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LargeFramePolicy {
    #[default]
    Exact,
    Sampled(SampleConfig),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SampleConfig {
    pub skip_track_grid: bool,
    pub strip_instance_pins: bool,
    pub via_stride: u64,
    pub wire_stride: u64,
    pub route_patch_stride: u64,
}

impl LargeFramePolicy {
    fn strides(via_stride: u64, wire_stride: u64, route_patch_stride: u64) -> Self {
        Self::Sampled(SampleConfig {
            skip_track_grid: true,
            strip_instance_pins: true,
            via_stride,
            wire_stride,
            route_patch_stride,
        })
    }

    pub fn for_manifest(root: &Path, manifest: &Manifest) -> Self {
        let threshold = env_mib("ECOS_REPLAY_LARGE_FRAME_THRESHOLD_MIB", 8);
        if let Some(count) = manifest.frames.iter().filter_map(|f| f.object_count).max() {
            return Self::for_object_count(count);
        }
        let max = manifest
            .frames
            .iter()
            .filter_map(|frame| {
                let path = normalized_relative(Path::new(&frame.path)).ok()?;
                let size = if manifest.files.is_empty() {
                    within(root, &root.join(path))
                        .ok()?
                        .metadata()
                        .ok()
                        .map(|m| m.len())
                } else {
                    fingerprint(manifest, &path).map(|fp| fp.size)
                }?;
                Some(
                    if matches!(
                        frame.encoding.as_deref(),
                        Some("gzip+bin" | "gzip+bin+base")
                    ) {
                        size.saturating_mul(6)
                    } else {
                        size
                    },
                )
            })
            .max()
            .unwrap_or(0);
        Self::for_bytes(max, threshold)
    }

    pub fn for_object_count(count: usize) -> Self {
        // Scale the default 250k activation threshold with the MiB override.
        let threshold = env_mib("ECOS_REPLAY_LARGE_FRAME_THRESHOLD_MIB", 8);
        let cutoff = u128::from(threshold) * 250_000 / u128::from(8 * MIB);
        if (count as u128) < cutoff {
            return Self::Exact;
        }

        match count {
            0..1_000_000 => Self::strides(4, 2, 2),
            1_000_000..3_000_000 => Self::strides(32, 8, 4),
            _ => {
                let scale = (count as u64 / 6_000_000).max(1);
                Self::strides(64 * scale, 16 * scale, 8 * scale)
            }
        }
    }

    fn for_bytes(bytes: u64, threshold: u64) -> Self {
        if bytes < threshold {
            Self::Exact
        } else if bytes < 40 * MIB {
            Self::strides(4, 2, 2)
        } else if bytes < 120 * MIB {
            Self::strides(32, 8, 4)
        } else {
            let scale = (bytes / (300 * MIB)).max(1);
            Self::strides(64 * scale, 16 * scale, 8 * scale)
        }
    }

    pub fn for_shared_shapes(count: usize) -> Self {
        match count {
            0..1_000_000 => Self::Exact,
            1_000_000..4_000_000 => Self::strides(16, 4, 4),
            4_000_000..10_000_000 => Self::strides(32, 8, 4),
            _ => {
                let scale = (count as u64 / 15_000_000).max(1);
                Self::strides(64 * scale, 16 * scale, 8 * scale)
            }
        }
    }

    pub fn with_shared_shapes(self, count: usize) -> Self {
        match (self, Self::for_shared_shapes(count)) {
            (Self::Exact, policy) | (policy, Self::Exact) => policy,
            (Self::Sampled(frame), Self::Sampled(shared)) => Self::Sampled(SampleConfig {
                skip_track_grid: frame.skip_track_grid || shared.skip_track_grid,
                strip_instance_pins: frame.strip_instance_pins || shared.strip_instance_pins,
                via_stride: frame.via_stride.max(shared.via_stride),
                wire_stride: frame.wire_stride.max(shared.wire_stride),
                route_patch_stride: frame.route_patch_stride.max(shared.route_patch_stride),
            }),
        }
    }

    pub fn is_sampled(&self) -> bool {
        matches!(self, Self::Sampled(_))
    }
    pub fn strip_instance_pins(&self) -> bool {
        matches!(self, Self::Sampled(cfg) if cfg.strip_instance_pins)
    }

    fn stride(&self, kind: &str) -> u64 {
        let Self::Sampled(cfg) = self else { return 1 };
        match kind {
            "track_grid" if cfg.skip_track_grid => 0,
            "via" => cfg.via_stride.max(1),
            "wire" => cfg.wire_stride.max(1),
            "route_patch" => cfg.route_patch_stride.max(1),
            _ => 1,
        }
    }

    fn keep(&self, kind: &str, hash: impl FnOnce() -> u64) -> bool {
        match self.stride(kind) {
            0 => false,
            1 => true,
            stride => hash().is_multiple_of(stride),
        }
    }

    pub fn keep_key(&self, kind: &str, key: &str) -> bool {
        self.keep(kind, || fnv1a64(key.as_bytes()))
    }
    pub fn keep_canonical_key(&self, kind: &str, hash: u64, ord: u32) -> bool {
        use std::io::Write;
        self.keep(kind, || {
            let mut suffix = [0u8; 28];
            let mut cursor = std::io::Cursor::new(suffix.as_mut_slice());
            write!(cursor, ":{hash:016x}:{ord}").expect("28 bytes fit a hex hash and u32 ordinal");
            let n = cursor.position() as usize;
            fnv_update(fnv_update(fnv1a64(b"g:"), kind.as_bytes()), &suffix[..n])
        })
    }
    pub fn keep_shared_hash(&self, kind: &str, hash: u64) -> bool {
        self.keep(kind, || hash)
    }
}

pub fn infer_kind_from_key(key: &str) -> Option<&'static str> {
    match key.strip_prefix("g:")?.split_once(':')?.0 {
        "via" => Some("via"),
        "wire" => Some("wire"),
        "route_patch" => Some("route_patch"),
        "track_grid" => Some("track_grid"),
        _ => None,
    }
}

pub(super) const FNV_OFFSET: u64 = 14695981039346656037;
pub(super) fn fnv_update(hash: u64, bytes: &[u8]) -> u64 {
    bytes
        .iter()
        .fold(hash, |h, &b| (h ^ u64::from(b)).wrapping_mul(1099511628211))
}
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    fnv_update(FNV_OFFSET, bytes)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SamplingSummary {
    pub sampled: bool,
    pub total_objects: usize,
    pub kept_objects: usize,
    pub skipped_track_grid: usize,
    pub dropped_vias: usize,
    pub dropped_wires: usize,
    pub dropped_patches: usize,
    pub stripped_instance_pins: bool,
}

impl SamplingSummary {
    pub fn is_active(&self) -> bool {
        self.sampled
    }
    pub fn record_kept(&mut self) {
        self.kept_objects += 1;
        self.total_objects += 1;
    }
    pub fn record_dropped(&mut self, kind: &str) {
        self.record_dropped_many(kind, 1);
    }
    pub fn record_dropped_many(&mut self, kind: &str, count: usize) {
        self.sampled = true;
        self.total_objects += count;
        match kind {
            "track_grid" => self.skipped_track_grid += count,
            "via" => self.dropped_vias += count,
            "wire" => self.dropped_wires += count,
            "route_patch" => self.dropped_patches += count,
            _ => {}
        }
    }
    pub fn stripped_pins(&mut self) {
        self.sampled = true;
        self.stripped_instance_pins = true;
    }
    pub fn merge(&mut self, other: Self) {
        self.sampled |= other.sampled;
        self.stripped_instance_pins |= other.stripped_instance_pins;
        self.total_objects += other.total_objects;
        self.kept_objects += other.kept_objects;
        self.skipped_track_grid += other.skipped_track_grid;
        self.dropped_vias += other.dropped_vias;
        self.dropped_wires += other.dropped_wires;
        self.dropped_patches += other.dropped_patches;
    }
    /// Align kept/total counts with the actual live object count in the scene
    /// so incremental updates to existing objects do not inflate the HUD count.
    pub fn sync_live_objects(&mut self, live_objects: usize) {
        self.kept_objects = live_objects;
        let dropped =
            self.skipped_track_grid + self.dropped_vias + self.dropped_wires + self.dropped_patches;
        self.total_objects = live_objects + dropped;
    }
    pub fn hud_text(&self) -> Option<String> {
        fn count(n: usize) -> String {
            if n >= 1_000_000 {
                format!("{:.2}M", n as f64 / 1e6)
            } else if n >= 1000 {
                format!("{:.0}k", n as f64 / 1e3)
            } else {
                n.to_string()
            }
        }
        self.is_active().then(|| {
            let detail =
                if self.dropped_vias > 0 || self.dropped_wires > 0 || self.dropped_patches > 0 {
                    "full cells, sampled routing"
                } else if self.skipped_track_grid > 0 {
                    "full cells, track grid hidden"
                } else {
                    "full cells, instance pins omitted"
                };
            format!(
                "Large-layout LOD · {} / {} objects ({detail})",
                count(self.kept_objects),
                count(self.total_objects)
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manifest_counts_precede_the_binary_size_fallback() {
        let frame = serde_json::json!({"sequence":0,"elapsed_ns":0,"phase":"input","subflow":"routing","state_domain":"native_input","path":"frame","encoding":"gzip+bin+base","checkpoint":true});
        let mut manifest: Manifest = serde_json::from_value(serde_json::json!({
            "schema":"ecos.replay.v3","status":"complete","duration_ns":0,"attempt_id":"a",
            "frames":[frame,frame],"files":{"frame":{"size":10*MIB,"sha256":""}}
        }))
        .unwrap();
        let policy = |m: &Manifest| LargeFramePolicy::for_manifest(Path::new("."), m);
        let threshold = env_mib("ECOS_REPLAY_LARGE_FRAME_THRESHOLD_MIB", 8);
        assert_eq!(
            policy(&manifest),
            LargeFramePolicy::for_bytes(60 * MIB, threshold)
        );
        manifest.frames[1].object_count = Some(1000);
        assert_eq!(policy(&manifest), LargeFramePolicy::for_object_count(1000));
        manifest.frames[0].object_count = Some(6_200_000);
        assert_eq!(
            policy(&manifest),
            LargeFramePolicy::for_object_count(6_200_000)
        );
    }

    #[test]
    fn canonical_key_sampling_matches_json_including_large_ordinals() {
        let policy = LargeFramePolicy::strides(4, 2, 2);
        for kind in ["wire", "route_patch", "track_grid", "via", "instance"] {
            for hash in 0..100 {
                for ord in [0, 1, u32::MAX] {
                    assert_eq!(
                        policy.keep_key(kind, &format!("g:{kind}:{hash:016x}:{ord}")),
                        policy.keep_canonical_key(kind, hash, ord)
                    );
                }
            }
        }
    }

    #[test]
    fn thresholds_and_hash_are_stable() {
        for (bytes, policy) in [
            (8 * MIB - 1, LargeFramePolicy::Exact),
            (8 * MIB, LargeFramePolicy::strides(4, 2, 2)),
            (40 * MIB, LargeFramePolicy::strides(32, 8, 4)),
            (120 * MIB, LargeFramePolicy::strides(64, 16, 8)),
            (600 * MIB, LargeFramePolicy::strides(128, 32, 16)),
        ] {
            assert_eq!(LargeFramePolicy::for_bytes(bytes, 8 * MIB), policy);
        }
        assert_eq!(fnv1a64(b"hello"), 0xa430d84680aabd0b);
        assert_eq!(infer_kind_from_key("g:wireless:x"), None);
        assert_eq!(
            LargeFramePolicy::for_shared_shapes(999_999),
            LargeFramePolicy::Exact
        );
        assert_eq!(
            LargeFramePolicy::for_shared_shapes(30_000_000),
            LargeFramePolicy::strides(128, 32, 16)
        );
    }
}
