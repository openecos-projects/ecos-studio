use chip_display::LayerStyle;
use chip_model::OwnerType;
use chip_render::geometry2d::{
    draw_rect, paint_pattern_fallback, PaintCommand, PaintSink, MIN_SHAPE_SCREEN_SIZE,
};
use chip_view_backend::RenderPrimitive;
use eframe::egui::{Painter, Rect, Stroke, StrokeKind, Vec2};

use super::super::{style_for_owner_type, DrawingCategory};

pub(super) fn paint(painter: &Painter, primitive: &RenderPrimitive, rect: Rect, style: LayerStyle) {
    let owner = match primitive.drawing_category {
        category if category == DrawingCategory::Vias as u8 => Some(OwnerType::Via),
        category if category == DrawingCategory::IoPins as u8 => {
            // Tag 5 identifies projected instance Pin geometry.
            Some(if primitive.entity_id >> 60 == 5 {
                OwnerType::InstancePinPortShape
            } else {
                OwnerType::IoPinPortShape
            })
        }
        category if category == DrawingCategory::Halo as u8 => Some(OwnerType::InstanceHalo),
        category if category <= DrawingCategory::InstanceFiller as u8 => {
            Some(OwnerType::InstanceBBox)
        }
        category if category == DrawingCategory::Placement as u8 => Some(OwnerType::Row),
        category if category == DrawingCategory::Obstructions as u8 => Some(OwnerType::Obs),
        category if category == DrawingCategory::Fill as u8 => Some(OwnerType::Fill),
        category if category == DrawingCategory::Regions as u8 => Some(OwnerType::Region),
        category if category == DrawingCategory::Boundaries as u8 => Some(OwnerType::Die),
        category
            if category == DrawingCategory::PdnPower as u8
                || category == DrawingCategory::PdnGround as u8 =>
        {
            Some(OwnerType::SpecialWireSegment)
        }
        _ => None,
    };
    let style = style_for_owner_type(style, owner);
    let size = rect.size().max(Vec2::splat(MIN_SHAPE_SCREEN_SIZE));
    draw_rect(
        Rect::from_center_size(rect.center(), size),
        painter.clip_rect(),
        &style,
        &mut EguiPainter(painter),
    );
}

struct EguiPainter<'a>(&'a Painter);

impl PaintSink for EguiPainter<'_> {
    fn paint(&mut self, command: PaintCommand) {
        match command {
            PaintCommand::FillRect { rect, rgba } => {
                self.0.rect_filled(rect, 0.0, super::color(rgba));
            }
            PaintCommand::PatternRect {
                rect,
                pattern,
                rgba,
            } => {
                paint_pattern_fallback(self, rect, pattern, rgba);
            }
            PaintCommand::FrameRect { rect, width, rgba } => {
                self.0.rect_stroke(
                    rect,
                    0.0,
                    Stroke::new(width, super::color(rgba)),
                    StrokeKind::Inside,
                );
            }
            PaintCommand::Line {
                points,
                width,
                rgba,
            } => {
                self.0
                    .line_segment(points, Stroke::new(width, super::color(rgba)));
            }
            PaintCommand::Disc {
                center,
                radius,
                rgba,
            } => {
                self.0.circle_filled(center, radius, super::color(rgba));
            }
        }
    }
}
