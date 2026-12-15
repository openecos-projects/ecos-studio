import json
from pathlib import Path

import pytest

from ecos_agent.ecc_contracts import ECCParameterPatchItem, ECCStepName, ParameterPatchValue
from ecos_agent.gui.provider import EcosAgentProvider
from ecos_agent.gui.session import ProviderSession
from ecos_agent.gui.workspace_flow import WorkspaceFlow
from ecos_agent.workspace.authorization import authorized_knobs_for_step
from ecos_agent.workspace.knob_registry import (
    KNOB_SPECS,
    WRITABLE_FILES,
    knob_spec,
    resolve_write,
    storage_value,
    validate_value,
)
from ecos_agent.workspace.rerun import (
    GuiWorkspaceRerunParameterProposal,
    GuiWorkspaceRerunResolver,
)


def _send(provider: EcosAgentProvider, session_id: str, message: str) -> None:
    session = provider.sessions[session_id]
    pending = session.pending_interaction
    if pending is not None:
        for option_id, value in pending["values"].items():
            if value == message:
                provider.answer_interaction(
                    {
                        "sessionId": session_id,
                        "requestId": pending["request"]["requestId"],
                        "kind": pending["request"]["kind"],
                        "optionId": option_id,
                    }
                )
                return
        session.pending_interaction = None
    provider.send_message({"sessionId": session_id, "message": message})


def _workspace_without_completed_stages(root: Path) -> Path:
    """A workspace that has been created but has never finished a flow step."""
    workspace = root / "gcd"
    home = workspace / "home"
    home.mkdir(parents=True)
    (home / "flow.json").write_text(
        json.dumps({
            "schema_version": 3,
            "steps": [{
                "name": "placement", "tool": "dreamplace", "state": "Pending",
                "directory": "06_placement_dreamplace", "category": "PNR",
            }],
        }),
        encoding="utf-8",
    )
    (home / "parameters.json").write_text(
        json.dumps(
            {
                "Design": "gcd",
                "Clock": "clk",
                "Frequency max [MHz]": 100,
                "Max fanout": 20,
                "Target density": 0.55,
                "Target overflow": 0.1,
                "Cell padding x": 600,
                "Routability opt flag": 1,
                "Global right padding": 0,
                "Bottom layer": "MET2",
                "Top layer": "MET5",
                "Die": {"Size": [100.0, 120.0]},
                "Core": {
                    "Utilitization": 0.4,
                    "Margin": [2.0, 2.0],
                    "Aspect ratio": 1.0,
                },
            }
        ),
        encoding="utf-8",
    )
    return workspace


def test_every_knob_targets_a_writable_workspace_file() -> None:
    for knob_id, spec in KNOB_SPECS.items():
        assert spec.write_target.file in WRITABLE_FILES, knob_id
        assert spec.read_target.file in WRITABLE_FILES, knob_id
        assert spec.write_target.json_path, knob_id


def test_every_step_with_knobs_is_a_real_ecc_step() -> None:
    for knob_id, spec in KNOB_SPECS.items():
        assert isinstance(spec.step, ECCStepName), knob_id


def test_parameters_surface_wins_over_the_derived_step_config() -> None:
    # ECC regenerates step configs from parameters.json, so a knob present in
    # both surfaces must be written to parameters.json.
    spec = knob_spec("place.target_density")
    assert spec.read_target.file == "config/dreamplace_ecc.json"
    assert spec.write_target.file == "home/parameters.json"
    assert spec.write_target.json_path == ("Target density",)


def test_step_config_only_knobs_write_to_their_tool_config() -> None:
    spec = knob_spec("cts.skew_bound")
    assert spec.write_target.surface == "step_config"
    assert spec.write_target.file == "config/cts_ecc.json"


def test_resolve_write_emits_a_complete_execution_instruction() -> None:
    write = resolve_write(ECCParameterPatchItem(knob_id="floorplan.die_width", value=250.0))
    assert write == {
        "knob_id": "floorplan.die_width",
        "value": 250.0,
        "surface": "parameters",
        "file": "home/parameters.json",
        "json_path": ["Die", "Size", 0],
    }


def test_boolean_parameters_flags_are_stored_as_integers() -> None:
    item = ECCParameterPatchItem(knob_id="place.routability_opt", value=False)
    assert storage_value(item) == 0
    assert storage_value(ECCParameterPatchItem(knob_id="place.routability_opt", value=True)) == 1
    # Step-config booleans keep their JSON boolean form.
    assert storage_value(ECCParameterPatchItem(knob_id="route.enable_timing", value=True)) is True


def test_unknown_knob_is_rejected_rather_than_ignored() -> None:
    with pytest.raises(ValueError, match="unsupported parameter"):
        knob_spec("place.not_a_real_knob")


@pytest.mark.parametrize(
    ("knob_id", "value"),
    [
        ("cts.wirelength_unit_um", 0.5),
        ("cts.wirelength_iterations", 4),
        ("cts.slew_steps", 4),
        ("cts.cap_steps", 4),
        ("cts.char_buf_redundancy_pct", 0.1),
        ("cts.force_branch_buffer", True),
        ("cts.htree_depth_explore_window", 2),
        ("cts.htree_topology_tolerance", 0.1),
        ("cts.enable_analytical_htree", True),
        ("cts.enable_sink_clustering", True),
    ],
)
def test_retired_cts_proposals_load_but_cannot_be_applied(
    knob_id: str, value: ParameterPatchValue
) -> None:
    patch = [{"knob_id": knob_id, "value": value}]
    saved = GuiWorkspaceRerunParameterProposal.model_validate_json(
        json.dumps(
            {
                "schema_version": "flow-agent.gui_workspace_rerun_parameter_proposal.v1",
                "parameter_patch": patch,
                "summary": "Historical CTS proposal.",
            }
        )
    )
    restored_patch = saved.model_dump(mode="json")["parameter_patch"]
    assert restored_patch == patch

    with pytest.raises(ValueError, match="unsupported parameter"):
        knob_spec(knob_id)
    with pytest.raises(ValueError, match="not authorized for CTS"):
        GuiWorkspaceRerunResolver.validate_patch("CTS", restored_patch)
    with pytest.raises(ValueError, match="not available in this workspace"):
        WorkspaceFlow(ProviderSession(session_id="test")).validate_parameter_patch(
            restored_patch, {knob_id: value}
        )


def test_supported_cts_knobs_resolve_and_validate() -> None:
    values: dict[str, ParameterPatchValue] = {
        "cts.skew_bound": 0.0,
        "cts.max_buf_tran": 0.12,
        "cts.root_input_slew": 0.05,
        "cts.max_sink_tran": 0.15,
        "cts.max_cap": 0.2,
        "cts.wire_width": 0.08,
        "cts.max_fanout": 1,
        "cts.routing_layer": [2, 4],
        "cts.buffer_type": ["BUF_X1", "BUF_X2"],
    }
    assert authorized_knobs_for_step(ECCStepName.CTS) == values.keys()
    for knob_id in values:
        assert knob_spec(knob_id).step is ECCStepName.CTS

    patch = [{"knob_id": knob_id, "value": value} for knob_id, value in values.items()]
    WorkspaceFlow(ProviderSession(session_id="test")).validate_parameter_patch(patch, values)


def test_cts_max_fanout_accepts_the_upper_bound() -> None:
    patch = [{"knob_id": "cts.max_fanout", "value": 200}]
    assert GuiWorkspaceRerunResolver.validate_patch("CTS", patch) is not None
    WorkspaceFlow(ProviderSession(session_id="test")).validate_parameter_patch(
        patch, {"cts.max_fanout": 16}
    )


@pytest.mark.parametrize(
    ("value", "error"),
    [
        (201, r"cts\.max_fanout is outside 1\.\.200"),
        (0, r"cts\.max_fanout must be an integer >= 1"),
        (1.5, r"cts\.max_fanout must be an integer >= 1"),
    ],
)
def test_cts_max_fanout_rejects_invalid_proposals(value: int | float, error: str) -> None:
    patch = [{"knob_id": "cts.max_fanout", "value": value}]
    with pytest.raises(ValueError, match=error):
        GuiWorkspaceRerunResolver.validate_patch("CTS", patch)
    with pytest.raises(ValueError, match=error):
        WorkspaceFlow(ProviderSession(session_id="test")).validate_parameter_patch(
            patch, {"cts.max_fanout": 16}
        )


@pytest.mark.parametrize(
    ("knob_id", "value"),
    [
        ("floorplan.utilitization", 1.5),
        ("floorplan.die_width", 0),
        ("design.frequency_max", -1),
        ("design.clock", "   "),
        ("floorplan.global_right_padding", -1),
        ("cts.skew_bound", -0.01),
        ("cts.skew_bound", 1.01),
        ("cts.max_fanout", 0),
        ("cts.max_fanout", 1.5),
        ("cts.wire_width", "0.08"),
        ("cts.routing_layer", ["MET2"]),
        ("cts.buffer_type", [2]),
    ],
)
def test_out_of_range_values_are_rejected(knob_id: str, value: object) -> None:
    with pytest.raises(ValueError):
        validate_value(ECCParameterPatchItem(knob_id=knob_id, value=value))


@pytest.mark.parametrize(
    ("knob_id", "value"),
    [
        ("floorplan.utilitization", 0.7),
        ("floorplan.die_width", 250.0),
        ("floorplan.margin_x", 0.0),
        ("design.frequency_max", 200),
        ("design.clock", "clk"),
    ],
)
def test_in_range_values_are_accepted(knob_id: str, value: object) -> None:
    validate_value(ECCParameterPatchItem(knob_id=knob_id, value=value))


def test_global_parameters_are_tunable_before_any_stage_completes(tmp_path: Path) -> None:
    workspace = _workspace_without_completed_stages(tmp_path)
    available = dict(
        WorkspaceFlow(ProviderSession(session_id="test")).tunable_parameters(workspace)
    )
    assert available["design.frequency_max"] == 100
    assert available["place.target_density"] == 0.55


def test_floorplan_geometry_is_outside_the_gui_rerun_surface(tmp_path: Path) -> None:
    """The Electron execution gate rejects floorplan knobs, so the agent never
    offers them (product decision 2026-09-13, ecos/agent/docs/diff.md #8)."""
    assert authorized_knobs_for_step(ECCStepName.POST_FLOORPLAN) == frozenset()

    workspace = _workspace_without_completed_stages(tmp_path)
    available = dict(
        WorkspaceFlow(ProviderSession(session_id="test")).tunable_parameters(workspace)
    )
    assert not any(knob_id.startswith("floorplan.") for knob_id in available)

    with pytest.raises(ValueError, match="not available in this workspace"):
        WorkspaceFlow(ProviderSession(session_id="test")).validate_parameter_patch(
            [{"knob_id": "floorplan.die_width", "value": 250.0}], available
        )

    with pytest.raises(ValueError, match="not authorized"):
        GuiWorkspaceRerunResolver.validate_patch(
            "postFloorplan", [{"knob_id": "floorplan.die_width", "value": 250.0}]
        )


def test_parameter_update_contract_carries_resolved_writes(tmp_path: Path) -> None:
    workspace = _workspace_without_completed_stages(tmp_path)
    events: list[dict[str, object]] = []

    def parse_parameter(_context: dict[str, object]) -> dict[str, object]:
        return {
            "schema_version": "flow-agent.gui_workspace_rerun_parameter_proposal.v1",
            "parameter_patch": [{"knob_id": "place.target_density", "value": 0.7}],
            "summary": "Raise target density.",
        }

    provider = EcosAgentProvider(emit=events.append, rerun_parameter_parser=parse_parameter)
    session_id = provider.start_session({"directory": str(workspace), "mode": "workspace"})[
        "sessionId"
    ]
    provider._begin_workspace_parameter_update(provider.sessions[session_id])
    _send(provider, session_id, "raise target density to 0.7")

    session = provider.sessions[session_id]
    assert session.phase == "workspace_parameter_confirmation"
    contract = session.workspace_parameter_update
    assert contract is not None
    assert contract["schema_version"] == "flow-agent.workspace_parameter_update_contract.v2"
    assert contract["writes"] == [
        {
            "knob_id": "place.target_density",
            "value": 0.7,
            "surface": "parameters",
            "file": "home/parameters.json",
            "json_path": ["Target density"],
        }
    ]
