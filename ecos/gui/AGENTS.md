# ECOS Studio GUI

These instructions apply to `ecos/gui/` and supplement the parent instruction
files.

## Architecture Map

- `apps/desktop-electron/electron/` owns Electron main, preload, IPC handlers,
  filesystem access, subprocesses, and native integrations.
- `apps/renderer/src/` owns the Vue UI, Pinia state, and desktop API consumers.
- `packages/shared/src/` is the canonical source for IPC channels, desktop API
  contracts, events, and serialized cross-process types.
- `packages/ai-core/`, `packages/ai-ui/`, `packages/error-core/`, and
  `packages/error-ui/` are [mirrored kits](packages/README.md). Do not edit
  them locally. `scripts/kit-ownership.test.mjs` checks versions, schema
  constants, file lists, and SHA-256 hashes against the kit sync manifests.
- `apps/renderer/src/i18n/shared/` is also mirrored. Sync it from upstream rather
  than editing it locally. `apps/renderer/src/i18n/glossaryAlignment.test.ts`
  verifies the mirror and checks terminology across locales.
- `scripts/architecture-guard.test.mjs` checks workspace dependency layers,
  process boundaries, and import cycles. Only `apps/desktop-electron/` may
  import Electron.

## Runtime Boundaries

- Renderer code is sandboxed with context isolation and no Node integration.
  Privileged operations cross the preload bridge into Electron main.
- Electron main validates IPC input and owns filesystem, subprocess, workspace,
  runtime, and native integration behavior.
- Shared contracts keep main, preload, and renderer on one typed boundary.
- ECC and ECC-FE run as sidecars so their Python runtimes remain replaceable and
  isolated from the UI process.

## Development

```bash
cd ecos/gui
pnpm install --frozen-lockfile
pnpm run dev
```

Use `pnpm run dev:vm` in sandboxed or VM-like Linux environments. To deliberately
use an ECC-FE source checkout, start with
`ECOS_FE_DEV_ROOT=/absolute/path/to/ecc-fe pnpm run dev`; nearby checkouts do not
override the installed runtime automatically. For a self-installed ECC, follow
the [9T runtime checks](README.md#external-ecc-runtime) and set
`ECOS_ECC_BIN_DIR=/absolute/path/with/ecc`. Studio uses this runtime read-only.
Drift repair is disabled and uninstall only removes the shim.

Use pnpm workspace scripts instead of invoking local binaries directly. Run a
focused Vitest file while iterating, for example:

```bash
pnpm --filter @ecos-studio/renderer exec vitest run src/path/to/file.test.ts
pnpm --filter @ecos-studio/desktop-electron exec vitest run electron/path/to/file.test.ts
```

## Development Tips

- After switching branches or pulling changes to `package.json` or
  `pnpm-lock.yaml`, run `pnpm install --frozen-lockfile`.
- Use the repository package scripts for type checking, linting, formatting, and
  tests. Do not create ad hoc TypeScript or Vitest configurations that bypass
  workspace settings.
- Use typecheck and focused tests while iterating; do not run a production build
  only to discover TypeScript errors.

## Validation By Scope

- Full GUI gate: `pnpm run check`
- Renderer only: `pnpm run renderer:typecheck && pnpm run renderer:test`
- Electron only: `pnpm run desktop:typecheck && pnpm run desktop:test`
- Shared contracts only: `pnpm --filter @ecos-studio/shared run typecheck &&`
  `pnpm --filter @ecos-studio/shared run test`
- Build: `pnpm run build`
- Environment diagnostics: `pnpm run doctor`
- Electron smoke: `pnpm run desktop:build && pnpm run desktop:smoke`
- Full desktop E2E suite: `pnpm run desktop:build && pnpm run desktop:e2e`

After building the desktop app, use these scripts for narrower E2E runs:

- `pnpm run desktop:e2e:contracts` — ECC CLI contracts only.
- `pnpm run desktop:e2e:gui-fast` — CLI contracts and GUI workflows (CI's `gui-p0` journey).
- `pnpm run desktop:e2e:native-editing` — Chip Viewer IPC, manual macro placement,
  and wire/PDN editing (CI's separate `e2e-native-editing` job).
- `pnpm run desktop:e2e:p0` — a local subset combining CLI, GUI, and native
  editing tests, not the CI `gui-p0` selection.

The E2E Desktop Flow suite under `apps/desktop-electron/e2e/` drives the real
application through the preload bridge. It creates a project and workspace,
runs the 17-step `rtl2gds` flow with PlaceOpt, and optionally checks the
workspace with ECC's signoff-lit suite. It needs a working toolchain environment
(`CHIPCOMPILER_OSS_CAD_DIR`, `CHIPCOMPILER_ECC_PLACEOPT_ROOT`,
`CHIPCOMPILER_KEPLER_FORMAL_ROOT`) and an unzipped ICS55 PDK. Useful overrides:
`ECOS_E2E_OUT` (evidence directory), `ECOS_E2E_DESIGN_DIR` (an ecc-ci-designs
style project used by the journey; defaults to the gcd example),
`ECOS_E2E_LIT_SUITE` (lit suite checkout; skips the gate when unset),
`ECOS_E2E_PDK_ROOT`, `ECOS_E2E_ECC_BIN_DIR` (external ECC bundle instead of
the repo dev runtime).

CI runs the GCD example on relevant PRs and release-branch pushes, nightly
schedules, and manual runs. Pushes to main skip the E2E journeys.
Subdomain path routing selects only the affected E2E suites: `e2e-gui-p0`
splits `e2e:gui-fast` across `shard-a` and `shard-b`, `e2e-desktop-flow` runs
`rtl2gds`, `cli-flow`, and `flow-concurrency`, and `e2e-native-editing` runs
`wire-pdn` and `macro-ipc`. Unit-test-only GUI PRs skip E2E and packaging;
narrow non-flow UI PRs run `e2e-gui-p0` only; Chip Viewer-only PRs run
`e2e-native-editing` and `Chip Viewer Rust Checks` (formatting, Clippy,
workspace tests, and curated software-EGL `render-pixel-tests` smoke). Add the
`run-full-e2e` label (or target `release/v*`) to force all E2E suites and
`Build Linux AppImage` on a PR. `Build Linux AppImage` runs on relevant pushes,
manual runs, and PRs touching packaging, native, build, version, or CI inputs
(or carrying `build-cross-platform` / `run-full-e2e`). E2E and packaging
download the same `electron-bundles`, cached by GUI and docs trees plus Node
setup inputs. Native editing and AppImage share the cached Linux
`chip-viewer-native` binary.
ECC owns the full design matrix, PPA, and physical-signoff regression tests.
The optional signoff-lit test is skipped when `ECOS_E2E_LIT_SUITE` is unset.

PRs set `ECOS_E2E_CLI_THROUGH_STEP=diff_sizing` to bound `cli-flow` from
`synthesis` through `diff_sizing`. The full `rtl2gds` journey covers Signoff
Review and Export. Nightly runs, manual runs, and relevant `release/v*` pushes
leave the CLI limit empty and also verify export in the original GUI session
after a CLI revision completes all 21 steps.

Desktop E2E uses Ubuntu 22.04 and the OSS CAD Suite release
and Kepler release archive recorded in `.github/ecc-ci-toolchain.json`. The ECC
bundle, PDK, and PlaceOpt all come from the same workflow run for the exact
pinned ECC commit. Designs without an EMIR technology file use ECC's
synthetic ICS55 fixture for flow testing; it is not foundry signoff data.
The GUI journey also verifies reproducible CLI export against its completed
GCD workspace. Evidence uses `e2e-flow-workspace-gcd-<journey>`,
`e2e-flow-workspace-gcd-gui-p0-<shard>`, or
`e2e-flow-workspace-gcd-native-editing-<slice>` for native editing.
The required `Product E2E` check verifies the pinned runtime and selected
journeys. Failed or cancelled change detection or shared builds, missing or
inconsistent E2E decisions, and skipped required dependencies fail the check.

Linux CI sets `MALLOC_ARENA_MAX=2`, `MALLOC_TRIM_THRESHOLD_=131072`, and
`MALLOC_MMAP_THRESHOLD_=131072` to reduce native heap retention between EDA
phases. These allocator limits
do not change design parameters or signoff assertions. When reproducing memory
failures locally, apply the memory limit to the Electron application scope and
verify that its ECC children remain within that scope.

Two optional settings control only the `finish-both` concurrency scenario.
`ECOS_E2E_CONCURRENCY_START_AFTER_STEP` delays the second workspace until
the first completes the named step. By default both start immediately.
`ECOS_E2E_CONCURRENCY_THROUGH_STEP` sets the last step for both workspaces.
An empty or unset value runs all 17 steps through `harden`. The start milestone
must precede the final step in each workspace's persisted flow. PRs start the
second workspace after `post_floorplan` and run both through `cts`, leaving
`placement` and `cts` for overlap before routing. Other CI runs start
the second workspace after `filler` and run both through `harden`.
The simultaneous-start and cancellation scenarios always start both
workspaces immediately with the full flow available.

The rtl2gds journey starts execution with the visible Flow run button and
observes the resulting ECC operation. The terminal journey initializes the
project with ECC CLI commands, applies design declarations and parameters before
workspace creation, and starts the flow in the built-in terminal. Both verify
running/completed cards and checklist badges against the persisted
`home/flow.json`, including advisory `attention` states shown as warnings.
Each app launch uses an isolated HOME and XDG directories so host shell startup
files and user-installed ECC commands cannot replace the selected test runtime.
The source directory name identifies each CI case and its workspace output;
`design.name` and `design.top` remain the chip design declarations. With a lit
suite configured, the matching case must exist and exactly one lit test must
pass; missing or unsupported cases fail the gate.

Before publishing GUI source or configuration changes, run `pnpm run check`.
Also run the production build when changing build configuration, preload/main
bundling, package resources, or shared workspace resolution. Run the Electron
smoke test after changing startup, preload exposure, or a critical IPC path.

## Writing Tests

- Place focused `*.test.ts` files beside the implementation and follow existing
  Vitest and Vue Test Utils patterns.
- For asynchronous UI or state changes, use `vi.waitFor()`, `flushPromises()`,
  or `nextTick()` instead of fixed-delay `setTimeout()` waits.
- Use fake timers when timer, retry, debounce, or timeout behavior is itself
  under test.
- Prefer real temporary directories or fixture files for filesystem, workspace,
  packaging, and process-integration tests. Keep small self-contained payloads
  inline when that is clearer.
- Test observable behavior and contracts. When changing IPC, cover the shared
  contract, preload exposure, Electron handler, and renderer consumer together.

## When Changing The Desktop Bridge

- Change the canonical channel or type in `packages/shared/` first.
- Update Electron main handlers, preload exposure, renderer callers, and their
  contract tests together.
- Validate untrusted values in Electron main; renderer validation is only
  defensive UX.
- Keep the exposed preload API minimal; do not expose raw `ipcRenderer`, Node
  APIs, filesystem handles, or subprocess access to the renderer.

## When Changing Workspace Data

- Keep historical 21- and 22-step workspaces read-only. New default flows use
  `placement_placeopt`, `cts_placeopt` and `routing_placeopt` for PlaceOpt results.
- Treat `project.json`, workspace manifests, flow state, and shared serialized
  contracts as compatibility surfaces.
- Preserve unknown extension fields when normalizing persisted documents unless
  an explicit migration removes them.
- Update parsing, migration, recovery, and producer/consumer tests together when
  a persisted shape changes.
- Canonicalize and authorize user-controlled paths in Electron main before
  filesystem access; renderer-side path checks are not authoritative.

## When Changing Sidecars Or Native Tools

- Keep shared contracts, Electron lifecycle and error handling, renderer state,
  and the affected ECC, ECC-FE, or Chip Viewer integration aligned.
- Test cancellation, process failure, malformed output, and unavailable runtime
  behavior when those paths are affected.
- Run the repository packaging build or report why it was not run when changing
  staged binaries, wrappers, manifests, or packaged resource paths.

## When Changing Visible UI

- Follow existing Vue, PrimeVue, and application layout patterns.
- Add or update focused component tests.
- Verify the actual Electron view at relevant desktop sizes and include visual
  evidence when preparing a PR.

## Review Guidelines

- Treat new IPC channels, filesystem writes, subprocess arguments, downloads,
  archive extraction, and external URLs as security-sensitive.
- Search every producer and consumer before changing a shared contract or event.
- Keep shared package exports minimal and avoid renderer dependencies in Electron
  main or preload code.
- Prefer adding substantial behavior to a focused module over growing central
  views, stores, preload entry points, or service orchestrators.
- Check failure, cancellation, empty, stale, and partial-data states where the
  workflow can encounter them.

## Dependencies And Formatting

- Use pnpm and commit the corresponding `pnpm-lock.yaml` update.
- Use the repository's oxlint and oxfmt scripts; do not restate formatter rules
  in code comments or bypass checks with new exclusions.
- Do not hand-edit `node_modules/`, `dist/`, `release/`, coverage, or generated
  package resources.
