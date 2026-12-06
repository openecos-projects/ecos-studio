"""Typed values and deterministic helpers for the GUI workspace wizard."""

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable

from ecos_agent.workspace.contracts import (
    GUI_WORKSPACE_FLOW_STEPS,
    GuiWorkspaceSetupProposal,
    recommended_gui_workspace_setup,
    resolve_gui_workspace_setup,
)
_IDENTIFIER = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_WORKSPACE_ID = re.compile(r"^ws_(\d+)$")
_MODULE = re.compile(r"^\s*module\s+([A-Za-z_][A-Za-z0-9_$]*)\b", re.MULTILINE)
_CLOCK = re.compile(r"\b(?:input|inout)\b[^;]*?\b([A-Za-z_][A-Za-z0-9_$]*(?:clk|clock)[A-Za-z0-9_$]*)\b", re.IGNORECASE)
_SDC_PERIOD = re.compile(r"\bcreate_clock\b[^\n]*?\s-period\s+([0-9]+(?:\.[0-9]+)?)")
_BLOCK_COMMENT = re.compile(r"/\*.*?\*/", re.DOTALL)
_LINE_COMMENT = re.compile(r"//[^\n]*")
_DISCOVERY_FIELDS = {".v": "rtl", ".sv": "rtl", ".f": "filelist", ".sdc": "sdc"}
_DISCOVERY_SKIPPED_DIRECTORIES = {".cache", ".git", ".venv", "__pycache__", "node_modules"}
_MAX_DISCOVERY_DIRECTORIES = 4_000
_MAX_DISCOVERY_CANDIDATES = 8
_ECOS_PDK_PARTS = ("ecos-studio", "pdk", "icsprout55-pdk")


@dataclass
class WorkspaceInputs:
    project_root: str = ""
    project_name: str = ""
    rtl_path: str = ""
    filelist_path: str = ""
    sdc_path: str = ""
    #: ECC-FE handoff manifest (`handoff.json`) or its directory.
    fe_handoff_path: str = ""
    pdk_root: str = ""


def recommended_workspace_setup(_design_id: str | None = None) -> GuiWorkspaceSetupProposal:
    return recommended_gui_workspace_setup()


def merge_workspace_setup(
    current: GuiWorkspaceSetupProposal, proposal: GuiWorkspaceSetupProposal, stage: str
) -> GuiWorkspaceSetupProposal:
    if stage != "spec":
        raise ValueError("workspace setup stage is invalid")
    fields = {
        "workspace_name",
        "design_name",
        "top_module",
        "clock_name",
        "frequency_mhz",
        "max_fanout",
        "flow_end",
        "die_area_mode",
        "utilitization",
        "margin",
        "die_width",
        "die_height",
        "target_density",
        "target_overflow",
    }
    payload = current.model_dump(mode="json")
    suggested = proposal.model_dump(mode="json")
    for field in fields:
        if suggested[field] is not None:
            payload[field] = suggested[field]
    payload["summary"] = proposal.summary
    return resolve_gui_workspace_setup(GuiWorkspaceSetupProposal.model_validate(payload))


def normalize_path(
    value: str,
    *,
    label: str,
    suffixes: tuple[str, ...] = (),
    require_file: bool = False,
    require_directory: bool = False,
) -> str:
    path = value.strip()
    if not path or "\x00" in path or len(path) > 4096:
        raise ValueError(f"{label} must be a non-empty path")
    if require_file and require_directory:
        raise ValueError(f"{label} cannot require both a file and a directory")
    normalized = Path(path).expanduser().resolve()
    if suffixes and not normalized.name.lower().endswith(suffixes):
        suffix_text = " or ".join(suffixes)
        raise ValueError(f"{label} must end with {suffix_text}")
    if (require_file or require_directory) and not normalized.exists():
        raise ValueError(f"{label} does not exist")
    if require_file and not normalized.is_file():
        raise ValueError(f"{label} must be a file")
    if require_directory and not normalized.is_dir():
        raise ValueError(f"{label} must be a directory")
    return str(normalized)


def optional_path(value: str, *, label: str, suffixes: tuple[str, ...]) -> str:
    return (
        ""
        if not value.strip()
        else normalize_path(value, label=label, suffixes=suffixes, require_file=True)
    )


def merge_workspace_inputs(current: WorkspaceInputs, proposal: GuiWorkspaceSetupProposal) -> WorkspaceInputs:
    project_root = normalize_path(
        proposal.project_root if proposal.project_root is not None else current.project_root,
        label="Project Root",
        require_directory=True,
    )
    fe_handoff_path = _optional_fe_handoff_path(
        proposal.fe_handoff_path if proposal.fe_handoff_path is not None else current.fe_handoff_path or ""
    )
    return WorkspaceInputs(
        project_root=project_root,
        project_name=derive_project_name(project_root),
        rtl_path=_rtl_path(
            proposal.rtl_path if proposal.rtl_path is not None else current.rtl_path,
            fe_handoff_path=fe_handoff_path,
        ),
        filelist_path=optional_path(
            proposal.filelist_path if proposal.filelist_path is not None else current.filelist_path,
            label="Filelist path",
            suffixes=(".f",),
        ),
        sdc_path=optional_path(
            proposal.sdc_path if proposal.sdc_path is not None else current.sdc_path,
            label="SDC path",
            suffixes=(".sdc",),
        ),
        fe_handoff_path=fe_handoff_path,
        pdk_root=normalize_path(
            proposal.pdk_root if proposal.pdk_root is not None else current.pdk_root,
            label="PDK path",
            require_directory=True,
        ),
    )


def derive_project_name(project_root: str) -> str:
    name = Path(project_root).name
    if not _IDENTIFIER.fullmatch(name):
        raise ValueError("Project Root must end with a valid project name")
    return name


def recommended_workspace_name(project_root: str) -> str:
    """Next unused ws_NNNN under the Project Root (matches GUI New Project Wizard)."""
    root = Path(project_root).expanduser()
    occupied = _occupied_workspace_names(root)
    numbers = [
        int(match.group(1))
        for name in occupied
        if (match := _WORKSPACE_ID.fullmatch(name))
    ]
    next_index = max(numbers, default=0) + 1
    return f"ws_{next_index:04d}"


def _occupied_workspace_names(project_root: Path) -> set[str]:
    names: set[str] = set()
    if project_root.is_dir():
        for entry in project_root.iterdir():
            if entry.is_dir():
                names.add(entry.name)
    manifest_path = project_root / "project.json"
    if not manifest_path.is_file():
        return names
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return names
    workspaces = payload.get("workspaces") if isinstance(payload, dict) else None
    if not isinstance(workspaces, list):
        return names
    for item in workspaces:
        if not isinstance(item, dict):
            continue
        workspace_id = item.get("workspace_id")
        if isinstance(workspace_id, str) and workspace_id.strip():
            names.add(workspace_id.strip())
        workspace_path = item.get("workspace_path")
        if isinstance(workspace_path, str) and workspace_path.strip():
            names.add(Path(workspace_path).name)
    return names


def normalize_identifier(value: str, *, label: str) -> str:
    candidate = value.strip()
    if not _IDENTIFIER.fullmatch(candidate):
        raise ValueError(f"{label} must be an identifier")
    return candidate


def parse_number(
    value: str, *, label: str, lower: float, upper: float, default: float, integer: bool = False
) -> float:
    if not value.strip():
        return default
    try:
        number = float(value)
    except ValueError as exc:
        raise ValueError(f"{label} must be a number") from exc
    if not lower <= number <= upper:
        raise ValueError(f"{label} must be between {lower:g} and {upper:g}")
    if integer and not number.is_integer():
        raise ValueError(f"{label} must be an integer")
    return int(number) if integer else number


def workspace_search_roots(project_root: str) -> tuple[str, ...]:
    root = Path(normalize_path(project_root, label="Project Root", require_directory=True))
    return (str(root),)


def discover_design_file_candidates(design_name: str, roots: Iterable[str | Path]) -> dict[str, list[str]]:
    matches = {field: [] for field in set(_DISCOVERY_FIELDS.values())}
    if not _IDENTIFIER.fullmatch(design_name):
        return _rank_discovered_paths(matches)
    remaining = _MAX_DISCOVERY_DIRECTORIES
    for root in _discovery_roots(roots):
        for directory, directories, filenames in os.walk(root, topdown=True, followlinks=False):
            remaining -= 1
            if remaining < 0:
                return _rank_discovered_paths(matches)
            directories[:] = sorted(name for name in directories if name not in _DISCOVERY_SKIPPED_DIRECTORIES)
            for filename in sorted(filenames):
                field = _DISCOVERY_FIELDS.get(Path(filename).suffix.lower())
                if field is None:
                    continue
                candidate = (Path(directory) / filename).resolve()
                if _is_discovery_candidate(candidate, root, design_name):
                    matches[field].append(candidate)
    return _rank_discovered_paths(matches)


def discover_ecos_pdk_paths(project_root: str | Path) -> list[str]:
    root = Path(project_root).expanduser().resolve()
    candidates = {
        candidate.resolve()
        for ancestor in (root, *root.parents)
        if (candidate := ancestor.joinpath(*_ECOS_PDK_PARTS)).is_dir()
    }
    return [str(path) for path in sorted(candidates)]


def _discovery_roots(roots: Iterable[str | Path]) -> tuple[Path, ...]:
    candidates = {Path(root).expanduser().resolve() for root in roots}
    return tuple(sorted((root for root in candidates if root.is_dir()), key=str))


def _is_discovery_candidate(path: Path, root: Path, design_name: str) -> bool:
    try:
        relative = path.relative_to(root)
    except ValueError:
        return False
    parts = [part.casefold() for part in relative.parts]
    return path.is_file() and (path.stem.casefold() == design_name.casefold() or design_name.casefold() in parts)


def _rank_discovered_paths(matches: dict[str, list[Path]]) -> dict[str, list[str]]:
    return {
        field: [str(path) for path in sorted(set(paths), key=lambda path: (len(path.parts), str(path)))[:_MAX_DISCOVERY_CANDIDATES]]
        for field, paths in matches.items()
    }


def display_path(path: str) -> str:
    candidate = Path(path)
    try:
        return "~/" + candidate.resolve().relative_to(Path.home().resolve()).as_posix()
    except ValueError:
        return str(candidate)


def infer_design_defaults(rtl_path: str, sdc_path: str, design_name: str = "") -> dict[str, Any]:
    source = _without_verilog_comments(_read_text(rtl_path))
    modules = _MODULE.findall(source)
    top_module = design_name if design_name in modules else (modules[0] if modules else Path(rtl_path).stem)
    clock = _CLOCK.search(source)
    frequency_mhz = _frequency_from_sdc(sdc_path)
    return {
        "top_module": top_module,
        "clock_name": clock.group(1) if clock else "clk",
        "frequency_mhz": frequency_mhz if frequency_mhz is not None else 50,
    }


def workspace_setup_contract(
    proposal: GuiWorkspaceSetupProposal,
    inputs: WorkspaceInputs,
    language: str,
    setup_id: str,
    mpc_enabled: bool | None = None,
) -> dict[str, Any]:
    proposal = resolve_gui_workspace_setup(proposal)
    inputs = _validated_workspace_inputs(inputs)
    _validate_workspace_proposal(proposal, inputs)
    start_index = GUI_WORKSPACE_FLOW_STEPS.index(proposal.flow_start or "Synthesis")
    end_index = GUI_WORKSPACE_FLOW_STEPS.index(proposal.flow_end or "Harden")
    if start_index > end_index:
        raise ValueError("workspace flow start must not follow its end")
    workspace_directory = _workspace_directory(inputs, proposal)
    mpc = _project_mpc_snapshot(inputs.project_root) if mpc_enabled is not False else None
    resolved_mpc_enabled = mpc_enabled if mpc_enabled is not None else mpc is not None
    filelist = inputs.filelist_path or None
    fe_handoff = inputs.fe_handoff_path or None
    if fe_handoff and (filelist or inputs.rtl_path):
        raise ValueError("workspace setup accepts an ECC-FE handoff or RTL inputs, not both")
    contract = {
        "schema_version": "flow-agent.workspace_setup_contract.v2",
        "title": "Workspace 运行方案" if language == "zh" else "Workspace run plan",
        "setup_id": setup_id,
        "requires_gui_review": True,
        "mpc_enabled": resolved_mpc_enabled,
        "directory": workspace_directory,
        "pdk": "ics55",
        "pdk_root": inputs.pdk_root,
        "rtl_list": [] if (filelist or fe_handoff) else ([inputs.rtl_path] if inputs.rtl_path else []),
        "filelist": filelist,
        "fe_handoff": fe_handoff,
        "sdc": inputs.sdc_path or None,
        "origin_def": "",
        "origin_verilog": "",
        "design_input_mode": "rtl",
        "pdk_config": {"mode": "default", "tech_lef": [], "cell_lef": [], "liberty": []},
        "pdk_config_mode": "default",
        "project_context": {
            "mode": "create",
            "project_name": inputs.project_name,
            "project_root": inputs.project_root,
            "project_json_path": str(Path(inputs.project_root) / "project.json"),
        },
        "parameters": {
            "clock": proposal.clock_name or "",
            "design": proposal.design_name or "",
            "description": proposal.description or "",
            "die_area_mode": proposal.die_area_mode,
            "frequency_max": proposal.frequency_mhz,
            "margin": proposal.margin,
            "max_fanout": proposal.max_fanout,
            "target_density": proposal.target_density,
            "target_overflow": proposal.target_overflow,
            "top_module": proposal.top_module or "",
            "utilitization": proposal.utilitization,
        },
        "flow_config": {
            "start_step": proposal.flow_start,
            "end_step": proposal.flow_end,
            "steps": list(GUI_WORKSPACE_FLOW_STEPS[start_index : end_index + 1]),
        },
    }
    if mpc is not None:
        contract["mpc"] = mpc
        contract["parameters"]["MPC"] = mpc
    return contract


def _project_mpc_snapshot(project_root: str) -> dict[str, Any] | None:
    """Read only the validated project-managed MPC snapshot, when present."""
    manifest_path = Path(project_root) / "project.json"
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    mpc = payload.get("mpc") if isinstance(payload, dict) else None
    if not isinstance(mpc, dict):
        return None
    contract_version = mpc.get("contract_version", "legacy_spec_v0")
    if contract_version == "mpc66_v1":
        mpc = dict(mpc)
        mpc.setdefault("spec_path", mpc.get("macro_path"))
        mpc.setdefault("design", {"index": 0, "design_name": mpc.get("cell_name", "MacroTop")})
        mpc.setdefault("core_template", {"interface": "mpc66-v1"})
    required = (
        "resource_id",
        "display_name",
        "installed_version",
        "path",
        "spec_path",
        "design",
        "core_template",
    )
    if any(key not in mpc for key in required):
        return None
    if (
        not isinstance(mpc["resource_id"], str)
        or not mpc["resource_id"].startswith("mpc:")
        or len(mpc["resource_id"]) == 4
        or not isinstance(mpc["display_name"], str)
        or not mpc["display_name"]
        or not isinstance(mpc["installed_version"], str)
        or not mpc["installed_version"]
    ):
        return None
    if (
        not isinstance(mpc["path"], str)
        or not Path(mpc["path"]).is_absolute()
        or not isinstance(mpc["spec_path"], str)
        or not Path(mpc["spec_path"]).is_absolute()
    ):
        return None
    if contract_version == "legacy_spec_v0":
        manifest_names = ("spec/spec.json.in",)
    elif contract_version == "mpc66_v1":
        manifest_names = ("macro.json", "macro.json.in")
    else:
        return None
    root = mpc["path"].rstrip("/")
    if not any(mpc["spec_path"] == f"{root}/{name}" for name in manifest_names):
        return None
    if any(
        key in mpc and not isinstance(mpc[key], str)
        for key in ("interface_name", "uid", "cell_name")
    ):
        return None
    design = mpc["design"]
    if (
        not isinstance(design, dict)
        or isinstance(design.get("index"), bool)
        or not isinstance(design.get("index"), int)
        or design["index"] < 0
        or not isinstance(design.get("design_name"), str)
        or not design["design_name"]
    ):
        return None
    if not isinstance(mpc["core_template"], dict):
        return None
    return json.loads(json.dumps(mpc))


def _validated_workspace_inputs(inputs: WorkspaceInputs) -> WorkspaceInputs:
    project_root = normalize_path(
        inputs.project_root, label="Project Root", require_directory=True
    )
    fe_handoff_path = _optional_fe_handoff_path(inputs.fe_handoff_path)
    return WorkspaceInputs(
        project_root=project_root,
        project_name=derive_project_name(project_root),
        rtl_path=_rtl_path(inputs.rtl_path, fe_handoff_path=fe_handoff_path),
        filelist_path=optional_path(inputs.filelist_path, label="Filelist path", suffixes=(".f",)),
        sdc_path=optional_path(inputs.sdc_path, label="SDC path", suffixes=(".sdc",)),
        fe_handoff_path=fe_handoff_path,
        pdk_root=normalize_path(inputs.pdk_root, label="PDK path", require_directory=True),
    )


def _optional_fe_handoff_path(value: str) -> str:
    """The ECC-FE handoff manifest or its directory, or empty when unset.

    Either form is accepted: `ecc rtl import --from-fe` resolves a directory
    to its `handoff.json`.
    """
    path = value.strip()
    if not path:
        return ""
    normalized = normalize_path(path, label="FE handoff path")
    if not Path(normalized).exists():
        raise ValueError("FE handoff path does not exist")
    return normalized


def _rtl_path(value: str, *, fe_handoff_path: str) -> str:
    """The design's RTL file; optional when a handoff carries its own sources.

    A handoff already lists verified RTL, so the workspace setup needs no
    separate RTL path — `ecc rtl import --from-fe` imports the listed files.
    """
    if fe_handoff_path:
        return optional_path(value, label="RTL path", suffixes=(".v", ".sv"))
    return normalize_path(value, label="RTL path", suffixes=(".v", ".sv"), require_file=True)


def _validate_workspace_proposal(
    proposal: GuiWorkspaceSetupProposal, inputs: WorkspaceInputs
) -> None:
    if not proposal.workspace_name:
        raise ValueError("Workspace Name must be provided")
    if not proposal.design_name:
        raise ValueError("Design Name must be provided")
    if not proposal.top_module:
        raise ValueError("Top Module Name must be provided")
    if inputs.fe_handoff_path:
        # The handoff declares its own top; `ecc rtl import --from-fe` verifies
        # it against the sources the frontend checked.
        return
    modules = _MODULE.findall(_without_verilog_comments(_read_text(inputs.rtl_path)))
    if proposal.top_module not in modules:
        raise ValueError("Top Module Name must be declared by the RTL path")


def _workspace_directory(inputs: WorkspaceInputs, proposal: GuiWorkspaceSetupProposal) -> str:
    workspace_name = proposal.workspace_name
    if not workspace_name:
        raise ValueError("Workspace Name must be provided")
    directory = Path(inputs.project_root) / workspace_name
    if directory.exists():
        try:
            # Empty residue from a failed create may be reused after correcting the spec.
            next(directory.iterdir())
        except StopIteration:
            return str(directory)
        raise ValueError("Workspace directory already exists; choose a different Workspace Name")
    return str(directory)


def _without_verilog_comments(source: str) -> str:
    return _LINE_COMMENT.sub("", _BLOCK_COMMENT.sub("", source))


def _read_text(path: str) -> str:
    try:
        return Path(path).read_text(encoding="utf-8", errors="ignore")[:1_000_000]
    except OSError:
        return ""


def _frequency_from_sdc(path: str) -> float | None:
    match = _SDC_PERIOD.search(_read_text(path))
    if match is None:
        return None
    period_ns = float(match.group(1))
    return round(1000 / period_ns, 6) if period_ns > 0 else None
