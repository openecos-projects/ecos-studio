"""Workflow contracts checked by the bare Python ECC runtime job."""

import ast
from functools import lru_cache
from itertools import combinations, product
import json
from pathlib import Path
import re
import subprocess
import tempfile
from textwrap import dedent
import unittest


REPO_ROOT = Path(__file__).parents[3]
WORKFLOWS = Path(__file__).parents[2] / "workflows"
ACTIONS = WORKFLOWS.parent / "actions"
CI = (WORKFLOWS / "ci.yml").read_text()
RELEASE = WORKFLOWS / "release.yml"
DESKTOP_PACKAGE_JSON = REPO_ROOT / "ecos/gui/apps/desktop-electron/package.json"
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
GUI_P0 = "e2e-gui-p0"
MATRIX = "e2e-desktop-flow"
NATIVE = "e2e-native-editing"
LINUX = "build-appimage"
CROSS = ("build-macos", "build-windows")

FILTER_KEYS = (
    "version",
    "gui",
    "gui_docs",
    "agent",
    "packaging",
    "chip_viewer",
    "build",
    "ci",
    "e2e_shared",
    "e2e_gui_p0",
    "e2e_flow",
    "e2e_native",
)
SCOPE_KEYS = ("gui_product", "gui_flow", "gui_native", "e2e_shared_files")
ALL_FILTERS = FILTER_KEYS + SCOPE_KEYS
E2E_DECISIONS = ("run_e2e", "run_gui_p0_e2e", "run_flow_e2e", "run_native_e2e")
ALL_DECISIONS = (
    "run_version",
    *E2E_DECISIONS,
    "run_appimage",
    "run_chip_viewer_linux",
    "run_electron_bundle",
)
DEPENDENCIES = (VIEWER, BUNDLES, RUNTIME, GUI_P0, MATRIX, NATIVE)

CURATED_PIXEL_TESTS = (
    "canvas_pipeline_accepts_visibility_uniforms",
    "staged_reveal_preserves_background_at_uncovered_samples_in_both_draw_orders",
    "test_canvas_3d_render_pass_execution_all_styles",
    "test_grid_vbo_and_pipeline_creation",
    "interaction_preserves_every_fill_pattern_pixel",
)


def step(name, title):
    return job(name).split(f"      - name: {title}\n", 1)[1].split("      - name:", 1)[0]


def expression(text, key):
    """Extract an inline or folded Actions expression."""
    pattern = r"^ +" + re.escape(key) + r": (?:>-\s*)?\$\{\{(.*?)\}\}"
    match = re.search(pattern, text, re.MULTILINE | re.DOTALL)
    if not match:
        raise AssertionError(f"Missing expression: {key}")
    return " ".join(match[1].split())


@lru_cache(maxsize=None)
def _parse_expression(source):
    source = re.sub(r"\b(?:github|needs|steps|matrix)\.[\w.*-]+", r"ref('\g<0>')", source)
    source = source.replace("&&", " and ").replace("||", " or ")
    source = re.sub(r"!(?!=)", " not ", source).strip()
    return ast.parse(source, mode="eval").body


def evaluate(source, context, cancelled=False):
    """Interpret only the operators and functions used in CI gates, without eval."""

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

    return visit(_parse_expression(source))


def run_step(text, context, *, prelude="", env=None):
    """Run a workflow Bash step with its actual env bindings and needs references."""
    bindings, script = text.split("        run: ", 1)
    variables = {
        key: evaluate(expression(bindings, key), context)
        for key in re.findall(r"^          (\w+): \$\{\{", bindings, re.MULTILINE)
    }
    variables.update(env or {})
    script = dedent(script.removeprefix("|\n").removeprefix(">-\n"))
    script = re.sub(r"\$\{\{ (needs\.[\w.-]+) \}\}", lambda m: context.get(m[1], ""), script)
    return subprocess.run(["bash", "-e", "-c", prelude + "\n" + script], env=variables,
                          capture_output=True, text=True)


def parse_paths_filter_block(step_title):
    """Parse a dorny/paths-filter YAML block from the changes job."""
    block = step("changes", step_title).split("          filters: |\n", 1)[1]
    filters = {}
    current = None
    for line in block.splitlines():
        if not line.strip():
            continue
        if not line.startswith("            "):
            break
        key_match = re.match(r"^            ([a-z0-9_]+):\s*$", line)
        if key_match:
            current = key_match[1]
            filters[current] = []
            continue
        item_match = re.match(r"^              - '([^']+)'\s*$", line)
        if item_match and current is not None:
            filters[current].append(item_match[1])
            continue
        raise AssertionError(f"Unexpected paths-filter line in {step_title}: {line!r}")
    return filters


@lru_cache(maxsize=None)
def _compile_picomatch_positive(pattern):
    """Translate a plain picomatch glob (dot=True, no braces/extglobs) to regex."""
    regex = [r"\A"]
    i = 0
    n = len(pattern)
    while i < n:
        if pattern.startswith("/**/", i):
            regex.append(r"/(?:.*/)?")
            i += 4
        elif i == 0 and pattern.startswith("**/"):
            regex.append(r"(?:.*/)?")
            i += 3
        elif pattern.startswith("/**", i) and i + 3 == n:
            regex.append(r"/.*")
            i += 3
        elif pattern.startswith("**", i):
            regex.append(r".*")
            i += 2
        elif pattern[i] == "*":
            regex.append(r"[^/]*")
            i += 1
        elif pattern[i] == "?":
            regex.append(r"[^/]")
            i += 1
        else:
            regex.append(re.escape(pattern[i]))
            i += 1
    regex.append(r"\Z")
    return re.compile("".join(regex))


def picomatch_match(pattern, path):
    if pattern.startswith("!"):
        return not _compile_picomatch_positive(pattern[1:]).match(path)
    return bool(_compile_picomatch_positive(pattern).match(path))


def classify_paths(files):
    """Evaluate both dorny/paths-filter steps against a list of repo-relative paths."""
    some_filters = parse_paths_filter_block("Classify Changed Files")
    every_filters = parse_paths_filter_block("Classify GUI Subdomain Scope")
    matched = set()
    for key, patterns in some_filters.items():
        if any(any(picomatch_match(pattern, path) for pattern in patterns) for path in files):
            matched.add(key)
    for key, patterns in every_filters.items():
        if any(all(picomatch_match(pattern, path) for pattern in patterns) for path in files):
            matched.add(key)
    return matched


def _raw_step_prefix(key):
    return "steps.gui_scope.outputs" if key in SCOPE_KEYS else "steps.filter.outputs"


def change_outputs(event, branch, filters, labels, raw_overrides=None):
    context = {
        "github.event_name": event,
        "github.ref": "refs/pull/1/merge" if event == "pull_request" else f"refs/heads/{branch}",
        "github.base_ref": branch if event == "pull_request" else "",
        "github.event.pull_request.labels.*.name": labels,
    }
    raw = {key: str(key in filters).lower() for key in ALL_FILTERS}
    raw.update(raw_overrides or {})
    for key, value in raw.items():
        if value is not None:
            context[f"{_raw_step_prefix(key)}.{key}"] = value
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


def expected_decisions(event, branch, paths, labels):
    is_pr = event == "pull_request"
    is_push = event == "push"
    is_release_pr = is_pr and branch.startswith("release/v")
    is_release_push = is_push and branch.startswith("release/v")
    auto = event in ("schedule", "workflow_dispatch")
    force_full_e2e = auto or is_release_pr or is_release_push or (is_pr and "run-full-e2e" in labels)
    eligible = (event, branch) != ("push", "main")

    run_version = (
        branch.startswith("release/v")
        or bool(paths & {"gui", "version", "build", "ci"})
    )
    run_gui_p0 = eligible and (
        force_full_e2e
        or bool(paths & {"gui_product", "gui_docs", "agent", "e2e_shared", "e2e_shared_files", "e2e_gui_p0", "version", "ci"})
    )
    run_flow = eligible and (
        force_full_e2e
        or bool(paths & {"gui_flow", "agent", "e2e_shared", "e2e_shared_files", "e2e_flow", "version", "ci"})
    )
    run_native = eligible and (
        force_full_e2e
        or bool(paths & {"gui_native", "chip_viewer", "agent", "e2e_shared", "e2e_shared_files", "e2e_native", "version", "ci"})
    )
    run_e2e = run_gui_p0 or run_flow or run_native
    run_appimage = (
        event == "workflow_dispatch"
        or (is_push and (
            is_release_push
            or bool(paths & {
                "gui_product", "gui_docs", "agent", "packaging", "chip_viewer", "version", "build", "ci",
            })
        ))
        or (is_pr and (
            is_release_pr
            or bool(paths & {"packaging", "chip_viewer", "version", "build", "ci"})
            or "build-cross-platform" in labels
            or "run-full-e2e" in labels
        ))
    )
    run_viewer = run_native or run_appimage
    run_bundle = run_e2e or run_appimage
    return {
        "run_version": run_version,
        "run_e2e": run_e2e,
        "run_gui_p0_e2e": run_gui_p0,
        "run_flow_e2e": run_flow,
        "run_native_e2e": run_native,
        "run_appimage": run_appimage,
        "run_chip_viewer_linux": run_viewer,
        "run_electron_bundle": run_bundle,
    }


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
    def test_decisions_for_filter_combinations(self):
        events = [
            ("pull_request", "main", ()),
            ("pull_request", "main", ("unrelated",)),
            ("pull_request", "main", ("build-cross-platform",)),
            ("pull_request", "main", ("run-full-e2e",)),
            ("pull_request", "release/v1", ()),
            ("push", "main", ()),
            ("push", "release/v1", ()),
            ("workflow_dispatch", "main", ()),
            ("schedule", "main", ()),
        ]
        path_sets = [
            set(),
            set(ALL_FILTERS),
            *({key} for key in ALL_FILTERS),
            *(set(pair) for pair in combinations(ALL_FILTERS, 2)),
        ]
        for paths in path_sets:
            for event, branch, labels in events:
                with self.subTest(event=event, branch=branch, labels=labels, paths=paths):
                    context = change_outputs(event, branch, paths, labels)
                    expected = expected_decisions(event, branch, paths, labels)
                    for key, value in expected.items():
                        self.assertEqual(context[f"needs.changes.outputs.{key}"], str(value).lower(), key)

    def test_events_and_paths(self):
        full_e2e = set(DEPENDENCIES) | {SUMMARY}
        gui_fast = {"check-version", "gui-checks"}
        cross = set(CROSS)
        appimage_stack = {VIEWER, BUNDLES, LINUX}
        for event, branch, filters, labels, expected in [
            ("pull_request", "main", [], [], set()),
            # Unit-test-only GUI PR: runs GUI checks & version only, skips E2E and packaging.
            ("pull_request", "main", ["gui"], [], gui_fast),
            # Narrow non-flow UI PR (e.g. i18n/styles/home): runs gui-p0 only, no viewer or AppImage.
            ("pull_request", "main", ["gui", "gui_product"], [],
             gui_fast | {BUNDLES, RUNTIME, GUI_P0, SUMMARY}),
            # Docs bundled into renderer: gui-p0 only on PR.
            ("pull_request", "main", ["gui", "gui_docs"], [],
             gui_fast | {BUNDLES, RUNTIME, GUI_P0, SUMMARY}),
            # Flow-scoped GUI PR (e.g. ProjectsView / terminal): gui-p0 + flow, no native or AppImage.
            ("pull_request", "main", ["gui", "gui_product", "gui_flow"], [],
             gui_fast | {BUNDLES, RUNTIME, GUI_P0, MATRIX, SUMMARY}),
            # Core GUI PR (e.g. App.vue / shared IPC): all 3 E2E suites + viewer, no AppImage.
            ("pull_request", "main", ["gui", "gui_product", "gui_flow", "gui_native"], [],
             gui_fast | full_e2e),
            # run-full-e2e label forces all E2E suites + AppImage, without macOS/Windows.
            ("pull_request", "main", ["gui"], ["run-full-e2e"],
             gui_fast | full_e2e | {LINUX}),
            # build-cross-platform label adds AppImage + macOS/Windows without forcing flow/native E2E.
            ("pull_request", "main", ["gui", "gui_product"], ["build-cross-platform"],
             gui_fast | {BUNDLES, RUNTIME, GUI_P0, SUMMARY} | appimage_stack | cross),
            ("pull_request", "main", [], ["build-cross-platform"], appimage_stack | cross),
            # Release-branch PR runs full E2E, version check, and all platform builds.
            ("pull_request", "release/v1", [], [],
             {"check-version"} | full_e2e | appimage_stack | cross),
            # Split E2E spec PRs only run their own suite.
            ("pull_request", "main", ["gui", "e2e_gui_p0"], [],
             gui_fast | {BUNDLES, RUNTIME, GUI_P0, SUMMARY}),
            ("pull_request", "main", ["gui", "e2e_flow"], [],
             gui_fast | {BUNDLES, RUNTIME, MATRIX, SUMMARY}),
            ("pull_request", "main", ["gui", "e2e_native"], [],
             gui_fast | {VIEWER, BUNDLES, RUNTIME, NATIVE, SUMMARY}),
            ("pull_request", "main", ["gui", "e2e_shared"], [], gui_fast | full_e2e),
            ("pull_request", "main", ["gui", "e2e_shared_files"], [], gui_fast | full_e2e),
            # Packaging-only PR runs AppImage + cross-platform, skips E2E.
            ("pull_request", "main", ["gui", "packaging"], [],
             gui_fast | appimage_stack | cross),
            ("pull_request", "main", ["build"], [],
             gui_fast | appimage_stack | cross),
            ("pull_request", "main", ["version"], [],
             {"check-version"} | full_e2e | appimage_stack | cross),
            ("pull_request", "main", ["ci"], [],
             gui_fast | full_e2e | appimage_stack | cross | {"chip-viewer-rust"}),
            ("pull_request", "main", ["chip_viewer"], [],
             {VIEWER, BUNDLES, RUNTIME, NATIVE, SUMMARY, LINUX, "chip-viewer-rust"} | cross),
            ("pull_request", "main", ["gui", "gui_product", "gui_flow", "gui_native", "chip_viewer"], [],
             gui_fast | full_e2e | appimage_stack | cross | {"chip-viewer-rust"}),
            # Pushes to main skip E2E; unit-test-only push skips packaging too.
            ("push", "main", ["gui"], [], gui_fast),
            ("push", "main", ["gui", "gui_product"], [], gui_fast | appimage_stack | cross),
            ("push", "main", ["gui", "gui_docs"], [], gui_fast | appimage_stack | cross),
            ("push", "main", ["chip_viewer"], [], appimage_stack | cross | {"chip-viewer-rust"}),
            ("push", "release/v1", [], [], {"check-version"} | full_e2e | appimage_stack | cross),
            ("push", "release/v1", ["gui", "gui_product"], [],
             gui_fast | full_e2e | appimage_stack | cross),
            ("push", "release/v1", ["gui", "gui_product", "gui_flow", "gui_native"], [],
             gui_fast | full_e2e | appimage_stack | cross),
            ("schedule", "main", [], [], full_e2e),
            ("workflow_dispatch", "main", [], [], full_e2e | appimage_stack | cross),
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
        for filters in ((), ALL_FILTERS):
            with self.subTest(filters=filters):
                context = context_for(filters=filters)
                self.assertEqual(context["needs.changes.result"], "success")
                if not filters:
                    self.assertEqual(gate(SUMMARY, context), "skipped")
                    self.assertEqual(gate(LINUX, context), "skipped")

    def test_bad_raw_classification_fails_required_gates_and_skips_cross_platform(self):
        for key in ALL_FILTERS:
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
                        for name in ("check-version", VIEWER, BUNDLES):
                            context[f"needs.{name}.result"] = gate(name, context)
                        self.assertEqual(gate(SUMMARY, context), "failure")
                        self.assertEqual(gate(LINUX, context), "failure")
                        for name in CROSS:
                            with self.subTest(job=name):
                                self.assertEqual(gate(name, context), "skipped")

    def test_change_detection_must_succeed_and_make_explicit_decisions(self):
        for filters in ([], ["gui", "gui_product"], ["chip_viewer"]):
            context = context_for(filters=filters)
            context["needs.check-version.result"] = "success"
            for name in DEPENDENCIES:
                context[f"needs.{name}.result"] = "success"
            for changes in ("failure", "cancelled", "skipped"):
                with self.subTest(filters=filters, changes=changes):
                    bad = {**context, "needs.changes.result": changes}
                    is_cancelled = changes == "cancelled"
                    self.assertEqual(gate(SUMMARY, bad, cancelled=is_cancelled), "failure")
                    self.assertEqual(gate(LINUX, bad, cancelled=is_cancelled), "failure")
            for key in (*E2E_DECISIONS, "run_appimage"):
                for value in (None, "", "invalid", "TRUE", "false "):
                    with self.subTest(filters=filters, key=key, value=value):
                        bad = context.copy()
                        output = f"needs.changes.outputs.{key}"
                        if value is None:
                            del bad[output]
                        else:
                            bad[output] = value
                        target = LINUX if key == "run_appimage" else SUMMARY
                        self.assertEqual(gate(target, bad), "failure")

    def test_product_decisions_must_agree_and_unused_jobs_may_only_skip_or_succeed(self):
        context = context_for()
        for name in DEPENDENCIES:
            context[f"needs.{name}.result"] = "success"
        for overall, gui_p0, flow, native in product((False, True), repeat=4):
            with self.subTest(overall=overall, gui_p0=gui_p0, flow=flow, native=native):
                for key, value in zip(E2E_DECISIONS, (overall, gui_p0, flow, native)):
                    context[f"needs.changes.outputs.{key}"] = str(value).lower()
                context["needs.changes.outputs.run_chip_viewer_linux"] = str(native).lower()
                if overall != (gui_p0 or flow or native):
                    self.assertEqual(gate(SUMMARY, context), "failure")
                elif not overall:
                    self.assertEqual(gate(SUMMARY, context), "skipped")
                else:
                    self.assertEqual(gate(SUMMARY, context), "success")
                    for name, required in (
                        (GUI_P0, gui_p0),
                        (MATRIX, flow),
                        (NATIVE, native),
                        (VIEWER, native),
                    ):
                        for result in ("skipped", "failure", "cancelled", ""):
                            changed = {**context, f"needs.{name}.result": result}
                            allowed = not required and result == "skipped"
                            self.assertEqual(gate(SUMMARY, changed), "success" if allowed else "failure", name)

    def test_product_fails_if_viewer_requested_by_appimage_fails_or_skips(self):
        # gui-p0 E2E + packaging on PR: native E2E is false, but run_chip_viewer_linux is true.
        context = context_for(filters=["gui", "gui_product", "packaging"])
        for name in DEPENDENCIES:
            context[f"needs.{name}.result"] = "success"
        context[f"needs.{MATRIX}.result"] = "skipped"
        context[f"needs.{NATIVE}.result"] = "skipped"
        self.assertEqual(gate(SUMMARY, context), "success")
        for bad_result in ("skipped", "failure", "cancelled"):
            with self.subTest(viewer_result=bad_result):
                bad = {**context, f"needs.{VIEWER}.result": bad_result}
                self.assertEqual(gate(SUMMARY, bad), "failure")

    def test_product_requires_every_dependency(self):
        for dependency in DEPENDENCIES:
            for result in ("failure", "cancelled", "skipped"):
                with self.subTest(dependency=dependency, result=result):
                    context = context_for(filters=["gui", "gui_product", "gui_flow", "gui_native"])
                    for name in DEPENDENCIES:
                        context[f"needs.{name}.result"] = result if name == dependency else "success"
                    self.assertEqual(gate(SUMMARY, context), "failure")
                    if dependency == RUNTIME:
                        for name in (GUI_P0, MATRIX, NATIVE):
                            self.assertEqual(gate(name, context), "skipped")

    def test_artifact_gates(self):
        scenarios = [
            ("gui_product", ["gui", "gui_product"], False, True),
            ("build", ["build"], True, False),
            ("chip_viewer", ["chip_viewer"], True, True),
            ("docs", [], False, False),
        ]
        for label, filters, needs_viewer_without_label, runs_e2e in scenarios:
            for dependency, result in product((VIEWER, BUNDLES), ("failure", "cancelled", "skipped")):
                with self.subTest(scenario=label, dependency=dependency, result=result):
                    # build-cross-platform requests viewer, bundles, AppImage, and cross-platform builds.
                    context = context_for(filters=filters, labels=["build-cross-platform"])
                    context["needs.check-version.result"] = "success"
                    for name in DEPENDENCIES:
                        context[f"needs.{name}.result"] = result if name == dependency else "success"
                    for name in CROSS:
                        self.assertEqual(gate(name, context), "skipped" if dependency == BUNDLES else "success", name)
                    self.assertEqual(gate(LINUX, context), "failure")
                    self.assertEqual(gate(SUMMARY, context), "failure")
                    if result == "cancelled":
                        for name in (SUMMARY, LINUX):
                            self.assertEqual(gate(name, context, cancelled=True), "failure", name)
            # Without build-cross-platform, docs-only skips both summary and AppImage when viewer skips.
            if not needs_viewer_without_label and not runs_e2e:
                context = context_for(filters=filters)
                context["needs.check-version.result"] = "skipped"
                for name in DEPENDENCIES:
                    context[f"needs.{name}.result"] = "skipped"
                self.assertEqual(gate(SUMMARY, context), "skipped")
                self.assertEqual(gate(LINUX, context), "skipped")

    def test_packaging_version_gate(self):
        for event, branch, filters, labels, required in [
            ("pull_request", "main", ["chip_viewer"], [], False),
            ("pull_request", "main", ["gui", "packaging"], [], True),
            ("pull_request", "main", ["gui", "gui_product"], ["build-cross-platform"], True),
            ("pull_request", "main", ["build"], [], True),
            ("pull_request", "main", ["version"], [], True),
            ("pull_request", "main", ["ci"], [], True),
            ("pull_request", "release/v1", ["chip_viewer"], [], True),
            ("push", "release/v1", ["chip_viewer"], [], True),
        ]:
            with self.subTest(event=event, branch=branch, filters=filters, labels=labels):
                context = context_for(event, branch, filters, labels)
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
        context = context_for(
            filters=["gui", "gui_product", "gui_flow", "gui_native"],
            labels=["build-cross-platform"],
        )
        for dependency in (VIEWER, BUNDLES, RUNTIME, "check-version"):
            context[f"needs.{dependency}.result"] = "success"
        for name in (GUI_P0, MATRIX, NATIVE, LINUX, *CROSS):
            with self.subTest(job=name):
                self.assertEqual(gate(name, context), "success")
                self.assertEqual(gate(name, context, cancelled=True), "skipped")


class PathFilterBehaviorTests(unittest.TestCase):
    def test_filter_and_gui_scope_syntax_invariants(self):
        some_filters = parse_paths_filter_block("Classify Changed Files")
        every_filters = parse_paths_filter_block("Classify GUI Subdomain Scope")
        self.assertEqual(tuple(some_filters.keys()), FILTER_KEYS)
        self.assertEqual(tuple(every_filters.keys()), SCOPE_KEYS)
        self.assertIn("predicate-quantifier: 'every'", step("changes", "Classify GUI Subdomain Scope"))
        for key, patterns in some_filters.items():
            for pattern in patterns:
                with self.subTest(step="filter", key=key, pattern=pattern):
                    self.assertFalse(pattern.startswith("!"), "Negations are invalid in predicate-quantifier: some")
                    self.assertNotIn("{", pattern)
                    self.assertNotIn("}", pattern)
        expected_roots = {
            "gui_product": "ecos/gui/**",
            "gui_flow": "ecos/gui/**",
            "gui_native": "ecos/gui/**",
            "e2e_shared_files": "ecos/gui/apps/desktop-electron/e2e/**",
        }
        for key, patterns in every_filters.items():
            with self.subTest(step="gui_scope", key=key):
                self.assertEqual(patterns[0], expected_roots[key])
                for pattern in patterns[1:]:
                    self.assertTrue(pattern.startswith("!"), f"Expected exclusion rule in {key}: {pattern}")
                    self.assertNotIn("@(", pattern)
                    self.assertNotIn("{", pattern)
        # Keep e2e_shared_files exclusions in exact sync with tier-specific E2E filters.
        tier_owned = (
            set(some_filters["e2e_gui_p0"])
            | set(some_filters["e2e_flow"])
            | set(some_filters["e2e_native"])
        )
        shared_exclusions = {p[1:] for p in every_filters["e2e_shared_files"][1:]}
        self.assertEqual(
            shared_exclusions,
            tier_owned | {
                "ecos/gui/apps/desktop-electron/e2e/**/*.test.ts",
                "ecos/gui/apps/desktop-electron/e2e/frontend-*.e2e.ts",
            },
        )

    def test_real_paths_route_to_expected_subdomains(self):
        cases = [
            # Unit tests and docs/config under ecos/gui: GUI checks only, no E2E or packaging.
            (["ecos/gui/apps/renderer/src/views/HomeView.test.ts"],
             {"gui"}, False, False, False, False),
            (["ecos/gui/apps/desktop-electron/e2e/support/design.test.ts"],
             {"gui"}, False, False, False, False),
            (["ecos/gui/scripts/architecture-guard.test.mjs"],
             {"gui"}, False, False, False, False),
            (["ecos/gui/.oxlintrc.json"],
             {"gui"}, False, False, False, False),
            (["ecos/gui/AGENTS.md"],
             set(), False, False, False, False),
            (["ecos/gui/packages/README.md"],
             {"gui"}, False, False, False, False),
            # Narrow non-flow UI: gui-p0 only, no flow/native E2E, no AppImage.
            (["ecos/gui/apps/renderer/src/i18n/en.json"],
             {"gui", "gui_product"}, True, False, False, False),
            (["ecos/gui/apps/renderer/src/styles/theme.css"],
             {"gui", "gui_product"}, True, False, False, False),
            (["ecos/gui/apps/renderer/src/views/HomeView.vue"],
             {"gui", "gui_product"}, True, False, False, False),
            (["ecos/gui/apps/renderer/src/components/frontend/FrontendInputCode.vue"],
             {"gui", "gui_product"}, True, False, False, False),
            (["ecos/gui/apps/desktop-electron/electron/services/frontendArtifacts.ts"],
             {"gui", "gui_product"}, True, False, False, False),
            (["ecos/gui/apps/desktop-electron/electron/services/frontendRpc/transport.ts"],
             {"gui", "gui_product"}, True, False, False, False),
            (["ecos/docs/user-guide.md"],
             {"gui", "gui_docs"}, True, False, False, False),
            # Flow-scoped UI/services: gui-p0 + flow E2E, no native E2E, no AppImage.
            (["ecos/gui/apps/renderer/src/views/ProjectsView.vue"],
             {"gui", "gui_product", "gui_flow"}, True, True, False, False),
            (["ecos/gui/apps/renderer/src/components/ECOSTerminal.vue"],
             {"gui", "gui_product", "gui_flow"}, True, True, False, False),
            (["ecos/gui/apps/desktop-electron/electron/services/qorAnalysis.ts"],
             {"gui", "gui_product", "gui_flow"}, True, True, False, False),
            # Core GUI and brand-new unknown files fail closed to full E2E.
            (["ecos/gui/apps/renderer/src/App.vue"],
             {"gui", "gui_product", "gui_flow", "gui_native"}, True, True, True, False),
            (["ecos/gui/apps/renderer/src/brandNewDomain/Widget.vue"],
             {"gui", "gui_product", "gui_flow", "gui_native"}, True, True, True, False),
            # Packaged entry points trigger both full E2E and AppImage; their unit tests do not.
            (["ecos/gui/apps/desktop-electron/electron/main/index.ts"],
             {"gui", "packaging", "gui_product", "gui_flow", "gui_native"}, True, True, True, True),
            (["ecos/gui/apps/desktop-electron/electron/services/cliInstallerService.ts"],
             {"gui", "packaging", "gui_product", "gui_flow", "gui_native"}, True, True, True, True),
            (["ecos/gui/apps/desktop-electron/electron/services/cliInstallerService.test.ts"],
             {"gui"}, False, False, False, False),
            # Packaging config skips E2E and triggers AppImage.
            (["ecos/gui/apps/desktop-electron/electron-builder.yml"],
             {"gui", "packaging"}, False, False, False, True),
            # E2E spec files route only to their own suite; shared/unknown E2E files fail closed to full E2E.
            (["ecos/gui/apps/desktop-electron/e2e/projects-hub.e2e.ts"],
             {"gui", "e2e_gui_p0"}, True, False, False, False),
            (["ecos/gui/apps/desktop-electron/e2e/rtl2gds.e2e.ts"],
             {"gui", "e2e_flow"}, False, True, False, False),
            (["ecos/gui/apps/desktop-electron/e2e/wire-pdn-editing.e2e.ts"],
             {"gui", "e2e_native"}, False, False, True, False),
            (["ecos/gui/apps/desktop-electron/e2e/support/launch.ts"],
             {"gui", "e2e_shared_files"}, True, True, True, False),
            (["ecos/gui/apps/desktop-electron/e2e/support/newHelper.ts"],
             {"gui", "e2e_shared_files"}, True, True, True, False),
            (["ecos/gui/apps/desktop-electron/e2e/new-flow.e2e.ts"],
             {"gui", "e2e_shared_files"}, True, True, True, False),
            (["ecos/gui/apps/desktop-electron/e2e/frontend-suite.e2e.ts"],
             {"gui"}, False, False, False, False),
            (["ecos/gui/apps/desktop-electron/vitest.e2e.config.ts"],
             {"gui", "e2e_shared"}, True, True, True, False),
            # Chip Viewer-only PR triggers native E2E + AppImage, skips gui-p0 and flow.
            (["ecos/chip-viewer/apps/chip-viewer-native/src/main.rs"],
             {"chip_viewer"}, False, False, True, True),
            (["ecos/scripts/chip-viewer-eccdb.sh"], {"chip_viewer", "build"}, False, False, True, True),
            (["ecos/scripts/test-chip-viewer-eccdb.sh"], {"chip_viewer", "build"}, False, False, True, True),
            (["ecos/scripts/stage-chip-viewer-linux.sh"], {"chip_viewer", "build"}, False, False, True, True),
        ]
        for files, expected_filters, exp_p0, exp_flow, exp_native, exp_appimage in cases:
            with self.subTest(files=files):
                matched = classify_paths(files)
                self.assertEqual(matched, expected_filters)
                context = context_for("pull_request", "main", matched, ())
                self.assertEqual(context["needs.changes.outputs.run_gui_p0_e2e"], str(exp_p0).lower())
                self.assertEqual(context["needs.changes.outputs.run_flow_e2e"], str(exp_flow).lower())
                self.assertEqual(context["needs.changes.outputs.run_native_e2e"], str(exp_native).lower())
                self.assertEqual(context["needs.changes.outputs.run_appimage"], str(exp_appimage).lower())

    def test_release_branch_push_runs_full_e2e_and_all_builds_even_for_narrow_gui_path(self):
        matched = classify_paths(["ecos/gui/apps/renderer/src/views/HomeView.vue"])
        self.assertEqual(matched, {"gui", "gui_product"})
        context = context_for("push", "release/v1", matched, ())
        expected = {
            "check-version", "gui-checks",
            *DEPENDENCIES, SUMMARY, LINUX, *CROSS,
        }
        for name in ("check-version", "gui-checks", "chip-viewer-rust",
                     *DEPENDENCIES, SUMMARY, LINUX, *CROSS):
            result = gate(name, context)
            self.assertEqual(result, "success" if name in expected else "skipped", name)
            context[f"needs.{name}.result"] = result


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
        some_filters = parse_paths_filter_block("Classify Changed Files")
        for key in ("gui", "gui_docs"):
            self.assertIn("ecos/docs/user-guide.md", some_filters[key])
            self.assertIn("ecos/docs/asset/**", some_filters[key])

    def test_setup_rust_cache_installs_rustfmt_and_clippy(self):
        action = (ACTIONS / "setup-rust-cache/action.yml").read_text()
        self.assertIn("uses: dtolnay/rust-toolchain@1.95.0", action)
        self.assertIn("components: rustfmt, clippy", action)

    def test_chip_viewer_rust_runs_fmt_clippy_tests_and_curated_pixel_smoke(self):
        rust = job("chip-viewer-rust")
        fmt_step = step("chip-viewer-rust", "Check Rust Formatting")
        clippy_step = step("chip-viewer-rust", "Run Rust Clippy")
        tests_step = step("chip-viewer-rust", "Run Rust Tests")
        pixel_step = step("chip-viewer-rust", "Run Curated Render Pixel Smoke Tests")

        setup = step("chip-viewer-rust", "Setup native ECCDB")
        build = step("chip-viewer-rust", "Build native ECCDB")
        self.assertIn("uses: ./.github/actions/setup-chip-viewer-linux", setup)
        self.assertIn("build_viewer_eccdb", build)
        for variable in ("ECCDB_SOURCE_DIR", "ECCDB_BUILD_DIR", "LD_LIBRARY_PATH"):
            self.assertRegex(build, rf'echo "{variable}=.+?" >> "\$GITHUB_ENV"')
        self.assertLess(rust.index(setup), rust.index(build))
        self.assertLess(rust.index(build), rust.index(clippy_step))
        self.assertIn("test-chip-viewer-eccdb.sh", step("chip-viewer-rust", "Test the offline ECCDB checkout"))
        smoke = step("chip-viewer-rust", "Test workspace and AppImage smoke scripts")
        for script in ("workspace", "appimage"):
            self.assertIn(f"test-chip-viewer-{script}-smoke.sh", smoke)

        self.assertIn("cargo fmt --all -- --check", fmt_step)
        self.assertIn("cargo clippy --workspace --all-targets -- -D warnings", clippy_step)
        self.assertIn(
            "cargo clippy -p chip-viewer-native --all-targets --features render-pixel-tests -- -D warnings",
            clippy_step,
        )
        for allowed in (
            "-A clippy::too_many_arguments",
            "-A clippy::large_enum_variant",
            "-A clippy::type_complexity",
            "-A clippy::enum_variant_names",
        ):
            self.assertEqual(clippy_step.count(allowed), 2, allowed)

        self.assertIn("cargo test --workspace", tests_step)
        self.assertIn("LIBGL_ALWAYS_SOFTWARE: '1'", pixel_step)
        self.assertIn("cargo test -p chip-viewer-native --features render-pixel-tests --", pixel_step)
        result = run_step(pixel_step, {}, prelude='cargo() { echo "$@"; }')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.split(" -- ", 1)[1].split(), list(CURATED_PIXEL_TESTS))

        self.assertLess(rust.index(fmt_step), rust.index(clippy_step))
        self.assertLess(rust.index(clippy_step), rust.index(tests_step))
        self.assertLess(rust.index(tests_step), rust.index(pixel_step))

    def test_linux_runtime_packages_are_ci_only(self):
        deps = (ACTIONS / "install-gui-linux-deps/action.yml").read_text()
        self.assertIn("default: 'dev'", deps.split("  mode:", 1)[1].split("  extra-packages:", 1)[0])
        self.assertIn("xauth", deps)
        release = job("build", RELEASE.read_text()).split("uses: ./.github/actions/install-gui-linux-deps", 1)[1]
        self.assertNotIn("mode:", release.split("- name:", 1)[0])
        for name, packages in {
            "gui-checks": "xvfb libasound2",
            "chip-viewer-rust": "libgl1-mesa-dri libgl1 libegl1 libegl-mesa0",
            LINUX: "jq squashfs-tools",
            GUI_P0: "xvfb jq lbzip2",
            MATRIX: "xvfb jq lbzip2",
            NATIVE: ("xvfb x11-utils jq lbzip2 at-spi2-core dbus python3-gi python3-pil gir1.2-atspi-2.0 libx11-protocol-perl "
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
        key = next(line for line in action.splitlines() if "key: chip-viewer-stage-" in line)
        for token in ("runner.os", "runner.arch", "inputs.ci-fast-release", "steps.meta.outputs.sha",
                      "hashFiles(", "ecos/chip-viewer/ecc-tools.rev", "ecos/scripts/chip-viewer-eccdb.sh",
                      "ecos/scripts/stage-chip-viewer-linux.sh", ".github/actions/setup-rust-cache/action.yml",
                      ".github/actions/setup-chip-viewer-linux/action.yml", ".github/actions/build-chip-viewer-cached/action.yml"):
            self.assertIn(token, key)
        stage_path = "path: ${{ runner.temp }}/chip-viewer-stage"
        self.assertEqual(action.count(stage_path), 2)
        self.assertIn("uses: actions/cache/save@v4", action)
        self.assertIn("key: ${{ steps.stage_cache.outputs.cache-primary-key }}", action)
        for title in ("Setup native ECCDB", "Install patchelf", "Set Up Rust",
                      "Build and Stage Native Chip Viewer", "Save Chip Viewer Stage"):
            block = action.split(f"- name: {title}\n", 1)[1].split("- name:", 1)[0]
            self.assertIn("if: ${{ steps.stage_cache.outputs.cache-hit != 'true' }}", block)
        ordered = (
            "actions/cache/restore@v4", "uses: ./.github/actions/setup-chip-viewer-linux",
            "apt-get install -y patchelf", "build_viewer_eccdb",
            "cargo build --locked --release -p chip-viewer-native",
            "cargo build --locked --release -p chip-view-backend --example stage_route --example stage_macros",
            "bash ecos/scripts/stage-chip-viewer-linux.sh", "patchelf --force-rpath --set-rpath '$ORIGIN/../eccdb'",
            "- name: Verify Chip Viewer Stage", "actions/cache/save@v4",
        )
        positions = [action.index(token) for token in ordered]
        self.assertEqual(positions, sorted(positions))
        build = step(VIEWER, "Build Native Chip Viewer")
        self.assertIn("uses: ./.github/actions/build-chip-viewer-cached", build)
        self.assertIn("ci-fast-release: 'true'", build)
        upload = step(VIEWER, "Upload Native Chip Viewer")
        self.assertIn("name: chip-viewer-native-linux-x86_64", upload)
        self.assertIn(stage_path, upload)

    def test_cached_viewer_requires_complete_stage_even_on_cache_hit(self):
        action = (ACTIONS / "build-chip-viewer-cached/action.yml").read_text()
        verify = action.split("- name: Verify Chip Viewer Stage", 1)[1].split("- name:", 1)[0]
        self.assertNotIn("if:", verify)
        script = dedent(verify.split("run: |", 1)[1])
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp) / "chip-viewer-stage"
            files = ("chip-viewer-native", "examples/stage_route", "examples/stage_macros",
                     "eccdb/libeccdb_core.so.1", "eccdb/libxxhash.so.0", "eccdb/libzstd.so.1")
            for name in files:
                path = stage / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("#!/bin/sh\nexit 0\n")
                path.chmod(0o755)
            for missing in (None, *files):
                with self.subTest(missing=missing):
                    if missing:
                        (stage / missing).rename(stage / "removed")
                    result = subprocess.run(["bash", "-c", script], env={"RUNNER_TEMP": tmp},
                                            capture_output=True, text=True)
                    if missing:
                        (stage / "removed").rename(stage / missing)
                    self.assertEqual(result.returncode == 0, missing is None, result.stderr)

    def test_cross_platform_viewer_packaging(self):
        for workflow, name in product((CI, RELEASE.read_text()), CROSS):
            with self.subTest(job=name, ci=workflow == CI):
                build = job(name, workflow)
                self.assertIn("submodules: true", build)
                self.assertIn("uses: ./.github/actions/package-chip-viewer", build)
                self.assertNotIn("build-chip-viewer-cached", build)
        action = (ACTIONS / "package-chip-viewer/action.yml").read_text()
        self.assertIn("dylibbundler -od -b", action)
        self.assertIn("msys2/setup-msys2", action)
        self.assertIn("bash ecos/scripts/stage-chip-viewer-windows.sh", action)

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
        for name in (GUI_P0, MATRIX, NATIVE, LINUX, *CROSS):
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

    def test_gui_p0_shards_partition_e2e_gui_fast_exactly(self):
        gui_p0 = job(GUI_P0)
        self.assertIn("name: E2E Desktop Flow (gcd, gui-p0, ${{ matrix.shard }})", gui_p0)
        self.assertIn("timeout-minutes: 45", gui_p0)
        self.assertIn("fail-fast: false", gui_p0)
        self.assertIn("shard: [shard-a, shard-b]", gui_p0)
        self.assertIn("ECOS_E2E_WORKERS: '2'", gui_p0)
        self.assertIn("name: e2e-flow-workspace-gcd-gui-p0-${{ matrix.shard }}", gui_p0)
        self.assertNotIn("build-chip-viewer-linux", gui_p0)

        run = step(GUI_P0, "Run GUI P0 Journeys")
        command = ("--auto-servernum pnpm --filter @ecos-studio/desktop-electron "
                   "exec vitest run --config vitest.e2e.config.ts").split()
        shard_files = {}
        for shard in ("shard-a", "shard-b"):
            with self.subTest(shard=shard):
                result = run_step(run, {"matrix.shard": shard}, prelude='xvfb-run() { echo "$@"; }')
                self.assertEqual(result.returncode, 0, result.stderr)
                tokens = result.stdout.split()
                self.assertEqual(tokens[:len(command)], command)
                files = tokens[len(command):]
                self.assertTrue(files)
                shard_files[shard] = files

        for bad in ("unknown", ""):
            with self.subTest(shard=bad):
                result = run_step(run, {"matrix.shard": bad}, prelude='xvfb-run() { echo "$@"; }')
                self.assertEqual(result.returncode, 1)

        # Disjointness and exact match against package.json's e2e:gui-fast.
        set_a = set(shard_files["shard-a"])
        set_b = set(shard_files["shard-b"])
        self.assertEqual(len(set_a), len(shard_files["shard-a"]))
        self.assertEqual(len(set_b), len(shard_files["shard-b"]))
        self.assertTrue(set_a.isdisjoint(set_b), f"Overlapping gui-p0 shards: {set_a & set_b}")

        pkg = json.loads(DESKTOP_PACKAGE_JSON.read_text())
        gui_fast_specs = {tok for tok in pkg["scripts"]["e2e:gui-fast"].split() if tok.startswith("e2e/")}
        self.assertEqual(set_a | set_b, gui_fast_specs)

        # Verify e2e_gui_p0 path filter includes all 8 gui-p0 specs.
        e2e_gui_p0_patterns = set(parse_paths_filter_block("Classify Changed Files")["e2e_gui_p0"])
        for spec in gui_fast_specs:
            self.assertIn(f"ecos/gui/apps/desktop-electron/{spec}", e2e_gui_p0_patterns)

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

    def test_native_editing_uses_staged_viewer_runtime(self):
        setup = step(NATIVE, "Make Native Chip Viewer Executable")
        for example in ("stage_route", "stage_macros"):
            self.assertLess(setup.index(f'"$RUNNER_TEMP/chip-viewer/examples/{example}"'),
                            setup.index("ECOS_E2E_STAGE_ROUTE_BIN="))
        self.assertIn("ECOS_E2E_STAGE_ROUTE_BIN=$RUNNER_TEMP/chip-viewer/examples/stage_route", setup)
        drag = step(NATIVE, "Edit and Reopen Native Layouts with X11 Input")
        self.assertIn("if: matrix.slice == 'wire-pdn'", drag)
        self.assertIn('--eccdb-library-dir "$RUNNER_TEMP/chip-viewer/eccdb"', drag)
        self.assertNotIn("ECCDB_BUILD_DIR", job(NATIVE))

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
        self.assertIn("journey: [rtl2gds, cli-flow, flow-concurrency]", matrix)
        self.assertIn("ECOS_E2E_WORKERS: '1'", matrix)

    def test_shared_viewer_consumers_restore_permissions(self):
        for name, variable in (("build-appimage", "PREBUILT_CHIP_VIEWER_BIN"),
                               ("e2e-native-editing", "ECOS_CHIP_VIEWER_BIN")):
            with self.subTest(job=name):
                steps = job(name).split("    steps:\n", 1)[1]
                self.assertIn("path: ${{ runner.temp }}/chip-viewer", step(name, "Download Native Chip Viewer"))
                download = steps.index("name: chip-viewer-native-linux-x86_64")
                chmod = steps.index('chmod +x "$RUNNER_TEMP/chip-viewer/chip-viewer-native"')
                self.assertLess(download, chmod)
                self.assertLess(chmod, steps.index(variable))

    def test_ci_appimage_requires_both_packaged_executables(self):
        verify_step = job("build-appimage").split("- name: Verify AppImage Artifact", 1)[1]
        script = dedent(verify_step.split("run: |", 1)[1].split("\n      - name:", 1)[0])
        with tempfile.TemporaryDirectory() as tmp:
            build = Path(tmp) / "build"
            build.mkdir()
            smoke = Path(tmp) / "ecos/scripts/chip-viewer-appimage-smoke.sh"
            smoke.parent.mkdir(parents=True)
            smoke.write_text("""set -eu
test "$*" = "--appimage $PWD/build/ECOS-Studio_test.AppImage"
test "$BROKEN" != smoke
""")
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
            for broken in ("ecosup", "chip-viewer-native", "smoke", ""):
                with self.subTest(broken=broken):
                    result = subprocess.run(
                        ["bash", "-c", script], cwd=tmp, capture_output=True, text=True,
                        env={"TMPDIR": tmp, "BROKEN": broken},
                    )
                    self.assertEqual(result.returncode == 0, not broken, result.stderr)
                    self.assertCountEqual(Path(tmp).iterdir(), [build, Path(tmp) / "ecos"])
