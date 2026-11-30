<a id="artifact.harden.outputs"></a>
## artifact.harden.outputs

**Meaning:** The final Harden delivery package includes abstract LEF, timing-model Liberty files, hardened GDS, and package-completeness metrics.

**Calculation:** The runner writes the EccDB physical views and the per-scenario timing models before final analysis.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **ecc.runner**, **ecc.builder**, **ecc.metrics**

<a id="artifact.harden.output_lef"></a>
## artifact.harden.output_lef

**Meaning:** The abstract LEF describing the hardened block for integration.

**Calculation:** `write_abstract_lef` serializes the abstract physical interface to `step.output.lef`.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **ecc.runner**, **ecc.builder**, **ecc.metrics**

<a id="artifact.harden.output_lib"></a>
## artifact.harden.output_lib

**Meaning:** The default timing-model Liberty file for the hardened block.

**Calculation:** The runner copies the TYP/TYPICAL max model to `step.output.lib` and records the per-scenario models in `timing_models/manifest.json`.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **ecc.runner**, **ecc.builder**, **ecc.metrics**

<a id="artifact.harden.output_gds"></a>
## artifact.harden.output_gds

**Meaning:** The hardened GDS layout stream.

**Calculation:** The runner exports EccDB layout to `step.output.gds` using the PDK layer map.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **ecc.runner**, **ecc.builder**, **ecc.metrics**

<a id="artifact.harden.package_metrics"></a>
## artifact.harden.package_metrics

**Meaning:** The package-completeness QoR record for the required GDS, LEF, and LIB outputs.

**Calculation:** The harden metric builder checks each declared path and sums absent artifacts.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **ecc.runner**, **ecc.builder**, **ecc.metrics**
