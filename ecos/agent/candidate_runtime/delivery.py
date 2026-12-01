"""Publish a completed candidate as a managed Workspace without rerunning it."""

import re
import tomllib
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from agent.candidate_resume import _validate_candidate_resume_artifacts
from agent.data.candidate_artifacts import read_json_object, validate_candidate_id
from agent.operations import RuntimeOperationManager
from agent.workspace_api import (
    _workspace_state_sha256,
    candidate_operation_workspace_id,
    required_file_sha256,
)

from chipcompiler.data.workspace.config_manifest import (
    refresh_relocated_derived_configs,
    unmodified_derived_configs,
)
from chipcompiler.engine.workspace.derive import publish_copied_workspace
from chipcompiler.engine.workspace.paths import (
    _rewrite_json_value,
    replace_path_prefix,
    rewrite_workspace_json_paths,
    rewrite_workspace_tcl_paths,
)
from chipcompiler.project.api import project_manifest_mutator
from chipcompiler.project.manifest import load_manifest
from chipcompiler.project.manifest_write import manifest_lock, update_manifest_locked
from chipcompiler.utility.file import write_text_atomic
from chipcompiler.utility.workspace_lock import workspace_lock

CANDIDATE_WORKSPACE_MANIFEST = "candidate_workspace.v1.json"


def candidate_lock(directory: Path, candidate: str):
    target = directory / validate_candidate_id(candidate)
    if target.resolve() != target or target.with_name(f"{target.name}.lock").is_symlink():
        raise ValueError("Invalid candidate lock path")
    return workspace_lock(target, blocking=False)


def retain_candidate(
    *,
    project: Path,
    project_id: str,
    source: Path,
    workspace_id: str,
    candidate_id: str,
    digest: str,
    target_id: str,
) -> dict:
    candidate_id = validate_candidate_id(candidate_id)
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", digest):
        raise ValueError("Candidate manifest SHA-256 is invalid")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}", target_id):
        raise ValueError("Workspace name must use letters, digits, underscores or hyphens")
    target = project / target_id
    if target.resolve() != target:
        raise ValueError("Target Workspace escapes the Project")
    ref = f".agent/candidates/{candidate_id}"
    candidate = source / ref
    ledgers = source / ".agent" / "operations"
    command_id = str(
        uuid5(NAMESPACE_URL, f"{project_id}:{workspace_id}:{candidate_id}:{digest}:{target_id}")
    )
    with (
        candidate_lock(ledgers, candidate_id),
        workspace_lock(source, blocking=False),
        workspace_lock(target, blocking=False),
    ):
        current = load_manifest(str(project))
        entry = current.find_workspace(workspace_id)
        if entry is None or Path(entry.workspace_path).resolve() != source:
            raise ValueError("Source Workspace registration changed")
        existing = current.find_workspace(target_id)
        if existing is not None and Path(existing.workspace_path).resolve() != target:
            raise ValueError("Target Workspace name is already registered")
        evidence = _verify_completed_candidate(
            candidate, ref, digest, ledgers, workspace_id, candidate_id
        )
        publish_retained_candidate(
            candidate,
            target,
            parent_workspace_directory=source,
            retained_candidate_sha256=digest,
            original_evidence=evidence,
            blocking=False,
            command_id=command_id,
            project_id=project_id,
            source_workspace_id=workspace_id,
            target_workspace_id=target_id,
        )
        mutation = {
            "type": "register_workspace",
            "workspace_id": target_id,
            "workspace_path": str(target),
            "source_workspace_id": workspace_id,
            "branch_from": {"source_workspace_id": workspace_id},
        }
        # Only Workspace contention is nonblocking; Project registration writes must serialize.
        with manifest_lock(project, blocking=True):
            if not update_manifest_locked(project, project_manifest_mutator(project, mutation)):
                raise OSError("Could not register the retained Workspace")
    return {"workspaceId": target_id, "directory": str(target)}


def publish_retained_candidate(
    candidate_directory: str | Path,
    target_directory: str | Path,
    *,
    retained_candidate_sha256: str,
    parent_workspace_directory: Path | None = None,
    original_evidence: frozenset[Path] = frozenset(),
    blocking: bool = True,
    command_id: str = "",
    project_id: str = "",
    source_workspace_id: str = "",
    target_workspace_id: str = "",
):
    """Copy a verified completed candidate to a managed Workspace keeping its flow."""
    candidate = Path(candidate_directory).expanduser().resolve()
    target = Path(target_directory).expanduser().resolve()
    command_spec = {
        "directory": str(parent_workspace_directory or candidate),
        "targetDirectory": str(target),
        "resetFromStep": "",
        "retainedCandidateSha256": retained_candidate_sha256,
        "candidateDirectory": str(candidate),
    }

    def rewrite_target(staging: Path, published: Path) -> None:
        clean_configs = unmodified_derived_configs(staging)

        def relocate(value: str) -> str:
            relocated = _relocate_candidate_path(
                value, candidate, parent_workspace_directory, published
            )
            return replace_path_prefix(relocated, str(staging), str(published))

        relocated = rewrite_workspace_json_paths(staging, relocate, skip_paths=original_evidence)
        relocated |= rewrite_workspace_tcl_paths(
            staging,
            lambda text: _rewrite_candidate_text(
                text, candidate, parent_workspace_directory, staging, published
            ),
            skip_paths=original_evidence,
        )
        params_path = staging / "home" / "params.toml"
        params = tomllib.loads(params_path.read_text(encoding="utf-8"))
        rewritten = _rewrite_json_value(params, relocate)
        if params != rewritten:
            import tomli_w

            write_text_atomic(params_path, tomli_w.dumps(rewritten))
        if not refresh_relocated_derived_configs(staging, clean_configs, relocated):
            raise OSError(f"Failed to update derived Workspace configuration: {staging}")

    return publish_copied_workspace(
        candidate,
        target,
        command_spec=command_spec,
        command_id=command_id,
        cause="workspace.candidate_retained",
        blocking=blocking,
        project_id=project_id,
        source_workspace_id=source_workspace_id,
        target_workspace_id=target_workspace_id,
        rewrite_target=rewrite_target,
    )


def _relocate_candidate_path(
    value: str, candidate: Path, parent: Path | None, destination: Path
) -> str:
    if not value.startswith("/"):
        return value
    path = Path(value)
    if path.is_relative_to(candidate):
        return str(destination / path.relative_to(candidate))
    # An inherited request can name a previous candidate as its workspace.
    if parent is not None and path.is_relative_to(candidate.parent):
        parts = path.relative_to(candidate.parent).parts
        if parts:
            return str(destination.joinpath(*parts[1:]))
    if parent is not None and path.is_relative_to(parent):
        return str(destination / path.relative_to(parent))
    return value


def _rewrite_candidate_text(
    text: str, candidate: Path, parent: Path | None, staging: Path, destination: Path
) -> str:
    patterns = [re.escape(str(candidate)), re.escape(str(staging))]
    if parent is not None:
        # An inherited script can reference an earlier sibling candidate or the parent workspace.
        patterns.append(rf"{re.escape(str(candidate.parent))}/[^/\"'\s;}})]+")
        patterns.append(re.escape(str(parent)))
    pattern = re.compile(rf"(?:{'|'.join(patterns)})(?=/|[\"' \t\r\n;}})]|$)")
    return pattern.sub(lambda _match: str(destination), text)


def _verify_completed_candidate(
    candidate: Path,
    ref: str,
    digest: str,
    ledgers: Path,
    workspace_id: str,
    candidate_id: str,
) -> frozenset[Path]:
    if not candidate.is_dir() or candidate.resolve() != candidate:
        raise ValueError("Candidate artifacts are unavailable")

    manifest_path = candidate / "analysis" / CANDIDATE_WORKSPACE_MANIFEST
    if required_file_sha256(manifest_path, "manifest") != digest:
        raise ValueError("Candidate manifest no longer matches the Optimization Episode")
    manifest = read_json_object(manifest_path, "candidate manifest")
    expected = {
        "schema": "ecc.workspace.candidate_workspace.v1",
        "schema_version": 1,
        "candidate_id": candidate_id,
        "candidate_root_ref": ref,
        "terminal_state": "succeeded",
        "end_step": "harden",
        "execution_scope": "full_flow",
        "candidate_flow_sha256": required_file_sha256(candidate / "home" / "flow.json", "flow"),
        "candidate_state_sha256": _workspace_state_sha256(candidate),
    }
    if any(manifest.get(key) != value for key, value in expected.items()):
        raise ValueError("Candidate manifest no longer matches the completed Workspace")
    _validate_candidate_resume_artifacts(candidate, manifest.get("artifacts"))
    if not {"harden_gds", "harden_lef", "harden_lib"} <= manifest["artifacts"].keys():
        raise ValueError("Candidate Harden artifacts are incomplete")

    key = candidate_operation_workspace_id(workspace_id, candidate_id)
    manager = RuntimeOperationManager(lambda _event: None)
    manager.load_workspace_ledger(key, ledgers / f"{candidate_id}.json", recover=False)
    operations = manager.workspace_snapshot(key)["operations"]
    if not any(
        operation["state"] == "succeeded"
        and (operation["result"] or {}).get("candidateManifestSha256") == digest
        for operation in operations
    ):
        raise ValueError("ECC did not record a successful run for this candidate manifest")

    # Published evidence is historical and its checksums describe the original
    # candidate. Relocate active inputs and configs, preserving these bytes.
    return frozenset(
        {
            manifest_path.relative_to(candidate),
            Path("analysis/candidate_execution_receipt.v1.json"),
            Path("analysis/candidate_config_snapshots.v1"),
            *(Path(item["ref"]) for item in manifest["artifacts"].values()),
        }
    )
