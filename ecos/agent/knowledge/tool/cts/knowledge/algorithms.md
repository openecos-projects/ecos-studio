<a id="algorithm.cts.execution"></a>
## algorithm.cts.execution

**Execution path:** The ECC runner loads the design, configures CTS timing inputs, invokes `run_cts` for clock-tree synthesis with the CTS configuration and step data directory, and hands output validation to `collect_cts_outputs`. It logs native `cts_last_status` diagnostics, fails the step when `run_cts`, report export, feature map export, or timing export fails outside a verified no-op clock domain, then saves the design, persists clock-timing feature facts, and runs analysis and checklist generation.

**Source evidence:** **ecc.runner**, **ecc.module**

<a id="algorithm.cts.flow_pipeline"></a>
## algorithm.cts.flow_pipeline

**Input and state:** `CTSAPI::runCTS()` initializes the CTS data manager, design, clock layout, and QoR summary from the CTS configuration and work directory.

**Algorithm:** It executes the unified native pipeline `Synthesis` (which includes unified clustering, root closure, and checkpointed clock optimization) followed by `Instantiation` and `Evaluation` on shared clock-layout state. Configuration errors, retired-key diagnostics, internal-stage failures, or an all-clock no-op produce an explicit status returned through `cts_last_status`.

**Output boundary:** Key reported results include clock-tree buffers, buffer area, clock-path buffer range, wirelength, clock-tree level, skew, and insertion latency; they describe the synthesized clock tree rather than final post-route signoff.

**Source evidence:** **ecc.runner**, **ecc.module**, **icts.api**

<a id="algorithm.cts.clock_domain_synthesis"></a>
## algorithm.cts.clock_domain_synthesis

**Input and state:** `Synthesis::run()` iterates traced design clocks, prepares each clock's source, sink distribution, electrical constraints, and placement/routing obstacles, and separates clock domains before tree construction.

**Algorithm:** Each clock domain is conditioned and handed to the unified cluster synthesizer and clock optimizer. Missing clock, source, net, sink, or DBU data causes that clock to be skipped or failed; if all clocks are skipped, synthesis records an explicit no-op status.

**Output:** The CTS database records inserted clock buffers and nets, topology levels, and per-clock synthesis status.

**Source evidence:** **ecc.runner**, **ecc.module**, **icts.synthesis**

<a id="algorithm.cts.unified_cluster_synthesis"></a>
## algorithm.cts.unified_cluster_synthesis

**Input and state:** `ClusterSynthesizer` receives conditioned clock sinks, buffer timing models, electrical cap/slew/fanout limits, placement rows, and macro routing obstructions.

**Algorithm:** It builds hierarchical sink clusters bottom-up, places legal clock drivers within capacitance and slew limits, and runs `RootClosure` to close the upper frontier to the clock source while avoiding obstructed corridors and macro detours.

**Stop:** A feasible legal clock tree is materialized for downstream optimization; if no feasible electrical/physical realization exists, synthesis reports a failure without publishing a partial clock tree.

**Source evidence:** **ecc.runner**, **ecc.module**, **icts.clustering**, **icts.root_closure**

<a id="algorithm.cts.unified_clock_optimization"></a>
## algorithm.cts.unified_clock_optimization

**Input and state:** `Router` projects net routes and RC trees for the materialized clock DAG, and `ClockOptimizer` evaluates arrival, skew, capacitance, slew, and area checkpoints through FastSTA.

**Algorithm:** `ClockOptimizer` executes checkpointed delay reduction, skew balancing, area recovery, and polish passes on the clock tree model, committing only materialized batches that satisfy electrical legality and clock-path protection.

**Stop and output:** Rejected passes roll back to the last retained checkpoint; accepted edits are materialized into the clock layout and design database before instantiation and evaluation.

**Source evidence:** **ecc.runner**, **ecc.module**, **icts.router**, **icts.optimization**
