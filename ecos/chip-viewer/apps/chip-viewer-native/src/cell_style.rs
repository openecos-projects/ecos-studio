//! Shared viewer and Replay cell classification and display styles.
use chipgeom_format::{replay::Object, ClockNodeKind, CLOCK_NODE_SINK};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    sync::Arc,
};

fn detail_color(layer: u16, name: &str, brightness: f32, alpha: u8) -> [u8; 4] {
    let mut rgba = chip_display::LayerStyle::default_for_metadata(
        layer,
        name,
        usize::from(layer),
        chip_display::ColorTheme::Foundry,
    )
    .rgba;
    for channel in &mut rgba[..3] {
        *channel = (f32::from(*channel) * brightness).round().min(255.0) as u8;
    }
    rgba[3] = alpha;
    rgba
}

pub fn special_detail_rgba_2d(layer_id: u16, layer_name: &str, is_pin: bool) -> [u8; 4] {
    let (brightness, alpha) = if is_pin { (1.08, 235) } else { (0.62, 115) };
    detail_color(layer_id, layer_name, brightness, alpha)
}

pub fn special_detail_rgba_3d(layer_id: u16, layer_name: &str, is_pin: bool) -> [u8; 4] {
    detail_color(layer_id, layer_name, if is_pin { 1.08 } else { 0.56 }, 255)
}

pub fn special_detail_z_band(lo: f32, hi: f32, is_pin: bool) -> (f32, f32) {
    let h = (hi - lo).max(1.);
    if is_pin {
        (lo + h * 0.12, hi + h * 0.16)
    } else {
        (lo, lo + h * 0.80)
    }
}

pub fn inset_special_obs_rect(mut bbox: [i64; 4], parent: [i64; 4]) -> [i64; 4] {
    let span = parent[2]
        .saturating_sub(parent[0])
        .min(parent[3].saturating_sub(parent[1]));
    if span >= 4000 {
        let inset = ((span as f64 * 0.015).round() as i64).clamp(1, 250);
        if bbox[2].saturating_sub(bbox[0]) > 2 * inset
            && bbox[3].saturating_sub(bbox[1]) > 2 * inset
        {
            for edge in 0..4 {
                if bbox[edge].abs_diff(parent[edge]) <= 1 {
                    bbox[edge] += if edge < 2 { inset } else { -inset };
                }
            }
        }
    }
    bbox
}

pub fn is_macro_master_type(master_type: &str) -> bool {
    master_type.trim().to_ascii_uppercase().starts_with("BLOCK")
}
pub fn is_io_master_type(master_type: &str) -> bool {
    let upper = master_type.to_ascii_uppercase();
    let mut tokens = upper.split_whitespace();
    match tokens.next() {
        Some("PAD" | "COVER") => true,
        Some("RING") => tokens.next().is_none(),
        Some("ENDCAP") => {
            matches!(
                tokens.next(),
                Some("BOTTOMLEFT" | "BOTTOMRIGHT" | "TOPLEFT" | "TOPRIGHT")
            ) && tokens.next().is_none()
        }
        _ => false,
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum CellKind {
    Filler,
    Decap,
    TapTie,
    Logic,
    Sequential,
    Buffer,
    Clock,
    Macro,
    IoCell,
}
impl CellKind {
    pub const LEGEND: &'static [Self] = &[
        Self::Clock,
        Self::Buffer,
        Self::Sequential,
        Self::Logic,
        Self::TapTie,
        Self::Decap,
        Self::Filler,
        Self::Macro,
        Self::IoCell,
    ];
    fn style(self) -> ([u8; 3], f32, &'static str) {
        match self {
            Self::Filler => ([37, 64, 59], 120., "Filler"),
            Self::Decap => ([46, 89, 81], 135., "Decap"),
            Self::TapTie => ([58, 111, 120], 155., "Tap / Tie"),
            Self::Logic => ([70, 147, 129], 195., "Logic"),
            Self::Sequential => ([86, 176, 142], 220., "Sequential (FF)"),
            Self::Buffer => ([116, 199, 178], 235., "Buffer / Delay"),
            Self::Clock => ([109, 227, 242], 255., "Clock"),
            Self::Macro => ([68, 96, 158], 220., "Macro"),
            Self::IoCell => ([66, 80, 98], 220., "IO Cell"),
        }
    }
    pub fn label(self) -> &'static str {
        self.style().2
    }
    pub fn is_macro_or_io(self) -> bool {
        matches!(self, Self::Macro | Self::IoCell)
    }
    pub fn rgba_3d(self) -> [u8; 4] {
        let [r, g, b] = self.style().0;
        [r, g, b, 255]
    }
    pub fn z_band_3d(self) -> (f32, f32) {
        (20., self.style().1)
    }
    pub fn tooltip(self) -> &'static str {
        match self {
            Self::Macro => "Block macros such as memories.",
            Self::IoCell => "Pad, ring, cover, and IO corner cells.",
            Self::Clock => "Clock-tree drivers and clock gating cells.",
            Self::Buffer => "Buffers, inverters, and delay cells.",
            Self::Sequential => "Flip-flops and latches.",
            Self::Logic => "Combinational logic and other functional cells.",
            Self::TapTie => "Well taps, tie cells, and row endcaps.",
            Self::Decap => "Decoupling capacitor cells.",
            Self::Filler => "Physical cells that fill placement gaps.",
        }
    }
    pub fn swatch_color(self) -> egui::Color32 {
        match self {
            Self::Macro => egui::Color32::from_rgb(88, 122, 186),
            Self::IoCell => egui::Color32::from_rgb(96, 120, 148),
            _ => self.color_2d(),
        }
    }
    pub fn viewer_style_2d(self, mut style: chip_display::LayerStyle) -> chip_display::LayerStyle {
        let (fill, frame) = match self {
            Self::Macro => (96, 220),
            Self::IoCell => (92, 210),
            Self::Clock => (152, 242),
            Self::Buffer => (116, 216),
            Self::Sequential => (102, 200),
            Self::Logic => (88, 182),
            Self::TapTie => (78, 158),
            Self::Decap => (68, 130),
            Self::Filler => (60, 115),
        };
        let [r, g, b, _] = self.color_2d().to_array();
        style.rgba = [r, g, b, fill];
        style.frame_rgba = [r, g, b, frame];
        style.fill_alpha = fill;
        style.frame_alpha = frame;
        style.line_width_px = 1;
        style.fill_pattern = chip_display::FillPattern::Solid;
        style
    }
    pub fn viewer_style_3d(self, mut style: chip_display::LayerStyle) -> chip_display::LayerStyle {
        style.rgba = self.rgba_3d();
        style.frame_rgba = style.rgba;
        style.fill_alpha = 255;
        style.frame_alpha = 255;
        style.fill_pattern = chip_display::FillPattern::Solid;
        style
    }
    pub fn color_2d(self) -> egui::Color32 {
        let [r, g, b] = match self {
            Self::Macro => [64, 86, 134],
            Self::IoCell => [56, 70, 88],
            _ => self.style().0,
        };
        egui::Color32::from_rgb(r, g, b)
    }
}

#[derive(Default)]
pub struct CellClassifier {
    macro_masters: Arc<HashSet<String>>,
    io_masters: Arc<HashSet<String>>,
    clock_instances: Arc<HashSet<String>>,
    master_cache: RefCell<HashMap<String, CellKind>>,
}
impl CellClassifier {
    pub fn new(
        macro_masters: Arc<HashSet<String>>,
        io_masters: Arc<HashSet<String>>,
        clocks: Arc<HashSet<String>>,
    ) -> Self {
        Self {
            macro_masters,
            io_masters,
            clock_instances: clocks,
            ..Default::default()
        }
    }
    pub fn special_kind(&self, object: &Object) -> Option<CellKind> {
        if object.kind == "macro" || self.macro_masters.contains(&object.master) {
            return Some(CellKind::Macro);
        }
        if self.io_masters.contains(&object.master) {
            return Some(CellKind::IoCell);
        }
        None
    }
    pub fn classify(&self, object: &Object) -> CellKind {
        if let Some(kind) = self.special_kind(object) {
            return kind;
        }
        classify_named(
            &object.master,
            &object.name,
            Some(&self.clock_instances),
            || {
                let mut cache = self.master_cache.borrow_mut();
                cache.get(&object.master).copied().unwrap_or_else(|| {
                    let kind = classify_master(&object.master);
                    cache.insert(object.master.clone(), kind);
                    kind
                })
            },
        )
    }
}

pub fn classify_db_instance(
    db: &chip_view_db::ChipViewDb,
    owner: &chipgeom_format::OwnerRef,
    clocks: Option<&HashSet<String>>,
) -> CellKind {
    let local = db
        .owner_local_name(owner)
        .and_then(chip_view_db::OwnerLocalInfo::parse);
    let master = local.as_ref().and_then(|i| i.field("master")).unwrap_or("");
    let master_type = if master.is_empty() {
        None
    } else {
        db.master_by_name(master).map(|m| m.master_type.as_str())
    };
    classify_master_and_name(
        master_type,
        master,
        db.owner_name(owner).unwrap_or(""),
        clocks,
    )
}

pub fn classify_master_and_name(
    master_type: Option<&str>,
    master: &str,
    name: &str,
    clocks: Option<&HashSet<String>>,
) -> CellKind {
    if master_type.is_some_and(is_macro_master_type) {
        return CellKind::Macro;
    }
    if master_type.is_some_and(is_io_master_type) {
        return CellKind::IoCell;
    }
    classify_named(master, name, clocks, || classify_master(master))
}

fn classify_named(
    master: &str,
    instance: &str,
    clocks: Option<&HashSet<String>>,
    master_kind: impl FnOnce() -> CellKind,
) -> CellKind {
    let name = instance.as_bytes();
    let starts = |prefix: &[u8]| {
        name.get(..prefix.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
    };
    if (!name.is_empty() && clocks.is_some_and(|set| set.contains(instance)))
        || starts(b"CTS_")
        || starts(b"CLKBUF")
        || starts(b"CLK_BUF")
        || name.windows(5).any(|s| s.eq_ignore_ascii_case(b"_CTS_"))
    {
        return CellKind::Clock;
    }
    let kind = master_kind();
    if kind == CellKind::Logic
        && [b"BNDRY_".as_slice(), b"TAP_", b"ENDCAP_", b"WELLTAP_"]
            .into_iter()
            .any(starts)
    {
        CellKind::TapTie
    } else if master.is_empty() {
        let lower = instance.trim().to_ascii_lowercase();
        if lower.contains("decap") || lower.contains("fillcap") {
            CellKind::Decap
        } else if lower.contains("tapcell")
            || lower.contains("welltap")
            || lower.contains("endcap")
            || lower.contains("tapvpwr")
            || lower.contains("tapvgnd")
            || lower.starts_with("tap")
            || lower.ends_with("_tap")
            || lower.contains("_tap_")
            || lower.contains("__tap")
        {
            CellKind::TapTie
        } else if lower.contains("fill") || lower.starts_with("phy_") {
            CellKind::Filler
        } else {
            kind
        }
    } else {
        kind
    }
}
fn classify_master(master: &str) -> CellKind {
    let u = master.trim().to_ascii_uppercase();
    let prefixes = |list: &[&str]| list.iter().any(|p| u.starts_with(p));
    if u.contains("FILLCAP") || u.contains("DECAP") || u.starts_with("DCAP") {
        CellKind::Decap
    } else if prefixes(&["FILL", "GFILL"]) && !u.contains("TAP") && !u.contains("CAP") {
        CellKind::Filler
    } else if prefixes(&[
        "TAP", "FILLTAP", "WELLTAP", "ENDCAP", "BOUNDARY", "TIEHI", "TIELO", "GTIE", "ANTENNA",
    ]) || u
        .strip_prefix("ANT")
        .is_some_and(|s| s.is_empty() || s.starts_with('_') || s.as_bytes()[0].is_ascii_digit())
    {
        CellKind::TapTie
    } else if prefixes(&["CKGT", "ICG", "CLKBUF", "CLKG", "CKBUF", "CKBD", "DCCK"]) {
        CellKind::Clock
    } else if prefixes(&[
        "DFF", "SDFF", "EDFF", "GDFF", "MDFF", "LAT", "GLAT", "TLAT", "DLAT",
    ]) {
        CellKind::Sequential
    } else if prefixes(&[
        "BUF", "INV", "CLKINV", "DEL", "DLY", "GBUF", "GINV", "TBUF", "TINV", "NBUF",
    ]) {
        CellKind::Buffer
    } else {
        CellKind::Logic
    }
}
pub fn clock_tree_driver_instances(tree: &chipgeom_reader::ClockTreeSnapshot) -> HashSet<String> {
    use ClockNodeKind::*;
    tree.nodes
        .iter()
        .filter(|n| {
            n.flags & CLOCK_NODE_SINK == 0
                && [
                    InternalRoot,
                    BufferInput,
                    BufferOutput,
                    InverterInput,
                    InverterOutput,
                    IcgInput,
                    IcgOutput,
                ]
                .iter()
                .any(|k| *k as u8 == n.kind)
        })
        .filter_map(|n| tree.node_instance(n))
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use CellKind::*;
    #[test]
    fn lef_classes_preserve_row_endcaps() {
        for t in ["BLOCK", " block blackbox ", "Block Soft"] {
            assert!(is_macro_master_type(t));
        }
        for t in [
            "pad",
            "Pad Spacer",
            "PAD INPUT",
            "PAD OUTPUT",
            "PAD INOUT",
            "PAD POWER",
            "PAD AREAIO",
            " ring ",
            "COVER",
            "cover bump",
            "endcap   bottomleft",
            "ENDCAP TOPRIGHT",
            "ENDCAP TOPLEFT",
            "ENDCAP BOTTOMRIGHT",
        ] {
            assert!(is_io_master_type(t), "{t}");
        }
        for t in [
            "ENDCAP",
            "ENDCAP PRE",
            "ENDCAP POST",
            "CORE",
            "PADDED",
            "ENDCAP TOP",
        ] {
            assert!(!is_io_master_type(t), "{t}");
            assert!(!is_macro_master_type(t));
        }
    }
    #[test]
    fn classifies_real_masters_with_instance_precedence() {
        let c = CellClassifier::new(
            Arc::new(["RAM".into()].into()),
            Arc::new(["PCORNER".into()].into()),
            Arc::new(["driver".into()].into()),
        );
        for (master, name, kind) in [
            ("FILL16_9THVT", "", Filler),
            ("FILLCAP32_9TSVT", "BNDRY_CAP_337", Decap),
            ("TAPX1_9TSVT", "BNDRY_CAP_1", TapTie),
            ("TIELOX1_9TSVT", "", TapTie),
            ("ANTENNAX1_9THVT", "", TapTie),
            ("ANT0", "", TapTie),
            ("ANT_AL", "", TapTie),
            ("ANTLER", "", Logic),
            ("DFFQX0P5_9TSVT", "", Sequential),
            ("BUFX6_9TLVT", "", Buffer),
            ("DEL4X0P5_9THVT", "", Buffer),
            ("CKGTX0P5_9TSVT", "", Clock),
            ("ICGX0P5H7H", "", Clock),
            ("BUFX8_9TLVT", "cts_flow_clk_a", Clock),
            ("BUFX8_9TLVT", "a", Buffer),
            ("CLKNAND2X0P5_9TSVT", "", Logic),
            ("CLKMX2X0P5_9TSVT", "", Logic),
            ("CLKINVX0P5_9TSVT", "", Buffer),
            ("CLKINVX0P5_9TSVT", "driver", Clock),
            ("GENERIC", "bndry_1", TapTie),
            ("GENERIC", "regular", Logic),
            ("PCORNER", "cts_a", IoCell),
            ("RAM", "driver", Macro),
        ] {
            let o = serde_json::from_value(
                serde_json::json!({"kind":"instance","bbox":[0,0,1,1],"master":master,"name":name}),
            )
            .unwrap();
            assert_eq!(c.classify(&o), kind, "{master} / {name}");
        }
    }
    #[test]
    fn tree_excludes_sinks_and_boundaries() {
        let mut tree = chipgeom_reader::ClockTreeSnapshot::default();
        for (kind, flags, name) in [
            (ClockNodeKind::InternalRoot, 0, "root"),
            (ClockNodeKind::BufferInput, 0, "buf"),
            (ClockNodeKind::BufferOutput, 0, "buf"),
            (ClockNodeKind::IcgOutput, CLOCK_NODE_SINK, "flagged"),
            (ClockNodeKind::Sink, 0, "dff"),
            (ClockNodeKind::MacroBoundary, 0, "ram"),
        ] {
            tree.nodes.push(chipgeom_format::ClockNodeRecord {
                kind: kind as u8,
                flags,
                instance_offset: tree.strings.len() as u32,
                instance_size: name.len() as u32,
                ..Default::default()
            });
            tree.strings.extend_from_slice(name.as_bytes());
        }
        assert_eq!(
            clock_tree_driver_instances(&tree),
            ["root".into(), "buf".into()].into()
        );
    }
}
