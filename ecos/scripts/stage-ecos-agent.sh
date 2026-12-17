#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
target="${1:-$root/ecos/gui/apps/desktop-electron/resources/binaries/ecos-agent}"
python="${PYTHON:-python3}"
mkdir -p "$target"
stage="$(mktemp -d "$target/.stage.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT

"$python" -IB "$root/ecos-agent/scripts/build_zipapp.py" --output "$stage/ecos-agent.pyz"
"$python" -IB - "$stage" <<'PY'
import hashlib
import json
import subprocess
import sys
from pathlib import Path

directory = Path(sys.argv[1])
archive = directory / "ecos-agent.pyz"
probe = json.loads(subprocess.check_output(
    [sys.executable, "-I", str(archive), "probe", "--json"], timeout=25,
))
if probe["contractMajor"] != 1 or probe["serverName"] != "ecc-mcp":
    raise SystemExit("Incompatible ecos-agent contract")
manifest = {key: probe[key] for key in ("agentVersion", "serverName", "contractMajor", "contractDigest")}
manifest["sha256"] = hashlib.sha256(archive.read_bytes()).hexdigest()
(directory / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
PY
mv "$stage/ecos-agent.pyz" "$stage/manifest.json" "$target/"
