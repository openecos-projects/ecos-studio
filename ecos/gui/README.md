# ECOS Studio (GUI)

Desktop chip-design frontend built with **Electron + Vue 3 + TypeScript**. The Electron host runs ECC through the local `ecc` CLI for normal workspace and flow actions.

## Project tuning

Select a backend workspace in **Projects** and choose **Project tuning**
(**项目调优**), or open **Engineering Analysis → Project tuning** in the workspace.
QoR supplies the score and quality assessment. Its diagnostic clues are
references for investigating an issue. Use Project tuning to choose objectives,
compare runs from this project, and preview how a parameter change would affect
steps, elapsed time and peak memory. A preview uses recorded measurements.
It does not change the workspace, start a flow or issue a signoff decision.

From a terminal, use `ecc report tuning --project "$PROJECT" --workspace "$WORKSPACE_ID" --json`.
Studio keeps the compatible `report quality` command and `quality` tab identifier
for existing ECC installations and saved links. With older reports, review the
available measurements as references. Only reports with an explicit tuning
decision can supply a candidate for preview.

For managed experiments, Studio checks the ECC parameter catalog against the
workspace flow. `firstAffected` identifies the earliest step that may need to run.
`support.recommendable` controls automatic proposals. Native support, evidence of
consumption and measured improvement are separate fields. Without reliable
step metadata, automatic tuning cannot safely reuse a partial prefix.

For a new ICS55 v2 design without a specified outline or utilization, Studio
uses the shared 9T default. Existing settings and fixed outlines take precedence.
Pre-route warnings are recorded for review and do not stop a candidate.
Automatic area changes require both routing layer-assignment overflow and
multiple final DRC violations in the same workspace.

## Prerequisites

- **Node.js** (LTS recommended)
- **pnpm** (this repo uses pnpm for dependencies)

For a fuller end-to-end setup, including ECC's Python environment and optional
Nix development shell, see the [ECOS package README](../README.md) and the
[repository root README](../../README.md).

## Quick start

### Install dependencies

Prepare ECC first from the repository root:

```bash
make setup
cd ecc
nix develop
uv sync --no-build-isolation-package ecc-tools-bin --verbose
```

`make setup` initializes submodules and required resources. If Nix is not
available, skip `nix develop` and run the `uv sync` command in the normal shell.

The Linux AppImage and `.deb` exclude `ecc-placeopt` because it links GPLv3
`cpu-opensta` (ADR-05). Resource Manager installs `tool:ecc-placeopt` on
demand through `ecosup`.

For source development, point `CHIPCOMPILER_ECC_PLACEOPT_ROOT` at a portable
installation with `bin/ecc-placeopt` and `share/ecc-placeopt/build-manifest.json`.
ECC also accepts `ECC_PLACEOPT_BINARY` as a direct executable override.
Unset it when reproducing CI so ECC uses the pinned PlaceOpt runtime.

Then install GUI dependencies:

```bash
cd ../ecos/gui
pnpm install --frozen-lockfile
```

### Development

```bash
# Electron shell + renderer workspace
pnpm run dev
```

The renderer dev server prefers port `1420`. If another ECOS Studio dev
instance is already using it, Vite automatically picks the next free port and
electron-vite passes that URL to the Electron shell.

Frontend commands use the ECC-FE runtime installed by Resource Manager. To
deliberately run the Electron GUI against an ECC-FE source checkout, set the
development override explicitly:

```bash
ECOS_FE_DEV_ROOT=/absolute/path/to/ecc-fe pnpm run dev
```

Without this variable, a nearby `ecc-fe` checkout never overrides the installed
runtime.

### Import files when creating a General RTL workspace

In **Frontend RTL Design → New Workspace**, select **General RTL**. On **RTL
Setup**, use **Choose RTL Files** and **Add Folders** together. Each folder
adds its Verilog and SystemVerilog sources and headers in sorted order.
Overlapping selections keep the first occurrence. Folder scans skip symlinks,
hidden directories, builds, archives and saved runs. Check the list before
creating the workspace. Use **Choose Filelist** for a hand-written list with
its own order and search paths.

- **Link** is the default. Edits through the workspace links affect the originals.
- **Copy** makes independent local files for this import. Select all required
  headers. ECC-FE checks literal include paths and rejects changes in resolution.
  Macro-generated include names still need compiler verification.
- **Keep folder structure** preserves subfolders relative to the common source
  directory under `rtl/` and `include/`. Uncheck it to flatten each category.
  Name collisions get numeric suffixes. Files already inside the workspace
  remain in place.

Copy and flat imports require an ECC-FE runtime that accepts the import
options. Later additions through **Files → Add files** link external sources.

### Inspect and manage RTL inputs before the first run

In **Frontend RTL Design → Open Workspace**, select the directory containing
`ecc-fe.toml` and `.ecc-fe/template`. With an ECC-FE runtime supporting
`project.inspect`, the project opens even without saved runs. Filter the input tree,
select a source to preview it, or select a missing entry to locate its filelist.
External lists and sources require permission. Select **Open run** to enter an
existing run. Direct workspaces still open in the flow view. Use **Src → Project
inputs** to see their declared sources and **Sources** for search and diagnostics.

The **Files** sidebar is available in the project preview and under **Src**
in General RTL workspaces. Switch to **Project inputs** to filter by role or
path. **Sources** in a workspace provides the existing text search and
diagnostics. Switching these views keeps pending file changes.

- Click any folder, including the workspace root, to expand or collapse it.
  The folder icon reflects its current state. Use **Open folder** in the
  toolbar or the arrow on a folder row to open it in the system file manager.
- Select a listed source to open it. Use the plus sign on an unlisted local
  file to add it to the draft. **Add files** also accepts external sources.
  **New file** stages a source in `rtl/` or a header in `include/`.
- Hover over a file or focus it with the keyboard to reveal its controls.
  The arrows change compilation order without moving files on disk. Use
  **Locate** to replace a missing input. The minus button removes a reference
  and keeps local files on disk.
- **Save changes** applies the draft. **Discard** cancels pending changes.
  Project changes apply to new runs. A direct workspace updates its own
  inputs. Save any editor drafts and wait for active runs first.

External sources may be symbolic links. Editing through a link can change
the original. Hover over a filename to check its target. Studio keeps external write access restricted. An
editor that replaces the link itself can leave a separate local file. Studio
blocks changes to the list until you resolve such conflicts.

Removing a managed link from the list archives the current contents under
`archive/<UTC timestamp>/` before unlinking it. No copy is possible if the
original is missing. Removing a link directly in a file manager bypasses
archival and leaves the input selected. Reopen and save to restore the link.
The relative link `filelists/design.f` exposes the actual generated list. Avoid
editing it manually. Linked sources use their original paths for include lookup.
Copies use the workspace paths.

Editing requires `project.update_sources` and an unmodified ECC-FE selection.
Custom filelists and saved runs are read only. If the selection changed on
disk, reopen the project before retrying.

### Studio RTL revisions

For a General RTL project created with an explicit source selection, the
project owns `rtl/`, `include/` and `filelists/design.f`. The default links keep
pointing at the original files. The **Sources** folder under **Src → Files**
shows this working tree in a live workspace. Selecting a pinned workspace
never changes those links. Older workspaces retain their local selections.

- Choose **Source control**, review the ordered RTL and header changes, enter a
  message and choose **Commit RTL version**. This writes actual file contents
  and compilation order to a local bare Git repository in `.ecos/rtl.git`.
  Saving, running and restoring never create commits. Git must be installed.
  Include all literal headers in the selection. Dynamic or absolute includes
  cannot be frozen safely and block a commit.
- In **New Workspace → Select Project**, choose **Working tree** or a commit
  under **RTL Version**. Each workspace has its own parameters and results.
  Live workspaces keep a copy of selected files under `origin/` at Prepare.
  Pinned workspaces use read-only files from their selected commit there.
- Expand a registered workspace to preview files or open a directory in the
  system file manager. **Outdated** marks results that need reevaluation.
  Refresh after an external edit or focus Studio again to check the sources.
  Re-run the live workspace with its own parameters. A pinned workspace keeps
  its original inputs.
- In **History**, use **View files** or **Export…** to inspect a revision
  independently. **Restore…** requires the same paths and compilation order.
  Check the target list carefully because this also writes external originals.
  Confirming creates a backup of the previous contents under `.ecos/backups/`.
  If paths or order differ, export the revision to a new directory instead.

### External ECC runtime

Packaged builds discover the Studio profile through `ecosup` and reuse verified
CLI assets. See [installation and profiles](../docs/user-guide.md#managing-resources).
For local integration testing, set `ECOSUP_BIN` to the absolute engine path.

To use a self-installed ECC, set `ECOS_ECC_BIN_DIR` to the directory containing
the executable. Check the runtime contract and the mainline ICS55 v2 (9T) PDK
before launching Studio.

```bash
export ECOS_ECC_BIN_DIR=/absolute/path/to/ecc-runtime
"$ECOS_ECC_BIN_DIR/ecc" version --json
"$ECOS_ECC_BIN_DIR/ecc" pdk verify --root /absolute/path/to/icsprout55-pdk --profile standard --json
```

Check that `cli_protocol_version` is `2`, `pdk_schema` is `ics55-v2`, and
`supported_pdk_profiles` includes `ics55-9t-lite`, `ics55-9t-standard` and
`ics55-9t-full`. For the default flow, wait for the standard profile check
to pass, then run `ecos-studio` in the same shell.

The path must be absolute and contain an executable `ecc`. Studio logs a
warning for invalid values and ignores them. An external runtime is **read-only**. ECOS
Studio never writes into it, startup drift repair is skipped, and uninstalling
from the CLI tools card only removes the generated `ecos-ecc` shim. When the
external runtime's version differs from the pinned bundle version the card
shows a non-blocking warning. Unset the variable to use the managed Studio
profile. Without `ecosup`, Studio checks the embedded or registry bundle
against its pinned ECC commit and required 9T profiles. A failed check blocks
activation. Use a compatible Studio release or a verified external ECC.

```bash
# Linux VM / sandbox-restricted environment
pnpm run dev:vm
```

### Build and preview

```bash
# Typecheck + production Electron/renderer build
pnpm run build
```

```bash
# Renderer-only smoke checks
pnpm run typecheck
pnpm --filter @ecos-studio/renderer exec vitest run src/utils/sanitizeHtml.test.ts
```

## Quality checks

Most GUI checks are available from the GUI workspace root:

```bash
pnpm run check
```

`check` runs typecheck, lint, format check, and the unit test suites. The unit
tests include the shared package tests, IPC contract tests, preload bridge
tests, and GUI infrastructure tests such as the doctor script tests.

For targeted local checks:

```bash
pnpm run lint
pnpm run fmt:check
pnpm run test
pnpm run doctor
```

`fmt` and `fmt:check` run across the full GUI workspace while respecting the GUI
`.gitignore`.

`doctor` is a local environment diagnostic. It checks Node.js, pnpm, installed
GUI dependencies, optional ECC/Nix availability, and the native resources used
by the desktop app. It does not start Electron.

Run the Electron smoke test locally after a desktop build:

```bash
pnpm run desktop:build
pnpm run desktop:smoke
```

The smoke test starts Electron and verifies that the preload bridge is exposed
and a key IPC call can reach the main process. It is separate from `check`
and `test`; the GUI Checks CI job runs it after building the desktop bundles.

### Product E2E

The real application suite creates backend projects and workspaces, drives the
GUI and built-in terminal, and checks concurrent workspace isolation. Build
before running it:

```bash
pnpm run desktop:build
pnpm run desktop:e2e
```

Use a Linux desktop or Xvfb with a working ECC runtime, the unzipped ICS55 PDK,
OSS CAD Suite, PlaceOpt, and Kepler Formal. The required tool environment includes
`CHIPCOMPILER_OSS_CAD_DIR`, `CHIPCOMPILER_ECC_PLACEOPT_ROOT`, and
`CHIPCOMPILER_KEPLER_FORMAL_ROOT`. Useful overrides:

- `ECOS_E2E_PDK_ROOT`: local PDK root.
- `ECOS_E2E_ECC_BIN_DIR`: directory containing an external ECC executable.
- `ECOS_E2E_DESIGN_DIR`: design directory; the suite defaults to GCD.
- `ECOS_E2E_OUT`: directory for workspace and screenshot evidence.
- `ECOS_E2E_LIT_SUITE` points to an optional ECC signoff-lit checkout. Set it
  together with `ECOS_E2E_DESIGN_DIR` to select a matching case. The RTL-to-GDS
  journey imports the timing file declared in `design.sdc`, exports
  `signoff.tar.gz` through Studio, and runs the case against that workspace.
  Without a suite, the export and LIT check are skipped.

For the 9T clock-gating regression, set `ECOS_E2E_LIT_SUITE` to the
`ecc-ci-designs` root and `ECOS_E2E_DESIGN_DIR` to its `gcd_icg` directory.
With LLVM lit and jq available, run the following from `ecos/gui`.

```bash
pnpm --filter @ecos-studio/desktop-electron exec vitest run \
  --config vitest.e2e.config.ts e2e/rtl2gds.e2e.ts
```

The default 17-step `rtl2gds` flow uses PlaceOpt for placement, CTS and routing.
CI runs four GCD journeys in parallel: `rtl2gds`, `cli-flow`, `flow-concurrency`,
and `gui-p0`. A separate native editing job reuses the Linux Chip Viewer binary
built for the AppImage. **Product E2E** requires the pinned runtime setup, the
viewer build, all four journeys, and native editing to pass. ECC owns the
broader design matrix; Studio verifies its product integration against the
pinned ECC artifacts and toolchain lock. See [GUI validation instructions](AGENTS.md#validation-by-scope)
for the current prerequisites and CI-specific settings.

Git hooks are managed with Lefthook from the repository root. The pre-commit
hook runs lightweight GUI lint checks and staged-file format checks for
supported `ecos/gui` source, config, style, and docs changes. The
commit-message hook runs commitlint against every commit message, regardless of
which files changed.

## Stack

- **Electron 41** — desktop shell and native integration
- **electron-vite 5** — Electron build and dev pipeline
- **Vue 3** — Composition API
- **Canvas 2D** — tech-library geometry previews. Flow cards and the step inspector
  display saved images; the native Chip Viewer renders interactive layouts.
- **PrimeVue 4** — UI components (Aura theme)
- **Tailwind CSS v4** — styling
- **Vite 7** — dev and build

## Source layout (overview)

| Path                                     | Description                                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------------- |
| `apps/desktop-electron/`                 | Electron main/preload process code, package config, and release metadata           |
| `apps/renderer/src/applications/editor/` | Coordinate and theme helpers, tech-library loading, geometry and preview rendering |
| `apps/renderer/src/components/`          | Reusable UI (toolbar, sidebars, panels, etc.)                                      |
| `apps/renderer/src/views/`               | Routed pages                                                                       |
| `apps/renderer/src/composables/`         | Composables (workspace state, menus, desktop integration wrappers, etc.)           |
| `apps/renderer/src/stores/`              | Pinia state                                                                        |
| `apps/renderer/src/api/`                 | Desktop runtime bridge wrappers and event-stream helpers                           |
| [`packages/`](packages/README.md)        | Shared desktop contracts (`shared/`) and mirrored AI and error kits (core and UI)  |

## Related docs

- [ECOS package README](../README.md) — overall quick start and release notes for ECOS Studio
- [ECOS Studio user guide](../docs/user-guide.md) — product usage
- [Repository root README](../../README.md) — monorepo overview
- [ECC development](../../ecc/docs/development.md), [ECC CLI design](../../ecc/docs/specification/cli-design.md) — ECC toolchain docs

---

Built by the ECOS Team
