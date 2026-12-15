#!/usr/bin/env bash
set -euo pipefail
viewer="${1:?Viewer executable required}"
core="${2:?ECCDB build directory required}/libeccdb_core.dll"
runtime="${3:?MinGW runtime directory required}"
dest="${4:?Staging directory required}"
mkdir -p "$dest"
declare -A staged=()
stage_binary() {
  local binary="$1" name="${1##*/}" dependencies dll
  if [[ -n "${staged[$name]:-}" ]]; then return; fi
  staged[$name]=1
  cp "$binary" "$dest/$name"
  dependencies="$(objdump -p "$binary" | awk '/DLL Name:/ {print $3}' | tr -d '\r')"
  while read -r dll; do
    if [[ -n "$dll" && -f "$runtime/$dll" ]]; then
      stage_binary "$runtime/$dll"
    fi
  done <<<"$dependencies"
}
stage_binary "$core"
stage_binary "$viewer"
