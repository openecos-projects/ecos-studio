<a id="artifact.place.outputs"></a>
## artifact.place.outputs

**Meaning:** The place artifact set is the collection of source artifacts, structured feature and QoR records, GUI geometry data, and execution logs produced around a DreamPlace placement run. Each file exposes a different view of the same placed design state or of the analysis performed on it.

**Calculation:** The DreamPlace runner updates the ECC database, produces placement-map features, persists the physical outputs and checkpoint, then runs QoR analysis and plotting. The records below identify the actual content and generation chain for every published or reserved place artifact path.

**Source evidence:** **ecc.builder**, **dreamplace.runner**, **ecc.runner**

<a id="artifact.place.output_def"></a>
## artifact.place.output_def

**Meaning:** The placed DEF is the physical-design interchange file exported from the current ECC database. Compared with the floorplan input DEF, its COMPONENTS section contains the standard-cell placement coordinates and row orientation written back by DreamPlace; it also carries the current die, rows, pins, blockages, macros, and net connectivity.

**Calculation:** `NonLinearPlace` applies the optimized movable-cell positions to `macroPlaceDB`, which unscales the coordinates and writes them into ECC. The common place `save_data` path then invokes `def_save` on that updated database.

**Source evidence:** **dreamplace.nonlinear**, **dreamplace.placer**, **dreamplace.runner**, **ecc.runner**, **ecc.module**

<a id="artifact.place.output_verilog"></a>
## artifact.place.output_verilog

**Meaning:** The place Verilog is a gate-level logical-netlist export of the current ECC database: module structure, cell instances, ports, and logical net connectivity. It does not encode physical placement coordinates; those belong to the DEF, GDS, database checkpoint, and geometry snapshot.

**Calculation:** After DreamPlace has updated the in-memory design, `save_data` calls `verilog_save`, which delegates to ECC's netlist exporter and writes the resulting logical connectivity to this path.

**Source evidence:** **dreamplace.runner**, **ecc.runner**, **ecc.module**

<a id="artifact.place.output_gds"></a>
## artifact.place.output_gds

**Meaning:** The place GDS is a binary physical-layout export of the current ECC database. It represents the die-level physical geometry and current placed instance hierarchy, including the standard-cell locations produced by placement, in stream format suitable for physical-layout viewers.

**Calculation:** The placement solution is written into ECC before the common persistence path calls `gds_save`; ECC serializes that current physical database as the GDS file.

**Source evidence:** **dreamplace.nonlinear**, **dreamplace.runner**, **ecc.runner**, **ecc.module**

<a id="artifact.place.output_db"></a>
## artifact.place.output_db

**Meaning:** The Binary v3 archive is the EccDB checkpoint for subsequent flow stages. It stores the placed design together with the technology and cell library.

**Calculation:** The shared persistence path writes the archive after placement so the next stage can reload the placed database.

**Source evidence:** **dreamplace.runner**, **ecc.runner**, **ecc.snapshot**, **ecc.geometry**

<a id="artifact.place.output_image"></a>
## artifact.place.output_image

**Meaning:** This is the reserved direct PNG path exposed by the step-output schema. The placement visualizations are instead the placement plots generated from the QoR metrics and feature-map data, such as the metric chart and density or congestion heatmaps.

**Calculation:** The builder allocates this path, while `run_analysis` invokes `ECCToolsPlot` to write plot files beside the analysis and feature inputs. The standard place runner has no writer that targets `output.image`, so this reserved path is not emitted as the placement result itself.

**Source evidence:** **ecc.builder**, **ecc.runner**, **ecc.plot**

<a id="artifact.place.output_json"></a>
## artifact.place.output_json

**Meaning:** This is the reserved JSON-export path for a serialized current ECC design. It is distinct from the feature JSON files and from the GUI geometry snapshot; the standard place flow does not publish a design JSON at this path.

**Calculation:** The builder allocates the path and `ECCToolsModule` exposes `json_save`, but the common place persistence path does not call it. It also intentionally skips view-JSON serialization because the GUI reads the geometry snapshot.

**Source evidence:** **ecc.builder**, **ecc.runner**, **ecc.module**

<a id="artifact.place.geometry"></a>
## artifact.place.geometry

**Meaning:** The GUI reads the placed EccDB design from a self-contained Binary v3 archive. It contains the technology and library, placed instances and connectivity, the floorplan, and chunks for geometry queries and rendering.

**Calculation:** The shared persistence path stages the Binary v3 archive and publishes it as `design.edb` after the write succeeds.

**Source evidence:** **ecc.builder**, **ecc.runner**, **ecc.snapshot**, **ecc.geometry**

<a id="artifact.place.view_json"></a>
## artifact.place.view_json

**Meaning:** This was the reserved directory for a view-JSON package, whose API would write a manifest and layout package files for the current ECC design. The current ECC step-output schema no longer allocates this path; the standard place flow uses the geometry snapshot instead, so no view-JSON package is emitted.

**Calculation:** The ECC builder and `ECCToolsModule` no longer declare or expose view-JSON outputs, and `save_data` explicitly skips view-JSON serialization and directs the GUI to the geometry snapshot.

**Source evidence:** **ecc.builder**, **ecc.runner**, **ecc.module**

<a id="artifact.place.feature_db"></a>
## artifact.place.feature_db

**Meaning:** This JSON summarizes the placed EccDB design in `Design Information`, `Design Layout`, `Design Statis`, and `Instances`.

**Calculation:** The shared persistence path calls `feature_sammry`, which serializes the EccDB `Database.report_summary()` result to JSON.

**Source evidence:** **dreamplace.runner**, **ecc.runner**, **eccdb.module**, **eccdb.report_summary**

<a id="artifact.place.feature_step"></a>
## artifact.place.feature_step

**Meaning:** This reserved file would contain the stage-specific `place` feature summary, including the placement-tool summary produced for a normal ECOS placement step. It is not emitted by the DreamPlace place runner.

**Calculation:** The DreamPlace runner sets `feature_step=False` when it calls the shared persistence function and skips writing `place.step.json`.

**Source evidence:** **dreamplace.runner**, **ecc.runner**

<a id="artifact.place.feature_map"></a>
## artifact.place.feature_map

**Meaning:** This JSON is the placement evaluation-map index. It records the generated density, pin-density, net-density, RUDY, LUT-RUDY, and EGR map resources that the GUI and plotting code use to render placement heatmaps.

**Calculation:** Immediately after DreamPlace returns, the place runner calls `feature_placement_map`. ECC initializes the placement evaluator, builds the union placement-evaluation summary, and serializes the map-resource paths through `feature_pl_eval`.

**Source evidence:** **dreamplace.runner**, **ecc.module**, **ecc.feature_manager**, **ecc.feature_union**, **ecc.feature_parser**

<a id="artifact.place.qor_metrics"></a>
## artifact.place.qor_metrics

**Meaning:** This JSON is the structured per-metric QoR record for the place step. Its top-level `"metrics"` array contains entries with an identifier, display name, value, unit, category, optimization direction, scope, rating, confidence, and source selector; the payload also records its schema, tool, step, design, detail records, source files, and integrity status.

**Calculation:** ECC builds step metrics from the placed feature data, maps recognized values into QoR records, rejects records whose source escapes the current step feature directory, sorts the surviving records, and writes the resulting payload with `save_qor_metrics`.

**Source evidence:** **dreamplace.runner**, **ecc.runner**, **ecc.metrics**

<a id="artifact.place.qor_summary"></a>
## artifact.place.qor_summary

**Meaning:** This JSON is the quality-status summary derived from the place QoR metrics. It contains the analysis and quality status, metric count, per-dimension counts, the top-level `"gates"` array, missing-metric diagnostics, and the name of the backing metrics file.

**Calculation:** ECC rebuilds the QoR metric payload, groups records by category, determines valid or incomplete analysis status from metric availability and source integrity, evaluates the step quality gates, and writes the summary with `save_qor_summary`.

**Source evidence:** **dreamplace.runner**, **ecc.runner**, **ecc.metrics**

<a id="artifact.place.qor_hotspots"></a>
## artifact.place.qor_hotspots

**Meaning:** This JSON is the actionable QoR-hotspot subset for the place step. A hotspot is a recognized congestion symptom, represented with its kind, warning severity, metric ID, display name, value, unit, category, source selector, and description rather than as every bin of a heatmap.

**Calculation:** ECC first builds the QoR metric records, then retains only recognized place congestion metrics such as EGR total or peak overflow and RUDY or LUT-RUDY peak utilization when their numeric value > 0. Each retained record receives the fixed warning severity and its evidence source before `save_qor_hotspots` writes the list.

**Source evidence:** **dreamplace.runner**, **ecc.runner**, **ecc.metrics**

<a id="artifact.place.log"></a>
## artifact.place.log

**Meaning:** The place log is the chronological DreamPlace execution record. It contains root logger messages for parameter setup, placement-database initialization, nonlinear placement progress and final PPA, congestion extraction, warnings, and failures; the default standalone filename is `dreamplace_placement.log` when no step log path is supplied.

**Calculation:** `DreamplaceModule` chooses `step.log.file` when available, otherwise its default filename, opens it in write mode, and temporarily attaches it as a root logger handler around the whole placement run.

**Source evidence:** **dreamplace.module**, **dreamplace.placer**
