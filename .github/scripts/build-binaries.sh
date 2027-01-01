#!/usr/bin/env bash
set -euo pipefail

SCRIPT_FILE="$(dirname "${BASH_SOURCE[0]}")"
REPO_ROOT="$(cd "$SCRIPT_FILE/../.." && pwd)"

build_chip_viewer() {
  cd "$REPO_ROOT/ecos/chip-viewer"

  cargo build --release \
    -p chip-viewer-native
}

validate_ecosup_binary() {
  if [[ ! -f "$1" || ! -x "$1" ]] || ! "$1" --version; then
    printf 'Missing, non-executable or unusable ecosup: %s\n' "$1" >&2
    return 1
  fi
}

prepare_ecosup_binary() {
  local installer="${ECOS_INSTALLER_ROOT:-$REPO_ROOT/../ecos-installer}"
  local repo="${ECOSUP_RELEASE_REPO:-openecos-projects/ecos-installer}"
  local asset=ecosup-linux-x86_64
  local expected="" actual run_id branch
  ECOSUP_TMP="$(mktemp -d)"
  trap 'rm -rf "$ECOSUP_TMP"' EXIT
  ECOSUP_SOURCE="$ECOSUP_TMP/$asset"

  if [[ -n "${ECOSUP_BIN:-}" ]]; then
    validate_ecosup_binary "$ECOSUP_BIN"
    cp -- "$ECOSUP_BIN" "$ECOSUP_SOURCE"
  elif [[ -n "${ECOSUP_DOWNLOAD_URL:-}" || -n "${ECOSUP_SHA256:-}" ]]; then
    expected="${ECOSUP_SHA256:-}"
    if [[ ! "${ECOSUP_DOWNLOAD_URL:-}" == https://* || ! "$expected" =~ ^[a-fA-F0-9]{64}$ ]]; then
      echo 'Require HTTPS ECOSUP_DOWNLOAD_URL and 64-hex ECOSUP_SHA256' >&2
      return 1
    fi
    curl --proto '=https' --proto-redir '=https' -fsSL -o "$ECOSUP_SOURCE" "$ECOSUP_DOWNLOAD_URL"
  elif [[ -f "$installer/ecosup/Cargo.toml" ]] && command -v cargo >/dev/null; then
    if [[ -z "${ECOSUP_TRUST_ROOT_JSON:-}" ]]; then
      if [[ -n "${CI:-}" ]]; then
        echo 'ECOSUP_TRUST_ROOT_JSON is required to build ecosup from source in CI' >&2
        return 1
      fi
      echo 'Warning: ECOSUP_TRUST_ROOT_JSON is unset. Using development bootstrap-root.json for local use only.' >&2
    fi
    cargo build --manifest-path "$installer/ecosup/Cargo.toml" --release --locked \
      --bin ecosup --target-dir "$ECOSUP_TMP/target"
    cp "$ECOSUP_TMP/target/release/ecosup" "$ECOSUP_SOURCE"
  elif command -v gh >/dev/null; then
    local tag
    for tag in ecosup-bootstrap ''; do
      if gh release download ${tag:+"$tag"} --repo "$repo" --pattern "$asset" --pattern "$asset.sha256" --dir "$ECOSUP_TMP" &&
        [[ -f "$ECOSUP_SOURCE" && -f "$ECOSUP_SOURCE.sha256" ]]; then
        break
      fi
      # Never combine partial downloads from different sources.
      rm -f "$ECOSUP_SOURCE" "$ECOSUP_SOURCE.sha256"
    done
    if [[ ! -f "$ECOSUP_SOURCE" ]]; then
      # Only the publisher on the default branch can supply a release binary.
      branch="$(gh api "repos/$repo" --jq '.default_branch')"
      run_id="$(gh api "repos/$repo/actions/workflows/publish-ecosup.yml/runs?branch=$branch&status=success&per_page=20" |
        jq -r --arg branch "$branch" '
          first(.workflow_runs[] | select(
            .conclusion == "success" and .head_branch == $branch and
            (.event == "push" or .event == "workflow_dispatch")
          ) | .id) // empty')"
      if [[ -z "$run_id" ]]; then
        echo "No trusted ecosup artifact in $repo" >&2
        return 1
      fi
      gh run download "$run_id" --repo "$repo" --name "$asset" --dir "$ECOSUP_TMP"
    fi
    expected="$(awk 'NR == 1 {print $1}' "$ECOSUP_SOURCE.sha256")"
    [[ "$expected" =~ ^[a-fA-F0-9]{64}$ ]] || { echo 'Invalid ecosup checksum' >&2; return 1; }
  else
    echo 'Cannot resolve ecosup. Set ECOSUP_BIN or configure a verified download.' >&2
    return 1
  fi

  if [[ -n "$expected" ]]; then
    actual="$(sha256sum "$ECOSUP_SOURCE")"
    [[ "${actual%% *}" == "${expected,,}" ]] || { echo 'ecosup SHA-256 mismatch' >&2; return 1; }
  fi
  chmod 755 "$ECOSUP_SOURCE"
  validate_ecosup_binary "$ECOSUP_SOURCE"
}

stage_ecosup_binary() {
  local target="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources/binaries/ecosup"
  install -Dm755 "$ECOSUP_SOURCE" "$target"
  validate_ecosup_binary "$target"
}

validate_packaged_binaries() {
  local resources="$REPO_ROOT/ecos/gui/apps/desktop-electron/resources"
  local binary_dir="$resources/binaries"
  validate_ecosup_binary "$binary_dir/ecosup" || return 1
  if [[ ! -f "$binary_dir/chip-viewer-native" || ! -x "$binary_dir/chip-viewer-native" ]]; then
    printf 'Missing or non-executable chip-viewer-native in %s\n' "$binary_dir" >&2
    return 1
  fi

  local forbidden
  forbidden="$(find "$resources" -mindepth 1 \
    \( -iname '*placeopt*' -o -iname '*opensta*' \) -print -quit)" || return 1
  if [[ -n "$forbidden" ]]; then
    printf 'ADR-05 (GPLv3): Studio must not bundle %s\n' "$forbidden" >&2
    return 1
  fi
}

if (( $# > 1 )) || [[ $# == 1 && "$1" != "--ecosup-only" ]]; then
  echo "Usage: $0 [--ecosup-only]" >&2
  exit 2
fi

if [[ "${1:-}" == "--ecosup-only" ]]; then
  prepare_ecosup_binary
  stage_ecosup_binary
  exit 0
fi

if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  if [[ ! -f "$PREBUILT_CHIP_VIEWER_BIN" || ! -x "$PREBUILT_CHIP_VIEWER_BIN" ]]; then
    printf 'PREBUILT_CHIP_VIEWER_BIN must be an executable file: %s\n' "$PREBUILT_CHIP_VIEWER_BIN" >&2
    exit 1
  fi
fi

prepare_ecosup_binary
if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  # The input may be in resources/. Share ecosup's temporary directory and EXIT trap.
  cp -- "$PREBUILT_CHIP_VIEWER_BIN" "$ECOSUP_TMP/chip-viewer-native"
else
  build_chip_viewer
fi

# Resource Manager acquires ECC and PlaceOpt on demand via ecosup.
cd "$REPO_ROOT"
rm -rf ecos/gui/apps/desktop-electron/resources
mkdir -p ecos/gui/apps/desktop-electron/resources/binaries
if [[ -v PREBUILT_CHIP_VIEWER_BIN ]]; then
  install -Dm755 -- "$ECOSUP_TMP/chip-viewer-native" ecos/gui/apps/desktop-electron/resources/binaries/chip-viewer-native
else
  cp ecos/chip-viewer/target/release/chip-viewer-native ecos/gui/apps/desktop-electron/resources/binaries
fi
stage_ecosup_binary
bash ecos/scripts/stage-ecos-agent.sh
validate_packaged_binaries
