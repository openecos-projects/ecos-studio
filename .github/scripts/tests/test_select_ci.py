"""Selection and required-check regressions. No GitHub API or dependencies needed."""

import importlib.util
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
SPEC = importlib.util.spec_from_file_location("select_ci", ROOT / ".github/scripts/select_ci.py")
ci = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ci)


class SelectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.owners = ci.e2e_owners()

    def plan(self, *paths):
        return ci.select(paths, self.owners)

    def test_every_tracked_file_has_a_domain_or_safe_fallback(self):
        paths = ci.git_paths("ls-files", "-z")
        self.assertGreater(len(paths), 0)
        for path in paths:
            with self.subTest(path=path):
                domain, checks = ci.classify(path, self.owners)
                self.assertFalse(checks - ci.FULL - {ci.QUICK})
                if not checks:
                    self.assertIn(domain, ("documentation", "developer tooling"))
                if domain == "unclassified":
                    self.assertEqual(checks, ci.FULL)
                if "frontend" in checks:
                    self.assertIn("gui", checks)
        self.assertEqual(self.plan("future-component/src/main.rs"), ci.FULL)

    def test_all_specs_are_owned_and_select_their_runner(self):
        files = {p.as_posix() for p in Path(ci.E2E).rglob("*.e2e.ts")}
        self.assertEqual(files, set(self.owners))
        for path, owner in self.owners.items():
            with self.subTest(path=path):
                self.assertEqual(self.plan(path), {"gui", owner})
                self.assertIn(owner, ci.FULL)
        self.assertEqual(self.owners[ci.E2E + "frontend-suite.e2e.ts"], "frontend")
        self.assertEqual(self.owners[ci.E2E + "engineering-analysis-bridge.e2e.ts"], "gui-p0")

    def test_documentation_and_validation(self):
        self.assertFalse(self.plan("README.md", "ecos/docs/FAQ.md"))
        self.assertEqual(self.plan("ecos/docs/user-guide.md"), ci.UI)
        self.assertEqual(self.plan(ci.RENDERER + "views/FEView.test.ts"), {"gui"})
        self.assertEqual(
            self.plan(ci.DESKTOP + "e2e/support/launch.ts"), {"gui", "frontend", *ci.JOURNEYS}
        )
        self.assertEqual(
            self.plan(ci.E2E + "support/p0Fixtures.ts"), {"gui", "gui-p0", "native-editing"}
        )

    def test_independent_products_and_shared_boundaries(self):
        for path in (
            "ecc-fe",
            ci.RENDERER + "views/FEView.vue",
            ci.ELECTRON + "services/frontendRpcRuntime.ts",
            ci.SHARED + "types/frontendReview.ts",
        ):
            with self.subTest(path=path):
                self.assertEqual(self.plan(path), ci.FRONTEND)
        native = self.plan("ecos/chip-viewer/crates/chipgeom-reader/src/lib.rs")
        self.assertEqual(native, ci.PACKAGES | {"version", "rust", "native-editing"})
        self.assertEqual(
            self.plan(ci.RENDERER + "components/ECOSTerminal.vue"),
            ci.UI | {"cli-flow"} | ci.PACKAGES,
        )
        for path in (
            ci.ELECTRON + "main/registerIpc.ts",
            ci.ELECTRON + "preload/index.ts",
            ci.SHARED + "contracts/desktopApi.ts",
            ci.ELECTRON + "services/workspaceService.ts",
            "ecc",
        ):
            with self.subTest(path=path):
                self.assertTrue(ci.SHARED_APP <= self.plan(path))
        self.assertEqual(self.plan(".github/workflows/ci.yml"), ci.FULL)

    def test_packaging_and_version_inputs(self):
        for path in ("pdk/icsprout55-pdk", "ip/retroSoC"):
            self.assertTrue(ci.BACKEND <= self.plan(path))
        self.assertTrue(ci.UI | ci.PACKAGES <= self.plan("ecos-agent"))
        for path in (
            "ecc",
            ci.SHARED + "constants/eccBundle.ts",
            ci.GUI + "default.nix",
            ci.GUI + "packages/.ai-kit-sync.json",
            ci.GUI + "packages/.error-kit-sync.json",
            ci.DESKTOP + "package.json",
        ):
            with self.subTest(path=path):
                self.assertIn("version", self.plan(path))
        for module, journey in (
            ("agentDiscovery.ts", "gui-p0"),
            ("aiRunner/runnerEntry.ts", "gui-p0"),
            ("chipViewerService.ts", "native-editing"),
            ("eccCli/runtimeEnv.ts", "flow-concurrency"),
        ):
            self.assertTrue(
                ci.PACKAGES | {journey} <= self.plan(ci.ELECTRON + "services/" + module)
            )
        self.assertTrue(ci.PACKAGES <= self.plan(ci.DESKTOP + "electron-builder.yml"))
        self.assertTrue(ci.PACKAGES <= self.plan(ci.GUI + "pnpm-lock.yaml"))
        self.assertTrue(ci.PACKAGES.isdisjoint(self.plan(ci.RENDERER + "views/FEView.vue")))

    def test_desktop_entry_points(self):
        for entry in (
            "components/dashboard/DashboardActivityPanel.vue",
            "components/dashboard/DashboardQuickStartGrid.vue",
            "views/ECOSView.vue",
        ):
            self.assertIn("frontend", self.plan(ci.RENDERER + entry))
        self.assertEqual(
            self.plan(ci.ELECTRON + "services/designFilelist.ts"), ci.UI | {"frontend"}
        )
        self.assertEqual(self.plan(ci.RENDERER + "api/flow.ts"), ci.UI | {"frontend", "rtl2gds"})
        self.assertTrue(
            ci.BACKEND <= self.plan(ci.ELECTRON + "services/eccCli/workspaceExecution.ts")
        )
        self.assertIn("frontend", self.plan(ci.RENDERER + "composables/useFlowRunner.ts"))
        self.assertIn("cli-flow", self.plan(ci.RENDERER + "components/StatusBar.vue"))
        for service in ("backendProjectComparisonService.ts", "projectComparisonFileWatcher.ts"):
            self.assertIn(ci.QUICK, self.plan(ci.ELECTRON + "services/" + service))
        self.assertIn(ci.QUICK, self.plan(ci.RENDERER + "App.vue"))
        self.assertEqual(
            self.plan(ci.RENDERER + "App.vue", "README.md", "new-runtime/driver"), ci.FULL
        )

    def test_mixed_changes_take_union_and_full_concurrency_wins(self):
        display = ci.RENDERER + "components/BackgroundTasksButton.vue"
        quick = ci.outputs(self.plan(display))
        self.assertTrue(quick["quick"])
        self.assertEqual(quick["journeys"], ["gui-p0", "flow-concurrency"])
        combined = ci.outputs(
            self.plan("README.md", display, "ecc-fe", ci.E2E + "flow-concurrency.e2e.ts")
        )
        self.assertFalse(combined["quick"])
        self.assertTrue(combined["frontend"])
        self.assertEqual(combined["journeys"], quick["journeys"])
        self.assertFalse(combined["rust"])
        self.assertEqual(
            self.plan("ecc-fe", "README.md", "ecos/chip-viewer/Cargo.lock"),
            self.plan("ecc-fe") | self.plan("ecos/chip-viewer/Cargo.lock"),
        )

    def test_full_runs_never_consult_a_diff(self):
        for event, payload, ref in [
            ("schedule", {}, "refs/heads/main"),
            ("workflow_dispatch", {}, "refs/heads/topic"),
            ("push", {"before": "0" * 40}, "refs/heads/main"),
            ("push", {}, "refs/heads/release/v1"),
            ("pull_request", {"pull_request": {"base": {"ref": "release/v1"}}}, ""),
        ]:
            with self.subTest(event=event), patch.object(ci, "git_paths") as diff:
                self.assertIsNone(ci.event_paths(event, payload, ref))
                diff.assert_not_called()
        full = ci.outputs(ci.FULL)
        self.assertEqual(full["journeys"], list(ci.JOURNEYS))
        self.assertFalse(full.pop("quick"))
        self.assertTrue(all(full.values()))

    def test_missing_history_requests_full_run(self):
        with (
            patch("builtins.print"),
            patch.object(ci, "git_paths", side_effect=subprocess.CalledProcessError(128, "git")),
        ):
            self.assertIsNone(
                ci.event_paths("push", {"before": "aa", "after": "bb"}, "refs/heads/main")
            )

    def test_real_git_diff_retains_both_rename_paths_and_ignores_base_only_changes(self):
        with tempfile.TemporaryDirectory() as tmp:

            def git(*args):
                return subprocess.check_output(["git", "-C", tmp, *args], text=True).strip()

            def commit():
                git("add", "-A")
                git(
                    "-c",
                    "user.name=CI",
                    "-c",
                    "user.email=ci@example.org",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "-qm",
                    "fixture",
                )
                return git("rev-parse", "HEAD")

            git("init", "-q")
            old, new = "ecos/chip-viewer/测试 with spaces.rs", "docs/renamed\nfile.md"
            src, dst = Path(tmp, old), Path(tmp, new)
            src.parent.mkdir(parents=True)
            src.write_text("source")
            base = commit()
            dst.parent.mkdir()
            src.rename(dst)
            head = commit()
            git("switch", "-q", "--detach", base)
            Path(tmp, "only-on-main").touch()
            main = commit()
            payload = {
                "pull_request": {"base": {"ref": "main", "sha": main}, "head": {"sha": head}}
            }
            original = ci.git_paths
            with patch.object(ci, "git_paths", wraps=lambda *args: original("-C", tmp, *args)):
                changed = ci.event_paths("pull_request", payload, "refs/pull/1/merge")
                self.assertEqual(set(changed), {old, new})
                self.assertIn("rust", self.plan(*changed))
                pushed = ci.event_paths("push", {"before": main, "after": head}, "refs/heads/main")
                self.assertEqual(set(pushed), {old, new, "only-on-main"})

    def test_daily_schedule_is_isolated_from_main_pushes(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        self.assertIn('    - cron: "0 19 * * *"', workflow)
        group = next(line for line in workflow.splitlines() if line.startswith("  group:"))
        self.assertIn("github.event_name", group)
        self.assertIn("github.run_id", group)
        self.assertIn("ECOS_E2E_FRONTEND_RUNTIME: '1'", workflow)
        self.assertIn("needs.changes.outputs.quick", workflow)

    def test_schedule_writes_all_job_outputs_even_without_a_diff(self):
        with tempfile.TemporaryDirectory() as tmp:
            payload, output, summary = (Path(tmp) / name for name in ("event", "output", "summary"))
            payload.write_text("{}")
            env = dict(
                os.environ,
                GITHUB_EVENT_NAME="schedule",
                GITHUB_REF="refs/heads/main",
                GITHUB_EVENT_PATH=str(payload),
                GITHUB_OUTPUT=str(output),
                GITHUB_STEP_SUMMARY=str(summary),
            )
            subprocess.run(
                ["python3", "-B", ci.__file__, "--event"],
                env=env,
                check=True,
                stdout=subprocess.DEVNULL,
            )
            plan = {
                k: json.loads(v)
                for k, v in (line.split("=", 1) for line in output.read_text().splitlines())
            }
            self.assertEqual(plan, ci.outputs(ci.FULL))
            self.assertIn("Full run", summary.read_text())

    def test_required_summary_rejects_missing_failed_or_cancelled_jobs(self):
        source = (ROOT / ".github/workflows/ci.yml").read_text()
        script = source.split("- name: Check selected journeys", 1)[1].split("run: |", 1)[1]
        script = script.split("\n  build-appimage:", 1)[0]

        def accepted(**env):
            return (
                subprocess.run(
                    ["bash", "-e", "-c", script], env=env, stdout=subprocess.DEVNULL, check=False
                ).returncode
                == 0
            )

        docs = {
            "PLAN": "success",
            "JOURNEYS": "[]",
            "FRONTEND": "false",
            "RUNTIME": "skipped",
            "GCD": "skipped",
            "FE": "skipped",
        }
        self.assertTrue(accepted(**docs))
        self.assertFalse(accepted(**{**docs, "PLAN": "failure"}))
        self.assertFalse(accepted(**{**docs, "JOURNEYS": ""}))
        self.assertTrue(accepted(**{**docs, "FRONTEND": "true", "FE": "success"}))
        full = {
            "PLAN": "success",
            "JOURNEYS": '["gui-p0"]',
            "FRONTEND": "true",
            "RUNTIME": "success",
            "GCD": "success",
            "FE": "success",
        }
        self.assertTrue(accepted(**full))
        for key in ["RUNTIME", "FE", "GCD"]:
            for result in ["failure", "skipped", "cancelled"]:
                self.assertFalse(accepted(**{**full, key: result}))


if __name__ == "__main__":
    unittest.main()
