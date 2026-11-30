<a id="algorithm.harden.execution"></a>
## algorithm.harden.execution

**Execution path:** The ECC runner loads the EccDB design and requires a TYP/TYPICAL STA signoff item. It publishes per-scenario Liberty timing models, abstract LEF, hardened GDS, and a Binary v3 snapshot before marking Harden successful and running package analysis.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**

<a id="algorithm.harden.delivery_input_selection"></a>
## algorithm.harden.delivery_input_selection

**Input and state:** Harden requires a TYP/TYPICAL item in the configured STA signoff matrix and uses each item's Liberty, SDC, and SPEF inputs for timing-model extraction.

**Algorithm:** It generates max and min Liberty models for each scenario, exports abstract LEF and GDS, and copies the TYP/TYPICAL max model to the default Liberty output. The timing-model manifest records the scenario and inputs for each model.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**

<a id="algorithm.harden.abstract_lef_generation"></a>
## algorithm.harden.abstract_lef_generation

**Input and state:** The EccDB Python API passes the live design, technology, library, and declared LEF path to `AbstractLefExporter::write()`.

**Algorithm:** The exporter writes the block's macro dimensions, pin geometry, and obstructions to abstract LEF.

**Stop and output:** The delivery package also requires the separate LIB and GDS artifacts.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.abstract_lef**

<a id="algorithm.harden.timing_model_characterization"></a>
## algorithm.harden.timing_model_characterization

**Input and state:** The scenario's Liberty, SDC, and SPEF inputs, along with the workspace STA configuration, initialize STA for timing-model extraction.

**Algorithm:** The EccDB adapter runs STA with `extract_lib=True` and copies the generated max and min Liberty files to the per-scenario delivery directory.

**Failure boundary:** A missing or empty generated model raises an error.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **ista.interface**

<a id="algorithm.harden.hardened_gds_export"></a>
## algorithm.harden.hardened_gds_export

**Input and state:** Harden passes the declared GDS output path and the PDK layer map to the EccDB adapter.

**Algorithm:** The adapter calls `Database.write_gds()`, which streams the live technology, library, and design through `GdsDesignExporter`.

**Stop and output:** The export requires a layer map, and delivery completion also checks the LEF and LIB package members.

**Source evidence:** **ecc.runner**, **ecc.harden**, **eccdb.module**, **eccdb.gds**
