# ECOS Studio User Guide

This guide explains how to use ECOS Studio to implement a chip from RTL to GDS.
It covers managing resources and PDKs, creating projects and workspaces,
running and inspecting the RTL-to-GDS flow from the GUI or terminal, using the
Chip Viewer, and working with the experimental frontend
(RTL verification) environment.

## Table of Contents

- [Getting Started](#getting-started)
  - [Launching ECOS Studio](#launching-ecos-studio)
  - [Home Screen](#home-screen)
  - [Application Shell](#application-shell)
  - [Menus and Shortcuts](#menus-and-shortcuts)
- [Managing Resources](#managing-resources)
  - [Command Line Tools](#command-line-tools)
  - [Resource Manager](#resource-manager)
  - [MPC Resources](#mpc-resources)
- [Backend Design](#backend-design)
  - [Backend Design Landing Page](#backend-design-landing-page)
  - [Creating a New Workspace](#creating-a-new-workspace)
  - [Creating a Workspace From a Step Output](#creating-a-workspace-from-a-step-output)
  - [Updating a Workspace](#updating-a-workspace)
- [Project Management](#project-management)
  - [Projects and Workspace List](#projects-and-workspace-list)
  - [Creating a Project](#creating-a-project)
  - [Importing Projects and Workspaces](#importing-projects-and-workspaces)
  - [Removing and Deleting](#removing-and-deleting)
  - [Project Analysis](#project-analysis)
  - [Recovery and Background Operations](#recovery-and-background-operations)
- [Workspace Overview](#workspace-overview)
  - [Navigation Sidebar](#navigation-sidebar)
  - [Workbench Layout](#workbench-layout)
  - [Home Dashboard](#home-dashboard)
  - [Project tuning](#project-tuning)
  - [Timing](#timing)
- [Running the RTL-to-GDS Flow](#running-the-rtl-to-gds-flow)
  - [Starting and Re-running](#starting-and-re-running)
  - [Monitoring Progress](#monitoring-progress)
  - [Cancelling a Flow](#cancelling-a-flow)
  - [Viewing Logs](#viewing-logs)
  - [Advisory Checks](#advisory-checks)
  - [Using ECC in the Terminal](#using-ecc-in-the-terminal)
- [Inspecting Flow Steps](#inspecting-flow-steps)
  - [Step metrics](#step-metrics)
  - [Checklist Details](#checklist-details)
  - [Reports](#reports)
  - [Reading layout metrics](#reading-layout-metrics)
  - [Layout](#layout)
- [Configuring the Flow](#configuring-the-flow)
- [Chip Viewer](#chip-viewer)
  - [Opening the Chip Viewer](#opening-the-chip-viewer)
  - [Layout Replay](#layout-replay)
  - [EMIR IR Drop Heatmap](#emir-ir-drop-heatmap)
  - [Canvas Navigation](#canvas-navigation)
  - [Sidebar Panels](#sidebar-panels)
  - [Analysis Tabs](#analysis-tabs)
  - [Macro Placement Editing](#macro-placement-editing)
  - [Keyboard Shortcuts](#keyboard-shortcuts)
- [ECC MCP (External Coding Agents)](#ecc-mcp-external-coding-agents)
- [Frontend Design (Experimental)](#frontend-design-experimental)
  - [Frontend Landing Page](#frontend-landing-page)
  - [Frontend Workspace Wizard](#frontend-workspace-wizard)
  - [Frontend Workspace Layout](#frontend-workspace-layout)
  - [Step QoR](#step-qor)
  - [Prepare](#prepare)
  - [RTL Review](#rtl-review)
  - [Elaboration (Elab)](#elaboration-elab)
  - [Lint](#lint)
  - [Simulation (Sim)](#simulation-sim)
  - [Cases and Waveforms](#cases-and-waveforms)
  - [Source Editor](#source-editor)
  - [Waveform Viewer](#waveform-viewer)
- [Global UI](#global-ui)
  - [Notifications](#notifications)
  - [Background Tasks](#background-tasks)
  - [Closing Studio](#closing-studio)
  - [Terminal Panel](#terminal-panel)
  - [Theme, Zoom, and About](#theme-zoom-and-about)
  - [Exporting Results](#exporting-results)
- [Troubleshooting](#troubleshooting)
- [Next Steps](#next-steps)

---

## Getting Started

### Launching ECOS Studio

**Linux Alpha packages**

For Debian or Ubuntu, download the amd64 `.deb` from
[v0.2.0-alpha.2](https://github.com/openecos-projects/ecos-studio/releases/tag/v0.2.0-alpha.2)
(or see [Releases](https://github.com/openecos-projects/ecos-studio/releases/latest)).

```bash
wget https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_amd64.deb
sudo apt install ./ECOS-Studio_0.2.0-alpha.2_amd64.deb
```

After installation, open ECOS Studio from the desktop menu.

**Portable AppImage**

Download the [AppImage](https://en.wikipedia.org/wiki/AppImage) from
[v0.2.0-alpha.2](https://github.com/openecos-projects/ecos-studio/releases/tag/v0.2.0-alpha.2)
(or see [Releases](https://github.com/openecos-projects/ecos-studio/releases/latest)).
Use a Linux x86_64 desktop with glibc 2.34 or newer and X11 or Wayland.

```bash
wget https://github.com/openecos-projects/ecos-studio/releases/download/v0.2.0-alpha.2/ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
chmod +x ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
./ECOS-Studio_0.2.0-alpha.2_x86_64.AppImage
```

The dashboard and workbench screenshots below show the Studio redesign.
Earlier AppImages may have different navigation and workspace setup screens.

For source development, including the optional Nix development shell, follow
the [development instructions](https://github.com/openecos-projects/ecos-studio/blob/main/ecos/README.md#development).
Use either Linux package described above.

### Home Screen

The **Design Dashboard** opens at launch. Choose **New Backend Workspace** to
start an RTL-to-GDS design, or **Open / Import Project** to open the Project
Hub. On a fresh installation, **Frontend RTL Design** opens the experimental
verification environment.

![Home screen with design tools, resources, and Project Management](asset/home-light.png)

Once you have workspace history, the dashboard offers a workspace to resume,
recent projects, and activity that needs attention. Open a running workspace
to follow the flow, or jump to logs or analysis when those actions appear.
The footer shows environment readiness and the host CLI installation status.

### Application Shell

- **Activity rail** (left) — switch between **Design Dashboard**, **Projects**,
  **Active Workspace**, **Resources & PDK**, and **MPC Templates**. Use the
  lower buttons for **Environment Doctor**, **Keyboard Shortcuts**, and
  **Local Storage & Cleanup**.
- **Top bar** — use the menus, the search icon for the **Command Palette**,
  the **EDA Copilot** button where available, background tasks, notifications,
  and **Appearance**.
- **Help → User Guide** opens this guide alongside your work. Drag the guide's
  right edge to resize it. Studio remembers the width.
- **Status bar** — view the version, open active jobs or a parameter sweep
  when shown, toggle the terminal, and switch between English and Chinese.

### Menus and Shortcuts

The application menu lives in the top-left of the top bar. Click a menu to open
it; while a menu is open, hovering another menu name switches to it. Press
`Esc` or click outside to close.

- **File**
  - **New Window** (`Ctrl+Shift+N`) — open a new application window.
  - **New Workspace** (`Ctrl+N`) — open the workspace creation wizard.
  - **Open Workspace** (`Ctrl+O`) — pick a directory and open that workspace.
  - **Update Workspace** — reopen the creation wizard with the open workspace's settings. See
    [Updating a Workspace](#updating-a-workspace). Disabled while a flow is running.
  - **Export Signoff Package** _(backend workspaces)_ — review and export
    the sign-off package. Disabled while a flow is running.
  - **Export Design Summary** _(backend workspaces)_ — export a design summary report.
- **View**
  - **DEF Layout** _(backend workspaces)_ — [open a standalone DEF file in Chip Viewer](#opening-the-chip-viewer).
  - **GDS Layout** _(backend workspaces)_ — open the Harden GDS output or
    choose a GDS or OASIS file to view in KLayout.
  - **Zoom In** (`Ctrl++`) / **Zoom Out** (`Ctrl+-`) / **Reset Zoom**
    (`Ctrl+0`) — scale the whole UI between 80% and 140%. The setting persists
    across launches.
- **Help**
  - **User Guide** — open the guide inside Studio.
  - **About** — show version information for all components, with a **Copy
    version info** button for pasting into bug reports.

In a backend workspace, press `Ctrl+K` and choose
[Step Configuration](#configuring-the-flow) to edit flow parameters.

Global shortcuts on Linux:

| Shortcut                       | Action                                        |
| ------------------------------ | --------------------------------------------- |
| `Ctrl+K`                       | Search commands and recent workspaces         |
| `?`                            | Show keyboard shortcuts                       |
| `Ctrl+N`                       | New Workspace (open wizard)                   |
| `Ctrl+Shift+N`                 | New Window                                    |
| `Ctrl+O`                       | Open Workspace                                |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | UI zoom in / out / reset                      |
| `Esc`                          | Close menus, dialogs, popovers, notifications |
| `Enter`                        | Confirm the default action in dialogs         |

---

## Managing Resources

### Command Line Tools

Linux x86_64 packages include `ecosup`. For development builds, install
a trusted `ecosup` with JSON protocol v1 in `~/.local/bin` or on PATH.
Set `ECOSUP_BIN` to an absolute executable path to override discovery.
In **Resource Manager**, choose the installation
profile for ICS55 9T (`ics55-v2`), click **Preview**, check the destination,
download, reuse and peak space, then click **Install**. Allow 15 GB for a
cold full installation. The sizes below cover the PDK downloads only.

| Selection | Approximate size | Timing coverage |
|---|---:|---|
| standard (default) | 195 MB | Five 1.2 V STA corners across HVT, LVT and SVT |
| lite | 126 MB | SS, TT and FF core corners |
| full | 578 MB | All 16 NLDM corners, including lower voltages |
| CCS supplement | Varies | Current source models on top of any NLDM tier |

Choose **+ extra** for extended NLDM or **+ CCS** for current source models.
When ECC reports a missing corner, click **Download missing corners** and
retry the operation. Lite uses the standard supplement for WCL and ML.
Studio supports only the mainline ICS55 v2 (9T) layout. The root `VERSION`
file identifies it as `ics55-v2`. Local trees without a marker must have
the 9T standard-cell layout and pass ECC verification. For the default 13
STA scenarios, select **standard** or **full**. If a project points to an
incompatible installation, select a verified 9T installation in project
settings and create a fresh workspace before running the flow.

The download selector maps Auto, CNB and GitHub to `ecosup --mirror auto`,
`--mirror cn` and `--mirror global`, respectively. The China route uses CNB
and the global route uses GitHub Releases. Both fall back to Cloudflare R2
at <https://release.openecos.com>. The mirror ID remains `cn-oss`, so clients
need no changes.

For preloaded machines use `ecosup --offline install
--profile studio --version v<compatible-ecc-version>`. Use **Verify integrity**
for a full check. A failed signature or self-check prevents activation.

Studio uses its own Alpha profile. The CLI can independently track Alpha
(`stable` alias) or Nightly. Both reuse verified objects, trees and PDK views
under `$XDG_DATA_HOME/ecos` (default `~/.local/share/ecos`) or `$ECOS_HOME/data`.
Studio looks for compatible CLI installations at startup. Legacy
`~/.config/ecc/ecc-receipt.json` is only a hint. Studio checks the versioned
binary and leaves its directory in place. Running jobs keep their starting
snapshot. The external terminal command is `~/.local/bin/ecos-ecc`.

The Linux AppImage and `.deb` exclude `ecc-placeopt` because it links GPLv3
`cpu-opensta` (ADR-05). Resource Manager uses `ecosup` to install
`tool:ecc-placeopt` on demand. The first installation needs a network
connection unless a compatible verified copy is already available locally.
The GUI and `ecos-ecc` share the installed runtime, which remains available
after the AppImage unmounts.

Without `ecosup`, **Command line tools** installs the embedded ECC bundle or
downloads it from the resource registry. Studio checks the pinned commit, CLI
protocol 2 and ICS55 9T profiles before activation. If the check fails, use a
compatible Studio release or set [a verified external ECC](../gui/README.md#external-ecc-runtime)
with `ECOS_ECC_BIN_DIR`. Studio keeps external installations read-only.

The resource registry can contain several ICS55 releases. Only mainline v2
packages are eligible for use. Studio checks the extracted files with
`ecc pdk verify` before installation. If an ECC tool in **Resources & PDK**
is marked invalid after an upgrade, reinstall it or import a verified copy
again. Studio keeps unverified tools out of the runtime search path.

### Resource Manager

Choose **Resources & PDK** on the activity rail. It manages frontend resources, EDA tools, compiler toolchains, PDKs,
and MPC projects.

**Layout:**

- **Close button** (top-left `×`) — return to the home screen.
- **Left navigation** — categories: _All Resources_, _Frontend Flow_, _EDA
  Tools_, _PDKs_, _MPC_, _Installed_, each with a count badge. Selecting
  _Frontend Flow_ also shows a readiness bar (per stage: Review / Elab / Lint /
  Sim / Wave).
- **Need help?** card — links to the user guide.
- **Toolbar** — search box (matches name, description, version, dependencies),
  status tabs _All / Available / Installed / Updates_, and a **Refresh**
  button.

**Resource cards** show an icon, name, description, flow tags, dependency tags
("Installs n required: …"), version, size, and a status pill. Available card
actions depend on the resource and its state:

- **Import Local** — point at a local directory to register a locally built
  tool, or **link a PDK** (files stay in place; the PDK is registered by
  reference).
- **Install** / **Update** / **Replace** (swap a local tool for the managed
  build without deleting the original directory).
- **Cancel** — abort an in-progress installation.
- **Retry** — retry after an error (download failed, verification failed,
  post-install failed, …).
- **Validate** _(PDKs)_ — re-verify PDK integrity.
- **Uninstall / Remove** — uninstalling asks for confirmation because it cannot
  be undone; _Remove reference_ only unlinks a PDK without touching its files.

For a new installation, use a quick setup suite to select related resources.
The toolbar lets you choose the download source. Use **Environment Doctor**
to check required tools and see which components need attention. Open a
workspace to include its PDK in the check. **Local Storage & Cleanup** shows
usage by project and managed resource and links back to Project Hub to review
workspace cleanup candidates.

Use **Install** on a resource card to install it and its required dependencies.
The dependency tags show which additional resources that action will install.

ECC readiness alone does not mean every external EDA tool is available. For
the default full backend flow, install or import Yosys/OSS CAD Suite and the
configured LEC engine (normally Kepler Formal), together with an eligible PDK.
A shorter flow range may require fewer tools. KLayout GUI is needed only when
using `ecc gdsview`.

![Resource Manager lists tools and their installation state](asset/resource-manager.png)

![The PDK category shows a registered local ICS55 installation](asset/resource-pdks.png)

### MPC Resources

Choose **MPC Templates** on the activity rail.

- **Manage** jumps to Resource Manager; **Refresh** reloads the list.
- **Left** — installed MPC resources (name + version); click to select.
- **Right** — details for the selected package: version, an _Update available_
  badge when applicable, a **Design** dropdown when the spec contains multiple
  designs, and a template preview showing design information (name, directory,
  DBU, IO pin count), die/core geometry, other resources, I/O metadata, and an
  I/O pins table.
- Empty state links directly to Resource Manager.

---

## Backend Design

### Backend Design Landing Page

Search for **Backend Design** in the Command Palette to open the ECC landing page. It offers:

- **Back to ECOS** — return to the home screen.
- **Open Workspace** — pick a directory; the workspace is registered in the
  project-management context and opened.
- **New Workspace** — open the creation wizard (see below).
- **Recent Workspaces** — cards for your most recent workspaces with the PDK
  badge, a status badge (Success / Completed with warnings / Failed / Running /
  In Progress / Not Started), completed step count ("x/y steps"), path, and a
  relative timestamp (Today / Yesterday / N days ago). Workspaces whose state
  cannot be verified show a stale (_Stale · last verified_) badge in amber.
  Hover a card to reveal **×** (remove from the list — files are not deleted)
  and click the card to reopen it. Unrecognized workspaces are greyed out and
  cannot be opened. When there are more than three entries, **View All (N) /
  Collapse** toggles between the short and full list. This list is how you
  _resume where you left off_.

### Creating a New Workspace

Choose **New Backend Workspace** on the dashboard, or select a backend project
in **Project Hub** and click **New Workspace** to reuse its project settings.

1. **Project & RTL** — select an existing project or create one under a parent
   directory. Name the workspace and check the path preview. For synthesis,
   reuse the project RTL, import files or a filelist, or drop source files into
   the import area. When creating a project, **Use Template** can populate a
   GCD, UART, or ALU/register-file starter design. An optional MPC template wraps the imported design.
   For a post-synthesis starting stage the page is called **Project & Inputs**.
2. **Design & PDK** — review the design name, top module, clock port, target
   frequency (MHz), fanout, and die sizing. Select an eligible PDK. Use its
   default configuration or select the technology LEF, cell LEFs, and Liberty
   files under advanced PDK settings. Review the design files for the selected
   starting stage. Synthesis uses RTL, preFloorplan needs a netlist, and later
   entry points also need a DEF. Add a timing constraint file if applicable.
3. **Flow & Create** — select **Full RTL-to-GDS**, **Quick Prototype** (through
   routing), or **Custom Step Range**. Review the start and end steps and any
   skipped or reused stages. Choose when to save [geometry snapshots](#layout-replay),
   whether to capture Replay, and whether to visualize clock trees for post-floorplan,
   CTS or filler. Individual steps offer manual macro placement and STA parallel
   corners. Review the creation checks, then click **Create Workspace**.

![Backend workspace wizard showing project selection and the three setup steps](asset/backend-wizard.png)

Studio registers the new workspace in the project. Open it to inspect the
configuration or start a run.

### Creating a Workspace From a Step Output

Project Management can fork a new workspace from an existing workspace's step
output (see [Create from output](#projects-and-workspace-list)). In that case
the wizard is prefilled:

- A **Created from** card on the left shows the source project, workspace, and
  step.
- **Flow & Create** starts at the next runnable step; earlier steps are shown as
  reused and cannot be selected, and the start step is pinned to that next
  runnable step.
- **Design & PDK** reuses the source: DEF comes from the selected step output;
  Verilog and SDC default to the source workspace configuration.
- The PDK and design settings default to the source workspace's
  selection and parameters.

Creation uses `ecc workspace derive SOURCE TARGET --from NEXT_STEP --to END_STEP`, followed by
`ecc param apply --workspace TARGET --set KEY=VALUE ...` for the selected parameters.
ECC copies the selected output into the target's `origin/` inputs and generates
`home/flow.json` with only the selected inclusive start/end range. The new steps
start as unstarted, and the target is registered with its own identity and range.

### Updating a Workspace

For a backend ECC workspace, **File → Update Workspace** opens the same wizard
as **New Workspace**, filled with the current workspace's inputs and parameters.
The workspace name and directory stay fixed. Under **Design & PDK**, leave the timing
input unchanged to keep the saved constraints, or import a replacement ECC template.
To change individual step parameters without rebuilding the workspace, use
[Parameters & Recipes](#configuring-the-flow) instead.

At **Rebuild Workspace**, choose whether to archive the previous results. The rebuilt
workspace starts with no completed steps. Choose **Run flow** to start immediately
or **Not now** to inspect the updated workspace first. Rebuilding does not update
the defaults used to create other workspaces.

For a frontend workspace, **File → Update Workspace** re-opens the workspace
wizard. Before replacing it you choose how to treat the existing data:

- **Cancel** — abort.
- **Do Not Backup** — replace directly.
- **Backup Original** — keep a full backup in Project Management before the
  update replaces flow state, results, artifacts, logs, and user files.

Frontend update is also disabled while a flow is running.

---

## Project Management

Choose **Projects** on the activity rail or **Open / Import Project** on the
dashboard to open **Project Hub**. Select a project on the left. Its workspaces
and project tabs appear on the right. Switching to the Hub while a backend
flow is running lets you manage another project and keep the run in progress.

![Project Hub showing the selected GCD project and its workspace](asset/project-management.png)

### Projects and Workspace List

Use the project list to search, import a directory containing `project.json`,
or create a project. The project menu offers **Check project** for backend
projects and **Remove project** to unregister one. Use the selected project's
header to create or import a workspace.

On **Overview**, select a workspace row to inspect it or use **Open** to enter
it. Rows show progress and the current step when available. Open a backend
workspace's **⋯** menu to act on that workspace directly:

- **Execution** offers run or restart, resume, and **Run Range / Step…**.
  Choose a range or one step, check the command preview, and confirm. **Stop
  Flow** is available for a cancellable managed run.
- **Branch & Compare** includes **Fork Workspace…**. To start at the step
  after a saved result, choose **Create from output**, select an eligible
  output, and continue into the prefilled wizard.
- **Maintenance & Signoff** includes configuration refresh, flow reset,
  signoff export and archiving. **Reset Flow** clears flow state. Read the
  confirmation and check the workspace ID before proceeding.

### Creating a Project

The **New project** dialog asks for:

- **Project Name** and **Design Name**.
- **Project Type** — Backend or Frontend. The workspace wizard follows the
  selected project type.
- **Project Storage Location** — read-only field; click it or **Browse** to
  choose a directory.
- **Managed MPC** — click the selector to open **Select Managed MPC**. The dialog
  lists installed templates, shows the selected template's design, geometry,
  resources, and I/O pins, and provides an **MPC Design** selector when the
  template contains multiple designs. Choose **Use template** to bind it, or
  **Clear** beside the selector to return to **No MPC selected**. This field
  applies to backend projects.
- **Import RTL** — required for every backend project, including projects with
  a managed MPC. Select RTL files or a filelist; `ecc rtl import` copies them
  into the project's `rtl/` directory, and the MPC wraps that design in its
  frame template.

![Select Managed MPC previews the template design, resources, and I/O pins](asset/managed-mpc-dialog.png)

The dialog previews the manifest path (`<location>/project.json`) and validates
the inputs inline (missing directory, unloaded MPC spec, …). **Create** writes
the backend project's `ecc.toml` and `project.json`, imports its RTL, and
registers the project. Creating a project does not run its flow; use the
project header's **New Workspace** action to create a workspace next.

![New Project selects Backend or Frontend and imports backend RTL](asset/new-project-dialog.png)

### Importing Projects and Workspaces

- **Import project** (toolbar) — register an existing project directory.
- **Import workspace** (selected project header) — register a workspace directory into
  a project.

### Removing and Deleting

- **Remove project** — unregister from the list; nothing is deleted from disk.
- **Delete workspace** — opens a confirmation dialog with **Keep workspace
  data** checked by default. Confirming this default removes its registration
  from `project.json` and leaves the directory on disk. Clear the checkbox to
  also permanently delete a workspace directory inside the project.
- External workspace directories always retain their data; the dialog removes
  their registration only.

### Project Analysis

Backend projects have four tabs:

- **Overview** shows the workspace list, branch relationships, and QoR score
  trend. Select a workspace in the list or chart. When enough measurements
  are available, the radar chart compares it with the QoR baseline.
- **Sources** opens the project's design files. Follow HDL diagnostics to the
  relevant line or edit timing constraints. When Studio detects changed
  sources, review the diff and create a verification branch to test them.
- **Spec & Config** shows the PDK, top module, clock, frequency, readiness
  checks, and any PDK and database overrides from `ecc.toml`. Use **Design
  Spec** to set targets and compare them with the selected workspace's measurements.
- **Compare & history** lets you choose the **Current workspace** and a
  **Baseline**, or leave the baseline on **Automatic**. Compare measured
  changes in power, performance and area (PPA), then review runtime and
  memory history. Choose **Refresh** if the workspace has changed.

To investigate a result, select a workspace on **Overview** and choose
[Project tuning](#project-tuning) in the project header. Frontend projects
have **Overview**, **Sources**, and **Spec & Config**, without the backend QoR
charts or comparison tab.

### Recovery and Background Operations

Studio checks the structure of a backend project when you select it. To
repeat the check, choose **Check project** from the project menu. If Studio
reports issues above the project header, choose **Inspect & Repair**. Review
the affected workspaces in **Project structure** before running a command:

- **Run `ecc project doctor --fix`** removes registrations for missing
  directories and registers unregistered workspace directories. It does not
  restore missing files.
- **Run `ecc project reconcile`** recovers an interrupted workspace refresh.
- For `invalid-workspace`, restore the workspace files manually, then run
  **Check project** again. There is no automatic repair for this finding.

Studio offers only the commands that apply to the findings. After a repair,
review **Repair result** and check for remaining issues.

On **Overview**, select a workspace to inspect its background operation.
Use **Cancel** when allowed or **Retry Snapshot** if the final snapshot save
failed. Open [Background Tasks](#background-tasks) to check other workspaces.

---

## Workspace Overview

Open a backend workspace to land on its dashboard. The Flow diagram is the
main place to run steps and inspect their results.

### Navigation Sidebar

The global rail's **Projects** button returns to Project Hub. **Active
Workspace** takes you back to the open design. Inside a backend workspace,
use the tabs below the command header to move between flow, logs, analysis,
parameters, iterations and signoff.

### Workbench Layout

The header identifies the workspace and its PDK. With multiple workspaces in
the project, use the selector to switch between them. Click the frequency
badge to inspect the configured target and the primary clock constraint. If
the timing file defines the primary clock period, open the SDC in **Sources**
to inspect the effective constraint. Open **Spec & Notes** to compare project
targets with measured results where available.

### Home Dashboard

![Backend workspace with its six tabs and the four-stage Flow DAG](asset/backend-workbench.png)

| Workspace tab | What to do there |
| --- | --- |
| **Flow DAG** | Follow the four-stage flow diagram. Select a step card to open its inspector. Running cards show elapsed time and available progress or memory readings. Open a saved layout from the inspector. |
| **Live Logs** | Follow the run across tools, filter by step or search across steps, and compare against baseline logs when available. Follow a recognized source location into the editor. |
| **Engineering Analysis** | Open QoR, timing, DRC, LVS, antenna, RCX/power/EMIR, checklists, or step and database trends. In **QoR Overview**, compare the current workspace with the baseline. QoR v4 can show an **Interim (unverified)** score while final evidence is incomplete. Check the signoff gates before using a result for delivery. |
| **Parameters & Recipes** | Inspect step parameters, review a PPA recipe’s proposed values and earliest affected steps, then choose **Fill Draft**, **Fork Experiment**, or **A/B Sweep** when available. |
| **Iterations** | Inspect run history, open an earlier run's logs, and apply or fork from an available parameter snapshot. |
| **Signoff** | Inspect the gates, open their underlying analyses, and review the delivery package before exporting it. |

The graph groups steps into **Synthesis & Floorplan**, **Placement & Clock**,
**Optimization & Routing**, and **Verification & Signoff**. Use its zoom and
fit controls to follow the connections to Harden and the signoff review.

A stale-result notice identifies evidence produced with an earlier
configuration. Rerun the affected steps before using it for signoff.

### Project tuning

Select a backend workspace and open **Project tuning** from the project page
or **Engineering Analysis → Project tuning** from the workspace. QoR remains
the source of scores and quality assessments. Its diagnostic clues describe
what to investigate. Use Project tuning to decide which experiment to try.

1. Choose objectives and constraints. Compare the current results with an
   earlier workspace in this project. Review any missing evidence or blockers
   before interpreting a change in power, performance or area.
2. Check the source of a candidate and any conflicting observations. A recorded
   QoR hint or a default value alone does not select a candidate.
3. Preview a parameter change to see the first affected step and the estimated
   runtime and peak memory. Check the sample counts and missing steps. A single
   run gives a reference value, and a partial estimate leaves out missing data.

The preview leaves saved parameters and flow results unchanged. Use the
existing workspace controls when you decide to run an experiment. Return to
QoR and the signoff checklist to assess its measured result.

### Timing

Open **Engineering Analysis → Timing** to inspect the current workspace’s STA
results by corner and path group.

- **Overview / Summary** — separate worst setup/hold WNS and TNS KPIs (also
  present in the compact Synthesis/STA summaries), with each metric's own
  worst corner; the minimum available frequency across
  corners, and a per-corner WNS/TNS/NVP table. Times are in ns; frequency is in
  MHz. NVP is the number of violating paths. Missing corner data stays visible
  and cannot be interpreted as a passing result. A path-group selector and
  negative-first sorting help focus the overview.
  Red cells trace the Worst row back to its source corner values, including
  ties; this provenance marker is not itself a violation indicator. NVP is a
  total across corners, so its non-zero contributors are highlighted instead
  of inventing a single worst corner.
- **WNS / TNS by Corner** — switches the same chart between worst slack and
  total negative slack. Both modes show setup and hold series in ns, with a
  zero reference line; unavailable values are gaps, not zero-valued passes.
  Expand the chart when needed. The corner table scrolls with pinned column
  headers and a Worst row so path selection remains easy to reach.
- **Timing paths · corner** — selects the corner to inspect, initially the
  worst setup corner. Setup and hold paths are sorted by lowest slack first.
  Each compact path row shows slack, endpoints, path group, and stage count;
  expand it for a delay waterfall and a scrollable pin/cell/delay/arrival table.
  All exported paths for the selected corner are available, including paths
  with positive slack; Run Information states the tool's export limit and the
  setup/hold path counts.
- **View full timing issues with stages** — separately loads the analysis
  issue list. An empty issue list does not imply an empty timing-path export.
  Zero issues, missing paths, and artifact errors have distinct messages.
- **Reload timing** refreshes corner summaries, paths, and issues. Rerunning
  or updating the workspace refreshes these results automatically. Missing
  or changed artifacts remain unavailable until current results can be read.

When CTS tree data is available, use the clock topology panel to locate a clock in Chip Viewer.

---

## Running the RTL-to-GDS Flow

New workspaces use the 17-step `rtl2gds` flow by default. The table uses
the step names stored in `home/flow.json` and accepted by the ECC CLI.

| Steps | Saved order |
| --- | --- |
| 1–4 | `synthesis` → `pre_floorplan` → `macro_placement` → `post_floorplan` |
| 5–7 | `placement` → `cts` → `routing` |
| 8–12 | `filler` → `lvs` → `drc` → `antenna_check` → `post_route_lec` |
| 13–17 | `rcx` → `sta` → `power_analysis` → `emir` → `harden` |

PlaceOpt runs placement, clock tree synthesis (CTS) and routing. Inspect
their results in `placement_placeopt`, `cts_placeopt` and `routing_placeopt`.
Sizing, legalization and timing optimization run within these steps.
The dashboard shows independent post-route checks as branches that converge
on Harden. ECC can run these checks in parallel.

Studio opens historical 21- and 22-step workspaces **read-only**. You can inspect
their saved steps, reports and layouts. Create a new workspace to run the
17-step flow. The following run controls apply to current workspaces.

### Starting and Re-running

- Click **Run Full Flow** in the workspace header, or **Resume** to continue
  an unfinished flow. Choose **More → Run Range** to set the start and end.
  **More → Preflight Check** lets you inspect readiness before execution.
- To run one step, click its card in **Flow DAG**, open **Step actions** (⋯)
  in the inspector, and choose **Run Step (--only)**. The same menu offers
  **Run From Here (--from)**, **Run To Here (--to)** and **Force Rerun
  (--force)**. Rerunning can invalidate downstream results.
- Watch the running banner for progress. Use **Logs** to follow output or
  **Stop** when cancellation is available. Wait for layout edits to finish
  saving before rerunning a step.

Separate workspaces can run concurrently, including workspaces within one
project. Use **Background Tasks** to track them. Each flow uses its own
workspace state; avoid starting a second run against the same workspace and
allow enough RAM and CPU for overlapping native tools.

### Monitoring Progress

Execution state and checklist state answer different questions:

| Display                     | Meaning                                                                    |
| --------------------------- | -------------------------------------------------------------------------- |
| Execution icon / card color | Whether the step is pending, running, succeeded, failed, or skipped        |
| Checklist label             | Whether its evidence is passed, blocked, warning, or unavailable           |
| Signoff summary             | Whether the required verification and delivery checks are ready for review |

For example, EMIR can have a red execution icon and a yellow checklist warning
because it failed as a nonblocking advisory check. Antenna Check can execute
successfully and still require coverage review.

The dashboard, **Background Tasks**, and visible workspace rows in **Project
Hub** follow the current execution. You can return to Project Management
without stopping the flow. CLI runs against that workspace also update these
surfaces; you do not need to reopen the workspace to see progress.

### Cancelling a Flow

There is no pause. To stop a running flow, open **Background Tasks** in the top
bar, find the workspace task, and click **Cancel Flow**. The runtime stops at
its supported cancellation boundary. Cancelling one workspace does not cancel
other workspaces' flows. Backend ECC flows run independently of the Studio
window; closing Studio does not cancel them. Cancel explicitly and wait for the
terminal state when you want execution to stop.

### Viewing Logs

Select the card in **Flow DAG** to see its **Log** tab. Filter the preview by
keyword or errors, or copy the displayed lines. For the complete run, open
**Live Logs** and select a step or **All / Live Stream**. Use cross-step search
to find which step first reported an error. A baseline log comparison is
available when the project has a baseline with logs.

### Advisory Checks

**Antenna Check** and **EMIR** are advisory. Their failures retain the real
execution status and appear as checklist warnings, while later steps such as
Harden may still complete. Review their logs and coverage before treating the
results as verified.

- **Antenna Check** reports antenna violations without repairing them. Some
  PDK inputs lack antenna rules or gate-area annotations. A successful
  invocation can therefore leave the design without antenna-check coverage.
- **EMIR** needs a real process technology file. The default
  `emir.technology_file_path` is empty; without it, EMIR reports `Incomplete`.
  Set it under **Parameters & Recipes → EMIR** in the workspace, or use:

  ```bash
  ecc param set emir.technology_file_path /absolute/path/process.tech \
    --project /path/to/project --workspace ws_0001
  ecc run --project /path/to/project --workspace ws_0001 --only emir --force
  ```

Changing a workspace parameter invalidates the owning step and its suffix.
Running only EMIR leaves later steps to be rerun separately; continue the flow
with `ecc run --project /path/to/project --workspace ws_0001` when needed.

ECC's `test/fixtures/emir/ics55_synthetic.tech` is synthetic data for CI and E2E
execution tests. Normal projects do not select it automatically, and its
numerical results are not foundry signoff evidence.

### Using ECC in the Terminal

Open **Terminal** from the status bar. The built-in shell provides `ecc` with
Studio's tool environment. In a separate host shell, the installed shim is
named `ecos-ecc`; substitute it for `ecc` in these examples.

This example creates a backend GCD project and workspace. Replace the RTL,
PDK, and process technology paths with your own inputs. If you do not have an
EMIR technology file, omit that parameter command and expect the advisory
warning described above.

```bash
ecc init /path/to/gcd-project --project-name gcd --design-name gcd
cd /path/to/gcd-project
ecc rtl import --verilog /path/to/gcd.v
ecc pdk set-root /path/to/icsprout55-pdk
ecc project set design.top gcd
ecc project set design.clock_port clk
ecc param set design.frequency_mhz 100
ecc param set floorplan.core_util 0.6
ecc param set placement:place.target_density 0.2
# Configure this before creating the workspace if you will run EMIR.
ecc param set emir.technology_file_path /path/to/process.tech
ecc workspace create ws_0001
```

The `placement:` prefix scopes density to the placement step. If the timing
input defines a primary clock, its period determines the effective frequency.
Check the MHz badge in the workspace header to inspect the constraint.

In Studio, choose **Projects → Import**, select the project directory, and open
`ws_0001`. Keep the dashboard visible and start its flow from the terminal:

```bash
ecc run --project /path/to/gcd-project --workspace ws_0001
```

The diagram and Run control reflect the CLI run. The project manager's visible
workspace row follows the current step and final outcome. Workspace creation
and flow execution are separate operations; `ecc workspace create` does not
start the flow.

For an existing workspace, use explicit selectors to avoid running against a
different project or workspace:

```bash
# Inspect current state.
ecc status --project /path/to/gcd-project --workspace ws_0001
# Continue from the first unfinished step.
ecc run --project /path/to/gcd-project --workspace ws_0001 --resume
# Rerun exactly one step, even if it previously succeeded.
ecc run --project /path/to/gcd-project --workspace ws_0001 --only routing --force
```

A project-level `ecc param set` supplies defaults for future workspaces. Add
`--workspace ws_0001` to edit an existing workspace. ECC stores its parameters
in `home/params.toml` and derives `config/*.json` from them. Direct edits to
generated configuration can be replaced by refresh or rerun.

`--no-wait` makes commands fail promptly when a required mutation lock is busy;
it does not detach the flow or launch a background job. For concurrency, open
another terminal session and run a different workspace.

---

## Inspecting Flow Steps

Select a **Flow DAG** card to open its inspector alongside the diagram. Use
the previous and next arrows to inspect adjacent steps. **Step actions** (⋯)
contains execution, configuration and eligible fork, comparison and viewer
actions.

![Synthesis inspector with the Step actions menu open](asset/step-actions.png)

### Step metrics

Open **Metrics** in the inspector. The first group focuses on the selected
step. For example, STA starts with frequency and setup and hold timing.
Expand **Area & design size** for utilization, occupancy and cell counts.
Run resources appear last. The badge counts visible measurements, with equivalent names
for the same measurement counted once.

Use **Expand all** or search by metric name, group or corner. Tables such
as clock results for CTS and corner coverage for STA follow their group.
Each table shows the number of matching rows and the reported total.
Search covers up to 32 preview rows per table. A stale label identifies
the previous revision if the step needs a rerun.

### Checklist Details

Open **Checklist** in the inspector and expand a finding to read its evidence.
Use **Engineering Analysis → Checklist** for findings across the workspace.

### Reports

Open **Reports** in the inspector and select a file to preview its text. Check
the displayed path and truncation notice when inspecting a large report.

### Reading layout metrics

In **Engineering Analysis → Physical & Routing**, compare five percentages from the same saved step.

| Metric | Calculation |
| --- | --- |
| Core utilization | Functional standard cells and macros divided by core area |
| Die utilization | The same design area divided by die outline area |
| Effective cell density | Functional standard cells divided by usable placement row area |
| Core physical occupancy | Area covered by placed instances inside the core divided by core area |
| Die physical occupancy | Area covered by placed instances inside the die divided by die area |

Utilization and density include unplaced demand and can exceed 100%. They exclude
I/O pads and physical-only cells. The core follows the core bounds clipped to
the rectilinear die outline. Without rows, iDB can use the die as the core.

Usable area counts row sites once and excludes hard placement blockages, macros
with their hard halos, and fixed physical-only cells other than removable core
spacers. Soft and partial blockages
do not reduce this area. Density is unavailable without usable rows or if a macro
has no placement. Occupancy counts overlapping footprints once and includes I/O
pads, fillers and other placed physical cells. It excludes halos and blockages.

An em dash indicates unavailable data, including missing metrics in older runs.
Regenerate the step to recalculate historical results. ECC stores these values
as ratios. Density and occupancy track trends and do not affect the QoR score.

Select **Filler** to inspect the area snapshot after filling. Wire and routing
statistics keep their original source. The separate step dashboard opens the same
measurement list from **Quality of Results → QoR details**. The step results are
trend indicators and do not change existing gates or weights.

- In historical workspaces, **Legalization** reports uncovered cell area
  outside rows, overlaps and blocked cell area within the core.
  These area checks cannot prove site or
  orientation legality. Displacement uses matched movable instances with
  coordinates in both DEF files. The 95th percentile uses the nearest rank.
- **Filler** shows the last iMJ insertion before antenna repair. Remaining
  sites include gaps shorter than the smallest available filler. **Inserted
  fillers (iMJ)** counts instances added by the tool. **Placed core spacers**
  counts instances that iDB classifies as spacers after the step, and **Core
  spacer union area** counts their combined footprint within the core once.
  Some libraries declare power-only cells as plain `CORE`. In those libraries
  iMJ can fill every remaining site while the spacer count stays at zero.
- **Routing** reports the connected DR result separately from the later VR
  checks and independent DRC. Older DR reports require unique iteration
  numbers. A missing result cannot establish a clean route.
- **EMIR** distinguishes synthetic technology and exploratory runs. The rail
  table lists up to 32 nets by worst absolute deviation in mV. Ground bounce
  percentages use the lowest positive supply voltage in the report.
- **Harden** checks that each view can be opened and has data. Verify top
  names, interfaces and signoff provenance separately.

### Layout

Click an available layout preview **in the inspector** to open that step's saved geometry in Chip
Viewer. Report-only steps may have no geometry. When comparison data is
available, **Step actions → Compare** opens a geometry comparison.

---

## Configuring the Flow

In a backend workspace, open **Parameters & Recipes**. To jump to a specific
step, select its **Flow DAG** card and choose **Step actions → Configure Step Params**.
You can also press `Ctrl+K` and choose **Step Configuration** to open the
same editor in a dialog.

Select a step under **Flow steps** or search across all parameters. The list
comes from the current flow and ECC's parameter catalog. **Floorplan** groups
the shared floorplan settings.

- Parameter types determine the editor: text, number, checkbox, array, or
  object fields.
- **Reload** reads the persisted values. **Reset** discards the current step's
  draft. You can switch steps without losing pending changes. Use **Save All**
  to apply them together or **Discard All** to clear them.
- Saving requires the current workspace revision and is blocked while that
  workspace's flow is running. A conflicting edit is reported rather than
  silently overwritten.
- ECC persists workspace parameter overrides and regenerates the affected
  configuration. Changing parameters can invalidate previous results; rerun
  the affected steps before reviewing signoff.

![Step Configuration edits the selected workspace’s parameters](asset/flow-configuration.png)

Use `ecc param set KEY VALUE --project DIR --workspace NAME` for the same
workspace parameter workflow in the terminal. Omit `--workspace` only when
setting defaults for newly created workspaces.

---

## Chip Viewer

The Chip Viewer is a native (GPU-accelerated) window for viewing and editing
layouts — large layout data stays out of the Electron renderer.

### Opening the Chip Viewer

To preview a standalone layout from a backend workspace, choose
**View → DEF Layout** and select a
`.def` or `.def.gz` file. Studio uses an available PDK installation to create a
new workspace beside the file, runs its `defview` step, and opens the resulting
layout in Chip Viewer. Install a PDK through Resource Manager before using this
action.

![View menu with the standalone DEF Layout action](asset/def-layout-menu.png)

For GDS or OASIS files, choose **View → GDS Layout**. Select **Open Harden
GDS in KLayout** if the workspace has a Harden output, or **Choose GDS File…**
to browse for a file. Both actions require the KLayout GUI.

In **Flow DAG**, select a card, then click the saved layout preview in its
inspector. When geometry is available without a preview image, use **Step
actions → Open Chip Viewer**. The workspace header also offers **Open Chip
Viewer** when a layout is available. For an editable macro session, see
[Macro Placement Editing](#macro-placement-editing).

You can also use the built-in terminal:

```bash
ecc chipview --project /path/to/project --workspace ws_0001 --step routing
ecc gdsview --project /path/to/project --workspace ws_0001 --step harden
```

`chipview` opens saved geometry in the native Chip Viewer. `gdsview` opens an
available GDS in KLayout and requires the KLayout GUI. A step needs the
corresponding output files before either command can open it.

The viewer's workspace step selector lets you switch between saved layouts.
In **Engineering Analysis**, use a **Locate** or inspection action on a
supported result (for example a DRC rule/layer finding or a CTS clock) to
focus the corresponding layout. Selecting an object in the connected viewer
shows its available instance, net, and layer information back in Studio.

### Layout Replay

In **Flow & Create**, **Geometry snapshots** controls when ECC prepares layout
data (`geometry.mode`):

- **Eager** (default) saves snapshots as physical steps finish.
- **Lazy** builds snapshots when you open a layout. Studio may prepare the latest
  layout in the background. Steps captured for Replay still save snapshots during
  the run, so Lazy saves work mainly when Replay is off.
- **Off** skips automatic snapshots and disables Replay and clock-tree visualization.
  Studio keeps both preferences for when you turn snapshots back on.

Older ECC versions offer only Eager and Off (`geometry.snapshot=true` or `false`).
Changing these settings does not rerun completed steps.

To record a flow, enable **Capture Replay data** in **Flow & Create** when creating
the workspace, then run the desired steps. For an existing workspace, enable
capture in the terminal before rerunning those steps:

```bash
ecc param set replay.enabled true --project /path/to/project --workspace ws_0001 --plain
```

After execution finishes, click **Replay** in the workspace header. This opens a
separate native viewer. The button appears when capture is enabled; enabling
capture does not create recordings for earlier runs.

Use the bottom timeline to play, pause, change speed, or seek. Small circles
select captured intermediate states; large circles select final results. The
timeline includes result and heatmap inspection. Selecting a map pauses
playback, and **Play from step start** repeats the selected step. Recorded
execution times are shown separately from presentation durations.

Replay can show synchronized 2D and 3D layouts on supported GPUs. Movement and
spatial reveal animations help inspect recorded changes; they do not represent
additional solver samples. Steps without recordings remain visible with an
unavailable indication. Rerun a step with capture enabled to record it.

Drag the divider to resize the synchronized 2D and 3D views. Use the export
controls to save a PNG of a frame or record an animation as GIF or MP4.
Animation export requires `ffmpeg` on the viewer's PATH.

### EMIR IR Drop Heatmap

Open the completed **emir** step in Chip Viewer. Its **Map** panel opens the
first power network's IR heatmap automatically. Each network offers **All
layers** and individual metal layers. The default Inferno palette runs from
dark purple to bright yellow; brighter cells have larger voltage deviations.
Values are in **mV**. The ground network shows ground bounce.

Each cell shows the maximum solved node value in that region. All-layer views
take the maximum across layers, and regions without samples stay transparent.
Layer views share their network's scale so colors remain comparable. Use the
existing opacity, threshold, hover, and hotspot controls to inspect the result.

Replay reveals each completed network map over three seconds, holds it for one
second, then switches networks. The layer selector works in both the 2D and 3D
analysis views. This animation reveals a static analysis result; it does not
represent transient voltages or solver iterations.

New runs save heatmap data with the layout snapshot. Chip Viewer and Replay
load these results in the background; the original text reports remain available
for inspection and export. Older workspaces and Replay recordings with structured
IR samples remain supported. If an older EMIR result has no spatial samples,
rerun EMIR with the updated ECC/ecc-tools runtime. Text `.rpt` files are not
parsed for this visualization.

### Canvas Navigation

- **Mouse wheel / trackpad pinch** — zoom at the cursor.
- **`+` / `-`** — zoom around the viewport center.
- **Left-drag in 2D** — pan. In 3D, left-drag orbits and middle/right-drag
  pans. **Arrow keys** — pan by 10%.
- **`F` / `Home`** — fit the whole layout.
- **`Q`** — toggle 2D / 3D. In 3D: `1`/`T` top, `2`/`I` isometric, `3` front,
  `Shift+G` grid, wheel dollies the camera. 3D presets (Iso / Top / Front), shading,
  lighting, and theme (Engineering / EDA Classic / Diorama / Cyber, …) are in
  the sidebar. If no supported hardware GPU is available, the Viewer uses
  software rendering for 2D and disables 3D.
- **Click** — select a shape; its properties appear in the sidebar.
- **`Z`** — zoom to the selection, map bbox, DRC violation, or highlight set.
- **`Esc`** — clear progressively (help → ruler → selection/highlight).
- **`K` / `R`** — ruler tool. Coordinates display in DBU or microns
  (toggle in the sidebar).

### Sidebar Panels

Use the left dock's **Query** tab to search and **Inspect** to read the
selected object's properties or design diagnostics. **Analysis** appears when
the snapshot contains analysis results. An editable macro session adds a
**Macros** tab.

On the right, use the layer and drawing-data controls to hide geometry or
isolate a layer or object class. Highlight a net and dim surrounding geometry
to follow its route. Save layer visibility settings under **Profiles**, or
press **B** in 2D to bookmark a view. The status bar shows the current step,
rendering mode and cursor coordinates.

### Analysis Tabs

In the **Analysis** dock, choose a result available for this snapshot:

- **DRC** — violation list; jump between violations.
- **ANTENNA** — antenna violations.
- **Timing**, **Clock Tree**, **LVS**, and **Report** expose additional
  results when the selected snapshot includes them.
- **MAP** — heat-map data with transparency slider, `H` to hide, `N` /
  `Shift+N` to jump to the next / previous hotspot, `Space` to switch between
  the current and previously selected map.

### Macro Placement Editing

If manual macro placement is enabled and the flow reaches **Awaiting manual
macro placement**, choose **Launch Native Chip Viewer · Edit Macros** in the
banner. Select a macro in the browser, drag it with the alignment guides or
enter X/Y coordinates. Inspect the live `macro_location.tcl` preview. Use
**Save & Resume Flow** when ready to commit the placement and continue.

Open **Parameters & Recipes → Floorplan** to inspect `config/macro_location.tcl`.
**Update** imports a prepared Tcl placement file. ECC's `macro` commands also
manage manual placements; use `ecc macro --help` for the available operations.
After changing placements, rerun the affected floorplan stages and their
dependents to regenerate results. To reopen the editor, select **preFloorplan** or **macroPlacement** in the
Flow DAG and choose **Step actions → Launch Native Chip Viewer · Edit Macros**
when geometry is available.

### Keyboard Shortcuts

Press **`?` or `F1`** inside the viewer for its shortcut overlay. Use
`Alt+PageUp` / `Alt+PageDown` to switch workspace steps, `G` to go to a
coordinate, `C` to copy the cursor coordinate, and `Ctrl+Shift+S` to export
the viewport as a PNG.

---

## ECC MCP (External Coding Agents)

Studio Agent runs strictly locally. Copilot and ECC MCP require `ecos-agent`, `ecc` with Yosys, PlaceOpt and Kepler Formal, the ICS55 9T PDK (`ics55-v2`, lite or higher), `ecc-fe`, `slang` and `verilator`. Studio does not use the cloud MCP proxy.

Open **Copilot** or **Resource Manager → ECC MCP** and select **Install missing components**. Studio uses `ecosup` to reuse compatible CLI tools and PDK trees, defaults to the standard PDK for a new installation, and rechecks readiness when setup finishes. You can also run `ecosup install --with-agent` before starting Studio. The RISC-V toolchain and CPU SoC simulation assets are optional. Without `ecosup`, use **Resource Manager → Setup Suites** and select **Recheck** after installation.

Once ready, select **Configure MCP…**, choose a client and copy its configuration into the client's MCP settings. The client launches `ecos-agent mcp --mode local` over standard input and output. Studio prefers the managed Agent executable. The bundled Python archive requires Python 3.10 or newer.

## Frontend Design (Experimental)

The frontend environment has two design profiles: **General RTL** for source
review, elaboration, and lint, and **CPU Core** for verification with a SoC
harness, simulation, waveforms, and difftest. It remains experimental; the
frontend screens display a warning that behavior may change between releases.

### Frontend Landing Page

Choose **Frontend RTL Design** on the dashboard or find **Frontend Design**
in the Command Palette. Use **New Workspace** to start the frontend wizard,
**Open Workspace** to select a directory, or **Projects** to open Project Hub.
Use the search field and **All / Running / Failed** filters to find a recent
frontend workspace.

### Frontend Workspace Wizard

Three steps (the left step strip allows going back):

1. **Project Setup** — select an existing frontend project or create one
   under a chosen parent directory. Set the project, workspace, and design
   names, and an optional description. The preview shows the project manifest
   and workspace location. Select **General RTL** or **CPU Core** under
   **Design Type**. An existing project may lock this choice.
2. **RTL Setup** for General RTL, or **Verification Setup** for CPU Core.

   **General RTL:** choose Verilog/SystemVerilog sources or a filelist, set the
   top module, and optionally provide a clock port and target frequency. It
   needs no CPU adapter, SoC harness, toolchain, or test suite. This profile runs
   **Prepare → RTL Review → Elaboration → Lint** by default. To add **Sim**,
   select **Generate automatic stimulus** or use **Choose Suite** to import a
   trusted ECC-FE JSON suite. A suite can execute test code. Keep testbenches
   and headers relative to the suite file.

   **CPU Core:**

   - **CPU** — pick a CPU core (card selector); choosing a custom filelist
     reveals a **CPU Top Module** field.
   - **CPU Design Files** — either **Use filelist** (single file) or **Select
     RTL files** (multi-select with add/remove/clear and a **Confirm
     selection** step). Accepts `.v` / `.sv` / headers.
   - **SoC Harness** (card selector, required), **Toolchain** and **Test
     Suite** row selectors, each with a status pill.
   - **CPU Top IO Contract** — the required top module name, IO counts, reset
     PC, program link base, boot payload base, and a full interface example.
   - A **Validation** panel lists errors and warnings live.

3. **Review & Create** — two review blocks (with **Edit** jump-back links) and
   **Create Workspace**.

![General RTL setup selects sources, the top module, and optional clock](asset/frontend-rtl-setup.png)

### Frontend Workspace Layout

- **Left icon rail** — Home, Prepare, Src, Review, Elab, Lint, Sim, Wave (Src
  and Wave are fullscreen views; the others are flow steps). Status badges as in
  the flow overview. General RTL shows Sim when verification is configured.
- **Flow Overview** (collapsible) — Done / Run / Fail / Wait counters, a total progress
  bar, the step list with per-step peak memory and runtime, and (on Home) the
  run-mode dropdown (**Run Frontend Flow** / **ReRun Frontend Flow**) plus the
  **Run** button.
- **Step header** — **Run** reuses a successful result when ECC-FE verifies
  its inputs, tool versions and outputs. **ReRun** executes the current step
  again. With incremental rerun support, matching results keep verified
  downstream steps complete. A failed or interrupted attempt leaves them
  stale. The last successful run time is historical. Use **Cancel** to stop
  an active run and **Refresh** to reload the workspace.
- **Simulation** has its own run controls. Explicit CPU suites and individual
  Review checks always execute. Use **ReRun Frontend Flow** to start every
  step again.
- **Bottom console** — a draggable height panel with **Problems** (issues in
  the current log; click to open) and **Log** (log-file selector + viewer)
  tabs.
- **Home view** — check workspace progress, then use **Continue** or select a
  stage in **Flow Pipeline**. **Sources** opens the editor and **Waveforms**
  opens the CPU profile’s waveform view.

### Step QoR

Use the step header's **QoR** action or the **QoR** tab to inspect its quality
assessment. It includes an available score breakdown, the input snapshot,
quality gates, measured results, and any reported hotspots. **Pass**,
**Blocked**, **Incomplete**, and **Unavailable** describe the available
evidence; missing, stale, or running results do not imply a passing check.

### Prepare

Expand **Prepare** in the flow overview to inspect **Configuration**,
**RTL inputs**, **Interfaces**, or **Runtime plan**. Open a file from
**RTL inputs** to inspect its source. **Run Prepare** refreshes all four
views together.

### RTL Review

**Review run** shows whether the step succeeded. **Checks** counts the
individual checks that passed. A successful run can have skipped checks
or optional checks marked **Not requested**. Use **Set up** on a row to
go to its setting. **Recorded checks** refers to the last report when
ECC-FE cannot confirm its freshness.

**Run all 7** checks the saved configuration and starts RTL Review when
all seven checks are enabled and ready. Otherwise it opens setup with
all checks selected. Choose a single-clock SDC file and a Liberty library,
then select **Save & run all 7**. ECC-FE checks the saved files and tools
before running. If a dependency is missing, the settings stay saved.
Correct the file or use **Manage tools**, then retry.

Open **Configure** to select clock constraints (SDC) and a Liberty cell
library. The library enables mapping and area estimation. Enable EQY to
check equivalence. OpenSTA timing and power also require clock constraints.
For power, supply both the VCD activity file and its scope, or leave both
empty to use estimated activity.

For single-clock timing and power, select **Create SDC** beside **Clock
constraints**. Confirm the module and clock input from the Review netlist.
Before the first Review, Studio can use the CPU interface definition when
available. Otherwise, run a basic Review first or choose an existing file
with the folder button. Set the frequency in MHz and the input and output
delays in ns. Replace the example 1 ns delays with your interface budget.
At 100 MHz, the preview should show a 10 ns period.

**Generate & use** adds the constraints to the draft. Enable **OpenSTA
timing** and **OpenSTA power** as needed. Both use the same SDC and Liberty
library. **Save** creates a new file under `home/` without replacing the
old one. **Cancel** discards the draft. Review the timing coverage and
power activity assumptions in the results.

For **Mapping & area**, select **Set up** or **Choose from PDK** beside
**Liberty library**. Choose the installed ICS55 version that matches your
target. **Use recommended** selects the typical 1.2 V, 25 °C library
(SVT on ICS55 2.0.0, H7CR on 1.10.102) for an initial area estimate when
a unique match is available. To use a different corner, choose the cell
library, process corner, voltage and temperature, then **Use selected**.
The options reflect the files in that installation. Use the folder button
for other libraries. Check that mapping shows **Auto**, then **Save** to
keep the setting without running Review.

1. Open **Manage tools** to check what ECC-FE can use with the saved settings.
   Use **Install** for missing Yosys, ClockCross or rtl-buddy-cdc packages.
   Yosys includes EQY. To import a trusted local installation, select the
   folder containing `bin/eqy` or `bin/sta`. **Recheck tools** preserves
   unsaved edits. **Ready** means the tool is available.
2. Return to **Checks** and select **Save & run** after changing settings.
   Select **RTL Review** and **ReRun** to repeat the configured checks. Saved project runs
   keep their original settings.
3. In **Checks**, expand a row to read its evidence. ClockCross lists clock
   domain crossings (CDC) separately from reset domain crossings (RDC).
   rtl-buddy-cdc gives an additional advisory result. Read the activity
   source next to the power estimate.

![Single-clock counter with seven passing Review checks and estimated power](asset/frontend-review-counter.png)

Expand **RTL Review** in the flow overview and choose a check to run it
independently. For example, **Run Timing** rebuilds the structure and cell
mapping, then runs OpenSTA with your saved constraints. **Run CDC + RDC**
runs ClockCross once for both domains. Select **CDC** or **RDC** to see
findings for that domain.

**Single run** shows the dependencies and the result of the selected check.
Choose **View full Review result** to return to the previous full report.
A single run uses the saved settings and does not count as a completed
Review for handoff. ECC-FE refreshes Prepare when the inputs have changed.
Run the full review to update the handoff evidence. Single runs require an
ECC-FE runtime that supports `review.<check>` targets.

In **Timing**, each corner lists the library and clock period when available.
The table shows the worst setup and hold slack and the startpoint and endpoint
of each reported path.

![Timing check with its structural and mapping dependencies](asset/frontend-review-timing.png)

Use **Needs attention** to isolate issues. In this two-clock example,
ClockCross finds one unsynchronized crossing. Equivalence is inconclusive
and the timing analysis requires one named clock, so timing and power
have only partial results. Check the freshness warning before relying on
earlier results.

![Two-clock design with a CDC violation and partial timing and power results](asset/frontend-review-crossings.png)

Use **Diagnostics** to inspect findings and jump to available source locations.
**Analysis** contains the detailed review modes:

- **Source Scan** — RTL rule violations (severity-colored, waived markers);
  click an issue to jump to source.
- **Yosys Precheck** — diagnostics on the left, fanout/fanin/depth hotspot
  cards on the right (click to open).
- **Modules** — Yosys module risk-ranking cards (risk level plus
  cells/mux/arith/mem/fanout/fanin/depth/score).

Use **QoR** to inspect the quality gates and measured results.

### Elaboration (Elab)

- **Authoritative** — Slang elaboration diagnostics (click to jump to source),
  unresolved modules, and heuristic candidates.
- **Module Inventory** — module cards (path:line, instance count, ports,
  params, refs, TOP marker); click to open a module.
- Use the **QoR** tab for the elaboration quality assessment and metrics.

### Lint

- Scope switch: **CPU n** or **Design n**, depending on the profile
  (actionable design diagnostics), and **All n** (every Verilator diagnostic).
- Diagnostics list (click to jump to source), **Rule Breakdown** (rules with
  E/W counts and examples), and **File Hotspots** (files with the most
  diagnostics).

### Simulation (Sim)

For **General RTL**, automatic stimulus uses the clock and reset polarity
you specify (for example, `rst_n:low`). With **None (sample only)**, a
successful run confirms sampling. Output correctness needs an independent
comparison. Use a suite for multiple clocks. Inspect the results and log
for each case and seed to distinguish build failures, timeouts and failed
output checks.

The following controls apply to **CPU Core**.

- **Suite** dropdown; choosing `cpu_tests` reveals a **Mode** dropdown
  (Selected / All) and a **Cases** multi-select (run Prepare first to load CPU
  tests).
- **Run {Suite} / Cancel** button with a run timer.
- **CoreMark panel** (for the CoreMark suite) — preset (Balanced / Speed /
  Size / Debug / Custom), optimization level, ISA, ABI, iterations, data size,
  extra CFLAGS, and a float-reporting checkbox, plus a build summary.
- A run-context card shows the current selection, displayed result, and result
  freshness. Reopening a workspace restores the suite and mode from the last
  result. Selected CPU tests are restored only if every name is still available.
  Refreshing the view keeps your manual choices.

### Cases and Waveforms

For multiple results, use **Find a case**, the status filter, or **Failures
first** to narrow or reorder the table. These controls leave the next run
unchanged. Select a CPU case and expand **Comparison details** to inspect
reported instruction counts, skipped commits, checked fields and the first
mismatch when differential testing is enabled.

The **Cases** tab lists regression results:

- **Run Regression** — baseline run, comparison tiles, and per-case cycle
  changes (faster/slower colored).
- **Run History** — the last five runs with pass/fail counts.
- **Cases table** — case name, PASS/FAIL badge, cycles, outcome, **Difftest**
  status (click to jump the disassembly to the mismatch PC), **Code** (expand
  an inline disassembly pane: address jump, reload, close), RC, **Image**, and
  a **Wave** button per case.

### Source Editor

The **Src** view is a fullscreen source workspace:

- Left — search by filename or enable content search to jump to a matching
  line. The file list shows per-file diagnostic badges (red errors, amber
  warnings).
- Right — a Monaco editor toolbar with status (Saved / Unsaved / Saving /
  Loading), **Reload**, **Save** (only with unsaved changes; files over 4 MB
  are truncated and cannot be saved), and **Lint** (runs Verilator on the
  current file; results list with click-to-jump, plus the raw lint log).
- Right-click inside the editor for the standard editing menu.

### Waveform Viewer

The **Wave** view lists waveform files per case on the left and embeds the
**Surfer** waveform viewer on the right (loading and error overlays included).
Hide the waveform list to widen the viewer or use the fullscreen button to
focus on one waveform. **Src + Wave** keeps the editor alongside the viewer
and stacks the two panes in narrower windows. **Open** launches the waveform
in an external Surfer application.

---

## Global UI

### Notifications

The bell icon in the top bar carries an unread badge (99+ past 99). The panel
lists notifications colored by severity (error / warning / info) with
timestamps; each can be expanded (**View details**, including log file paths),
marked read, or dismissed. **Mark all as read** and **Clear all** act on the
whole list. `Esc` closes the panel.

### Background Tasks

The progress icon shows a badge with the running task count (or `!` on
failure). The panel lists:

- Running flows — workspace name, current step, status (Queued / Running /
  Cancelling), elapsed time; click a row to **Inspect**, and **Cancel Flow**
  where permitted.
- In-progress workspace creations, including a _Creation needs recovery_ hint.
- Final snapshot saves, with a **Retry** button on failure.

Opening the panel refreshes the list from the running ECC runtime. A flow
started through `ecc run` in a loaded Workspace appears here without reopening
the Workspace. Tasks whose Project has been removed from Project Management are
cleaned up with it.

### Closing Studio

Closing Studio leaves detached backend ECC flows running. Reopen their
workspace to observe the current state, or use `ecc status` in a terminal.
Use **Cancel Flow** to stop a backend run explicitly.

Workspace creation and pending saves have their own close
handling. When **Work is still in progress** appears, choose **Wait and Close
Safely** or **Cancel**. The close-status indicator lets you view background
tasks, **Keep App Open**, or review **Force Quit…**. Force quitting can leave
unfinished creation or local state requiring recovery. Frontend runs do not inherit the detached backend flow lifecycle.

### Terminal Panel

Toggle **Terminal** from the status bar at the bottom-right. Features:

- Drag the top edge to resize; **New Terminal** (`+`) for more sessions;
  **Terminal Profiles** (default shell); **More Actions** (maximize/restore,
  close panel).
- A right-hand session list switches between terminals and can be resized by
  dragging its separator.
- Follows the application theme.

Use `ecc` to create projects and run backend flows with Studio's runtime. See
[Using ECC in the Terminal](#using-ecc-in-the-terminal) for setup, execution,
and workspace-selection examples.

### Theme, Zoom, and About

- **Appearance** (palette icon) lets you choose Light or Dark and a color preset. Studio remembers the selection.
- **View menu** zoom (80–140%, persisted).
- **Help → About** shows component versions with **Copy version info**.

### Exporting Results

**Signoff delivery:** **Signoff → Review Signoff Package** opens the inline review.
**File → Export Signoff Package** opens the review
dialog. Check its resource summary and risks. **Ready to Export** or **Export
With Attention** permits export; **Export Blocked** requires resolving the
listed blockers. This action is disabled while a flow runs.

For a Markdown copy or a printable report, open **Signoff → Export Report**
and choose **Export Markdown** or **Print Report**.

**Design summary:** **File → Export Design Summary** previews LaTeX, Markdown,
Typst, CSV, or text. Copy the current format, save it, or use **Export All
Formats (5 Files)**. Options include multi-corner timing and stage execution
breakdown, plus standalone-document options for LaTeX and Typst.

**CLI evidence archive:** use ECC's reproducible export to archive available
project/workspace evidence with a checksummed manifest and runtime information:

```bash
ecc reproducible export --project /path/to/project --workspace ws_0001 \
  --output /path/to/evidence.tar.gz
ecc reproducible verify --package /path/to/evidence.tar.gz
ecc reproducible inspect --package /path/to/evidence.tar.gz --files
ecc reproducible report --package /path/to/evidence.tar.gz
```

This evidence archive serves diagnosis and handoff. It is separate from the
signoff delivery package and does not bundle a portable toolchain or guarantee
that every external input can be replayed on another machine.

---

## Troubleshooting

**A flow step failed**

1. Select the failed **Flow DAG** card and read its **Log** tab.
2. Open **Checklist** in the same inspector and expand the relevant finding.
3. Verify the project's design inputs, PDK, and workspace parameters.
4. Choose **Step actions → Configure Step Params**, correct the
   [step settings](#configuring-the-flow), and rerun the step.

**Harden succeeded, but EMIR is red or Signoff shows warnings**

- EMIR is advisory and can fail without stopping Harden. If its log says
  `technology_file_path is a placeholder`, configure a real technology file
  and rerun it as described under [Advisory Checks](#advisory-checks).
- Antenna Check also stays advisory after execution. Inspect its log and
  report for missing antenna rules or incomplete coverage.

**A CLI run does not appear in the workspace**

- Check `ecc status --project DIR --workspace NAME` and confirm both selectors
  refer to the workspace open in Studio.
- Use a new built-in terminal session after installing or changing runtime
  resources. A host shell may resolve a different ECC installation.
- **Status unavailable** means Studio could not read verified flow state;
  inspect the reported path or error before treating it as a completed run.

**Snapshot Rebuild Required**

Use **Rebuild Snapshot** in the recovery dialog to replace the unreadable or
unsupported `home/engineering-snapshot.json`. Studio regenerates it from the
workspace's flow state when reopening; this does not rerun the flow or replace
the whole workspace directory. **Cancel** leaves the file untouched.

**Workspace Identity Mismatch**

The saved snapshot belongs to a different workspace identity, often after a
manual directory copy. Studio refuses to open it automatically. Create a new
workspace or use **Create from output** in Project Management for a supported
branch instead of deleting identity data to force it open.

**The Run button is disabled**

Check **Background Tasks** for an active run or a pending save. Finish saving
any open layout edits, then use **More → Preflight Check** in the workspace
header to inspect readiness.

**"Stale" badges and warning bars**

- Results were produced by an older configuration or files changed on disk.
  Re-run the affected step; treat stale artifacts as non-sign-off evidence.

**Layout thumbnail cannot be opened**

- Select the step and check its inspector for a saved layout. A step with no
  captured geometry or only a text report has no layout to open.

**Performance**

- Close unused Chip Viewer windows and unused layouts.
- Reduce visible layers in the Chip Viewer sidebar.
- Check RAM/CPU; 8 cores and 32 GB RAM are recommended.

**Getting help**

- **Help → User Guide** opens this guide.
- Report bugs or request features: [GitHub Issues](https://github.com/openecos-projects/ecos-studio/issues).
- Ask questions: [GitHub Discussions](https://github.com/openecos-projects/ecos-studio/discussions).
- **Help → About → Copy version info** pastes versions into your report.

---

## Next Steps

- **Try a small design** — import your GCD RTL, create a workspace, and run
  the full RTL-to-GDS flow. See the terminal example above for the required
  project, PDK, and workspace settings.
- **Explore the frontend environment** — run Prepare → Review → Elab → Lint →
  Sim on a CPU design and inspect waves.
- **Automate** — install the `ecos-ecc` CLI from Resource Manager and script
  flows on the command line.
- **Join the community** — participate in [GitHub Discussions](https://github.com/openecos-projects/ecos-studio/discussions).
