"""Source ledger and artifact checks for GUI rerun contracts."""

import json
from pathlib import Path

import pytest

from ecos_agent.hashing import file_sha256
from ecos_agent.workspace.rerun import GuiWorkspaceRerunResolver


def _write_workspace(
    root: Path,
    steps: list[dict[str, object]],
    *outputs: str,
    **flow_fields: object,
) -> Path:
    workspace = root / "gcd"
    flow = workspace / "home" / "flow.json"
    flow.parent.mkdir(parents=True)
    flow.write_text(json.dumps({**flow_fields, "steps": steps}), encoding="utf-8")
    for relative in outputs:
        output = workspace / relative
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(relative.encode())
    return workspace


def test_rerun_uses_recorded_directories_even_with_stale_tool_outputs(tmp_path: Path) -> None:
    artifacts = {
        "lec": "02_lec_yosys_lec/output/gcd_lec_result.json",
        "place": "06_placement_ecc/output/gcd_placement.def.gz",
        "Timing optimization": "10_timing_optimization_sizer/output/gcd_timing_optimization.def.gz",
        "postRouteLec": "17_post_route_lec_lec_dual/output/gcd_post_route_lec_result.json",
    }
    workspace = _write_workspace(
        tmp_path,
        [
            {"name": name, "tool": tool, "state": state, "category": category, "directory": directory}
            for name, tool, state, category, directory in [
                ("lec", "yosys_lec", "Success", "CHECKER", "02_lec_yosys_lec"),
                ("placement", "ecc", "Success", "PNR", "06_placement_ecc"),
                ("timing_optimization", "sizer", "Success", "PNR", "10_timing_optimization_sizer"),
                ("post_route_lec", "lec_dual", "Success", "CHECKER", "17_post_route_lec_lec_dual"),
                ("harden", "ecc", "Unstart", "PNR", "22_harden_ecc"),
            ]
        ],
        *artifacts.values(),
        "06_placement_dreamplace/output/gcd_placement.def.gz",
        "17_post_route_lec_kepler_formal/output/gcd_post_route_lec_result.json",
        schema_version=3,
    )

    resolver = GuiWorkspaceRerunResolver(tmp_path)
    source = resolver.discover("gcd").source

    assert source.stage_artifact_ref == artifacts
    for stage, artifact in artifacts.items():
        contract = resolver.freeze(source, stage, [], "full_flow")
        assert contract.target_step == stage
        assert contract.end_step == "Harden"
        assert contract.source_stage_artifact == artifact
        assert contract.source_stage_artifact_sha256 == file_sha256(workspace / artifact)


_PLACEMENT = {
    "name": "placement", "tool": "dreamplace", "state": "Success",
    "directory": "07_placement_dreamplace", "category": "PNR",
}
_PLACE_OUTPUT = "07_placement_dreamplace/output/gcd_placement.def.gz"
_INSERTED_LEC = {
    "name": "lec@placement", "tool": "kepler_formal", "state": "Success",
    "directory": "08_lec@placement_kepler_formal", "category": "CHECKER",
}


def test_bounded_rerun_offers_only_recorded_target(tmp_path: Path) -> None:
    workspace = _write_workspace(
        tmp_path,
        [_PLACEMENT, _INSERTED_LEC],
        _PLACE_OUTPUT,
        "08_lec@placement_kepler_formal/output/gcd_lec@placement_result.json",
        "placement_dreamplace/output/gcd_placement.def.gz",
        schema_version=3,
    )
    resolver = GuiWorkspaceRerunResolver(tmp_path)
    source = resolver.discover("gcd").source

    assert source.allowed_stages == ("place",)
    with pytest.raises(ValueError, match="Harden"):
        resolver.freeze(source, "place", [], "full_flow")
    contract = resolver.freeze(source, "place", [], "single_step")
    assert contract.target_step == contract.end_step == "place"
    assert contract.source_stage_artifact == _PLACE_OUTPUT
    assert contract.source_flow_json_sha256 == file_sha256(workspace / "home" / "flow.json")
    assert contract.source_stage_artifact_sha256 == file_sha256(workspace / _PLACE_OUTPUT)


@pytest.mark.parametrize(
    "override",
    [
        {"directory": _PLACEMENT["directory"]},
        {"directory": "../unsafe"},
        {"directory": "a/b"},
        {"directory": "a\\b"},
        {"directory": "home"},
        {"directory": "config"},
        {"directory": "Origin"},
        {"directory": "log"},
        {"directory": "defview"},
        {"directory": ".agent"},
        {"directory": ""},
        {"directory": None},
        {"name": "lec@"},
        {"name": "lec@placement@cts"},
        {"name": "/outside"},
        {"name": "a" * 129},
        {"category": "other"},
        {"category": None},
        {"state": "other"},
        {"state": None},
    ],
)
def test_invalid_sibling_prevents_rerun_discovery(tmp_path: Path, override: dict[str, object]) -> None:
    sibling = {**_INSERTED_LEC, "state": "Unstart", **override}
    _write_workspace(tmp_path, [_PLACEMENT, sibling], _PLACE_OUTPUT, schema_version=3)

    with pytest.raises(ValueError):
        GuiWorkspaceRerunResolver(tmp_path).discover("gcd")


@pytest.mark.parametrize("schema", [True, 0, 1, 2, 3.0, 4, "3", None])
def test_unsupported_flow_schema_cannot_be_frozen(tmp_path: Path, schema: object) -> None:
    _write_workspace(tmp_path, [_PLACEMENT], _PLACE_OUTPUT, schema_version=schema)

    with pytest.raises(ValueError):
        GuiWorkspaceRerunResolver(tmp_path).discover("gcd")


@pytest.mark.parametrize("name", ["placement", "place"])
def test_ambiguous_rpc_stage_prevents_discovery(tmp_path: Path, name: str) -> None:
    sibling = {**_PLACEMENT, "name": name, "state": "Unstart", "directory": "old_placement"}
    _write_workspace(tmp_path, [sibling, _PLACEMENT], _PLACE_OUTPUT, schema_version=3)

    with pytest.raises(ValueError):
        GuiWorkspaceRerunResolver(tmp_path).discover("gcd")


@pytest.mark.parametrize("missing", ["name", "tool", "category", "state", "directory"])
def test_record_requires_its_metadata(tmp_path: Path, missing: str) -> None:
    sibling = dict(_INSERTED_LEC)
    del sibling[missing]
    _write_workspace(tmp_path, [_PLACEMENT, sibling], _PLACE_OUTPUT, schema_version=3)

    with pytest.raises(ValueError):
        GuiWorkspaceRerunResolver(tmp_path).discover("gcd")


def test_full_flow_requires_harden_as_the_last_record(tmp_path: Path) -> None:
    harden = {
        "name": "harden", "tool": "ecc", "state": "Unstart",
        "directory": "22_harden_ecc", "category": "PNR",
    }
    _write_workspace(
        tmp_path, [_PLACEMENT, harden, _INSERTED_LEC], _PLACE_OUTPUT, schema_version=3
    )
    resolver = GuiWorkspaceRerunResolver(tmp_path)
    source = resolver.discover("gcd").source

    with pytest.raises(ValueError, match="Harden"):
        resolver.freeze(source, "place", [], "full_flow")


def test_rerun_refuses_alias_of_a_reserved_directory(tmp_path: Path) -> None:
    workspace = _write_workspace(
        tmp_path, [_PLACEMENT, _INSERTED_LEC], _PLACE_OUTPUT, schema_version=3
    )
    (workspace / _INSERTED_LEC["directory"]).symlink_to(workspace / "home", target_is_directory=True)

    with pytest.raises(ValueError):
        GuiWorkspaceRerunResolver(tmp_path).discover("gcd")


def test_confirmed_values_use_the_recorded_step_config_and_current_routing_file(tmp_path: Path) -> None:
    routing = {
        "name": "routing", "tool": "ecc", "category": "PNR",
        "directory": "11_routing_ecc", "state": "Success",
    }
    workspace = _write_workspace(
        tmp_path, [_PLACEMENT, routing], _PLACE_OUTPUT,
        "11_routing_ecc/output/gcd_routing.def.gz", schema_version=3,
    )
    (workspace / "config").mkdir()
    (workspace / "config/dreamplace_ecc.json").write_text('{"target_density": 0.4}')
    config = workspace / _PLACEMENT["directory"] / "config"
    config.mkdir()
    (config / "dreamplace_ecc.json").write_text('{"target_density": 0.2}')
    (workspace / "config/routing_ecc.json").write_text('{"RT":{"-bottom_routing_layer":"MET2"}}')
    resolver = GuiWorkspaceRerunResolver(tmp_path)
    source = resolver.discover("gcd").source

    assert dict(resolver.parameter_values(source, "place"))["place.target_density"] == 0.2
    assert dict(resolver.parameter_values(source, "route"))["route.bottom_layer"] == "MET2"

    routing_config = workspace / routing["directory"] / "config"
    routing_config.mkdir()
    (routing_config / "routing_ecc.json").write_text('{"RT":{"-bottom_routing_layer":"MET3"}}')
    assert dict(resolver.parameter_values(source, "route"))["route.bottom_layer"] == "MET3"


def test_missing_schema_is_rejected(tmp_path: Path) -> None:
    _write_workspace(tmp_path, [_PLACEMENT], _PLACE_OUTPUT)
    with pytest.raises(ValueError, match="unsupported schema"):
        GuiWorkspaceRerunResolver(tmp_path).discover("gcd")


def test_discovery_rejects_symlinked_flow(tmp_path: Path) -> None:
    root = _write_workspace(tmp_path, [_PLACEMENT], _PLACE_OUTPUT, schema_version=3)
    flow = root / "home" / "flow.json"
    flow.symlink_to(flow.rename(tmp_path / "external.json"))
    with pytest.raises(ValueError, match="invalid"):
        GuiWorkspaceRerunResolver(tmp_path).discover("gcd")


def test_dynamic_flow_cannot_offer_a_missing_harden(tmp_path: Path) -> None:
    _write_workspace(
        tmp_path, [_PLACEMENT, {**_INSERTED_LEC, "name": "custom", "state": "Unstart"}],
        _PLACE_OUTPUT, schema_version=3,
    )
    resolver = GuiWorkspaceRerunResolver(tmp_path)
    assert not resolver.discover("gcd").source.can_rerun_full_flow
