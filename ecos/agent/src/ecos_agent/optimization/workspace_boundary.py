"""The workspace boundary every evidence reader shares.

File access inside a workspace root goes through these helpers: paths are
root-relative and normalized, and no symlink may escape the root. The
optimization readers (`observations`, `geometry`) share one implementation
instead of each guarding its own IO.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ecos_agent.optimization.metrics.extraction import OptimizationObservationError


def _workspace_root(workspace_root: Path) -> Path:
    root = Path(workspace_root)
    if root.is_symlink() or not root.is_dir():
        raise OptimizationObservationError("workspace root is unavailable or unsafe")
    return root.resolve()


def _read_json(root: Path, relative_path: str) -> dict[str, Any]:
    path = _safe_file(root, relative_path)
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise OptimizationObservationError("workspace evidence JSON is invalid") from exc
    if not isinstance(value, dict):
        raise OptimizationObservationError("workspace evidence JSON must be an object")
    return value


def _safe_file(root: Path, relative_path: str) -> Path:
    path = _workspace_path(root, relative_path)
    try:
        resolved = path.resolve(strict=True)
        resolved.relative_to(root)
    except (OSError, ValueError) as exc:
        raise OptimizationObservationError("workspace evidence path is unsafe or unavailable") from exc
    if path.is_symlink() or not resolved.is_file():
        raise OptimizationObservationError("workspace evidence path is unsafe or unavailable")
    return resolved


def _is_file(root: Path, relative_path: str) -> bool:
    path = _workspace_path(root, relative_path)
    try:
        resolved = path.resolve(strict=True)
        resolved.relative_to(root)
    except (OSError, ValueError) as exc:
        if path.exists():
            raise OptimizationObservationError("workspace evidence path is unsafe or unavailable") from exc
        return False
    return resolved.is_file()


def _is_nonempty_file(root: Path, relative_path: str) -> bool:
    return _is_file(root, relative_path) and (root / relative_path).stat().st_size > 0


def _workspace_path(root: Path, relative_path: str) -> Path:
    relative = Path(relative_path)
    if relative.is_absolute() or ".." in relative.parts:
        raise OptimizationObservationError("workspace evidence path is unsafe or unavailable")
    path = root
    for part in relative.parts:
        path /= part
        if path.is_symlink():
            raise OptimizationObservationError("workspace evidence path is unsafe or unavailable")
    return path
