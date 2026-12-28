# Release Guide

ECOS Studio releases are branch-verified and tag-published.

Use a `release/v<version>` branch to prepare and validate the exact commit that
will be released. After the release branch CI is green, create the `v<version>`
tag from the remote release branch tip. The tag push triggers
`.github/workflows/release.yml`, which builds and publishes these GitHub Release
assets:

- Linux x86_64: `.deb` and `.AppImage`.
- macOS: `.dmg` disk image.
- Windows: `.exe` installer (NSIS).

All three platforms ship the GUI, native Chip Viewer, and ECOS Agent. Only
Linux supports local EDA flows and includes `ecosup` and the PlaceOpt seed.

Do not tag an older commit with a new version if that commit still contains old
version metadata. The release workflow checks that the tag and ECOS Studio
version files agree.

## Version Files

`ecos/gui/package.json` defines the Studio release version.
`.github/scripts/check-version.py` scans both `ecos/gui/apps/*/package.json`
and `ecos/gui/packages/*/package.json`. It compares the versions of the
non-mirrored workspaces (currently both apps and `packages/shared`) and
`ecos/gui/default.nix` with the Studio version.

The four mirrored packages have independent kit versions. The script checks
`ai-core` and `ai-ui` against `aiKitVersion` in `ecos/gui/packages/.ai-kit-sync.json`
and `error-core` and `error-ui` against `errorCoreVersion` in
`ecos/gui/packages/.error-kit-sync.json`. It excludes those manifests from the
Studio version comparison. Do not bump them for a Studio release.

## ECC compatibility and Linux artifacts

Run `python3 .github/scripts/check-version.py` with the pinned ECC checkout.
It compares the GUI pin, gitlink, checkout HEAD and ECC CI provenance lock.
Run `ECC_BIN=/absolute/path/to/ecc python3 .github/scripts/check-version.py`
to check the binary from that CI run. Tag publication requires the binary
probe. The seven fields are schema version 2, ECC version, source commit,
CLI protocol version 2, workspace schema version 3, PDK schema `ics55-v2`
and supported PDK profiles. Lite, standard and full are required. CCS is optional.
Update the ECC pin, CI provenance and GUI constants together after upstream
publishes a compatible build.

The Linux build stages `resources/binaries/ecosup` and checks `--version`.
To test this step alone, run `bash .github/scripts/build-binaries.sh --ecosup-only`.
Set `ECOSUP_BIN` to a trusted executable or supply both `ECOSUP_DOWNLOAD_URL`
(HTTPS) and `ECOSUP_SHA256`. Otherwise the build tries Cargo in
`$ECOS_INSTALLER_ROOT/ecosup` (default `../ecos-installer/ecosup`), then
the `ecosup-linux-x86_64` release asset and checksum or a CI artifact
from `ECOSUP_RELEASE_REPO` (default `openecos-projects/ecos-installer`).

To stage only the offline PlaceOpt seed, run the following from the repository root.

```bash
export CHIPCOMPILER_ECC_PLACEOPT_ROOT=/absolute/path/to/portable-runtime
bash .github/scripts/build-binaries.sh --placeopt-only
```

The root must contain an executable `bin/ecc-placeopt` and a regular file
at `share/ecc-placeopt/build-manifest.json`. If the root is unset or lacks
these entries, the script uses `gh` to download the portable CPU artifact
from the latest successful main build of `openecos-projects/ecc-placeopt`.
An ECC executable override (`ECC_PLACEOPT_BINARY`) cannot supply the full tree.

The build copies the runtime through `ecc/dist/ecos-placeopt-runtime` to
`ecos/gui/apps/desktop-electron/resources/binaries/ecc-placeopt`. It tests
the source and packaged copies with `--version`, falling back to `--help`,
with a ten-second timeout per attempt and both `LD_LIBRARY_PATH` and
`LD_PRELOAD` unset. The adjacent `ecc-placeopt.json` records the
`linux-x86_64` platform, the reproducible archive SHA-256 (`archive_sha256`)
and the staged tree SHA-256 (`tree_sha256`).

For desktop E2E, use the `ecc-placeopt` artifact from the same pinned ECC
run as the CLI and PDK. Refresh the toolchain lock from that run's logs
when updating the pin.

Verify the deb metadata and contents and run the AppImage runtime version
probe. Confirm both nonempty files reach the merged release assets.
Test each package with a clean HOME and XDG directories, the bundled `ecosup`
and the candidate signed registry. Preview standard 9T, complete a 17-step GCD
RTL-to-GDS run, exit Studio, then check `PATH="" ~/.local/bin/ecos-ecc
--version` and verify the PlaceOpt path persists. Repeat with a warm CLI
cache and check the plan reports reuse. See the [profile guide](user-guide.md#managing-resources).

## Release Flow

Set the release variables first:

```bash
OLD_VERSION=0.1.0-alpha.5
NEW_VERSION=0.1.0-alpha.6
TAG=v${NEW_VERSION}
RELEASE_BRANCH=release/${TAG}
BASE_COMMIT=origin/main
```

Create the release branch from the commit you want to release:

```bash
git fetch origin
git switch -c "${RELEASE_BRANCH}" "${BASE_COMMIT}"
```

Bump every ECOS Studio version file on the release branch:

```bash
sed -i "s/\"version\": \"${OLD_VERSION}\"/\"version\": \"${NEW_VERSION}\"/" \
  ecos/gui/package.json \
  ecos/gui/apps/desktop-electron/package.json \
  ecos/gui/apps/renderer/package.json \
  ecos/gui/packages/shared/package.json

sed -i "s/version = \"${OLD_VERSION}\"/version = \"${NEW_VERSION}\"/" \
  ecos/gui/default.nix

git add \
  ecos/gui/package.json \
  ecos/gui/apps/desktop-electron/package.json \
  ecos/gui/apps/renderer/package.json \
  ecos/gui/packages/shared/package.json \
  ecos/gui/default.nix
git commit -m "chore: bump version to ${TAG}"
```

Run the local version check from the repository root:

```bash
nix develop -c env EXPECTED_REF="${RELEASE_BRANCH}" python3 .github/scripts/check-version.py
```

Push the release branch:

```bash
git push -u origin "${RELEASE_BRANCH}"
```

Wait for the `release/v*` branch CI to pass. CI checks the branch name against
the source version, so a branch named `release/v0.1.0-alpha.6` must contain
version `0.1.0-alpha.6` in all Studio version files.

After CI is green, create the annotated tag from the remote release branch tip:

```bash
git fetch origin
git tag -a "${TAG}" "origin/${RELEASE_BRANCH}" -m "ECOS Studio ${TAG}"
git push origin "${TAG}"
```

The tag push starts `.github/workflows/release.yml`. That workflow checks out
the tagged commit, verifies the tag/version match, and builds each platform's
packages. It verifies both Linux packages and merges the artifacts from all
three jobs into one GitHub Release.

## Hotfix Releases

For a hotfix, set `BASE_COMMIT` to the last known good commit you want to patch,
not to `main`. Cherry-pick only the fixes and release infrastructure that should
be part of the hotfix.

Before pushing the release branch, verify that an unwanted commit is not in the
branch history:

```bash
UNWANTED_COMMIT=<commit-sha>

if git merge-base --is-ancestor "${UNWANTED_COMMIT}" HEAD; then
  echo "ERROR: unwanted commit is included in this release branch"
  exit 1
fi
```

Do not merge `main` into a hotfix release branch just to pick up unrelated
changes. If the base commit does not contain the current release workflow, copy
or cherry-pick only the release infrastructure commits that are required for the
hotfix.

## Checklist

- The release branch is named `release/v<version>`.
- All ECOS Studio version files contain the same version.
- The release branch CI is green before creating the tag.
- The tag is annotated and points to `origin/release/v<version>`.
- No unwanted commit is an ancestor of a hotfix release branch.
- The GitHub Release is created by the `v*` tag workflow, not by an automatic
  tag from `main`.
