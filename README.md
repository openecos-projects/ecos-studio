# ECOS Studio: An RTL-to-Chip Silicon Design Solution

[![CI](https://github.com/openecos-projects/ecos-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/openecos-projects/ecos-studio/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/openecos-projects/ecos-studio?include_prereleases)](https://github.com/openecos-projects/ecos-studio/releases/latest)

ECOS Studio is an integrated, one-stop silicon design solution that democratizes access to custom silicon. It vertically integrates open-source IP libraries, a robust EDA toolchain, and accessible PDKs into a unified framework, providing an "FPGA-like" experience for ASIC design.

![ECOS Studio Overview](ecos/docs/asset/ecos-studio-solution.png)

Our goal is to lower the barrier of chip design for researchers, engineers, and students, bridging the gap from RTL design to physical realization.

## Project Structure

This repository is organized into four main components:

### 1. GUI Application (`ecos/`)
Desktop application providing an integrated development environment for chip design.
- **Visual Workspace Management** - Create and manage chip design projects
- **Automated RTL-to-GDS Flow** - Run the 17-step `rtl2gds` flow from Verilog to layout
- **Integrated Tools** - Yosys (synthesis), PlaceOpt (placement, clock tree synthesis and routing), KLayout (visualization)
- See [ecos/README.md](ecos/README.md) for usage guide
- See [ECOS Studio User Guide](ecos/docs/user-guide.md) for detailed documentation

### 2. Open Source IP (`ip/`)
Pre-verified infrastructure for composable design, including configurable SoC templates and common peripherals.
- [retroSoC](https://github.com/retroSoC)

### 3. Open Source EDA (`ecc/`)
**ECOS Chip Compiler (ECC)**: An open-source chip design automation solution that integrates EDA tools (Yosys, PlaceOpt, ECC-Tools, KLayout) to achieve complete RTL-to-GDS design flow.
- [ECC Documentation](https://github.com/openecos-projects/ecc)

### 4. Open Source PDK (`pdk/`)
Studio and ECC use the mainline ICS55 v2 (9T) data and standard cells.
- [ICsprout 55nm Open PDK](https://github.com/openecos-projects/icsprout55-pdk)

---

## Download ECOS Studio Alpha

Download [v0.2.0-alpha.2](https://github.com/openecos-projects/ecos-studio/releases/tag/v0.2.0-alpha.2)
(or see [Releases](https://github.com/openecos-projects/ecos-studio/releases/latest)).
These are Alpha test builds.

| Platform | Package | Capabilities |
| --- | --- | --- |
| **Linux x86_64 (Debian / Ubuntu, recommended)** | [ECOS-Studio_0.2.0-alpha.2_amd64.deb](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_amd64.deb) | GUI, Chip Viewer, ECOS Agent, `ecosup`, local EDA flows |
| **Linux x86_64 (portable)** | [ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage) | GUI, Chip Viewer, ECOS Agent, `ecosup`, local EDA flows |
| **macOS Apple Silicon (arm64)** | [ECOS-Studio_0.2.0-alpha.2_arm64.dmg](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_arm64.dmg) | GUI, Chip Viewer, ECOS Agent (no local EDA flows) |
| **Windows x64** | [ECOS-Studio_0.2.0-alpha.2_x64.exe](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x64.exe) | GUI, Chip Viewer, ECOS Agent (no local EDA flows) |

Local RTL-to-GDS execution and `ecosup` resource installation require Linux x86_64
with glibc 2.34 or newer. macOS and Windows packages ship the desktop GUI, native
Chip Viewer, and ECOS Agent for inspecting existing workspaces and layouts.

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
See the [installation guide](ecos/docs/user-guide.md#managing-resources).

[AppImage](https://en.wikipedia.org/wiki/AppImage) is a portable Linux application format — download a single file, make it executable, and run it without installation. ECOS Studio is a GUI application and requires a desktop environment (X11 or Wayland) to run — it cannot be launched from a headless environment.

```shell
# Download and run ECOS Studio on Linux x86_64
wget https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
chmod +x ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
./ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
```

**Note:** The AppImage uses the static FUSE 3 runtime and runs on modern distributions such as Ubuntu 24.04 without installing `libfuse2`. In environments where FUSE is unavailable (such as unprivileged containers), bypass FUSE by running `./ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage --appimage-extract-and-run`.

## Quick Start (For Developers)

```bash
# Initialize the repo and required resources first.
make setup

# Prepare ECC. If Nix is available, enter the dev shell before syncing.
cd ecc
nix develop
uv sync --no-build-isolation-package ecc-tools-bin --verbose

# Install GUI dependencies and start the desktop app.
cd ../ecos/gui
pnpm install
pnpm run dev
```

`ecc` is installed in editable mode through the uv workspace. After changing ECC
Python code or the native workspace packages, importing the package again uses
the updated sources and rebuilds editable native extensions when needed.
If Nix is not available, skip `nix develop` and run the `uv sync` command in the
normal shell.

For a local PlaceOpt installation, set `CHIPCOMPILER_ECC_PLACEOPT_ROOT` to
the portable directory containing `bin/ecc-placeopt`. See the
[release guide](ecos/docs/release.md#ecc-compatibility-and-linux-artifacts)
for the package layout and download fallback.

Release builds currently require Linux x86_64 with glibc 2.34 or newer:

```bash
make build
```

`make build` writes the release artifacts to the repository root `build/`
directory. By default this includes the Linux AppImage and deb package.

For development, validation, branch, and submodule guidelines, see
[CONTRIBUTING.md](CONTRIBUTING.md). For GUI and release build details, see
[ecos/README.md](ecos/README.md).

### GCD demo

The demo runs the bundled GCD design in `ws/gcd` with the ICS55 9T data
prepared by `make setup`. It uses ECC from `ecc/.venv/bin` or `PATH`.
Set `ECC_BIN=/absolute/path/to/ecc` to select a packaged runtime.
Start with a fresh workspace for each run.

```bash
make demo-gcd
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

## Documentation

- [ECOS Studio User Guide](ecos/docs/user-guide.md)
- [FAQ](ecos/docs/FAQ.md)
- [Release Guide](ecos/docs/release.md)
- [ECOS GUI Development](ecos/README.md)
- [ECC CLI Flow Runner](https://github.com/openecos-projects/ecc/blob/main/README.md#cli-flow-runner)
- [ECC Documentation Index](https://github.com/openecos-projects/ecc/blob/main/docs/index.md)

## Community

For any issues you'd like to discuss, feel free to join our WeChat community.
<div align="center">
  <img src="https://github.com/next-zeta/image/blob/main/new_ecos_wechat.png" alt="WeChat community">
</div>
