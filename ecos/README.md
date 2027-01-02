# ECOS Studio

ECOS Studio is a desktop environment for chip design. It combines project and
workspace management, an RTL-to-GDS flow dashboard, and a native Chip Viewer.
The default 17-step flow uses PlaceOpt for placement, clock tree synthesis
and routing. Studio can open historical 21- and 22-step workspaces for read-only review.
You can run backend flows from the GUI or the built-in terminal. Both use ECC
and update the same workspace state. An experimental frontend environment
supports RTL review, elaboration, lint, and CPU verification.

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/asset/overview-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/asset/overview-light.png">
  <img alt="GCD workspace with the Flow diagram, signoff checklist, and chip metrics" src="docs/asset/overview-light.png" width="1200">
</picture>
</div>

The GCD workspace above shows completed implementation results and advisory
warnings. Execution status and signoff readiness are explained in the
[User Guide](docs/user-guide.md#monitoring-progress).

## Download ECOS Studio Alpha

Download [v0.2.0-alpha.2](https://github.com/openecos-projects/ecos-studio/releases/tag/v0.2.0-alpha.2)
(or see [Releases](https://github.com/openecos-projects/ecos-studio/releases/latest)).
These are Alpha test builds.

- **Linux x86_64** (full GUI, Chip Viewer, ECOS Agent, `ecosup`, and local EDA flows):
  [ECOS-Studio_0.2.0-alpha.2_amd64.deb](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_amd64.deb)
  (recommended on Debian/Ubuntu) or portable
  [ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage).
- **macOS Apple Silicon (arm64)** (GUI, Chip Viewer, and ECOS Agent; no local EDA flows):
  [ECOS-Studio_0.2.0-alpha.2_arm64.dmg](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_arm64.dmg).
- **Windows x64** (GUI, Chip Viewer, and ECOS Agent; no local EDA flows):
  [ECOS-Studio_0.2.0-alpha.2_x64.exe](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x64.exe).

To download and install the Linux Debian package, run:

```bash
wget https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_amd64.deb
sudo apt install ./ECOS-Studio_0.2.0-alpha.2_amd64.deb
```

The Linux package includes `ecosup`. Open **Resource Manager → ICS55 9T**.
Preview the download and disk requirements, then choose **standard** (~195 MB,
recommended), **lite** (~126 MB) or **full** (~578 MB). Add **extra** NLDM
corners or **CCS** as needed. Downloads use CNB in China and GitHub Releases
elsewhere. Both routes fall back to Cloudflare R2 at <https://release.openecos.com>
using the existing mirror ID `cn-oss`. Studio and ECC CLI reuse verified
components without downloading them twice.

The AppImage and `.deb` exclude `ecc-placeopt` because it links GPLv3
`cpu-opensta` (ADR-05). Resource Manager uses `ecosup` to install
`tool:ecc-placeopt` on demand. Once installed, it remains available to
`ecos-ecc` after Studio exits.
See the [installation guide](docs/user-guide.md#managing-resources).

Download and run the AppImage on a Linux x86_64 desktop with X11 or Wayland
and glibc 2.34 or newer.

```bash
wget https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
chmod +x ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
./ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
```

See the [FAQ](docs/FAQ.md) for FUSE and virtual-machine startup issues.

## Using ECOS Studio

1. Open **Resource Manager** to install or import the required tools and an
   eligible PDK. Preview the Studio profile before installing it.
2. Open **Project Management** and create a backend project. Import RTL files
   or a filelist into the project's `rtl/` directory, or select a managed MPC
   template.
3. Create a workspace under that project. The wizard selects the flow range,
   design inputs, PDK, top module, clock, and implementation parameters.
4. Open the workspace dashboard and use the **Flow** diagram's Run button.
   Each step card shows execution status, runtime, peak memory, checklist
   results, reports, logs, and an available layout thumbnail.
5. Inspect the final checklist and use **Review & export** on the Signoff card
   to review delivery artifacts.

Execution status and signoff readiness are separate. Antenna Check and EMIR are
advisory checks: their warnings do not prevent Harden from completing. EMIR
requires a real process technology file; see
[Advisory checks](docs/user-guide.md#advisory-checks).

The **User Guide** button opens the guide inside the application. The **ECC MCP**
card in **Resource Manager** exports configuration for external coding agents.

### Running ECC from the terminal

Open **Terminal** from the status bar to use `ecc` with the application's tool
environment. For an existing project and workspace:

```bash
ecc status --project /path/to/project --workspace ws_0001
ecc run --project /path/to/project --workspace ws_0001
```

The workspace dashboard, Run button, and Project Management status follow CLI
execution. Separate workspaces can run concurrently; available CPU and memory
limit how many flows you should run at once. The host-shell command installed
by **Command line tools** is `ecos-ecc`.

See [Using ECC in the terminal](docs/user-guide.md#using-ecc-in-the-terminal)
for a complete project creation example and rerun commands.

## Quick Start (For Developers)

### Platform Support

The repository's `make build` target and local EDA flows require Linux x86_64
with glibc 2.34 or newer. The [release workflow](docs/release.md) also builds
macOS and Windows packages for the GUI and native Chip Viewer. Those packages
do not support local EDA tool execution.

### Development

```bash
# From the repository root, initialize submodules and development tools.
make setup

# Prepare ECC. If Nix is available, enter the dev shell before syncing.
cd ecc
nix develop
uv sync --no-build-isolation-package ecc-tools-bin --verbose

# Install GUI dependencies and run GUI in dev mode.
cd ../ecos/gui
pnpm install --frozen-lockfile
pnpm run dev
```

`ecc` is installed in editable mode. Source edits are picked up on the next
import, and editable native extensions rebuild automatically when needed.
If Nix is not available, skip `nix develop` and run the `uv sync` command in the
normal shell.

Electron host logs default to warnings and errors. Use `ECOS_ELECTRON_LOG_LEVEL`
when you need more detail while debugging the desktop shell:

```bash
# GUI lifecycle diagnostics
cd ecos/gui && ECOS_ELECTRON_LOG_LEVEL=info pnpm run dev

# More detailed desktop runtime diagnostics
cd ecos/gui && ECOS_ELECTRON_LOG_LEVEL=debug pnpm run dev
```

Available levels: `debug`, `info`, `warning` (default), `error`, `critical`.

Backend project, workspace, parameter, and flow operations use the ECC CLI
through the Electron desktop bridge. Studio observes workspace files and
operation events to keep GUI and CLI runs synchronized. ECC-FE provides the
separate frontend runtime, installed through Resource Manager.

To use a separately installed ECC, set `ECOS_ECC_BIN_DIR` to the absolute
directory containing its `ecc` executable. For frontend source development,
set `ECOS_FE_DEV_ROOT` explicitly. See the [GUI development guide](gui/README.md)
for runtime overrides, checks, and E2E setup.

### Release Build

Run the Linux packaging pipeline from the repository root:

```bash
make build
```

Before Electron packaging, `.github/scripts/build-binaries.sh` stages three
payloads under `gui/apps/desktop-electron/resources/binaries/`:

- `chip-viewer-native` — the native layout viewer.
- `ecosup` — the installer for managed tools and PDKs.
- `ecos-agent/` — the Agent Python archive and its manifest.

The repository root `build/` link points to the AppImage and `.deb` output.
Neither package bundles ECC. Use the `ecosup` Studio profile in Resource Manager
to install or reuse ECC, PlaceOpt, Yosys, Kepler Formal and the selected PDK.
Frontend resources and MPC templates are available separately.

## Documentation

- [User Guide](docs/user-guide.md) - Complete guide to using ECOS Studio
- [FAQ](docs/FAQ.md) - Frequently asked questions and troubleshooting
- [ECC Documentation](https://github.com/openecos-projects/ecc/blob/main/README.md) - ECC toolchain documentation
