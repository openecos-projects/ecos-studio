# Contributing to ECOS Studio

Thanks for contributing to ECOS Studio. This repository is a monorepo for the
desktop application, supporting resources, IP/PDK submodules, and the ECC
toolchain integration used by the release build.

## Repository Layout

- `ecos/` - ECOS Studio desktop application and packaging scripts.
- `ecos/gui/` - Electron, Vue, TypeScript, and pnpm workspace.
- `ecc/` - ECC submodule.
- `ecos-agent/` - Independent MCP server for Copilot and external coding clients.
- `ip/` - IP submodules and local templates.
- `pdk/` - PDK submodules.
- `.github/` - CI, release, version checks, and shared GitHub Actions.

Keep changes scoped to the component they affect. If a change needs work in a
submodule, commit that work in the submodule repository first, then update the
gitlink in this repository as a separate, explicit change.

## Environment

Release builds currently target Linux x86_64 with glibc 2.34 or newer. The
packaged ECC runtime includes native manylinux_2_34 artifacts, so older
distributions and non-x86_64 hosts are not expected to pass the full release
build.

The main tools are:

- Node.js LTS and pnpm for `ecos/gui`.
- Python 3.11+ for ecos-agent integration tests and zipapp packaging, and uv
  for ECC CLI packaging inputs.
- Nix is optional, but recommended for entering a development shell before ECC
  dependency sync.
- Git submodules for `ecc`, `ecos-agent`, `ip/retroSoC`, and `pdk/icsprout55-pdk`.

From the repository root:

```bash
make setup
cd ecc
nix develop
uv sync --no-build-isolation-package ecc-dreamplace --no-build-isolation-package ecc-tools-bin --verbose
cd ../ecos/gui
pnpm install
pnpm run dev
```

`make setup` initializes submodules and required resources. If Nix is not
available, skip `nix develop` and run the `uv sync` command in the normal shell.
ECC is installed in editable mode through the uv workspace; source edits are
picked up on the next import, and editable native extensions rebuild
automatically when needed.

## Working With Submodules

This repository tracks `ecc`, `ip/retroSoC`, and `pdk/icsprout55-pdk` as Git
submodules. During development, intermediate commits in the parent repository may
temporarily point at whatever submodule revision is useful for testing, including
local or in-progress submodule commits.

Before a PR is ready to merge, every changed submodule gitlink must point at the
latest appropriate commit that is already available in the submodule's online
remote repository. Do not merge a parent-repository PR whose submodule pointer
depends on an unpublished local commit.

For a submodule update, use this flow:

```bash
git submodule update --init --recursive
git -C <submodule-path> fetch origin
git -C <submodule-path> checkout <remote-branch-or-tag>
git add <submodule-path>
```

Then state the final submodule commit in the PR, why it is needed, and which
checks were run inside the submodule or against the parent repository.

## Branch Naming

When creating a branch directly in the main `ecos-studio` repository, prefix the
branch name with your username and a slash:

```text
<username>/<short-topic>
```

Examples:

```text
alice/fix-appimage-build
bob/feat-resource-manager
```

This convention applies only to branches created in the main repository. If you
develop from a fork, use any branch naming convention that works for your fork.

## Development Workflows

### GUI

```bash
cd ecos/gui
pnpm install --frozen-lockfile
pnpm run dev
```

For sandboxed or VM-like Linux environments:

```bash
cd ecos/gui
pnpm run dev:vm
```

Useful checks:

```bash
cd ecos/gui
pnpm run typecheck
pnpm run test
pnpm run build
```

### GUI Quality Checks

For the GUI quality gate, targeted checks, doctor diagnostics, and Electron
smoke test, see [ecos/gui/README.md](ecos/gui/README.md#quality-checks).

Use the more focused package scripts when the change is limited to one package:

```bash
cd ecos/gui
pnpm run renderer:typecheck
pnpm run renderer:test
pnpm run desktop:typecheck
pnpm run desktop:test
```

### ECC CLI Debugging

The normal ECOS Studio build is a monorepo-style flow: the desktop package builds
the ECC CLI from the `ecc` submodule and includes that CLI runtime in the
packaged AppImage.

Do not use the `ecos-studio` PR checklist to require ECC's own Ruff, pytest, or
CLI smoke commands. If the change needs ECC source work, validate that work in
the ECC repository and use the `ecos-studio` PR to verify the integration path.

When debugging `ecc-tools` or `ecc-dreamplace`, resync ECC with the workspace
sources before testing:

```bash
cd ecc
nix develop
uv sync --no-build-isolation-package ecc-dreamplace --no-build-isolation-package ecc-tools-bin --verbose
```

If Nix is not available, skip `nix develop`. The nested `ecc-dreamplace` and
`ecc-tools` packages are editable workspace packages, so source changes are used
on the next import and native editable builds are rebuilt automatically when
needed.

### Release Build

For changes that affect packaging scripts, ECC runtime resources, version
metadata, Electron release configuration, or native assets:

```bash
make build
```

`make build` writes release artifacts to the repository root `build/`
directory. By default, the Linux release artifacts include an AppImage and deb
package. CI checks that the expected artifacts exist in that output directory.

### GCD demo

Run the GCD demo when changing the ECC integration or the demo flow.

```bash
make demo-gcd
```

This target requires `make setup`, the ICS55 9T resources and a compatible
Linux host.

## Testing Expectations

Run the smallest checks that prove your change, then add broader checks when the
blast radius is larger.

- Documentation-only changes: proofread the updated docs and check affected
  links or paths.
- GUI renderer or shared TypeScript changes: run the relevant pnpm typecheck
  and tests.
- Electron main/preload or desktop bridge changes: run desktop typecheck/tests
  and a manual `pnpm run dev` smoke check when possible.
- Build, release, version, or packaging changes: run `make build` or explain why
  it could not be run locally.
- ECC CLI or ECC runtime changes: state the ECC sync command used and verify the
  actual CLI/runtime version being tested.
- Resource download, archive extraction, or installer changes: cover checksums,
  path traversal, symlinks, and failed-download behavior with tests.
- Submodule updates: state the new submodule commit, why it is needed, and which
  nested-repository checks were run.

If you skip a relevant check, say why in the PR and describe the residual risk.

### CI selection

From the repository root, preview a change, list every tracked file and its
checks, or run the routing tests without installing the desktop toolchain.

```bash
python3 .github/scripts/select_ci.py ecos/gui/apps/renderer/src/views/FEView.vue
python3 .github/scripts/select_ci.py --inventory > /tmp/studio-ci.tsv
python3 -B -m unittest discover -s .github/scripts/tests -p 'test_select_ci.py'
```

[The selector](.github/scripts/select_ci.py) combines all changed paths. PRs
compare the head against its merge base with the target. Main pushes compare
the before and after commits. A move checks both paths. A missing comparison
or an unknown domain requests all checks. The **Detect Changes** summary
records the selected checks and the number of paths per domain. PR metadata
runs separately.

| Change | Typical checks |
| --- | --- |
| Documentation | Selection and PR metadata. The embedded user guide also runs GUI validation and GUI journeys. |
| GUI unit test | GUI checks, including typecheck, lint, formatting, unit tests, build and smoke |
| E2E spec | GUI checks and its owning journey |
| ECC-FE view, service or pin | GUI checks and frontend journeys |
| Terminal integration | GUI checks, GUI and CLI journeys and all desktop packages |
| Chip Viewer Rust | Rust checks, version, native editing and all desktop packages |
| Operation indicators | GUI checks, GUI journeys and quick concurrency |
| Shared UI shell | All desktop journeys with quick concurrency |
| Workspace lifecycle and IPC | All desktop journeys, including full concurrency. System integrations also build all packages. |
| Package manifests | Version, GUI checks, all packages and all journeys with quick concurrency |
| Workflow, selection or release policy | Full suite |

Full concurrency includes two overlapping flows that both finish. Quick
concurrency runs simultaneous start and independent cancellation. Full wins
when several paths select different modes. Assign new desktop E2E files to a
pnpm group in `apps/desktop-electron/package.json` under `ecos/gui`, or give
them a dedicated matrix job. The selection tests reject unassigned specs.

At 03:00 Asia/Shanghai (19:00 UTC) every day, [CI](.github/workflows/ci.yml)
tests the scheduled commit of the default branch (`main`), even when the SHA
has not changed. Each main push has its own concurrency group so its
checks can finish. A new PR commit supersedes the previous run for that PR.
Manual CI runs, release branch pushes and PRs targeting release branches also
select the full suite. This includes both native and frontend tests, full concurrency, Rust,
version and GUI checks, and Linux, macOS and Windows builds. Platform releases
and ECC's external signoff suite retain their own workflows and prerequisites.

To run the frontend journeys locally, initialize `ecc`, `ecc-fe` and
`ecos-agent` and put Slang, Verilator, Yosys and a C++ toolchain on PATH.
Use the versions in [CI](.github/workflows/ci.yml). With a desktop session
and the [GUI prerequisites](ecos/gui/AGENTS.md#validation-by-scope) installed,
run from the root.

```bash
(cd ecc-fe && uv sync --frozen --python 3.11)
export ECOS_FE_DEV_ROOT="$PWD/ecc-fe" ECOS_FE_PYTHON="$PWD/ecc-fe/.venv/bin/python"
cd ecos/gui
pnpm install --frozen-lockfile
pnpm run desktop:build
ECOS_E2E_FRONTEND_RUNTIME=1 ECOS_E2E_WORKERS=1 pnpm --filter @ecos-studio/desktop-electron run e2e:frontend
```

## Commit Messages

Use Conventional Commit-style subjects. This repository's release notes are
generated from commit messages.

Examples:

```text
feat(gui): add workspace reload indicator
fix(nix): restore ecos-studio build
chore(ecc): update ECC submodule
docs: add contributor guide
ci: tighten AppImage artifact check
```

Prefer these common scopes when they fit: `gui`, `ecc`, `build`, `ci`, `nix`,
`docs`, `resource`, `pdk`, and `ip`.

Keep commits focused. Avoid mixing unrelated GUI, ECC, submodule, and packaging
changes in the same commit unless they are required for one behavior change.

## Pull Requests

Every PR should include:

- A short summary of the behavior or documentation change.
- The touched area of the repository.
- The validation commands that were run.
- Screenshots or screen recordings for visible GUI changes.
- Notes about version, release, packaging, PDK, or submodule impact.

Before opening a PR, check:

- The working tree contains only intentional changes.
- Generated artifacts, virtual environments, caches, and local build outputs are
  not included.
- Version changes are reflected consistently across the files guarded by the
  version check.
- Submodule gitlink changes are intentional and documented.
- The PR template has been filled out honestly, including skipped checks.

## Dependency and Lockfile Changes

Dependency updates must include the corresponding lockfile updates:

- `ecos/gui/pnpm-lock.yaml` for pnpm dependency changes.
- `ecc/uv.lock` for ECC uv dependency changes.
- `flake.lock` for Nix input changes.

Do not hand-edit lockfiles. Regenerate them with the appropriate package
manager and include a short rationale in the PR.

## Version and Release Notes

The release workflow checks ECC source identity, CLI protocol and ICS55 9T capabilities
before building the Linux AppImage and deb packages.
When changing release versions or package metadata, update all affected version
surfaces together and run the version check through CI or the local action path
when practical.

Release notes are grouped by commit message type through `.github/cliff.toml`.
Clear commit subjects make the generated changelog useful.

## Security-Sensitive Changes

Treat downloads, archive extraction, filesystem writes, subprocess execution,
and user-controlled paths as security-sensitive. Validate paths structurally
rather than with ad hoc string checks, reject unsafe archive members, and keep
resource mutation logic in shared code paths instead of duplicating behavior
across GUI and CLI adapters.
