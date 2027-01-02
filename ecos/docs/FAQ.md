# ECOS Studio FAQ

## General

**Q: What is ECOS Studio?**

ECOS Studio is a desktop environment for project and workspace management,
RTL-to-GDS execution through ECC, native layout viewing, and Agent-assisted
workflows. The Linux packages include the Agent, Chip Viewer and `ecosup`.
Open [Resource Manager](user-guide.md#managing-resources) to install PlaceOpt
on demand, reuse compatible ECC CLI assets, choose an ICS55 9T tier and
install or import additional tools, PDKs and templates.

> [!NOTE]
> IP integration and additional tool support are still in progress. Stay tuned for updates.

**Q: Which platforms are supported?**

The GUI and Chip Viewer run natively on Linux, macOS and Windows. Local EDA workflows require Linux x86_64 with glibc >= 2.34. **Ubuntu 22.04 or later is recommended.** Other Linux distributions are not officially maintained — if you encounter issues, you may need to resolve them on your own.

**Recommended hardware:** 8 CPU cores, 32 GB RAM. If you experience performance issues on lower-spec hardware, feedback and issue reports are welcome.

**Q: Which PDKs are supported?**

The validated backend integration uses the **v2 (9T)** data from the
[ICsprout 55nm Open PDK main branch](https://github.com/openecos-projects/icsprout55-pdk).
This is the only supported ICS55 version.
Use Resource Manager to install it or **Import Local** to register an existing
local installation; imported PDK files stay in place. A PDK must pass the
workspace wizard’s eligibility checks. **Manual Config** selects technology
LEF, cell LEF, and Liberty resources; it does not make an arbitrary PDK family
supported automatically.

**Q: What RTL formats are supported?**

Verilog (`.v`), SystemVerilog (`.sv`) — only the synthesizable subset is supported. We use [yosys-slang](https://github.com/povik/yosys-slang) plugins for verilog frontend.

**Q: Is ECOS Studio free?**

Yes, ECOS Studio is open-source software. See the [LICENSE](../../LICENSE) file for details.

## Installation & Setup

**Q: How do I install ECOS Studio?**

For Linux x86_64, download the **.deb** (recommended on Debian and Ubuntu)
or portable **AppImage** from [v0.2.0-alpha.2](https://github.com/openecos-projects/ecos-studio/releases/tag/v0.2.0-alpha.2)
(or see [Releases](https://github.com/openecos-projects/ecos-studio/releases/latest)).

To download and install the Debian package, run:

```bash
wget https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_amd64.deb
sudo apt install ./ECOS-Studio_0.2.0-alpha.2_amd64.deb
```

For the portable option, download and run the AppImage.

> [AppImage](https://en.wikipedia.org/wiki/AppImage) is a portable Linux application format — download a single file, make it executable, and run it without installation. ECOS Studio is a GUI application and requires a desktop environment (X11 or Wayland) to run — it cannot be launched from a headless environment.

```bash
wget https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
chmod +x ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
./ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
```

The AppImage uses the static FUSE 3 runtime and runs directly on modern distributions (including Ubuntu 24.04) without requiring FUSE 2 (`libfuse2`). In environments where FUSE is unavailable (such as unprivileged containers), see the Troubleshooting section below.

For macOS Apple Silicon (arm64) and Windows x64, download
[ECOS-Studio_0.2.0-alpha.2_arm64.dmg](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_arm64.dmg)
or [ECOS-Studio_0.2.0-alpha.2_x64.exe](https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x64.exe)
from [v0.2.0-alpha.2](https://github.com/openecos-projects/ecos-studio/releases/tag/v0.2.0-alpha.2).
These builds provide the desktop GUI, native Chip Viewer, and ECOS Agent; local
EDA flow execution and `ecosup` require Linux x86_64.

**Q: Where does Resource Manager download components from?**

Resource Manager uses `ecosup` to download components from CNB in China and
GitHub Releases elsewhere. Both routes fall back to Cloudflare R2 at
<https://release.openecos.com> using the existing mirror ID `cn-oss`.

## Usage

See the [User Guide](user-guide.md) for detailed instructions on creating workspaces, running the RTL-to-GDS flow, and viewing results.

## Troubleshooting

**Q: AppImage fails to launch without FUSE (or with `dlopen(): error loading libfuse.so.2` on older releases)**

Current AppImage builds use the static FUSE 3 runtime and no longer require FUSE 2 (`libfuse2`). If you are running in an environment where FUSE is unavailable (such as an unprivileged Docker container), extract and run the AppImage directly:

```bash
./ECOS-Studio_*.AppImage --appimage-extract-and-run
```

If you are using an older release that still requires FUSE 2, either upgrade to the latest release or install FUSE 2 (`sudo apt install libfuse2t64` on Ubuntu 24.04; `sudo apt install libfuse2` on Ubuntu 22.04). See [#173](https://github.com/openecos-projects/ecos-studio/issues/173) for details.

**Q: AppImage fails to launch on a virtual machine (GL / GVFS / ATK errors)**

Errors such as `undefined symbol: g_task_set_static_name` or `Failed to load module: /usr/lib/x86_64-linux-gnu/gio/modules/libgvfsdbus.so`.

Run with software rendering and suppress GVFS module errors:

```bash
LIBGL_ALWAYS_SOFTWARE=1 GIO_EXTRA_MODULES="" ./ECOS-Studio_*.AppImage
```

See [#49](https://github.com/openecos-projects/ecos-studio/issues/49) for details.

**Q: PDK validation fails with "PDK root directory not found" or missing files**

The PDK directory is incomplete, empty, or no longer at its registered path.
For an ICsprout55 source checkout, follow its README to populate the required
files (`make unzip` from the PDK directory). Then use **Validate** in Resource
Manager or **Re-check PDK** in the workspace wizard. See
[#46](https://github.com/openecos-projects/ecos-studio/issues/46) for an earlier
missing-file diagnosis.

**Q: The CTS stage hangs — log file keeps growing or the flow is stuck with no progress**

The CTS engine can enter an infinite loop under certain design configurations. This has been fixed in [v0.1.0-alpha.4](https://github.com/openecos-projects/ecos-studio/releases/tag/v0.1.0-alpha.4) and later. See [#47](https://github.com/openecos-projects/ecos-studio/issues/47) for details.

**Q: Yosys synthesis step times out**

The current synthesis runner has no fixed ten-minute execution timeout. Open
**Log** on the Synthesis card and check the last tool message, available memory,
and the selected Yosys/Slang installation. If a run fails or stops making
progress, include the log and **Help → About → Copy version info** in an issue.
[#48](https://github.com/openecos-projects/ecos-studio/issues/48) describes an
older timeout issue.

**Q: How do I troubleshoot a failed PlaceOpt step?**

Open **Log** on the failed placement, CTS or routing card. If the executable
cannot start, check the installed tools in **Resource Manager**. For a
development installation, verify that `CHIPCOMPILER_ECC_PLACEOPT_ROOT`
contains an executable `bin/ecc-placeopt` and `share/ecc-placeopt/build-manifest.json`.
Check for a stale `ECC_PLACEOPT_BINARY` override. If placement reports
density overflow, open [Parameters & Recipes](user-guide.md#configuring-the-flow)
and review Core Utilization and Target Density before rerunning placement.

**Q: Can I resume a historical 21- or 22-step workspace?**

Studio opens historical 21- and 22-step workspaces read-only so you can review
saved reports and layouts. Create a new workspace under the same project
to run the 17-step PlaceOpt flow.

**Q: How do I enable Electron host diagnostic logs?**

By default, the GUI host prints warnings and errors only. Launch the AppImage
from a terminal with `ECOS_ELECTRON_LOG_LEVEL` to enable more detailed
Electron-side diagnostics:

```bash
# GUI lifecycle diagnostics
ECOS_ELECTRON_LOG_LEVEL=info ./ECOS-Studio_*.AppImage

# More detailed desktop runtime diagnostics
ECOS_ELECTRON_LOG_LEVEL=debug ./ECOS-Studio_*.AppImage
```

Available levels: `debug`, `info`, `warning` (default), `error`, `critical`.

**Q: How does the desktop app run workspace and flow actions?**

Project and workspace commands use the ECC CLI through the Electron desktop
bridge. Backend flow runs have their own ECC operation identity and persisted
workspace state. Studio observes operation updates and workspace files so runs
started in the built-in terminal also update the dashboard and Project
Management. Logs are displayed separately from the verified workspace state.

**Q: Does Update Workspace keep completed results?**

Backend **File → Update Workspace** reads the open workspace's existing values.
Closing the wizard leaves results untouched. At **Rebuild Workspace**, choose
**Backup Original** to retain the previous results as an archived workspace.
The active workspace keeps its name and path. Running its new flow is optional.
See [Updating a Workspace](user-guide.md#updating-a-workspace).

**Q: Does deleting a workspace delete its files?**

The confirmation dialog defaults to **Keep workspace data**. Accepting that
default removes the registration and keeps the directory. Clear the checkbox
to also delete an internal workspace directory. External workspace files are
always retained.
