"""Step-directory resolution: every reader goes through ``home/flow.json``.

The review matrix this file pins: a new workspace whose ledger records
directories, an old workspace without a ledger, a missing directory, an
unknown step, and indexed/duplicate directories. Legacy trees must resolve
byte-identically to the pre-rename stems (ledger replays rebuild checkpoint
manifests from these names), with a warning.
"""

from __future__ import annotations

import json
import warnings
from pathlib import Path

import pytest

from ecos_agent.ecc_contracts import persisted_step_name
from ecos_agent.workspace.flow_layout import (
    LEGACY_STEP_DIRECTORIES,
    STEP_DIRECTORIES,
    STEP_TOOLS,
    LegacyStepDirectoryWarning,
    StepDirectoryLayout,
    legacy_step_directories,
    resolve_step_directory,
    resolve_step_path,
)

GOLDEN_PATH = (
    Path(__file__).parent.parent / "optimization" / "fixtures" / "step_directories.json"
)


def _write_flow(root: Path, steps: list[dict[str, object]]) -> None:
    (root / "home").mkdir(parents=True, exist_ok=True)
    (root / "home" / "flow.json").write_text(
        json.dumps({"schema_version": 3, "steps": steps}), encoding="utf-8"
    )


def _mkdirs(root: Path, *names: str) -> None:
    for name in names:
        (root / name).mkdir(parents=True, exist_ok=True)


def _legacy_names(root: Path, stage: str) -> str:
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        name = resolve_step_directory(root, stage)
    assert any(item.category is LegacyStepDirectoryWarning for item in caught)
    return name


def test_stem_tables_match_the_shared_golden_contract() -> None:
    """The TypeScript mirror pins this same fixture (eccStepDirectories.ts)."""
    golden = json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))
    for stage, row in golden.items():
        assert persisted_step_name(stage) == row["persisted"]
        assert STEP_TOOLS[row["persisted"]] == row["tool"]
        assert STEP_DIRECTORIES[row["persisted"]] == row["base"]
        assert list(legacy_step_directories(stage)) == row["legacy"]
    assert set(STEP_TOOLS) == {row["persisted"] for row in golden.values()}
    assert set(STEP_DIRECTORIES.values()) == {row["base"] for row in golden.values()}
    assert set(LEGACY_STEP_DIRECTORIES) <= set(golden)


def test_recorded_directory_wins_over_names_on_disk(tmp_path: Path) -> None:
    _write_flow(
        tmp_path,
        [
            {"name": "placement", "tool": "dreamplace", "directory": "07_placement_dreamplace"},
            {"name": "harden", "tool": "ecc", "directory": "22_harden_ecc"},
        ],
    )
    _mkdirs(tmp_path, "placement_dreamplace", "07_placement_dreamplace")
    layout = StepDirectoryLayout.at(tmp_path)
    assert layout.name("place") == "07_placement_dreamplace"
    assert layout.name("Harden") == "22_harden_ecc"
    # Either caller spelling finds the record written in either spelling.
    assert layout.name("placement") == "07_placement_dreamplace"
    assert layout.name("harden") == "22_harden_ecc"


def test_unrecorded_step_inherits_the_highest_indexed_directory(tmp_path: Path) -> None:
    _write_flow(tmp_path, [{"name": "routing", "tool": "ecc", "directory": "11_routing_ecc"}])
    _mkdirs(
        tmp_path,
        "11_routing_ecc",
        "07_placement_dreamplace",
        "12_placement_dreamplace",
        "07_synthesis_yosys",
    )
    assert resolve_step_directory(tmp_path, "place") == "12_placement_dreamplace"
    assert resolve_step_directory(tmp_path, "Synthesis") == "07_synthesis_yosys"


def test_missing_directory_resolves_to_the_base_name(tmp_path: Path) -> None:
    _write_flow(tmp_path, [{"name": "routing", "tool": "ecc", "directory": "11_routing_ecc"}])
    assert resolve_step_directory(tmp_path, "place") == "placement_dreamplace"
    assert resolve_step_directory(tmp_path, "Harden") == "harden_ecc"


def test_unknown_step_names_pass_through(tmp_path: Path) -> None:
    _write_flow(tmp_path, [{"name": "routing", "tool": "ecc", "directory": "11_routing_ecc"}])
    assert resolve_step_directory(tmp_path, "custom_future_step") == "custom_future_step"
    # Inserted steps are unpinned but always record their directory.
    _write_flow(
        tmp_path,
        [
            {"name": "routing", "tool": "ecc", "directory": "11_routing_ecc"},
            {"name": "lec@synthesis", "tool": "kepler_formal", "directory": "02_lec@synthesis_kepler_formal"},
        ],
    )
    assert (
        resolve_step_directory(tmp_path, "lec@synthesis")
        == "02_lec@synthesis_kepler_formal"
    )


def test_legacy_workspace_without_flow_json_resolves_pre_rename_stems(tmp_path: Path) -> None:
    _mkdirs(tmp_path, "place_dreamplace", "Harden_ecc")
    assert _legacy_names(tmp_path, "place") == "place_dreamplace"
    assert _legacy_names(tmp_path, "Harden") == "Harden_ecc"
    # Persisted spellings reach the same stems.
    assert _legacy_names(tmp_path, "placement") == "place_dreamplace"
    assert _legacy_names(tmp_path, "harden") == "Harden_ecc"


def test_legacy_workspace_with_directoryless_ledger(tmp_path: Path) -> None:
    _write_flow(
        tmp_path,
        [{"name": "Synthesis", "state": "Success"}, {"name": "Harden", "state": "Success"}],
    )
    _mkdirs(tmp_path, "Synthesis_yosys", "Harden_ecc")
    assert _legacy_names(tmp_path, "Synthesis") == "Synthesis_yosys"
    assert _legacy_names(tmp_path, "Harden") == "Harden_ecc"


def test_legacy_primary_stem_wins_over_indexed_variant(tmp_path: Path) -> None:
    """Byte-identical to the old constants whenever they resolved at all."""
    _mkdirs(tmp_path, "place_dreamplace", "07_place_dreamplace")
    assert _legacy_names(tmp_path, "place") == "place_dreamplace"


def test_legacy_alternative_spelling_found_on_disk(tmp_path: Path) -> None:
    _mkdirs(tmp_path, "postRouteLec_yosys_lec")
    assert _legacy_names(tmp_path, "postRouteLec") == "postRouteLec_yosys_lec"


def test_legacy_indexed_variant_found_on_disk(tmp_path: Path) -> None:
    _mkdirs(tmp_path, "07_place_dreamplace", "03_place_dreamplace")
    assert _legacy_names(tmp_path, "place") == "07_place_dreamplace"


def test_legacy_stem_is_returned_when_nothing_exists(tmp_path: Path) -> None:
    assert _legacy_names(tmp_path, "place") == "place_dreamplace"


def test_renamed_tree_without_ledger_finds_the_new_base(tmp_path: Path) -> None:
    _mkdirs(tmp_path, "placement_dreamplace")
    assert _legacy_names(tmp_path, "place") == "placement_dreamplace"


def test_invalid_recorded_directories_fall_back_to_legacy_stems(tmp_path: Path) -> None:
    """A record without a usable directory never overrides the fallback."""
    _write_flow(
        tmp_path,
        [
            {"name": "placement", "tool": "dreamplace", "directory": "a/b"},
            {"name": "routing", "tool": "ecc", "directory": ""},
        ],
    )
    assert _legacy_names(tmp_path, "place") == "place_dreamplace"


def test_valid_records_still_resolve_when_siblings_are_invalid(tmp_path: Path) -> None:
    _write_flow(
        tmp_path,
        [
            {"name": "placement", "tool": "dreamplace", "directory": "07_placement_dreamplace"},
            {"name": "routing", "tool": "ecc", "directory": "a/b"},
        ],
    )
    assert resolve_step_directory(tmp_path, "place") == "07_placement_dreamplace"
    assert resolve_step_directory(tmp_path, "route") == "routing_ecc"


def test_refs_are_workspace_relative_paths(tmp_path: Path) -> None:
    _write_flow(
        tmp_path,
        [{"name": "sta", "tool": "ecc", "directory": "18_sta_ecc"}],
    )
    layout = StepDirectoryLayout.at(tmp_path)
    assert layout.ref("sta", "feature", "sta.step.json") == "18_sta_ecc/feature/sta.step.json"
    assert layout.path("sta") == tmp_path / "18_sta_ecc"
    assert resolve_step_path(tmp_path, "sta") == tmp_path / "18_sta_ecc"


def test_step_names_follow_the_ledger_spelling(tmp_path: Path) -> None:
    """ECC names feature files after the persisted step name (cts.step.json)."""
    _write_flow(tmp_path, [{"name": "cts", "tool": "ecc", "directory": "09_cts_ecc"}])
    assert StepDirectoryLayout.at(tmp_path).step_name("CTS") == "cts"
    # A legacy tree kept the RPC-era spelling in its file names.
    legacy = StepDirectoryLayout.at(tmp_path / "legacy")
    assert legacy.step_name("CTS") == "CTS"
    assert legacy.step_name("Harden") == "Harden"


def test_step_facts_blocks_accept_either_era_spelling(tmp_path: Path) -> None:
    """The facts block mirrors the tree's file-name spelling (cts vs CTS)."""
    _write_flow(tmp_path, [{"name": "cts", "tool": "ecc", "directory": "09_cts_ecc"}])
    layout = StepDirectoryLayout.at(tmp_path)
    assert layout.step_facts_block("CTS", {"cts": {"a": 1}}) == {"a": 1}
    # A mixed tree still finds the pre-rename block spelling.
    assert layout.step_facts_block("CTS", {"CTS": {"a": 1}}) == {"a": 1}
    legacy = StepDirectoryLayout.at(tmp_path / "legacy")
    assert legacy.step_facts_block("CTS", {"CTS": {"a": 1}}) == {"a": 1}
    assert legacy.step_facts_block("CTS", {"cts": {"a": 1}}) == {"a": 1}
    assert layout.step_facts_block("CTS", {"sta": {}}) == {}
    assert layout.step_facts_block("CTS", None) == {}
