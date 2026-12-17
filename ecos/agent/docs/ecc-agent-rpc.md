# ECC ↔ ECOS Agent RPC contract

The joint contract between the ECC runtime (`ecc-agent-rpc`), the desktop
shell (`ecos/gui`), and the built-in Agent (`ecos/agent`). Six code sites cite
this document: `gui/packages/shared/src/contracts/eccFlowSteps.ts`,
`gui/apps/renderer/src/components/step-dashboard/stepDashboardData.ts`,
`gui/apps/desktop-electron/electron/services/frontendRpc/jsonRpcClient.ts`,
`agent/src/ecos_agent/ecc_contracts.py`,
`agent/src/ecos_agent/optimization/observations.py`,
`agent/src/ecos_agent/optimization/ecc/rpc_client.py`.

This document is descriptive; the implementations listed with each section are
normative. When they disagree, the code named as normative wins and this
document is updated in the same change.

## 1. Identity: three step vocabularies

Three spellings of the same flow steps exist. Each has exactly one owner.

| Vocabulary | Owner (normative) | Used for |
|---|---|---|
| ECC persisted names | `ecc/chipcompiler/data/types.py` (`StepEnum`) | `home/flow.json` step `name`, RPC step parameters, workspace directories |
| RPC stage ids | `agent/src/ecos_agent/ecc_contracts.py` (`ECCStepName`), mirrored by `contracts/eccFlowSteps.ts` (`ECC_FLOW_STEPS`) | agent observations, optimization stages, GUI step catalog |
| GUI canonical ids | `gui/packages/shared/src/utils/flowStepRegistry.ts` | labels, metric attribution, dashboards |

Matching across vocabularies is ASCII case-insensitive with `_`, `-` and
spaces removed (`normalizeFlowStepName` in `flowStepRegistry.ts`): `pre_floorplan`,
`preFloorplan` and `Pre Floorplan` are the same step. Exact string comparison
is forbidden outside the owner of a vocabulary.

The catalog, in flow order. ECC persisted names and directory stems are what
ECC writes today (post `feat(runtime)!: add step workers (#380)`, 2026-11-19,
which renamed the persisted names; the older CamelCase spellings remain
accepted aliases, never emitted).

| # | RPC stage id | ECC persisted name | Base directory `<step>_<tool>` | Tool |
|---:|---|---|---|---|
| 1 | `Synthesis` | `synthesis` | `synthesis_yosys` | yosys |
| 2 | `lec` | `lec@<anchor>` (inserted) | `lec@<anchor>_kepler_formal` | kepler_formal |
| 3 | `preFloorplan` | `pre_floorplan` | `pre_floorplan_ecc` | ecc |
| 4 | `macroPlacement` | `macro_placement` | `macro_placement_dreamplace` | dreamplace |
| 5 | `postFloorplan` | `post_floorplan` | `post_floorplan_ecc` | ecc |
| 6 | `preplace` | `preplace` | `preplace_sizer` | sizer |
| 7 | `place` | `placement` | `placement_dreamplace` | dreamplace |
| — | (no stage id) | `diff_opt` (skippable) | `diff_opt_dreamplace` | dreamplace |
| 8 | `diff_sizing` | `diff_sizing` | `diff_sizing_dreamplace` | dreamplace |
| 9 | `CTS` | `cts` | `cts_ecc` | ecc |
| 10 | `legalization` | `legalization` | `legalization_dreamplace` | dreamplace |
| 11 | `Timing optimization` | `timing_optimization` (skippable) | `timing_optimization_sizer` | sizer |
| 12 | `route` | `routing` | `routing_ecc` | ecc |
| 13 | `filler` | `filler` | `filler_ecc` | ecc |
| 14 | `lvs` | `lvs` | `lvs_ecc` | ecc |
| 15 | `drc` | `drc` | `drc_ecc` | ecc |
| 16 | `antennaCheck` | `antenna_check` | `antenna_check_ecc` | ecc |
| 17 | `postRouteLec` | `post_route_lec` (skippable) | `post_route_lec_kepler_formal` | kepler_formal |
| 18 | `RCX` | `rcx` | `rcx_ecc` | ecc |
| 19 | `sta` | `sta` | `sta_ecc` | ecc |
| 20 | `powerAnalysis` | `power_analysis` | `power_analysis_ecc` | ecc |
| 21 | `emir` | `emir` | `emir_ecc` | ecc |
| 22 | `Harden` | `harden` | `harden_ecc` | ecc |

`lec` is not a fixed chain position: `[flow] insert_steps` adds `lec@<anchor>`
after a design-building step (`lec@synthesis` runs kepler-formal SEC). ECC's
`diff_opt` has no RPC stage id: it is skipped by default and no dashboard
consumes it. `floorplan` is not a flow step either: it is the shared
floorplan configuration key and the target step of isolated
floorplan-geometry candidates.

## 2. Workspace layout

A workspace is a directory tree the RPC only names; both sides read it
directly. Step identity on disk:

- Step directories are `NN_<step>_<tool>` where `NN` is the step's two-digit
  position in the ledger (`19_sta_ecc`). The unindexed `<step>_<tool>` base
  names in the table above identify inherited directories in derived
  workspaces and steps absent from a bounded derived ledger.
- Consumers resolve a step's artifacts through its `home/flow.json` record
  (`name`, `tool`, `directory`), never by spelling a directory name. Records
  are the only place where a step's actual directory name lives.
- Per step: `config/`, `output/`, `analysis/`, `feature/`, `report/`, `log/`,
  `checklist.json`, `req.json`/`rsp.json` (the step handshake), and the
  geometry/replay trees.

Report files this contract pins (readers: `stepDashboardData.ts`,
`projectManagementSummary.ts`, `agent/src/ecos_agent/optimization/observations.py`):

| File (under a step directory) | Shape |
|---|---|
| `analysis/qor_metrics.json` | `{"schema_version": 3, "metrics": [ ... ]}` |
| `analysis/qor_hotspots.json` | `{"schema_version": 3, "hotspots": [{"metric_id", "value", ...}]}`; `#/hotspots/<index>` is the evidence reference form |
| `feature/<process>/<rc>/qor_summary.json` | `summary.setup.{wns,tns,nvp,frequency_mhz}`, `summary.hold.{wns,tns,nvp}`, `design_statistics.{cella}` (µm²) |
| `feature/<process>/<rc>/power_summary.json` | `internal_uw`, `switching_uw`, `dynamic_uw`, `leakage_uw` |
| `checklist.json` | `{"status": "passed"\|"blocked"\|"attention"\|"unknown", "blocked", "failed_items", "source", "updated_at", "checklist": [...]}` |

A `qor_summary.json` is per timing corner (`feature/<process>/<rc>/`); the
typical corner is `TYP_25/TYPICAL`. Numbers are JSON numbers in the unit named
by the metric id suffix; absent evidence is absent, never zero.

## 3. Transport

`ecc-agent-rpc` is a long-lived child process speaking JSON-RPC 2.0 over stdio
with `Content-Length: <bytes>\r\n\r\n` framing and UTF-8 JSON bodies
(`agent/src/ecos_agent/optimization/ecc/rpc_client.py`,
`gui/apps/desktop-electron/electron/services/frontendRpc/{transport,jsonRpcClient}.ts`).

- Requests carry integer ids; responses repeat the id. A request whose id was
  already answered is replayed, not re-executed.
- The server pushes `runtime.event` notifications (§5). The client answers
  step-render notifications with an `operation.ack_step_rendered` notification
  (no id), at most once per `(operationId, eventId)`.
- Timeout policy is shared by both clients: 30 s for control-plane calls;
  known-slow calls pass an explicit larger budget. A timed-out request does not
  cancel the work — `runtime.event` remains the authoritative terminal signal.
- Payloads are bounded (16 MiB per frame in the Python client; snapshot
  payloads additionally bounded by `ENGINEERING_SNAPSHOT_MAX_BYTES`). Tool
  output that leaks onto stdout must be discarded up to the next
  `Content-Length` frame, never poison the stream.
- Errors are JSON-RPC errors `{code, message, data?}`; clients surface
  `message` only when it matches a safe-detail pattern.
- The method surface is an allowlist on the client side. The legacy generic
  `ecc rpc serve` entrypoint is not part of this contract and is rejected by
  the sidecar launcher.

## 4. Methods

| Method | Params | Result | Notes |
|---|---|---|---|
| `rpc.hello` | `{"version": 1}` | `{"eccVersion": "<PEP 440 version>"}` | first call; records the runtime revision |
| `workspace.open` | `{"directory": "<abs>"}` | `{"workspaceId", "directory"}` | binds the session; `workspaceId` is the session id for every later call |
| `agent.runtime_preflight` | `{}` | `{"sizer": true, "dreamplace": true, ...}` | both flags must be `true` to run the flow |
| `candidate.capabilities` | `{"workspaceId"}` | candidate capability record | what the runtime allows for candidates |
| `candidate.resume` | `{"workspaceId", "candidateId", "contextSha256", "parameterCardSha256", "expectedWorkspaceRevision", "idempotencyKey", "seed"}` | `EccRuntimeOperation` | continues an interrupted candidate |
| `candidate.rerun` | `candidate.resume` fields + `{"targetStep", "endStep", "patch", "executionScope"}` and optional `{"floorplanMode", "parentCandidateRootRef"}` | `EccRuntimeOperation` | `targetStep`/`endStep` are ECC persisted names (`floorplan`, `harden`, …) |
| `operation.status` | `{"operationId"}` | `EccRuntimeOperation` | polling; serialized behind long steps is expected |
| `operation.cancel` | `{"operationId"}` | `{"accepted", "operationId", "state"}` | cancellation lands at a step boundary |
| `operation.ack_step_rendered` | `{"operationId", "eventId", ...}` | notification (no response) | client → server only |

`EccRuntimeOperation` (`contracts/eccRuntime.ts`):
`{operationId, workspaceId, kind: "flow"|"step", state, origin: "gui"|"cli", rerun, step, currentStep, currentTool, error, result, flow?: {steps: [{name, tool, state, runtime, peakMemory, checklist?}]}, flowBlock?, createdAt, updatedAt, workspaceRevision?, ...}`.

Operation states: `queued`, `running`, `succeeded`, `failed`, `cancelled`,
`interrupted`. `succeeded`/`failed`/`cancelled` are terminal for polling.

## 5. `runtime.event`

Envelope (emitted by `ecc/agent/operations.py`):

```json
{
  "eventId": "<runtimeInstanceId>:<operationId>:<sequence>",
  "runtimeInstanceId": "...", "runSessionId": "...", "sequence": 1,
  "type": "...", "workspaceId": "...", "operationId": "...",
  "origin": "gui" | "cli", "kind": "flow" | "step", "rerun": false,
  "timestamp": 1765000000.0,
  "payload": { }
}
```

Event types emitted by the runtime: `operation.queued`, `operation.started`,
`operation.completed`, `operation.failed`, `operation.cancelled`,
`operation.cancel_requested`, `step.started`, `step.completed`,
`step.diagnostic`, `step.log`, `subflow.stage`, `operation.rerun_prepared`.

- `step.started` / `step.completed` carry `{"step", "tool", "state"}` with ECC
  state spellings (`Ongoing`, `Success`, `Incomplete`, `Skipped`, ...).
- `step.diagnostic` carries `{"step", "tool", "diagnostic",
  "snapshotRevision", "eventRevision", "operationRevision",
  "workspaceRevision"}` and records a failing tool's structured error into the
  operation snapshot (`operation.error`, `tool_failed`).
- `step.log` carries `{"chunk", "cursor", "step", "tool"}` — one bounded tail
  chunk of the active step log. `cursor` is the byte offset after the chunk and
  restarts at 0 when a rerun truncates the log.
- `subflow.stage` carries `{"step", "tool", "subflowStep", "state", "runtime",
  "peakMemory"}` — the saved state of one inner-flow (subflow) step.
- `operation.rerun_prepared` carries `{"affectedSteps", "scope", "targetStep",
  "workspaceRevision"}` and is the idempotent GUI reset boundary before a
  rerun.
- Terminal events carry `{"result"}` (`operation.completed`) or
  `{"error": {"code", "message", ...}}` (`failed`, `cancelled`).

## 6. Consistency rules

Keep these in lockstep with the owners in §1:

| Mirror | Pinned by |
|---|---|
| `ecc_contracts.py` `ECCStepName` ↔ `eccFlowSteps.ts` `ECC_FLOW_STEPS` | order and entries identical (each file's header comment) |
| `flowStepRegistry.ts` `eccNames` ↔ ECC `StepEnum` values | `flowStepRegistry.test.ts` |
| workspace path literals ↔ ledger-resolved step directories | `observations.py` tests, `projectManagementSummary.test.ts` |
| report shapes in §2 ↔ their readers | `agent/tests/optimization/observation_support.py` fixtures |

Adding or renaming a flow step changes, in one commit: ECC `data/types.py`
and `data/step/directories.py`, the three vocabularies in §1, and the mirrors
above.

### Known drift (tracked migration)

ECC renamed its persisted step names and directory stems in
`feat(runtime)!: add step workers (#380)` (2026-11-19). The GUI tolerates both
spellings through `normalizeFlowStepName`, and the Python agent translates at
the ECC boundary (`ecc_contracts.persisted_step_name`) and reads `home/flow.json`
under either spelling (`matches_flow_step_name`).

Migrated (runtime contract): the
`gui/packages/shared/src/contracts/eccRuntime.ts`
`EccRuntimeProtocolPayload.type` union no longer lists `operation.changed` /
`artifact.changed` — kinds the runtime does not emit. The union now names
exactly the two kinds ECOS Studio synthesizes inside Electron
(`execution.progress`, `workspace.committed`) and is pinned to that list by
`ECC_RUNTIME_PROTOCOL_EVENT_TYPES` (compile-time, both directions). The
wire-side `runtime.event` vocabulary is the emitted set in §5.

Migrated (step-directory resolution): every step directory is now resolved
through its `home/flow.json` record (§2, ECC `data/step/directories.py`
semantics) instead of a hardcoded stem. The Python resolver is
`agent/src/ecos_agent/workspace/flow_layout.py`
(`resolve_step_directory` / `StepDirectoryLayout`, legacy pre-rename trees
resolve through their recorded-era stems under `LegacyStepDirectoryWarning`);
the TS mirror is `gui/packages/shared/src/contracts/eccStepDirectories.ts`
(`resolveEccStepDirectory`). Both are pinned to the shared golden
`agent/tests/optimization/fixtures/step_directories.json` and implement the
same fallback order: recorded `directory` wins; a ledger without recorded
directories falls back to the stems of its naming era (the Python resolver is
presence-aware over the workspace tree, the TS mirror dates the ledger by its
matched record's spelling); otherwise the canonical post-rename spelling.
`feature/<step>.step.json` names and their facts block
keys follow the ledger's step spelling in both eras
(`StepDirectoryLayout.step_facts_block`). The old
`projectManagementSummary.ts` path literals derive from the vocabulary now,
`config/route_ecc.json` writes moved to ECC's migrated
`config/routing_ecc.json`, and the fixture trees
(`e2e/agent-home-options.e2e.ts`, `tests/optimization/observation_support.py`)
build post-rename workspaces through one builder helper each; the same
builder writes the legacy era for fallback replay tests.

Migrated (RPC reruns): the TS RPC clients now send ECC persisted names in
`candidate.rerun` `targetStep`/`endStep`. The translation lives at the Electron
wire boundary (`persistedStepName` in `gui/packages/shared/src/contracts/eccFlowSteps.ts`,
mirroring `ecc_contracts.persisted_step_name`) and is pinned to the shared
golden `agent/tests/optimization/fixtures/persisted_step_names.json` by
`eccFlowSteps.test.ts` and `test_ecc_contract_names.py`.

Workspace reruns require `home/flow.json` schema 3. The Agent rejects
missing or unsupported versions, including schemas 1 and 2. Each step
must have a unique name, a tool, a valid state, a unique safe directory
and a category of `PNR` or `CHECKER`. Inserted checks such as
`lec@placement` stay in the source flow without a separate rerun option.

- The Agent offers successful stages with output in the recorded
  `<directory>/output/`. It uses the recorded name in the filename,
  including `timing_optimization` for Sizer. LEC engines publish
  `<design>_<name>_result.json`.
- The confirmation contract `flow-agent.workspace_rerun_contract.v1` keeps
  RPC stage ids in `target_step` and `end_step`. For `single_step` they must
  match. The Agent offers `full_flow` through `Harden` only when the final
  recorded step is `harden`.
- After confirmation, Electron checks the SHA-256 hashes of the flow bytes
  and the selected artifact. ECC `workspace fork` creates and registers the
  target, resetting from the recorded step. Before applying step parameters
  or starting execution, Electron verifies the target id and the fresh
  `workspace.derived` snapshot at revision 1.

Retired (verified already resolved):

- The `workspaceResourceService.ts` `workspaceStepDirectoryName` rider: both
  call sites already resolve the recorded `directory` first
  (`buildStepResource` since #277, `replayService.inspectStep` since #281);
  the name+tool fallback is era-correct through the record's own spelling and
  tool, which GUI-invented steps (`lec@<step>` substages, dynamic step ids)
  need.
- The cross-component geometry rider: `optimization/geometry.py`'s
  `read_terminal_geometry` resolves the filler step's
  `output/geometry/geometry.manifest` through `StepDirectoryLayout`, and ECC
  snapshots geometry under the filler step (`_GEOMETRY_SNAPSHOT_STEPS`,
  `engine/flow/runner.py`).

Migrated (step-stem aliases): the last two stem-matching holdouts resolve
through the shared vocabulary now. Design names are never inferred from
artifact file names or workspace directory names (`gcd_macro_placement.def.gz`
is ambiguous between a `gcd_macro` design and a `gcd` design behind a
`macro_placement` step): Electron passes `workspaceDesignId` from the ECC
workspace snapshot through the workspace context. A context refresh replaces
the previous name, even when the new snapshot omits it. In that case the
Agent reads the current workspace's parameters when it needs the design name.
Requests without workspace context preserve the existing binding.

`gui/.../utils/designReportExtract.ts` `STAGE_CANONICAL_NAMES` is pinned to the
vocabulary by `designReportExtract.test.ts`: every key resolves through the
registry/directory spellings or an explicit `STAGE_CANONICAL_FUZZY_ALIASES`
entry, and both naming eras of a step directory share one display name.
