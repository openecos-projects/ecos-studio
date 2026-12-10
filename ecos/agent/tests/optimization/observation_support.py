from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import NamedTuple

import pytest
from ecos_agent.hashing import canonical_sha256, file_sha256
from ecos_agent.knowledge.bundle import KnowledgeAnswer
from ecos_agent.optimization.contracts import (
    BudgetSnapshot,
    EpisodeBudget,
    OptimizationKnob,
    TimingMetric,
)
from ecos_agent.optimization.controller import CandidateExecutionEvidence
from ecos_agent.optimization.ledger import OptimizationOutcomeKind
from ecos_agent.optimization.observations import (
    OptimizationObservationError,
    build_candidate_terminal_observation,
    build_stage_observation,
    build_terminal_observation,
)
from ecos_agent.optimization.knowledge.retrieval import (
    KnowledgeChannel,
    OptimizationKnowledgeRetriever,
    build_optimization_retrieval_request,
)

# ---------------------------------------------------------------------------
# Workspace fixture builder
#
# One builder writes both eras of an ECC workspace tree so reader tests pin
# the post-rename layout and its pre-rename fallback from one source:
#
# * ``frozen_workspace`` is a current workspace: ``home/flow.json`` records
#   every step's ``directory`` (``06_placement_dreamplace``), per-step facts
#   are named after the persisted step name (``feature/cts.step.json``), and
#   Harden packages ``tiny_harden.gds``.
# * ``legacy_workspace`` predates the ECC step-directory rename: no recorded
#   directories, the pre-rename stems (``place_dreamplace``), the RPC-era
#   facts names (``feature/CTS.step.json``), and ``tiny_Harden.gds``.
#
# Directory stems and file spellings come from the shared Golden Contract
# fixture ``fixtures/step_directories.json``; only the flow position is
# builder-local data.
# ---------------------------------------------------------------------------

DESIGN = "tiny"


class _StepDirectoryRow(NamedTuple):
    """One row of the shared Golden Contract fixture."""

    persisted: str
    tool: str
    base: str
    legacy: tuple[str, ...]


_GOLDEN: dict[str, _StepDirectoryRow] = {
    stage: _StepDirectoryRow(
        persisted=str(row["persisted"]),
        tool=str(row["tool"]),
        base=str(row["base"]),
        legacy=tuple(str(name) for name in row["legacy"]),
    )
    for stage, row in json.loads(
        (Path(__file__).parent / "fixtures" / "step_directories.json").read_text(
            encoding="utf-8"
        )
    ).items()
}

#: RPC stage id -> (position in ECC's canonical rtl2gds flow, flow category).
#: Indices match ``ecc/chipcompiler/rtl2gds/builder.py`` (``_RTL2GDS_CHAIN``
#: enumerates from 1) and categories mirror ``FLOW_STEP_POLICIES``.
_WORKSPACE_FLOW: tuple[tuple[str, int, str], ...] = (
    ("Synthesis", 1, "PNR"),
    ("preFloorplan", 2, "PNR"),
    ("macroPlacement", 3, "PNR"),
    ("postFloorplan", 4, "PNR"),
    ("place", 6, "PNR"),
    ("CTS", 9, "PNR"),
    ("legalization", 10, "PNR"),
    ("Timing optimization", 11, "PNR"),
    ("route", 12, "PNR"),
    ("filler", 13, "PNR"),
    ("lvs", 14, "Checker"),
    ("drc", 15, "Checker"),
    ("RCX", 18, "Checker"),
    ("sta", 19, "Checker"),
    ("Harden", 22, "PNR"),
)


def _flow_position(stage: str) -> int:
    return next(index for name, index, _ in _WORKSPACE_FLOW if name == stage)


def _flow_category(stage: str) -> str:
    return next(category for name, _, category in _WORKSPACE_FLOW if name == stage)


def step_directory(stage: str, *, legacy: bool = False) -> str:
    """The step directory the fixture writes for *stage* in one era.

    Post-rename workspaces carry the step's indexed directory
    (``06_placement_dreamplace``, ECC ``new_step_directory(..., index=...)``);
    a pre-rename tree carries the exact legacy stem (``place_dreamplace``).
    """
    row = _GOLDEN[stage]
    if legacy:
        return row.legacy[0]
    return f"{_flow_position(stage):02d}_{row.base}"


def step_ref(stage: str, *parts: str, legacy: bool = False) -> str:
    """Workspace-relative reference under the fixture's step directory."""
    return "/".join((step_directory(stage, legacy=legacy), *parts))


def step_facts_ref(stage: str, *, legacy: bool = False) -> str:
    """The ``feature/<step>.step.json`` facts file of *stage* in one era.

    ECC names it after the step name its ledger spells (``cts`` post-rename,
    ``CTS`` before); the payload's facts block carries the same key.
    """
    name = stage if legacy else _GOLDEN[stage].persisted
    return f"feature/{name}.step.json"


def step_facts_block(
    stage: str, facts: dict[str, object], *, legacy: bool = False
) -> dict[str, object]:
    """The step's facts block payload, keyed like the tree's file name."""
    key = stage if legacy else _GOLDEN[stage].persisted
    return {key: facts}


def harden_artifact_ref(suffix: str, *, legacy: bool = False) -> str:
    """The ``output`` artifact Harden packages in one era (``tiny_harden.gds``)."""
    stem = f"{DESIGN}_Harden" if legacy else f"{DESIGN}_harden"
    return step_ref("Harden", "output", f"{stem}.{suffix}", legacy=legacy)


def _budget() -> BudgetSnapshot:
    return BudgetSnapshot(
        budget=EpisodeBudget.from_reference_rerun(11.0),
        consumed_candidates=1,
        consumed_planning_calls=2,
    )


def _write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, sort_keys=True), encoding="utf-8")


def _metrics(*items: tuple[str, float]) -> dict[str, object]:
    return {
        "status": "success",
        "metrics": [{"id": metric_id, "value": value} for metric_id, value in items],
    }


def _checklist(*items: tuple[str, str]) -> dict[str, object]:
    return {
        "status": "ready",
        "checklist": [{"id": item_id, "state": state} for item_id, state in items],
    }


def _harden_manifest_artifacts(
    candidate_root: Path, *, legacy: bool = False
) -> dict[str, dict[str, str]]:
    return {
        f"harden_{suffix}": {
            "ref": harden_artifact_ref(suffix, legacy=legacy),
            "sha256": file_sha256(
                candidate_root / harden_artifact_ref(suffix, legacy=legacy)
            ),
        }
        for suffix in ("gds", "lef", "lib")
    }


def _write_flow(root: Path, *, legacy: bool) -> None:
    if legacy:
        # Pre-rename ledgers spell the RPC-era step names and record no
        # step directories at all (the marker ``flow_layout`` falls back on).
        steps: list[dict[str, object]] = [
            {"name": stage, "state": "Success"} for stage, _, _ in _WORKSPACE_FLOW
        ]
    else:
        steps = [
            {
                "name": _GOLDEN[stage].persisted,
                "tool": _GOLDEN[stage].tool,
                "category": _flow_category(stage),
                "state": "Success",
                "directory": step_directory(stage),
                "runtime": "",
                "peak memory (mb)": 0,
                "info": {},
            }
            for stage, _, _ in _WORKSPACE_FLOW
        ]
    _write_json(root / "home" / "flow.json", {"steps": steps})


def _write_parameters(root: Path) -> None:
    _write_json(
        root / "home" / "parameters.json",
        {
            "Design": DESIGN,
            "Target density": 0.2,
            "Cell padding x": 300,
            "Routability opt flag": 1,
        },
    )


def _write_analysis(root: Path, *, legacy: bool) -> None:
    qor = lambda stage: root / step_ref(stage, "analysis", "qor_metrics.json", legacy=legacy)  # noqa: E731
    _write_json(
        qor("Synthesis"),
        _metrics(
            ("synthesis_cell_area", 1200.0),
            ("runtime_seconds", 0.5),
            ("peak_memory_mb", 80.0),
        ),
    )
    _write_json(
        qor("postFloorplan"),
        _metrics(
            ("die_area", 3000.0),
            ("core_area", 2500.0),
            ("runtime_seconds", 0.75),
            ("peak_memory_mb", 90.0),
        ),
    )
    _write_json(
        qor("place"),
        _metrics(
            ("place_hpwl", 4315.0),
            ("place_grwl", 3812.0),
            ("place_lutrudy_utilization_max", 0.88),
            ("place_rudy_utilization_max", 0.55),
            ("place_congestion_egr_overflow_max", 0),
            ("place_congestion_egr_overflow_total", 0),
            ("core_utilization", 0.52),
            ("place_total_wirelength", 123.0),
            ("runtime_seconds", 1.0),
            ("peak_memory_mb", 100.0),
        ),
    )
    _write_json(
        root / step_ref("CTS", step_facts_ref("CTS", legacy=legacy), legacy=legacy),
        step_facts_block(
            "CTS",
            {
                "total_clock_wirelength": 950.0,
                "clock_path_max_buffer": 4,
                "clock_path_min_buffer": 4,
            },
            legacy=legacy,
        ),
    )
    _write_json(qor("CTS"), _metrics(("runtime_seconds", 2.0), ("peak_memory_mb", 200.0)))
    _write_json(
        qor("legalization"), _metrics(("runtime_seconds", 3.0), ("peak_memory_mb", 0.0))
    )
    _write_json(
        qor("Timing optimization"),
        _metrics(("runtime_seconds", 3.5), ("peak_memory_mb", 0.0)),
    )
    _write_json(
        qor("route"),
        _metrics(
            ("route_dr_total_violation_count", 0),
            ("route_dr_total_wirelength", 9999),
            ("route_la_total_overflow", 1),
            ("route_wirelength", 5243.741),
            ("route_via_count", 1705),
            ("route_dr_total_patch_count", 126),
            ("runtime_seconds", 4.0),
            ("peak_memory_mb", 300.0),
        ),
    )
    _write_json(
        qor("drc"), _metrics(("drc_count", 0), ("runtime_seconds", 5.0), ("peak_memory_mb", 100.0))
    )
    _write_json(
        qor("lvs"), _metrics(("lvs_count", 0), ("runtime_seconds", 6.0), ("peak_memory_mb", 150.0))
    )
    _write_json(qor("filler"), _metrics(("runtime_seconds", 7.0), ("peak_memory_mb", 0.0)))
    _write_json(
        qor("RCX"),
        _metrics(
            ("rcx_expected_corner_count", 3),
            ("rcx_spef_file_count", 3),
            ("rcx_missing_corner_count", 0),
            ("rcx_spef_parse_failure_count", 0),
            ("runtime_seconds", 8.0),
            ("peak_memory_mb", 400.0),
        ),
    )
    _write_json(
        qor("sta"),
        _metrics(
            ("sta_setup_violation_count", 0),
            ("sta_hold_violation_count", 0),
            ("sta_setup_wns", 0.2),
            ("sta_setup_tns", 0.0),
            ("sta_hold_wns", 0.1),
            ("sta_hold_tns", 0.0),
            ("sta_corner_count", 3),
            ("sta_expected_corner_count", 3),
            ("sta_missing_corner_count", 0),
            ("runtime_seconds", 9.0),
            ("peak_memory_mb", 500.0),
        ),
    )
    _write_json(
        qor("Harden"),
        _metrics(
            ("harden_artifact_missing_count", 0),
            ("runtime_seconds", 10.0),
            ("peak_memory_mb", 250.0),
        ),
    )
    corners = {
        "MAX_125/Cworst": (6.8, 0.2, 313, 105.2, 80.0),
        "ML_125/RCworst": (8.9, 0.1, 964, 103.3, 89.1),
        "TYP_25/TYPICAL": (8.5, 0.14, 672, 66.8, 0.267),
    }
    for corner, (
        setup_wns,
        hold_wns,
        frequency_mhz,
        dynamic_uw,
        leakage_uw,
    ) in corners.items():
        feature_root = root / step_directory("sta", legacy=legacy) / "feature" / corner
        _write_json(
            feature_root / "qor_summary.json",
            {
                "summary": {
                    "setup": {
                        "wns": setup_wns,
                        "tns": 0.0,
                        "nvp": 0,
                        "frequency_mhz": frequency_mhz,
                    },
                    "hold": {"wns": hold_wns, "tns": 0.0, "nvp": 0},
                },
                "design_statistics": {"cella": 1140.0},
            },
        )
        _write_json(
            feature_root / "power_summary.json",
            {
                "schema_version": 1,
                "internal_uw": dynamic_uw - 10.0,
                "switching_uw": 10.0,
                "dynamic_uw": dynamic_uw,
                "leakage_uw": leakage_uw,
            },
        )
    configured_corners = sorted(corners)
    _write_json(
        root / step_ref("sta", step_facts_ref("sta", legacy=legacy), legacy=legacy),
        {
            "sta": {
                "expected_corner_count": len(configured_corners),
                "loaded_corners": configured_corners,
                "signoff_metrics": {
                    "corners": [{"sta_corner": corner} for corner in configured_corners]
                },
            }
        },
    )


def _write_checklists(root: Path, *, legacy: bool) -> None:
    checklist = lambda stage: root / step_ref(stage, "checklist.json", legacy=legacy)  # noqa: E731
    _write_json(checklist("drc"), _checklist(("quality.drc.clean", "pass")))
    _write_json(checklist("lvs"), _checklist(("quality.lvs.clean", "pass")))
    _write_json(checklist("filler"), _checklist(("quality.filler.complete", "pass")))
    _write_json(
        checklist("RCX"),
        _checklist(
            ("quality.rcx.corner_coverage", "pass"),
            ("quality.rcx.spef_parse_health", "pass"),
        ),
    )
    _write_json(
        checklist("sta"),
        _checklist(
            ("quality.sta.setup_closed", "pass"),
            ("quality.sta.hold_closed", "pass"),
        ),
    )
    _write_json(
        checklist("Harden"),
        _checklist(
            ("quality.mpc.minimum_area", "pass"),
            ("quality.mpc.maximum_area", "pass"),
        ),
    )


def _write_harden_outputs(root: Path, *, legacy: bool) -> None:
    for suffix in ("gds", "lef", "lib"):
        output = root / harden_artifact_ref(suffix, legacy=legacy)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(suffix, encoding="utf-8")


def build_workspace(root: Path, *, legacy: bool = False) -> Path:
    """One workspace tree in either naming era (see the builder notes)."""
    _write_flow(root, legacy=legacy)
    _write_parameters(root)
    _write_analysis(root, legacy=legacy)
    _write_checklists(root, legacy=legacy)
    _write_harden_outputs(root, legacy=legacy)
    return root


@pytest.fixture
def frozen_workspace(tmp_path: Path) -> Path:
    return build_workspace(tmp_path / "workspace")


@pytest.fixture
def legacy_workspace(tmp_path: Path) -> Path:
    return build_workspace(tmp_path / "legacy-workspace", legacy=True)
