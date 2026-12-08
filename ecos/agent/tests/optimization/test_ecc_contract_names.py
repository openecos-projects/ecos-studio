"""The ECC persisted step names are the wire and ledger vocabulary.

`ecos/agent/docs/ecc-agent-rpc.md` §1 pins them. These tests keep the agent
naming steps to ECC in ECC's spelling, and reading `home/flow.json` written
in either spelling.
"""

from __future__ import annotations

import json
from pathlib import Path

from ecos_agent.ecc_contracts import (
    ECC_PERSISTED_STEP_NAMES,
    ECCStepName,
    matches_flow_step_name,
    persisted_step_name,
)
from ecos_agent.optimization.observations import build_terminal_observation
from tests.optimization.observation_support import frozen_workspace


def test_every_stage_id_translates_to_its_ecc_persisted_name() -> None:
    assert set(ECC_PERSISTED_STEP_NAMES) == {stage.value for stage in ECCStepName} | {
        "Floorplan"
    }
    assert persisted_step_name("Harden") == "harden"
    assert persisted_step_name("Floorplan") == "floorplan"
    assert persisted_step_name("place") == "placement"
    assert persisted_step_name("route") == "routing"
    # Inserted LEC steps already carry ECC names.
    assert persisted_step_name("lec@cts") == "lec@cts"


def test_persisted_step_names_match_the_shared_golden_contract() -> None:
    """The Electron mirror reads this same golden file.

    `ecos/gui/packages/shared/src/contracts/eccFlowSteps.test.ts` pins
    `ECC_PERSISTED_STEP_NAMES` to this fixture, so a change to either table
    without regenerating the golden fails both suites.
    """
    golden_path = Path(__file__).parent / "fixtures" / "persisted_step_names.json"
    golden = json.loads(golden_path.read_text(encoding="utf-8"))
    assert golden == ECC_PERSISTED_STEP_NAMES
    assert list(golden) == [stage.value for stage in ECCStepName] + ["Floorplan"]


def test_flow_step_names_match_under_either_spelling() -> None:
    assert matches_flow_step_name("Synthesis", "Synthesis")
    assert matches_flow_step_name("synthesis", "Synthesis")
    assert not matches_flow_step_name("sta", "Synthesis")
    assert not matches_flow_step_name(None, "Synthesis")


def test_terminal_observation_reads_flow_steps_renamed_by_ecc(
    frozen_workspace: Path,
) -> None:
    """A workspace whose ledger uses ECC's persisted names observes identically.

    ECC renamed its persisted step names in `feat(runtime)!: add step workers`
    (#380); a reader pinned to one spelling would reject such a workspace.
    """
    flow_path = frozen_workspace / "home" / "flow.json"
    flow = json.loads(flow_path.read_text(encoding="utf-8"))
    for step in flow["steps"]:
        step["name"] = persisted_step_name(step["name"])
    flow_path.write_text(json.dumps(flow), encoding="utf-8")

    observation = build_terminal_observation(frozen_workspace)

    assert observation.evidence_valid is True
    assert observation.signoff_gates.drc_clean.value == "pass"
    assert observation.observation_id == "terminal-Harden"
