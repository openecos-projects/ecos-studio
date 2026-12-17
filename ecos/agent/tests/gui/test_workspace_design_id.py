"""Design names ride the workspace context; they are never inferred.

``workspaceDesignId`` arrives from the ECC workspace snapshot through the Agent
request (``provider_lifecycle._sync_workspace_context``) and stays in sync on
every request. Artifact file names and workspace directory names are not
parsed: ``gcd_macro_placement.def.gz`` is as consistent with a ``gcd_macro``
design as it is with a ``gcd`` design behind a ``macro_placement`` step.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from ecos_agent.gui.provider import EcosAgentProvider
from ecos_agent.gui.provider_common import _design_id_for_workspace

from .provider_support import send_session_input, write_rerun_workspace


def _write_placement_output(root: Path, directory: str, artifact: str) -> Path:
    output = root / directory / "output"
    output.mkdir(parents=True)
    path = output / artifact
    path.write_text("stub", encoding="utf-8")
    return path


def test_design_id_reads_workspace_parameters(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    home = workspace / "home"
    home.mkdir(parents=True)
    (home / "params.toml").write_text('[design]\nname = "gcd"\n', encoding="utf-8")

    assert _design_id_for_workspace(str(workspace)) == "gcd"


def test_design_id_is_not_inferred_from_artifact_names(tmp_path: Path) -> None:
    """Regression: `gcd_macro_placement.def.gz` must never read as `gcd_macro`."""
    workspace = tmp_path / "workspace"
    _write_placement_output(
        workspace, "06_placement_dreamplace", "gcd_macro_placement.def.gz"
    )
    _write_placement_output(workspace, "place_dreamplace", "gcd_macro_place.gds")

    assert _design_id_for_workspace(str(workspace)) is None


def test_design_id_is_not_inferred_from_directory_name(tmp_path: Path) -> None:
    workspace = tmp_path / "gcd_macro"
    workspace.mkdir()

    assert _design_id_for_workspace(str(workspace)) is None


def test_workspace_context_design_id_overrides_misleading_artifacts(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "workspace"
    _write_placement_output(
        workspace, "06_placement_dreamplace", "gcd_macro_placement.def.gz"
    )
    provider = EcosAgentProvider(emit=lambda _event: None)

    session_id = provider.start_session(
        {
            "directory": str(workspace),
            "mode": "workspace",
            "workspaceDesignId": "gcd",
        }
    )["sessionId"]

    session = provider.sessions[session_id]
    assert session.workspace_design_id == "gcd"
    send_session_input(provider, session_id, "1")
    assert session.design_id == "gcd"


def test_start_session_does_not_infer_design_name_from_workspace(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "gcd_macro"
    _write_placement_output(workspace, "06_placement_dreamplace", "gcd_placement.gds")
    provider = EcosAgentProvider(emit=lambda _event: None)

    session_id = provider.start_session(
        {"directory": str(workspace), "mode": "workspace"}
    )["sessionId"]

    session = provider.sessions[session_id]
    assert session.workspace_design_id is None
    send_session_input(provider, session_id, "1")
    assert session.phase == "rerun_design"


def test_workspace_context_design_id_stays_in_sync_on_changes(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    provider = EcosAgentProvider(emit=lambda _event: None)
    session_id = provider.start_session(
        {
            "directory": str(workspace),
            "mode": "workspace",
            "workspaceDesignId": "gcd",
        }
    )["sessionId"]

    # The workspace changes hands; every request re-syncs the canonical name.
    provider.start_session(
        {
            "sessionId": session_id,
            "directory": str(workspace),
            "mode": "workspace",
            "reconnect": True,
            "workspaceDesignId": "gcd_macro",
        }
    )

    assert provider.sessions[session_id].workspace_design_id == "gcd_macro"
    send_session_input(provider, session_id, "1")
    assert provider.sessions[session_id].design_id == "gcd_macro"


@pytest.mark.parametrize("reconnect", [True, False], ids=["reconnect", "interaction"])
@pytest.mark.parametrize(
    "design_context", [{}, {"workspaceDesignId": "  "}], ids=["omitted", "blank"]
)
def test_rebind_uses_the_new_workspace_parameters_when_snapshot_omits_design(
    tmp_path: Path, reconnect: bool, design_context: dict[str, str]
) -> None:
    first = tmp_path / "first"
    first.mkdir()
    second = tmp_path / "second"
    write_rerun_workspace(second, ("placement", "dreamplace"))
    (second / "home" / "params.toml").write_text('[design]\nname = "gcd"\n', encoding="utf-8")
    provider = EcosAgentProvider(emit=lambda _event: None)
    session_id = provider.start_session(
        {
            "mode": "workspace",
            "directory": str(first),
            "workspaceId": "first",
            "workspaceDesignId": "fifo",
        }
    )["sessionId"]
    context = {"directory": str(second), "workspaceId": "second", **design_context}
    if reconnect:
        provider.start_session({"sessionId": session_id, "reconnect": True, **context})
        context = {}

    send_session_input(provider, session_id, "1", **context)
    send_session_input(provider, session_id, "1")

    session = provider.sessions[session_id]
    assert session.phase == "rerun_stage"
    assert session.rerun_discovery is not None
    assert session.rerun_discovery.source.design_id == "gcd"
    assert session.rerun_discovery.source.workspace_path == second


def test_replaced_workspace_without_a_design_prompts_instead_of_reusing_the_old_name(
    tmp_path: Path,
) -> None:
    provider = EcosAgentProvider(emit=lambda _event: None)
    session_id = provider.start_session(
        {
            "mode": "workspace",
            "directory": str(tmp_path),
            "workspaceId": "old",
            "workspaceDesignId": "fifo",
        }
    )["sessionId"]
    send_session_input(provider, session_id, "1", directory=str(tmp_path), workspaceId="new")

    assert provider.sessions[session_id].phase == "rerun_design"
