use egui::{style::WidgetVisuals, Color32, Stroke};
use std::path::{Path, PathBuf};

#[derive(
    Clone,
    Copy,
    Debug,
    Default,
    PartialEq,
    Eq,
    clap::ValueEnum,
    serde::Serialize,
    serde::Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub(crate) enum UiTheme {
    #[default]
    Dark,
    Light,
}

impl UiTheme {
    pub(super) fn opposite(self) -> Self {
        match self {
            Self::Dark => Self::Light,
            Self::Light => Self::Dark,
        }
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Dark => "Dark",
            Self::Light => "Light",
        }
    }

    pub(super) fn visuals(self) -> egui::Visuals {
        match self {
            Self::Dark => {
                let mut visuals = egui::Visuals::dark();
                let accent = Color32::from_rgb(56, 189, 248);
                let foreground = Color32::from_rgb(241, 245, 249);
                let muted = Color32::from_rgb(203, 213, 225);
                let border = Color32::from_rgb(38, 52, 74);
                visuals.panel_fill = Color32::from_rgb(11, 17, 30);
                visuals.window_fill = Color32::from_rgb(15, 23, 42);
                visuals.extreme_bg_color = Color32::from_rgb(7, 11, 20);
                visuals.faint_bg_color = Color32::from_rgb(18, 28, 46);
                visuals.code_bg_color = Color32::from_rgb(10, 16, 28);
                visuals.hyperlink_color = accent;
                visuals.selection.bg_fill = Color32::from_rgba_unmultiplied(14, 165, 233, 72);
                visuals.selection.stroke = Stroke::new(1.0, accent);
                visuals.window_stroke = Stroke::new(1.0, border);
                visuals.override_text_color = None;
                let widgets = &mut visuals.widgets;
                set_widget_colors(
                    &mut widgets.noninteractive,
                    visuals.panel_fill,
                    border,
                    muted,
                );
                set_widget_colors(
                    &mut widgets.inactive,
                    Color32::from_rgb(22, 32, 51),
                    border,
                    muted,
                );
                set_widget_colors(
                    &mut widgets.hovered,
                    Color32::from_rgb(29, 42, 66),
                    border,
                    foreground,
                );
                set_widget_colors(
                    &mut widgets.active,
                    Color32::from_rgb(26, 52, 77),
                    accent,
                    foreground,
                );
                visuals
            }
            Self::Light => {
                let mut visuals = egui::Visuals::light();
                let accent = Color32::from_rgb(2, 132, 199);
                let foreground = Color32::from_rgb(15, 23, 42);
                let muted = Color32::from_rgb(51, 65, 85);
                let border = Color32::from_rgb(203, 213, 225);
                visuals.panel_fill = Color32::from_rgb(235, 240, 247);
                visuals.window_fill = Color32::WHITE;
                visuals.extreme_bg_color = Color32::from_rgb(244, 247, 251);
                visuals.faint_bg_color = Color32::from_rgb(236, 242, 249);
                visuals.hyperlink_color = accent;
                visuals.selection.bg_fill = Color32::from_rgba_unmultiplied(2, 132, 199, 44);
                visuals.selection.stroke = Stroke::new(1.0, accent);
                visuals.window_stroke = Stroke::new(1.0, border);
                let widgets = &mut visuals.widgets;
                set_widget_colors(
                    &mut widgets.noninteractive,
                    visuals.panel_fill,
                    border,
                    muted,
                );
                set_widget_colors(
                    &mut widgets.inactive,
                    Color32::from_rgb(226, 233, 243),
                    border,
                    muted,
                );
                set_widget_colors(
                    &mut widgets.hovered,
                    Color32::from_rgb(230, 238, 248),
                    border,
                    foreground,
                );
                set_widget_colors(
                    &mut widgets.active,
                    Color32::from_rgb(219, 234, 254),
                    accent,
                    foreground,
                );
                visuals
            }
        }
    }
}

fn set_widget_colors(widget: &mut WidgetVisuals, fill: Color32, border: Color32, text: Color32) {
    widget.bg_fill = fill;
    if widget.weak_bg_fill != Color32::TRANSPARENT {
        widget.weak_bg_fill = fill;
    }
    widget.bg_stroke.color = border;
    widget.fg_stroke.color = text;
}

thread_local! {
    // These colors are used by the native UI's custom painters on the UI thread.
    static THEME: std::cell::Cell<UiTheme> = const { std::cell::Cell::new(UiTheme::Dark) };
}

pub(super) fn set_palette(theme: UiTheme) {
    THEME.set(theme);
}

pub(super) fn palette(dark: [u8; 3], light: [u8; 3]) -> egui::Color32 {
    let [r, g, b] = match THEME.get() {
        UiTheme::Dark => dark,
        UiTheme::Light => light,
    };
    egui::Color32::from_rgb(r, g, b)
}

pub(crate) fn install_cjk_fonts(ctx: &egui::Context) {
    let mut definitions = egui::FontDefinitions::default();
    if append_fallback(
        &mut definitions,
        system_font_paths().iter().map(PathBuf::as_path),
    ) {
        ctx.set_fonts(definitions);
    }
}

fn append_fallback<'a>(
    definitions: &mut egui::FontDefinitions,
    paths: impl IntoIterator<Item = &'a Path>,
) -> bool {
    let Some(bytes) = paths.into_iter().find_map(|path| {
        let bytes = std::fs::read(path).ok()?;
        matches!(bytes.get(..4), Some(b"ttcf" | b"OTTO" | b"\0\x01\0\0")).then_some(bytes)
    }) else {
        return false;
    };
    let name = "system-cjk";
    definitions
        .font_data
        .insert(name.into(), egui::FontData::from_owned(bytes).into());
    for family in [egui::FontFamily::Proportional, egui::FontFamily::Monospace] {
        definitions
            .families
            .entry(family)
            .or_default()
            .push(name.into());
    }
    true
}

fn system_font_paths() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let root = std::env::var_os("WINDIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        return ["msyh.ttc", "msyh.ttf", "simhei.ttf"]
            .map(|name| root.join("Fonts").join(name))
            .to_vec();
    }
    #[cfg(target_os = "macos")]
    let paths = [
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/LanguageSupport/PingFang.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc",
    ];
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let paths = [
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJKsc-Regular.otf",
        "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
        "/usr/share/fonts/opentype/source-han-sans/SourceHanSansSC-Regular.otf",
        "/usr/share/fonts/adobe-source-han-sans/SourceHanSansSC-Regular.otf",
        "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
        "/usr/share/fonts/truetype/droid/DroidSansFallback.ttf",
    ];
    #[cfg(not(target_os = "windows"))]
    paths.into_iter().map(PathBuf::from).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::ValueEnum;

    #[test]
    fn theme_values_and_visuals() {
        assert_eq!(UiTheme::default(), UiTheme::Dark);
        assert_eq!(UiTheme::from_str("light", false), Ok(UiTheme::Light));
        assert_eq!(UiTheme::from_str("dark", false), Ok(UiTheme::Dark));
        assert!(UiTheme::from_str("blue", false).is_err());
        assert!(!UiTheme::Light.visuals().dark_mode);
        assert!(UiTheme::Dark.visuals().dark_mode);
    }

    #[test]
    fn dark_visuals_use_obsidian_chrome() {
        let visuals = UiTheme::Dark.visuals();
        assert_eq!(visuals.panel_fill, Color32::from_rgb(11, 17, 30));
        assert_eq!(visuals.window_fill, Color32::from_rgb(15, 23, 42));
        assert_eq!(
            visuals.selection.bg_fill,
            Color32::from_rgba_unmultiplied(14, 165, 233, 72)
        );
        assert_eq!(
            visuals.selection.stroke,
            Stroke::new(1.0, Color32::from_rgb(56, 189, 248))
        );
    }

    #[test]
    fn light_visuals_use_cleanroom_chrome() {
        let visuals = UiTheme::Light.visuals();
        assert_eq!(visuals.panel_fill, Color32::from_rgb(235, 240, 247));
        assert_eq!(visuals.window_fill, Color32::WHITE);
        assert_eq!(
            visuals.selection.bg_fill,
            Color32::from_rgba_unmultiplied(2, 132, 199, 44)
        );
        assert_eq!(
            visuals.selection.stroke,
            Stroke::new(1.0, Color32::from_rgb(2, 132, 199))
        );
    }

    #[test]
    fn readable_font_is_appended_to_both_families() {
        let mut fonts = egui::FontDefinitions::default();
        let families = fonts.families.clone();
        let dir = crate::app::tests::temp_snapshot_dir("cjk-fallback");
        let path = dir.join("fallback.ttf");
        let font = fonts.font_data.values().next().unwrap();
        std::fs::write(&path, &font.font).unwrap();
        assert!(append_fallback(
            &mut fonts,
            [dir.join("missing.ttc").as_path(), path.as_path()]
        ));
        for family in [egui::FontFamily::Proportional, egui::FontFamily::Monospace] {
            let mut expected = families[&family].clone();
            expected.push("system-cjk".into());
            assert_eq!(fonts.families[&family], expected);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_fonts_leave_builtins_available() {
        let mut fonts = egui::FontDefinitions::default();
        let families = fonts.families.clone();
        assert!(!append_fallback(
            &mut fonts,
            [Path::new("missing-cjk-font.ttc")]
        ));
        assert_eq!(fonts.families, families);
    }
}
