from pathlib import Path

import pytest
from pydantic import ValidationError

from ecos_agent.gui.provider import EcosAgentProvider
from ecos_agent.gui.support import _deterministic_spec_correction
from ecos_agent.workspace.contracts import GuiWorkspaceSetupProposal

from .provider_support import last_event, proposal, write_workspace_inputs


@pytest.mark.parametrize(
    ("fanout", "accepted"),
    [(1, True), (200, True), (0, False), (-1, False), (201, False), (1.5, False), (float("nan"), False)],
)
def test_workspace_setup_proposal_validates_cts_max_fanout(fanout, accepted) -> None:
    if accepted:
        assert proposal(max_fanout=fanout).max_fanout == fanout
    else:
        with pytest.raises(ValidationError, match="max_fanout"):
            proposal(max_fanout=fanout)


@pytest.mark.parametrize(
    ("message", "expected"),
    [("1", 1), ("200", 200), ("0", None), ("-1", None), ("201", None), ("1.5", None), ("NaN", None)],
)
def test_workspace_setup_validates_guided_cts_max_fanout(message, expected) -> None:
    def reject_codex(_context: dict[str, object]) -> GuiWorkspaceSetupProposal:
        raise AssertionError("Explicit fanout values must be validated locally")

    events: list[dict[str, object]] = []
    provider = EcosAgentProvider(emit=events.append, workspace_setup_parser=reject_codex)
    session_id = provider.start_session({})["sessionId"]
    session = provider.sessions[session_id]
    session.phase = "workspace_max_fanout"
    session.pending_interaction = None
    provider.send_message({"sessionId": session_id, "message": message})

    if expected is None:
        assert session.phase == "workspace_max_fanout"
        assert session.workspace_setup.max_fanout == 32
        assert "integer from 1 to 200" in last_event(events, "message")["text"]
    else:
        assert session.phase == "workspace_utilization"
        assert session.workspace_setup.max_fanout == expected


@pytest.mark.parametrize("fanout", ["0", "-1", "201", "1.5"])
def test_workspace_setup_rejects_invalid_free_text_fanout(fanout) -> None:
    with pytest.raises(ValueError, match="Max Fanout must be an integer from 1 to 200"):
        _deterministic_spec_correction(f"Set max fanout to {fanout}")


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        ("Set max fanout to 1,000,000", None),
        ("Change max fanout from 32 to 201", None),
        ("Change max fanout from 32 to 1.5", None),
        ("Change max fanout from 32 to 200", 200),
        ("Set max fanout to 1", 1),
        ("Max Fanout (was 32) = 0", None),
        ("把最大扇出从 32 改为 -1", None),
        ("将最大扇出从 32 设为 64", 64),
    ],
)
def test_workspace_confirmation_validates_requested_fanout(
    tmp_path: Path, message: str, expected: int | None
) -> None:
    def reject_codex(_context: dict[str, object]) -> GuiWorkspaceSetupProposal:
        raise AssertionError("Explicit fanout corrections must be validated locally")

    rtl, _, _, pdk = write_workspace_inputs(tmp_path)
    events: list[dict[str, object]] = []
    provider = EcosAgentProvider(emit=events.append, workspace_setup_parser=reject_codex)
    session_id = provider.start_session({})["sessionId"]
    session = provider.sessions[session_id]
    session.phase = "workspace_confirmation"
    session.pending_interaction = None
    session.workspace_setup_id = "setup-fanout"
    session.workspace_inputs.project_root = str(tmp_path)
    session.workspace_inputs.project_name = "gcd"
    session.workspace_inputs.rtl_path = str(rtl)
    session.workspace_inputs.pdk_root = str(pdk)
    initial_setup = proposal(
        workspace_name="ws_0001",
        design_name="gcd",
        top_module="gcd",
        clock_name="clk",
        frequency_mhz=50,
        max_fanout=32,
        utilitization=0.7,
        target_density=0.5,
        target_overflow=0.1,
        rtl_path=str(rtl),
        pdk_root=str(pdk),
        project_root=str(tmp_path),
    )
    session.workspace_setup = initial_setup
    initial_values = initial_setup.model_dump()
    events.clear()

    provider.send_message({"sessionId": session_id, "message": message})

    assert session.phase == "workspace_confirmation"
    if expected is None:
        assert "Max Fanout must be an integer from 1 to 200" in last_event(events, "error")["text"]
        assert session.workspace_setup.model_dump() == initial_values
    else:
        assert session.workspace_setup.max_fanout == expected
        assert not any(event["type"] == "error" for event in events)
