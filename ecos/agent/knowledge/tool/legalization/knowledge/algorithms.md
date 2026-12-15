<a id="algorithm.legalization.execution"></a>
## algorithm.legalization.execution

**Execution path:** The DreamPlace runner loads the ECC design and applies the legalization step's own padding settings. It enables `legalize_flag` and disables global placement, fillers, and detailed placement. If the input is already legal at the active cell widths, DreamPlace skips redundant legalization. On success the runner saves the design and runs analysis.

**Source evidence:** **dreamplace.runner**, **dreamplace.module**, **ecc.runner**, **ecc.module**

<a id="algorithm.legalization.legalize_only_setup"></a>
## algorithm.legalization.legalize_only_setup

**Input and state:** Standalone legalization uses its own `cell_padding_sites` and `single_side_cell_padding_flag` settings. It enables `legalize_flag` and disables global placement, fillers, random-center initialization, and detailed placement.

**Algorithm:** `PlacementEngine.setup_rawdb()` imports the ECC database. `NonLinearPlace` checks legality at the active cell widths and skips legalization if the input already passes. Otherwise, it can retry failed legalization with progressively less padding.

**Stop:** `DreamplaceModule` accepts an explicit status of `ok`, `success`, or `completed`. Without a status it requires finite HPWL. The runner checks the module result before saving.

**Source evidence:** **dreamplace.runner**, **dreamplace.module**, **ecc.runner**, **ecc.module**, **dreamplace.placer**, **dreamplace.run_modes**, **dreamplace.legalization_config**, **dreamplace.nonlinear**

<a id="algorithm.legalization.legalization_pipeline"></a>
## algorithm.legalization.legalization_pipeline

**Input and state:** The legalization operators consume the continuous `pos` tensor, node dimensions/weights, fixed objects, placement bounds, site/row geometry, and optional fence regions.

**Algorithm:** This is the site-legal cell-movement phase after continuous placement. For ordinary regions, `NonLinearPlace` composes `MacroLegalize -> GreedyLegalize -> AbacusLegalize`; it checks legality after greedy placement and after Abacus refinement. Fence-region designs use per-region operators before merging.

**Failure boundary:** A failed legality check returns the earlier candidate designated by the implementation; it does not silently mark an illegal result as legalized.

**Source evidence:** **dreamplace.runner**, **dreamplace.module**, **ecc.runner**, **ecc.module**, **dreamplace.basic_place**, **dreamplace.nonlinear**

<a id="algorithm.legalization.macro_legalization"></a>
## algorithm.legalization.macro_legalization

**Input and state:** Macro legalization builds `LegalizationDB` from movable and fixed macros, with dummy-fixed filtering and displacement statistics.

**Algorithm:** It first applies rough Hannan legalization to small-overlap clusters, then LP legalization. If legality remains unsatisfied it runs Hannan grid legalization followed by LP refinement, retaining the legal candidate with the best displacement measure.

**Stop:** With no movable macros it returns immediately; otherwise macro/fixed-macro overlap checks decide whether a candidate is accepted.

**Source evidence:** **dreamplace.runner**, **dreamplace.module**, **ecc.runner**, **ecc.module**, **dreamplace.macro_legalize**

<a id="algorithm.legalization.greedy_and_abacus_cells"></a>
## algorithm.legalization.greedy_and_abacus_cells

**Input and state:** Standard cells, fixed blockages, row-height bins, blank intervals, and initial positions form the cell-legalization model.

**Algorithm:** Greedy legalization runs left and right passes, assigns cells to bins, subtracts fixed cells into blank intervals, and merges bins while cells remain unplaced. Abacus then sorts cells by row/bin, creates and merges clusters, solves cluster positions from `q/e`, clamps to the bin, aligns to sites, and advances coordinates to prevent overlap.

**Stop and output:** Greedy stops when all cells are placed or no more bin rounds remain; Abacus returns refined movable coordinates after its finite row/bin traversal.

**Source evidence:** **dreamplace.runner**, **dreamplace.module**, **ecc.runner**, **ecc.module**, **dreamplace.greedy_legalize**, **dreamplace.abacus_legalize**
