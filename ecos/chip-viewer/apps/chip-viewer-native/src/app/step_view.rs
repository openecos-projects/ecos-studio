use super::*;

/// Initial filters for a read-only workspace step. Standalone snapshots can
/// still open with all layers, and subsequent sidebar changes are user-owned.
pub(super) struct StepView {
    pub(super) show_clock_tree: bool,
    pub(super) objects: ObjectVisibility,
    pub(super) physical_layers: BTreeSet<LayerId>,
}

pub(super) fn is_cts(step: &str) -> bool {
    normalize_step(step) == "cts"
}

fn normalize_step(step: &str) -> String {
    let step = step.to_ascii_lowercase();
    let step = step
        .trim()
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '_');
    let step = ["_ecc", "_sizer", "_dreamplace", "_kepler_formal"]
        .iter()
        .find_map(|suffix| step.strip_suffix(suffix))
        .unwrap_or(step);
    step.chars().filter(char::is_ascii_alphanumeric).collect()
}

fn categories(step: &str) -> Option<&'static [DrawingCategory]> {
    use DrawingCategory::*;
    Some(match step {
        "prefloorplan" | "floorplan" => &[
            Boundaries,
            Placement,
            IoPins,
            InstanceMacro,
            InstanceIo,
            Halo,
            Regions,
        ],
        "macroplacement" => &[
            Boundaries,
            InstanceMacro,
            InstanceIo,
            Halo,
            Regions,
            Obstructions,
        ],
        "postfloorplan" => &[
            Boundaries,
            InstanceMacro,
            InstanceIo,
            IoPins,
            PdnPower,
            PdnGround,
        ],
        "preplace" | "place" | "placement" | "diffopt" | "diffsizing" | "legalization"
        | "timingoptimization" => &[
            Boundaries,
            Placement,
            InstanceMacro,
            InstanceIo,
            InstanceClock,
            InstanceBuffer,
            InstanceSequential,
            InstanceLogic,
            InstanceTapTie,
            Halo,
            Obstructions,
            IoPins,
            Regions,
        ],
        "cts" => &[
            Boundaries,
            InstanceMacro,
            InstanceIo,
            InstanceClock,
            InstanceBuffer,
            InstanceSequential,
            InstanceLogic,
            InstanceTapTie,
            NetClock,
            Placement,
            Obstructions,
        ],
        "filler" => &[
            Boundaries,
            Placement,
            InstanceMacro,
            InstanceIo,
            InstanceClock,
            InstanceBuffer,
            InstanceSequential,
            InstanceLogic,
            InstanceTapTie,
            InstanceDecap,
            InstanceFiller,
        ],
        "drc" => &[Boundaries, NetSignal, NetClock, Vias],
        "route" | "routing" | "lvs" | "antennacheck" | "postroutelec" | "rcx" | "sta"
        | "harden" => &[
            Boundaries,
            InstanceMacro,
            InstanceIo,
            InstanceClock,
            InstanceBuffer,
            InstanceSequential,
            InstanceLogic,
            InstanceTapTie,
            InstanceDecap,
            InstanceFiller,
            IoPins,
            NetSignal,
            NetClock,
            Vias,
        ],
        "poweranalysis" | "emir" => &[
            Boundaries,
            InstanceMacro,
            InstanceIo,
            InstanceClock,
            InstanceBuffer,
            InstanceSequential,
            InstanceLogic,
            InstanceTapTie,
            InstanceDecap,
            InstanceFiller,
            IoPins,
            PdnPower,
            PdnGround,
            Vias,
        ],
        _ => return None,
    })
}

fn step_object_visibility(selected: &[DrawingCategory]) -> ObjectVisibility {
    let mut objects = ObjectVisibility::default();
    objects.set_all_visible(false);
    for &category in selected {
        objects.set_category_visible(category, true);
    }
    objects
}

impl StepView {
    pub(super) fn prepare_native(
        step: &str,
        category_masks: BTreeMap<LayerId, u32>,
    ) -> Option<Self> {
        let step = normalize_step(step);
        let selected = categories(&step)?;
        let mask = selected
            .iter()
            .fold(0, |mask, category| mask | (1 << *category as u8));
        Some(Self {
            show_clock_tree: step == "cts",
            objects: step_object_visibility(selected),
            physical_layers: category_masks
                .into_iter()
                .filter_map(|(layer, categories)| (categories & mask != 0).then_some(layer))
                .collect(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_steps_keep_vias_and_supply_wires_and_hide_regular_nets() {
        use DrawingCategory::*;
        for step in ["power_analysis", "EMIR"] {
            assert_eq!(
                categories(&normalize_step(step)).unwrap(),
                &[
                    Boundaries,
                    InstanceMacro,
                    InstanceIo,
                    InstanceClock,
                    InstanceBuffer,
                    InstanceSequential,
                    InstanceLogic,
                    InstanceTapTie,
                    InstanceDecap,
                    InstanceFiller,
                    IoPins,
                    PdnPower,
                    PdnGround,
                    Vias
                ]
            );
        }
    }

    #[test]
    fn placement_aliases_share_rows_and_routing_checks_share_the_route_view() {
        for step in [
            "preplace",
            "diff_opt",
            "diff_sizing",
            "legalization",
            "Timing optimization",
        ] {
            assert_eq!(categories(&normalize_step(step)), categories("placement"));
        }
        assert!(categories("placement")
            .unwrap()
            .contains(&DrawingCategory::Placement));
        for step in [
            "lvs",
            "antenna_check",
            "postRouteLec",
            "rcx",
            "sta",
            "Harden",
        ] {
            assert_eq!(categories(&normalize_step(step)), categories("routing"));
        }
        assert!(categories("unknown").is_none());
    }
}
