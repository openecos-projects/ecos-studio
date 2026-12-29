"""Select Studio checks from Git paths. Run from the repository root."""

import argparse
import csv
import json
import os
import subprocess
import sys
from collections import Counter
from pathlib import Path

GUI = "ecos/gui/"
DESKTOP = GUI + "apps/desktop-electron/"
ELECTRON = DESKTOP + "electron/"
RENDERER = GUI + "apps/renderer/src/"
SHARED = GUI + "packages/shared/src/"
E2E = DESKTOP + "e2e/"

JOURNEYS = ("gui-p0", "rtl2gds", "cli-flow", "flow-concurrency", "native-editing")
PACKAGES = {"linux", "macos", "windows"}
UI = {"gui", "gui-p0"}
FRONTEND = {"gui", "frontend"}
BACKEND = UI | {"rtl2gds", "cli-flow", "flow-concurrency"}
SHARED_APP = BACKEND | {"frontend", "native-editing"}
FULL = SHARED_APP | PACKAGES | {"version", "rust"}
QUICK = "quick-concurrency"
# Desktop bundling and smoke already run in GUI checks. Build packages for
# changes to distribution inputs, native code or host integration.
SHELL = (SHARED_APP - {"flow-concurrency"}) | {QUICK}


def e2e_owners():
    """Use the same file lists that pnpm runs. Reject unassigned new suites."""
    scripts = json.loads(Path(DESKTOP, "package.json").read_text())["scripts"]
    owners = {f"{E2E}{name}.e2e.ts": name for name in ("rtl2gds", "cli-flow", "flow-concurrency")}
    for group, script in (
        ("gui-p0", "gui-fast"),
        ("native-editing", "native-editing"),
        ("frontend", "frontend"),
    ):
        for arg in scripts["e2e:" + script].split():
            if arg.endswith(".e2e.ts"):
                path = DESKTOP + arg
                if path in owners:
                    raise ValueError(f"Duplicate E2E assignment: {path}")
                owners[path] = group
    return owners


def classify(path, owners):
    """Packaged entry points need both their domain checks and distribution builds."""
    domain, checks = domain_checks(path, owners)
    if path in (
        ELECTRON + "services/agentDiscovery.ts",
        ELECTRON + "services/aiRunner/runnerEntry.ts",
        ELECTRON + "services/aiRunner/runnerLifecycle.ts",
        ELECTRON + "services/chipViewerService.ts",
        ELECTRON + "services/eccCli/runtimeEnv.ts",
        ELECTRON + "services/surferProtocolService.ts",
    ):
        checks = checks | PACKAGES
    return domain, checks


def domain_checks(path, owners):
    """Most specific domains first. A rename is a deletion plus an addition."""
    if path == "ecos/docs/user-guide.md":  # UserGuidePanel imports this as raw text.
        return "embedded guide", UI
    if (
        path.startswith(("ecos/docs/", "docs/", ".github/ISSUE_TEMPLATE/"))
        or path
        in (
            "README.md",
            "AGENTS.md",
            "CLAUDE.md",
            "CONTRIBUTING.md",
            ".github/pull_request_template.md",
        )
        or (path.startswith("ecos/") and Path(path).name in {"README.md", "AGENTS.md", "CLAUDE.md"})
    ):
        return "documentation", set()
    if path in (
        ".gitignore",
        ".envrc",
        "lefthook.yml",
        "commitlint.config.cjs",
        ".devcontainer/Dockerfile",
        ".devcontainer/devcontainer.json",
    ):
        return "developer tooling", set()
    if path in ("flake.nix", "flake.lock", "Makefile", GUI + "default.nix"):
        return "build inputs", {"version", "gui"} | PACKAGES
    if path in ("ecc", ".gitmodules", SHARED + "constants/eccBundle.ts"):
        return "ECC runtime", SHARED_APP | PACKAGES | {"version"}
    if path in ("pdk/icsprout55-pdk", "ip/retroSoC"):
        return "design inputs", BACKEND | {"native-editing", "linux"}
    if path == "ecos-agent":
        return "Agent runtime", UI | PACKAGES
    if path == "ecc-fe":
        return "ECC-FE runtime", FRONTEND
    if path.startswith(".github/"):
        return "CI and release policy", FULL
    if path.startswith("ecos/scripts/"):
        return "packaging and wrappers", SHARED_APP | PACKAGES
    if path.startswith("ecos/chip-viewer/"):
        return "native viewer", {"rust", "native-editing", "version"} | PACKAGES
    if path.startswith(GUI) and path.endswith((".test.ts", ".test.mjs")):
        return "GUI unit tests", {"gui"}
    if path in owners:
        return "journey spec", {"gui", owners[path]}
    if path.startswith(E2E):
        helper = path.removeprefix(E2E)
        if helper in (
            "support/macroViewerFixture.ts",
            "support/nativeViewerProcesses.ts",
        ):
            return "native fixtures", {"gui", "native-editing"}
        if helper in ("support/largeDataFixture.ts", "support/flowProjectsFixture.ts"):
            return "GUI fixtures", {"gui", "gui-p0"}
        if helper == "support/appearance.ts":
            return "appearance fixtures", UI | {"frontend"}
        if helper == "support/flow.ts":
            return "flow fixtures", UI | {"native-editing", "cli-flow", "rtl2gds"}
        if helper == "support/p0Fixtures.ts":
            return "shared fixtures", {"gui", "gui-p0", "native-editing"}
        return "common E2E harness", {"gui", "frontend", *JOURNEYS}
    if path == DESKTOP + "vitest.e2e.config.ts":
        return "E2E config", {"gui", "frontend", *JOURNEYS}
    if path.startswith(
        (GUI + "scripts/", GUI + "apps/fixtures/", GUI + "packages/shared/test/")
    ) or path in (
        GUI + ".oxfmtrc.json",
        GUI + ".oxlintrc.json",
        GUI + ".gitignore",
        DESKTOP + "scripts/smoke-electron.mjs",
        DESKTOP + "vitest.config.ts",
    ):
        return "GUI validation", {"gui"}
    if path in (
        DESKTOP + "electron-builder.yml",
        DESKTOP + "scripts/after-pack-linux-sandbox.mjs",
        GUI + "apps/renderer/public/icons/icon.png",
        "LICENSE",
    ):
        return "desktop packaging", {"gui"} | PACKAGES
    if path.startswith(GUI) and path.endswith("/package.json"):
        return "package manifests", SHELL | PACKAGES | {"version"}
    if path in (
        GUI + "packages/.ai-kit-sync.json",
        GUI + "packages/.error-kit-sync.json",
    ):
        return "mirror versions", {"version", "gui"}
    if path == GUI + "pnpm-lock.yaml":
        return "desktop dependencies", SHELL | PACKAGES
    if path.startswith(
        (
            RENDERER + "components/Frontend",
            RENDERER + "components/frontend",
            RENDERER + "views/FEView.",
            RENDERER + "views/Frontend",
            RENDERER + "views/frontend",
            RENDERER + "api/frontend",
            RENDERER + "utils/frontend",
            RENDERER + "utils/simRunContext.",
            SHARED + "types/frontend",
            SHARED + "utils/frontend",
            ELECTRON + "services/frontend",
            ELECTRON + "services/rtlDirectoryScanner.",
        )
    ):
        return "ECC-FE", FRONTEND
    if path.startswith(
        (
            ELECTRON + "services/chipViewer",
            ELECTRON + "main/chipViewer",
            ELECTRON + "main/registerChipViewer",
            SHARED + "contracts/chipViewer",
            SHARED + "utils/macroValidation.",
            RENDERER + "components/ChipViewer",
            RENDERER + "composables/useChipViewer",
            RENDERER + "composables/useDefView",
            RENDERER + "components/workbench-v2/ManualLayout",
            RENDERER + "components/workbench-v2/LayoutSelection",
            RENDERER + "components/drawingAreaChipViewer.",
            RENDERER + "components/GdsLayout",
            ELECTRON + "services/macroCoreBounds.",
            ELECTRON + "services/klayout",
            RENDERER + "composables/chipViewer",
            RENDERER + "components/LayoutInspectButton.",
        )
    ):
        return "viewer integration", UI | {"native-editing", "frontend"}
    if path.startswith(
        (
            RENDERER + "components/ECOSTerminal.",
            RENDERER + "components/Terminal",
            RENDERER + "components/terminal",
            RENDERER + "components/useTerminal",
            ELECTRON + "services/shellPty",
            ELECTRON + "main/cliEntry.",
        )
    ):
        return "terminal", UI | {"cli-flow"} | PACKAGES
    if path.startswith(
        (
            ELECTRON + "services/projectComparison",
            ELECTRON + "services/backendProjectComparison",
            SHARED + "contracts/backendProjectComparison.",
            RENDERER + "components/workbench-v2/WorkspaceRunProgress.",
            RENDERER + "components/workbench-v2/WorkspaceJourneyStrip.",
            RENDERER + "components/backgroundTask",
            RENDERER + "components/BackgroundTasks",
            RENDERER + "stores/backgroundOperation",
            RENDERER + "composables/useVisibleWorkspaceFlows.",
        )
    ):
        return "operation display and monitoring", UI | {QUICK}
    if path.startswith(
        (
            RENDERER + "components/workbench-v2/analysis/",
            RENDERER + "components/workbench-v2/EngineeringAnalysis",
            RENDERER + "components/workbench-v2/Step",
            RENDERER + "components/Signoff",
            RENDERER + "components/workspace-dashboard/",
            RENDERER + "components/ProjectQor",
            RENDERER + "composables/useEngineeringAnalysis.",
            RENDERER + "composables/usePowerSummary.",
            RENDERER + "components/flow-",
            RENDERER + "components/step-",
            RENDERER + "components/Step",
            RENDERER + "components/Flow",
            RENDERER + "views/area/",
            RENDERER + "composables/useStep",
            RENDERER + "composables/useSta",
            RENDERER + "composables/useDashboard",
            RENDERER + "composables/useDesignReportExport.",
            RENDERER + "components/DesignReportExportDialog.",
            SHARED + "utils/designReport",
            SHARED + "contracts/designReport.",
            ELECTRON + "services/engineering-analysis/",
            ELECTRON + "services/qor",
            SHARED + "contracts/engineeringAnalysis.",
            SHARED + "contracts/qor",
        )
    ):
        return "flow analysis", UI | {"rtl2gds", "cli-flow"}
    if path.startswith(
        (
            RENDERER + "components/AgentSetup.",
            RENDERER + "components/EccMcp",
            RENDERER + "composables/useAskCopilot.",
            ELECTRON + "services/agent",
            ELECTRON + "services/eccMcp",
            ELECTRON + "main/registerAi",
            ELECTRON + "main/registerCopilot",
            SHARED + "contracts/ai",
            SHARED + "contracts/copilot.",
            SHARED + "contracts/eccMcp.",
            RENDERER + "components/copilot/",
            RENDERER + "modules/ai/",
            RENDERER + "api/ai",
            RENDERER + "components/home/",
            RENDERER + "views/HomeView.",
            ELECTRON + "services/ai",
            ELECTRON + "services/copilot/",
            GUI + "packages/ai-",
        )
    ):
        return "home and AI", UI
    if path.startswith(
        (
            ELECTRON + "services/designFile",
            ELECTRON + "services/hdlModuleDiscovery.",
            RENDERER + "components/DesignFile",
            RENDERER + "components/WorkspaceWizard.",
            RENDERER + "components/MpcTemplatePreview.",
            RENDERER + "components/project-hub/",
            RENDERER + "components/dashboard/",
            RENDERER + "views/ECOSView.",
            RENDERER + "components/projectStep",
            RENDERER + "components/ProjectStep",
            RENDERER + "views/ProjectsView.",
            RENDERER + "views/project-management/",
            RENDERER + "components/wizard/",
            RENDERER + "components/NewProjectWizard.",
            RENDERER + "components/RtlImportStep.",
            ELECTRON + "services/projectAnalysis",
        )
    ):
        return "project hub and wizard", UI | {"frontend"}
    if path.startswith(
        (
            RENDERER + "components/plugins/",
            RENDERER + "views/plugin",
            RENDERER + "views/PluginTools",
            RENDERER + "components/AboutDialog.",
            RENDERER + "components/aboutDialog",
            RENDERER + "components/TechPreview",
            RENDERER + "stores/themeStore.",
            RENDERER + "components/UserGuidePanel.",
            RENDERER + "components/storage/",
            RENDERER + "styles/",
            RENDERER + "i18n/",
            RENDERER + "components/Theme",
            GUI + "tailwind.config.",
        )
    ):
        return "presentation", UI | {"frontend"}
    if path == RENDERER + "components/StatusBar.vue":
        return "terminal toggle", UI | {"frontend", "cli-flow"}
    if path == RENDERER + "composables/useFlowRunner.ts":
        return "shared flow execution", SHARED_APP
    # The concurrency test calls productCommands and the runtime directly.
    # The renderer flow API drives both single-step FE and backend GUI runs.
    if path in (
        RENDERER + "api/flow.ts",
        ELECTRON + "services/workspaceResourceService.ts",
    ):
        return "workspace actions and reports", UI | {"frontend", "rtl2gds"}
    if path.startswith(
        (
            ELECTRON + "services/eccCli/",
            ELECTRON + "services/backendWorkspace",
            RENDERER + "composables/backendFlow",
            SHARED + "contracts/eccRuntime.",
        )
    ):
        return "backend execution", BACKEND | {"native-editing"}
    if path.startswith(
        (
            ELECTRON + "services/cliInstaller",
            ELECTRON + "services/ecosup/",
            ELECTRON + "services/resource",
        )
    ):
        return "runtime installation", SHELL | PACKAGES
    if path.startswith(
        (
            ELECTRON + "services/processSupervisor",
            ELECTRON + "services/windowService",
            ELECTRON + "main/",
            ELECTRON + "preload/",
            RENDERER + "platform/",
        )
    ):
        return "desktop system integration", SHARED_APP | PACKAGES
    if path.startswith((GUI + "packages/error-", GUI + "contracts/")):
        return "error contracts", SHELL
    if path.startswith(
        (
            RENDERER + "components/",
            RENDERER + "views/",
            RENDERER + "shell/",
            RENDERER + "App.vue",
            RENDERER + "utils/",
            RENDERER + "composables/",
        )
    ):
        return "shared UI", SHELL
    if path.startswith((RENDERER, ELECTRON, SHARED)):
        return "shared application", SHARED_APP
    if path.startswith(GUI):
        return "GUI dependencies and configuration", SHARED_APP | PACKAGES | {"version"}
    return "unclassified", FULL


def select(paths, owners):
    checks = set()
    for path in paths:
        checks.update(classify(path, owners)[1])
    if "flow-concurrency" in checks:
        checks.discard(QUICK)
    return checks


def outputs(checks):
    jobs = {key: key in checks for key in ("version", "gui", "rust", *sorted(PACKAGES), "frontend")}
    jobs["quick"] = QUICK in checks
    jobs["journeys"] = [
        name
        for name in JOURNEYS
        if name in checks or (name == "flow-concurrency" and jobs["quick"])
    ]
    return jobs


def git_paths(*args):
    data = subprocess.check_output(["git", *args])
    return [os.fsdecode(path) for path in data.split(b"\0") if path]


def event_paths(event, payload, ref):
    """None requests a full run. A valid empty diff is different."""
    if event == "pull_request":
        pr = payload["pull_request"]
        if pr["base"]["ref"].startswith("release/v"):
            return None
        revs = [pr["base"]["sha"] + "..." + pr["head"]["sha"]]
    elif event == "push" and ref == "refs/heads/main":
        if not payload["before"].strip("0"):
            return None
        revs = [payload["before"], payload["after"]]
    else:
        return None
    try:
        return git_paths("diff", "--name-only", "--no-renames", "-z", *revs, "--")
    except subprocess.CalledProcessError:
        print("::warning::Cannot resolve the Git comparison. Selecting every check.")
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--event", action="store_true", help="read the GitHub Actions event")
    parser.add_argument(
        "--inventory", action="store_true", help="list all tracked paths and checks"
    )
    parser.add_argument("paths", nargs="*")
    args = parser.parse_args()
    owners = e2e_owners()
    if args.inventory:
        writer = csv.writer(sys.stdout, delimiter="\t", lineterminator="\n")
        writer.writerow(("path", "domain", "checks"))
        for path in git_paths("ls-files", "-z"):
            domain, checks = classify(path, owners)
            writer.writerow((path, domain, ",".join(sorted(checks))))
        return
    paths = args.paths
    if args.event:
        payload = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
        paths = event_paths(os.environ["GITHUB_EVENT_NAME"], payload, os.environ["GITHUB_REF"])
    elif not paths:
        parser.error("supply paths, --inventory or --event")
    checks = FULL if paths is None else select(paths, owners)
    jobs = outputs(checks)
    print(json.dumps(jobs, indent=2))
    if args.event:
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            for key, value in jobs.items():
                print(f"{key}={json.dumps(value)}", file=out)
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
            scope = "Full run" if paths is None else f"{len(paths)} changed paths"
            print(f"### Studio CI · {scope}\n", file=out)
            print(", ".join(sorted(checks)) or "No product changes", file=out)
            if paths:
                # Only controlled labels enter the summary, never untrusted filenames.
                counts = Counter(classify(path, owners)[0] for path in paths)
                print("\n| Domain | Changed paths |\n| --- | ---: |", file=out)
                for label, count in counts.most_common():
                    print(f"| {label} | {count} |", file=out)


if __name__ == "__main__":
    main()
