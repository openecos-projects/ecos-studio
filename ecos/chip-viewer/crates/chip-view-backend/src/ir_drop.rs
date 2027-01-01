#[cxx::bridge(namespace = "chip_view_backend")]
mod ffi {
    struct IrSample {
        x: i32,
        y: i32,
        layer: usize,
        volts: f64,
    }

    struct IrCell {
        bounds: [i32; 4],
    }

    struct IrGrid {
        layer: usize,
        values: Vec<f64>,
    }

    struct IrGrids {
        columns: usize,
        cells: Vec<IrCell>,
        all: Vec<f64>,
        layers: Vec<IrGrid>,
        maximum_mv: f64,
    }

    struct IrNetwork {
        label: String,
        samples: usize,
        layer_names: Vec<String>,
        grids: IrGrids,
    }

    struct IrDocument {
        networks: Vec<IrNetwork>,
    }

    #[derive(Clone, Copy)]
    struct IrRevealCell {
        bounds: [i32; 4],
        millivolts: f64,
    }

    struct IrRevealBatch {
        cells: Vec<IrRevealCell>,
        has_peak: bool,
        peak: IrRevealCell,
    }

    unsafe extern "C++" {
        include!("ir_drop.h");
        fn aggregate_ir(samples: &[IrSample]) -> Result<IrGrids>;
        fn parse_ir_document(bytes: &[u8]) -> Result<IrDocument>;
        type IrReveal;
        fn build_ir_reveal(cells: &[IrRevealCell]) -> UniquePtr<IrReveal>;
        fn query(self: &IrReveal, bounds: &[i64; 4], progress: f32) -> IrRevealBatch;
    }
}

pub use ffi::{aggregate_ir, IrGrids, IrNetwork, IrSample};
pub use ffi::{build_ir_reveal, IrRevealCell};
pub type IrReveal = cxx::UniquePtr<ffi::IrReveal>;

// A worker builds the viewport index before publishing the immutable map.
unsafe impl Send for ffi::IrReveal {}

use anyhow::{ensure, Context, Result};
use std::{fs, io::Read, path::Path};

fn read_report(root: &Path, path: &Path) -> Result<Vec<u8>> {
    const LIMIT: u64 = 64 * 1024 * 1024;
    let resolved = path.canonicalize()?;
    ensure!(
        resolved.starts_with(root.canonicalize()?),
        "Replay path escapes its root"
    );
    let metadata = resolved.metadata()?;
    ensure!(metadata.is_file(), "Map input must be a regular file");
    ensure!(metadata.len() <= LIMIT, "Map input exceeds 64 MiB");
    let mut bytes = Vec::new();
    fs::File::open(resolved)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= LIMIT, "Map input exceeds 64 MiB");
    Ok(bytes)
}

pub fn load_ir(root: &Path, path: &Path) -> Result<Vec<IrNetwork>> {
    let document = ffi::parse_ir_document(&read_report(root, path)?)?;
    Ok(document.networks)
}

/// Adapt a typed Replay report to the same backend aggregation contract.
pub fn aggregate_ir_view(view: &chipgeom_format::replay_analysis::View) -> Result<IrNetwork> {
    use std::collections::BTreeMap;
    ensure!(
        view.kind == "ir" && view.unit == "V" && view.basis == "final",
        "Unsupported IR sample units or basis"
    );
    let mut samples = Vec::with_capacity(view.items.len());
    let mut layer_ids = BTreeMap::new();
    let mut layer_names = Vec::new();
    for item in &view.items {
        let [b] = item.bboxes.as_slice() else {
            anyhow::bail!("IR sample must have one position")
        };
        ensure!(b[0] == b[2] && b[1] == b[3], "IR sample must be a point");
        let x = i32::try_from(b[0]).context("IR X exceeds DBU range")?;
        let y = i32::try_from(b[1]).context("IR Y exceeds DBU range")?;
        let name = item.details["layer"]
            .as_str()
            .filter(|s| !s.is_empty())
            .context("Missing IR layer")?;
        let layer = *layer_ids.entry(name).or_insert_with(|| {
            layer_names.push(name.to_owned());
            layer_names.len() - 1
        });
        samples.push(IrSample {
            x,
            y,
            layer,
            volts: item.value.context("Missing IR drop")?,
        });
    }
    Ok(IrNetwork {
        label: view.label.clone(),
        samples: samples.len(),
        layer_names,
        grids: aggregate_ir(&samples)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_document_checks_source_and_retains_layer_identity() {
        let root =
            std::env::temp_dir().join(format!("chip-view-backend-ir-{}", std::process::id()));
        let ir = root.join("ir");
        std::fs::create_dir_all(&ir).unwrap();
        let document = ir.join("ir_drop.json");
        let mut data = serde_json::json!({
            "schema":"ecos.emir.ir.v1", "coordinate_unit":"dbu", "dbu_per_micron":1000,
            "geometry_manifest_sha256":"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            "views":[{"label":"VDD", "kind":"ir", "unit":"V", "basis":"final", "items":[
                {"bboxes":[[2,3,2,3]], "value":0.001, "details":{"layer":"MET2"}},
                {"bboxes":[[2,3,2,3]], "value":0.003, "details":{"layer":"MET1"}}
            ]}]
        });
        let write_document = |data: &serde_json::Value| {
            std::fs::write(&document, data.to_string()).unwrap();
        };
        write_document(&data);
        let maps = load_ir(&ir, &document).unwrap();
        let [map] = &maps[..] else {
            panic!("expected one network")
        };
        assert_eq!(map.label, "VDD");
        assert_eq!(map.samples, 2);
        assert_eq!(map.layer_names, ["MET2", "MET1"]);
        assert_eq!(map.grids.all, [3.0]);
        assert_eq!(map.grids.layers[0].values, [1.0]);
        assert_eq!(map.grids.layers[1].values, [3.0]);

        data["views"][0]["items"][0]["bboxes"][0] =
            serde_json::json!([2147483648_i64, 3, 2147483648_i64, 3]);
        write_document(&data);
        assert!(load_ir(&ir, &document)
            .err()
            .unwrap()
            .to_string()
            .contains("exceeds DBU range"));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
