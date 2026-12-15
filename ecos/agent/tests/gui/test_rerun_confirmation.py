"""Provider confirmation for reruns of bounded ECC workspaces."""

from pathlib import Path

from ecos_agent.gui.provider import EcosAgentProvider

from .provider_support import last_event, send_session_input, write_rerun_workspace


def test_bounded_rerun_confirms_only_the_selected_stage(tmp_path: Path) -> None:
    workspace = tmp_path / "gcd"
    write_rerun_workspace(workspace, ("placement", "dreamplace"))
    artifact = "01_placement_dreamplace/output/gcd_placement.def.gz"
    events: list[dict[str, object]] = []
    provider = EcosAgentProvider(emit=events.append)
    session_id = provider.start_session(
        {"directory": str(workspace), "mode": "workspace"}
    )["sessionId"]

    for message in ("1", "1", "1"):
        send_session_input(provider, session_id, message)

    scope = last_event(events, "interaction")["interaction"]
    assert [option["label"] for option in scope["options"]] == [
        "Rerun only the selected stage, then stop"
    ]
    send_session_input(provider, session_id, "2")
    assert provider.sessions[session_id].phase == "rerun_scope"
    assert not any(event["type"] == "contract" for event in events)

    send_session_input(provider, session_id, "1")
    frozen = last_event(events, "contract")["contract"]["workspace_rerun"]
    assert frozen["schema_version"] == "flow-agent.workspace_rerun_contract.v1"
    assert frozen["target_step"] == frozen["end_step"] == "place"
    assert frozen["execution_scope"] == "single_step"
    assert frozen["source_stage_artifact"] == artifact
    assert not any(event["type"] == "workspace_rerun" for event in events)

    send_session_input(provider, session_id, "1")
    assert last_event(events, "workspace_rerun")["workspaceRerun"] == frozen
