#![recursion_limit = "256"]

#[cfg(feature = "legacy-comparison")]
mod legacy;
mod native;

use anyhow::Result;
use chip_display::LayerRole;
use chip_model::{Point32, Rect32};
use clap::Parser;
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Debug, Parser)]
struct Args {
    /// Compatibility alias for the default CXX backend.
    #[arg(long, hide = true, conflicts_with = "legacy_comparison")]
    native: bool,
    /// Explicit historical Rust database comparison (requires legacy-comparison feature).
    #[arg(long)]
    legacy_comparison: bool,
    #[arg(long, required_unless_present = "eccdb")]
    manifest: Option<PathBuf>,
    /// Open a self-contained Binary v3 snapshot.
    #[arg(long, required_unless_present = "manifest")]
    eccdb: Option<PathBuf>,
    #[arg(long)]
    json: bool,
    /// Include the complete logical endpoint table in native JSON output.
    #[arg(long, requires = "json", conflicts_with = "legacy_comparison")]
    connectivity: bool,
    #[arg(long)]
    name: Option<String>,
    #[arg(long)]
    net_name: Option<String>,
    #[arg(long)]
    instance_name: Option<String>,
    #[arg(long)]
    pin_name: Option<String>,
    #[arg(long)]
    bus_name: Option<String>,
    #[arg(long)]
    group_name: Option<String>,
    #[arg(long)]
    owner_type: Option<String>,
    #[arg(long)]
    owner_id: Option<u64>,
    #[arg(long)]
    shape_id: Option<u64>,
    #[arg(long)]
    bench_viewport: bool,
    #[arg(long)]
    bench_point: bool,
    #[arg(long)]
    bench_open: bool,
    #[arg(long)]
    layer: Option<u16>,
    #[arg(long, num_args = 4, value_names = ["LX", "LY", "HX", "HY"], allow_negative_numbers = true)]
    bbox: Option<Vec<i32>>,
    #[arg(long, num_args = 2, value_names = ["X", "Y"])]
    point: Option<Vec<i32>>,
    #[arg(long, default_value_t = 0)]
    radius: i32,
    #[arg(long)]
    nearest: bool,
    #[arg(long, default_value_t = 100)]
    iterations: usize,
}

fn main() -> Result<()> {
    let args = Args::parse();
    if args.legacy_comparison {
        #[cfg(feature = "legacy-comparison")]
        return legacy::run(args);
        #[cfg(not(feature = "legacy-comparison"))]
        anyhow::bail!("Rebuild with --features legacy-comparison for the historical probe");
    }
    native::run(&args)
}

fn parse_bbox_values(values: &[i32]) -> Result<Rect32> {
    if values.len() != 4 {
        anyhow::bail!("--bbox requires exactly four coordinates");
    }
    Ok(Rect32 {
        lx: values[0],
        ly: values[1],
        hx: values[2],
        hy: values[3],
    })
}

fn parse_point_values(values: &[i32]) -> Result<Point32> {
    if values.len() != 2 {
        anyhow::bail!("--point requires exactly two coordinates");
    }
    Ok(Point32 {
        x: values[0],
        y: values[1],
    })
}

fn percentile_nanos(samples: &[u128], percentile: f64) -> u128 {
    if samples.is_empty() {
        return 0;
    }
    let mut sorted = samples.to_vec();
    sorted.sort_unstable();
    let rank = ((percentile / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.saturating_sub(1).min(sorted.len() - 1)]
}

fn bbox_json(bbox: Rect32) -> Value {
    json!({
        "lx": bbox.lx,
        "ly": bbox.ly,
        "hx": bbox.hx,
        "hy": bbox.hy,
    })
}

fn layer_display_role(name: &str, layer_type: &str) -> &'static str {
    LayerRole::from_metadata(name, layer_type).label()
}
