"""Design names ride the workspace context; they are never inferred.

``workspaceDesignId`` arrives from the ECC workspace snapshot through the Agent
request (``provider_lifecycle._sync_workspace_context``) and stays in sync on
every request. Artifact file names and workspace directory names are not
parsed: ``gcd_macro_placement.def.gz`` is as consistent with a ``gcd_macro``
design as it is with a ``gcd`` design behind a ``macro_placement`` step.
"""

from __future__ import annotations

from pathlib import Path

from ecos_agent.gui.provider import EcosAgentProvider
from ecos_agent.gui.provider_common import _design_id_for_workspace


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
    assert session.inherited_design_name == "gcd"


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
    assert session.inherited_design_name is None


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
    assert provider.sessions[session_id].inherited_design_name == "gcd_macro"
