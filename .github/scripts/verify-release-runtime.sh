#!/usr/bin/env bash
# Run on a fresh release runner against the candidate AppImage and public assets.
set -euo pipefail

repo="$(git rev-parse --show-toplevel)"
evidence="${RUNNER_TEMP:?}/release-evidence"
mkdir -p "$evidence"
mapfile -d '' -t candidates < <(find "$RUNNER_TEMP/candidate" -name '*.AppImage' -type f -print0)
[[ ${#candidates[@]} == 1 ]]
image="${candidates[0]}"
chmod +x "$image"
work="$(mktemp -d "$RUNNER_TEMP/release-runtime.XXXXXX")"
cd "$work"
"$image" --appimage-extract >/dev/null
export ECOS_E2E_PACKAGED_APP="$work/squashfs-root/ecos-studio"
export ECOS_E2E_OUT="$RUNNER_TEMP/e2e-out"

curl -fsSL --retry 3 https://release.openecos.com/installers/ecc/latest/ecc-installer.sh -o installer.sh
sha256sum "$image" installer.sh > "$evidence/downloads.sha256"
export ECC_INSTALL_DIR="$work/cli"
XDG_BIN_HOME="$work/bin" XDG_CONFIG_HOME="$work/config" XDG_CACHE_HOME="${XDG_CACHE_HOME:-$work/cache}" \
  HOME="$work" ECC_INSTALL_COMPLETION=0 sh installer.sh --with-toolchain
"$work/bin/ecc" version --json > "$evidence/cli-version.json"

# A fresh CLI install contains exactly one version of each requested tool.
# Studio obtains its own ECC bundle via the public registry in a clean XDG home.
only_directory() {
  [[ $# == 1 && -d $1 ]] || return 1
  realpath "$1"
}
ECOS_E2E_PDK_ROOT="$(only_directory "$ECC_INSTALL_DIR"/pdks/*/*)"
CHIPCOMPILER_OSS_CAD_DIR="$(only_directory "$ECC_INSTALL_DIR"/tools/oss-cad-suite/*)"
CHIPCOMPILER_KEPLER_FORMAL_ROOT="$(only_directory "$ECC_INSTALL_DIR"/tools/kepler-formal/*)"
export ECOS_E2E_PDK_ROOT CHIPCOMPILER_OSS_CAD_DIR CHIPCOMPILER_KEPLER_FORMAL_ROOT
unset ECC_INSTALL_DIR ECOS_ECC_BIN_DIR ECOS_E2E_ECC_BIN_DIR
cd "$repo/ecos/gui"
# Preserve the exact resolved manifest and active receipt even on a failed flow.
collect_evidence() {
  local xdg="$ECOS_E2E_OUT/rtl2gds/xdg"
  for path in "$xdg/cache/ecos-studio/resource-registry.json" "$xdg/data/ecos-studio/ecc-runtime/current/install.json"; do
    if [[ -f "$path" ]]; then cp "$path" "$evidence/"; fi
  done
}
trap collect_evidence EXIT
env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 \
  ECOS_E2E_PACKAGED_APP="$ECOS_E2E_PACKAGED_APP" ECOS_E2E_OUT="$ECOS_E2E_OUT" \
  ECOS_E2E_PDK_ROOT="$ECOS_E2E_PDK_ROOT" CHIPCOMPILER_OSS_CAD_DIR="$CHIPCOMPILER_OSS_CAD_DIR" \
  CHIPCOMPILER_KEPLER_FORMAL_ROOT="$CHIPCOMPILER_KEPLER_FORMAL_ROOT" \
  xvfb-run --auto-servernum pnpm --filter @ecos-studio/desktop-electron exec \
  vitest run --bail=1 --config vitest.e2e.config.ts rtl2gds
