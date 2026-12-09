"""Resolve a step's workspace directory through its ``home/flow.json`` record.

ECC names every step directory ``<step>_<tool>`` (``synthesis_yosys``), or
``NN_<step>_<tool>`` when the flow ledger records its position
(``07_placement_dreamplace``). Workspaces created before
``feat(runtime)!: add step workers`` (#380) carry the pre-rename stems
(``place_dreamplace``, ``Harden_ecc``) instead. ``home/flow.json`` is the only
place where a step's actual directory name lives
(``ecos/agent/docs/ecc-agent-rpc.md`` §1), so readers resolve through this
module instead of spelling directory names themselves.

Resolution mirrors ECC's ``chipcompiler.data.step.directories`` — the agent
ships without the ECC runtime and cannot import it:

1. the ``directory`` a flow record carries wins (the record is authoritative);
2. a step absent from a bounded ledger inherits the highest-indexed unrecorded
   directory whose unindexed name is its ``<step>_<tool>`` base;
3. otherwise the base name itself.

A workspace whose ledger records no directories is a pre-rename tree: every
lookup falls back to the exact pre-rename stem the readers used to hardcode
(so replayed ledgers and rebuilt checkpoint manifests stay byte-identical),
announced with a :class:`LegacyStepDirectoryWarning`. The stem tables are
pinned by the shared golden contract
``tests/optimization/fixtures/step_directories.json``, which the TypeScript
mirror (``gui/packages/shared/src/contracts/eccStepDirectories.ts``) reads too.
"""

from __future__ import annotations

import json
import warnings
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path, PurePath

from ecos_agent.ecc_contracts import persisted_step_name

#: Step name -> tool, mirroring ECC ``chipcompiler/data/step/directories.py``,
#: plus the two steps ECOS reads that own no ECC directory-table entry
#: (``timing_optimization_sizer`` is the one pre-rename stem that never moved).
STEP_TOOLS: Mapping[str, str] = {
    "synthesis": "yosys",
    "lec": "kepler_formal",
    "pre_floorplan": "ecc",
    "macro_placement": "dreamplace",
    "post_floorplan": "ecc",
    "preplace": "sizer",
    "placement": "dreamplace",
    "diff_opt": "dreamplace",
    "diff_sizing": "dreamplace",
    "timing_optimization": "sizer",
    "cts": "ecc",
    "legalization": "dreamplace",
    "routing": "ecc",
    "filler": "ecc",
    "rcx": "ecc",
    "sta": "ecc",
    "power_analysis": "ecc",
    "emir": "ecc",
    "lvs": "ecc",
    "post_route_lec": "kepler_formal",
    "drc": "ecc",
    "antenna_check": "ecc",
    "harden": "ecc",
    "defview": "ecc",
}

#: Step name -> base ``<step>_<tool>`` directory, mirroring ECC
#: ``STEP_DIRECTORIES``. ECC renamed its persisted step names in #380; the
#: table is keyed by the persisted names (see ``ECC_PERSISTED_STEP_NAMES``).
STEP_DIRECTORIES: Mapping[str, str] = {
    step: f"{step}_{tool}" for step, tool in STEP_TOOLS.items()
}

#: The pre-rename stems the readers hardcoded before #380, keyed by RPC stage
#: id (``ECCStepName`` spellings). Primary spelling first: a legacy tree
#: resolves byte-identically to the old constants so ledger replays and
#: checkpoint manifests stay stable, while alternative spellings seen in the
#: wild (``postRouteLec_yosys_lec``) are still found on disk.
LEGACY_STEP_DIRECTORIES: Mapping[str, tuple[str, ...]] = {
    "Synthesis": ("Synthesis_yosys",),
    "preFloorplan": ("preFloorplan_ecc",),
    "macroPlacement": ("macroPlacement_dreamplace",),
    "postFloorplan": ("postFloorplan_ecc",),
    "preplace": ("preplace_sizer",),
    "place": ("place_dreamplace",),
    "diff_sizing": ("diff_sizing_dreamplace",),
    "CTS": ("CTS_ecc",),
    "legalization": ("legalization_dreamplace",),
    "Timing optimization": ("timing_optimization_sizer",),
    "route": ("route_ecc",),
    "filler": ("filler_ecc",),
    "lvs": ("lvs_ecc",),
    "drc": ("drc_ecc",),
    "antennaCheck": ("antennaCheck_ecc",),
    "postRouteLec": ("postRouteLec_kepler_formal", "postRouteLec_yosys_lec"),
    "RCX": ("RCX_ecc",),
    "sta": ("sta_ecc",),
    "powerAnalysis": ("powerAnalysis_ecc",),
    "emir": ("emir_ecc",),
    "Harden": ("Harden_ecc",),
}

#: Persisted name spelling of :data:`LEGACY_STEP_DIRECTORIES`, so callers may
#: pass either vocabulary.
_LEGACY_BY_PERSISTED_NAME: Mapping[str, tuple[str, ...]] = {
    persisted_step_name(stage): directories
    for stage, directories in LEGACY_STEP_DIRECTORIES.items()
}


class LegacyStepDirectoryWarning(UserWarning):
    """A pre-rename workspace resolved through its legacy step-directory stem."""


def step_directory_base(stage: str) -> str:
    """The ``<step>_<tool>`` base directory ECC names *stage* (any spelling)."""
    return STEP_DIRECTORIES.get(persisted_step_name(stage), persisted_step_name(stage))


def legacy_step_directories(stage: str) -> tuple[str, ...]:
    """The pre-rename stems of *stage* (any spelling); empty when unpinned."""
    persisted = persisted_step_name(stage)
    return LEGACY_STEP_DIRECTORIES.get(stage) or _LEGACY_BY_PERSISTED_NAME.get(persisted, ())


@dataclass(frozen=True)
class StepDirectoryLayout:
    """Step name -> directory for one workspace, resolved once.

    A snapshot of ``home/flow.json`` and the directory listing: build one per
    observation or manifest so every path in it agrees on the same workspace
    state.
    """

    root: Path
    _records: tuple[Mapping[str, object], ...]
    _present: frozenset[str]
    _inherited: Mapping[str, str]

    @classmethod
    def at(cls, root: Path | str) -> StepDirectoryLayout:
        root = Path(root)
        records = _flow_step_records(root)
        present = frozenset(_directory_names(root))
        recorded = {
            directory
            for record in records
            if _is_step_directory_name((directory := record.get("directory")))
        }
        inherited: dict[str, str] = {}
        for directory in sorted(present - recorded, key=_index_order):
            if step_directory_index(directory) is not None:
                # Sorted ascending: the highest index wins on duplicates,
                # mirroring ECC's ``StepDirectories.inherited``.
                inherited[unindexed_step_directory(directory)] = directory
        return cls(root, records, present, inherited)

    def name(self, stage: str) -> str:
        """The directory name *stage* lives in under this workspace."""
        stage = str(stage)
        persisted = persisted_step_name(stage)
        # 1. The directory the step's flow record carries is authoritative.
        for record in reversed(self._records):
            if _record_matches_step(record.get("name"), stage, persisted):
                directory = record.get("directory")
                if _is_step_directory_name(directory):
                    return str(directory)
        base = step_directory_base(stage)
        if self._records and any(
            _is_step_directory_name(record.get("directory")) for record in self._records
        ):
            # 2/3. A ledger that records directories: an unrecorded step
            # inherits its highest-indexed directory, else its base name.
            return self._inherited.get(base, base)
        # A pre-rename tree: byte-identical to the stems the readers hardcoded.
        legacy = legacy_step_directories(stage)
        if legacy:
            warnings.warn(
                f"workspace predates the ECC step-directory rename; "
                f"resolving {stage} through legacy stem {legacy[0]!r}",
                LegacyStepDirectoryWarning,
            )
            for candidate in legacy:
                if candidate in self._present:
                    return candidate
            for candidate in legacy:
                inherited = self._inherited.get(candidate)
                if inherited is not None:
                    return inherited
            # A renamed tree without its ledger: the new base still beats a
            # dangling legacy stem (the pre-resolver code could not read it
            # either, so no replay depends on the dead name).
            if base in self._present:
                return base
            inherited = self._inherited.get(base)
            if inherited is not None:
                return inherited
            return legacy[0]
        # Unpinned steps (``lec@synthesis``) always carry their directory in
        # the record; without one there is nothing better than the name itself.
        return persisted

    def path(self, stage: str) -> Path:
        """Absolute path of *stage*'s directory."""
        return self.root / self.name(stage)

    def step_name(self, stage: str) -> str:
        """The step name the ledger persists for *stage*.

        ECC names per-step feature files after it (``feature/cts.step.json``,
        ``output/<design>_harden.gds``); a legacy tree kept the RPC-era
        spelling in those names (``CTS.step.json``, ``<design>_Harden.gds``).
        """
        stage = str(stage)
        persisted = persisted_step_name(stage)
        for record in reversed(self._records):
            if _record_matches_step(record.get("name"), stage, persisted):
                name = record.get("name")
                return name if isinstance(name, str) else persisted
        if self._records and any(
            _is_step_directory_name(record.get("directory")) for record in self._records
        ):
            return persisted
        return stage

    def ref(self, stage: str, *parts: str) -> str:
        """Workspace-relative POSIX reference ``<directory>/<parts>``.

        The shape observers record in ``evidence_ref`` and manifest entries:
        always a real relative path into this workspace's tree.
        """
        return "/".join((self.name(stage), *parts))

    def qor_ref(self, stage: str) -> str:
        """The stage's ``analysis/qor_metrics.json`` report."""
        return self.ref(stage, "analysis", "qor_metrics.json")

    def hotspots_ref(self, stage: str) -> str:
        """The stage's ``analysis/qor_hotspots.json`` report."""
        return self.ref(stage, "analysis", "qor_hotspots.json")

    def checklist_ref(self, stage: str) -> str:
        """The stage's ``checklist.json`` signoff record."""
        return self.ref(stage, "checklist.json")

    def feature_step_ref(self, stage: str) -> str:
        """The stage's ``feature/<step>.step.json`` facts file.

        ECC names it after the step name the ledger persists
        (``feature/cts.step.json``; a legacy tree kept ``feature/CTS.step.json``).
        """
        return self.ref(stage, "feature", f"{self.step_name(stage)}.step.json")

    def step_facts_block(self, stage: str, payload: object) -> Mapping[str, object]:
        """The stage's facts block in its ``feature/<step>.step.json``.

        The block is keyed by the step name the tree's ledger spells (``cts``
        after the ECC rename, ``CTS`` before it, mirroring the file name);
        accept either spelling so both workspace eras read.
        """
        if not isinstance(payload, Mapping):
            return {}
        keys = dict.fromkeys((self.step_name(stage), str(stage), persisted_step_name(stage)))
        for key in keys:
            block = payload.get(key)
            if isinstance(block, Mapping):
                return block
        return {}


def resolve_step_directory(root: Path | str, stage: str) -> str:
    """The directory name *stage* lives in under workspace *root*."""
    return StepDirectoryLayout.at(root).name(stage)


def resolve_step_path(root: Path | str, stage: str) -> Path:
    """The absolute path of *stage*'s directory under workspace *root*."""
    return StepDirectoryLayout.at(root).path(stage)


def step_directory_index(name: str) -> int | None:
    """The index prefix of a step directory name (7 for ``07_placement_dreamplace``)."""
    prefix, separator, stem = name.partition("_")
    if separator and len(prefix) >= 2 and prefix.isdigit() and stem:
        return int(prefix)
    return None


def unindexed_step_directory(name: str) -> str:
    """*name* without its index prefix (``07_placement_dreamplace`` -> ``placement_dreamplace``)."""
    if step_directory_index(name) is None:
        return name
    return name.partition("_")[2]


def _record_matches_step(name: object, stage: str, persisted: str) -> bool:
    """Whether a flow record name is *stage* under any spelling.

    Old ledgers persist ``place``/``Harden``, new ledgers
    ``placement``/``harden``; matching runs both directions so either caller
    spelling finds either record spelling.
    """
    if not isinstance(name, str):
        return False
    return name in (stage, persisted) or persisted_step_name(name) == persisted


def _is_step_directory_name(name: object) -> bool:
    return (
        isinstance(name, str)
        and bool(name)
        and name not in {".", ".."}
        and PurePath(name).name == name
    )


def _flow_step_records(root: Path) -> tuple[Mapping[str, object], ...]:
    """``home/flow.json`` step records; empty without a readable ledger."""
    try:
        payload = json.loads((root / "home" / "flow.json").read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return ()
    steps = payload.get("steps") if isinstance(payload, Mapping) else None
    if not isinstance(steps, Sequence) or isinstance(steps, (str, bytes)):
        return ()
    return tuple(record for record in steps if isinstance(record, Mapping))


def _directory_names(root: Path) -> list[str]:
    try:
        return [entry.name for entry in root.iterdir() if entry.is_dir()]
    except OSError:
        return []


def _index_order(directory: str) -> tuple[int, str]:
    return (step_directory_index(directory) or 0, directory)
