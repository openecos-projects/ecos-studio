"""Workspace setup with an ECC-FE handoff instead of RTL inputs."""

import json
from pathlib import Path

import pytest

from ecos_agent.workspace.setup import (
    WorkspaceInputs,
    workspace_setup_contract,
)

from .provider_support import (
    proposal as _proposal,
    write_workspace_inputs as _write_workspace_inputs,
)


def test_workspace_setup_contract_carries_an_ecc_fe_handoff(tmp_path: Path) -> None:
    rtl, filelist, sdc, pdk = _write_workspace_inputs(tmp_path)
    handoff = tmp_path / "handoff.json"
    handoff.write_text(json.dumps({"kind": "ecc-fe-handoff"}), encoding="utf-8")

    contract = workspace_setup_contract(
        _proposal(
            workspace_name="ws_0001",
            design_name="gcd",
            top_module="gcd",
            clock_name="clk",
            flow_start="synthesis",
            flow_end="harden",
        ),
        WorkspaceInputs(
            project_root=str(tmp_path),
            fe_handoff_path=str(handoff),
            sdc_path=str(sdc),
            pdk_root=str(pdk),
        ),
        "en",
        "setup-fe-handoff",
    )

    # The handoff carries the verified RTL: no separate RTL inputs travel.
    assert contract["fe_handoff"] == str(handoff)
    assert contract["rtl_list"] == []
    assert contract["filelist"] is None

    with pytest.raises(ValueError, match="not both"):
        workspace_setup_contract(
            _proposal(
                workspace_name="ws_0001",
                design_name="gcd",
                top_module="gcd",
                clock_name="clk",
                flow_start="synthesis",
                flow_end="harden",
            ),
            WorkspaceInputs(
                project_root=str(tmp_path),
                rtl_path=str(rtl),
                filelist_path=str(filelist),
                fe_handoff_path=str(handoff),
                sdc_path=str(sdc),
                pdk_root=str(pdk),
            ),
            "en",
            "setup-fe-conflict",
        )
