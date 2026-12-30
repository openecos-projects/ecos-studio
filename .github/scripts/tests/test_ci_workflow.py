"""Workflow contracts checked by the bare Python ECC runtime job."""

import ast
from itertools import product
from pathlib import Path
import re
import subprocess
import tempfile
from textwrap import dedent
import unittest


WORKFLOWS = Path(__file__).parents[2] / "workflows"
ACTIONS = WORKFLOWS.parent / "actions"
CI = (WORKFLOWS / "ci.yml").read_text()
RELEASE = WORKFLOWS / "release.yml"
DIST = "ecos/gui/apps/desktop-electron/dist"


def job(name, workflow=CI):
    """Read one job by its two-space heading without a YAML dependency."""
    jobs = workflow.split("\njobs:\n", 1)[1]
    start = re.search(rf"^  {re.escape(name)}:\n", jobs, re.MULTILINE)
    if not start:
        raise AssertionError(f"Missing job: {name}")
    return re.split(r"^  \S", jobs[start.end():], maxsplit=1, flags=re.MULTILINE)[0]


SUMMARY = "e2e-desktop-flow-summary"
BUNDLES = "build-electron-bundles"
VIEWER = "build-chip-viewer-linux"
RUNTIME = "ecc-runtime"
MATRIX = "e2e-desktop-flow"
NATIVE = "e2e-native-editing"
LINUX = "build-appimage"
CROSS = ("build-macos", "build-windows")
FILTERS = ("version", "gui", "packaging", "chip_viewer", "build", "ci", "e2e")
DECISIONS = ("run_e2e", "run_flow_e2e", "run_native_e2e")
DEPENDENCIES = (VIEWER, BUNDLES, RUNTIME, MATRIX, NATIVE)


def step(name, title):
    return job(name).split(f"      - name: {title}\n", 1)[1].split("      - name:", 1)[0]


def expression(text, key):
    """Extract an inline or folded Actions expression."""
    pattern = r"^ +" + re.escape(key) + r": (?:>-\s*)?\$\{\{(.*?)\}\}"
    match = re.search(pattern, text, re.MULTILINE | re.DOTALL)
    if not match:
        raise AssertionError(f"Missing expression: {key}")
    return " ".join(match[1].split())


def evaluate(source, context, cancelled=False):
    """Interpret only the operators and functions used in CI gates, without eval."""
    source = re.sub(r"\b(?:github|needs|steps|matrix)\.[\w.*-]+", r"ref('\g<0>')", source)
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


def run_step(text, context, *, prelude="", env=None):
    """Run a workflow Bash step with its actual env bindings and needs references."""
    bindings, script = text.split("        run: ", 1)
    variables = {
        key: evaluate(expression(bindings, key), context)
        for key in re.findall(r"^          (\w+): \$\{\{", bindings, re.MULTILINE)
    }
    variables.update(env or {})
    script = dedent(script.removeprefix("|\n"))
    script = re.sub(r"\$\{\{ (needs\.[\w.-]+) \}\}", lambda m: context.get(m[1], ""), script)
    return subprocess.run(["bash", "-e", "-c", prelude + "\n" + script], env=variables,
                          capture_output=True, text=True)


def change_outputs(event, branch, filters, labels, raw_overrides=None):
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
    outputs = job("changes").split("    steps:", 1)[0]
    # Sibling job outputs are not available while Actions evaluates this mapping.
    values = {key: evaluate(expression(outputs, key), context)
              for key in re.findall(r"^      (\w+):", outputs, re.MULTILINE)}
    for key, value in values.items():
        context[f"needs.changes.outputs.{key}"] = str(value).lower()
    return context


def context_for(event="pull_request", branch="main", filters=(), labels=(), *, raw_overrides=None):
    context = change_outputs(event, branch, filters, labels, raw_overrides)
    validation = run_step(step("changes", "Validate Change Classification"), context)
    context["needs.changes.result"] = "failure" if validation.returncode else "success"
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
    checks = steps.split("      - name: Checkout", 1)[0]
    for check in checks.split("      - name: ")[1:]:
        if run_step(check, context).returncode:
            return "failure"
    return "success"


class GateTests(unittest.TestCase):
    def test_decisions_for_every_filter_combination(self):
        events = [
            ("pull_request", "main", ()),
            ("pull_request", "main", ("unrelated",)),
            ("pull_request", "main", ("build-cross-platform",)),
            ("pull_request", "release/v1", ()),
            ("push", "main", ()),
            ("push", "release/v1", ()),
            ("workflow_dispatch", "main", ()),
            ("schedule", "main", ()),
        ]
        for flags in product((False, True), repeat=len(FILTERS)):
            paths = {key for key, enabled in zip(FILTERS, flags) if enabled}
            for event, branch, labels in events:
                with self.subTest(event=event, branch=branch, labels=labels, paths=paths):
                    context = change_outputs(event, branch, paths, labels)
                    auto = event in ("schedule", "workflow_dispatch")
                    eligible = (event, branch) != ("push", "main")
                    flow = eligible and (auto or bool(paths & {"gui", "version", "e2e", "ci"}))
                    native = flow or (eligible and "chip_viewer" in paths)
                    bundle = auto or bool(paths - {"packaging"}) or (
                        event == "pull_request" and
                        (branch.startswith("release/v") or "packaging" in paths or "build-cross-platform" in labels)
                    )
                    for key, expected in zip((*DECISIONS, "run_electron_bundle"),
                                             (flow or native, flow, native, bundle)):
                        self.assertEqual(context[f"needs.changes.outputs.{key}"], str(expected).lower(), key)

    def test_events_and_paths(self):
        e2e = set(DEPENDENCIES) | {SUMMARY}
        gui = {"check-version", "gui-checks", VIEWER, BUNDLES, LINUX}
        cross = set(CROSS)
        for event, branch, filters, labels, expected in [
            ("pull_request", "main", [], [], set()),
            ("pull_request", "main", ["e2e"], [], e2e),
            ("pull_request", "main", ["gui"], [], gui | e2e),
            ("pull_request", "main", ["gui"], ["build-cross-platform"], gui | e2e | cross),
            ("pull_request", "main", [], ["build-cross-platform"], cross | {BUNDLES}),
            ("pull_request", "release/v1", [], [], cross | {BUNDLES, "check-version"}),
            ("pull_request", "main", ["packaging"], [], cross | {BUNDLES}),
            ("pull_request", "main", ["build"], [], gui | cross),
            ("pull_request", "main", ["version"], [], (gui - {"gui-checks"}) | e2e | cross),
            ("pull_request", "main", ["ci"], [], gui | e2e | cross | {"chip-viewer-rust"}),
            ("pull_request", "main", ["chip_viewer"], [], (e2e - {MATRIX}) | cross | {"chip-viewer-rust", LINUX}),
            ("pull_request", "main", ["gui", "chip_viewer"], [], gui | e2e | cross | {"chip-viewer-rust"}),
            ("push", "main", ["chip_viewer"], [], cross | {VIEWER, BUNDLES, LINUX, "chip-viewer-rust"}),
            ("push", "main", ["gui"], [], gui | cross),
            ("push", "release/v1", ["gui"], [], gui | e2e | cross),
            ("schedule", "main", [], [], e2e),
            ("workflow_dispatch", "main", [], [], e2e | cross),
        ]:
            with self.subTest(event=event, branch=branch, filters=filters, labels=labels):
                context = context_for(event, branch, filters, labels)
                for name in ("check-version", "gui-checks", "chip-viewer-rust",
                             *DEPENDENCIES, SUMMARY, LINUX, *CROSS):
                    result = gate(name, context)
                    self.assertEqual(result, "success" if name in expected else "skipped", name)
                    context[f"needs.{name}.result"] = result
                pr = event == "pull_request"
                self.assertEqual(evaluate(expression(CI, "cancel-in-progress"), context), pr)
                self.assertEqual(evaluate(expression(job(MATRIX), "ECOS_E2E_CLI_THROUGH_STEP"), context),
                                 "diff_sizing" if pr else "")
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
                        for name in ("check-version", BUNDLES):
                            context[f"needs.{name}.result"] = gate(name, context)
                        for name in CROSS:
                            with self.subTest(job=name):
                                self.assertEqual(gate(name, context), "skipped")

    def test_failed_classification_blocks_appimage_when_viewer_was_requested(self):
        context = context_for(filters=["chip_viewer"], raw_overrides={"gui": None})
        for name in ("check-version", VIEWER, BUNDLES):
            context[f"needs.{name}.result"] = gate(name, context)
            self.assertEqual(context[f"needs.{name}.result"], "skipped")
        self.assertEqual(gate(LINUX, context), "failure")
        self.assertEqual(gate(SUMMARY, context), "failure")

    def test_change_detection_must_succeed_and_make_an_explicit_decision(self):
        for filters in ([], ["gui"], ["chip_viewer"]):
            context = context_for(filters=filters)
            for name in DEPENDENCIES:
                context[f"needs.{name}.result"] = "success"
            for changes in ("failure", "cancelled", "skipped"):
                with self.subTest(filters=filters, changes=changes):
                    bad = {**context, "needs.changes.result": changes}
                    self.assertEqual(gate(SUMMARY, bad, cancelled=changes == "cancelled"), "failure")
            for key in DECISIONS:
                for value in (None, "", "invalid", "TRUE", "false "):
                    with self.subTest(filters=filters, key=key, value=value):
                        bad = context.copy()
                        output = f"needs.changes.outputs.{key}"
                        if value is None:
                            del bad[output]
                        else:
                            bad[output] = value
                        self.assertEqual(gate(SUMMARY, bad), "failure")

    def test_product_decisions_must_agree_and_unused_jobs_may_only_skip_or_succeed(self):
        context = context_for()
        for name in DEPENDENCIES:
            context[f"needs.{name}.result"] = "success"
        for overall, flow, native in product((False, True), repeat=3):
            with self.subTest(overall=overall, flow=flow, native=native):
                for key, value in zip(DECISIONS, (overall, flow, native)):
                    context[f"needs.changes.outputs.{key}"] = str(value).lower()
                if overall != (flow or native):
                    self.assertEqual(gate(SUMMARY, context), "failure")
                elif not overall:
                    self.assertEqual(gate(SUMMARY, context), "skipped")
                else:
                    self.assertEqual(gate(SUMMARY, context), "success")
                    for name, required in ((MATRIX, flow), (NATIVE, native), (VIEWER, native)):
                        for result in ("skipped", "failure", "cancelled", ""):
                            changed = {**context, f"needs.{name}.result": result}
                            allowed = not required and result == "skipped"
                            self.assertEqual(gate(SUMMARY, changed), "success" if allowed else "failure", name)

    def test_product_requires_every_dependency(self):
        for dependency in DEPENDENCIES:
            for result in ("failure", "cancelled", "skipped"):
                with self.subTest(dependency=dependency, result=result):
                    context = context_for(filters=["gui"])
                    for name in DEPENDENCIES:
                        context[f"needs.{name}.result"] = result if name == dependency else "success"
                    self.assertEqual(gate(SUMMARY, context), "failure")
                    if dependency == RUNTIME:
                        for name in (NATIVE, MATRIX):
                            self.assertEqual(gate(name, context), "skipped")

    def test_artifact_gates(self):
        for path, dependency, result in product(
            ("gui", "build", "chip_viewer", "docs"), (VIEWER, BUNDLES), ("failure", "cancelled", "skipped")
        ):
            with self.subTest(path=path, dependency=dependency, result=result):
                # Unrelated docs plus a cross-platform label need bundles but not E2E or AppImage.
                context = context_for(filters=[path], labels=["build-cross-platform"])
                context["needs.check-version.result"] = "success"
                for name in DEPENDENCIES:
                    context[f"needs.{name}.result"] = result if name == dependency else "success"
                e2e = path in ("gui", "chip_viewer")
                for name in (MATRIX, NATIVE):
                    expected = "success" if name == MATRIX and dependency == VIEWER else "failure"
                    if not e2e or (name == MATRIX and path == "chip_viewer"):
                        expected = "skipped"
                    self.assertEqual(gate(name, context), expected, name)
                for name in CROSS:
                    self.assertEqual(gate(name, context), "skipped" if dependency == BUNDLES else "success", name)
                summary_skips = not e2e and dependency == VIEWER and result == "skipped"
                linux_skips = path == "docs" and dependency == VIEWER and result == "skipped"
                self.assertEqual(gate(SUMMARY, context), "skipped" if summary_skips else "failure")
                self.assertEqual(gate(LINUX, context), "skipped" if linux_skips else "failure")
                if result == "cancelled":
                    for name in (SUMMARY, LINUX):
                        self.assertEqual(gate(name, context, cancelled=True), "failure", name)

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
                context[f"needs.{BUNDLES}.result"] = "success"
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
                    context[f"needs.{BUNDLES}.result"] = "success"
                    context["needs.check-version.result"] = result
                    self.assertEqual(gate(LINUX, context), "failure")
                    for name in CROSS:
                        self.assertEqual(gate(name, context), "skipped", name)

    def test_cancellation_cannot_hide_required_version_failure(self):
        context = context_for(filters=["build"])
        context[f"needs.{VIEWER}.result"] = "success"
        context[f"needs.{BUNDLES}.result"] = "success"
        for result in ("failure", "cancelled"):
            with self.subTest(version=result):
                context["needs.check-version.result"] = result
                self.assertEqual(gate(LINUX, context, cancelled=True), "failure")

    def test_cancellation_does_not_start_e2e_or_packaging_after_successful_builds(self):
        context = context_for(filters=["gui"], labels=["build-cross-platform"])
        for dependency in (VIEWER, BUNDLES, RUNTIME, "check-version"):
            context[f"needs.{dependency}.result"] = "success"
        for name in (MATRIX, NATIVE, LINUX, *CROSS):
            with self.subTest(job=name):
                self.assertEqual(gate(name, context), "success")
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
        release = job("build", RELEASE.read_text())
        self.assertIn("run: make setup\n", release)
        self.assertIn("run: make build\n", release)
        verify = release.split("- name: Verify Linux packages", 1)[1].split("- name:", 1)[0]
        self.assertIn("build/ECOS-Studio_*.AppImage", verify)
        self.assertIn("--appimage-version", verify)
        self.assertIn("build/ECOS-Studio_*.deb", verify)
        self.assertIn("dpkg-deb --info", verify)

    def test_gui_filter_includes_renderer_docs(self):
        gui = job("changes").split("            gui:\n", 1)[1].split("            packaging:", 1)[0]
        self.assertIn("- 'ecos/docs/user-guide.md'", gui)
        self.assertIn("- 'ecos/docs/asset/**'", gui)

    def test_linux_runtime_packages_are_ci_only(self):
        deps = (ACTIONS / "install-gui-linux-deps/action.yml").read_text()
        self.assertIn("default: 'dev'", deps.split("  mode:", 1)[1].split("  extra-packages:", 1)[0])
        self.assertIn("xauth", deps)
        release = job("build", RELEASE.read_text()).split("uses: ./.github/actions/install-gui-linux-deps", 1)[1]
        self.assertNotIn("mode:", release.split("- name:", 1)[0])
        for name, packages in {
            "gui-checks": "xvfb libasound2",
            LINUX: "jq",
            MATRIX: "xvfb jq lbzip2",
            NATIVE: ("xvfb jq lbzip2 at-spi2-core dbus python3-gi gir1.2-atspi-2.0 libx11-protocol-perl "
                     "libgl1-mesa-dri libgl1 libegl1 libegl-mesa0 libglib2.0-bin libxkbcommon-x11-0"),
        }.items():
            with self.subTest(job=name):
                install = step(name, "Install Linux GUI Dependencies")
                self.assertIn("uses: ./.github/actions/install-gui-linux-deps", install)
                self.assertIn("mode: runtime", install)
                extra = install.split("extra-packages:", 1)[1].strip().removeprefix(">-")
                self.assertCountEqual(extra.split(), packages.split())

    def test_gui_checks_report_both_channels_and_propagate_failures(self):
        static = step("gui-checks", "Run GUI Static Checks and Build")
        self.assertEqual(static.count("$!"), 2)
        commands = ["typecheck", "lint", "fmt:check", "desktop:build"]
        stub = '''pnpm() {
          test "$1" = run
          echo "$2"
          if [[ "$2" == "$FAIL" ]]; then return 17; fi
        }'''
        for fail in ("", *commands):
            with self.subTest(fail=fail), tempfile.TemporaryDirectory() as tmp:
                result = run_step(static, {}, prelude=stub, env={"FAIL": fail, "RUNNER_TEMP": tmp})
                self.assertEqual(result.returncode, 17 if fail else 0, result.stderr)
                # A failed typecheck must not interrupt the independent build channel.
                expected = commands[:commands.index(fail) + 1] if fail in commands[1:] else commands
                self.assertEqual(result.stdout.splitlines(), expected)
        gui = job("gui-checks")
        self.assertLess(gui.index(static), gui.index("pnpm run test"))
        self.assertLess(gui.index("pnpm run test"), gui.index("xvfb-run --auto-servernum pnpm run desktop:smoke"))

    def test_cached_viewer_builds(self):
        action = (ACTIONS / "build-chip-viewer-cached/action.yml").read_text()
        self.assertNotIn("restore-keys", action)
        self.assertIn("git rev-parse HEAD:ecos/chip-viewer", action)
        self.assertIn("^[0-9a-fA-F]{40}$", action)
        self.assertIn("uses: actions/cache/restore@v4", action)
        self.assertIn("key: chip-viewer-bin-v1-${{ runner.os }}-${{ runner.arch }}-${{ inputs.ci-fast-release }}-"
                      "${{ hashFiles('.github/actions/setup-rust-cache/action.yml', "
                      "'.github/actions/build-chip-viewer-cached/action.yml') }}-${{ steps.meta.outputs.sha }}", action)
        self.assertIn("uses: actions/cache/save@v4", action)
        self.assertIn("key: ${{ steps.bin_cache.outputs.cache-primary-key }}", action)
        verify = action.index("- name: Verify Chip Viewer Binary")
        save = action.index("- name: Save Chip Viewer Binary")
        self.assertLess(action.index("cargo build --release"), verify)
        self.assertLess(verify, save)
        self.assertNotIn("if:", action[verify:save])
        self.assertIn("name: chip-viewer-native-linux-x86_64", step(VIEWER, "Upload Native Chip Viewer"))
        for name in (VIEWER, *CROSS):
            with self.subTest(job=name):
                binary = "chip-viewer-native.exe" if name == "build-windows" else "chip-viewer-native"
                build = step(name, "Build Native Chip Viewer")
                self.assertIn("uses: ./.github/actions/build-chip-viewer-cached", build)
                self.assertIn(f"          binary-name: {binary}", build.splitlines())
                self.assertIn("ci-fast-release: 'true'", build)
                self.assertNotIn("setup-rust-cache", job(name))
                self.assertNotIn("cargo build", job(name))

    def test_electron_bundle_cache_inputs(self):
        meta = step(BUNDLES, "Resolve Electron Bundle Inputs")
        self.assertIn("git rev-parse HEAD:ecos/gui", meta)
        self.assertIn("git rev-parse HEAD:ecos/docs", meta)
        stub = '''git() {
          case "$2" in
            HEAD:ecos/gui) echo "$GUI" ;;
            HEAD:ecos/docs) echo "$DOCS" ;;
            *) return 1 ;;
          esac
        }'''
        for key, invalid in product(("GUI", "DOCS"), ("", "1" * 39, "z" * 40, "0" * 41, None)):
            with self.subTest(key=key, invalid=invalid), tempfile.TemporaryDirectory() as tmp:
                output = Path(tmp) / "output"
                env = {"GUI": "a" * 40, "DOCS": "2" * 40, "GITHUB_OUTPUT": str(output)}
                if invalid is not None:
                    env[key] = invalid
                result = run_step(meta, {}, prelude=stub, env=env)
                self.assertEqual(result.returncode == 0, invalid is None, result.stderr)
                if invalid is None:
                    self.assertEqual(output.read_text().splitlines(), [f"gui_sha={env['GUI']}", f"docs_sha={env['DOCS']}"])

    def test_electron_bundle_cache_and_artifact(self):
        restore = step(BUNDLES, "Restore Electron Bundles Cache")
        self.assertNotIn("restore-keys", job(BUNDLES))
        self.assertIn("uses: actions/cache/restore@v4", restore)
        self.assertIn(f"path: {DIST}", restore)
        self.assertIn("key: electron-dist-v1-${{ hashFiles('ecos/gui/.nvmrc', '.github/actions/setup-node-pnpm/action.yml') }}-"
                      "${{ steps.meta.outputs.gui_sha }}-${{ steps.meta.outputs.docs_sha }}", restore)
        for title, command in {
            "Set Up Node.js": "uses: ./.github/actions/setup-node-pnpm",
            "Install Dependencies": "run: pnpm install --frozen-lockfile",
            "Build Electron Bundles": "run: pnpm run desktop:build",
            "Save Electron Bundles Cache": "uses: actions/cache/save@v4",
        }.items():
            build = step(BUNDLES, title)
            self.assertIn(command, build)
            self.assertEqual(expression(build, "if"), "steps.dist_cache.outputs.cache-hit != 'true'")
        save = step(BUNDLES, "Save Electron Bundles Cache")
        self.assertIn("key: ${{ steps.dist_cache.outputs.cache-primary-key }}", save)
        self.assertIn(f"path: {DIST}", save)
        verify = step(BUNDLES, "Verify Electron Bundles")
        self.assertNotIn("if:", verify)
        self.assertIn("working-directory: ecos/gui/apps/desktop-electron", verify)
        for path in ("main/index.js", "main/runnerEntry.js", "preload/index.cjs", "renderer/index.html"):
            self.assertIn(f"test -s dist/{path}", verify)
        upload = step(BUNDLES, "Upload Electron Bundles")
        self.assertNotIn("if:", upload)
        self.assertIn("uses: actions/upload-artifact@v4", upload)
        self.assertIn("name: electron-bundles", upload)
        self.assertIn(f"path: {DIST}", upload)
        self.assertIn("if-no-files-found: error", upload)
        self.assertIn("retention-days: 1", upload)
        bundles = job(BUNDLES)
        self.assertLess(bundles.index(step(BUNDLES, "Build Electron Bundles")), bundles.index(verify))
        self.assertLess(bundles.index(verify), bundles.index(save))
        self.assertLess(bundles.index(verify), bundles.index(upload))
        self.assertLess(bundles.index(save), bundles.index(upload))
        for name in (MATRIX, NATIVE, LINUX, *CROSS):
            with self.subTest(job=name):
                download = step(name, "Download Electron Bundles")
                self.assertIn("uses: actions/download-artifact@v4", download)
                self.assertIn("name: electron-bundles", download)
                self.assertIn(f"path: {DIST}", download)
                self.assertNotRegex(job(name), r"pnpm .*run (?:desktop:)?build\b")

    def test_windows_builder_cache_resolves_local_app_data(self):
        resolve = step("build-windows", "Resolve Electron Builder Cache Path")
        self.assertIn("shell: pwsh", resolve)
        self.assertIn(r"Join-Path $env:LOCALAPPDATA 'electron-builder\Cache'", resolve)
        self.assertIn('"path=$cache" >> $env:GITHUB_OUTPUT', resolve)
        cache = step("build-windows", "Cache Electron Builder Tools")
        self.assertIn("uses: actions/cache@v4", cache)
        self.assertIn("path: ${{ steps.builder_cache.outputs.path }}", cache)
        self.assertIn("${{ runner.os }}-${{ runner.arch }}-"
                      "${{ hashFiles('ecos/gui/pnpm-lock.yaml', 'ecos/gui/apps/desktop-electron/electron-builder.yml') }}", cache)
        self.assertNotIn("%LOCALAPPDATA%", job("build-windows"))

    def test_native_editing_slices(self):
        native = job(NATIVE)
        self.assertIn("name: E2E Desktop Flow (gcd, native-editing, ${{ matrix.slice }})", native)
        self.assertIn("fail-fast: false", native)
        self.assertIn("slice: [wire-pdn, macro-ipc]", native)
        self.assertIn("name: e2e-flow-workspace-gcd-native-editing-${{ matrix.slice }}", native)
        run = step(NATIVE, "Run Native Editing Journeys")
        command = ("--auto-servernum pnpm --filter @ecos-studio/desktop-electron "
                   "exec vitest run --config vitest.e2e.config.ts").split()
        for value, files in {
            "wire-pdn": ["e2e/wire-pdn-editing.e2e.ts"],
            "macro-ipc": ["e2e/manual-macro-placement.e2e.ts", "e2e/chip-viewer-native-ipc.e2e.ts"],
            "unknown": [],
            "": [],
        }.items():
            with self.subTest(slice=value):
                result = run_step(run, {"matrix.slice": value}, prelude='xvfb-run() { echo "$@"; }')
                self.assertEqual(result.returncode, 0 if files else 1, result.stderr)
                self.assertEqual(result.stdout.split(), command + files if files else [])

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
