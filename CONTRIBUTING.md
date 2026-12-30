# Contributing to ECOS Studio

Thanks for contributing to ECOS Studio. This repository is a monorepo for the
desktop application, supporting resources, IP/PDK submodules, and the ECC
toolchain integration used by the release build.

## Repository Layout

- `ecos/` - ECOS Studio desktop application and packaging scripts.
- `ecos/gui/` - Electron, Vue, TypeScript, and pnpm workspace.
- `ecc/` - ECC submodule.
- `ecc-fe/` - ECC-FE frontend runtime submodule.
- `ecos-agent/` - MCP server submodule for Copilot and external coding clients.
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
- Git submodules for `ecc`, `ecc-fe`, `ecos-agent`, `ip/retroSoC`, and
  `pdk/icsprout55-pdk`.

From the repository root:

```bash
make setup
cd ecc
nix develop
uv sync --no-build-isolation-package ecc-tools-bin --verbose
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

This repository tracks `ecc`, `ecc-fe`, `ecos-agent`, `ip/retroSoC`, and
`pdk/icsprout55-pdk` as Git submodules. During development, intermediate
commits in the parent repository may temporarily point at whatever submodule
revision is useful for testing, including local or in-progress submodule commits.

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

The Linux AppImage and `.deb` exclude `ecc-placeopt` because it links GPLv3
`cpu-opensta` (ADR-05). Resource Manager uses `ecosup` to install the pinned
ECC CLI and `tool:ecc-placeopt` on demand. The 17-step `rtl2gds` flow uses
PlaceOpt for placement, CTS and routing.
Historical 21- and 22-step workspaces remain available for read-only inspection.

Do not use the `ecos-studio` PR checklist to require ECC's own Ruff, pytest, or
CLI smoke commands. If the change needs ECC source work, validate that work in
the ECC repository and use the `ecos-studio` PR to verify the integration path.

When debugging `ecc-tools`, resync ECC with the workspace sources before testing.

```bash
cd ecc
nix develop
uv sync --no-build-isolation-package ecc-tools-bin --verbose
```

If Nix is unavailable, skip `nix develop`. The editable `ecc-tools` package
rebuilds native extensions on import as needed. PlaceOpt runs as a separate
executable. Set `CHIPCOMPILER_ECC_PLACEOPT_ROOT` to the portable installation
directory. For ECC debugging, `ECC_PLACEOPT_BINARY` can override the executable
directly. Packaging requires the complete runtime tree. See the
[release guide](ecos/docs/release.md#ecc-compatibility-and-linux-artifacts).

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
