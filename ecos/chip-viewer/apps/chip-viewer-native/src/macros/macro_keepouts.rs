use std::collections::BTreeMap;

use chipgeom_format::Rect32;

use crate::macro_flylines::Pose;

#[derive(Default)]
pub(crate) struct Keepouts {
    pub blockages: Vec<Rect32>,
    pub halos: Vec<Halo>,
}

pub(crate) struct Halo {
    pub name: String,
    pub rect: Rect32,
    pub pose: Option<Pose>,
}

impl Keepouts {
    pub fn overlaps<'a>(
        &self,
        placed: impl Iterator<Item = (&'a String, &'a Pose)>,
        live: &BTreeMap<String, Pose>,
    ) -> Vec<Rect32> {
        let halos = self
            .halos
            .iter()
            .map(|halo| {
                let rect = match (halo.pose, live.get(&halo.name)) {
                    (Some(from), Some(to)) if from != *to => from.map_rect(halo.rect, *to),
                    _ => halo.rect,
                };
                (halo.name.as_str(), rect)
            })
            .collect::<Vec<_>>();
        placed
            .flat_map(|(name, pose)| {
                self.blockages
                    .iter()
                    .copied()
                    .chain(
                        halos
                            .iter()
                            .filter(move |(owner, _)| *owner != name)
                            .map(|(_, rect)| *rect),
                    )
                    .filter_map(|keepout| overlap(pose.rect, keepout))
            })
            .collect()
    }
}

fn overlap(a: Rect32, b: Rect32) -> Option<Rect32> {
    let rect = Rect32 {
        lx: a.lx.max(b.lx),
        ly: a.ly.max(b.ly),
        hx: a.hx.min(b.hx),
        hy: a.hy.min(b.hy),
    };
    (rect.lx < rect.hx && rect.ly < rect.hy).then_some(rect)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::macro_orient::MacroOrientation;

    fn rect(lx: i32, ly: i32, hx: i32, hy: i32) -> Rect32 {
        Rect32 { lx, ly, hx, hy }
    }

    #[test]
    fn warnings_ignore_touching_edges_and_own_halo_and_follow_moved_halos() {
        let a = Pose {
            rect: rect(0, 0, 10, 10),
            orient: MacroOrientation::R0,
        };
        let b = Pose {
            rect: rect(20, 0, 30, 10),
            orient: MacroOrientation::R0,
        };
        let live = BTreeMap::from([
            ("A".into(), a),
            (
                "B".into(),
                Pose {
                    rect: rect(12, 0, 22, 10),
                    ..b
                },
            ),
        ]);
        let keepouts = Keepouts {
            blockages: vec![rect(-5, 5, 2, 8), rect(0, 10, 10, 15)],
            halos: vec![
                Halo {
                    name: "A".into(),
                    rect: rect(-2, -2, 11, 12),
                    pose: Some(a),
                },
                Halo {
                    name: "B".into(),
                    rect: rect(15, -2, 31, 12),
                    pose: Some(b),
                },
            ],
        };
        assert_eq!(
            keepouts.overlaps(live.iter().take(1), &live),
            [rect(0, 5, 2, 8), rect(7, 0, 10, 10),]
        );
    }
}
