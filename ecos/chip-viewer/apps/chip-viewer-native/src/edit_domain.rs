use clap::ValueEnum;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, ValueEnum, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum EditDomain {
    #[default]
    None,
    Macro,
    Pdn,
    Routing,
}

pub(crate) fn canonical_edit_step(step: &str) -> Option<&'static str> {
    match step.to_ascii_lowercase().replace('_', "").as_str() {
        "prefloorplan" => Some("pre_floorplan"),
        "macroplacement" => Some("macro_placement"),
        "postfloorplan" => Some("post_floorplan"),
        "route" | "routing" => Some("routing"),
        "filler" => Some("filler"),
        _ => None,
    }
}

impl EditDomain {
    pub(crate) fn is_wire(self) -> bool {
        matches!(self, Self::Pdn | Self::Routing)
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Macro => "macro",
            Self::Pdn => "pdn",
            Self::Routing => "routing",
        }
    }

    pub(crate) fn for_step(step: &str) -> Self {
        match canonical_edit_step(step) {
            Some("pre_floorplan" | "macro_placement") => Self::Macro,
            Some("post_floorplan") => Self::Pdn,
            Some("routing" | "filler") => Self::Routing,
            _ => Self::None,
        }
    }

    pub(crate) fn launch(mode: &str, requested: Option<Self>) -> Self {
        if mode == "edit" {
            requested.unwrap_or(Self::Macro)
        } else {
            Self::None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Args;
    use clap::Parser;

    #[test]
    fn cli_defaults_and_domain_overrides() {
        for (mode, option, expected) in [
            ("edit", None, EditDomain::Macro),
            ("edit", Some("pdn"), EditDomain::Pdn),
            ("edit", Some("routing"), EditDomain::Routing),
            ("edit", Some("none"), EditDomain::None),
            ("view", None, EditDomain::None),
            ("replay", None, EditDomain::None),
        ] {
            let mut argv = vec![
                "viewer",
                "--manifest",
                "geometry.manifest",
                "--mode",
                mode,
                "--readonly-while-running",
            ];
            if let Some(value) = option {
                argv.extend(["--edit-domain", value]);
            }
            let args = Args::try_parse_from(argv).unwrap();
            assert_eq!(EditDomain::launch(&args.mode, args.edit_domain), expected);
            assert!(args.readonly_while_running);
        }
    }
}
