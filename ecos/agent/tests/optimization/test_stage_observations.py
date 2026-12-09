from __future__ import annotations

import json
from pathlib import Path

import pytest
from ecos_agent.ecc_contracts import persisted_step_name
from ecos_agent.hashing import (
    canonical_sha256,
    file_sha256,
)
from ecos_agent.optimization.observations import (
    OptimizationObservationError,
    build_stage_observation,
)



from tests.optimization.observation_support import (
    _budget,
    _metrics,
    _write_json,
    frozen_workspace,
)

def test_stage_observation_reads_only_the_fixed_stage_artifacts(
    frozen_workspace: Path,
) -> None:
    _write_json(
        frozen_workspace / "06_placement_dreamplace/analysis/qor_hotspots.json",
        {
            "schema_version": 3,
            "analysis_revision": "quality-gates-v4",
            "tool": "dreamplace",
            "step": "place",
            "design": "tiny",
            "hotspots": [
                {
                    "kind": "congestion",
                    "severity": "warning",
                    "metric_id": "place_lutrudy_utilization_max",
                    "value": 0.88,
                    "unit": "ratio",
                },
                {
                    "kind": "congestion",
                    "severity": "critical",
                    "metric_id": "place_lutrudy_utilization_max",
                    "value": 0.91,
                    "unit": "ratio",
                },
            ],
        },
    )
    observation = build_stage_observation(
        frozen_workspace,
        "place",
        budget=_budget(),
    )

    assert observation.observation_id == "stage-place"
    assert observation.metrics == {
        "place_hpwl": 4315.0,
        "place_grwl": 3812.0,
        "place_lutrudy_utilization_max": 0.88,
        "place_rudy_utilization_max": 0.55,
        "place_congestion_egr_overflow_max": 0.0,
        "place_congestion_egr_overflow_total": 0.0,
        "core_utilization": 0.52,
        "place_total_wirelength": 123.0,
        "runtime_seconds": 1.0,
        "peak_memory_mb": 100.0,
    }
    artifact_sha256 = file_sha256(
        frozen_workspace / "06_placement_dreamplace/analysis/qor_hotspots.json"
    )
    expected_hotspots = [
        {
            "kind": "congestion",
            "severity": "warning",
            "metric_id": "place_lutrudy_utilization_max",
            "value": 0.88,
            "unit": "ratio",
        },
        {
            "kind": "congestion",
            "severity": "critical",
            "metric_id": "place_lutrudy_utilization_max",
            "value": 0.91,
            "unit": "ratio",
        },
    ]
    assert [item.model_dump(mode="json") for item in observation.state_evidence] == [
        {
            "feature_id": "place_lutrudy_utilization_max",
            "value": 0.88,
            "evidence_sha256": canonical_sha256(
                {
                    "artifact_sha256": artifact_sha256,
                    "evidence_ref": "06_placement_dreamplace/analysis/qor_hotspots.json#/hotspots/0",
                    "hotspot": expected_hotspots[0],
                }
            ),
            "evidence_ref": "06_placement_dreamplace/analysis/qor_hotspots.json#/hotspots/0",
        },
        {
            "feature_id": "place_lutrudy_utilization_max_hotspot_1",
            "value": 0.91,
            "evidence_sha256": canonical_sha256(
                {
                    "artifact_sha256": artifact_sha256,
                    "evidence_ref": "06_placement_dreamplace/analysis/qor_hotspots.json#/hotspots/1",
                    "hotspot": expected_hotspots[1],
                }
            ),
            "evidence_ref": "06_placement_dreamplace/analysis/qor_hotspots.json#/hotspots/1",
        },
    ]
    assert observation.requested_knobs == ()
    assert observation.budget.remaining_candidates == 19

    repeated = build_stage_observation(frozen_workspace, "place", budget=_budget())
    assert repeated.evidence_manifest_sha256 == observation.evidence_manifest_sha256


def test_stage_observation_publishes_hash_bound_place_map_availability(
    frozen_workspace: Path,
) -> None:
    evidence_files = {
        "overflow_map": "06_placement_dreamplace/feature/egr_congestion_map/place_egr_union_overflow.csv",
        "egr_or_rudy_map": "06_placement_dreamplace/feature/RUDY_map/place_rudy_union.csv",
        "cell_density_map": "06_placement_dreamplace/feature/density_map/place_allcell_density.csv",
        "net_density_map": "06_placement_dreamplace/feature/density_map/place_allnet_density.csv",
        "pin_density_map": "06_placement_dreamplace/feature/density_map/place_allcell_pin_density.csv",
        "macro_density_map": "06_placement_dreamplace/feature/density_map/place_macro_density.csv",
    }
    for relative_path in evidence_files.values():
        path = frozen_workspace / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("0,1\n", encoding="utf-8")

    observation = build_stage_observation(frozen_workspace, "place", budget=_budget())
    features = {item.feature_id: item for item in observation.state_evidence}

    for feature_id, relative_path in evidence_files.items():
        feature = features[feature_id]
        assert feature.value is True
        assert feature.evidence_ref == relative_path
        assert feature.evidence_sha256 == file_sha256(frozen_workspace / relative_path)


def test_stage_observation_rejects_incomplete_and_unsafe_workspace_evidence(
    frozen_workspace: Path,
    tmp_path: Path,
) -> None:
    flow_path = frozen_workspace / "home/flow.json"
    flow = json.loads(flow_path.read_text(encoding="utf-8"))
    # The renamed ledger spells records with the persisted step name; the
    # reader matches either spelling (pinned by tests/workspace/test_flow_layout).
    place_step = next(
        item
        for item in flow["steps"]
        if persisted_step_name(item["name"]) == persisted_step_name("place")
    )
    place_step["state"] = "Running"
    _write_json(flow_path, flow)

    with pytest.raises(OptimizationObservationError, match="not successful"):
        build_stage_observation(frozen_workspace, "place", budget=_budget())

    place_step["state"] = "Success"
    _write_json(flow_path, flow)
    external = tmp_path / "external.json"
    _write_json(external, _metrics(("place_lutrudy_utilization_max", 0.88)))
    metrics_path = frozen_workspace / "06_placement_dreamplace/analysis/qor_metrics.json"
    metrics_path.unlink()
    metrics_path.symlink_to(external)

    with pytest.raises(OptimizationObservationError, match="unsafe"):
        build_stage_observation(frozen_workspace, "place", budget=_budget())


@pytest.mark.parametrize("mode,expected", [("die_util", True), ("die_size", False)])
def test_floorplan_mode_is_configuration_evidence_not_parameter_effectiveness(
    frozen_workspace: Path, mode: str, expected: bool,
) -> None:
    relative = "config/floorplan_ecc.json"
    _write_json(frozen_workspace / relative, {"die_builder": {"mode": mode}})
    observation = build_stage_observation(frozen_workspace, "postFloorplan", budget=_budget())
    feature = next(item for item in observation.state_evidence if item.feature_id == "floorplan_die_util_mode")
    assert feature.value is expected
    assert feature.evidence_ref == relative
    assert feature.evidence_sha256 == file_sha256(frozen_workspace / relative)


def test_absent_floorplan_mode_remains_unknown(frozen_workspace: Path) -> None:
    observation = build_stage_observation(frozen_workspace, "postFloorplan", budget=_budget())
    assert not any(item.feature_id == "floorplan_die_util_mode" for item in observation.state_evidence)


@pytest.mark.parametrize("final", [0.0, 0.2, None, -1, True, "0.2", float("inf")])
def test_convergence_evidence_is_hash_bound_and_stage_independent(frozen_workspace, final):
    relative = "analysis/parameter_runtime_report.v2.json"
    _write_json(frozen_workspace / relative, {
        "schema_version": "tool.parameter_runtime_report.v2",
        "knob_id": "place.target_overflow",
        "tool": {"name": "DREAMPlace"},
        "observation": {"stop_overflow": 0.1, "final_overflow": final},
    })
    expected = type(final) in (int, float) and 0 <= final < float("inf")
    evidence = []
    for stage in ("place", "postFloorplan"):
        observation = build_stage_observation(frozen_workspace, stage, budget=_budget())
        features = [item for item in observation.state_evidence
                    if item.feature_id == "place_final_density_overflow"]
        assert bool(features) is expected
        if expected:
            assert features[0].value == final
            assert features[0].evidence_ref == relative
            assert features[0].evidence_sha256 == file_sha256(frozen_workspace / relative)
        evidence.append(features)
    assert evidence[0] == evidence[1]


@pytest.mark.parametrize("field,value", [
    ("schema_version", "tool.parameter_runtime_report.v1"),
    ("knob_id", "place.target_density"),
    ("tool", {"name": "routing"}),
    ("observation", {"stop_overflow": 0.1}),
])
def test_convergence_report_requires_placement_observation(frozen_workspace, field, value):
    payload = {
        "schema_version": "tool.parameter_runtime_report.v2",
        "knob_id": "place.target_overflow", "tool": {"name": "DREAMPlace"},
        "observation": {"stop_overflow": 0.1, "final_overflow": 0.05},
    }
    payload[field] = value
    _write_json(frozen_workspace / "analysis/parameter_runtime_report.v2.json", payload)
    observation = build_stage_observation(frozen_workspace, "place", budget=_budget())
    assert not any(item.feature_id == "place_final_density_overflow"
                   for item in observation.state_evidence)
