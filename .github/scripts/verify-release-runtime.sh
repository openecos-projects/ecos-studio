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

installer_url="${ECC_INSTALLER_URL:-https://release.openecos.com/installers/ecc/latest/ecc-installer.sh}"
curl -fsSL --retry 3 "$installer_url" -o installer.sh
sha256sum "$image" installer.sh > "$evidence/downloads.sha256"
export ECC_INSTALL_DIR="$work/cli"
# The preview requires CLI contract 1, currently published in the nightly channel.
# Install before launching Studio; the test profile finds the custom bin dir via its receipt.
config="$ECOS_E2E_OUT/rtl2gds/xdg/config"
nightly=(--nightly)
if [[ -n ${ECC_NIGHTLY_TAG:-} ]]; then nightly=(--nightly-tag "$ECC_NIGHTLY_TAG"); fi
XDG_BIN_HOME="$work/bin" XDG_CONFIG_HOME="$config" XDG_CACHE_HOME="${XDG_CACHE_HOME:-$work/cache}" \
  HOME="$work" ECC_INSTALL_COMPLETION=0 sh installer.sh "${nightly[@]}" --with-toolchain
"$work/bin/ecc" version --json > "$evidence/cli-version.json"
jq -e '.schema_version == 2 and .cli_contract == 1' "$evidence/cli-version.json" >/dev/null
receipt="$config/ecc/ecc-receipt.json"
tag="$(jq -er '.version' "$receipt")"
pdk="$(jq -er '.pdk_root' "$receipt")"
jq -er '.pdk_revision | test("^[a-f0-9]{40}$")' "$receipt" >/dev/null
[[ "$(cat "$pdk/VERSION")" == ics55-v2 && -s "$pdk/techfile/ICsprout55_TYP.captab" ]]
cp "$receipt" "$ECC_INSTALL_DIR/nightly/$tag/ecos-manifest.toml" "$evidence/"
cd "$repo/ecos/gui"
env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 \
  ECOS_E2E_PACKAGED_APP="$ECOS_E2E_PACKAGED_APP" ECOS_E2E_OUT="$ECOS_E2E_OUT" \
  ECOS_E2E_STANDALONE_BIN="$work/bin" ECOS_E2E_PDK_ROOT="$pdk" \
  xvfb-run --auto-servernum pnpm --filter @ecos-studio/desktop-electron exec \
  vitest run --bail=1 --config vitest.e2e.config.ts rtl2gds
