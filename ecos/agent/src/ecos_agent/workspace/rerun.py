"""Discover and freeze GUI-owned ECOS workspace rerun contracts."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from ecos_agent.ecc_contracts import (
    ECCParameterPatch,
    ECCParameterPatchItem,
    ECCStepName,
    matches_flow_step_name,
)
from ecos_agent.hashing import file_sha256
from ecos_agent.workspace.knob_registry import (
    BOOLEAN_KNOBS,
    KnobTarget,
    knob_spec,
    resolve_write,
    validate_value,
)
from ecos_agent.workspace.authorization import (
    assert_authorized_parameter_patch,
    authorized_knobs_for_step,
)


_STEP_NAMES = {step.value: step for step in ECCStepName}
_STEP_INDEX = {step: index for index, step in enumerate(_STEP_NAMES)}
_RERUN_SCOPES = ("single_step", "full_flow")
# Last entry of ECCStepName is the catalog terminus (today Harden; grows with the enum).
_CATALOG_END_STEP = list(ECCStepName)[-1]
_STAGE_OUTPUT_SUFFIXES = (".def.gz", ".v.gz", ".gds")
# Engines that own LEC steps; mirrored by the Electron-side LEC_STEP_TOOLS
# (workspaceRerun.ts). ECC names the post-rename engine `kepler_formal`.
_LEC_TOOLS = frozenset({"yosys_lec", "kepler_formal", "lec_dual"})
_STEP_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _-]{0,127}|lec@[a-z][a-z0-9_]*")
_STEP_STATES = ("Invalid", "Unstart", "Success", "Ongoing", "Pending", "Incomplete", "Skipped")
_TOOL_NAME = re.compile(r"[A-Za-z0-9_-]+")
_STEP_DIRECTORY = re.compile(r"[A-Za-z0-9_@-]+")
_RESERVED_DIRECTORIES = {"home", "config", "origin", "log", "defview", ".agent"}
BOOLEAN_RERUN_KNOBS = BOOLEAN_KNOBS


def _flow_step_key(name: str) -> str | None:
    """Map the recorded step name to its Agent stage id."""
    return next((key for key in _STEP_NAMES if matches_flow_step_name(name, key)), None)


@dataclass(frozen=True)
class _RerunStep:
    name: str
    tool: str
    directory: str
    completed: bool


@dataclass(frozen=True)
class GuiWorkspaceRerunSource:
    workspace_path: Path
    design_id: str
    flow_json_sha256: str
    end_step: ECCStepName
    allowed_stages: tuple[str, ...]
    stage_artifact_ref: dict[str, str]
    stage_artifact_sha256: dict[str, str]
    can_rerun_full_flow: bool = True


@dataclass(frozen=True)
class GuiWorkspaceRerunDiscovery:
    source: GuiWorkspaceRerunSource

    @property
    def allowed_stages(self) -> tuple[str, ...]:
        return self.source.allowed_stages


class GuiWorkspaceRerunContract(BaseModel):
    """Frozen contract consumed by the ECOS GUI workspace-rerun executor."""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["flow-agent.workspace_rerun_contract.v1"] = (
        "flow-agent.workspace_rerun_contract.v1"
    )
    source_workspace: str
    target_workspace: str
    rerun_id: str
    design_id: str
    target_step: ECCStepName
    end_step: ECCStepName
    execution_scope: Literal["single_step", "full_flow"]
    source_flow_json_sha256: str
    source_stage_artifact: str
    source_stage_artifact_sha256: str
    parameter_patch: list[ECCParameterPatchItem] = Field(default_factory=list, max_length=16)
    writes: list[dict[str, object]] = Field(default_factory=list, max_length=16)
    requires_gui_review: Literal[True] = True

    @field_validator("source_workspace", "target_workspace")
    @classmethod
    def require_absolute_workspace_path(cls, value: str) -> str:
        if not Path(value).is_absolute():
            raise ValueError("workspace path must be absolute")
        return value

    @field_validator("source_stage_artifact")
    @classmethod
    def require_relative_artifact_path(cls, value: str) -> str:
        path = Path(value)
        if not value or path.is_absolute() or ".." in path.parts:
            raise ValueError("stage artifact path must be workspace-relative")
        return value

    @model_validator(mode="after")
    def validate_execution_range(self) -> "GuiWorkspaceRerunContract":
        target_index = _STEP_INDEX[self.target_step.value]
        end_index = _STEP_INDEX[self.end_step.value]
        if end_index < target_index:
            raise ValueError("rerun end step precedes the target step")
        if self.execution_scope == "single_step" and self.end_step != self.target_step:
            raise ValueError("single-step rerun end step must match the target step")
        return self


class GuiWorkspaceRerunParameterProposal(BaseModel):
    """Untrusted Codex interpretation of one GUI parameter request."""

    model_config = ConfigDict(extra="forbid")

    schema_version: Literal["flow-agent.gui_workspace_rerun_parameter_proposal.v1"] = (
        "flow-agent.gui_workspace_rerun_parameter_proposal.v1"
    )
    parameter_patch: list[ECCParameterPatchItem] = Field(default_factory=list, max_length=16)
    summary: str = Field(min_length=1, max_length=512)

    @field_validator("parameter_patch", mode="before")
    @classmethod
    def normalize_boolean_values(cls, value: object) -> object:
        if not isinstance(value, list):
            return value
        return [
            {**item, "value": bool(item["value"])}
            if (
                isinstance(item, dict)
                and item.get("knob_id") in BOOLEAN_RERUN_KNOBS
                and type(item.get("value")) is int
                and item["value"] in {0, 1}
            )
            else item
            for item in value
        ]


class GuiWorkspaceRerunResolver:
    """Derive GUI rerun contracts from completed ECOS workspace evidence."""

    def __init__(self, workspace_root: Path) -> None:
        self.workspace_root = workspace_root.resolve()

    def discover(self, design_id: str) -> GuiWorkspaceRerunDiscovery:
        source = self._find_workspace(design_id)
        return self.discover_workspace(source, design_id)

    def discover_workspace(
        self, workspace_path: Path, design_id: str
    ) -> GuiWorkspaceRerunDiscovery:
        source = workspace_path.resolve()
        if (
            not source.is_relative_to(self.workspace_root)
            or not source.is_dir()
            or (source / "home").is_symlink()
            or (source / "home" / "flow.json").is_symlink()
            or not (source / "home" / "flow.json").is_file()
        ):
            raise ValueError("source workspace is invalid")
        flow_path = source / "home" / "flow.json"
        flow, flow_sha256 = self._read_flow(flow_path)
        stages = self._rerun_stages(flow, source)
        end_step = _STEP_NAMES[next(reversed(stages))]
        completed = {}
        for stage, record in stages.items():
            if record.completed:
                artifact = self._stage_output(source, design_id, record)
                if artifact is not None:
                    completed[stage] = artifact
        if not completed:
            raise ValueError(f"No completed rerun stages in ECOS workspace: {source}")
        return GuiWorkspaceRerunDiscovery(
            GuiWorkspaceRerunSource(
                workspace_path=source,
                design_id=design_id,
                flow_json_sha256=flow_sha256,
                end_step=end_step,
                can_rerun_full_flow=matches_flow_step_name(
                    flow["steps"][-1]["name"], _CATALOG_END_STEP
                ),
                allowed_stages=tuple(completed),
                stage_artifact_ref={
                    step: artifact.relative_to(source).as_posix()
                    for step, artifact in completed.items()
                },
                stage_artifact_sha256={
                    step: file_sha256(artifact) for step, artifact in completed.items()
                },
            )
        )

    def freeze(
        self,
        source: GuiWorkspaceRerunSource,
        target_step: str,
        parameter_patch: list[dict[str, object]],
        execution_scope: str,
    ) -> GuiWorkspaceRerunContract:
        if target_step not in source.allowed_stages:
            raise ValueError(f"{target_step} is not an allowed completed stage")
        if execution_scope not in _RERUN_SCOPES:
            raise ValueError("rerun execution scope is invalid")
        if execution_scope == "full_flow" and not source.can_rerun_full_flow:
            raise ValueError("This source flow ends before Harden. Choose a single-step rerun.")
        target = self._next_rerun_target(source.workspace_path, target_step)
        patch = self.validate_patch(target_step, parameter_patch)
        return GuiWorkspaceRerunContract(
            source_workspace=str(source.workspace_path),
            target_workspace=str(target),
            rerun_id=target.name,
            design_id=source.design_id,
            target_step=_STEP_NAMES[target_step],
            end_step=(
                _STEP_NAMES[target_step]
                if execution_scope == "single_step"
                else _CATALOG_END_STEP
            ),
            execution_scope=execution_scope,
            source_flow_json_sha256=source.flow_json_sha256,
            source_stage_artifact=source.stage_artifact_ref[target_step],
            source_stage_artifact_sha256=source.stage_artifact_sha256[target_step],
            parameter_patch=[] if patch is None else patch.items,
            writes=[] if patch is None else [resolve_write(item) for item in patch.items],
        )

    @staticmethod
    def _next_rerun_target(source_workspace: Path, target_step: str) -> Path:
        # Step names may contain spaces, but rerun ids must stay path-safe for
        # the Electron-side contract validation.
        step_slug = "_".join(target_step.lower().split())
        base = source_workspace.with_name(f"{source_workspace.name}_rerun_{step_slug}")
        for index in range(10_000):
            target = base if index == 0 else base.with_name(f"{base.name}_{index:04d}")
            if not target.exists():
                return target
        raise ValueError(f"no available rerun target for: {base}")

    def parameter_values(
        self, source: GuiWorkspaceRerunSource, target_step: str
    ) -> tuple[tuple[str, object], ...]:
        if target_step not in source.allowed_stages:
            raise ValueError("rerun stage is invalid")
        directory = Path(source.stage_artifact_ref[target_step]).parts[0]
        return self.stage_parameter_values(source.workspace_path, target_step, directory)

    @staticmethod
    def stage_parameter_values(
        workspace_path: Path, target_step: str, directory: str | None = None
    ) -> tuple[tuple[str, object], ...]:
        """Readable knobs for a step, independent of whether that step has run.

        Rerun requires completed-stage evidence; changing a parameter does not.
        """
        step = _STEP_NAMES.get(target_step)
        if step is None:
            raise ValueError("rerun stage is invalid")
        values = []
        for knob_id in sorted(authorized_knobs_for_step(step)):
            value = _current_parameter_value(workspace_path, knob_id, directory)
            if value is not _MISSING:
                values.append((knob_id, value))
        return tuple(values)

    def _find_workspace(self, design_id: str) -> Path:
        candidates = [
            path
            for path in self.workspace_root.iterdir()
            if path.is_dir() and path.name == design_id and (path / "home" / "flow.json").is_file()
        ] if self.workspace_root.is_dir() else []
        if len(candidates) != 1:
            raise ValueError(f"No ECOS workspace found for design {design_id}; run a full flow first")
        return candidates[0].resolve()

    @staticmethod
    def _read_flow(path: Path) -> tuple[dict[str, object], str]:
        try:
            # Freeze the exact bytes used to discover the source artifacts.
            data = path.read_bytes()
            payload = json.loads(data.decode("utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError(f"workspace flow.json is invalid: {exc}") from exc
        if not isinstance(payload, dict) or not isinstance(payload.get("steps"), list):
            raise ValueError("workspace flow.json has no step list")
        version = payload.get("schema_version")
        if type(version) is not int or version != 3:
            raise ValueError("workspace flow.json has an unsupported schema version")
        return payload, "sha256:" + hashlib.sha256(data).hexdigest()

    @staticmethod
    def _rerun_stages(flow: dict[str, object], source: Path) -> dict[str, _RerunStep]:
        """Keep the spelling, tool, and directory of each unique RPC stage together."""
        stages: dict[str, _RerunStep] = {}
        directories: set[str] = set()
        names: set[str] = set()
        for record in flow["steps"]:
            if not isinstance(record, dict):
                raise ValueError("workspace flow has an invalid step record")
            name = record.get("name")
            tool = record.get("tool")
            if not isinstance(name, str) or not _STEP_NAME.fullmatch(name):
                raise ValueError("workspace flow has an invalid step name")
            if not isinstance(tool, str) or not _TOOL_NAME.fullmatch(tool):
                raise ValueError(f"workspace step {name} has an invalid tool")
            state = record.get("state")
            if record.get("category") not in ("PNR", "CHECKER"):
                raise ValueError(f"workspace step {name} has an invalid category")
            if state not in _STEP_STATES:
                raise ValueError(f"workspace step {name} has an invalid state")
            stage = _flow_step_key(name)
            if (stage or name) in names:
                raise ValueError(f"workspace flow has an ambiguous stage: {name}")
            names.add(stage or name)
            directory = record.get("directory")
            if (
                not isinstance(directory, str)
                or len(directory) > 256
                or not _STEP_DIRECTORY.fullmatch(directory)
                or directory.lower() in _RESERVED_DIRECTORIES
                or (source / directory).is_symlink()
            ):
                raise ValueError(f"workspace step {name} has an invalid directory")
            if directory in directories:
                raise ValueError(f"workspace flow has a duplicate directory: {directory}")
            directories.add(directory)
            # Inserted steps such as lec@placement are distinct from the RPC stage lec.
            if stage is not None:
                stages[stage] = _RerunStep(name, tool, directory, state == "Success")
        if not stages:
            raise ValueError("workspace flow has no supported end step")
        return stages

    @staticmethod
    def _stage_output(source: Path, design_id: str, record: _RerunStep) -> Path | None:
        output_dir = source / record.directory / "output"
        if output_dir.is_symlink() or not output_dir.resolve().is_relative_to(source):
            raise ValueError(f"completed stage {record.name} output escapes workspace")
        suffixes = ("_result.json",) if record.tool in _LEC_TOOLS else _STAGE_OUTPUT_SUFFIXES
        for suffix in suffixes:
            output = output_dir / f"{design_id}_{record.name}{suffix}"
            if output.is_file() and not output.is_symlink():
                return output
        return None

    @staticmethod
    def validate_patch(
        target_step: str, items: list[dict[str, object]]
    ) -> ECCParameterPatch | None:
        if not items:
            return None
        step = _STEP_NAMES[target_step]
        patch = ECCParameterPatch(items=items)
        assert_authorized_parameter_patch(step, patch)
        for item in patch.items:
            validate_value(item)
        return patch


def catalog_end_step() -> ECCStepName:
    """Standard ECC flow terminus used by full_flow reruns."""
    return _CATALOG_END_STEP


_MISSING = object()


def _current_parameter_value(workspace: Path, knob_id: str, directory: str | None) -> object:
    """Read a knob so contracts can show a real old value.

    Prefers the ECC-canonical step config, falling back to parameters.json: step
    configs are only generated once a flow has run, but a knob is tunable before
    that.
    """
    spec = knob_spec(knob_id)
    if directory and spec.config:
        config = spec.config
        target = KnobTarget(config.surface, f"{directory}/{config.file}", config.json_path)
        value = _read_target_value(workspace, target)
        if value is not _MISSING:
            return value
    for target in (spec.read_target, spec.write_target):
        value = _read_target_value(workspace, target)
        if value is not _MISSING:
            return value
    return _MISSING


def _read_target_value(workspace: Path, target: KnobTarget) -> object:
    config_path = workspace / target.file
    try:
        config_path.resolve().relative_to(workspace)
        if config_path.is_symlink() or not config_path.is_file():
            return _MISSING
        config = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return _MISSING
    current: object = config
    for key in target.json_path:
        if isinstance(key, int):
            if not isinstance(current, list) or not 0 <= key < len(current):
                return _MISSING
        elif not isinstance(current, dict) or key not in current:
            return _MISSING
        current = current[key]
    return current
