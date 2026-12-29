"""Workflow contracts checked by the bare Python ECC runtime job."""

import ast
from pathlib import Path
import re
import subprocess
import tempfile
from textwrap import dedent
import unittest


WORKFLOWS = Path(__file__).parents[2] / "workflows"
CI = (WORKFLOWS / "ci.yml").read_text()


def job(name, workflow=CI):
    """Read one job by its two-space heading without a YAML dependency."""
    jobs = workflow.split("\njobs:\n", 1)[1]
    start = re.search(rf"^  {re.escape(name)}:\n", jobs, re.MULTILINE)
    if not start:
        raise AssertionError(f"Missing job: {name}")
    return re.split(r"^  \S", jobs[start.end():], maxsplit=1, flags=re.MULTILINE)[0]


SUMMARY = "e2e-desktop-flow-summary"
VIEWER = "build-chip-viewer-linux"
RUNTIME = "ecc-runtime"
MATRIX = "e2e-desktop-flow"
NATIVE = "e2e-native-editing"
LINUX = "build-appimage"
CROSS = ("build-macos", "build-windows")
FILTERS = ("version", "gui", "packaging", "chip_viewer", "build", "ci", "e2e")


def expression(text, key):
    """Extract an inline or folded Actions expression."""
    pattern = r"^ +" + re.escape(key) + r": (?:>-\s*)?\$\{\{(.*?)\}\}"
    match = re.search(pattern, text, re.MULTILINE | re.DOTALL)
    if not match:
        raise AssertionError(f"Missing expression: {key}")
    return " ".join(match[1].split())


def evaluate(source, context, cancelled=False):
    """Interpret only the operators and functions used in CI gates, without eval."""
    source = re.sub(r"\b(?:github|needs|steps)\.[\w.*-]+", r"ref('\g<0>')", source)
    source = source.replace("&&", " and ").replace("||", " or ")
    source = re.sub(r"!(?!=)", " not ", source).strip()

    def visit(node):
        match node:
            case ast.Constant(value=str(value)):
                return value
            case ast.Call(func=ast.Name(id=name), args=args):
                values = [visit(arg) for arg in args]
                return {
                    "ref": lambda key: context.get(key, ""),
                    "always": lambda: True,
                    "cancelled": lambda: cancelled,
                    "startsWith": str.startswith,
                    "contains": lambda items, value: value in items,
                }[name](*values)
            case ast.UnaryOp(op=ast.Not(), operand=operand):
                return not visit(operand)
            case ast.BoolOp(op=op, values=values):
                # Like Actions, && and || return the selected operand (e.g. a step name).
                for child in values:
                    value = visit(child)
                    if bool(value) == isinstance(op, ast.Or):
                        break
                return value
            case ast.Compare(left=left, ops=[ast.Eq() | ast.NotEq()], comparators=[right]):
                equal = visit(left).casefold() == visit(right).casefold()
                return equal if isinstance(node.ops[0], ast.Eq) else not equal
            case _:
                raise AssertionError(f"Unsupported gate syntax: {ast.dump(node)}")

    return visit(ast.parse(source, mode="eval").body)


def validate_classification(context):
    """Run the workflow's Bash validator with its actual raw output bindings."""
    step = job("changes").split("      - name: Validate Change Classification\n", 1)[1]
    bindings, script = step.split("      - name:", 1)[0].split("        run: |\n", 1)
    env = {
        key: evaluate(expression(bindings, key), context)
        for key in re.findall(r"^          (\w+):", bindings, re.MULTILINE)
    }
    result = subprocess.run(["bash", "-e", "-c", dedent(script)], env=env, capture_output=True)
    return "failure" if result.returncode else "success"


def context_for(event="pull_request", branch="main", filters=(), labels=(), *, raw_overrides=None):
    context = {
        "github.event_name": event,
        "github.ref": "refs/pull/1/merge" if event == "pull_request" else f"refs/heads/{branch}",
        "github.base_ref": branch if event == "pull_request" else "",
        "github.event.pull_request.labels.*.name": labels,
    }
    raw = {key: str(key in filters).lower() for key in FILTERS}
    raw.update(raw_overrides or {})
    for key, value in raw.items():
        if value is not None:
            context[f"steps.filter.outputs.{key}"] = value
    context["needs.changes.result"] = validate_classification(context)
    outputs = job("changes").split("    steps:", 1)[0]
    for key in re.findall(r"^      (\w+):", outputs, re.MULTILINE):
        value = evaluate(expression(outputs, key), context)
        context[f"needs.changes.outputs.{key}"] = str(value).lower()
    return context


def gate(name, context, *, cancelled=False):
    """Evaluate the job guard, then run only the gate steps preceding checkout."""
    config, steps = job(name).split("    steps:\n", 1)
    needs = config.split("    needs: ", 1)[1].splitlines()[0].strip("[]").split(", ")
    prefixes = ("github.", *(f"needs.{dep}." for dep in needs))
    context = {key: value for key, value in context.items() if key.startswith(prefixes)}
    condition = expression(config, "if")
    # Actions adds success() unless the condition contains a status function.
    if not re.search(r"\b(always|cancelled)\(", condition):
        if cancelled or any(context.get(f"needs.{dep}.result") != "success" for dep in needs):
            return "skipped"
    if not evaluate(condition, context, cancelled):
        return "skipped"
    if name in (SUMMARY, LINUX, NATIVE):
        checks = steps.split("      - name: Checkout", 1)[0]
        for step in checks.split("      - name: ")[1:]:
            script = step.split("        run: ", 1)[1]
            if script.startswith(">-\n"):
                script = " ".join(script.splitlines()[1:])
            else:
                script = dedent(script.removeprefix("|\n"))
            script = re.sub(r"\$\{\{ (needs\.[\w.-]+) \}\}",
                            lambda m: context.get(m[1], ""), script)
            result = subprocess.run(["bash", "-e", "-c", script], capture_output=True)
            if result.returncode:
                return "failure"
    return "success"


class GateTests(unittest.TestCase):
    def test_events_and_paths(self):
        e2e = {VIEWER, RUNTIME, MATRIX, NATIVE, SUMMARY}
        gui = {"check-version", "gui-checks", VIEWER, LINUX}
        cross = set(CROSS)
        for event, branch, filters, labels, expected in [
            ("pull_request", "main", [], [], set()),
            ("pull_request", "main", ["e2e"], [], e2e),
            ("pull_request", "main", ["gui"], [], gui | e2e),
            ("pull_request", "main", ["gui"], ["build-cross-platform"], gui | e2e | cross),
            ("pull_request", "main", ["build"], [], gui | cross),
            ("pull_request", "main", ["chip_viewer"], [], e2e | cross | {"chip-viewer-rust", LINUX}),
            ("push", "main", ["gui"], [], gui | cross),
            ("push", "release/v1", ["gui"], [], gui | e2e | cross),
            ("schedule", "main", [], [], e2e),
            ("workflow_dispatch", "main", [], [], e2e | cross),
        ]:
            with self.subTest(event=event, branch=branch, filters=filters, labels=labels):
                context = context_for(event, branch, filters, labels)
                for name in ("check-version", "gui-checks", "chip-viewer-rust", VIEWER,
                             RUNTIME, MATRIX, NATIVE, SUMMARY, LINUX, *CROSS):
                    result = gate(name, context)
                    self.assertEqual(result, "success" if name in expected else "skipped", name)
                    context[f"needs.{name}.result"] = result
                pr = event == "pull_request"
                self.assertEqual(evaluate(expression(CI, "cancel-in-progress"), context), pr)
                for key, value in (("START_AFTER_STEP", "preplace" if pr else "filler"),
                                   ("THROUGH_STEP", "diff_sizing" if pr else "")):
                    setting = expression(job(MATRIX), "ECOS_E2E_CONCURRENCY_" + key)
                    self.assertEqual(evaluate(setting, context), value)

    def test_valid_classification(self):
        for filters in ((), FILTERS):
            with self.subTest(filters=filters):
                context = context_for(filters=filters)
                self.assertEqual(context["needs.changes.result"], "success")
                if "gui" not in filters:
                    self.assertEqual(gate(SUMMARY, context), "skipped")

    def test_bad_raw_classification_fails_product_and_skips_cross_platform_builds(self):
        for key in FILTERS:
            for value in (None, "", "invalid", "TRUE", "false "):
                for event, filters in [
                    ("pull_request", []),
                    ("pull_request", ["chip_viewer"]),
                    ("push", ["chip_viewer"]),
                    ("workflow_dispatch", []),
                ]:
                    with self.subTest(key=key, value=value, event=event, filters=filters):
                        context = context_for(event, filters=filters, raw_overrides={key: value})
                        self.assertEqual(context["needs.changes.result"], "failure")
                        self.assertEqual(gate(SUMMARY, context), "failure")
                        context["needs.check-version.result"] = gate("check-version", context)
                        for name in CROSS:
                            with self.subTest(job=name):
                                self.assertEqual(gate(name, context), "skipped")

    def test_failed_classification_blocks_appimage_when_viewer_was_requested(self):
        context = context_for(filters=["chip_viewer"], raw_overrides={"gui": None})
        for name in ("check-version", VIEWER):
            context[f"needs.{name}.result"] = gate(name, context)
            self.assertEqual(context[f"needs.{name}.result"], "skipped")
        self.assertEqual(gate(LINUX, context), "failure")
        self.assertEqual(gate(SUMMARY, context), "failure")

    def test_change_detection_must_succeed_and_make_an_explicit_decision(self):
        for changes, output in [
            ("failure", None), ("cancelled", None), ("failure", "false"),
            ("cancelled", "true"), ("success", None), ("success", ""), ("success", "invalid"),
        ]:
            with self.subTest(changes=changes, output=output):
                context = {"needs.changes.result": changes}
                if output is not None:
                    context["needs.changes.outputs.run_e2e"] = output
                # Even successful downstream results must not mask a bad decision.
                for name in (VIEWER, RUNTIME, MATRIX, NATIVE):
                    context[f"needs.{name}.result"] = "success"
                self.assertEqual(gate(SUMMARY, context, cancelled=changes == "cancelled"), "failure")

    def test_product_requires_every_dependency(self):
        for dependency in (VIEWER, RUNTIME, MATRIX, NATIVE):
            for result in ("failure", "cancelled", "skipped"):
                with self.subTest(dependency=dependency, result=result):
                    context = context_for(filters=["gui"])
                    for name in (VIEWER, RUNTIME, MATRIX, NATIVE):
                        context[f"needs.{name}.result"] = result if name == dependency else "success"
                    self.assertEqual(gate(SUMMARY, context), "failure")

    def test_skipped_viewer_is_only_valid_for_jobs_that_do_not_use_it(self):
        for path in ("build", "gui"):
            with self.subTest(path=path):
                context = context_for(filters=[path])
                context[f"needs.{VIEWER}.result"] = "skipped"
                context["needs.check-version.result"] = "success"
                context[f"needs.{RUNTIME}.result"] = "success" if path == "gui" else "skipped"
                self.assertEqual(gate(LINUX, context), "failure")
                for name in (NATIVE, SUMMARY):
                    self.assertEqual(gate(name, context), "failure" if path == "gui" else "skipped")

    def test_viewer_failure_blocks_both_required_checks(self):
        for filters in (["gui"], ["build"], []):
            for result in ("failure", "cancelled"):
                with self.subTest(filters=filters, result=result):
                    context = context_for(filters=filters)
                    context[f"needs.{VIEWER}.result"] = result
                    context["needs.check-version.result"] = "success"
                    context[f"needs.{RUNTIME}.result"] = "success"
                    for name in (SUMMARY, LINUX):
                        self.assertEqual(gate(name, context, cancelled=result == "cancelled"),
                                         "failure", name)
                    if "gui" in filters:
                        self.assertEqual(gate(NATIVE, context), "failure")

    def test_packaging_version_gate(self):
        for event, branch, path, required in [
            ("pull_request", "main", "chip_viewer", False),
            ("pull_request", "main", "gui", True),
            ("pull_request", "main", "build", True),
            ("pull_request", "main", "version", True),
            ("pull_request", "main", "ci", True),
            ("pull_request", "release/v1", "chip_viewer", True),
            ("push", "release/v1", "chip_viewer", True),
        ]:
            with self.subTest(event=event, branch=branch, path=path):
                # A GUI-only PR needs the label to exercise both cross-platform guards.
                labels = ["build-cross-platform"] if path == "gui" else []
                context = context_for(event, branch, [path], labels)
                self.assertEqual(context["needs.changes.outputs.run_version"], str(required).lower())
                self.assertEqual(gate("check-version", context), "success" if required else "skipped")
                context[f"needs.{VIEWER}.result"] = "success"
                for result in ("success", "skipped", "failure", "cancelled"):
                    with self.subTest(version=result):
                        context["needs.check-version.result"] = result
                        allowed = result == "success" or (not required and result == "skipped")
                        self.assertEqual(gate(LINUX, context), "success" if allowed else "failure")
                        for name in CROSS:
                            self.assertEqual(gate(name, context), "success" if allowed else "skipped", name)

    def test_packaging_requires_explicit_version_decision(self):
        for decision in (None, "", "invalid"):
            for result in ("success", "skipped"):
                with self.subTest(decision=decision, version=result):
                    context = context_for(filters=["chip_viewer"])
                    key = "needs.changes.outputs.run_version"
                    if decision is None:
                        del context[key]
                    else:
                        context[key] = decision
                    context[f"needs.{VIEWER}.result"] = "success"
                    context["needs.check-version.result"] = result
                    self.assertEqual(gate(LINUX, context), "failure")
                    for name in CROSS:
                        self.assertEqual(gate(name, context), "skipped", name)

    def test_cancellation_cannot_hide_required_version_failure(self):
        context = context_for(filters=["build"])
        context[f"needs.{VIEWER}.result"] = "success"
        for result in ("failure", "cancelled"):
            with self.subTest(version=result):
                context["needs.check-version.result"] = result
                self.assertEqual(gate(LINUX, context, cancelled=True), "failure")

    def test_cancellation_does_not_start_packaging_after_successful_builds(self):
        context = context_for(filters=["build"])
        context[f"needs.{VIEWER}.result"] = "success"
        context["needs.check-version.result"] = "success"
        for name in (LINUX, *CROSS):
            with self.subTest(job=name):
                self.assertEqual(gate(name, context, cancelled=True), "skipped")


class WorkflowTests(unittest.TestCase):
    def test_required_check_names(self):
        for key, name in {
            "check-version": "Check Version Consistency",
            "gui-checks": "GUI Checks",
            "chip-viewer-rust": "Chip Viewer Rust Checks",
            "build-appimage": "Build Linux AppImage",
            "e2e-desktop-flow-summary": "Product E2E",
        }.items():
            with self.subTest(job=key):
                self.assertIn(f"    name: {name}", job(key).splitlines())
        metadata = (WORKFLOWS / "pr-metadata.yml").read_text()
        self.assertIn("    name: Check Commit Messages", job("commit-message", metadata).splitlines())

    def test_release_still_builds_and_verifies_both_packages(self):
        release = job("build", (WORKFLOWS / "release.yml").read_text())
        self.assertIn("run: make setup\n", release)
        self.assertIn("run: make build\n", release)
        verify = release.split("- name: Verify Linux packages", 1)[1].split("- name:", 1)[0]
        self.assertIn("build/ECOS-Studio_*.AppImage", verify)
        self.assertIn("--appimage-version", verify)
        self.assertIn("build/ECOS-Studio_*.deb", verify)
        self.assertIn("dpkg-deb --info", verify)

    def test_lightweight_ci_packaging(self):
        build = job("build-appimage")
        self.assertIn("--linux AppImage", build)
        self.assertIn("PREBUILT_CHIP_VIEWER_BIN:", build)
        self.assertIn("bash .github/scripts/build-binaries.sh", build)
        self.assertNotIn("make setup", build)
        self.assertNotIn("make build", build)
        self.assertNotIn("submodules: recursive", build)
        self.assertNotIn("submodules: recursive", job("check-version"))
        self.assertIn("submodule update --init ecc\n", job("check-version"))

    def test_matrix_runs_independently_of_viewer_build(self):
        matrix = job(MATRIX)
        self.assertNotIn("build-chip-viewer-linux", matrix)
        self.assertIn("journey: [rtl2gds, cli-flow, flow-concurrency, gui-p0]", matrix)

    def test_shared_viewer_consumers_restore_permissions(self):
        for name, variable in (("build-appimage", "PREBUILT_CHIP_VIEWER_BIN"),
                               ("e2e-native-editing", "ECOS_CHIP_VIEWER_BIN")):
            with self.subTest(job=name):
                steps = job(name).split("    steps:\n", 1)[1]
                download = steps.index("name: chip-viewer-native-linux-x86_64")
                chmod = steps.index('chmod +x "$RUNNER_TEMP/chip-viewer/chip-viewer-native"')
                self.assertLess(download, chmod)
                self.assertLess(chmod, steps.index(variable))

    def test_ci_appimage_requires_both_packaged_executables(self):
        step = job("build-appimage").split("- name: Verify AppImage Artifact", 1)[1]
        script = dedent(step.split("run: |", 1)[1].split("\n      - name:", 1)[0])
        with tempfile.TemporaryDirectory() as tmp:
            build = Path(tmp) / "build"
            build.mkdir()
            app = build / "ECOS-Studio_test.AppImage"
            app.write_text("""#!/bin/bash
set -eu
if [[ "$1" == --appimage-version ]]; then exit 0; fi
test "$1" = --appimage-extract
mkdir -p squashfs-root/resources/binaries
echo binary > "squashfs-root/$2"
if [[ "$2" != "resources/binaries/$BROKEN" ]]; then chmod +x "squashfs-root/$2"; fi
""")
            app.chmod(0o755)
            for broken in ("ecosup", "chip-viewer-native", ""):
                with self.subTest(broken=broken):
                    result = subprocess.run(
                        ["bash", "-c", script], cwd=tmp, capture_output=True, text=True,
                        env={"TMPDIR": tmp, "BROKEN": broken},
                    )
                    self.assertEqual(result.returncode == 0, not broken, result.stderr)
                    self.assertEqual(list(Path(tmp).iterdir()), [build])
