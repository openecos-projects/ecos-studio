"""``_design_id_for_workspace`` resolves design ids in either naming era.

The fallback reads the placement outputs (``<design>_<step>.<ext>``: post-rename
``gcd_placement.gds``, pre-rename ``gcd_place.gds``) through the workspace's own
``home/flow.json`` ledger instead of a hardcoded directory stem.
"""

from __future__ import annotations

import json
from pathlib import Path

from ecos_agent.gui.provider_common import _design_id_for_workspace


def _write_placement_output(root: Path, directory: str, artifact: str) -> Path:
    output = root / directory / "output"
    output.mkdir(parents=True)
    path = output / artifact
    path.write_text("stub", encoding="utf-8")
    return path


def _write_flow(root: Path, records: list[dict[str, str]]) -> None:
    home = root / "home"
    home.mkdir(parents=True, exist_ok=True)
    (home / "flow.json").write_text(
        json.dumps({"schema_version": 3, "steps": records}), encoding="utf-8"
    )


def test_design_id_reads_post_rename_placement_output(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    _write_placement_output(workspace, "placement_dreamplace", "gcd_placement.gds")

    assert _design_id_for_workspace(str(workspace)) == "gcd"


def test_design_id_reads_legacy_placement_output(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    _write_placement_output(workspace, "place_dreamplace", "gcd_place.gds")

    assert _design_id_for_workspace(str(workspace)) == "gcd"


def test_design_id_resolves_recorded_directory_first(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    _write_flow(
        workspace,
        [{"name": "placement", "tool": "dreamplace", "state": "completed",
          "directory": "06_placement_dreamplace", "category": "PNR"}],
    )
    _write_placement_output(workspace, "06_placement_dreamplace", "gcd_placement.gds")

    assert _design_id_for_workspace(str(workspace)) == "gcd"


def test_design_id_inherits_indexed_directory_without_ledger(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    _write_placement_output(workspace, "07_placement_dreamplace", "gcd_placement.gds")

    assert _design_id_for_workspace(str(workspace)) == "gcd"


def test_design_id_scans_step_outputs_as_last_resort(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    _write_placement_output(workspace, "custom_stage", "gcd_placement.gds")

    assert _design_id_for_workspace(str(workspace)) == "gcd"


def test_design_id_falls_back_to_workspace_name(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()

    assert _design_id_for_workspace(str(workspace)) == "workspace"


def test_design_id_prefers_params_over_artifacts(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    home = workspace / "home"
    home.mkdir(parents=True)
    (home / "params.toml").write_text('[design]\nname = "gcd"\n', encoding="utf-8")
    _write_placement_output(workspace, "placement_dreamplace", "other_placement.gds")

    assert _design_id_for_workspace(str(workspace)) == "gcd"
