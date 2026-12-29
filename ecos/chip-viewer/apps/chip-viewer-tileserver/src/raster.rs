use chip_display::FillPattern;
use chip_render::geometry2d::{PaintCommand, PaintSink};
use emath::{pos2, Pos2, Rect, Vec2};
use std::io::Cursor;
use std::ops::Range;

pub struct RgbaCanvas {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
    pattern_origin: (usize, usize),
    remaining_pixels: usize,
    exhausted: bool,
}

impl RgbaCanvas {
    pub fn new(width: u32, height: u32) -> Self {
        let pixel_count = width as usize * height as usize;
        Self {
            width,
            height,
            pixels: vec![0; pixel_count * 4],
            pattern_origin: (0, 0),
            remaining_pixels: pixel_count.saturating_mul(24),
            exhausted: false,
        }
    }

    pub(crate) fn with_pattern_origin(mut self, x: u32, y: u32) -> Self {
        self.pattern_origin = (x as usize, y as usize);
        self
    }

    pub fn exhausted(&self) -> bool {
        self.exhausted
    }

    fn range(low: f32, high: f32, max: u32) -> Range<usize> {
        low.floor().clamp(0.0, max as f32) as usize..high.ceil().clamp(0.0, max as f32) as usize
    }

    fn rows(&self, rect: Rect) -> Range<usize> {
        Self::range(rect.min.y, rect.max.y, self.height)
    }

    fn columns(&self, rect: Rect) -> Range<usize> {
        Self::range(rect.min.x, rect.max.x, self.width)
    }

    fn scan(&mut self, y: usize, xs: Range<usize>, rgba: [u8; 4], coverage: impl Fn(usize) -> f32) {
        if xs.is_empty() || self.exhausted || rgba[3] == 0 {
            return;
        }
        let Some(remaining) = self.remaining_pixels.checked_sub(xs.len()) else {
            self.exhausted = true;
            return;
        };
        self.remaining_pixels = remaining;
        let row = y * self.width as usize;
        let pixels = &mut self.pixels[(row + xs.start) * 4..(row + xs.end) * 4];
        for (x, pixel) in xs.zip(pixels.chunks_exact_mut(4)) {
            let alpha = (coverage(x) * f32::from(rgba[3])).round() as u32;
            if alpha == 0 {
                continue;
            }
            if alpha == 255 || pixel[3] == 0 {
                pixel.copy_from_slice(&[rgba[0], rgba[1], rgba[2], alpha as u8]);
                continue;
            }
            let behind = u32::from(pixel[3]) * (255 - alpha);
            let front = alpha * 255;
            let combined = front + behind;
            for channel in 0..3 {
                pixel[channel] = ((u32::from(rgba[channel]) * front
                    + u32::from(pixel[channel]) * behind
                    + combined / 2)
                    / combined) as u8;
            }
            pixel[3] = ((combined + 127) / 255) as u8;
        }
    }

    fn fill(&mut self, rect: Rect, rgba: [u8; 4], pattern: FillPattern) {
        if !rect.is_positive() || rgba[3] == 0 {
            return;
        }
        if pattern == FillPattern::XMark {
            let visible = rect.intersect(Rect::from_min_max(
                Pos2::ZERO,
                pos2(self.width as f32, self.height as f32),
            ));
            if visible.is_positive() {
                self.segment(visible.left_top(), visible.right_bottom(), 0.5, rgba);
                self.segment(visible.right_top(), visible.left_bottom(), 0.5, rgba);
            }
            return;
        }
        let columns = self.columns(rect);
        let (origin_x, origin_y) = self.pattern_origin;
        for y in self.rows(rect) {
            let vertical = overlap(y, rect.min.y, rect.max.y);
            self.scan(y, columns.clone(), rgba, |x| {
                if matches_pattern(pattern, x + origin_x, y + origin_y) {
                    vertical * overlap(x, rect.min.x, rect.max.x)
                } else {
                    0.0
                }
            });
            if self.exhausted {
                break;
            }
        }
    }

    fn frame(&mut self, rect: Rect, width: f32, rgba: [u8; 4]) {
        if !rect.is_positive() || width <= 0.0 {
            return;
        }
        let inner = rect.shrink(width);
        if !inner.is_positive() {
            self.fill(rect, rgba, FillPattern::Solid);
            return;
        }
        let columns = self.columns(rect);
        let inner_left = (inner.min.x.ceil() as usize).clamp(columns.start, columns.end);
        let inner_right = (inner.max.x.floor() as usize).clamp(inner_left, columns.end);
        for y in self.rows(rect) {
            let vertical = overlap(y, rect.min.y, rect.max.y);
            let cutout = overlap(y, inner.min.y, inner.max.y);
            let coverage = |x| {
                (vertical * overlap(x, rect.min.x, rect.max.x)
                    - cutout * overlap(x, inner.min.x, inner.max.x))
                .max(0.0)
            };
            if cutout == 1.0 {
                self.scan(y, columns.start..inner_left, rgba, coverage);
                self.scan(y, inner_right..columns.end, rgba, coverage);
            } else {
                self.scan(y, columns.clone(), rgba, coverage);
            }
            if self.exhausted {
                break;
            }
        }
    }

    fn segment(&mut self, a: Pos2, b: Pos2, radius: f32, rgba: [u8; 4]) {
        if !a.x.is_finite()
            || !a.y.is_finite()
            || !b.x.is_finite()
            || !b.y.is_finite()
            || !radius.is_finite()
            || radius <= 0.0
        {
            return;
        }
        let delta = b - a;
        let length_squared = delta.length_sq();
        let extent = radius + 0.5;
        let rect = Rect::from_two_pos(a, b).expand(extent);
        for y in self.rows(rect) {
            let row = y as f32 + 0.5;
            let (left, right) = if delta.y == 0.0 {
                (rect.min.x, rect.max.x)
            } else {
                let first = ((row - extent - a.y) / delta.y).clamp(0.0, 1.0);
                let last = ((row + extent - a.y) / delta.y).clamp(0.0, 1.0);
                let x0 = a.x + delta.x * first;
                let x1 = a.x + delta.x * last;
                (x0.min(x1) - extent, x0.max(x1) + extent)
            };
            self.scan(y, Self::range(left, right, self.width), rgba, |x| {
                let offset = pos2(x as f32 + 0.5, row) - a;
                let closest = if length_squared > 0.0 {
                    delta * (offset.dot(delta) / length_squared).clamp(0.0, 1.0)
                } else {
                    Vec2::ZERO
                };
                (extent - (offset - closest).length()).clamp(0.0, 1.0)
            });
            if self.exhausted {
                break;
            }
        }
    }

    pub fn overview(&mut self, rect: Rect, rgba: [u8; 4], count: u32) {
        let alpha = (44.0 + (count as f32).sqrt() * 5.0)
            .round()
            .clamp(44.0, 152.0) as u8;
        let [r, g, b, _] = rgba.map(|channel| (f32::from(channel) * 0.72).round() as u8);
        self.fill(rect, [r, g, b, alpha], FillPattern::Solid);
    }

    pub fn encode_png(&self) -> Result<Vec<u8>, png::EncodingError> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(Cursor::new(&mut bytes), self.width, self.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        encoder.set_filter(png::Filter::Sub);
        let mut writer = encoder.write_header()?;
        writer.write_image_data(&self.pixels)?;
        writer.finish()?;
        Ok(bytes)
    }
}

impl PaintSink for RgbaCanvas {
    fn paint(&mut self, command: PaintCommand) {
        match command {
            PaintCommand::FillRect { rect, rgba } => self.fill(rect, rgba, FillPattern::Solid),
            PaintCommand::PatternRect {
                rect,
                pattern,
                rgba,
            } => self.fill(rect, rgba, pattern),
            PaintCommand::FrameRect { rect, width, rgba } => self.frame(rect, width, rgba),
            PaintCommand::Line {
                points: [a, b],
                width,
                rgba,
            } => self.segment(a, b, width * 0.5, rgba),
            PaintCommand::Disc {
                center,
                radius,
                rgba,
            } => self.segment(center, center, radius, rgba),
        }
    }
}

fn overlap(pixel: usize, low: f32, high: f32) -> f32 {
    let start = pixel as f32;
    ((start + 1.0).min(high) - start.max(low)).clamp(0.0, 1.0)
}

fn matches_pattern(pattern: FillPattern, x: usize, y: usize) -> bool {
    match pattern {
        FillPattern::Solid => true,
        FillPattern::Hollow | FillPattern::XMark => false,
        FillPattern::SparseDots => x.is_multiple_of(9) && y.is_multiple_of(9),
        FillPattern::DenseDots => x.is_multiple_of(5) && y.is_multiple_of(5),
        FillPattern::DiagonalHatch => (x + y).is_multiple_of(7),
        FillPattern::CrossHatch => (x + y).is_multiple_of(7) || x % 7 == y % 7,
        FillPattern::HorizontalHatch => y.is_multiple_of(6),
        FillPattern::VerticalHatch => x.is_multiple_of(6),
        FillPattern::Grid => x.is_multiple_of(8) || y.is_multiple_of(8),
    }
}
