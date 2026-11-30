//! Smooth visual scrolling, separate from source-time visibility of log lines.
#[derive(Default)]
pub struct LogScroll {
    pub offset: f32,
}
impl LogScroll {
    pub fn advance(&mut self, maximum: f32, row: f32, dt: f32, synced: bool, follow: bool) -> f32 {
        // A rewind must never retain an offset beyond the available source lines.
        self.offset = self.offset.min(maximum);
        if follow {
            if synced && maximum - self.offset > row * 18.0 {
                self.offset = maximum - row * 12.0;
            }
            let distance = maximum - self.offset;
            let speed = if synced {
                (distance * 3.5).clamp(row * 4.0, row * 11.0)
            } else {
                row * 5.0
            };
            self.offset += (speed * dt.clamp(0.0, 0.1)).min(distance.max(0.0));
        }
        self.offset
    }
    pub fn reset(&mut self) {
        *self = Self::default();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn appended_lines_scroll_smoothly_and_rewind_clamps_immediately() {
        let mut scroll = LogScroll::default();
        let row = 16.0;
        let maximum = 1600.0;
        let dt = 1.0 / 60.0;
        let near_tail = maximum - 12.0 * row;
        let offset = scroll.advance(maximum, row, dt, true, true);
        assert!((offset - near_tail - 11.0 * row * dt).abs() < 0.001);
        let next = scroll.advance(maximum, row, dt, true, true);
        assert!(next > offset && next < maximum);
        for _ in 0..180 {
            scroll.advance(maximum, row, dt, true, true);
        }
        assert_eq!(scroll.offset, maximum);
        assert_eq!(scroll.advance(48.0, row, dt, true, false), 48.0);
        assert_eq!(scroll.advance(0.0, row, dt, true, true), 0.0);
    }
    #[test]
    fn legacy_browsing_moves_without_inventing_line_timestamps() {
        let mut scroll = LogScroll::default();
        assert_eq!(scroll.advance(1752.0, 18.0, 0.1, false, true), 9.0);
        assert_eq!(scroll.advance(1752.0, 18.0, 0.1, false, false), 9.0);
        scroll.reset();
        assert_eq!(scroll.offset, 0.0);
    }
}
