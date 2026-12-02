const RADIUS: f32 = 22.0;

pub(super) fn interaction_rect(canvas: egui::Rect) -> egui::Rect {
    let center = egui::pos2(canvas.right() - 56.0, canvas.top() + 56.0);
    egui::Rect::from_center_size(center, egui::Vec2::splat(RADIUS * 3.5))
}

fn orient(camera: &mut crate::nav3d::CameraController3d, [x, y, z]: [f32; 3]) {
    let limit = crate::camera3d::OrbitCamera::MAX_PITCH;
    if z == 0.0 {
        camera.target.yaw = camera.target.yaw
            + (y.atan2(x) - camera.target.yaw + std::f32::consts::PI)
                .rem_euclid(std::f32::consts::TAU)
            - std::f32::consts::PI;
        camera.target.pitch = 0.08;
    } else {
        camera.target.pitch = z * limit;
    }
    camera.cancel_inertia();
}

fn point_in_quad(point: egui::Pos2, quad: &[egui::Pos2; 4]) -> bool {
    let mut positive = false;
    let mut negative = false;
    for index in 0..4 {
        let start = quad[index];
        let edge = quad[(index + 1) % 4] - start;
        let offset = point - start;
        let cross = edge.x * offset.y - edge.y * offset.x;
        positive |= cross > 0.0;
        negative |= cross < 0.0;
    }
    !(positive && negative)
}

pub(super) fn paint(
    camera: &mut crate::nav3d::CameraController3d,
    ui: &mut egui::Ui,
    canvas: egui::Rect,
    painter: &egui::Painter,
) {
    let rect = interaction_rect(canvas);
    let center = rect.center();
    let radius = RADIUS;
    let response = ui.interact(
        rect,
        ui.id().with("direction_cube_3d"),
        egui::Sense::click(),
    );

    let yaw = camera.current.yaw;
    let pitch = camera.current.pitch;
    let cos_y = yaw.cos();
    let sin_y = yaw.sin();
    let cos_p = pitch.cos();
    let sin_p = pitch.sin();

    // Camera basis vectors
    let forward = [-cos_p * cos_y, -cos_p * sin_y, -sin_p];
    let right = [-sin_y, cos_y, 0.0];
    let up = [-sin_p * cos_y, -sin_p * sin_y, cos_p];

    let project = |v: [f32; 3]| -> (egui::Pos2, f32) {
        let dot_r = v[0] * right[0] + v[1] * right[1] + v[2] * right[2];
        let dot_u = v[0] * up[0] + v[1] * up[1] + v[2] * up[2];
        let dot_f = v[0] * forward[0] + v[1] * forward[1] + v[2] * forward[2];
        (
            egui::pos2(center.x + radius * dot_r, center.y - radius * dot_u),
            -dot_f,
        )
    };

    // Draw backdrop circle
    painter.circle_filled(
        center,
        radius * 1.75,
        egui::Color32::from_rgba_unmultiplied(16, 20, 26, 180),
    );
    painter.circle_stroke(
        center,
        radius * 1.75,
        egui::Stroke::new(1.0, egui::Color32::from_rgba_unmultiplied(60, 80, 110, 140)),
    );

    struct CubeFaceDef {
        normal: [f32; 3],
        label: &'static str,
        accent: egui::Color32,
        verts: [[f32; 3]; 4],
    }

    let faces = [
        CubeFaceDef {
            normal: [0.0, 0.0, 1.0],
            label: "TOP",
            accent: egui::Color32::from_rgb(0, 220, 255),
            verts: [
                [-1.0, -1.0, 1.0],
                [1.0, -1.0, 1.0],
                [1.0, 1.0, 1.0],
                [-1.0, 1.0, 1.0],
            ],
        },
        CubeFaceDef {
            normal: [0.0, -1.0, 0.0],
            label: "FRONT",
            accent: egui::Color32::from_rgb(80, 220, 140),
            verts: [
                [-1.0, -1.0, -1.0],
                [1.0, -1.0, -1.0],
                [1.0, -1.0, 1.0],
                [-1.0, -1.0, 1.0],
            ],
        },
        CubeFaceDef {
            normal: [1.0, 0.0, 0.0],
            label: "RIGHT",
            accent: egui::Color32::from_rgb(255, 180, 60),
            verts: [
                [1.0, -1.0, -1.0],
                [1.0, 1.0, -1.0],
                [1.0, 1.0, 1.0],
                [1.0, -1.0, 1.0],
            ],
        },
        CubeFaceDef {
            normal: [0.0, 1.0, 0.0],
            label: "BACK",
            accent: egui::Color32::from_rgb(170, 130, 240),
            verts: [
                [-1.0, 1.0, -1.0],
                [-1.0, 1.0, 1.0],
                [1.0, 1.0, 1.0],
                [1.0, 1.0, -1.0],
            ],
        },
        CubeFaceDef {
            normal: [-1.0, 0.0, 0.0],
            label: "LEFT",
            accent: egui::Color32::from_rgb(255, 100, 140),
            verts: [
                [-1.0, -1.0, -1.0],
                [-1.0, -1.0, 1.0],
                [-1.0, 1.0, 1.0],
                [-1.0, 1.0, -1.0],
            ],
        },
        CubeFaceDef {
            normal: [0.0, 0.0, -1.0],
            label: "BOT",
            accent: egui::Color32::from_rgb(120, 140, 160),
            verts: [
                [-1.0, -1.0, -1.0],
                [-1.0, 1.0, -1.0],
                [1.0, 1.0, -1.0],
                [1.0, -1.0, -1.0],
            ],
        },
    ];

    let pointer_pos = response.hover_pos();
    let click = response
        .clicked_by(egui::PointerButton::Primary)
        .then(|| response.interact_pointer_pos())
        .flatten();

    // Gather and sort visible faces
    let mut visible_faces = Vec::new();
    for face in &faces {
        let n_dot_v = -(face.normal[0] * forward[0]
            + face.normal[1] * forward[1]
            + face.normal[2] * forward[2]);
        if n_dot_v > 0.01 {
            let pts: [egui::Pos2; 4] = [
                project(face.verts[0]).0,
                project(face.verts[1]).0,
                project(face.verts[2]).0,
                project(face.verts[3]).0,
            ];
            let depths = [
                project(face.verts[0]).1,
                project(face.verts[1]).1,
                project(face.verts[2]).1,
                project(face.verts[3]).1,
            ];
            let avg_depth = (depths[0] + depths[1] + depths[2] + depths[3]) * 0.25;
            visible_faces.push((avg_depth, face, pts));
        }
    }
    visible_faces.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));

    if let Some((_, face, _)) = visible_faces
        .iter()
        .rev()
        .find(|(_, _, points)| click.is_some_and(|pos| point_in_quad(pos, points)))
    {
        orient(camera, face.normal);
        ui.ctx().request_repaint();
    }

    // Draw visible faces back to front
    for (_, face, pts) in &visible_faces {
        let is_hovered = pointer_pos.is_some_and(|pos| point_in_quad(pos, pts));
        let fill_color = if is_hovered {
            egui::Color32::from_rgba_unmultiplied(35, 65, 95, 245)
        } else {
            egui::Color32::from_rgba_unmultiplied(22, 28, 38, 230)
        };
        let stroke_color = if is_hovered {
            face.accent
        } else {
            egui::Color32::from_rgba_unmultiplied(85, 115, 150, 200)
        };
        painter.add(egui::Shape::convex_polygon(
            pts.to_vec(),
            fill_color,
            egui::Stroke::new(if is_hovered { 1.6 } else { 1.1 }, stroke_color),
        ));

        let face_center = egui::pos2(
            (pts[0].x + pts[1].x + pts[2].x + pts[3].x) * 0.25,
            (pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25,
        );
        painter.text(
            face_center,
            egui::Align2::CENTER_CENTER,
            face.label,
            egui::FontId::proportional(9.0),
            if is_hovered {
                egui::Color32::WHITE
            } else {
                egui::Color32::from_rgb(210, 225, 245)
            },
        );
    }

    // Draw XYZ coordinate axis indicators
    let axis_len = 1.45_f32;
    let axes = [
        (
            [axis_len, 0.0, 0.0],
            "X",
            egui::Color32::from_rgb(255, 80, 80),
        ),
        (
            [0.0, axis_len, 0.0],
            "Y",
            egui::Color32::from_rgb(80, 230, 110),
        ),
        (
            [0.0, 0.0, axis_len],
            "Z",
            egui::Color32::from_rgb(0, 210, 255),
        ),
    ];
    for (axis_pos, label, color) in axes {
        let (screen_pos, depth) = project(axis_pos);
        if depth > -0.2 {
            painter.line_segment(
                [center, screen_pos],
                egui::Stroke::new(1.3, color.gamma_multiply(0.85)),
            );
            painter.circle_filled(screen_pos, 4.5, color);
            painter.text(
                screen_pos,
                egui::Align2::CENTER_CENTER,
                label,
                egui::FontId::proportional(7.5),
                egui::Color32::BLACK,
            );
        }
    }
}
