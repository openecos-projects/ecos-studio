//! Workspace directory spelling is independent of the recorded step identity.

/// Remove an optional ledger index and known tool suffix, preserving case for
/// historical feature filenames and the switcher's ledger-free fallback.
pub(crate) fn token(name: &str) -> &str {
    let name = name.trim();
    let stem = name
        .split_once('_')
        .filter(|(prefix, _)| !prefix.is_empty() && prefix.bytes().all(|b| b.is_ascii_digit()))
        .map_or(name, |(_, stem)| stem);
    for tool in [
        "_placeopt",
        "_ecc",
        "_yosys",
        "_kepler_formal",
        "_yosys_lec",
        "_klayout",
        "_dreamplace",
        "_sizer",
        "_kepler",
    ] {
        if let Some((step, _)) = stem
            .split_at_checked(stem.len().saturating_sub(tool.len()))
            .filter(|(step, suffix)| !step.is_empty() && suffix.eq_ignore_ascii_case(tool))
        {
            return step;
        }
    }
    stem
}

pub(crate) fn kind(name: &str) -> String {
    let name = token(name).to_ascii_lowercase();
    if name.starts_with("lec@") {
        return "lec".into();
    }
    let compact = name.replace([' ', '_', '-'], "");
    match compact.as_str() {
        "place" => "placement".into(),
        "route" => "routing".into(),
        _ => compact,
    }
}
