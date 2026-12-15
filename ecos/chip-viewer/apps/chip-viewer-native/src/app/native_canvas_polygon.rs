use eframe::egui::{Color32, Mesh, Painter, Pos2, Shape, Stroke};

pub(crate) fn paint(painter: &Painter, points: &[Pos2], fill: Color32, stroke: Stroke) {
    let mut outline = points.to_vec();
    outline.dedup();
    if outline.first() == outline.last() {
        outline.pop();
    }
    if outline.len() < 3 {
        return;
    }

    // egui's convex fill expects clockwise order in screen coordinates.
    let area = outline[1..]
        .windows(2)
        .map(|edge| turn(outline[0], edge[0], edge[1]))
        .sum::<f64>();
    if area < 0.0 {
        outline.reverse();
    }
    let n = outline.len();
    if area != 0.0
        && (0..n).all(|i| turn(outline[i], outline[(i + 1) % n], outline[(i + 2) % n]) >= 0.0)
    {
        painter.add(Shape::convex_polygon(outline, fill, stroke));
        return;
    }

    if fill != Color32::TRANSPARENT && area != 0.0 {
        if let Some(mesh) = triangulate(&outline, fill) {
            painter.add(Shape::mesh(mesh));
        }
    }
    painter.add(Shape::closed_line(outline, stroke));
}

fn turn(a: Pos2, b: Pos2, c: Pos2) -> f64 {
    let (ax, ay) = (f64::from(a.x), f64::from(a.y));
    (f64::from(b.x) - ax) * (f64::from(c.y) - ay) - (f64::from(b.y) - ay) * (f64::from(c.x) - ax)
}

pub(crate) fn append_fill(mesh: &mut Mesh, mut points: Vec<Pos2>, fill: Color32) {
    points.dedup();
    if points.first() == points.last() {
        points.pop();
    }
    if points.len() < 3 {
        return;
    }
    let area = points[1..]
        .windows(2)
        .map(|edge| turn(points[0], edge[0], edge[1]))
        .sum::<f64>();
    if area < 0.0 {
        points.reverse();
    }
    if area != 0.0 {
        if let Some(polygon) = triangulate(&points, fill) {
            mesh.append(polygon);
        }
    }
}

fn triangulate(points: &[Pos2], fill: Color32) -> Option<Mesh> {
    let mut ring = (0..points.len()).collect::<Vec<_>>();
    let mut mesh = Mesh::default();
    mesh.reserve_vertices(points.len());
    mesh.reserve_triangles(points.len() - 2);
    for &point in points {
        mesh.colored_vertex(point, fill);
    }

    while ring.len() > 3 {
        let len = ring.len();
        let mut removed = false;
        for current in 0..len {
            let [a, b, c] = [
                ring[(current + len - 1) % len],
                ring[current],
                ring[(current + 1) % len],
            ];
            let [pa, pb, pc] = [points[a], points[b], points[c]];
            let orientation = turn(pa, pb, pc);
            if orientation == 0.0 && (pb - pa).dot(pb - pc) <= 0.0 {
                ring.remove(current);
                removed = true;
                break;
            }
            if orientation <= 0.0
                || ring.iter().any(|&i| {
                    i != a
                        && i != b
                        && i != c
                        && turn(pa, pb, points[i]) >= 0.0
                        && turn(pb, pc, points[i]) >= 0.0
                        && turn(pc, pa, points[i]) >= 0.0
                })
            {
                continue;
            }
            mesh.add_triangle(a as u32, b as u32, c as u32);
            ring.remove(current);
            removed = true;
            break;
        }
        if !removed {
            return None;
        }
    }
    mesh.add_triangle(ring[0] as u32, ring[1] as u32, ring[2] as u32);
    Some(mesh)
}
